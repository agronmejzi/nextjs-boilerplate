/**
 * Online enrollment (requirement 35). An applicant works with a bearer token (kept in the browser) or a short
 * resume code; nothing in the request body chooses the school. A clean application completes on submit:
 * student, enrollment, invoice, guardian link, account invitation and timetable. Anything doubtful goes to review.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  ageOn, ADULT_AGE, normalizeEmail, normalizePhone, renderContract,
  type ApplicationPatch, type ApplicationView, type EnrollmentOptions, type GroupSlot,
} from '@edu/shared';
import type { z } from 'zod';
import type * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { ApiError, badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, type ObjectStorage } from '../storage';
import { renderPdf, type PdfLine } from '../docs/pdf';
import { audit, enqueue, nextCounter } from './audit';
import { createStudent, enrollStudent, findDuplicates } from './students';
import { applySandboxCardPayment } from './finance';
import { inviteIfNoPassword } from './invitations';
import { intake } from './admissions';

export const MAX_INSTALLMENTS = 6;
const DRAFT_DAYS = 30;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WEEKDAYS: Record<'sq' | 'en', string[]> = {
  sq: ['e hënë', 'e martë', 'e mërkurë', 'e enjte', 'e premte', 'e shtunë', 'e diel'],
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
};

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const newCode = () => Array.from(randomBytes(10), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
/** The public flow acts as the system: audit rows carry no user. */
const systemPrincipal = (orgId: string): Principal =>
  ({ userId: null as unknown as string, fullName: 'Online enrollment', locale: 'sq', orgId, roles: [], teacherId: null, supportGrantId: null, campusIds: null });

async function event(db: Db, orgId: string, appId: string, kind: string, now: Date, actor: string | null = null, data: Record<string, unknown> = {}) {
  await db.query(`INSERT INTO application_events (org_id, application_id, kind, data, actor_user_id, at) VALUES ($1,$2,$3,$4,$5,$6)`,
    [orgId, appId, kind, JSON.stringify(data), actor, now]);
}

// ------------------------------------------------------------------ catalog

async function groupSlots(db: Db, today: string) {
  const rows = await many(db,
    `SELECT group_id, weekday, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end",
            to_char(effective_from, 'YYYY-MM-DD') AS f, to_char(effective_to, 'YYYY-MM-DD') AS t
     FROM schedule_series WHERE effective_to >= $1::date ORDER BY weekday, start_time`, [today]);
  const by = new Map<string, { slots: GroupSlot[]; from: string; to: string }>();
  for (const r of rows) {
    const g = by.get(r.group_id) ?? { slots: [] as GroupSlot[], from: r.f as string, to: r.t as string };
    if (!g.slots.some((s) => s.weekday === r.weekday && s.start === r.start)) g.slots.push({ weekday: r.weekday, start: r.start, end: r.end });
    if (r.f < g.from) g.from = r.f;
    if (r.t > g.to) g.to = r.t;
    by.set(r.group_id, g);
  }
  return by;
}

export function scheduleText(slots: GroupSlot[], locale: 'sq' | 'en') {
  return slots.map((s) => `${WEEKDAYS[locale][s.weekday - 1]} ${s.start}–${s.end}`).join(', ');
}

