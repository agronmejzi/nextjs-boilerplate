/**
 * Employee self-service cases (requirement 32).
 *
 * Who sees a case:
 * - the requester (never internal notes), the owner, the colleague named in a shift swap (summary only);
 * - HR (hr.manage) for non-sensitive cases, and the requester's manager (hr.read) for their team's non-sensitive cases;
 * - sensitive cases (concerns, resignations) only the requester, the owner and people with hr.restricted.
 * Closing a case never changes attendance or pay by itself: HR applies a time correction through
 * the attendance screen and pay changes through payroll, both with their own audit trail.
 */
import { randomUUID } from 'node:crypto';
import {
  CLOSED_CASE_STATUSES, MANAGER_CASE_CATEGORIES, PAY_CASE_CATEGORIES, ROLE_PERMISSIONS, SENSITIVE_CASE_CATEGORIES,
  type HrCaseCategory, type HrCaseInput, type Role,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, type ObjectStorage } from '../storage';
import { audit, enqueue, nextCounter } from './audit';
import { ensureProfile } from './hr';
import { renderPdf } from '../docs/pdf';

type Attachment = NonNullable<HrCaseInput['attachment']>;
const rolesWith = (perm: string) => (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => (ROLE_PERMISSIONS[r] as readonly string[]).includes(perm));

async function firstWithRole(db: Db, roles: string[]): Promise<string | null> {
  const r = await maybeOne(db, `SELECT u.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.status = 'active' AND m.role = ANY($1) ORDER BY u.full_name LIMIT 1`, [roles]);
  return r?.id ?? null;
}

/** Default owner: finance for pay, the manager for schedule matters, HR for the rest and for sensitive cases. */
async function defaultOwner(db: Db, category: HrCaseCategory, managerUserId: string | null, requesterId: string): Promise<string | null> {
  const hr = await firstWithRole(db, rolesWith('hr.restricted'));
  let owner: string | null = null;
  if (SENSITIVE_CASE_CATEGORIES.includes(category)) owner = hr;
  else if (PAY_CASE_CATEGORIES.includes(category)) owner = (await firstWithRole(db, ['finance'])) ?? hr;
  else if (MANAGER_CASE_CATEGORIES.includes(category)) owner = managerUserId ?? hr;
  else owner = hr;
  return owner === requesterId ? (managerUserId !== requesterId ? managerUserId : null) ?? hr : owner;
}

async function storeAttachment(db: Db, p: Principal, storage: ObjectStorage, caseId: string, doc: Attachment, now: Date) {
  const data = Buffer.from(doc.dataBase64, 'base64');
  if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) throw badRequest('file_size', 'Files must be between 1 byte and 5 MB');
  if (!ALLOWED_TYPES[doc.contentType]?.(data)) throw badRequest('file_type_mismatch', 'The file content does not match its type. Allowed: JPEG, PNG, PDF.');
  const key = `${p.orgId}/${randomUUID()}`;
  await storage.put(key, data);
  const r = await one(
    db,
    `INSERT INTO hr_case_attachments (org_id, case_id, filename, content_type, size_bytes, storage_key, uploaded_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [p.orgId, caseId, doc.filename.replace(/[^\p{L}\p{N}._ -]/gu, '_'), doc.contentType, data.length, key, p.userId, now],
  );
  await event(db, p.orgId, caseId, 'attachment', p.userId, now, doc.filename);
  return r.id as string;
}

async function event(db: Db, orgId: string, caseId: string, action: string, actor: string, now: Date, note?: string | null, opts: { status?: string; internal?: boolean } = {}) {
  await db.query(
    `INSERT INTO hr_case_events (org_id, case_id, action, status, note, internal, actor_id, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [orgId, caseId, action, opts.status ?? null, note ?? null, opts.internal ?? false, actor, now],
  );
}

