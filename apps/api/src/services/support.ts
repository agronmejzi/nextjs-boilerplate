/**
 * Student support (requirement 38). A daily scan (and a manual "check now") evaluates the signal rules from
 * @edu/shared for every actively enrolled student and keeps one active flag per student and signal. Flags are
 * visible only to staff with support.manage; nothing is sent to students or guardians, nothing is blocked, and
 * there is no score or ranking. Staff can correct the evidence (the record is then ignored by the rules), record
 * meetings and outcomes, and close flags. Flags whose signal stops holding before anyone acted on them clear
 * themselves; closed flags lose their evidence after the retention period.
 */
import {
  DEFAULT_SUPPORT_SETTINGS, evaluateSupport,
  type SupportFacts, type SupportFlagDetail, type SupportFlagRow, type SupportSettings, type SupportSignal,
} from '@edu/shared';
import type { z } from 'zod';
import type * as S from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit } from './audit';

/** Days a closed flag keeps its evidence before it is archived (no permanent labels). */
export const SUPPORT_RETENTION_DAYS = 180;

export async function getSupportSettings(db: Db): Promise<SupportSettings> {
  const r = await one<{ s: SupportSettings }>(db, `SELECT support_settings AS s FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  return { ...DEFAULT_SUPPORT_SETTINGS, ...r.s };
}

export async function saveSupportSettings(db: Db, p: Principal, input: z.infer<typeof S.SupportSettingsInput>) {
  await db.query(`UPDATE organizations SET support_settings = $1 WHERE id = current_setting('app.org_id')::uuid`, [JSON.stringify(input)]);
  await audit(db, p.orgId, p.userId, 'support.settings_updated', 'organization', p.orgId, input);
  return getSupportSettings(db);
}

const minusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

/** Facts for one student over two windows (the rules compare the latest window with the one before). */
export async function gatherFacts(db: Db, studentId: string, today: string, s: SupportSettings, now: Date): Promise<SupportFacts> {
  const since = minusDays(today, 2 * s.windowDays);
  const attendance = await many(db,
    `SELECT a.id, to_char(o.local_date, 'YYYY-MM-DD') AS date, a.status, g.name AS label
     FROM attendance_records a JOIN occurrences o ON o.id = a.occurrence_id JOIN groups g ON g.id = o.group_id
     WHERE a.student_id = $1 AND o.local_date > $2::date AND o.local_date <= $3::date ORDER BY o.local_date`, [studentId, since, today]);
  const results = await many(db,
    `SELECT gr.id, to_char(coalesce(a.scheduled_at, a.due_at, gr.published_at) AT TIME ZONE c.timezone, 'YYYY-MM-DD') AS date,
            round(((gr.score - sc.min_value) / (sc.max_value - sc.min_value) * 100)::numeric, 1)::float AS percent, a.title AS label
     FROM grades gr JOIN assessments a ON a.id = gr.assessment_id JOIN grading_scales sc ON sc.id = a.scale_id
     JOIN groups g ON g.id = a.group_id JOIN campuses c ON c.id = g.campus_id
     WHERE gr.student_id = $1 AND gr.status = 'published' AND NOT gr.excused AND gr.score IS NOT NULL AND a.status = 'published'
     ORDER BY 2`, [studentId]);
  const missing = await many(db,
    `SELECT a.id, to_char(a.due_at AT TIME ZONE c.timezone, 'YYYY-MM-DD') AS date, a.title AS label
     FROM assessments a JOIN groups g ON g.id = a.group_id JOIN campuses c ON c.id = g.campus_id
     JOIN enrollments e ON e.group_id = a.group_id AND e.student_id = $1 AND e.status = 'active'
     WHERE a.status = 'published' AND a.accepts_submissions AND a.due_at IS NOT NULL AND a.due_at < $2 AND a.due_at >= e.start_date
       AND NOT EXISTS (SELECT 1 FROM submissions sb WHERE sb.assessment_id = a.id AND sb.student_id = $1)
       AND NOT EXISTS (SELECT 1 FROM grades gr WHERE gr.assessment_id = a.id AND gr.student_id = $1 AND (gr.excused OR gr.status = 'published'))
     ORDER BY a.due_at`, [studentId, now]);
  const lateSubmissions = await many(db,
    `SELECT sb.id, to_char(sb.submitted_at AT TIME ZONE c.timezone, 'YYYY-MM-DD') AS date, a.title AS label
     FROM submissions sb JOIN assessments a ON a.id = sb.assessment_id JOIN groups g ON g.id = a.group_id JOIN campuses c ON c.id = g.campus_id
     WHERE sb.student_id = $1 AND sb.late AND sb.submitted_at >= $2::date`, [studentId, since]);
  return { attendance, results, missing, lateSubmissions } as SupportFacts;
}

async function excludedFor(db: Db, studentId: string) {
  return new Set((await many<{ record_id: string }>(db, `SELECT record_id FROM support_corrections WHERE student_id = $1`, [studentId])).map((r) => r.record_id));
}

/** Re-evaluates one student and opens, refreshes or clears flags. Returns the signals that hold. */
export async function scanStudent(db: Db, orgId: string, studentId: string, today: string, now: Date, s?: SupportSettings): Promise<SupportSignal[]> {
  const settings = s ?? await getSupportSettings(db);
  const hits = evaluateSupport(await gatherFacts(db, studentId, today, settings, now), today, settings, await excludedFor(db, studentId));
  const active = await many(db, `SELECT id, signal, status, (SELECT count(*)::int FROM support_notes n WHERE n.flag_id = f.id) AS notes
                                 FROM support_flags f WHERE student_id = $1 AND status IN ('open','in_follow_up') FOR UPDATE`, [studentId]);
  for (const h of hits) {
    const cur = active.find((a) => a.signal === h.signal);
    if (cur) {
      await db.query(`UPDATE support_flags SET evidence = $2, summary = $3, signal_holds = true, updated_at = $4 WHERE id = $1`,
        [cur.id, JSON.stringify(h.evidence), JSON.stringify(h.summary), now]);
    } else {
      // Staff closed this before: reopen only when there is evidence they have not seen.
      const last = await maybeOne(db,
        `SELECT evidence FROM support_flags WHERE student_id = $1 AND signal = $2 AND status IN ('resolved','dismissed') AND NOT archived
         ORDER BY closed_at DESC LIMIT 1`, [studentId, h.signal]);
      const seen = new Set(((last?.evidence ?? []) as { id: string }[]).map((e) => e.id));
      if (last && h.evidence.every((e) => seen.has(e.id))) continue;
      await db.query(
        `INSERT INTO support_flags (org_id, student_id, signal, evidence, summary, opened_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6)`,
        [orgId, studentId, h.signal, JSON.stringify(h.evidence), JSON.stringify(h.summary), now]);
    }
  }
  for (const a of active.filter((x) => !hits.some((h) => h.signal === x.signal))) {
    // Nobody has acted on it yet: it clears itself. Otherwise staff close it, but the screen shows it no longer holds.
    if (a.status === 'open' && a.notes === 0) {
      await db.query(`UPDATE support_flags SET status = 'cleared', signal_holds = false, closed_reason = 'signal_cleared', closed_at = $2, updated_at = $2 WHERE id = $1`, [a.id, now]);
    } else {
      await db.query(`UPDATE support_flags SET signal_holds = false, updated_at = $2 WHERE id = $1`, [a.id, now]);
    }
  }
  return hits.map((h) => h.signal);
}

/** Scans every actively enrolled student of the current school and archives old closed flags. */
export async function scanSchool(db: Db, orgId: string, today: string, now: Date) {
  const settings = await getSupportSettings(db);
  const students = await many<{ id: string }>(db,
    `SELECT DISTINCT s.id FROM students s JOIN enrollments e ON e.student_id = s.id AND e.status = 'active' WHERE s.status = 'active'`);
  let flagged = 0;
  for (const st of students) if ((await scanStudent(db, orgId, st.id, today, now, settings)).length) flagged++;
  const archived = await db.query(
    `UPDATE support_flags SET archived = true, evidence = '[]', summary = '{}' WHERE NOT archived AND closed_at IS NOT NULL AND closed_at < $1`,
    [new Date(now.getTime() - SUPPORT_RETENTION_DAYS * 86400000)]);
  await db.query(`UPDATE organizations SET support_scanned_at = $1 WHERE id = $2`, [now, orgId]);
  return { students: students.length, flagged, archived: archived.rowCount ?? 0 };
}

/** Worker: daily scan per school, in the school's own tenant context. */
export async function runSupportScans(database: Database, now: Date, todayFor: (orgId: string) => string = () => now.toISOString().slice(0, 10)) {
  const due = await database.withUser(null, (db) => many<{ id: string }>(db, `SELECT * FROM orgs_due_support_scan($1)`, [now]));
  let n = 0;
  for (const o of due) {
    await database.withTenant({ orgId: o.id, userId: null }, (db) => scanSchool(db, o.id, todayFor(o.id), now));
    n++;
  }
  return n;
}

const ROW = `f.id, f.student_id AS "studentId", s.first_name || ' ' || s.last_name AS "studentName", f.signal, f.status, f.summary,
  f.opened_at AS "openedAt", f.updated_at AS "updatedAt", f.assigned_user_id AS "assignedUserId", u.full_name AS "assignedName",
  f.signal_holds AS "signalHolds", f.closed_reason AS "closedReason",
  (SELECT to_char(max(n.follow_up_on), 'YYYY-MM-DD') FROM support_notes n WHERE n.flag_id = f.id) AS "nextFollowUp"`;
const FROM = `support_flags f JOIN students s ON s.id = f.student_id LEFT JOIN users u ON u.id = f.assigned_user_id`;

/** Active flags by default, newest first (never ordered by severity). */
export async function listFlags(db: Db, q: { status?: 'active' | 'closed'; studentId?: string }): Promise<SupportFlagRow[]> {
  const cond = q.status === 'closed' ? `f.status IN ('resolved','dismissed','cleared') AND NOT f.archived` : `f.status IN ('open','in_follow_up')`;
  return many(db, `SELECT ${ROW} FROM ${FROM} WHERE ${cond} AND ($1::uuid IS NULL OR f.student_id = $1) ORDER BY f.opened_at DESC LIMIT 200`, [q.studentId ?? null]);
}

export async function getFlag(db: Db, id: string): Promise<SupportFlagDetail> {
  const f = await maybeOne(db, `SELECT ${ROW}, f.evidence, f.archived FROM ${FROM} WHERE f.id = $1`, [id]);
  if (!f) throw notFound('Support flag');
  const corrections = await many(db,
    `SELECT c.id, c.record_type AS type, c.record_id AS "recordId", c.reason, u.full_name AS by, c.created_at AS at
     FROM support_corrections c JOIN users u ON u.id = c.created_by WHERE c.student_id = $1 ORDER BY c.created_at`, [f.studentId]);
  const notes = await many(db,
    `SELECT n.id, n.kind, n.at, n.participants, n.summary, n.next_step AS "nextStep", to_char(n.follow_up_on, 'YYYY-MM-DD') AS "followUpOn", n.outcome, u.full_name AS by
     FROM support_notes n JOIN users u ON u.id = n.created_by WHERE n.flag_id = $1 ORDER BY n.at`, [id]);
  // Only corrections that concern this flag's evidence (a student can have several flags).
  const ids = new Set((f.evidence as { id: string }[]).map((e) => e.id));
  return { ...f, corrections: corrections.filter((c) => ids.has(c.recordId)), notes } as SupportFlagDetail;
}

export async function updateFlag(db: Db, p: Principal, id: string, input: z.infer<typeof S.SupportFlagUpdate>, now: Date) {
  const f = await maybeOne(db, `SELECT status FROM support_flags WHERE id = $1 FOR UPDATE`, [id]);
  if (!f) throw notFound('Support flag');
  if (input.assignedUserId) {
    const ok = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'`, [input.assignedUserId]);
    if (!ok) throw badRequest('not_staff', 'The person is not active staff of this school');
  }
  if (input.status) {
    const closing = ['resolved', 'dismissed'].includes(input.status);
    if (!['open', 'in_follow_up'].includes(f.status)) throw conflict('flag_closed', 'The flag is already closed');
    if (closing && !input.reason) throw badRequest('reason_required', 'Say why the flag is closed');
    await db.query(`UPDATE support_flags SET status = $2, closed_reason = $3, closed_at = $4, updated_at = $5 WHERE id = $1`,
      [id, input.status, closing ? input.reason : null, closing ? now : null, now]);
  }
  if (input.assignedUserId !== undefined) await db.query(`UPDATE support_flags SET assigned_user_id = $2, updated_at = $3 WHERE id = $1`, [id, input.assignedUserId, now]);
  await audit(db, p.orgId, p.userId, 'support.flag_updated', 'support_flag', id, input);
  return getFlag(db, id);
}

