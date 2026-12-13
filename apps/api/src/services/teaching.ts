import {
  classEarning,
  evaluateVerification,
  grossEarningCents,
  type RoundingRule,
  nextSessionState,
  replaySession,
  type ApprovalRow,
  type ConfirmAttendanceInput,
  type RateBasis,
  type RosterEntry,
  type SessionActionInput,
  type SessionEventType,
  type SessionState,
  type TeachingSessionView,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit, enqueue } from './audit';
import { firstOpenMonth, isLocked, lockMonthRow } from './payroll';
import { onApprovedLeave, remindTeacher } from './exceptions';

const TIMELINE_TYPE: Record<SessionEventType, string> = {
  start: 'class_started',
  pause: 'class_paused',
  resume: 'class_resumed',
  end: 'class_ended',
};

/** Guardians are alerted on start and end of every class (requirement 12); pauses only appear in the timeline. */
const NOTIFY_ON: SessionEventType[] = ['start', 'end'];

export async function teachingView(db: Db, occurrenceId: string): Promise<TeachingSessionView | null> {
  const s = await maybeOne(
    db,
    `SELECT id, occurrence_id, state, started_at, ended_at, active_seconds, paused_seconds, planned_minutes,
            payable_minutes, approval_status, exceptions
     FROM teaching_sessions WHERE occurrence_id = $1`,
    [occurrenceId],
  );
  if (!s) return null;
  const events = await many(
    db,
    `SELECT e.type, e.at, e.verification, u.full_name AS actor_name FROM teaching_session_events e JOIN users u ON u.id = e.actor_user_id
     WHERE e.session_id = $1 ORDER BY e.at, e.id`,
    [s.id],
  );
  return {
    id: s.id,
    occurrenceId: s.occurrence_id,
    state: s.state,
    startedAt: s.started_at?.toISOString() ?? null,
    endedAt: s.ended_at?.toISOString() ?? null,
    activeSeconds: s.active_seconds,
    pausedSeconds: s.paused_seconds,
    plannedMinutes: s.planned_minutes,
    payableMinutes: s.payable_minutes,
    approvalStatus: s.approval_status,
    exceptions: s.exceptions,
    events: events.map((e) => ({ type: e.type, at: e.at.toISOString(), actorName: e.actor_name, verification: e.verification ?? null })),
  };
}

async function rosterStudentIds(db: Db, groupId: string, localDate: string): Promise<string[]> {
  const rows = await many<{ student_id: string }>(
    db,
    `SELECT e.student_id FROM enrollments e JOIN students s ON s.id = e.student_id
     WHERE e.group_id = $1 AND e.status = 'active' AND e.start_date <= $2 AND s.status = 'active'`,
    [groupId, localDate],
  );
  return rows.map((r) => r.student_id);
}

async function loadOwnOccurrence(db: Db, p: Principal, occurrenceId: string, lock = false) {
  const o = await maybeOne(
    db,
    `SELECT o.*, to_char(o.local_date, 'YYYY-MM-DD') AS local_date_s, org.start_window_before_min,
            org.late_start_threshold_min, org.early_finish_threshold_min, org.overtime_threshold_min,
            org.verify_mode, org.verify_methods, org.verify_at, r.qr_code, c.latitude, c.longitude, c.radius_m, c.allowed_networks, c.timezone AS campus_tz
     FROM occurrences o JOIN organizations org ON org.id = o.org_id
     JOIN rooms r ON r.id = o.room_id JOIN campuses c ON c.id = r.campus_id
     WHERE o.id = $1 ${lock ? 'FOR UPDATE OF o' : ''}`,
    [occurrenceId],
  );
  if (!o) throw notFound('Class');
  if (!p.teacherId || o.teacher_id !== p.teacherId) throw forbidden('Only the assigned teacher can operate this class');
  return o;
}

/**
 * Start / Pause / Resume / End (requirement 19). Server timestamps only.
 * Invalid transitions and overlapping open sessions are rejected. Every
 * action carries an idempotency key, so a retried tap changes nothing.
 */
