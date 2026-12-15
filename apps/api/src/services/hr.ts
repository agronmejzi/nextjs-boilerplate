/**
 * HR records, leave requests and balances, substitution (requirements 25-28;
 * acceptance scenarios C and D).
 *
 * Privacy rules applied here:
 * - The reason for leave and attached documents are visible to the requester,
 *   their approvers and HR; medical details only with hr.medical. Substitutes,
 *   guardians and notifications never see the reason or the leave type.
 * - Disciplinary records need hr.restricted.
 */
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_LEAVE_TYPES, RESTRICTED_RECORD_KINDS, computeBalance, daysToMinutes, grossEarningCents, leaveMinutes, minutesToDays, rankSubstitutes,
  type DelegationInput, type LeaveAdjustmentInput, type LeaveBalance, type LeaveDecisionInput, type LeaveRequestInput, type LeaveTypeInput,
  type StaffProfileInput, type StaffRecordInput, type StaffRecordFileInput, type SubstituteCandidateFacts,
} from '@edu/shared';
import type { z } from 'zod';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, type ObjectStorage } from '../storage';
import { audit, enqueue, nextCounter } from './audit';
import { findRate } from './teaching';

const STAFF_ROLES = ['org_admin', 'manager', 'teacher', 'finance'];
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

// ------------------------------------------------------------------ leave types

export async function ensureLeaveTypes(db: Db, orgId: string) {
  for (const t of DEFAULT_LEAVE_TYPES) {
    const x = t as typeof t & { medical?: boolean; requiresDocument?: boolean; allowHours?: boolean; approvalLevels?: number; tracked?: boolean; annualDays?: number; carryoverMaxDays?: number };
    await db.query(
      `INSERT INTO leave_types (org_id, code, name_sq, name_en, paid, tracked, medical, requires_document, allow_hours, approval_levels, annual_days, carryover_max_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (org_id, code) DO NOTHING`,
      [orgId, x.code, x.sq, x.en, x.paid, x.tracked ?? false, x.medical ?? false, x.requiresDocument ?? false, x.allowHours ?? false,
        x.approvalLevels ?? 1, x.annualDays ?? null, x.carryoverMaxDays ?? null],
    );
  }
}

const LEAVE_TYPE_COLS = `id, code, name_sq AS "nameSq", name_en AS "nameEn", paid, tracked, medical, requires_document AS "requiresDocument",
  allow_hours AS "allowHours", approval_levels AS "approvalLevels", annual_days::float AS "annualDays", carryover_max_days::float AS "carryoverMaxDays", active`;

export async function listLeaveTypes(db: Db, orgId: string) {
  await ensureLeaveTypes(db, orgId);
  return many(db, `SELECT ${LEAVE_TYPE_COLS} FROM leave_types WHERE active ORDER BY tracked DESC, (code = 'annual') DESC, name_sq`);
}

export async function createLeaveType(db: Db, p: Principal, input: LeaveTypeInput) {
  await ensureLeaveTypes(db, p.orgId);
  const r = await one(
    db,
    `INSERT INTO leave_types (org_id, code, name_sq, name_en, paid, tracked, medical, requires_document, allow_hours, approval_levels, annual_days, carryover_max_days)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [p.orgId, input.code, input.nameSq, input.nameEn, input.paid, input.tracked, input.medical, input.requiresDocument, input.allowHours,
      input.approvalLevels, input.annualDays ?? null, input.carryoverMaxDays ?? null],
  );
  await audit(db, p.orgId, p.userId, 'leave_type.created', 'leave_type', r.id, { ...input });
  return r;
}

// ------------------------------------------------------------------ staff profiles and records (25)

interface Profile {
  id: string; user_id: string; staff_type: string; manager_user_id: string | null; campus_id: string | null;
  work_schedule: Record<string, number>; day_minutes: number; department: string | null;
}

/** Every staff member has a profile; one with defaults is created the first time it is needed. */
export async function ensureProfile(db: Db, orgId: string, userId: string): Promise<Profile> {
  const existing = await maybeOne<Profile>(db, `SELECT * FROM staff_profiles WHERE user_id = $1`, [userId]);
  if (existing) return existing;
  const m = await maybeOne(db, `SELECT role, campus_id FROM memberships WHERE user_id = $1 AND status = 'active' AND role = ANY($2) LIMIT 1`, [userId, STAFF_ROLES]);
  if (!m) throw notFound('Staff member');
  const type = m.role === 'teacher' ? 'teacher' : m.role === 'finance' ? 'finance' : 'administrator';
  await db.query(
    `INSERT INTO staff_profiles (org_id, user_id, staff_type, campus_id) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id, user_id) DO NOTHING`,
    [orgId, userId, type, m.campus_id],
  );
  return one<Profile>(db, `SELECT * FROM staff_profiles WHERE user_id = $1`, [userId]);
}

export async function listStaff(db: Db, p: Principal, today: string) {
  const rows = await many(
    db,
    `SELECT DISTINCT ON (u.id) u.id AS "userId", u.full_name AS "fullName", m.role, sp.staff_type AS "staffType", sp.department, sp.job_title AS "jobTitle",
            mu.full_name AS "managerName", sp.manager_user_id AS "managerUserId", to_char(sp.contract_end, 'YYYY-MM-DD') AS "contractEnd",
            to_char(sp.probation_end, 'YYYY-MM-DD') AS "probationEnd", t.id AS "teacherId",
            EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.user_id = u.id AND lr.status = 'approved' AND $1::date BETWEEN lr.start_date AND lr.end_date) AS "onLeaveToday"
     FROM memberships m JOIN users u ON u.id = m.user_id
     LEFT JOIN staff_profiles sp ON sp.user_id = u.id LEFT JOIN users mu ON mu.id = sp.manager_user_id
     LEFT JOIN teachers t ON t.user_id = u.id
     WHERE m.status = 'active' AND m.role = ANY($2)
     ORDER BY u.id, m.role`,
    [today, STAFF_ROLES],
  );
  return rows.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

function canReadStaff(p: Principal, userId: string) {
  if (p.userId !== userId && !hasPermission(p, 'hr.read')) throw forbidden("You cannot view another person's HR record");
}

export async function getStaff(db: Db, p: Principal, userId: string) {
  canReadStaff(p, userId);
  const prof = await ensureProfile(db, p.orgId, userId);
  const u = await one(db, `SELECT full_name FROM users WHERE id = $1`, [userId]);
  const records = (await many(
    db,
    `SELECT r.id, r.kind, r.title, r.details, to_char(r.effective_on, 'YYYY-MM-DD') AS "effectiveOn", to_char(r.valid_until, 'YYYY-MM-DD') AS "validUntil",
            u.full_name AS "createdBy", r.created_at AS "createdAt"
     FROM staff_records r JOIN users u ON u.id = r.created_by WHERE r.user_id = $1 ORDER BY r.created_at DESC`,
    [userId],
  )).filter((r) => !RESTRICTED_RECORD_KINDS.includes(r.kind) || hasPermission(p, 'hr.restricted'));
  const files = records.length ? await many(
    db,
    `SELECT id, record_id AS "recordId", file_name AS "fileName", content_type AS "contentType", size_bytes AS "sizeBytes", uploaded_at AS "uploadedAt"
     FROM staff_record_files WHERE record_id = ANY($1::uuid[]) ORDER BY uploaded_at`,
    [records.map((r) => r.id)],
  ) : [];
  for (const r of records) r.files = files.filter((f) => f.recordId === r.id).map(({ recordId: _r, ...f }) => f);
  const teacher = await maybeOne(db, `SELECT id FROM teachers WHERE user_id = $1`, [userId]);
  const qualifications = teacher
    ? await many(db, `SELECT p.id, p.name FROM teacher_qualifications q JOIN programs p ON p.id = q.program_id WHERE q.teacher_id = $1 ORDER BY p.name`, [teacher.id])
    : [];
  const full = await one(
    db,
    `SELECT sp.staff_type AS "staffType", sp.department, sp.job_title AS "jobTitle", sp.manager_user_id AS "managerUserId", mu.full_name AS "managerName",
            sp.campus_id AS "campusId", to_char(sp.employment_start, 'YYYY-MM-DD') AS "employmentStart", to_char(sp.employment_end, 'YYYY-MM-DD') AS "employmentEnd",
            sp.contract_type AS "contractType", to_char(sp.contract_end, 'YYYY-MM-DD') AS "contractEnd", to_char(sp.probation_end, 'YYYY-MM-DD') AS "probationEnd",
            sp.work_schedule AS "workSchedule", sp.day_minutes AS "dayMinutes",
            sp.tracks_shifts AS "tracksShifts", sp.shift_times AS "shiftTimes", sp.late_grace_minutes AS "lateGraceMinutes"
     FROM staff_profiles sp LEFT JOIN users mu ON mu.id = sp.manager_user_id WHERE sp.id = $1`,
    [prof.id],
  );
  return { userId, fullName: u.full_name, teacherId: teacher?.id ?? null, ...full, records, qualifications };
}

export async function saveProfile(db: Db, p: Principal, userId: string, input: StaffProfileInput) {
  await ensureProfile(db, p.orgId, userId);
  if (input.managerUserId === userId) throw badRequest('self_manager', 'A person cannot be their own manager');
  if (input.managerUserId) {
    const m = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role = ANY($2)`, [input.managerUserId, STAFF_ROLES]);
    if (!m) throw badRequest('manager_not_staff', 'The manager must be a staff member of this school');
  }
  const sets: string[] = [];
  const vals: unknown[] = [userId];
  const col: Record<string, string> = {
    staffType: 'staff_type', department: 'department', jobTitle: 'job_title', managerUserId: 'manager_user_id', campusId: 'campus_id',
    employmentStart: 'employment_start', employmentEnd: 'employment_end', contractType: 'contract_type', contractEnd: 'contract_end',
    probationEnd: 'probation_end', workSchedule: 'work_schedule', dayMinutes: 'day_minutes',
  };
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || !col[k]) continue;
    vals.push(k === 'workSchedule' ? JSON.stringify(v) : v);
    sets.push(`${col[k]} = $${vals.length}`);
  }
  if (sets.length) await db.query(`UPDATE staff_profiles SET ${sets.join(', ')}, updated_at = now() WHERE user_id = $1`, vals);
  await audit(db, p.orgId, p.userId, 'staff_profile.updated', 'user', userId, { ...input });
}

