/**
 * Certificates and diplomas (requirement 39). Templates hold the wording; issuing snapshots the rendered text,
 * holder name and signatories with a unique serial, so later template edits never change an issued document.
 * Verification links carry an unguessable token (certificate id + HMAC with a server secret); the public
 * endpoint shows only the minimum through a SECURITY DEFINER lookup. Revocation and renewal change the status;
 * a worker reminds managers 30 days before expiry.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  addMonthsIso, formatSerial, maskName, renderCertificateText,
  type CertificateRow, type CertificateTemplateInputT, type PublicCertificate,
} from '@edu/shared';
import type { z } from 'zod';
import type * as S from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue } from './audit';
import { webUrl } from './invitations';
import { renderCertificatePdf } from '../docs/certificate-pdf';

const mac = (secret: string, id: string) => createHmac('sha256', secret).update(`certificate:${id}`).digest('base64url').slice(0, 22);
export const certificateToken = (secret: string, id: string) => `${id.replace(/-/g, '')}${mac(secret, id)}`;
export const verifyUrl = (secret: string, id: string) => `${webUrl()}/verify/${certificateToken(secret, id)}`;

/** Returns the certificate id if the token is authentic, otherwise null. */
export function parseCertificateToken(secret: string, token: string): string | null {
  if (!/^[0-9a-f]{32}[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const hex = token.slice(0, 32);
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const a = Buffer.from(token.slice(32)); const b = Buffer.from(mac(secret, id));
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

// ------------------------------------------------------------------ settings and templates

export async function certificateSettings(db: Db) {
  return one(db, `SELECT certificate_prefix AS prefix, brand_color AS "brandColor", certificate_public_name AS "publicName", name AS school
                  FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
}
export async function saveCertificateSettings(db: Db, p: Principal, input: z.infer<typeof S.CertificateSettingsInput>) {
  await db.query(`UPDATE organizations SET certificate_prefix = $1, brand_color = $2, certificate_public_name = $3 WHERE id = current_setting('app.org_id')::uuid`,
    [input.prefix, input.brandColor, input.publicName]);
  await audit(db, p.orgId, p.userId, 'certificate.settings_updated', 'organization', p.orgId, input);
  return certificateSettings(db);
}

const TPL = `t.id, t.name, t.kind, t.title, t.body, t.signatories, t.validity_months AS "validityMonths", t.program_id AS "programId",
  p.name AS "programName", t.active, t.updated_at AS "updatedAt",
  (SELECT count(*)::int FROM certificates c WHERE c.template_id = t.id) AS issued`;
export async function listTemplates(db: Db) {
  return many(db, `SELECT ${TPL} FROM certificate_templates t LEFT JOIN programs p ON p.id = t.program_id ORDER BY t.active DESC, t.name`);
}
export async function createTemplate(db: Db, p: Principal, input: CertificateTemplateInputT, now: Date) {
  const dup = await maybeOne(db, `SELECT 1 FROM certificate_templates WHERE name = $1`, [input.name]);
  if (dup) throw conflict('duplicate_name', 'A template with this name exists');
  const t = await one<{ id: string }>(db,
    `INSERT INTO certificate_templates (org_id, name, kind, title, body, signatories, validity_months, program_id, active, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
    [p.orgId, input.name, input.kind, input.title, input.body, JSON.stringify(input.signatories), input.validityMonths, input.programId, input.active, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'certificate_template.created', 'certificate_template', t.id, { name: input.name });
  return t;
}
export async function updateTemplate(db: Db, p: Principal, id: string, input: CertificateTemplateInputT, now: Date) {
  const r = await db.query(
    `UPDATE certificate_templates SET name = $2, kind = $3, title = $4, body = $5, signatories = $6, validity_months = $7, program_id = $8, active = $9, updated_at = $10 WHERE id = $1`,
    [id, input.name, input.kind, input.title, input.body, JSON.stringify(input.signatories), input.validityMonths, input.programId, input.active, now]);
  if (!r.rowCount) throw notFound('Template');
  await audit(db, p.orgId, p.userId, 'certificate_template.updated', 'certificate_template', id, { name: input.name });
  return { ok: true };
}

// ------------------------------------------------------------------ issuing

async function nextSerial(db: Db, orgId: string, prefix: string, year: number) {
  const r = await one<{ value: number }>(db,
    `INSERT INTO org_counters (org_id, key, value) VALUES ($1, $2, 1) ON CONFLICT (org_id, key) DO UPDATE SET value = org_counters.value + 1 RETURNING value`,
    [orgId, `certificate:${year}`]);
  return formatSerial(prefix, year, r.value);
}

interface IssueOne { templateId: string; studentId: string; groupId: string | null; issuedOn: string; hours?: string; renewedFromId?: string }

async function issueOne(db: Db, p: Principal, a: IssueOne, now: Date) {
  const t = await maybeOne(db, `SELECT * FROM certificate_templates WHERE id = $1`, [a.templateId]);
  if (!t) throw notFound('Template');
  if (!t.active) throw conflict('template_inactive', 'The template is not active');
  const s = await maybeOne(db, `SELECT id, first_name, last_name FROM students WHERE id = $1`, [a.studentId]);
  if (!s) throw notFound('Student');
  const g = a.groupId ? await maybeOne(db, `SELECT g.id, g.name, g.program_id, p.name AS program FROM groups g JOIN programs p ON p.id = g.program_id WHERE g.id = $1`, [a.groupId]) : null;
  if (a.groupId && !g) throw notFound('Group');
  const programId = g?.program_id ?? t.program_id;
  const program = programId ? (await one<{ name: string }>(db, `SELECT name FROM programs WHERE id = $1`, [programId])).name : '';
  const org = await certificateSettings(db);
  const holder = `${s.first_name} ${s.last_name}`;
  const expiresOn = t.validity_months ? addMonthsIso(a.issuedOn, t.validity_months) : null;
  const body = renderCertificateText(t.body, {
    student: holder, program, group: g?.name ?? '', issued: a.issuedOn, expires: expiresOn ?? '', school: org.school, hours: a.hours ?? '',
  });
  const serial = await nextSerial(db, p.orgId, org.prefix, Number(a.issuedOn.slice(0, 4)));
  const c = await one<{ id: string }>(db,
    `INSERT INTO certificates (org_id, serial, template_id, student_id, group_id, program_id, kind, title, holder_name, body, signatories,
       issued_on, expires_on, renewed_from_id, issued_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [p.orgId, serial, t.id, s.id, g?.id ?? null, programId, t.kind, t.title, holder, body, JSON.stringify(t.signatories),
      a.issuedOn, expiresOn, a.renewedFromId ?? null, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'certificate.issued', 'certificate', c.id, { serial, studentId: s.id, templateId: t.id });
  return { id: c.id, serial };
}

export async function issue(db: Db, p: Principal, input: z.infer<typeof S.IssueCertificatesInput>, now: Date) {
  let students = input.studentIds;
  if (input.groupId && !students.length) {
    students = (await many<{ student_id: string }>(db,
      `SELECT DISTINCT student_id FROM enrollments WHERE group_id = $1 AND status IN ('active','completed')`, [input.groupId])).map((r) => r.student_id);
    if (!students.length) throw conflict('no_students', 'Nobody is enrolled in this group');
  }
  // One valid certificate per student and template (and group): renew instead of issuing twice.
  const issued: { id: string; serial: string }[] = [];
  const skipped: { studentId: string; reason: string }[] = [];
  for (const sid of students) {
    const dup = await maybeOne(db,
      `SELECT serial FROM certificates WHERE student_id = $1 AND template_id = $2 AND coalesce(group_id::text, '') = coalesce($3::text, '') AND status = 'valid'`,
      [sid, input.templateId, input.groupId]);
    if (dup) { skipped.push({ studentId: sid, reason: `already_issued:${dup.serial}` }); continue; }
    issued.push(await issueOne(db, p, { templateId: input.templateId, studentId: sid, groupId: input.groupId, issuedOn: input.issuedOn, hours: input.hours }, now));
  }
  return { issued, skipped };
}

const ROW = `c.id, c.serial, c.kind, c.title, c.holder_name AS "holderName", c.student_id AS "studentId", g.name AS "groupName", pr.name AS "programName",
  to_char(c.issued_on, 'YYYY-MM-DD') AS "issuedOn", to_char(c.expires_on, 'YYYY-MM-DD') AS "expiresOn", c.status,
  (c.expires_on IS NOT NULL AND c.expires_on < $1::date) AS expired, c.revoked_reason AS "revokedReason",
  c.renewed_from_id AS "renewedFromId", c.superseded_by_id AS "supersededById", t.name AS "templateName"`;
const FROM = `certificates c JOIN certificate_templates t ON t.id = c.template_id LEFT JOIN groups g ON g.id = c.group_id LEFT JOIN programs pr ON pr.id = c.program_id`;

export async function listCertificates(db: Db, secret: string, today: string, q: { studentId?: string; q?: string }): Promise<CertificateRow[]> {
  const rows = await many(db,
    `SELECT ${ROW} FROM ${FROM} WHERE ($2::uuid IS NULL OR c.student_id = $2)
       AND ($3::text IS NULL OR c.serial ILIKE '%' || $3 || '%' OR c.holder_name ILIKE '%' || $3 || '%')
     ORDER BY c.created_at DESC LIMIT 300`, [today, q.studentId ?? null, q.q ?? null]);
  return rows.map((r) => ({ ...r, verifyUrl: verifyUrl(secret, r.id) })) as CertificateRow[];
}

export async function revoke(db: Db, p: Principal, id: string, reason: string, now: Date) {
  const c = await maybeOne(db, `SELECT status, serial FROM certificates WHERE id = $1 FOR UPDATE`, [id]);
  if (!c) throw notFound('Certificate');
  if (c.status !== 'valid') throw conflict('not_valid', 'Only a valid certificate can be revoked');
  await db.query(`UPDATE certificates SET status = 'revoked', revoked_reason = $2, revoked_at = $3, revoked_by = $4 WHERE id = $1`, [id, reason, now, p.userId]);
  await audit(db, p.orgId, p.userId, 'certificate.revoked', 'certificate', id, { serial: c.serial, reason });
  return { ok: true };
}

/** Renewal issues a new certificate (new serial, new dates, current template text); the old one is superseded. */
export async function renew(db: Db, p: Principal, id: string, issuedOn: string, now: Date) {
  const c = await maybeOne(db, `SELECT * FROM certificates WHERE id = $1 FOR UPDATE`, [id]);
  if (!c) throw notFound('Certificate');
  if (c.status !== 'valid') throw conflict('not_valid', 'Only a valid certificate can be renewed');
  if (!c.expires_on) throw badRequest('no_expiry', 'This certificate does not expire');
  const n = await issueOne(db, p, { templateId: c.template_id, studentId: c.student_id, groupId: c.group_id, issuedOn, renewedFromId: id }, now);
  await db.query(`UPDATE certificates SET status = 'superseded', superseded_by_id = $2 WHERE id = $1`, [id, n.id]);
  await audit(db, p.orgId, p.userId, 'certificate.renewed', 'certificate', id, { newSerial: n.serial });
  return n;
}

export async function certificatePdf(db: Db, secret: string, id: string, locale: 'sq' | 'en', today: string) {
  const c = await maybeOne(db, `SELECT c.*, to_char(c.issued_on, 'DD.MM.YYYY') AS issued, to_char(c.expires_on, 'DD.MM.YYYY') AS expires,
                                (c.expires_on IS NOT NULL AND c.expires_on < $2::date) AS expired FROM certificates c WHERE c.id = $1`, [id, today]);
  if (!c) throw notFound('Certificate');
  const org = await certificateSettings(db);
  const sq = locale !== 'en';
  const watermark = c.status === 'revoked' ? (sq ? 'E REVOKUAR' : 'REVOKED') : c.status === 'superseded' ? (sq ? 'E ZËVENDËSUAR' : 'SUPERSEDED') : c.expired ? (sq ? 'E SKADUAR' : 'EXPIRED') : undefined;
  return {
    filename: `${c.serial}.pdf`,
    pdf: renderCertificatePdf({
      school: org.school, title: c.title, holder: c.holder_name, body: c.body, serial: c.serial, issuedOn: c.issued, expiresOn: c.expires,
      verifyUrl: verifyUrl(secret, id), color: org.brandColor, signatories: c.signatories, watermark,
      labels: sq
        ? { serial: 'Nr. serik', issued: 'Lëshuar më', expires: 'Vlen deri më', verify: 'Skanoni për verifikim', signed: 'Nënshkruar në emër të institucionit; vërtetësia konfirmohet me kodin QR.' }
        : { serial: 'Serial no.', issued: 'Issued on', expires: 'Valid until', verify: 'Scan to verify', signed: 'Signed on behalf of the institution; authenticity is confirmed by the QR code.' },
    }),
  };
}

/** Public, no session: token checked first, then a minimal lookup that crosses tenants by design. */
export async function publicVerify(database: Database, secret: string, token: string, today: string): Promise<PublicCertificate | null> {
  const id = parseCertificateToken(secret, token);
  if (!id) return null;
  const r = await database.withUser(null, (db) => maybeOne(db,
    `SELECT serial, kind, title, holder_name, school, to_char(issued_on, 'YYYY-MM-DD') AS issued_on, to_char(expires_on, 'YYYY-MM-DD') AS expires_on,
            status, public_name FROM certificate_public($1)`, [id]));
  if (!r) return null;
  const expired = r.status === 'valid' && r.expires_on && r.expires_on < today;
  const status = expired ? 'expired' : r.status;
  return {
    valid: status === 'valid', status, serial: r.serial, kind: r.kind, title: r.title,
    holder: r.public_name === 'full' ? r.holder_name : maskName(r.holder_name), school: r.school, issuedOn: r.issued_on, expiresOn: r.expires_on,
  };
}

export async function runCertificateReminders(database: Database, now: Date) {
  const due = await database.withUser(null, (db) => many<{ id: string; org_id: string }>(db, `SELECT * FROM due_certificate_reminders($1)`, [now]));
  for (const d of due) {
    await database.withTenant({ orgId: d.org_id, userId: null }, async (db) => {
      const c = await maybeOne(db, `UPDATE certificates SET reminder_sent_at = $2 WHERE id = $1 AND reminder_sent_at IS NULL
                                    RETURNING serial, holder_name, to_char(expires_on, 'YYYY-MM-DD') AS expires`, [d.id, now]);
      if (c) await enqueue(db, d.org_id, 'certificate_expiring', `certificate_expiring:${d.id}`, { title: `${c.serial} (${c.holder_name})`, date: c.expires });
    });
  }
  return due.length;
}
