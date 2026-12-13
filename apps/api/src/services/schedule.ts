import type { CreateScheduleSeriesInput, Occurrence, ScheduleConflict, ScheduleSeries } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { ApiError, badRequest, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit } from './audit';
import { teachingView } from './teaching';

/**
 * Candidate occurrences of a weekly series, computed by PostgreSQL so that
 * local wall-clock times convert to UTC with the campus IANA time zone
 * (daylight-saving changes included).
 */
const CANDIDATES_SQL = `
  SELECT d::date AS local_date,
         (d::date + $4::time) AT TIME ZONE $6 AS starts_at,
         (d::date + $5::time) AT TIME ZONE $6 AS ends_at
  FROM generate_series($1::date, $2::date, interval '1 day') d
  WHERE extract(isodow FROM d) = $3`;

export async function detectConflicts(
  db: Db,
  input: CreateScheduleSeriesInput,
  timezone: string,
): Promise<{ candidates: { local_date: string; starts_at: Date; ends_at: Date }[]; conflicts: ScheduleConflict[]; skippedForClosure: string[] }> {
  const params = [input.effectiveFrom, input.effectiveTo, input.weekday, input.startTime, input.endTime, timezone];
  const all = await many(db, CANDIDATES_SQL, params);
  // Dates inside a closure for this group's campus are not created (requirement 16).
  const closed = new Set(
    (await many<{ d: string }>(
      db,
      `SELECT to_char(c.local_date, 'YYYY-MM-DD') AS d FROM (${CANDIDATES_SQL}) c
       JOIN groups g ON g.id = $7
       WHERE EXISTS (SELECT 1 FROM calendar_events e WHERE e.kind = 'closure' AND c.local_date BETWEEN e.starts_on AND e.ends_on
                     AND (e.campus_id IS NULL OR e.campus_id = g.campus_id))`,
      [...params, input.groupId],
    )).map((r) => r.d),
  );
  const candidates = all.filter((c) => !closed.has(c.local_date));
  const rows = await many(
    db,
    `WITH c AS (${CANDIDATES_SQL})
     SELECT o.id, o.starts_at, o.ends_at, o.room_id = $7 AS room_clash, o.teacher_id = $8 AS teacher_clash,
            o.group_id = $9 AS group_clash, g.name AS group_name, r.name AS room_name, t.display_name AS teacher_name
     FROM c JOIN occurrences o ON tstzrange(o.starts_at, o.ends_at) && tstzrange(c.starts_at, c.ends_at)
     JOIN groups g ON g.id = o.group_id JOIN rooms r ON r.id = o.room_id JOIN teachers t ON t.id = o.teacher_id
     WHERE o.status <> 'cancelled' AND (o.room_id = $7 OR o.teacher_id = $8 OR o.group_id = $9)
     ORDER BY o.starts_at`,
    [...params, input.roomId, input.teacherId, input.groupId],
  );
  const conflicts: ScheduleConflict[] = [];
  for (const r of rows) {
    const base = { occurrenceId: r.id, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString() };
    if (r.room_clash) conflicts.push({ ...base, kind: 'room', description: `Room ${r.room_name} is already booked for ${r.group_name}` });
    if (r.teacher_clash) conflicts.push({ ...base, kind: 'teacher', description: `${r.teacher_name} already teaches ${r.group_name}` });
    if (r.group_clash) conflicts.push({ ...base, kind: 'group', description: `Group ${r.group_name} already has a class` });
  }
  return { candidates, conflicts, skippedForClosure: [...closed] };
}

async function loadRefs(db: Db, input: CreateScheduleSeriesInput) {
  const group = await maybeOne(db, `SELECT g.id, g.capacity, g.campus_id, c.timezone FROM groups g JOIN campuses c ON c.id = g.campus_id WHERE g.id = $1`, [input.groupId]);
  if (!group) throw notFound('Group');
  const room = await maybeOne(db, `SELECT id, campus_id, capacity, name FROM rooms WHERE id = $1`, [input.roomId]);
  if (!room) throw notFound('Room');
  const teacher = await maybeOne(db, `SELECT id FROM teachers WHERE id = $1`, [input.teacherId]);
  if (!teacher) throw notFound('Teacher');
  if (room.campus_id !== group.campus_id) throw badRequest('room_other_campus', 'The room belongs to a different campus than the group');
  if (room.capacity < group.capacity) {
    throw badRequest('room_too_small', `Room ${room.name} holds ${room.capacity} but the group allows ${group.capacity}`);
  }
  return { timezone: group.timezone as string };
}

/** Preview before publication: the dates that would be created and any overlaps (requirement 02). */
export async function previewSeries(db: Db, input: CreateScheduleSeriesInput) {
  const { timezone } = await loadRefs(db, input);
  const { candidates, conflicts, skippedForClosure } = await detectConflicts(db, input, timezone);
  return {
    timezone,
    skippedForClosure,
    occurrences: candidates.map((c) => ({ localDate: c.local_date, startsAt: c.starts_at.toISOString(), endsAt: c.ends_at.toISOString() })),
    conflicts,
  };
}