/**
 * Optional presence check at start/end (requirement 19). Returns null when the school has it off or
 * the action is not checked. In 'require' mode a failed check blocks the action unless the teacher
 * gives a manual-exception reason; in both modes a failed check marks the record for review.
 */
function checkPresence(o: any, input: SessionActionInput, ip: string | null) {
  if (o.verify_mode === 'off' || !(input.action === 'start' || input.action === 'end')) return null;
  if (!o.verify_at.includes(input.action) || o.verify_methods.length === 0) return null;
  const result = evaluateVerification(
    {
      methods: o.verify_methods,
      roomCode: o.qr_code,
      campus: { latitude: o.latitude, longitude: o.longitude, radiusM: o.radius_m },
      networks: o.allowed_networks,
      ip,
    },
    input.verification,
  );
  if (!result.verified && o.verify_mode === 'require' && !input.manualExceptionReason) {
    throw new ApiError(409, 'verification_failed',
      'Presence could not be confirmed (room code, location or school network). Try again, or give a reason to continue as a manual exception for review.',
      { results: result.results });
  }
  return result;
}

export async function sessionAction(
  db: Db, p: Principal, occurrenceId: string, input: SessionActionInput, now: Date, ctx: { ip?: string | null } = {},
) {
  const o = await loadOwnOccurrence(db, p, occurrenceId, true);
  const replay = await maybeOne(db, `SELECT id FROM teaching_session_events WHERE idempotency_key = $1`, [input.idempotencyKey]);
  if (replay) return { replayed: true, teaching: await teachingView(db, occurrenceId) };
  if (o.status === 'cancelled') throw conflict('class_cancelled', 'This class was cancelled');

  let session = await maybeOne(db, `SELECT * FROM teaching_sessions WHERE occurrence_id = $1 FOR UPDATE`, [occurrenceId]);
  const current: SessionState = session ? session.state : 'not_started';
  const next = nextSessionState(current, input.action);
  if (!next) {
    throw conflict('invalid_transition', `Cannot ${input.action} a class that is ${current.replace('_', ' ')}`, { state: current });
  }
  const check = checkPresence(o, input, ctx.ip ?? null);
  const unverified = !!check && !check.verified;

  if (input.action === 'start') {
    const windowOpens = new Date(o.starts_at.getTime() - o.start_window_before_min * 60_000);
    const outside = now < windowOpens || now > o.ends_at;
    if (outside && !input.manualExceptionReason) {
      throw new ApiError(409, 'outside_start_window',
        'The class can be started from shortly before its planned start until its planned end. Give a reason to start it as a manual exception for review.',
        { windowOpens: windowOpens.toISOString(), plannedEnd: o.ends_at.toISOString() });
    }
    const open = await maybeOne(db, `SELECT id FROM teaching_sessions WHERE teacher_id = $1 AND state <> 'ended'`, [o.teacher_id]);
    if (open) throw conflict('overlapping_session', 'You already have a class in progress. End it before starting another.');
    // Overlapping work (requirement 23): the class is not blocked, it is flagged for review.
    const onLeave = await onApprovedLeave(db, o.teacher_id, o.local_date_s, o.starts_at, o.ends_at, o.campus_tz);
    const plannedMinutes = Math.round((o.ends_at.getTime() - o.starts_at.getTime()) / 60_000) - o.planned_break_minutes;
    session = await one(
      db,
      `INSERT INTO teaching_sessions (org_id, occurrence_id, teacher_id, state, started_at, planned_minutes, exceptions, manual_exception_reason)
       VALUES ($1, $2, $3, 'in_progress', $4, $5, $6, $7) RETURNING *`,
      [p.orgId, occurrenceId, o.teacher_id, now, plannedMinutes,
        [...(outside ? ['outside_window'] : []), ...(unverified ? ['verification_failed'] : []), ...(onLeave ? ['overlapping_work'] : [])],
        input.manualExceptionReason ?? null],
    );
  }

  const evt = await one<{ id: string }>(
    db,
    `INSERT INTO teaching_session_events (org_id, session_id, type, at, actor_user_id, idempotency_key, verification)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [p.orgId, session.id, input.action, now, p.userId, input.idempotencyKey,
      check ? JSON.stringify({ verified: check.verified, results: check.results }) : null],
  );
  const events = await many(db, `SELECT type, at FROM teaching_session_events WHERE session_id = $1 ORDER BY at, id`, [session.id]);
  const totals = replaySession(events.map((e) => ({ type: e.type, at: e.at })));

  if (input.action === 'end') {
    const payable = Math.floor(totals.activeSeconds / 60);
    const exceptions = new Set<string>(session.exceptions);
    if (totals.startedAt!.getTime() > o.starts_at.getTime() + o.late_start_threshold_min * 60_000) exceptions.add('late_start');
    if (now.getTime() < o.ends_at.getTime() - o.early_finish_threshold_min * 60_000) exceptions.add('early_finish');
    if (payable > session.planned_minutes + o.overtime_threshold_min) exceptions.add('overtime');
    if (unverified) exceptions.add('verification_failed');
    if (unverified && input.manualExceptionReason) {
      await db.query(`UPDATE teaching_sessions SET manual_exception_reason = concat_ws(' | ', manual_exception_reason, $2::text) WHERE id = $1`,
        [session.id, input.manualExceptionReason]);
    }
    const att = await one<{ total: number; attended: number }>(
      db,
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status IN ('present','late'))::int AS attended
       FROM attendance_records WHERE occurrence_id = $1`,
      [occurrenceId],
    );
    if (att.total === 0) exceptions.add('attendance_missing');
    else if (att.attended === 0) exceptions.add('empty_class');
    await db.query(
      `UPDATE teaching_sessions SET state = 'ended', ended_at = $2, active_seconds = $3, paused_seconds = $4, payable_minutes = $5,
         exceptions = $6, approval_status = CASE WHEN cardinality($6::text[]) > 0 THEN 'needs_review' ELSE 'pending' END
       WHERE id = $1`,
      [session.id, now, totals.activeSeconds, totals.pausedSeconds, payable, [...exceptions]],
    );
    await db.query(`UPDATE occurrences SET status = 'completed' WHERE id = $1`, [occurrenceId]);
    if (exceptions.size > 0) await remindTeacher(db, p.orgId, occurrenceId, 'explain');
  } else {
    await db.query(`UPDATE teaching_sessions SET state = $2, active_seconds = $3, paused_seconds = $4 WHERE id = $1`, [
      session.id, next, totals.activeSeconds, totals.pausedSeconds,
    ]);
  }

  // Class-level timeline events. They say the class began or ended; they make no claim that a child attended.
  const students = await rosterStudentIds(db, o.group_id, o.local_date_s);
  for (const studentId of students) {
    const sourceKey = `${TIMELINE_TYPE[input.action]}:${evt.id}:${studentId}`;
    await db.query(
      `INSERT INTO timeline_events (org_id, student_id, type, occurrence_id, occurred_at, verification, source_key)
       VALUES ($1, $2, $3, $4, $5, 'class_session', $6) ON CONFLICT (org_id, source_key) DO NOTHING`,
      [p.orgId, studentId, TIMELINE_TYPE[input.action], occurrenceId, now, sourceKey],
    );
    if (NOTIFY_ON.includes(input.action)) {
      await enqueue(db, p.orgId, TIMELINE_TYPE[input.action]!, sourceKey, { studentId, occurrenceId, at: now.toISOString() });
    }
  }
  await audit(db, p.orgId, p.userId, `teaching_session.${input.action}`, 'teaching_session', session.id, {
    occurrenceId,
    manualExceptionReason: input.manualExceptionReason ?? null,
  });
  return { replayed: false, teaching: await teachingView(db, occurrenceId) };
}

