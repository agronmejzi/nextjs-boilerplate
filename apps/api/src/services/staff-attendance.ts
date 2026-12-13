/**
 * Staff attendance (requirement 29). Shift events are append-only; daily figures are derived by the
 * shared computeShiftDay so the screens and the API agree. Teaching inside a shift is counted once.
 */
import {
  computeShiftDay, nextShiftState, replayShift, teachingIntervals, allowedShiftActions,
  type ShiftDay, type ShiftEventKind, type ShiftSettingsInput, type ShiftTimes,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit } from './audit';
import { ensureProfile } from './hr';

const DEFAULT_TZ = 'Europe/Belgrade';

export function localDateIn(at: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

interface ShiftProfile {
  user_id: string;
  manager_user_id: string | null;
  tracks_shifts: boolean;
  shift_times: ShiftTimes;
  late_grace_minutes: number;
  work_schedule: Record<string, number>;
  timezone: string;
  shifts_from?: string | null;
}

async function shiftProfile(db: Db, orgId: string, userId: string): Promise<ShiftProfile> {
  await ensureProfile(db, orgId, userId);
  return one<ShiftProfile>(
    db,
    `SELECT sp.user_id, sp.manager_user_id, sp.tracks_shifts, sp.shift_times, sp.late_grace_minutes, sp.work_schedule, to_char(sp.shifts_from, 'YYYY-MM-DD') AS shifts_from,
            COALESCE(c.timezone, (SELECT timezone FROM campuses ORDER BY name LIMIT 1), $2) AS timezone
     FROM staff_profiles sp LEFT JOIN campuses c ON c.id = sp.campus_id WHERE sp.user_id = $1`,
    [userId, DEFAULT_TZ],
  );
}

function canManage(p: Principal, prof: { manager_user_id: string | null }) {
  return hasPermission(p, 'hr.manage') || prof.manager_user_id === p.userId;
}

function canRead(p: Principal, prof: { user_id: string; manager_user_id: string | null }) {
  return p.userId === prof.user_id || hasPermission(p, 'hr.read') || prof.manager_user_id === p.userId;
}

interface EventRow { id: string; kind: ShiftEventKind; occurred_at: Date; source: string; note: string | null; recorded_by_name: string }

async function liveEvents(db: Db, userId: string, date: string): Promise<EventRow[]> {
  return many<EventRow>(
    db,
    `SELECT e.id, e.kind, e.occurred_at, e.source, e.note, u.full_name AS recorded_by_name
     FROM staff_shift_events e JOIN users u ON u.id = e.recorded_by
     WHERE e.user_id = $1 AND e.work_date = $2 AND e.kind <> 'void'
       AND NOT EXISTS (SELECT 1 FROM staff_shift_events v WHERE v.voids_event_id = e.id)
     ORDER BY e.occurred_at, e.recorded_at`,
    [userId, date],
  );
}

async function teachingFor(db: Db, userId: string, date: string, tz: string, now: Date) {
  const rows = await many<{ session_id: string; type: 'start' | 'pause' | 'resume' | 'end'; at: Date }>(
    db,
    `SELECT e.session_id, e.type, e.at
     FROM teaching_session_events e JOIN teaching_sessions s ON s.id = e.session_id JOIN teachers t ON t.id = s.teacher_id
     WHERE t.user_id = $1 AND (s.started_at AT TIME ZONE $3)::date = $2::date`,
    [userId, date, tz],
  );
  const bySession = new Map<string, { type: 'start' | 'pause' | 'resume' | 'end'; at: number }[]>();
  for (const r of rows) {
    const list = bySession.get(r.session_id) ?? [];
    list.push({ type: r.type, at: r.at.getTime() });
    bySession.set(r.session_id, list);
  }
  return [...bySession.values()].flatMap((ev) => teachingIntervals(ev, now.getTime()));
}

export type DayStatus = 'off' | 'on_leave' | 'not_started' | 'absent' | 'working' | 'on_break' | 'out' | 'checked_out' | 'invalid';

export interface StaffDay extends ShiftDay {
  userId: string;
  date: string;
  status: DayStatus;
  plannedStart: string | null;
  plannedEnd: string | null;
  leave: { type: string; minutes: number } | null;
  overtimeDecision: { approved: boolean; minutes: number; note: string | null; decidedBy: string } | null;
  events: { id: string; kind: ShiftEventKind; at: string; source: string; note: string | null; recordedBy: string }[];
  actions: ShiftEventKind[];
}

/** Figures for one person and one local date. */
export async function staffDay(db: Db, prof: ShiftProfile, date: string, now: Date): Promise<StaffDay> {
  const weekday = String(((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1) as keyof ShiftTimes;
  const planned = prof.shift_times?.[weekday];
  const bounds = planned
    ? await one(db, `SELECT ($1::date + $2::time) AT TIME ZONE $4 AS s, ($1::date + $3::time) AT TIME ZONE $4 AS e`, [date, planned.start, planned.end, prof.timezone])
    : null;
  // Before shift tracking started for this person nothing was expected of them.
  const beforeTracking = !prof.tracks_shifts || (prof.shifts_from != null && date < prof.shifts_from);
  let contracted = beforeTracking ? 0 : prof.work_schedule?.[weekday] ?? 0;
  const leaveRows = await many(
    db,
    `SELECT lt.name_sq AS type, lr.start_time IS NOT NULL AS partial,
            CASE WHEN lr.start_time IS NULL THEN NULL ELSE (extract(epoch FROM lr.end_time - lr.start_time) / 60)::int END AS minutes
     FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
     WHERE lr.user_id = $1 AND lr.status = 'approved' AND $2::date BETWEEN lr.start_date AND lr.end_date`,
    [prof.user_id, date],
  );
  let leave: StaffDay['leave'] = null;
  for (const l of leaveRows) {
    const m = l.partial ? Math.min(contracted, l.minutes) : contracted;
    contracted -= m;
    leave = { type: l.type, minutes: (leave ? (leave as { minutes: number }).minutes : 0) + m };
  }
  const events = await liveEvents(db, prof.user_id, date);
  const teaching = await teachingFor(db, prof.user_id, date, prof.timezone, now);
  const day = computeShiftDay({
    events: events.map((e) => ({ kind: e.kind, at: e.occurred_at.getTime() })),
    contractedMinutes: contracted,
    plannedStart: bounds ? bounds.s.getTime() : null,
    plannedEnd: bounds ? bounds.e.getTime() : null,
    graceMinutes: prof.late_grace_minutes,
    teaching,
    now: now.getTime(),
  });
  const decision = await maybeOne(
    db,
    `SELECT d.approved, d.minutes, d.note, u.full_name AS "decidedBy" FROM staff_overtime_decisions d JOIN users u ON u.id = d.decided_by
     WHERE d.user_id = $1 AND d.work_date = $2`,
    [prof.user_id, date],
  );
  const today = localDateIn(now, prof.timezone);
  let status: DayStatus;
  if (day.invalid) status = 'invalid';
  else if (events.length > 0) {
    status = day.state === 'working' ? 'working' : day.state === 'break' ? 'on_break' : day.state === 'personal' || day.state === 'errand' ? 'out' : 'checked_out';
  } else if (leave && contracted === 0) status = 'on_leave';
  else if (contracted === 0) status = 'off';
  else if (date > today || (date === today && bounds && now < bounds.s)) status = 'not_started';
  else if (date === today && !bounds) status = 'not_started';
  else status = 'absent';
  return {
    ...day,
    userId: prof.user_id,
    date,
    status,
    plannedStart: bounds ? bounds.s.toISOString() : null,
    plannedEnd: bounds ? bounds.e.toISOString() : null,
    leave,
    overtimeDecision: decision,
    events: events.map((e) => ({ id: e.id, kind: e.kind, at: e.occurred_at.toISOString(), source: e.source, note: e.note, recordedBy: e.recorded_by_name })),
    actions: date === today && !day.invalid ? allowedShiftActions(day.state) : [],
  };
}

// ------------------------------------------------------------------ recording

async function lockDay(db: Db, userId: string, date: string) {
  // Append-only table: serialise writes for one person and day with an advisory lock.
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`shift:${userId}:${date}`]);
}

async function assertSequence(db: Db, userId: string, date: string, extra: { kind: ShiftEventKind; at: number } | null, excludeId?: string) {
  const events = (await liveEvents(db, userId, date)).filter((e) => e.id !== excludeId).map((e) => ({ kind: e.kind, at: e.occurred_at.getTime() }));
  if (extra) events.push(extra);
  if (!replayShift(events)) throw conflict('invalid_sequence', 'This entry would put the day in an impossible order (for example a return without an exit)');
}

export async function mySummary(db: Db, p: Principal, now: Date) {
  const prof = await shiftProfile(db, p.orgId, p.userId);
  const date = localDateIn(now, prof.timezone);
  return { tracksShifts: prof.tracks_shifts, day: await staffDay(db, prof, date, now) };
}

export async function recordSelf(db: Db, p: Principal, input: { kind: ShiftEventKind; idempotencyKey: string; note?: string }, now: Date) {
  const prof = await shiftProfile(db, p.orgId, p.userId);
  if (!prof.tracks_shifts) throw forbidden('Shift attendance is not enabled for your profile');
  const date = localDateIn(now, prof.timezone);
  await lockDay(db, p.userId, date);
  const replay = await maybeOne(db, `SELECT id, work_date FROM staff_shift_events WHERE idempotency_key = $1`, [`${p.userId}:${input.idempotencyKey}`]);
  if (replay) return { replayed: true, day: await staffDay(db, prof, date, now) };
  const current = replayShift((await liveEvents(db, p.userId, date)).map((e) => ({ kind: e.kind, at: e.occurred_at.getTime() })));
  if (!current) throw conflict('invalid_sequence', 'Today has entries that need correcting by HR');
  if (!nextShiftState(current.state, input.kind)) throw conflict('invalid_transition', `Cannot record ${input.kind} now`);
  const r = await one(
    db,
    `INSERT INTO staff_shift_events (org_id, user_id, kind, occurred_at, work_date, recorded_at, source, recorded_by, note, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $4, 'self', $2, $6, $7) RETURNING id`,
    [p.orgId, p.userId, input.kind, now, date, input.note ?? null, `${p.userId}:${input.idempotencyKey}`],
  );
  await audit(db, p.orgId, p.userId, `shift.${input.kind}`, 'staff_shift_event', r.id, { date });
  return { replayed: false, day: await staffDay(db, prof, date, now) };
}

export async function recordManual(db: Db, p: Principal, userId: string, input: { kind: ShiftEventKind; occurredAt: string; note: string }, now: Date) {
  const prof = await shiftProfile(db, p.orgId, userId);
  if (!canManage(p, prof)) throw forbidden('Only HR or the person’s manager can correct attendance');
  if (p.userId === userId) throw forbidden('You cannot correct your own attendance');
  const at = new Date(input.occurredAt);
  if (at.getTime() > now.getTime() + 60_000) throw badRequest('future_time', 'Attendance cannot be recorded in the future');
  const date = localDateIn(at, prof.timezone);
  await lockDay(db, userId, date);
  await assertSequence(db, userId, date, { kind: input.kind, at: at.getTime() });
  const r = await one(
    db,
    `INSERT INTO staff_shift_events (org_id, user_id, kind, occurred_at, work_date, recorded_at, source, recorded_by, note)
     VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7, $8) RETURNING id`,
    [p.orgId, userId, input.kind, at, date, now, p.userId, input.note],
  );
  await audit(db, p.orgId, p.userId, 'shift.manual_entry', 'staff_shift_event', r.id, { userId, kind: input.kind, date, note: input.note });
  return staffDay(db, prof, date, now);
}

export async function voidEvent(db: Db, p: Principal, eventId: string, note: string, now: Date) {
  const ev = await maybeOne(db, `SELECT id, user_id, kind, to_char(work_date, 'YYYY-MM-DD') AS date FROM staff_shift_events WHERE id = $1`, [eventId]);
  if (!ev || ev.kind === 'void') throw notFound('Shift entry');
  const prof = await shiftProfile(db, p.orgId, ev.user_id);
  if (!canManage(p, prof) || p.userId === ev.user_id) throw forbidden('Only HR or the person’s manager can correct attendance');
  await lockDay(db, ev.user_id, ev.date);
  if (await maybeOne(db, `SELECT 1 FROM staff_shift_events WHERE voids_event_id = $1`, [eventId])) throw conflict('already_voided', 'This entry is already voided');
  if (await maybeOne(db, `SELECT 1 FROM staff_overtime_decisions WHERE user_id = $1 AND work_date = $2`, [ev.user_id, ev.date])) {
    throw conflict('overtime_decided', 'Overtime for this day is already decided; the day can no longer be changed');
  }
  await assertSequence(db, ev.user_id, ev.date, null, eventId);
  const last = await one(db, `SELECT occurred_at FROM staff_shift_events WHERE id = $1`, [eventId]);
  const r = await one(
    db,
    `INSERT INTO staff_shift_events (org_id, user_id, kind, occurred_at, work_date, recorded_at, source, recorded_by, note, voids_event_id)
     VALUES ($1, $2, 'void', $3, $4, $5, 'manual', $6, $7, $8) RETURNING id`,
    [p.orgId, ev.user_id, last.occurred_at, ev.date, now, p.userId, note, eventId],
  );
  await audit(db, p.orgId, p.userId, 'shift.voided', 'staff_shift_event', r.id, { voids: eventId, note });
  return staffDay(db, prof, ev.date, now);
}

// ------------------------------------------------------------------ boards and reports

async function trackedProfiles(db: Db, p: Principal): Promise<(ShiftProfile & { full_name: string })[]> {
  const rows = await many<ShiftProfile & { full_name: string }>(
    db,
    `SELECT sp.user_id, sp.manager_user_id, sp.tracks_shifts, sp.shift_times, sp.late_grace_minutes, sp.work_schedule, to_char(sp.shifts_from, 'YYYY-MM-DD') AS shifts_from, u.full_name,
            COALESCE(c.timezone, (SELECT timezone FROM campuses ORDER BY name LIMIT 1), $1) AS timezone
     FROM staff_profiles sp JOIN users u ON u.id = sp.user_id LEFT JOIN campuses c ON c.id = sp.campus_id
     JOIN memberships m ON m.user_id = sp.user_id AND m.status = 'active'
     WHERE sp.tracks_shifts
     GROUP BY sp.id, u.full_name, c.timezone ORDER BY u.full_name`,
    [DEFAULT_TZ],
  );
  return rows.filter((r) => hasPermission(p, 'hr.read') || r.manager_user_id === p.userId);
}

export async function dayBoard(db: Db, p: Principal, date: string, now: Date) {
  const profiles = await trackedProfiles(db, p);
  if (!profiles.length && !hasPermission(p, 'hr.read')) throw forbidden('No staff to show');
  const rows = [];
  for (const prof of profiles) rows.push({ fullName: prof.full_name, ...(await staffDay(db, prof, date, now)) });
  return { date, rows };
}

function* days(from: string, to: string) {
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) yield d.toISOString().slice(0, 10);
}