async function notify(db: Db, orgId: string, caseId: string, number: string, userId: string | null, tag: string) {
  if (!userId) return;
  await enqueue(db, orgId, 'hr_case_update', `hr_case:${caseId}:${tag}:${userId}`, { recipientUserId: userId, title: number });
}

interface CaseRow {
  id: string; number: string; requester_id: string; category: HrCaseCategory; sensitive: boolean; owner_user_id: string | null;
  related_user_id: string | null; status: string; manager_user_id: string | null;
}

async function loadCase(db: Db, id: string): Promise<CaseRow> {
  const c = await maybeOne<CaseRow>(
    db,
    `SELECT c.*, sp.manager_user_id FROM hr_cases c LEFT JOIN staff_profiles sp ON sp.user_id = c.requester_id WHERE c.id = $1`,
    [id],
  );
  if (!c) throw notFound('Request');
  return c;
}

type Access = 'requester' | 'owner' | 'hr' | 'manager' | 'counterpart' | null;

function accessTo(p: Principal, c: CaseRow): Access {
  if (c.owner_user_id === p.userId) return 'owner';
  if (c.requester_id === p.userId) return 'requester';
  if (c.sensitive) return hasPermission(p, 'hr.restricted') ? 'hr' : null;
  if (hasPermission(p, 'hr.manage')) return 'hr';
  if (c.manager_user_id === p.userId && hasPermission(p, 'hr.read')) return 'manager';
  if (c.related_user_id === p.userId) return 'counterpart';
  return null;
}

const staffSide = (a: Access) => a === 'owner' || a === 'hr';