export async function roster(db: Db, p: Principal, occurrenceId: string): Promise<RosterEntry[]> {
  const o = await maybeOne(db, `SELECT group_id, teacher_id, to_char(local_date, 'YYYY-MM-DD') AS local_date FROM occurrences WHERE id = $1`, [occurrenceId]);
  if (!o) throw notFound('Class');
  if (o.teacher_id !== p.teacherId && !hasPermission(p, 'sessions.read_all')) throw forbidden();
  return many(
    db,
    `SELECT s.id AS "studentId", s.first_name || ' ' || s.last_name AS name, a.status AS attendance, a.confirmed_at AS "confirmedAt"
     FROM enrollments e JOIN students s ON s.id = e.student_id
     LEFT JOIN attendance_records a ON a.occurrence_id = $1 AND a.student_id = s.id
     WHERE e.group_id = $2 AND e.status = 'active' AND e.start_date <= $3 AND s.status = 'active'
     ORDER BY s.last_name, s.first_name`,
    [occurrenceId, o.group_id, o.local_date],
  );
}

/**
 * Scenario E: a schedule alone creates no attendance, and attendance can only
 * be confirmed after the teacher has started the class. Each confirmation adds
 * a separate verified timeline event.
 */
export async function confirmAttendance(db: Db, p: Principal, occurrenceId: string, input: ConfirmAttendanceInput, now: Date) {
  const o = await loadOwnOccurrence(db, p, occurrenceId, true);
  const session = await maybeOne(db, `SELECT id, state FROM teaching_sessions WHERE occurrence_id = $1`, [occurrenceId]);
  if (!session) throw conflict('class_not_started', 'Start the class before confirming attendance');
  const allowed = new Set(await rosterStudentIds(db, o.group_id, o.local_date_s));
  for (const r of input.records) {
    if (!allowed.has(r.studentId)) throw badRequest('not_in_roster', 'A student in the list is not enrolled in this class');
  }
  for (const r of input.records) {
    const prev = await maybeOne(db, `SELECT status FROM attendance_records WHERE occurrence_id = $1 AND student_id = $2`, [occurrenceId, r.studentId]);
    if (prev?.status === r.status) continue;
    await db.query(
      `INSERT INTO attendance_records (org_id, occurrence_id, student_id, status, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (occurrence_id, student_id) DO UPDATE SET status = EXCLUDED.status, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at`,
      [p.orgId, occurrenceId, r.studentId, r.status, p.userId, now],
    );
    const type = `attendance_${r.status}`;
    const sourceKey = `${type}:${occurrenceId}:${r.studentId}`;
    await db.query(
      `INSERT INTO timeline_events (org_id, student_id, type, occurrence_id, occurred_at, verification, source_key)
       VALUES ($1, $2, $3, $4, $5, 'verified_teacher', $6) ON CONFLICT (org_id, source_key) DO NOTHING`,
      [p.orgId, r.studentId, type, occurrenceId, now, sourceKey],
    );
    await enqueue(db, p.orgId, type, sourceKey, { studentId: r.studentId, occurrenceId, at: now.toISOString() });
    await audit(db, p.orgId, p.userId, prev ? 'attendance.corrected' : 'attendance.confirmed', 'attendance', `${occurrenceId}:${r.studentId}`, {
      from: prev?.status ?? null,
      to: r.status,
    });
  }
  return roster(db, p, occurrenceId);
}