/** Courses open for enrollment: groups with classes planned from today on. */
export async function enrollmentOptions(db: Db, today: string): Promise<EnrollmentOptions> {
  const org = await one(db, `SELECT name FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  const slots = await groupSlots(db, today);
  const groups = (await many(db,
    `SELECT g.id, g.name, g.program_id AS "programId", p.name AS "programName", g.campus_id AS "campusId", c.name AS "campusName",
            g.fee_cents::int AS "feeCents", g.capacity,
            g.capacity - (SELECT count(*)::int FROM enrollments e WHERE e.group_id = g.id AND e.status = 'active') AS "seatsLeft"
     FROM groups g JOIN programs p ON p.id = g.program_id JOIN campuses c ON c.id = g.campus_id ORDER BY p.name, g.name`))
    .filter((g) => slots.has(g.id))
    .map((g) => ({ ...g, slots: slots.get(g.id)!.slots, startsOn: slots.get(g.id)!.from, endsOn: slots.get(g.id)!.to }));
  const contract = await maybeOne(db, `SELECT max(version) AS v FROM contract_templates`);
  return {
    school: org.name,
    programs: await many(db, `SELECT id, name FROM programs ORDER BY name`),
    campuses: await many(db, `SELECT id, name FROM campuses ORDER BY name`),
    groups, contractVersion: contract?.v ?? null, maxInstallments: MAX_INSTALLMENTS,
  };
}

// ------------------------------------------------------------------ applicant

export async function startApplication(db: Db, orgId: string, input: z.infer<typeof S.StartApplicationInput>, now: Date) {
  const email = normalizeEmail(input.email)!;
  const open = await maybeOne(db, `SELECT id FROM enrollment_applications WHERE email = $1 AND status = 'draft' AND expires_at > $2`, [email, now]);
  // The open draft's token is never handed to whoever types the email; the owner resumes with the code.
  if (open) throw conflict('draft_exists', 'An application with this email is in progress. Continue it with your resume code.');
  const token = newToken();
  const code = newCode();
  const n = await nextCounter(db, orgId, 'application');
  const number = `APP-${String(n).padStart(5, '0')}`;
  const lead = await intake(db, orgId, {
    source: 'web_form', firstName: email.split('@')[0]!, email, phone: input.phone, consentContact: true, message: `Online application ${number}`,
  }, now);
  const app = await one(db,
    `INSERT INTO enrollment_applications (org_id, number, token_hash, code_hash, email, phone, lead_id, created_at, updated_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9) RETURNING id`,
    [orgId, number, sha256(token), sha256(code), email, normalizePhone(input.phone), lead.id, now, new Date(now.getTime() + DRAFT_DAYS * 86400_000)]);
  await event(db, orgId, app.id, 'started', now);
  return { token, code, application: await applicationView(db, app.id) };
}

/** Email plus resume code gives a fresh token for the newest open application; the old token stops working. */
export async function resumeApplication(db: Db, input: z.infer<typeof S.ResumeApplicationInput>, now: Date) {
  const app = await maybeOne(db,
    `SELECT id, org_id FROM enrollment_applications WHERE email = $1 AND code_hash = $2 AND status IN ('draft','review','completed') AND expires_at > $3
     ORDER BY created_at DESC LIMIT 1`, [normalizeEmail(input.email), sha256(input.code.toUpperCase().replace(/[\s-]/g, '')), now]);
  if (!app) throw notFound('Application');
  const token = newToken();
  await db.query(`UPDATE enrollment_applications SET token_hash = $2 WHERE id = $1`, [app.id, sha256(token)]);
  await event(db, app.org_id, app.id, 'resumed', now);
  return { token, application: await applicationView(db, app.id) };
}

async function loadApp(db: Db, id: string, lock = false) {
  const a = await maybeOne(db, `SELECT * FROM enrollment_applications WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!a) throw notFound('Application');
  return a;
}
const isMinor = (a: { data: ApplicationPatch }, today: string) => (a.data.student ? ageOn(a.data.student.dateOfBirth, today) < ADULT_AGE : null);

export async function applicationView(db: Db, id: string, today?: string): Promise<ApplicationView> {
  const a = await loadApp(db, id);
  const documents = await many(db, `SELECT id, kind, filename, size_bytes AS "sizeBytes" FROM application_documents WHERE application_id = $1 ORDER BY created_at`, [id]);
  const contract = a.contract_id ? await maybeOne(db, `SELECT version FROM contract_templates WHERE id = $1`, [a.contract_id]) : null;
  let result: ApplicationView['result'] = null;
  if (a.status === 'completed') {
    const inv = a.invoice_id ? await one(db, `SELECT number, total_cents::int AS total FROM invoices WHERE id = $1`, [a.invoice_id]) : null;
    const inst = a.invoice_id ? await many(db,
      `SELECT seq, to_char(due_date, 'YYYY-MM-DD') AS "dueDate", amount_cents::int AS "amountCents" FROM invoice_installments WHERE invoice_id = $1 ORDER BY seq`, [a.invoice_id]) : [];
    const paid = a.invoice_id ? Number((await one(db, `SELECT coalesce(sum(amount_cents),0)::int AS p FROM payment_allocations WHERE invoice_id = $1`, [a.invoice_id])).p) : 0;
    const st = await one(db, `SELECT student_number FROM students WHERE id = $1`, [a.student_id]);
    const g = a.group_id ? await one(db, `SELECT name FROM groups WHERE id = $1`, [a.group_id]) : null;
    const slots = a.group_id ? (await groupSlots(db, '1900-01-01')).get(a.group_id)?.slots ?? [] : [];
    const accountEmail = a.data.guardian?.email ?? a.data.student?.email ?? a.email;
    result = {
      studentNumber: st.student_number, invoiceNumber: inv?.number ?? null, totalCents: inv?.total ?? 0, installments: inst,
      outstandingCents: (inv?.total ?? 0) - paid, schedule: scheduleText(slots, 'sq'), groupName: g?.name ?? '', accountEmail,
    };
  }
  return {
    id: a.id, number: a.number, status: a.status, reviewReason: a.review_reason, step: a.step, email: a.email, phone: a.phone,
    data: a.data, installments: a.installments, paymentChoice: a.payment_choice, groupId: a.group_id,
    signedAt: a.signed_at, signerName: a.signer_name, contractVersion: contract?.version ?? null,
    minor: today ? isMinor(a, today) : a.data.student ? ageOn(a.data.student.dateOfBirth, new Date().toISOString().slice(0, 10)) < ADULT_AGE : null,
    documents, result, expiresAt: a.expires_at,
  };
}

