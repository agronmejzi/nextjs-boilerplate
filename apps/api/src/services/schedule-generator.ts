/** Timetable generator (requirement 36): builds the solver instance from the school's data, keeps drafts, publishes. */
import {
  solveTimetable, scoreTimetable, validateTimetable, toHHMM, toMin,
  type Busy, type Placement, type SchedInstance,
} from '@edu/shared';
import type { z } from 'zod';
import type * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { ApiError, badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit } from './audit';
import { createSeries } from './schedule';

const orgCond = `id = current_setting('app.org_id')::uuid`;

export async function getSettings(db: Db) {
  return one(db,
    `SELECT schedule_days AS days, to_char(schedule_day_start, 'HH24:MI') AS "dayStart", to_char(schedule_day_end, 'HH24:MI') AS "dayEnd",
            travel_minutes AS "travelMinutes" FROM organizations WHERE ${orgCond}`);
}

export async function saveSettings(db: Db, p: Principal, input: z.infer<typeof S.ScheduleSettingsInput>) {
  await db.query(`UPDATE organizations SET schedule_days = $1, schedule_day_start = $2, schedule_day_end = $3, travel_minutes = $4 WHERE ${orgCond}`,
    [[...new Set(input.days)].sort(), input.dayStart, input.dayEnd, input.travelMinutes]);
  await audit(db, p.orgId, p.userId, 'schedule_settings.updated', 'organization', p.orgId, input);
  return getSettings(db);
}

/** Everything the generator reads, for the settings screen. */
export async function resources(db: Db, today: string) {
  return {
    settings: await getSettings(db),
    rooms: await many(db, `SELECT r.id, r.name, r.capacity, r.campus_id AS "campusId", c.name AS "campusName", r.equipment FROM rooms r JOIN campuses c ON c.id = r.campus_id ORDER BY c.name, r.name`),
    teachers: await many(db,
      `SELECT t.id, t.display_name AS name, t.availability, t.max_weekly_minutes AS "maxWeeklyMinutes", t.avoid_weekdays AS "avoidWeekdays",
              coalesce(array_agg(q.program_id) FILTER (WHERE q.program_id IS NOT NULL), '{}') AS "programIds"
       FROM teachers t LEFT JOIN teacher_qualifications q ON q.teacher_id = t.id GROUP BY t.id ORDER BY t.display_name`),
    groups: await many(db,
      `SELECT g.id, g.name, g.capacity, g.program_id AS "programId", p.name AS "programName", g.campus_id AS "campusId", c.name AS "campusName",
              g.sessions_per_week AS "sessionsPerWeek", g.session_minutes AS "sessionMinutes", g.required_equipment AS "requiredEquipment",
              g.preferred_windows AS "preferredWindows", g.default_teacher_id AS "teacherId",
              EXISTS (SELECT 1 FROM occurrences o WHERE o.group_id = g.id AND o.status <> 'cancelled' AND o.local_date >= $1::date) AS "hasUpcomingClasses"
       FROM groups g JOIN programs p ON p.id = g.program_id JOIN campuses c ON c.id = g.campus_id ORDER BY c.name, g.name`, [today]),
    programs: await many(db, `SELECT id, name FROM programs ORDER BY name`),
  };
}

export async function setRoom(db: Db, p: Principal, id: string, input: z.infer<typeof S.RoomSchedulingInput>) {
  const r = await db.query(`UPDATE rooms SET equipment = $2 WHERE id = $1`, [id, [...new Set(input.equipment.map((e) => e.toLowerCase()))]]);
  if (!r.rowCount) throw notFound('Room');
  await audit(db, p.orgId, p.userId, 'room.scheduling_updated', 'room', id, input);
}