export async function personReport(db: Db, p: Principal, userId: string, from: string, to: string, now: Date) {
  if (to < from) throw badRequest('invalid_range', 'The end date is before the start date');
  if ([...days(from, to)].length > 62) throw badRequest('range_too_long', 'At most 62 days at a time');
  const prof = await shiftProfile(db, p.orgId, userId);
  if (!canRead(p, prof)) throw forbidden("You cannot view another person's attendance");
  return reportFor(db, p.orgId, userId, from, to, now);
}

/** Report without a permission check, for callers that already checked access. */
export async function reportFor(db: Db, orgId: string, userId: string, from: string, to: string, now: Date) {
  const prof = await shiftProfile(db, orgId, userId);
  const rows: StaffDay[] = [];
  for (const d of days(from, to)) rows.push(await staffDay(db, prof, d, now));
  const sum = (k: keyof ShiftDay) => rows.reduce((a, r) => a + (r[k] as number), 0);
  return {
    userId, from, to, tracksShifts: prof.tracks_shifts,
    rows: rows.map(({ actions: _a, ...r }) => r),
    totals: {
      contractedMinutes: sum('contractedMinutes'),
      shiftMinutes: sum('shiftMinutes'),
      teachingOverlapMinutes: sum('teachingOverlapMinutes'),
      differenceMinutes: sum('shiftMinutes') - sum('contractedMinutes'),
      lateDays: rows.filter((r) => r.lateMinutes > 0).length,
      lateMinutes: sum('lateMinutes'),
      earlyDepartureDays: rows.filter((r) => r.earlyDepartureMinutes > 0).length,
      absentDays: rows.filter((r) => r.status === 'absent').length,
      overtimeMinutes: sum('overtimeMinutes'),
      approvedOvertimeMinutes: rows.reduce((a, r) => a + (r.overtimeDecision?.approved ? r.overtimeDecision.minutes : 0), 0),
      openDays: rows.filter((r) => r.open && r.date < localDateIn(now, prof.timezone)).length,
    },
  };
}