export async function patchApplication(db: Db, id: string, patch: ApplicationPatch, now: Date, today: string) {
  const a = await loadApp(db, id, true);
  if (a.status !== 'draft') throw conflict('application_submitted', 'The application was already submitted');
  const data: ApplicationPatch = { ...a.data };
  if (patch.student) data.student = patch.student;
  if (patch.guardian !== undefined) data.guardian = patch.guardian ?? undefined;
  if (patch.preferences) data.preferences = patch.preferences;
  let groupId: string | null = a.group_id;
  if (patch.preferences) {
    groupId = patch.preferences.groupId ?? null;
    if (groupId && !(await maybeOne(db, `SELECT 1 FROM groups WHERE id = $1`, [groupId]))) throw notFound('Group');
  }
  if (data.student && ageOn(data.student.dateOfBirth, today) < 3) throw badRequest('invalid_date_of_birth', 'Check the date of birth');
  // Anything the contract shows changed: the earlier signature no longer covers it.
  const contractChanged = !!a.signed_at && (patch.student || patch.guardian !== undefined || groupId !== a.group_id || (patch.installments && patch.installments !== a.installments));
  await db.query(
    `UPDATE enrollment_applications SET data = $2, group_id = $3, installments = coalesce($4, installments), step = coalesce($5, step), updated_at = $6,
       signed_at = CASE WHEN $7 THEN NULL ELSE signed_at END, signer_name = CASE WHEN $7 THEN NULL ELSE signer_name END,
       contract_text = CASE WHEN $7 THEN NULL ELSE contract_text END, contract_sha256 = CASE WHEN $7 THEN NULL ELSE contract_sha256 END
     WHERE id = $1`,
    [id, JSON.stringify(data), groupId, patch.installments ?? null, patch.step ?? null, now, contractChanged]);
  if (contractChanged) await event(db, a.org_id, id, 'signature_cleared', now);
  // Keep the admissions lead's name in step with the application, so staff can follow up on an unfinished one.
  if (patch.student && a.lead_id) {
    await db.query(`UPDATE leads SET first_name = $2, last_name = $3, date_of_birth = $4, updated_at = $5 WHERE id = $1 AND student_id IS NULL`,
      [a.lead_id, patch.student.firstName, patch.student.lastName, patch.student.dateOfBirth, now]);
  }
  return applicationView(db, id, today);
}