/**
 * Requirement 23: an open session past its planned end plus the grace period
 * is flagged "forgotten_stop" for review. No end time is invented.
 */
export async function flagForgottenStop(db: Db, sessionId: string, now: Date): Promise<boolean> {
  const r = await db.query(
    `UPDATE teaching_sessions ts SET exceptions = array_append(ts.exceptions, 'forgotten_stop'), approval_status = 'needs_review'
     FROM occurrences o, organizations org
     WHERE ts.id = $1 AND o.id = ts.occurrence_id AND org.id = ts.org_id AND ts.state <> 'ended'
       AND NOT ('forgotten_stop' = ANY(ts.exceptions))
       AND $2::timestamptz > o.ends_at + make_interval(mins => org.forgotten_stop_after_min)
     RETURNING ts.id, ts.org_id, ts.occurrence_id`,
    [sessionId, now],
  );
  if (r.rowCount) await remindTeacher(db, r.rows[0].org_id, r.rows[0].occurrence_id, 'forgotten_stop');
  return (r.rowCount ?? 0) > 0;
}

// ------------------------------------------------------------------ approvals

export interface RateRow {
  id: string; basis: RateBasis; rate_cents: number; break_paid: boolean; rounding: RoundingRule;
  included_minutes: number | null; overtime_rate_cents: number | null; share_basis_points: number | null;
  revenue_basis: 'collected' | 'earned'; late_cancel_paid: boolean; late_cancel_hours: number; group_id: string | null;
}