export async function createCase(db: Db, p: Principal, storage: ObjectStorage, input: HrCaseInput, now: Date) {
  const prof = await ensureProfile(db, p.orgId, p.userId);
  if (input.relatedUserId) {
    if (input.relatedUserId === p.userId) throw badRequest('self_swap', 'Choose a colleague, not yourself');
    const ok = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role IN ('org_admin','manager','teacher','finance')`, [input.relatedUserId]);
    if (!ok) throw notFound('Colleague');
  }
  const sensitive = SENSITIVE_CASE_CATEGORIES.includes(input.category);
  const owner = await defaultOwner(db, input.category, prof.manager_user_id, p.userId);
  const number = `HR-${String(await nextCounter(db, p.orgId, 'hr_case')).padStart(5, '0')}`;
  // A shift swap waits for the colleague before the owner acts on it.
  const r = await one(
    db,
    `INSERT INTO hr_cases (org_id, number, requester_id, category, subject, details, related_user_id, related_date, amount_cents, sensitive, owner_user_id, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'open', $12, $12) RETURNING id`,
    [p.orgId, number, p.userId, input.category, input.subject, input.details, input.relatedUserId ?? null, input.relatedDate ?? null,
      input.amountCents ?? null, sensitive, owner, now],
  );
  await event(db, p.orgId, r.id, 'created', p.userId, now, null, { status: 'open' });
  if (input.attachment) await storeAttachment(db, p, storage, r.id, input.attachment, now);
  await notify(db, p.orgId, r.id, number, owner, 'created');
  if (input.category === 'shift_swap') await notify(db, p.orgId, r.id, number, input.relatedUserId ?? null, 'swap');
  // Sensitive cases keep their subject out of the general audit payload.
  await audit(db, p.orgId, p.userId, 'hr_case.created', 'hr_case', r.id, { number, category: input.category, sensitive });
  return { id: r.id as string, number, status: 'open', ownerUserId: owner, sensitive };
}

const CASE_COLS = `c.id, c.number, c.category, c.subject, c.status, c.sensitive, c.requester_id AS "requesterId", ru.full_name AS "requesterName",
  c.owner_user_id AS "ownerUserId", ou.full_name AS "ownerName", c.related_user_id AS "relatedUserId", xu.full_name AS "relatedName",
  to_char(c.related_date, 'YYYY-MM-DD') AS "relatedDate", c.amount_cents AS "amountCents", c.created_at AS "createdAt", c.updated_at AS "updatedAt", c.closed_at AS "closedAt"`;
const CASE_FROM = `FROM hr_cases c JOIN users ru ON ru.id = c.requester_id LEFT JOIN users ou ON ou.id = c.owner_user_id LEFT JOIN users xu ON xu.id = c.related_user_id
  LEFT JOIN staff_profiles sp ON sp.user_id = c.requester_id`;

export async function listCases(db: Db, p: Principal, scope: 'mine' | 'assigned' | 'all', status?: string) {
  const rows = await many(
    db,
    `SELECT ${CASE_COLS}, sp.manager_user_id AS "managerUserId" ${CASE_FROM}
     WHERE ($1::text IS NULL OR c.status = $1) ORDER BY c.updated_at DESC LIMIT 500`,
    [status ?? null],
  );
  return rows.filter((r) => {
    const a = accessTo(p, { ...r, requester_id: r.requesterId, owner_user_id: r.ownerUserId, related_user_id: r.relatedUserId, manager_user_id: r.managerUserId } as CaseRow);
    if (scope === 'mine') return r.requesterId === p.userId || (r.relatedUserId === p.userId && a === 'counterpart');
    if (scope === 'assigned') return r.ownerUserId === p.userId;
    return a !== null && a !== 'requester' && a !== 'counterpart';
  }).map(({ managerUserId: _m, ...r }) => r);
}

export async function getCase(db: Db, p: Principal, id: string) {
  const c = await loadCase(db, id);
  const a = accessTo(p, c);
  if (!a) throw notFound('Request');
  const row = await one(db, `SELECT ${CASE_COLS}, c.details, c.resolution ${CASE_FROM} WHERE c.id = $1`, [id]);
  if (a === 'counterpart') {
    // The colleague in a swap sees what is asked of them, not the rest of the file.
    return { ...row, details: '', access: a, events: [], attachments: [] };
  }
  const events = await many(
    db,
    `SELECT e.action, e.status, e.note, e.internal, u.full_name AS "actor", e.at FROM hr_case_events e JOIN users u ON u.id = e.actor_id
     WHERE e.case_id = $1 AND ($2 OR NOT e.internal) ORDER BY e.at, e.seq`,
    [id, staffSide(a)],
  );
  const attachments = await many(db, `SELECT id, filename, content_type AS "contentType", size_bytes AS "sizeBytes", created_at AS "createdAt" FROM hr_case_attachments WHERE case_id = $1 ORDER BY created_at`, [id]);
  return { ...row, access: a, events, attachments };
}

export async function comment(db: Db, p: Principal, storage: ObjectStorage, id: string, input: { note: string; internal: boolean; attachment?: Attachment }, now: Date) {
  const c = await loadCase(db, id);
  const a = accessTo(p, c);
  if (!a || a === 'counterpart') throw notFound('Request');
  if (CLOSED_CASE_STATUSES.includes(c.status as never)) throw conflict('case_closed', 'This request is closed');
  if (input.internal && !staffSide(a)) throw forbidden('Only the owner and HR can add internal notes');
  await event(db, p.orgId, id, 'comment', p.userId, now, input.note, { internal: input.internal });
  if (input.attachment) await storeAttachment(db, p, storage, id, input.attachment, now);
  // A reply from the requester while HR waits for them puts the case back in progress.
  let status = c.status;
  if (a === 'requester' && c.status === 'waiting_requester') {
    status = 'in_progress';
    await event(db, p.orgId, id, 'status', p.userId, now, null, { status });
  }
  await db.query(`UPDATE hr_cases SET status = $2, updated_at = $3 WHERE id = $1`, [id, status, now]);
  if (!input.internal) {
    const tag = `comment:${now.getTime()}`;
    if (a === 'requester') await notify(db, p.orgId, id, c.number, c.owner_user_id, tag);
    else await notify(db, p.orgId, id, c.number, c.requester_id, tag);
  }
  return getCase(db, p, id);
}

export async function setStatus(db: Db, p: Principal, id: string, input: { status: string; note?: string }, now: Date) {
  const c = await loadCase(db, id);
  const a = accessTo(p, c);
  if (!staffSide(a)) throw forbidden('Only the owner or HR can change the status');
  if (c.requester_id === p.userId) throw forbidden('You cannot decide your own request');
  if (CLOSED_CASE_STATUSES.includes(c.status as never)) throw conflict('case_closed', 'This request is closed');
  if (c.category === 'shift_swap' && input.status === 'resolved') {
    const ok = await maybeOne(db, `SELECT 1 FROM hr_case_events WHERE case_id = $1 AND action = 'counterpart_accepted'`, [id]);
    if (!ok) throw conflict('counterpart_pending', 'The colleague has not accepted the swap');
  }
  const closed = CLOSED_CASE_STATUSES.includes(input.status as never);
  await db.query(
    `UPDATE hr_cases SET status = $2, resolution = CASE WHEN $4::boolean THEN $3::text ELSE resolution END, updated_at = $5::timestamptz, closed_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE NULL END WHERE id = $1`,
    [id, input.status, input.note ?? null, closed, now],
  );
  await event(db, p.orgId, id, 'status', p.userId, now, input.note ?? null, { status: input.status });
  await notify(db, p.orgId, id, c.number, c.requester_id, `status:${input.status}:${now.getTime()}`);
  await audit(db, p.orgId, p.userId, 'hr_case.status', 'hr_case', id, { status: input.status });
  return getCase(db, p, id);
}

export async function assign(db: Db, p: Principal, id: string, input: { ownerUserId: string; note?: string }, now: Date) {
  const c = await loadCase(db, id);
  if (!hasPermission(p, 'hr.manage') || (c.sensitive && !hasPermission(p, 'hr.restricted'))) throw forbidden('Only HR can reassign requests');
  if (input.ownerUserId === c.requester_id) throw badRequest('owner_is_requester', 'The requester cannot own their own request');
  const ok = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role IN ('org_admin','manager','finance')`, [input.ownerUserId]);
  if (!ok) throw badRequest('invalid_owner', 'Choose an administrator, manager or finance colleague');
  if (c.sensitive) {
    const r = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role = ANY($2)`, [input.ownerUserId, rolesWith('hr.restricted')]);
    if (!r) throw badRequest('owner_not_restricted', 'Sensitive requests stay with people who have restricted HR access');
  }
  await db.query(`UPDATE hr_cases SET owner_user_id = $2, updated_at = $3 WHERE id = $1`, [id, input.ownerUserId, now]);
  await event(db, p.orgId, id, 'assigned', p.userId, now, input.note ?? null, { internal: true });
  await notify(db, p.orgId, id, c.number, input.ownerUserId, `assigned:${now.getTime()}`);
  return getCase(db, p, id);
}

export async function withdrawCase(db: Db, p: Principal, id: string, now: Date) {
  const c = await loadCase(db, id);
  if (c.requester_id !== p.userId) throw forbidden('Only the requester can withdraw');
  if (CLOSED_CASE_STATUSES.includes(c.status as never)) throw conflict('case_closed', 'This request is closed');
  await db.query(`UPDATE hr_cases SET status = 'withdrawn', updated_at = $2, closed_at = $2 WHERE id = $1`, [id, now]);
  await event(db, p.orgId, id, 'status', p.userId, now, null, { status: 'withdrawn' });
  await notify(db, p.orgId, id, c.number, c.owner_user_id, 'withdrawn');
  return getCase(db, p, id);
}

export async function counterpartAnswer(db: Db, p: Principal, id: string, input: { accept: boolean; note?: string }, now: Date) {
  const c = await loadCase(db, id);
  if (c.category !== 'shift_swap' || c.related_user_id !== p.userId) throw notFound('Request');
  if (CLOSED_CASE_STATUSES.includes(c.status as never)) throw conflict('case_closed', 'This request is closed');
  if (await maybeOne(db, `SELECT 1 FROM hr_case_events WHERE case_id = $1 AND action IN ('counterpart_accepted','counterpart_declined')`, [id])) {
    throw conflict('already_answered', 'You already answered this swap');
  }
  await event(db, p.orgId, id, input.accept ? 'counterpart_accepted' : 'counterpart_declined', p.userId, now, input.note ?? null);
  await db.query(`UPDATE hr_cases SET updated_at = $2 WHERE id = $1`, [id, now]);
  await notify(db, p.orgId, id, c.number, c.requester_id, 'counterpart');
  await notify(db, p.orgId, id, c.number, c.owner_user_id, 'counterpart');
  return { ok: true };
}

export async function attachmentForRead(db: Db, p: Principal, attachmentId: string) {
  const d = await maybeOne(db, `SELECT * FROM hr_case_attachments WHERE id = $1`, [attachmentId]);
  if (!d) throw notFound('Attachment');
  const c = await loadCase(db, d.case_id);
  const a = accessTo(p, c);
  if (!a || a === 'counterpart') throw notFound('Attachment');
  await audit(db, p.orgId, p.userId, 'hr_case_attachment.read', 'hr_case_attachment', attachmentId, {});
  return d as { storage_key: string; filename: string; content_type: string };
}

const CONTRACT_SQ: Record<string, string> = { permanent: 'me kohë të pacaktuar', fixed_term: 'me kohë të caktuar', part_time: 'me kohë të pjesshme', contractor: 'shërbimi' };

/** Employment confirmation letter for a resolved employment_letter request. */
export async function employmentLetter(db: Db, p: Principal, id: string, now: Date) {
  const c = await loadCase(db, id);
  const a = accessTo(p, c);
  if (!a || a === 'counterpart' || a === 'manager') throw notFound('Request');
  if (c.category !== 'employment_letter' || c.status !== 'resolved') throw conflict('letter_not_ready', 'The letter is available once HR resolves the request');
  const org = await one(db, `SELECT name FROM organizations WHERE id = $1`, [p.orgId]);
  const s = await one(
    db,
    `SELECT u.full_name, sp.job_title, sp.department, sp.contract_type, to_char(sp.employment_start, 'DD.MM.YYYY') AS start
     FROM users u LEFT JOIN staff_profiles sp ON sp.user_id = u.id WHERE u.id = $1`,
    [c.requester_id],
  );
  const today = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Belgrade', day: '2-digit', month: '2-digit', year: 'numeric' }).format(now);
  const parts = [
    s.job_title && `pozita ${s.job_title}`, s.department && `departamenti ${s.department}`,
    s.start && `që nga ${s.start}`, s.contract_type && `kontratë ${CONTRACT_SQ[s.contract_type] ?? s.contract_type}`,
  ].filter(Boolean) as string[];
  const lines = [
    { text: org.name, bold: true, size: 14 },
    { text: `Nr. ${c.number} · ${today}`, size: 9, gap: 4 },
    { text: 'VËRTETIM PUNËSIMI', bold: true, size: 13, gap: 24 },
    { text: `Vërtetojmë se ${s.full_name} është i/e punësuar në ${org.name}${parts.length ? ':' : '.'}`, gap: 16 },
    ...(parts.length ? [{ text: `${parts.join(', ')}.` }] : []),
    { text: 'Ky vërtetim lëshohet me kërkesë të punonjësit për t\'u përdorur aty ku i nevojitet.', gap: 12 },
    { text: 'Burimet njerëzore', gap: 40 },
    { text: '______________________________', gap: 24 },
    { text: 'I vlefshëm vetëm me nënshkrim dhe vulë. Gjeneruar nga platforma; nuk përmban të dhëna page.', size: 8, gap: 40 },
  ];
  await audit(db, p.orgId, p.userId, 'hr_case.letter_generated', 'hr_case', id, {});
  return renderPdf(lines, `${org.name} · ${c.number}`);
}