export async function addDocument(db: Db, storage: ObjectStorage, id: string, input: z.infer<typeof S.ApplicationDocumentInput>, now: Date) {
  const a = await loadApp(db, id, true);
  if (a.status !== 'draft') throw conflict('application_submitted', 'The application was already submitted');
  const count = await one(db, `SELECT count(*)::int AS n FROM application_documents WHERE application_id = $1`, [id]);
  if (count.n >= 6) throw conflict('too_many_documents', 'At most 6 files per application');
  const data = Buffer.from(input.dataBase64, 'base64');
  if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) throw badRequest('file_size', 'Files must be between 1 byte and 5 MB');
  if (!ALLOWED_TYPES[input.contentType]?.(data)) throw badRequest('file_type_mismatch', 'The file content does not match its type. Allowed: JPEG, PNG, PDF.');
  const key = `${a.org_id}/${randomUUID()}`;
  await storage.put(key, data);
  await db.query(
    `INSERT INTO application_documents (org_id, application_id, kind, filename, content_type, size_bytes, sha256, storage_key, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [a.org_id, id, input.kind, input.filename.replace(/[^\p{L}\p{N}._ -]/gu, '_'), input.contentType, data.length, sha256(data), key, now]);
  await event(db, a.org_id, id, 'document_added', now, null, { kind: input.kind });
  return applicationView(db, id);
}

export async function removeDocument(db: Db, id: string, docId: string) {
  const a = await loadApp(db, id, true);
  if (a.status !== 'draft') throw conflict('application_submitted', 'The application was already submitted');
  const r = await db.query(`DELETE FROM application_documents WHERE id = $1 AND application_id = $2`, [docId, id]);
  if (!r.rowCount) throw notFound('Document');
  return applicationView(db, id);
}

const money = (c: number) => `${(c / 100).toFixed(2).replace('.', ',')} EUR`;

/** The contract as the signer will see it: newest template filled with this application's details. */
export async function contractFor(db: Db, id: string, today: string) {
  const a = await loadApp(db, id);
  const s = a.data.student;
  if (!s) throw badRequest('student_missing', 'Fill in the student details first');
  const minor = ageOn(s.dateOfBirth, today) < ADULT_AGE;
  if (minor && !a.data.guardian) throw badRequest('guardian_required', 'A parent or legal guardian must be named for a student under 18');
  if (!a.group_id) throw badRequest('group_missing', 'Choose a course group first');
  const tpl = await maybeOne(db, `SELECT id, version, title, body FROM contract_templates ORDER BY version DESC LIMIT 1`);
  if (!tpl) throw new ApiError(409, 'no_contract', 'The school has not published an enrollment contract yet');
  const g = await one(db,
    `SELECT g.name, g.fee_cents::int AS fee, p.name AS program, c.name AS campus, o.name AS school
     FROM groups g JOIN programs p ON p.id = g.program_id JOIN campuses c ON c.id = g.campus_id JOIN organizations o ON o.id = g.org_id WHERE g.id = $1`, [a.group_id]);
  const slots = (await groupSlots(db, '1900-01-01')).get(a.group_id)?.slots ?? [];
  const text = renderContract(tpl.body, {
    school: g.school, student: `${s.firstName} ${s.lastName}`, dateOfBirth: s.dateOfBirth,
    guardian: a.data.guardian?.fullName ?? '—', program: g.program, group: g.name, campus: g.campus,
    schedule: scheduleText(slots, 'sq'), fee: money(g.fee), installments: String(a.installments), date: today,
  });
  return { contractId: tpl.id as string, version: tpl.version as number, title: tpl.title as string, text, sha256: sha256(`${tpl.title}\n${text}`), minor };
}

export async function signContract(db: Db, id: string, input: z.infer<typeof S.SignContractInput>, now: Date, today: string, client: { ip: string; userAgent: string }) {
  const a = await loadApp(db, id, true);
  if (a.status !== 'draft') throw conflict('application_submitted', 'The application was already submitted');
  const c = await contractFor(db, id, today);
  if (c.sha256 !== input.contractSha256) throw conflict('contract_changed', 'The contract text changed; read it again before signing');
  const s = a.data.student!;
  if (c.minor) {
    // A minor cannot sign; the guardian named on the application signs with their own name.
    if (input.relationship === 'self' || !sameName(input.signerName, a.data.guardian!.fullName)) {
      throw badRequest('signer_must_be_guardian', 'For a student under 18 the named parent or guardian signs with their full name');
    }
  } else if (input.relationship !== 'self' || !sameName(input.signerName, `${s.firstName} ${s.lastName}`)) {
    throw badRequest('signer_must_be_student', 'An adult student signs their own contract with their full name');
  }
  await db.query(
    `UPDATE enrollment_applications SET contract_id = $2, contract_text = $3, contract_sha256 = $4, signer_name = $5, signer_relationship = $6,
       signed_at = $7, signed_ip = $8, signed_user_agent = $9, step = 'payment', updated_at = $7 WHERE id = $1`,
    [id, c.contractId, c.text, c.sha256, input.signerName, input.relationship, now, client.ip, client.userAgent.slice(0, 300)]);
  await event(db, a.org_id, id, 'signed', now, null, { version: c.version, sha256: c.sha256, relationship: input.relationship });
  return applicationView(db, id, today);
}

/** Checks, then completes or sends to review. Duplicate enrollment is refused outright. */
export async function submitApplication(db: Db, storage: ObjectStorage, id: string, input: z.infer<typeof S.SubmitApplicationInput>, now: Date, today: string) {
  const a = await loadApp(db, id, true);
  if (a.status !== 'draft') throw conflict('application_submitted', 'The application was already submitted');
  const s = a.data.student;
  if (!s) throw badRequest('student_missing', 'Fill in the student details');
  if (!a.signed_at) throw badRequest('not_signed', 'Sign the contract first');
  const c = await contractFor(db, id, today);
  if (c.sha256 !== a.contract_sha256) throw conflict('contract_changed', 'The contract changed since it was signed; read and sign it again');
  const docs = await many(db, `SELECT kind FROM application_documents WHERE application_id = $1`, [id]);
  if (!docs.some((d) => d.kind === 'id_document')) throw badRequest('id_document_required', 'Upload an identity document of the student');

  const twin = await maybeOne(db,
    `SELECT number FROM enrollment_applications WHERE id <> $1 AND status IN ('review','completed') AND group_id = $2
       AND lower(data->'student'->>'firstName') = lower($3) AND lower(data->'student'->>'lastName') = lower($4) AND data->'student'->>'dateOfBirth' = $5`,
    [id, a.group_id, s.firstName, s.lastName, s.dateOfBirth]);
  if (twin) throw conflict('duplicate_application', `This student already has an application for this course (${twin.number})`);
  const dups = await findDuplicates(db, { firstName: s.firstName, lastName: s.lastName, dateOfBirth: s.dateOfBirth, email: s.email, phone: s.phone, campusId: '' });
  for (const d of dups) {
    const enrolled = await maybeOne(db, `SELECT 1 FROM enrollments WHERE student_id = $1 AND group_id = $2 AND status = 'active'`, [d.id, a.group_id]);
    if (enrolled) throw conflict('already_enrolled', 'This student is already enrolled in this course');
  }
  const seats = await one(db,
    `SELECT g.capacity - (SELECT count(*)::int FROM enrollments e WHERE e.group_id = g.id AND e.status = 'active') AS left FROM groups g WHERE g.id = $1`, [a.group_id]);
  await db.query(`UPDATE enrollment_applications SET payment_choice = $2, submitted_at = $3, updated_at = $3 WHERE id = $1`, [id, input.paymentChoice, now]);
  await event(db, a.org_id, id, 'submitted', now, null, { paymentChoice: input.paymentChoice });
  const reason = dups.length ? 'possible_existing_student' : seats.left <= 0 ? 'group_full' : null;
  if (reason) {
    await db.query(`UPDATE enrollment_applications SET status = 'review', review_reason = $2, step = 'done' WHERE id = $1`, [id, reason]);
    await event(db, a.org_id, id, 'review', now, null, { reason });
    if (a.lead_id) {
      await db.query(`UPDATE leads SET stage = 'applied', updated_at = $2 WHERE id = $1 AND stage IN ('new','contacted','appointment')`, [a.lead_id, now]);
    }
    await enqueue(db, a.org_id, 'application_review', `application_review:${id}`, { title: a.number, reason });
    return applicationView(db, id, today);
  }
  await complete(db, storage, systemPrincipal(a.org_id), id, {}, now, today);
  return applicationView(db, id, today);
}

/** Creates (or links) the student, enrolls and invoices, authorizes the guardian, invites the account holder and sends the timetable. */
async function complete(db: Db, storage: ObjectStorage, p: Principal, id: string, opts: z.infer<typeof S.CompleteApplicationInput>, now: Date, today: string) {
  const a = await loadApp(db, id, true);
  const s = a.data.student as NonNullable<ApplicationPatch['student']>;
  const g = a.data.guardian;
  const groupId = opts.groupId ?? a.group_id;
  if (!groupId) throw badRequest('group_missing', 'Choose a group');
  const group = await one(db, `SELECT g.id, g.name, g.campus_id FROM groups g WHERE g.id = $1`, [groupId]);
  let studentId = opts.existingStudentId ?? null;
  let studentNumber: string;
  if (studentId) {
    const st = await maybeOne(db, `SELECT student_number FROM students WHERE id = $1`, [studentId]);
    if (!st) throw notFound('Student');
    studentNumber = st.student_number;
  } else {
    const created = await createStudent(db, p, {
      firstName: s.firstName, lastName: s.lastName, dateOfBirth: s.dateOfBirth, campusId: group.campus_id,
      email: s.email ?? (g ? undefined : a.email), phone: s.phone ?? (g ? undefined : a.phone ?? undefined), confirmDuplicate: opts.confirmDuplicate ?? true,
    });
    if ('duplicates' in created) throw conflict('possible_duplicate', 'A student with these details may exist', created);
    studentId = created.student.id;
    studentNumber = created.student.studentNumber;
  }
  const slots = (await groupSlots(db, '1900-01-01')).get(groupId);
  const startDate = slots && slots.from > today ? slots.from : today;
  const enr = await enrollStudent(db, p, studentId, { groupId, startDate, installments: a.installments }, today);

  // The person who signs is the account holder: the guardian for a minor (or when named), else the adult student.
  let holder: { id: string; locale: string } | null = null;
  if (g) {
    const found = await maybeOne<{ id: string; locale: string }>(db, `SELECT id, locale FROM users WHERE lower(email) = lower($1)`, [g.email]);
    const guardian = found ?? await one<{ id: string; locale: string }>(db, `INSERT INTO users (email, full_name, phone) VALUES ($1, $2, $3) RETURNING id, locale`, [g.email, g.fullName, normalizePhone(g.phone)]);
    holder = guardian;
    const link = await maybeOne(db, `SELECT id FROM guardian_links WHERE student_id = $1 AND guardian_user_id = $2 AND status <> 'revoked'`, [studentId, guardian.id]);
    if (!link) {
      // A new student's record was created from this signed application, so the signer is authorized as its guardian.
      // For a student already on record (staff-linked), the link stays pending until staff verify it.
      const verified = !opts.existingStudentId;
      const l = await one(db,
        `INSERT INTO guardian_links (org_id, student_id, guardian_user_id, relationship, is_payer, status, verified_at, verified_by, verification_method)
         VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8) RETURNING id`,
        [a.org_id, studentId, guardian.id, g.relationship, verified ? 'verified' : 'pending', verified ? now : null, verified ? p.userId : null, verified ? 'online_contract_signed' : null]);
      await audit(db, a.org_id, p.userId, 'guardian_link.created', 'guardian_link', l.id, { studentId, via: 'online_enrollment', verified });
      if (verified) {
        await db.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'guardian') ON CONFLICT (org_id, user_id, role) DO UPDATE SET status = 'active'`, [a.org_id, guardian.id]);
      }
    }
  } else {
    const email = s.email ?? a.email;
    const st = await one(db, `SELECT user_id FROM students WHERE id = $1`, [studentId]);
    if (!st.user_id) {
      const found = await maybeOne<{ id: string; locale: string }>(db, `SELECT id, locale FROM users WHERE lower(email) = lower($1)`, [email]);
      const taken = found && (await maybeOne(db, `SELECT 1 FROM students WHERE user_id = $1`, [found.id]));
      if (!taken) {
        const user = found ?? await one<{ id: string; locale: string }>(db, `INSERT INTO users (email, full_name, phone) VALUES ($1, $2, $3) RETURNING id, locale`, [email, `${s.firstName} ${s.lastName}`, normalizePhone(s.phone ?? a.phone)]);
        holder = user;
        await db.query(`UPDATE students SET user_id = $2 WHERE id = $1`, [studentId, user.id]);
        await db.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'student') ON CONFLICT (org_id, user_id, role) DO UPDATE SET status = 'active'`, [a.org_id, user.id]);
      }
    }
  }
  if (holder) await inviteIfNoPassword(db, a.org_id, holder.id, p.userId, now);

  // Documents and the signed contract move to the student's record.
  for (const d of await many(db, `SELECT * FROM application_documents WHERE application_id = $1`, [id])) {
    await db.query(
      `INSERT INTO student_documents (org_id, student_id, kind, filename, content_type, size_bytes, sha256, storage_key, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [a.org_id, studentId, d.kind, d.filename, d.content_type, d.size_bytes, d.sha256, d.storage_key, p.userId]);
  }
  const contract = await one(db, `SELECT version, title FROM contract_templates WHERE id = $1`, [a.contract_id]);
  const pdf = contractPdf(contract.title, contract.version, a.contract_text, {
    signer: a.signer_name, relationship: a.signer_relationship, at: new Date(a.signed_at).toISOString(), ip: a.signed_ip, sha: a.contract_sha256, number: a.number,
  });
  const key = `${a.org_id}/${randomUUID()}`;
  await storage.put(key, pdf);
  await db.query(
    `INSERT INTO student_documents (org_id, student_id, kind, filename, content_type, size_bytes, sha256, storage_key, uploaded_by)
     VALUES ($1,$2,'contract',$3,'application/pdf',$4,$5,$6,$7)`,
    [a.org_id, studentId, `Kontrata-${a.number}-v${contract.version}.pdf`, pdf.length, sha256(pdf), key, p.userId]);

  if (a.lead_id) {
    const lead = await one(db, `SELECT stage FROM leads WHERE id = $1 FOR UPDATE`, [a.lead_id]);
    if (lead.stage !== 'enrolled') {
      await db.query(`UPDATE leads SET student_id = $2, stage = 'enrolled', converted_at = $3, updated_at = $3, lost_reason = NULL WHERE id = $1`, [a.lead_id, studentId, now]);
      await db.query(`UPDATE lead_tasks SET done_at = $2 WHERE lead_id = $1 AND done_at IS NULL`, [a.lead_id, now]);
      await db.query(`INSERT INTO lead_activities (org_id, lead_id, kind, data, actor_user_id, at) VALUES ($1,$2,'conversion',$3,$4,$5)`,
        [a.org_id, a.lead_id, JSON.stringify({ studentId, studentNumber, from: lead.stage, application: a.number }), p.userId, now]);
    }
  }
  await db.query(
    `UPDATE enrollment_applications SET status = 'completed', step = 'done', group_id = $2, student_id = $3, enrollment_id = $4, invoice_id = $5,
       completed_at = $6, decided_by = $7, updated_at = $6, review_reason = NULL WHERE id = $1`,
    [id, groupId, studentId, enr.enrollmentId, enr.invoiceId, now, p.userId]);
  await event(db, a.org_id, id, 'completed', now, p.userId, { studentId, enrollmentId: enr.enrollmentId, invoiceId: enr.invoiceId });
  if (holder) {
    const loc = holder.locale === 'en' ? 'en' : 'sq';
    await enqueue(db, a.org_id, 'enrollment_confirmed', `enrollment_confirmed:${id}`,
      { recipientUserId: holder.id, title: `${s.firstName} ${s.lastName}: ${group.name}`, reason: scheduleText(slots?.slots ?? [], loc), date: startDate });
  }
}

