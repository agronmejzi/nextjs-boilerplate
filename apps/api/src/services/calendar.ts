/**
 * Shared calendar closures (requirement 16) and single-occurrence changes
 * (requirement 02). Scenario H: a Friday closure cancels only that Friday's
 * classes, prevents false absences (a cancelled class cannot be started or
 * have attendance), keeps the next recurring Friday, and moving a class into
 * an occupied room fails with an explanation.
 */
import type { ScheduleConflict } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { ApiError, badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue } from './audit';
import { getOccurrence } from './schedule';

export interface ClosureInput {
  title: string;
  startsOn: string;
  endsOn: string;
  campusId?: string;
}

const AFFECTED_SQL = `
  SELECT o.id, o.group_id, to_char(o.local_date, 'YYYY-MM-DD') AS local_date, o.starts_at, o.ends_at, g.name AS group_name,
         t.display_name AS teacher_name, r.name AS room_name, ts.id AS session_id
  FROM occurrences o JOIN groups g ON g.id = o.group_id JOIN teachers t ON t.id = o.teacher_id JOIN rooms r ON r.id = o.room_id
  LEFT JOIN teaching_sessions ts ON ts.occurrence_id = o.id
  WHERE o.status = 'scheduled' AND o.local_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR g.campus_id = $3)
  ORDER BY o.starts_at`;

/** Preview the impact before anything changes: sessions, people, and classes already under way. */
export async function previewClosure(db: Db, input: ClosureInput) {
  if (input.endsOn < input.startsOn) throw badRequest('invalid_range', 'The closure ends before it starts');
  const rows = await many(db, AFFECTED_SQL, [input.startsOn, input.endsOn, input.campusId ?? null]);
  const cancellable = rows.filter((r) => !r.session_id);
  const groupIds = [...new Set(cancellable.map((r) => r.group_id))];
  const people = groupIds.length
    ? await one<{ students: number }>(
        db,
        `SELECT count(DISTINCT student_id)::int AS students FROM enrollments WHERE group_id = ANY($1::uuid[]) AND status = 'active'`,
        [groupIds],
      )
    : { students: 0 };
  return {
    occurrences: cancellable.map((r) => ({
      id: r.id, localDate: r.local_date, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString(),
      groupName: r.group_name, teacherName: r.teacher_name, roomName: r.room_name,
    })),
    alreadyStarted: rows.filter((r) => r.session_id).map((r) => ({ id: r.id, groupName: r.group_name, localDate: r.local_date })),
    affectedStudents: people.students,
    affectedTeachers: new Set(cancellable.map((r) => r.teacher_name)).size,
  };
}

export async function applyClosure(db: Db, p: Principal, input: ClosureInput, now: Date = new Date()) {
  const preview = await previewClosure(db, input);
  const ev = await one<{ id: string }>(
    db,
    `INSERT INTO calendar_events (org_id, kind, title, starts_on, ends_on, campus_id, created_by) VALUES ($1, 'closure', $2, $3, $4, $5, $6) RETURNING id`,
    [p.orgId, input.title, input.startsOn, input.endsOn, input.campusId ?? null, p.userId],
  );
  for (const o of preview.occurrences) {
    await db.query(`UPDATE occurrences SET status = 'cancelled', cancel_reason = 'closure', closure_id = $2 WHERE id = $1 AND status = 'scheduled'`, [o.id, ev.id]);
    await db.query(
      `INSERT INTO occurrence_changes (org_id, occurrence_id, kind, before, reason, actor_user_id, at) VALUES ($1, $2, 'cancelled', $3, $4, $5, $6)`,
      [p.orgId, o.id, JSON.stringify({ status: 'scheduled' }), input.title, p.userId, now],
    );
    const students = await many<{ student_id: string }>(
      db,
      `SELECT e.student_id FROM enrollments e JOIN occurrences oc ON oc.group_id = e.group_id WHERE oc.id = $1 AND e.status = 'active'`,
      [o.id],
    );
    // One alert per child per cancelled class (requirement 12: individual alerts, deduplicated).
    for (const s of students) {
      await enqueue(db, p.orgId, 'class_cancelled', `class_cancelled:${o.id}:${s.student_id}`, {
        studentId: s.student_id, occurrenceId: o.id, at: o.startsAt, reason: input.title,
      });
    }
  }
  await audit(db, p.orgId, p.userId, 'calendar.closure_applied', 'calendar_event', ev.id, {
    cancelled: preview.occurrences.length, alreadyStarted: preview.alreadyStarted.length,
  });
  return { closureId: ev.id, cancelled: preview.occurrences.length, alreadyStarted: preview.alreadyStarted, affectedStudents: preview.affectedStudents };
}

export async function listClosures(db: Db) {
  return many(
    db,
    `SELECT id, kind, title, to_char(starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(ends_on, 'YYYY-MM-DD') AS "endsOn",
            campus_id AS "campusId", (SELECT count(*)::int FROM occurrences o WHERE o.closure_id = c.id) AS "cancelledCount"
     FROM calendar_events c ORDER BY starts_on DESC`,
  );
}