export async function addNote(db: Db, p: Principal, id: string, input: z.infer<typeof S.SupportNoteInput>, now: Date) {
  const f = await maybeOne(db, `SELECT status FROM support_flags WHERE id = $1 FOR UPDATE`, [id]);
  if (!f) throw notFound('Support flag');
  if (!['open', 'in_follow_up'].includes(f.status)) throw conflict('flag_closed', 'The flag is already closed');
  await db.query(
    `INSERT INTO support_notes (org_id, flag_id, kind, at, participants, summary, next_step, follow_up_on, outcome, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [p.orgId, id, input.kind, input.at, input.participants, input.summary, input.nextStep, input.followUpOn, input.outcome, p.userId, now]);
  const status = input.outcome === 'resolved' ? 'resolved' : 'in_follow_up';
  await db.query(`UPDATE support_flags SET status = $2, closed_reason = $3, closed_at = $4, updated_at = $5, assigned_user_id = coalesce(assigned_user_id, $6) WHERE id = $1`,
    [id, status, status === 'resolved' ? 'outcome_resolved' : null, status === 'resolved' ? now : null, now, p.userId]);
  await audit(db, p.orgId, p.userId, 'support.note_added', 'support_flag', id, { kind: input.kind, outcome: input.outcome });
  return getFlag(db, id);
}

/** Staff say a record in the evidence is wrong (for example an absence that was excused). The rules then ignore it. */
export async function addCorrection(db: Db, p: Principal, id: string, input: z.infer<typeof S.SupportCorrectionInput>, today: string, now: Date) {
  const f = await maybeOne(db, `SELECT student_id, evidence FROM support_flags WHERE id = $1`, [id]);
  if (!f) throw notFound('Support flag');
  if (!(f.evidence as { id: string }[]).some((e) => e.id === input.recordId)) throw badRequest('not_in_evidence', 'The record is not part of this flag');
  await db.query(
    `INSERT INTO support_corrections (org_id, student_id, flag_id, record_type, record_id, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [p.orgId, f.student_id, id, input.type, input.recordId, input.reason, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'support.evidence_corrected', 'support_flag', id, input);
  await scanStudent(db, p.orgId, f.student_id, today, now);
  return getFlag(db, id);
}

export async function supportStaff(db: Db) {
  return many(db, `SELECT DISTINCT u.id, u.full_name AS name FROM memberships m JOIN users u ON u.id = m.user_id
                   WHERE m.status = 'active' AND m.role IN ('org_admin','manager') ORDER BY 2`);
}