function wrap(text: string, width = 95): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/)) {
      if ((line + ' ' + w).trim().length > width) { out.push(line); line = w; } else line = `${line} ${w}`.trim();
    }
    out.push(line);
  }
  return out;
}

function contractPdf(title: string, version: number, text: string, sig: { signer: string; relationship: string; at: string; ip: string; sha: string; number: string }): Buffer {
  const lines: PdfLine[] = [{ text: title, bold: true, size: 14 }, { text: `Version ${version} · ${sig.number}`, size: 9, gap: 4 }];
  for (const l of wrap(text)) lines.push({ text: l, size: 10, gap: 2 });
  lines.push(
    { text: 'Nënshkrimi elektronik / Electronic signature', bold: true, gap: 16 },
    { text: `${sig.signer} (${sig.relationship}) · ${sig.at} · IP ${sig.ip}`, size: 9, gap: 4 },
    { text: `SHA-256: ${sig.sha}`, size: 8, gap: 2 },
  );
  return renderPdf(lines, 'Nënshkruar në internet nga regjistrimi online (pilot).');
}

/** Sandbox card payment of the next due installment. No real card is charged. */
export async function paySandbox(db: Db, id: string, now: Date) {
  const a = await loadApp(db, id, true);
  if (a.status !== 'completed' || !a.invoice_id) throw conflict('not_completed', 'The enrollment is not complete yet');
  if (a.payment_choice !== 'card_sandbox') throw conflict('pay_at_school', 'Payment was set to pay at the school');
  const inst = await many(db, `SELECT seq, amount_cents::int AS amount FROM invoice_installments WHERE invoice_id = $1 ORDER BY seq`, [a.invoice_id]);
  const paid = Number((await one(db, `SELECT coalesce(sum(amount_cents),0)::int AS p FROM payment_allocations WHERE invoice_id = $1`, [a.invoice_id])).p);
  let cum = 0;
  const next = inst.find((i) => (cum += i.amount) > paid);
  if (!next) throw conflict('nothing_due', 'Nothing is left to pay');
  await applySandboxCardPayment(db, a.org_id, {
    eventId: `application:${id}:${next.seq}`, type: 'payment.succeeded', orgSlug: '', invoiceId: a.invoice_id, amountCents: cum - paid, occurredAt: now.toISOString(),
  });
  await event(db, a.org_id, id, 'paid_sandbox', now, null, { seq: next.seq, amountCents: cum - paid });
  return applicationView(db, id);
}