interface Slot {
  startsAt: Date;
  endsAt: Date;
  roomId: string;
  teacherId: string;
  groupId: string;
  campusId: string;
  localDate: string;
  excludeOccurrenceId?: string;
}

/** Conflicts for one proposed slot: room, teacher, group, or a closure on that date. */
export async function slotConflicts(db: Db, s: Slot): Promise<ScheduleConflict[]> {
  const rows = await many(
    db,
    `SELECT o.id, o.starts_at, o.ends_at, o.room_id = $3 AS room_clash, o.teacher_id = $4 AS teacher_clash, o.group_id = $5 AS group_clash,
            g.name AS group_name, r.name AS room_name, t.display_name AS teacher_name
     FROM occurrences o JOIN groups g ON g.id = o.group_id JOIN rooms r ON r.id = o.room_id JOIN teachers t ON t.id = o.teacher_id
     WHERE o.status <> 'cancelled' AND tstzrange(o.starts_at, o.ends_at) && tstzrange($1, $2)
       AND (o.room_id = $3 OR o.teacher_id = $4 OR o.group_id = $5) AND ($6::uuid IS NULL OR o.id <> $6)`,
    [s.startsAt, s.endsAt, s.roomId, s.teacherId, s.groupId, s.excludeOccurrenceId ?? null],
  );
  const out: ScheduleConflict[] = [];
  for (const r of rows) {
    const base = { occurrenceId: r.id, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString() };
    if (r.room_clash) out.push({ ...base, kind: 'room', description: `Room ${r.room_name} is already booked for ${r.group_name}` });
    if (r.teacher_clash) out.push({ ...base, kind: 'teacher', description: `${r.teacher_name} already teaches ${r.group_name}` });
    if (r.group_clash) out.push({ ...base, kind: 'group', description: `Group ${r.group_name} already has a class` });
  }
  const closure = await maybeOne(
    db,
    `SELECT title FROM calendar_events WHERE kind = 'closure' AND $1::date BETWEEN starts_on AND ends_on AND (campus_id IS NULL OR campus_id = $2)`,
    [s.localDate, s.campusId],
  );
  if (closure) {
    out.push({ occurrenceId: '', startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString(), kind: 'group', description: `The school is closed on ${s.localDate} (${closure.title})` });
  }
  return out;
}

async function loadForChange(db: Db, occurrenceId: string) {
  const o = await maybeOne(
    db,
    `SELECT o.*, to_char(o.local_date, 'YYYY-MM-DD') AS local_date_s, g.campus_id, c.timezone, to_char(o.starts_at AT TIME ZONE c.timezone, 'HH24:MI') AS start_local,
            to_char(o.ends_at AT TIME ZONE c.timezone, 'HH24:MI') AS end_local,
            EXISTS (SELECT 1 FROM teaching_sessions ts WHERE ts.occurrence_id = o.id) AS started
     FROM occurrences o JOIN groups g ON g.id = o.group_id JOIN campuses c ON c.id = g.campus_id WHERE o.id = $1 FOR UPDATE OF o`,
    [occurrenceId],
  );
  if (!o) throw notFound('Class');
  return o;
}

async function toUtc(db: Db, localDate: string, time: string, tz: string): Promise<Date> {
  return (await one<{ at: Date }>(db, `SELECT ($1::date + $2::time) AT TIME ZONE $3 AS at`, [localDate, time, tz])).at;
}

export interface MoveInput {
  localDate: string;
  startTime: string;
  endTime: string;
  roomId?: string;
  reason: string;
}