/** Rate version terms in the shape the shared calculations take. */
export const termsOf = (r: RateRow) => ({
  basis: r.basis, rateCents: Number(r.rate_cents), breakPaid: r.break_paid, rounding: r.rounding,
  includedMinutes: r.included_minutes, overtimeRateCents: r.overtime_rate_cents == null ? null : Number(r.overtime_rate_cents),
  shareBasisPoints: r.share_basis_points, revenueBasis: r.revenue_basis,
});

export async function findRate(db: Db, teacherId: string, groupId: string, localDate: string) {
  return maybeOne<RateRow>(
    db,
    `SELECT * FROM rate_versions
     WHERE teacher_id = $1 AND (group_id = $2 OR group_id IS NULL) AND effective_from <= $3
     ORDER BY (group_id IS NOT NULL) DESC, effective_from DESC, created_at DESC LIMIT 1`,
    [teacherId, groupId, localDate],
  );
}

export async function listApprovals(
  db: Db, filter: { status?: string; teacherId?: string; groupId?: string; from?: string; to?: string } = {},
): Promise<ApprovalRow[]> {
  const rows = await many(
    db,
    `SELECT ts.id, ts.occurrence_id, ts.teacher_id, t.display_name, g.name AS group_name, o.group_id,
            to_char(o.local_date, 'YYYY-MM-DD') AS local_date, ts.started_at, ts.ended_at, ts.planned_minutes,
            ts.payable_minutes, ts.paused_seconds, ts.approval_status, ts.exceptions, te.amount_cents
     FROM teaching_sessions ts JOIN occurrences o ON o.id = ts.occurrence_id JOIN teachers t ON t.id = ts.teacher_id
     JOIN groups g ON g.id = o.group_id LEFT JOIN teaching_earnings te ON te.teaching_session_id = ts.id
     WHERE ($1::text IS NULL OR ts.approval_status = $1) AND ($2::uuid IS NULL OR ts.teacher_id = $2)
       AND ($3::uuid IS NULL OR o.group_id = $3) AND ($4::date IS NULL OR o.local_date >= $4) AND ($5::date IS NULL OR o.local_date <= $5)
     ORDER BY o.starts_at DESC`,
    [filter.status ?? null, filter.teacherId ?? null, filter.groupId ?? null, filter.from ?? null, filter.to ?? null],
  );
  const out: ApprovalRow[] = [];
  for (const r of rows) {
    let amount: number | null = r.amount_cents;
    if (amount == null && r.payable_minutes != null) {
      const rate = await findRate(db, r.teacher_id, r.group_id, r.local_date);
      amount = rate ? grossEarningCents(r.payable_minutes, { basis: rate.basis, rateCents: rate.rate_cents }) : null;
    }
    out.push({
      teachingSessionId: r.id,
      occurrenceId: r.occurrence_id,
      teacherId: r.teacher_id,
      teacherName: r.display_name,
      groupName: r.group_name,
      localDate: r.local_date,
      startedAt: r.started_at?.toISOString() ?? null,
      endedAt: r.ended_at?.toISOString() ?? null,
      plannedMinutes: r.planned_minutes,
      payableMinutes: r.payable_minutes,
      pausedMinutes: Math.floor(r.paused_seconds / 60),
      approvalStatus: r.approval_status,
      exceptions: r.exceptions,
      amountCents: amount,
    });
  }
  return out;
}

/**
 * Approves a finished teaching record and fixes its gross earning at the rate
 * in effect on the class date. Idempotent: a second approval or a retry
 * returns the same amount (scenario A).
 */