// ------------------------------------------------------------------ staff

export async function listApplications(db: Db, status?: string) {
  return many(db,
    `SELECT a.id, a.number, a.status, a.review_reason AS "reviewReason", a.step, a.email,
       trim(coalesce(a.data->'student'->>'firstName','') || ' ' || coalesce(a.data->'student'->>'lastName','')) AS "studentName",
       g.name AS "groupName", a.signed_at AS "signedAt", a.submitted_at AS "submittedAt", a.updated_at AS "updatedAt", a.expires_at AS "expiresAt",
       s.student_number AS "studentNumber"
     FROM enrollment_applications a LEFT JOIN groups g ON g.id = a.group_id LEFT JOIN students s ON s.id = a.student_id
     WHERE ($1::text IS NULL OR a.status = $1) ORDER BY a.updated_at DESC LIMIT 300`, [status ?? null]);
}

export async function staffApplication(db: Db, id: string, today: string) {
  const view = await applicationView(db, id, today);
  const a = await loadApp(db, id);
  const events = await many(db,
    `SELECT e.kind, e.data, e.at, u.full_name AS "actorName" FROM application_events e LEFT JOIN users u ON u.id = e.actor_user_id
     WHERE e.application_id = $1 ORDER BY e.seq`, [id]);
  const s = a.data.student;
  const candidates = s && a.status === 'review'
    ? await findDuplicates(db, { firstName: s.firstName, lastName: s.lastName, dateOfBirth: s.dateOfBirth, email: s.email, phone: s.phone, campusId: '' })
    : [];
  return { ...view, events, candidates, contractText: a.contract_text, signedIp: a.signed_ip, leadId: a.lead_id, studentId: a.student_id };
}