export async function setTeacher(db: Db, p: Principal, id: string, input: z.infer<typeof S.TeacherSchedulingInput>) {
  const r = await db.query(`UPDATE teachers SET availability = $2, max_weekly_minutes = $3, avoid_weekdays = $4 WHERE id = $1`,
    [id, JSON.stringify(input.availability), input.maxWeeklyMinutes, input.avoidWeekdays]);
  if (!r.rowCount) throw notFound('Teacher');
  await db.query(`DELETE FROM teacher_qualifications WHERE teacher_id = $1 AND NOT (program_id = ANY($2::uuid[]))`, [id, input.programIds]);
  for (const pid of input.programIds) {
    await db.query(`INSERT INTO teacher_qualifications (org_id, teacher_id, program_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [p.orgId, id, pid]);
  }
  await audit(db, p.orgId, p.userId, 'teacher.scheduling_updated', 'teacher', id, { programs: input.programIds.length, maxWeeklyMinutes: input.maxWeeklyMinutes });
}

export async function setGroup(db: Db, p: Principal, id: string, input: z.infer<typeof S.GroupSchedulingInput>) {
  const r = await db.query(
    `UPDATE groups SET sessions_per_week = $2, session_minutes = $3, required_equipment = $4, preferred_windows = $5, default_teacher_id = $6 WHERE id = $1`,
    [id, input.sessionsPerWeek, input.sessionMinutes, [...new Set(input.requiredEquipment.map((e) => e.toLowerCase()))], JSON.stringify(input.preferredWindows), input.teacherId]);
  if (!r.rowCount) throw notFound('Group');
  await audit(db, p.orgId, p.userId, 'group.scheduling_updated', 'group', id, {});
}

/**
 * Builds the solver input. Classes already planned in the period (other groups, other series) are busy blocks
 * on their weekday; closures are applied when a draft is published (closed dates get no class).
 */
async function buildInstance(db: Db, groupIds: string[], from: string, to: string, timeBudgetMs: number): Promise<{ inst: SchedInstance; skipped: { groupId: string; reason: string }[] }> {
  const st = await getSettings(db);
  const teachers = (await many(db,
    `SELECT t.id, t.display_name AS name, t.availability, t.max_weekly_minutes, t.avoid_weekdays,
            coalesce(array_agg(q.program_id) FILTER (WHERE q.program_id IS NOT NULL), '{}') AS programs
     FROM teachers t LEFT JOIN teacher_qualifications q ON q.teacher_id = t.id GROUP BY t.id`))
    .map((t) => ({ id: t.id, name: t.name, programIds: t.programs, availability: t.availability, maxWeeklyMinutes: t.max_weekly_minutes, avoidWeekdays: t.avoid_weekdays }));
  const rooms = (await many(db, `SELECT id, name, campus_id, capacity, equipment FROM rooms`))
    .map((r) => ({ id: r.id, name: r.name, campusId: r.campus_id, capacity: r.capacity, equipment: r.equipment }));
  const rows = await many(db,
    `SELECT g.*, EXISTS (SELECT 1 FROM occurrences o WHERE o.group_id = g.id AND o.status <> 'cancelled' AND o.local_date BETWEEN $2::date AND $3::date) AS busy
     FROM groups g WHERE g.id = ANY($1::uuid[])`, [groupIds, from, to]);
  if (rows.length !== new Set(groupIds).size) throw notFound('Group');
  const skipped = rows.filter((g) => g.busy).map((g) => ({ groupId: g.id as string, reason: 'already_has_classes_in_period' }));
  const groups = rows.filter((g) => !g.busy).map((g) => ({
    id: g.id, name: g.name, programId: g.program_id, campusId: g.campus_id, size: g.capacity,
    sessionsPerWeek: g.sessions_per_week, sessionMinutes: g.session_minutes, requiredEquipment: g.required_equipment,
    teacherId: g.default_teacher_id, preferredWindows: g.preferred_windows,
  }));
  // Weekly pattern of every class already planned in the period.
  const busyRows = await many(db,
    `SELECT DISTINCT o.teacher_id, o.room_id, o.group_id, r.campus_id, extract(isodow FROM o.local_date)::int AS weekday,
            to_char(o.starts_at AT TIME ZONE s.timezone, 'HH24:MI') AS start, to_char(o.ends_at AT TIME ZONE s.timezone, 'HH24:MI') AS "end"
     FROM occurrences o JOIN schedule_series s ON s.id = o.series_id JOIN rooms r ON r.id = o.room_id
     WHERE o.status <> 'cancelled' AND o.local_date BETWEEN $1::date AND $2::date`, [from, to]);
  const busy: Busy[] = busyRows.map((b) => ({ teacherId: b.teacher_id, roomId: b.room_id, groupId: b.group_id, campusId: b.campus_id, weekday: b.weekday, start: b.start, end: b.end }));
  return {
    inst: { teachers, rooms, groups, busy, options: { days: st.days, dayStart: st.dayStart, dayEnd: st.dayEnd, stepMinutes: 30, travelMinutes: st.travelMinutes, timeBudgetMs, seed: 1 } },
    skipped,
  };
}

export async function generate(db: Db, p: Principal, input: z.infer<typeof S.GenerateScheduleInput>, now: Date) {
  const { inst, skipped } = await buildInstance(db, input.groupIds, input.effectiveFrom, input.effectiveTo, input.timeBudgetMs);
  if (!inst.groups.length) throw conflict('nothing_to_schedule', 'Every chosen group already has classes in this period', { skipped });
  const result = solveTimetable(inst);
  const d = await one(db,
    `INSERT INTO schedule_drafts (org_id, name, group_ids, effective_from, effective_to, placements, unscheduled, skipped, stats, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [p.orgId, input.name, input.groupIds, input.effectiveFrom, input.effectiveTo, JSON.stringify(result.placements),
      JSON.stringify(result.unscheduled), JSON.stringify(skipped), JSON.stringify({ ...result.stats, score: result.score }), p.userId, now]);
  await audit(db, p.orgId, p.userId, 'schedule_draft.generated', 'schedule_draft', d.id, { placed: result.placements.length, unscheduled: result.unscheduled.length, ms: result.stats.ms });
  return getDraft(db, d.id);
}

export async function listDrafts(db: Db) {
  return many(db,
    `SELECT d.id, d.name, d.status, to_char(d.effective_from, 'YYYY-MM-DD') AS "effectiveFrom", to_char(d.effective_to, 'YYYY-MM-DD') AS "effectiveTo",
            jsonb_array_length(d.placements) AS placed, jsonb_array_length(d.unscheduled) AS unscheduled, d.created_at AS "createdAt", u.full_name AS "createdBy"
     FROM schedule_drafts d JOIN users u ON u.id = d.created_by ORDER BY d.created_at DESC LIMIT 50`);
}

/** Draft with names, re-validated against today's data (rooms, availability and other classes may have changed). */
export async function getDraft(db: Db, id: string) {
  const d = await maybeOne(db, `SELECT *, to_char(effective_from, 'YYYY-MM-DD') AS f, to_char(effective_to, 'YYYY-MM-DD') AS t FROM schedule_drafts WHERE id = $1`, [id]);
  if (!d) throw notFound('Draft');
  const from: string = d.f, to: string = d.t;
  const placements = d.placements as Placement[];
  let violations: ReturnType<typeof validateTimetable> = [];
  let score = d.stats.score;
  if (d.status === 'draft') {
    const { inst } = await buildInstance(db, d.group_ids, from, to, 0);
    violations = validateTimetable(inst, placements);
    score = scoreTimetable(inst, placements);
  }
  const names = {
    groups: Object.fromEntries((await many(db, `SELECT g.id, g.name, c.name AS campus, g.session_minutes FROM groups g JOIN campuses c ON c.id = g.campus_id WHERE g.id = ANY($1::uuid[])`, [d.group_ids])).map((g) => [g.id, { name: g.name, campus: g.campus, minutes: g.session_minutes }])),
    teachers: Object.fromEntries((await many(db, `SELECT id, display_name FROM teachers`)).map((t) => [t.id, t.display_name])),
    rooms: Object.fromEntries((await many(db, `SELECT r.id, r.name, c.name AS campus FROM rooms r JOIN campuses c ON c.id = r.campus_id`)).map((r) => [r.id, `${r.name} (${r.campus})`])),
  };
  return {
    id: d.id, name: d.name, status: d.status, effectiveFrom: from, effectiveTo: to, placements, unscheduled: d.unscheduled, skipped: d.skipped,
    stats: d.stats, score, edits: d.edits, violations, names, publishedAt: d.published_at,
  };
}

/** Manual edit before publication. Allowed even when it breaks a rule; publishing is not. */
export async function editPlacement(db: Db, p: Principal, id: string, index: number, input: z.infer<typeof S.EditPlacementInput>) {
  const d = await maybeOne(db, `SELECT status, placements FROM schedule_drafts WHERE id = $1 FOR UPDATE`, [id]);
  if (!d) throw notFound('Draft');
  if (d.status !== 'draft') throw conflict('draft_closed', 'Only a draft can be edited');
  const list = d.placements as Placement[];
  const cur = list[index];
  if (!cur) throw notFound('Class in draft');
  const g = await one(db, `SELECT session_minutes FROM groups WHERE id = $1`, [cur.groupId]);
  const end = toMin(input.start) + g.session_minutes;
  if (end > 24 * 60) throw badRequest('invalid_time', 'The class would end after midnight');
  list[index] = { ...cur, weekday: input.weekday, start: input.start, end: toHHMM(end), teacherId: input.teacherId, roomId: input.roomId };
  await db.query(`UPDATE schedule_drafts SET placements = $2, edits = edits + 1 WHERE id = $1`, [id, JSON.stringify(list)]);
  await audit(db, p.orgId, p.userId, 'schedule_draft.edited', 'schedule_draft', id, { index, ...input });
  return getDraft(db, id);
}

/** Publishes every class as a weekly series in one transaction. Hard-rule violations block it. */
export async function publishDraft(db: Db, p: Principal, id: string, now: Date) {
  const d = await getDraft(db, id);
  if (d.status !== 'draft') throw conflict('draft_closed', 'The draft is not open');
  if (d.violations.length) throw new ApiError(409, 'draft_has_violations', 'Fix the rule violations before publishing', d.violations);
  if (!d.placements.length) throw conflict('nothing_to_publish', 'The draft has no classes');
  const series: string[] = [];
  for (const pl of d.placements) {
    const s = await createSeries(db, p, {
      groupId: pl.groupId, teacherId: pl.teacherId, roomId: pl.roomId, weekday: pl.weekday, startTime: pl.start, endTime: pl.end,
      plannedBreakMinutes: 0, effectiveFrom: d.effectiveFrom, effectiveTo: d.effectiveTo,
    });
    series.push(s.id);
  }
  await db.query(`UPDATE schedule_drafts SET status = 'published', published_by = $2, published_at = $3 WHERE id = $1`, [id, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'schedule_draft.published', 'schedule_draft', id, { series: series.length });
  return { ...(await getDraft(db, id)), series };
}

export async function discardDraft(db: Db, p: Principal, id: string) {
  const r = await db.query(`UPDATE schedule_drafts SET status = 'discarded' WHERE id = $1 AND status = 'draft'`, [id]);
  if (!r.rowCount) throw conflict('draft_closed', 'The draft is not open');
  await audit(db, p.orgId, p.userId, 'schedule_draft.discarded', 'schedule_draft', id);
  return getDraft(db, id);
}