export async function approveSession(db: Db, p: Principal, sessionId: string, note: string | undefined, now: Date) {
  const s = await maybeOne(
    db,
    `SELECT ts.*, o.group_id, to_char(o.local_date, 'YYYY-MM-DD') AS local_date FROM teaching_sessions ts
     JOIN occurrences o ON o.id = ts.occurrence_id WHERE ts.id = $1 FOR UPDATE OF ts`,
    [sessionId],
  );
  if (!s) throw notFound('Teaching record');
  if (p.teacherId && s.teacher_id === p.teacherId) throw forbidden('You cannot approve your own teaching record');
  if (s.approval_status === 'approved') {
    const e = await one(db, `SELECT amount_cents, to_char(pay_month, 'YYYY-MM') AS pay_month FROM teaching_earnings WHERE teaching_session_id = $1`, [sessionId]);
    return { replayed: true, amountCents: Number(e.amount_cents), payMonth: e.pay_month as string };
  }
  if (s.state !== 'ended') throw conflict('not_ended', 'The class has not been ended. An unfinished record cannot be approved.');
  if (s.approval_status === 'rejected') throw conflict('rejected', 'This record was rejected');
  if (s.approval_status === 'needs_review' && !note) {
    throw badRequest('note_required', 'This record has exceptions. Add a review note to approve it.', { exceptions: s.exceptions });
  }
  const rate = await findRate(db, s.teacher_id, s.group_id, s.local_date);
  if (!rate) throw conflict('no_rate', 'No compensation rate is in effect for this teacher on the class date');
  // Requirement 20: the version's break and rounding policy apply once; a per-student rate counts students marked present or late.
  const att = await one<{ n: number }>(db,
    `SELECT count(*)::int AS n FROM attendance_records WHERE occurrence_id = $1 AND status IN ('present','late')`, [s.occurrence_id]);
  const { minutes, amountCents: amount } = classEarning(termsOf(rate), {
    payableMinutes: s.payable_minutes, pausedMinutes: Math.floor(s.paused_seconds / 60), attendedStudents: att.n,
  });
  // A locked month never changes (scenario B): a late approval is posted to the next open month, with a note.
  const classMonth = (s.local_date as string).slice(0, 7);
  await lockMonthRow(db, p.orgId, classMonth);
  let payMonth = classMonth;
  if (await isLocked(db, classMonth)) {
    if (!note) {
      throw conflict('period_locked', 'The pay month of this class is locked. Add a note: the amount will be paid in the next open month.', { classMonth });
    }
    payMonth = await firstOpenMonth(db, classMonth);
  }
  await db.query(
    `INSERT INTO teaching_earnings (org_id, teaching_session_id, teacher_id, rate_version_id, payable_minutes, basis, rate_cents, amount_cents, approved_at, pay_month, students)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (teaching_session_id) DO NOTHING`,
    [p.orgId, sessionId, s.teacher_id, rate.id, minutes, rate.basis, rate.rate_cents, amount, now, `${payMonth}-01`,
      rate.basis === 'per_eligible_student' ? att.n : null],
  );
  await db.query(
    `UPDATE teaching_sessions SET approval_status = 'approved', approved_by = $2, approved_at = $3, approval_note = $4 WHERE id = $1`,
    [sessionId, p.userId, now, note ?? null],
  );
  await audit(db, p.orgId, p.userId, 'teaching_session.approved', 'teaching_session', sessionId, {
    amountCents: amount, payableMinutes: minutes, rateVersionId: rate.id, note: note ?? null, payMonth,
  });
  return { replayed: false, amountCents: amount, payMonth };
}

export async function rejectSession(db: Db, p: Principal, sessionId: string, note: string) {
  const s = await maybeOne(db, `SELECT id, teacher_id, approval_status FROM teaching_sessions WHERE id = $1 FOR UPDATE`, [sessionId]);
  if (!s) throw notFound('Teaching record');
  if (p.teacherId && s.teacher_id === p.teacherId) throw forbidden('You cannot review your own teaching record');
  if (s.approval_status === 'approved') throw conflict('already_approved', 'Approved records need a documented adjustment instead');
  await db.query(`UPDATE teaching_sessions SET approval_status = 'rejected', approval_note = $2 WHERE id = $1`, [sessionId, note]);
  await audit(db, p.orgId, p.userId, 'teaching_session.rejected', 'teaching_session', sessionId, { note });
}