export async function staffComplete(db: Db, storage: ObjectStorage, p: Principal, id: string, input: z.infer<typeof S.CompleteApplicationInput>, now: Date, today: string) {
  const a = await loadApp(db, id, true);
  if (a.status !== 'review') throw conflict('not_in_review', 'Only an application in review can be completed by staff');
  if (a.review_reason === 'possible_existing_student' && !input.existingStudentId && !input.confirmDuplicate) {
    throw badRequest('decide_duplicate', 'Link the existing student or confirm that this is a different person');
  }
  await complete(db, storage, p, id, { ...input, confirmDuplicate: input.existingStudentId ? undefined : true }, now, today);
  await audit(db, p.orgId, p.userId, 'application.completed', 'enrollment_application', id, { existingStudentId: input.existingStudentId ?? null });
  return staffApplication(db, id, today);
}

export async function rejectApplication(db: Db, p: Principal, id: string, reason: string, now: Date, today: string) {
  const a = await loadApp(db, id, true);
  if (!['draft', 'review'].includes(a.status)) throw conflict('application_closed', 'The application is already closed');
  await db.query(`UPDATE enrollment_applications SET status = 'rejected', review_reason = $2, decided_by = $3, updated_at = $4 WHERE id = $1`, [id, reason, p.userId, now]);
  await event(db, a.org_id, id, 'rejected', now, p.userId, { reason });
  await audit(db, p.orgId, p.userId, 'application.rejected', 'enrollment_application', id, {});
  return staffApplication(db, id, today);
}

export async function listContracts(db: Db) {
  return many(db, `SELECT c.id, c.version, c.title, c.body, c.created_at AS "createdAt", u.full_name AS "createdBy" FROM contract_templates c LEFT JOIN users u ON u.id = c.created_by ORDER BY c.version DESC`);
}

/** A new version; earlier signatures keep the exact text they signed. */
export async function publishContract(db: Db, p: Principal, input: z.infer<typeof S.ContractTemplateInput>, now: Date) {
  const v = await one(db, `SELECT coalesce(max(version), 0) + 1 AS v FROM contract_templates`);
  const r = await one(db, `INSERT INTO contract_templates (org_id, version, title, body, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [p.orgId, v.v, input.title, input.body, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'contract_template.published', 'contract_template', r.id, { version: v.v });
  return listContracts(db);
}