export async function addStaffRecord(db: Db, p: Principal, userId: string, input: StaffRecordInput, now: Date) {
  if (RESTRICTED_RECORD_KINDS.includes(input.kind) && !hasPermission(p, 'hr.restricted')) throw forbidden('Disciplinary records need restricted HR access');
  await ensureProfile(db, p.orgId, userId);
  const r = await one(
    db,
    `INSERT INTO staff_records (org_id, user_id, kind, title, details, effective_on, valid_until, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [p.orgId, userId, input.kind, input.title, input.details, input.effectiveOn ?? null, input.validUntil ?? null, p.userId, now],
  );
  // Restricted content stays out of the general audit payload.
  await audit(db, p.orgId, p.userId, 'staff_record.created', 'staff_record', r.id, { userId, kind: input.kind });
  return r;
}

async function loadRecordFor(db: Db, p: Principal, recordId: string) {
  const r = await maybeOne(db, `SELECT id, user_id, kind FROM staff_records WHERE id = $1`, [recordId]);
  // Restricted records are invisible (not forbidden) to those without hr.restricted.
  if (!r || (RESTRICTED_RECORD_KINDS.includes(r.kind) && !hasPermission(p, 'hr.restricted'))) throw notFound('Record');
  return r;
}

export async function addStaffRecordFile(db: Db, p: Principal, storage: ObjectStorage, recordId: string, input: StaffRecordFileInput, now: Date) {
  const r = await loadRecordFor(db, p, recordId);
  const data = Buffer.from(input.dataBase64, 'base64');
  if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) throw badRequest('file_size', 'Files must be between 1 byte and 5 MB');
  if (!ALLOWED_TYPES[input.contentType]?.(data)) throw badRequest('file_type_mismatch', 'The file content does not match its type. Allowed: JPEG, PNG, PDF.');
  const key = `${p.orgId}/${randomUUID()}`;
  await storage.put(key, data);
  const f = await one(
    db,
    `INSERT INTO staff_record_files (org_id, record_id, file_name, content_type, size_bytes, storage_key, uploaded_by, uploaded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [p.orgId, recordId, input.filename.replace(/[^\p{L}\p{N}._ -]/gu, '_'), input.contentType, data.length, key, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, 'staff_record_file.added', 'staff_record', recordId, { userId: r.user_id, fileId: f.id });
  return f;
}

/** The person themselves or HR readers; restricted kinds need hr.restricted. Every read is audited. */
export async function staffRecordFileForRead(db: Db, p: Principal, fileId: string) {
  const f = await maybeOne(db, `SELECT * FROM staff_record_files WHERE id = $1`, [fileId]);
  if (!f) throw notFound('File');
  const r = await loadRecordFor(db, p, f.record_id);
  if (p.userId !== r.user_id && !hasPermission(p, 'hr.read')) throw notFound('File');
  await audit(db, p.orgId, p.userId, 'staff_record_file.read', 'staff_record', r.id, { fileId });
  return f as { storage_key: string; file_name: string; content_type: string };
}

export async function setQualifications(db: Db, p: Principal, teacherId: string, programIds: string[]) {
  const t = await maybeOne(db, `SELECT id FROM teachers WHERE id = $1`, [teacherId]);
  if (!t) throw notFound('Teacher');
  await db.query(`DELETE FROM teacher_qualifications WHERE teacher_id = $1`, [teacherId]);
  for (const id of new Set(programIds)) {
    await db.query(`INSERT INTO teacher_qualifications (org_id, teacher_id, program_id) VALUES ($1, $2, $3)`, [p.orgId, teacherId, id]);
  }
  await audit(db, p.orgId, p.userId, 'teacher.qualifications_set', 'teacher', teacherId, { programIds });
}

// ------------------------------------------------------------------ leave requests (26)

async function nonWorkingDays(db: Db, campusId: string | null, from: string, to: string): Promise<Set<string>> {
  const rows = await many(
    db,
    `SELECT to_char(d, 'YYYY-MM-DD') AS day FROM calendar_events ce,
            generate_series(greatest(ce.starts_on, $1::date), least(ce.ends_on, $2::date), interval '1 day') d
     WHERE ce.kind IN ('closure','holiday') AND ce.starts_on <= $2 AND ce.ends_on >= $1 AND (ce.campus_id IS NULL OR ce.campus_id = $3)`,
    [from, to, campusId],
  );
  return new Set(rows.map((r) => r.day));
}

async function leaveType(db: Db, id: string) {
  const t = await maybeOne(db, `SELECT ${LEAVE_TYPE_COLS} FROM leave_types WHERE id = $1`, [id]);
  if (!t || !t.active) throw notFound('Leave type');
  return t;
}

async function ledgerBalance(db: Db, userId: string, typeId: string, year: number, excludeRequest: string | null = null) {
  const rows = await many(db, `SELECT kind, minutes FROM leave_ledger WHERE user_id = $1 AND leave_type_id = $2 AND year = $3`, [userId, typeId, year]);
  const pending = await one(
    db,
    `SELECT coalesce(sum(minutes), 0)::int AS m FROM leave_requests
     WHERE user_id = $1 AND leave_type_id = $2 AND extract(year FROM start_date) = $3 AND status IN ('pending','info_requested')
       AND ($4::uuid IS NULL OR id <> $4)`,
    [userId, typeId, year, excludeRequest],
  );
  return computeBalance(rows, pending.m);
}

async function storeLeaveDocument(db: Db, p: Principal, storage: ObjectStorage, requestId: string, doc: NonNullable<LeaveRequestInput['document']>, now: Date) {
  const data = Buffer.from(doc.dataBase64, 'base64');
  if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) throw badRequest('file_size', 'Files must be between 1 byte and 5 MB');
  if (!ALLOWED_TYPES[doc.contentType]?.(data)) throw badRequest('file_type_mismatch', 'The file content does not match its type. Allowed: JPEG, PNG, PDF.');
  const key = `${p.orgId}/${randomUUID()}`;
  await storage.put(key, data);
  await db.query(
    `INSERT INTO leave_documents (org_id, request_id, file_name, content_type, size_bytes, storage_key, uploaded_by, uploaded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [p.orgId, requestId, doc.filename.replace(/[^\p{L}\p{N}._ -]/gu, '_'), doc.contentType, data.length, key, p.userId, now],
  );
}

async function event(db: Db, orgId: string, requestId: string, action: string, actor: string, now: Date, note?: string | null, level?: number) {
  await db.query(
    `INSERT INTO leave_request_events (org_id, request_id, action, level, note, actor_user_id, at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [orgId, requestId, action, level ?? null, note ?? null, actor, now],
  );
}

/**
 * Splits a date range at each new year (DEF-15): 28.12.2026–05.01.2027 becomes 28.12–31.12.2026 and 01.01–05.01.2027.
 * Hourly requests are single-day, so they never split.
 */
export function splitByYear(startDate: string, endDate: string): { startDate: string; endDate: string }[] {
  const parts: { startDate: string; endDate: string }[] = [];
  let from = startDate;
  while (from.slice(0, 4) < endDate.slice(0, 4)) {
    parts.push({ startDate: from, endDate: `${from.slice(0, 4)}-12-31` });
    from = `${Number(from.slice(0, 4)) + 1}-01-01`;
  }
  parts.push({ startDate: from, endDate });
  return parts;
}

export async function createLeaveRequest(db: Db, p: Principal, storage: ObjectStorage, input: LeaveRequestInput, now: Date) {
  await ensureLeaveTypes(db, p.orgId);
  const type = await leaveType(db, input.leaveTypeId);
  if (input.startTime && !type.allowHours) throw badRequest('hours_not_allowed', 'This leave type is taken in whole days');
  if (type.requiresDocument && !input.document) throw badRequest('document_required', 'This leave type needs a supporting document');
  const prof = await ensureProfile(db, p.orgId, p.userId);
  // DEF-15: a request across the new year is accepted and stored as one part per year (each with its own balance,
  // approval and cancellation), linked by split_group. Parts without working time (e.g. 31.12 on a weekend) are skipped.
  const segments = [];
  for (const seg of splitByYear(input.startDate, input.endDate)) {
    const closed = await nonWorkingDays(db, prof.campus_id, seg.startDate, seg.endDate);
    const minutes = leaveMinutes({ ...input, ...seg }, prof.work_schedule, closed);
    if (minutes > 0) segments.push({ ...seg, minutes });
  }
  if (!segments.length) throw badRequest('no_working_time', 'The request covers no scheduled working time');
  const overlap = await maybeOne(
    db,
    `SELECT number FROM leave_requests WHERE user_id = $1 AND status IN ('pending','info_requested','approved')
       AND start_date <= $3 AND end_date >= $2
       AND (start_time IS NULL OR $4::time IS NULL OR (start_time < $5::time AND end_time > $4::time))`,
    [p.userId, input.startDate, input.endDate, input.startTime ?? null, input.endTime ?? null],
  );
  if (overlap) throw conflict('overlapping_request', `This overlaps your request ${overlap.number}`);
  if (type.tracked) {
    for (const seg of segments) {
      const year = Number(seg.startDate.slice(0, 4));
      const b = await ledgerBalance(db, p.userId, type.id, year);
      if (seg.minutes > b.projectedMinutes) {
        throw conflict('insufficient_balance', 'Not enough leave left for this request', {
          year, requestedDays: minutesToDays(seg.minutes, prof.day_minutes), projectedDays: minutesToDays(b.projectedMinutes, prof.day_minutes),
        });
      }
    }
  }
  const splitGroup = segments.length > 1 ? randomUUID() : null;
  const parts: { id: string; number: string; startDate: string; endDate: string; minutes: number; days: number }[] = [];
  for (const seg of segments) {
    const number = `LV-${String(await nextCounter(db, p.orgId, 'leave')).padStart(5, '0')}`;
    const r = await one<{ id: string }>(
      db,
      `INSERT INTO leave_requests (org_id, number, user_id, leave_type_id, start_date, end_date, start_time, end_time, minutes, reason, status, created_at, updated_at, split_group)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', $11, $11, $12) RETURNING id`,
      [p.orgId, number, p.userId, type.id, seg.startDate, seg.endDate, input.startTime ?? null, input.endTime ?? null, seg.minutes, input.reason ?? null, now, splitGroup],
    );
    if (input.document) await storeLeaveDocument(db, p, storage, r.id, input.document, now);
    await event(db, p.orgId, r.id, 'submitted', p.userId, now, splitGroup ? `${dmy(input.startDate)}–${dmy(input.endDate)}` : null);
    await audit(db, p.orgId, p.userId, 'leave_request.created', 'leave_request', r.id, { number, leaveType: type.code, minutes: seg.minutes, splitGroup });
    parts.push({ id: r.id, number, startDate: seg.startDate, endDate: seg.endDate, minutes: seg.minutes, days: minutesToDays(seg.minutes, prof.day_minutes) });
  }
  // The approver hears who and when, never the type or the reason (medical details stay out of messages).
  if (prof.manager_user_id) {
    await enqueue(db, p.orgId, 'leave_requested', `leave:${parts[0]!.id}:submitted`, {
      recipientUserId: prof.manager_user_id, title: `${p.fullName}, ${dmy(input.startDate)}–${dmy(input.endDate)}`,
    });
  }
  const minutes = parts.reduce((a, x) => a + x.minutes, 0);
  return { id: parts[0]!.id, number: parts.map((x) => x.number).join(', '), minutes, days: minutesToDays(minutes, prof.day_minutes), parts };
}

async function loadRequest(db: Db, id: string, lock = false) {
  const r = await maybeOne(
    db,
    `SELECT lr.*, to_char(lr.start_date, 'YYYY-MM-DD') AS start_day, to_char(lr.end_date, 'YYYY-MM-DD') AS end_day,
            lt.code, lt.tracked, lt.medical, lt.approval_levels, lt.name_sq, lt.name_en,
            sp.manager_user_id, sp.day_minutes, sp.campus_id AS staff_campus_id, sp.work_schedule, sp.department, u.full_name
     FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id JOIN users u ON u.id = lr.user_id
     LEFT JOIN staff_profiles sp ON sp.user_id = lr.user_id WHERE lr.id = $1 ${lock ? 'FOR UPDATE OF lr' : ''}`,
    [id],
  );
  if (!r) throw notFound('Leave request');
  return r;
}

async function activeDelegates(db: Db, managerUserId: string | null, today: string): Promise<string[]> {
  if (!managerUserId) return [];
  const rows = await many(db, `SELECT to_user_id FROM leave_delegations WHERE from_user_id = $1 AND $2::date BETWEEN starts_on AND ends_on`, [managerUserId, today]);
  return rows.map((x) => x.to_user_id);
}

/** Who may decide this request now. HR (hr.manage) can always decide; the manager or their delegate at level 1. */
async function decisionRole(db: Db, p: Principal, r: any, today: string): Promise<'manager' | 'hr' | null> {
  if (r.user_id === p.userId) return null;
  if (hasPermission(p, 'hr.manage')) return 'hr';
  const atManagerLevel = r.level === 1 && !r.escalated;
  if (atManagerLevel && (r.manager_user_id === p.userId || (await activeDelegates(db, r.manager_user_id, today)).includes(p.userId))) return 'manager';
  return null;
}

function canSeeDetails(p: Principal, r: { user_id: string; medical: boolean }, isApprover: boolean) {
  if (r.user_id === p.userId) return true;
  if (r.medical) return hasPermission(p, 'hr.medical');
  return isApprover || hasPermission(p, 'hr.manage');
}

async function requestView(db: Db, p: Principal, r: any, today: string) {
  const role = await decisionRole(db, p, r, today);
  const details = canSeeDetails(p, r, role !== null);
  const lang = p.locale === 'en' ? 'en' : 'sq';
  const docs = details
    ? await many(db, `SELECT id, file_name AS "fileName", content_type AS "contentType", size_bytes AS "sizeBytes" FROM leave_documents WHERE request_id = $1`, [r.id])
    : [];
  const events = await many(
    db,
    `SELECT e.action, e.level, e.note, u.full_name AS "actorName", e.at FROM leave_request_events e JOIN users u ON u.id = e.actor_user_id
     WHERE e.request_id = $1 ORDER BY e.at`,
    [r.id],
  );
  return {
    id: r.id, number: r.number, userId: r.user_id, fullName: r.full_name,
    // Medical types are shown as a plain absence to anyone without medical access.
    leaveType: r.medical && !details ? (lang === 'en' ? 'Absence' : 'Mungesë') : (lang === 'en' ? r.name_en : r.name_sq),
    leaveTypeCode: r.medical && !details ? null : r.code,
    startDate: r.start_day, endDate: r.end_day,
    startTime: r.start_time?.slice(0, 5) ?? null, endTime: r.end_time?.slice(0, 5) ?? null,
    minutes: r.minutes, days: minutesToDays(r.minutes, r.day_minutes ?? 480),
    status: r.status, level: r.level, requiredLevels: r.approval_levels, escalated: r.escalated,
    suggestedStart: r.suggested_start ? String(r.suggested_start) : null, suggestedEnd: r.suggested_end ? String(r.suggested_end) : null,
    reason: details ? r.reason : null, documents: docs, decisionNote: r.decision_note,
    canDecide: role !== null && ['pending'].includes(r.status), decisionRole: role,
    events: events.map((e) => ({ ...e, note: details || e.action !== 'submitted' ? e.note : null, at: e.at.toISOString() })),
    createdAt: r.created_at.toISOString(),
  };
}

export async function getRequest(db: Db, p: Principal, id: string, today: string) {
  const r = await loadRequest(db, id);
  const role = await decisionRole(db, p, r, today);
  if (r.user_id !== p.userId && role === null && !hasPermission(p, 'hr.read')) throw notFound('Leave request');
  return requestView(db, p, r, today);
}

export async function listRequests(db: Db, p: Principal, scope: 'mine' | 'to_decide' | 'all', today: string, status?: string) {
  if (scope === 'all' && !hasPermission(p, 'hr.read')) throw forbidden();
  const ids = await many(
    db,
    `SELECT lr.id FROM leave_requests lr LEFT JOIN staff_profiles sp ON sp.user_id = lr.user_id
     WHERE ($1 <> 'mine' OR lr.user_id = $2)
       AND ($1 <> 'to_decide' OR (lr.status = 'pending' AND lr.user_id <> $2 AND (
             $3 OR (lr.level = 1 AND NOT lr.escalated AND (sp.manager_user_id = $2 OR sp.manager_user_id IN (
               SELECT from_user_id FROM leave_delegations WHERE to_user_id = $2 AND $4::date BETWEEN starts_on AND ends_on))))))
       AND ($5::text IS NULL OR lr.status = $5)
     ORDER BY lr.start_date DESC LIMIT 200`,
    [scope, p.userId, hasPermission(p, 'hr.manage'), today, status ?? null],
  );
  const out = [];
  for (const { id } of ids) out.push(await requestView(db, p, await loadRequest(db, id), today));
  return out;
}

/** Classes and staffing conflicts a request would affect (shown before approval). */
export async function requestImpact(db: Db, p: Principal, id: string, today: string) {
  const r = await loadRequest(db, id);
  const role = await decisionRole(db, p, r, today);
  if (r.user_id !== p.userId && role === null && !hasPermission(p, 'hr.read')) throw notFound('Leave request');
  const teacher = await maybeOne(db, `SELECT id FROM teachers WHERE user_id = $1`, [r.user_id]);
  const classes = teacher ? await affectedOccurrences(db, teacher.id, r) : [];
  const conflicts = await many(
    db,
    `SELECT u.full_name AS "fullName", lr.number, to_char(lr.start_date, 'YYYY-MM-DD') AS "startDate", to_char(lr.end_date, 'YYYY-MM-DD') AS "endDate", lr.status
     FROM leave_requests lr JOIN users u ON u.id = lr.user_id LEFT JOIN staff_profiles sp ON sp.user_id = lr.user_id
     WHERE lr.id <> $1 AND lr.status IN ('pending','info_requested','approved') AND lr.start_date <= $3 AND lr.end_date >= $2
       AND (sp.department IS NOT DISTINCT FROM $4 OR EXISTS (SELECT 1 FROM teachers t WHERE t.user_id = lr.user_id) AND $5)
     ORDER BY lr.start_date`,
    [r.id, r.start_day, r.end_day, r.department, !!teacher],
  );
  return {
    classes, groups: [...new Set(classes.map((c) => c.groupName))].length,
    // Other people away at the same time, without their leave type or reason.
    conflicts,
  };
}

async function affectedOccurrences(db: Db, teacherId: string, r: { start_day: string; end_day: string; start_time: string | null; end_time: string | null }) {
  return many(
    db,
    `SELECT o.id AS "occurrenceId", to_char(o.local_date, 'YYYY-MM-DD') AS "localDate", o.starts_at AS "startsAt", o.ends_at AS "endsAt",
            g.name AS "groupName", g.id AS "groupId", r.name AS "roomName", s.status AS "substitutionStatus", st.display_name AS "substituteName"
     FROM occurrences o JOIN groups g ON g.id = o.group_id JOIN rooms r ON r.id = o.room_id JOIN campuses c ON c.id = g.campus_id
     LEFT JOIN substitutions s ON s.occurrence_id = o.id AND s.status <> 'withdrawn' LEFT JOIN teachers st ON st.id = s.substitute_teacher_id
     WHERE (o.teacher_id = $1 OR s.original_teacher_id = $1) AND o.status = 'scheduled' AND o.local_date BETWEEN $2 AND $3
       AND ($4::time IS NULL OR ((o.starts_at AT TIME ZONE c.timezone)::time < $5::time AND (o.ends_at AT TIME ZONE c.timezone)::time > $4::time))
     ORDER BY o.starts_at`,
    [teacherId, r.start_day, r.end_day, r.start_time, r.end_time],
  ).then((rows) => rows.map((x) => ({ ...x, startsAt: x.startsAt.toISOString(), endsAt: x.endsAt.toISOString() })));
}

export async function decide(db: Db, p: Principal, id: string, input: LeaveDecisionInput, now: Date, today: string) {
  const r = await loadRequest(db, id, true);
  if (r.user_id === p.userId) throw forbidden('You cannot decide your own leave request');
  const role = await decisionRole(db, p, r, today);
  if (!role) throw forbidden('You are not an approver for this request');
  if (r.status !== 'pending') throw conflict('not_pending', 'Only a pending request can be decided');
  const notifyRequester = async (what: string) => enqueue(db, p.orgId, 'leave_decided', `leave:${id}:${what}:${r.level}`, {
    recipientUserId: r.user_id, title: `${r.number} (${dmy(r.start_day)}–${dmy(r.end_day)})`,
  });
  switch (input.action) {
    case 'approve': {
      const finalLevel = r.escalated || role === 'hr' || r.level >= r.approval_levels;
      if (!finalLevel) {
        await db.query(`UPDATE leave_requests SET level = level + 1, updated_at = $2 WHERE id = $1`, [id, now]);
        await event(db, p.orgId, id, 'approved_level', p.userId, now, input.note, r.level);
        break;
      }
      if (r.tracked) {
        const b = await ledgerBalance(db, r.user_id, r.leave_type_id, Number(r.start_day.slice(0, 4)), id);
        if (b.availableMinutes < r.minutes) {
          throw conflict('insufficient_balance', 'Not enough leave left to approve this request');
        }
        // The unique (request_id, kind) index makes a retried approval a no-op: no double deduction.
        await db.query(
          `INSERT INTO leave_ledger (org_id, user_id, leave_type_id, year, kind, minutes, request_id, note, created_by, created_at)
           VALUES ($1, $2, $3, $4, 'used', $5, $6, $7, $8, $9) ON CONFLICT (request_id, kind) WHERE request_id IS NOT NULL DO NOTHING`,
          [p.orgId, r.user_id, r.leave_type_id, Number(r.start_day.slice(0, 4)), -r.minutes, id, r.number, p.userId, now],
        );
      }
      await db.query(
        `UPDATE leave_requests SET status = 'approved', decided_by = $2, decided_at = $3, decision_note = $4, updated_at = $3 WHERE id = $1`,
        [id, p.userId, now, input.note ?? null],
      );
      await event(db, p.orgId, id, 'approved', p.userId, now, input.note, r.level);
      await openSubstitutions(db, p, r, now);
      await notifyRequester('approved');
      break;
    }
    case 'decline':
      await db.query(`UPDATE leave_requests SET status = 'declined', decided_by = $2, decided_at = $3, decision_note = $4, updated_at = $3 WHERE id = $1`, [id, p.userId, now, input.note]);
      await event(db, p.orgId, id, 'declined', p.userId, now, input.note, r.level);
      await notifyRequester('declined');
      break;
    case 'request_info':
      await db.query(`UPDATE leave_requests SET status = 'info_requested', decision_note = $2, updated_at = $3 WHERE id = $1`, [id, input.note, now]);
      await event(db, p.orgId, id, 'info_requested', p.userId, now, input.note, r.level);
      await notifyRequester(`info-${now.getTime()}`);
      break;
    case 'suggest_dates':
      await db.query(
        `UPDATE leave_requests SET status = 'info_requested', suggested_start = $2, suggested_end = $3, decision_note = $4, updated_at = $5 WHERE id = $1`,
        [id, input.suggestedStart, input.suggestedEnd, input.note ?? null, now],
      );
      await event(db, p.orgId, id, 'dates_suggested', p.userId, now, `${input.suggestedStart} – ${input.suggestedEnd}${input.note ? `: ${input.note}` : ''}`, r.level);
      await notifyRequester(`suggest-${now.getTime()}`);
      break;
    case 'escalate':
      if (role !== 'manager') throw conflict('already_hr', 'The request is already with HR');
      await db.query(`UPDATE leave_requests SET escalated = true, updated_at = $2 WHERE id = $1`, [id, now]);
      await event(db, p.orgId, id, 'escalated', p.userId, now, input.note, r.level);
      break;
  }
  await audit(db, p.orgId, p.userId, `leave_request.${input.action}`, 'leave_request', id, { level: r.level, note: input.note ?? null });
  return getRequest(db, p, id, today);
}

/** The employee answers a request for information, optionally accepting the suggested dates. */
export async function respond(db: Db, p: Principal, id: string, input: { note?: string; acceptSuggestion: boolean }, now: Date, today: string) {
  const r = await loadRequest(db, id, true);
  if (r.user_id !== p.userId) throw notFound('Leave request');
  if (r.status !== 'info_requested') throw conflict('not_waiting', 'This request is not waiting for your answer');
  if (input.acceptSuggestion) {
    if (!r.suggested_start) throw badRequest('no_suggestion', 'No dates were suggested');
    const start = String(r.suggested_start);
    const end = String(r.suggested_end);
    const closed = await nonWorkingDays(db, r.staff_campus_id, start, end);
    const minutes = leaveMinutes({ startDate: start, endDate: end }, r.work_schedule ?? {}, closed);
    if (minutes <= 0) throw badRequest('no_working_time', 'The suggested dates cover no scheduled working time');
    await db.query(
      `UPDATE leave_requests SET start_date = $2, end_date = $3, start_time = NULL, end_time = NULL, minutes = $4, suggested_start = NULL, suggested_end = NULL WHERE id = $1`,
      [id, start, end, minutes],
    );
  }
  await db.query(`UPDATE leave_requests SET status = 'pending', updated_at = $2 WHERE id = $1`, [id, now]);
  await event(db, p.orgId, id, input.acceptSuggestion ? 'suggestion_accepted' : 'info_given', p.userId, now, input.note);
  return getRequest(db, p, id, today);
}

export async function withdraw(db: Db, p: Principal, id: string, now: Date, today: string) {
  const r = await loadRequest(db, id, true);
  if (r.user_id !== p.userId) throw notFound('Leave request');
  if (!['pending', 'info_requested'].includes(r.status)) throw conflict('not_pending', 'Only a request that is not decided yet can be withdrawn');
  await db.query(`UPDATE leave_requests SET status = 'withdrawn', updated_at = $2 WHERE id = $1`, [id, now]);
  await event(db, p.orgId, id, 'withdrawn', p.userId, now);
  return getRequest(db, p, id, today);
}

/** Cancels approved leave that has not started; the balance is restored once (reversal row). */
export async function cancelApproved(db: Db, p: Principal, id: string, note: string, now: Date, today: string) {
  const r = await loadRequest(db, id, true);
  if (r.user_id !== p.userId && !hasPermission(p, 'hr.manage')) throw notFound('Leave request');
  if (r.status === 'cancelled') return getRequest(db, p, id, today);
  if (r.status !== 'approved') throw conflict('not_approved', 'Only approved leave can be cancelled');
  if (r.start_day <= today) throw conflict('already_started', 'Leave that has started cannot be cancelled here; HR records an adjustment');
  if (r.tracked) {
    await db.query(
      `INSERT INTO leave_ledger (org_id, user_id, leave_type_id, year, kind, minutes, request_id, note, created_by, created_at)
       VALUES ($1, $2, $3, $4, 'reversal', $5, $6, $7, $8, $9) ON CONFLICT (request_id, kind) WHERE request_id IS NOT NULL DO NOTHING`,
      [p.orgId, r.user_id, r.leave_type_id, Number(r.start_day.slice(0, 4)), r.minutes, id, note, p.userId, now],
    );
  }
  await db.query(`UPDATE leave_requests SET status = 'cancelled', updated_at = $2 WHERE id = $1`, [id, now]);
  // Unconfirmed substitution cases are withdrawn; confirmed ones stay until a manager changes them.
  await db.query(`UPDATE substitutions SET status = 'withdrawn', note = $2 WHERE leave_request_id = $1 AND status IN ('open','proposed','uncovered')`, [id, 'Leave cancelled']);
  await event(db, p.orgId, id, 'cancelled', p.userId, now, note);
  await audit(db, p.orgId, p.userId, 'leave_request.cancelled', 'leave_request', id, {});
  return getRequest(db, p, id, today);
}

export async function documentForRead(db: Db, p: Principal, docId: string, today: string) {
  const d = await maybeOne(db, `SELECT * FROM leave_documents WHERE id = $1`, [docId]);
  if (!d) throw notFound('Document');
  const r = await loadRequest(db, d.request_id);
  const role = await decisionRole(db, p, r, today);
  if (!canSeeDetails(p, r, role !== null)) throw notFound('Document');
  await audit(db, p.orgId, p.userId, 'leave_document.read', 'leave_document', docId, {});
  return d as { storage_key: string; file_name: string; content_type: string };
}

export async function addDelegation(db: Db, p: Principal, input: z.infer<typeof DelegationInput>, now: Date) {
  if (input.toUserId === p.userId) throw badRequest('self_delegation', 'Choose someone else');
  const ok = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role = ANY($2)`, [input.toUserId, STAFF_ROLES]);
  if (!ok) throw badRequest('not_staff', 'The delegate must be a staff member');
  const r = await one(db, `INSERT INTO leave_delegations (org_id, from_user_id, to_user_id, starts_on, ends_on, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [p.orgId, p.userId, input.toUserId, input.startsOn, input.endsOn, now]);
  await audit(db, p.orgId, p.userId, 'leave_delegation.created', 'leave_delegation', r.id, { ...input });
  return r;
}

// ------------------------------------------------------------------ balances (27)

export async function balances(db: Db, p: Principal, userId: string, year: number, today: string): Promise<LeaveBalance[]> {
  canReadStaff(p, userId);
  await ensureLeaveTypes(db, p.orgId);
  const prof = await ensureProfile(db, p.orgId, userId);
  const types = await many(db, `SELECT ${LEAVE_TYPE_COLS} FROM leave_types WHERE active ORDER BY tracked DESC, (code = 'annual') DESC, name_sq`);
  const lang = p.locale === 'en' ? 'en' : 'sq';
  const out: LeaveBalance[] = [];
  for (const t of types) {
    // Medical figures are shown to others only with medical access.
    if (t.medical && userId !== p.userId && !hasPermission(p, 'hr.medical')) continue;
    const b = await ledgerBalance(db, userId, t.id, year);
    const future = await one(
      db,
      `SELECT coalesce(sum(minutes), 0)::int AS m FROM leave_requests WHERE user_id = $1 AND leave_type_id = $2 AND status = 'approved'
         AND start_date > $3 AND extract(year FROM start_date) = $4`,
      [userId, t.id, today, year],
    );
    const usedUntracked = t.tracked ? 0 : (await one(
      db,
      `SELECT coalesce(sum(minutes), 0)::int AS m FROM leave_requests WHERE user_id = $1 AND leave_type_id = $2 AND status = 'approved' AND extract(year FROM start_date) = $3`,
      [userId, t.id, year],
    )).m;
    if (!t.tracked && usedUntracked === 0 && b.pendingMinutes === 0) continue;
    out.push({
      leaveTypeId: t.id, code: t.code, name: lang === 'en' ? t.nameEn : t.nameSq, tracked: t.tracked, medical: t.medical, year,
      dayMinutes: prof.day_minutes, ...b,
      usedMinutes: t.tracked ? b.usedMinutes : usedUntracked,
      approvedFutureMinutes: future.m,
    });
  }
  return out;
}

export async function ledger(db: Db, p: Principal, userId: string, year: number) {
  canReadStaff(p, userId);
  const rows = await many(
    db,
    `SELECT l.id, lt.code, lt.medical, l.kind, l.minutes, l.note, lr.number AS "requestNumber", u.full_name AS "createdBy", l.created_at AS "createdAt"
     FROM leave_ledger l JOIN leave_types lt ON lt.id = l.leave_type_id LEFT JOIN leave_requests lr ON lr.id = l.request_id LEFT JOIN users u ON u.id = l.created_by
     WHERE l.user_id = $1 AND l.year = $2 ORDER BY l.created_at`,
    [userId, year],
  );
  return rows.filter((r) => !r.medical || userId === p.userId || hasPermission(p, 'hr.medical'));
}

export async function adjustBalance(db: Db, p: Principal, input: LeaveAdjustmentInput, now: Date) {
  if (input.userId === p.userId) throw forbidden('You cannot adjust your own leave balance');
  const prof = await ensureProfile(db, p.orgId, input.userId);
  const type = await leaveType(db, input.leaveTypeId);
  if (!type.tracked) throw badRequest('not_tracked', 'This leave type has no balance');
  const minutes = daysToMinutes(input.days, prof.day_minutes) * (input.kind === 'expiry' && input.days > 0 ? -1 : 1);
  const r = await one(
    db,
    `INSERT INTO leave_ledger (org_id, user_id, leave_type_id, year, kind, minutes, note, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [p.orgId, input.userId, type.id, input.year, input.kind, minutes, input.note, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, 'leave_ledger.adjusted', 'user', input.userId, { ...input, minutes });
  return r;
}

// ------------------------------------------------------------------ substitution (28)

async function openSubstitutions(db: Db, p: Principal, r: any, now: Date) {
  const teacher = await maybeOne(db, `SELECT id FROM teachers WHERE user_id = $1`, [r.user_id]);
  if (!teacher) return;
  const classes = await affectedOccurrences(db, teacher.id, r);
  for (const c of classes) {
    if (c.substitutionStatus) continue;
    const ranked = await candidateFacts(db, c.occurrenceId, teacher.id);
    // No one available: flag the class as uncovered so a makeup can be planned.
    await db.query(
      `INSERT INTO substitutions (org_id, occurrence_id, original_teacher_id, leave_request_id, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [p.orgId, c.occurrenceId, teacher.id, r.id, ranked.length ? 'open' : 'uncovered', now],
    );
  }
}

export async function candidateFacts(db: Db, occurrenceId: string, originalTeacherId: string) {
  const o = await one(
    db,
    `SELECT o.*, to_char(o.local_date, 'YYYY-MM-DD') AS day, g.program_id, g.campus_id, c.timezone
     FROM occurrences o JOIN groups g ON g.id = o.group_id JOIN campuses c ON c.id = g.campus_id WHERE o.id = $1`,
    [occurrenceId],
  );
  const teachers = await many(db, `SELECT t.id, t.display_name, t.user_id FROM teachers t WHERE t.id <> $1 ORDER BY t.display_name`, [originalTeacherId]);
  const planned = Math.round((o.ends_at.getTime() - o.starts_at.getTime()) / 60_000) - o.planned_break_minutes;
  const facts: Array<SubstituteCandidateFacts & { name: string; reasons: string[] }> = [];
  for (const t of teachers) {
    const qualified = !!(await maybeOne(db, `SELECT 1 FROM teacher_qualifications WHERE teacher_id = $1 AND program_id = $2`, [t.id, o.program_id]));
    const clash = await maybeOne(
      db,
      `SELECT 1 FROM occurrences WHERE teacher_id = $1 AND status <> 'cancelled' AND tstzrange(starts_at, ends_at) && tstzrange($2, $3)`,
      [t.id, o.starts_at, o.ends_at],
    );
    const away = await maybeOne(
      db,
      `SELECT 1 FROM leave_requests WHERE user_id = $1 AND status IN ('pending','info_requested','approved') AND $2::date BETWEEN start_date AND end_date
         AND (start_time IS NULL OR (start_time < ($4::timestamptz AT TIME ZONE $5)::time AND end_time > ($3::timestamptz AT TIME ZONE $5)::time))`,
      [t.user_id, o.day, o.starts_at, o.ends_at, o.timezone],
    );
    const travel = await maybeOne(
      db,
      `SELECT 1 FROM occurrences x JOIN groups g ON g.id = x.group_id WHERE x.teacher_id = $1 AND x.status <> 'cancelled' AND x.local_date = $2
         AND g.campus_id <> $3 AND (abs(extract(epoch FROM x.starts_at - $5::timestamptz)) < 3600 OR abs(extract(epoch FROM $4::timestamptz - x.ends_at)) < 3600)`,
      [t.id, o.day, o.campus_id, o.starts_at, o.ends_at],
    );
    const week = await one(
      db,
      `SELECT coalesce(sum(extract(epoch FROM ends_at - starts_at)::int / 60 - planned_break_minutes), 0)::int AS m FROM occurrences
       WHERE teacher_id = $1 AND status <> 'cancelled' AND date_trunc('week', local_date) = date_trunc('week', $2::date)`,
      [t.id, o.day],
    );
    const rate = await findRate(db, t.id, o.group_id, o.day);
    facts.push({
      teacherId: t.id, name: t.display_name, qualified, busy: !!clash || !!away, campusTravel: !!travel, weekMinutes: week.m,
      costCents: rate ? grossEarningCents(planned, { basis: rate.basis, rateCents: Number(rate.rate_cents) }) : null,
      reasons: [clash ? 'teaching' : '', away ? 'away' : ''].filter(Boolean),
    });
  }
  return rankSubstitutes(facts);
}

const SUB_COLS = `s.id, s.status, s.note, s.occurrence_id AS "occurrenceId", to_char(o.local_date, 'YYYY-MM-DD') AS "localDate", o.starts_at AS "startsAt", o.ends_at AS "endsAt",
  g.name AS "groupName", r.name AS "roomName", ot.display_name AS "originalTeacher", st.display_name AS "substituteName", s.substitute_teacher_id AS "substituteTeacherId",
  lr.number AS "leaveNumber"`;
const SUB_FROM = `FROM substitutions s JOIN occurrences o ON o.id = s.occurrence_id JOIN groups g ON g.id = o.group_id JOIN rooms r ON r.id = o.room_id
  JOIN teachers ot ON ot.id = s.original_teacher_id LEFT JOIN teachers st ON st.id = s.substitute_teacher_id LEFT JOIN leave_requests lr ON lr.id = s.leave_request_id`;
const subView = (x: any) => ({ ...x, startsAt: x.startsAt.toISOString(), endsAt: x.endsAt.toISOString() });

export async function listSubstitutions(db: Db, status?: string) {
  const rows = await many(db, `SELECT ${SUB_COLS} ${SUB_FROM} WHERE ($1::text IS NULL OR s.status = $1) AND s.status <> 'withdrawn' ORDER BY o.starts_at`, [status ?? null]);
  return rows.map(subView);
}

export async function substitutionCandidates(db: Db, id: string) {
  const s = await maybeOne(db, `SELECT * FROM substitutions WHERE id = $1`, [id]);
  if (!s) throw notFound('Substitution');
  return candidateFacts(db, s.occurrence_id, s.original_teacher_id);
}

export async function proposeSubstitute(db: Db, p: Principal, id: string, teacherId: string, note: string | undefined, now: Date) {
  const s = await maybeOne(db, `SELECT * FROM substitutions WHERE id = $1 FOR UPDATE`, [id]);
  if (!s) throw notFound('Substitution');
  if (!['open', 'uncovered', 'proposed'].includes(s.status)) throw conflict('not_open', 'This class is not waiting for a substitute');
  const ranked = await candidateFacts(db, s.occurrence_id, s.original_teacher_id);
  if (!ranked.some((c) => c.teacherId === teacherId)) throw conflict('not_available', 'This teacher is not available at that time');
  await db.query(
    `UPDATE substitutions SET status = 'proposed', substitute_teacher_id = $2, proposed_by = $3, proposed_at = $4, note = $5 WHERE id = $1`,
    [id, teacherId, p.userId, now, note ?? null],
  );
  const t = await one(db, `SELECT user_id FROM teachers WHERE id = $1`, [teacherId]);
  const o = await one(db, `SELECT g.name, to_char(o.local_date, 'YYYY-MM-DD') AS day FROM occurrences o JOIN groups g ON g.id = o.group_id WHERE o.id = $1`, [s.occurrence_id]);
  // The offer names the class only: no reason and no details of the absent colleague's leave.
  await enqueue(db, p.orgId, 'substitution_offer', `substitution:${id}:offer:${teacherId}:${now.getTime()}`, { recipientUserId: t.user_id, title: `${o.name}, ${dmy(o.day)}` });
  await audit(db, p.orgId, p.userId, 'substitution.proposed', 'substitution', id, { teacherId });
}

export async function myOffers(db: Db, p: Principal) {
  if (!p.teacherId) return [];
  const rows = await many(db, `SELECT ${SUB_COLS} ${SUB_FROM} WHERE s.substitute_teacher_id = $1 AND s.status IN ('proposed','confirmed') ORDER BY o.starts_at`, [p.teacherId]);
  // The substitute sees the class, not the leave number of the absent colleague.
  return rows.map((x) => ({ ...subView(x), leaveNumber: undefined }));
}

export async function respondToOffer(db: Db, p: Principal, id: string, accept: boolean, note: string | undefined, now: Date) {
  const s = await maybeOne(db, `SELECT * FROM substitutions WHERE id = $1 FOR UPDATE`, [id]);
  if (!s || !p.teacherId || s.substitute_teacher_id !== p.teacherId) throw notFound('Substitution offer');
  if (s.status === 'confirmed' && accept) return { replayed: true };
  if (s.status !== 'proposed') throw conflict('not_proposed', 'This offer is no longer open');
  if (!accept) {
    await db.query(`UPDATE substitutions SET status = 'open', substitute_teacher_id = NULL, responded_at = $2, note = $3 WHERE id = $1`, [id, now, note ?? 'Declined']);
    await audit(db, p.orgId, p.userId, 'substitution.declined', 'substitution', id, {});
    return { replayed: false };
  }
  const ranked = await candidateFacts(db, s.occurrence_id, s.original_teacher_id);
  if (!ranked.some((c) => c.teacherId === p.teacherId)) throw conflict('not_available', 'You are no longer free at that time');
  const before = await one(db, `SELECT teacher_id FROM occurrences WHERE id = $1`, [s.occurrence_id]);
  // The calendar changes only now, after the substitute confirmed. The actual teacher is credited when they teach.
  await db.query(`UPDATE occurrences SET teacher_id = $2, original_teacher_id = coalesce(original_teacher_id, teacher_id) WHERE id = $1`, [s.occurrence_id, p.teacherId]);
  await db.query(
    `INSERT INTO occurrence_changes (org_id, occurrence_id, kind, before, after, reason, actor_user_id, at) VALUES ($1, $2, 'teacher_changed', $3, $4, NULL, $5, $6)`,
    [p.orgId, s.occurrence_id, JSON.stringify({ teacherId: before.teacher_id }), JSON.stringify({ teacherId: p.teacherId }), p.userId, now],
  );
  await db.query(`UPDATE substitutions SET status = 'confirmed', responded_at = $2 WHERE id = $1`, [id, now]);
  // One update per affected student's guardians for this change (scenario D), without any reason.
  const students = await many(
    db,
    `SELECT e.student_id FROM enrollments e JOIN occurrences o ON o.group_id = e.group_id WHERE o.id = $1 AND e.status = 'active'`,
    [s.occurrence_id],
  );
  for (const st of students) {
    await enqueue(db, p.orgId, 'substitute_assigned', `substitution:${id}:confirmed:${st.student_id}`, { studentId: st.student_id, occurrenceId: s.occurrence_id });
  }
  await audit(db, p.orgId, p.userId, 'substitution.confirmed', 'substitution', id, { occurrenceId: s.occurrence_id });
  return { replayed: false };
}

export async function markUncovered(db: Db, p: Principal, id: string, note: string | undefined) {
  const s = await maybeOne(db, `SELECT status FROM substitutions WHERE id = $1 FOR UPDATE`, [id]);
  if (!s) throw notFound('Substitution');
  if (!['open', 'proposed'].includes(s.status)) throw conflict('not_open', 'Only an open case can be marked uncovered');
  await db.query(`UPDATE substitutions SET status = 'uncovered', substitute_teacher_id = NULL, note = $2 WHERE id = $1`, [id, note ?? null]);
  await audit(db, p.orgId, p.userId, 'substitution.uncovered', 'substitution', id, {});
}