/** Moves one scheduled class (single-occurrence exception). The series and other dates stay unchanged. */
export async function rescheduleOccurrence(db: Db, p: Principal, occurrenceId: string, input: MoveInput) {
  const o = await loadForChange(db, occurrenceId);
  if (o.status !== 'scheduled') throw conflict('not_scheduled', 'Only scheduled classes can be moved');
  if (o.started) throw conflict('already_started', 'This class has already started');
  const roomId = input.roomId ?? o.room_id;
  const startsAt = await toUtc(db, input.localDate, input.startTime, o.timezone);
  const endsAt = await toUtc(db, input.localDate, input.endTime, o.timezone);
  if (endsAt <= startsAt) throw badRequest('invalid_time', 'The end time must be after the start time');
  const conflicts = await slotConflicts(db, { startsAt, endsAt, roomId, teacherId: o.teacher_id, groupId: o.group_id, campusId: o.campus_id, localDate: input.localDate, excludeOccurrenceId: o.id });
  if (conflicts.length) throw new ApiError(409, 'schedule_conflict', `Cannot move the class: ${conflicts.map((c) => c.description).join('; ')}`, conflicts);
  await db.query(`UPDATE occurrences SET local_date = $2, starts_at = $3, ends_at = $4, room_id = $5 WHERE id = $1`, [o.id, input.localDate, startsAt, endsAt, roomId]);
  const change = await one<{ id: string }>(
    db,
    `INSERT INTO occurrence_changes (org_id, occurrence_id, kind, before, after, reason, actor_user_id) VALUES ($1, $2, 'rescheduled', $3, $4, $5, $6) RETURNING id`,
    [p.orgId, o.id, JSON.stringify({ localDate: o.local_date_s, start: o.start_local, end: o.end_local, roomId: o.room_id }),
      JSON.stringify({ localDate: input.localDate, start: input.startTime, end: input.endTime, roomId }), input.reason, p.userId],
  );
  // One alert per child per move (requirement 09/12). The internal reason is not sent to families.
  const students = await many<{ student_id: string }>(db, `SELECT student_id FROM enrollments WHERE group_id = $1 AND status = 'active'`, [o.group_id]);
  for (const s of students) {
    await enqueue(db, p.orgId, 'schedule_changed', `schedule_changed:${change.id}:${s.student_id}`, {
      studentId: s.student_id, occurrenceId: o.id, at: startsAt.toISOString(),
    });
  }
  await audit(db, p.orgId, p.userId, 'occurrence.rescheduled', 'occurrence', o.id, { reason: input.reason });
  return getOccurrence(db, o.id);
}

/** Creates a makeup class for a cancelled one, keeping the cancelled record as history. */
export async function createMakeup(db: Db, p: Principal, occurrenceId: string, input: MoveInput) {
  const o = await loadForChange(db, occurrenceId);
  if (o.status !== 'cancelled') throw conflict('not_cancelled', 'Makeup classes are created for cancelled classes');
  const existing = await maybeOne(db, `SELECT id FROM occurrences WHERE makeup_for = $1 AND status <> 'cancelled'`, [o.id]);
  if (existing) throw conflict('makeup_exists', 'A makeup class already exists for this class');
  const roomId = input.roomId ?? o.room_id;
  const startsAt = await toUtc(db, input.localDate, input.startTime, o.timezone);
  const endsAt = await toUtc(db, input.localDate, input.endTime, o.timezone);
  if (endsAt <= startsAt) throw badRequest('invalid_time', 'The end time must be after the start time');
  const conflicts = await slotConflicts(db, { startsAt, endsAt, roomId, teacherId: o.teacher_id, groupId: o.group_id, campusId: o.campus_id, localDate: input.localDate });
  if (conflicts.length) throw new ApiError(409, 'schedule_conflict', `Cannot schedule the makeup class: ${conflicts.map((c) => c.description).join('; ')}`, conflicts);
  const m = await one<{ id: string }>(
    db,
    `INSERT INTO occurrences (org_id, series_id, group_id, teacher_id, room_id, local_date, starts_at, ends_at, planned_break_minutes, makeup_for)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [p.orgId, o.series_id, o.group_id, o.teacher_id, roomId, input.localDate, startsAt, endsAt, o.planned_break_minutes, o.id],
  );
  await db.query(
    `INSERT INTO occurrence_changes (org_id, occurrence_id, kind, after, reason, actor_user_id) VALUES ($1, $2, 'makeup_created', $3, $4, $5)`,
    [p.orgId, o.id, JSON.stringify({ makeupOccurrenceId: m.id, localDate: input.localDate, start: input.startTime, end: input.endTime }), input.reason, p.userId],
  );
  await audit(db, p.orgId, p.userId, 'occurrence.makeup_created', 'occurrence', m.id, { makeupFor: o.id });
  return getOccurrence(db, m.id);
}

/** Proposes up to 3 free makeup slots at the same local time within the next 14 days. */
export async function proposeMakeup(db: Db, occurrenceId: string) {
  const o = await loadForChange(db, occurrenceId);
  const out: { localDate: string; startTime: string; endTime: string }[] = [];
  for (let i = 1; i <= 14 && out.length < 3; i++) {
    const d = (await one<{ d: string }>(db, `SELECT to_char($1::date + $2::int, 'YYYY-MM-DD') AS d`, [o.local_date_s, i])).d;
    const startsAt = await toUtc(db, d, o.start_local, o.timezone);
    const endsAt = await toUtc(db, d, o.end_local, o.timezone);
    const c = await slotConflicts(db, { startsAt, endsAt, roomId: o.room_id, teacherId: o.teacher_id, groupId: o.group_id, campusId: o.campus_id, localDate: d });
    if (!c.length) out.push({ localDate: d, startTime: o.start_local, endTime: o.end_local });
  }
  return out;
}

export async function occurrenceHistory(db: Db, occurrenceId: string) {
  return many(
    db,
    `SELECT c.kind, c.before, c.after, c.reason, c.at, u.full_name AS "actorName" FROM occurrence_changes c
     LEFT JOIN users u ON u.id = c.actor_user_id WHERE c.occurrence_id = $1 ORDER BY c.at`,
    [occurrenceId],
  );
}