/** Closed days with overtime and no decision yet, for people the caller may decide on. */
export async function pendingOvertime(db: Db, p: Principal, from: string, to: string, now: Date) {
  const profiles = (await trackedProfiles(db, p)).filter((prof) => canManage(p, prof) && prof.user_id !== p.userId);
  const out = [];
  for (const prof of profiles) {
    const dates = await many(
      db,
      `SELECT DISTINCT to_char(work_date, 'YYYY-MM-DD') AS d FROM staff_shift_events WHERE user_id = $1 AND work_date BETWEEN $2 AND $3 ORDER BY 1`,
      [prof.user_id, from, to],
    );
    for (const { d } of dates) {
      const day = await staffDay(db, prof, d, now);
      if (day.overtimeMinutes > 0 && !day.overtimeDecision) {
        out.push({ userId: prof.user_id, fullName: prof.full_name, date: d, overtimeMinutes: day.overtimeMinutes, shiftMinutes: day.shiftMinutes, contractedMinutes: day.contractedMinutes, teachingOverlapMinutes: day.teachingOverlapMinutes });
      }
    }
  }
  return out;
}

export async function decideOvertime(db: Db, p: Principal, input: { userId: string; workDate: string; approve: boolean; note?: string }, now: Date) {
  const prof = await shiftProfile(db, p.orgId, input.userId);
  if (!canManage(p, prof)) throw forbidden('Only HR or the person’s manager can decide overtime');
  if (p.userId === input.userId) throw forbidden('You cannot decide your own overtime');
  await lockDay(db, input.userId, input.workDate);
  const day = await staffDay(db, prof, input.workDate, now);
  if (day.overtimeDecision) throw conflict('already_decided', 'Overtime for this day is already decided');
  if (day.open || day.overtimeMinutes <= 0) throw conflict('no_overtime', 'There is no closed overtime on this day');
  if (!input.approve && !input.note) throw badRequest('note_required', 'Give a reason when declining overtime');
  await db.query(
    `INSERT INTO staff_overtime_decisions (org_id, user_id, work_date, minutes, approved, note, decided_by, decided_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [p.orgId, input.userId, input.workDate, day.overtimeMinutes, input.approve, input.note ?? null, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, input.approve ? 'overtime.approved' : 'overtime.declined', 'staff', input.userId, { date: input.workDate, minutes: day.overtimeMinutes });
  return staffDay(db, prof, input.workDate, now);
}

export async function saveShiftSettings(db: Db, p: Principal, userId: string, input: ShiftSettingsInput, today: string) {
  if (!hasPermission(p, 'hr.manage')) throw forbidden('Only HR can change shift settings');
  await ensureProfile(db, p.orgId, userId);
  for (const t of Object.values(input.shiftTimes)) if (t.end <= t.start) throw badRequest('invalid_shift', 'A shift must end after it starts');
  await db.query(
    `UPDATE staff_profiles SET tracks_shifts = $2, shift_times = $3, late_grace_minutes = $4, updated_at = now(),
       shifts_from = CASE WHEN NOT $2 THEN NULL WHEN tracks_shifts AND shifts_from IS NOT NULL THEN shifts_from ELSE $5::date END
     WHERE user_id = $1`,
    [userId, input.tracksShifts, JSON.stringify(input.shiftTimes), input.lateGraceMinutes, today],
  );
  await audit(db, p.orgId, p.userId, 'shift.settings_changed', 'staff', userId, { tracksShifts: input.tracksShifts });
}