export async function createSeries(db: Db, p: Principal, input: CreateScheduleSeriesInput): Promise<ScheduleSeries> {
  const { timezone } = await loadRefs(db, input);
  const { candidates, conflicts } = await detectConflicts(db, input, timezone);
  if (conflicts.length) {
    throw new ApiError(409, 'schedule_conflict', 'The schedule overlaps existing classes. Nothing was published.', conflicts);
  }
  if (candidates.length === 0) throw badRequest('no_occurrences', 'No class dates fall within the effective period on that weekday');
  const s = await one<{ id: string }>(
    db,
    `INSERT INTO schedule_series (org_id, group_id, teacher_id, room_id, weekday, start_time, end_time, planned_break_minutes,
       timezone, effective_from, effective_to, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [p.orgId, input.groupId, input.teacherId, input.roomId, input.weekday, input.startTime, input.endTime,
      input.plannedBreakMinutes, timezone, input.effectiveFrom, input.effectiveTo, p.userId],
  );
  for (const c of candidates) {
    await db.query(
      `INSERT INTO occurrences (org_id, series_id, group_id, teacher_id, room_id, local_date, starts_at, ends_at, planned_break_minutes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [p.orgId, s.id, input.groupId, input.teacherId, input.roomId, c.local_date, c.starts_at, c.ends_at, input.plannedBreakMinutes],
    );
  }
  await audit(db, p.orgId, p.userId, 'schedule_series.published', 'schedule_series', s.id, { occurrences: candidates.length });
  return getSeries(db, s.id);
}

export async function getSeries(db: Db, id: string): Promise<ScheduleSeries> {
  const s = await maybeOne<ScheduleSeries>(
    db,
    `SELECT s.id, s.group_id AS "groupId", s.teacher_id AS "teacherId", s.room_id AS "roomId", s.weekday,
            to_char(s.start_time, 'HH24:MI') AS "startTime", to_char(s.end_time, 'HH24:MI') AS "endTime",
            s.planned_break_minutes AS "plannedBreakMinutes",
            to_char(s.effective_from, 'YYYY-MM-DD') AS "effectiveFrom", to_char(s.effective_to, 'YYYY-MM-DD') AS "effectiveTo",
            (SELECT count(*)::int FROM occurrences o WHERE o.series_id = s.id) AS "occurrenceCount"
     FROM schedule_series s WHERE s.id = $1`,
    [id],
  );
  if (!s) throw notFound('Schedule series');
  return s;
}

export async function listSeries(db: Db): Promise<ScheduleSeries[]> {
  const ids = await many<{ id: string }>(db, `SELECT id FROM schedule_series ORDER BY created_at DESC`);
  return Promise.all(ids.map((r) => getSeries(db, r.id)));
}

const occurrenceSelect = `
  SELECT o.id, o.series_id AS "seriesId", o.group_id AS "groupId", g.name AS "groupName", o.teacher_id AS "teacherId",
         t.display_name AS "teacherName", o.room_id AS "roomId", r.name AS "roomName", o.starts_at AS "startsAt",
         o.ends_at AS "endsAt", to_char(o.local_date, 'YYYY-MM-DD') AS "localDate", c.timezone, o.status,
         o.planned_break_minutes AS "plannedBreakMinutes"
  FROM occurrences o JOIN groups g ON g.id = o.group_id JOIN teachers t ON t.id = o.teacher_id
  JOIN rooms r ON r.id = o.room_id JOIN campuses c ON c.id = g.campus_id`;

export async function listOccurrences(
  db: Db,
  filter: { from: string; to: string; teacherId?: string | null; groupId?: string | null },
): Promise<Occurrence[]> {
  const rows = await many(
    db,
    `${occurrenceSelect}
     WHERE o.local_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR o.teacher_id = $3) AND ($4::uuid IS NULL OR o.group_id = $4)
     ORDER BY o.starts_at`,
    [filter.from, filter.to, filter.teacherId ?? null, filter.groupId ?? null],
  );
  const out: Occurrence[] = [];
  for (const r of rows) out.push(await hydrate(db, r));
  return out;
}

export async function getOccurrence(db: Db, id: string): Promise<Occurrence> {
  const r = await maybeOne(db, `${occurrenceSelect} WHERE o.id = $1`, [id]);
  if (!r) throw notFound('Class');
  return hydrate(db, r);
}

async function hydrate(db: Db, r: any): Promise<Occurrence> {
  return {
    ...r,
    startsAt: r.startsAt.toISOString(),
    endsAt: r.endsAt.toISOString(),
    teaching: await teachingView(db, r.id),
  };
}
