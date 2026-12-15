/** Timetable generator (requirement 36): builds the solver instance from the school's data, keeps drafts, publishes. */
import {
  solveTimetable, scoreTimetable, validateTimetable, toHHMM, toMin,
  type Busy, type Placement, type SchedInstance,
} from '@edu/shared';
import { createHash } from 'node:crypto';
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
async function buildInstance(db: Db, groupIds: string[], from: string, to: string, timeBudgetMs: number) {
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
  const { blocks, leave } = await leaveBlocks(db, from, to);
  busy.push(...blocks);
  return {
    inst: { teachers, rooms, groups, busy, options: { days: st.days, dayStart: st.dayStart, dayEnd: st.dayEnd, stepMinutes: 30, travelMinutes: st.travelMinutes, timeBudgetMs, seed: 1 } },
    skipped,
    leave,
  };
}

const isoDow = (d: string) => ((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const addDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/**
 * DEF-06: approved leave of teachers in the period as hard blocks. The timetable repeats weekly, so a leave day blocks
 * that weekday (whole day, or the leave hours for partial-day leave, in the school's local time) for the whole draft
 * period: a weekly class placed there would fall on the leave date. Pending, declined and cancelled leave do not block;
 * blank availability still means available all day. Leave approved after the draft was generated is caught when the
 * draft is opened or published, because both rebuild these blocks from today's data.
 */
async function leaveBlocks(db: Db, from: string, to: string) {
  const rows = await many(db,
    `SELECT t.id AS teacher_id, t.display_name, lr.number, to_char(greatest(lr.start_date, $1::date), 'YYYY-MM-DD') AS f,
            to_char(least(lr.end_date, $2::date), 'YYYY-MM-DD') AS t, to_char(lr.start_time, 'HH24:MI') AS st, to_char(lr.end_time, 'HH24:MI') AS et
     FROM leave_requests lr JOIN teachers t ON t.user_id = lr.user_id
     WHERE lr.status = 'approved' AND lr.start_date <= $2::date AND lr.end_date >= $1::date
     ORDER BY t.display_name, lr.start_date`, [from, to]);
  const seen = new Set<string>();
  const blocks: Busy[] = [];
  for (const r of rows) {
    const start = r.st ?? '00:00', end = r.et ?? '24:00';
    for (let d = r.f as string; d <= r.t; d = addDay(d)) {
      const k = `${r.teacher_id}|${isoDow(d)}|${start}|${end}`;
      if (seen.has(k)) continue;
      seen.add(k);
      blocks.push({ teacherId: r.teacher_id, weekday: isoDow(d), start, end, kind: 'leave' });
      if (seen.size > 5000) break;
    }
  }
  const leave = rows.map((r) => ({ teacherId: r.teacher_id as string, teacher: r.display_name as string, number: r.number as string, from: r.f as string, to: r.t as string, startTime: r.st as string | null, endTime: r.et as string | null }));
  return { blocks, leave };
}

/** DEF-13: fingerprint of everything a draft depends on, per section, so a change is detected after refresh or by another user. */
function fingerprint(inst: SchedInstance) {
  const h = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
  const sortBy = <T>(a: T[], k: (x: T) => string) => [...a].sort((x, y) => k(x).localeCompare(k(y)));
  const parts = {
    settings: h({ ...inst.options, timeBudgetMs: 0 }),
    teachers: h(sortBy(inst.teachers, (t) => t.id).map((t) => ({ ...t, programIds: [...t.programIds].sort() }))),
    rooms: h(sortBy(inst.rooms, (r) => r.id)),
    groups: h(sortBy(inst.groups, (g) => g.id)),
    otherClasses: h(sortBy(inst.busy.filter((b) => b.kind !== 'leave'), (b) => JSON.stringify(b))),
    leave: h(sortBy(inst.busy.filter((b) => b.kind === 'leave'), (b) => JSON.stringify(b))),
  };
  return { hash: h(parts), parts };
}
const reviewHash = (inputHash: string, placements: Placement[]) => createHash('sha256').update(inputHash + JSON.stringify(placements)).digest('hex').slice(0, 24);

/**
 * Generates a draft. Never publishes and never notifies (only an audit row). DEF-14: with an idempotency key, a retry
 * or double click returns the existing draft; a new key (a deliberate new generation) creates a new draft.
 */
export async function generate(db: Db, p: Principal, input: z.infer<typeof S.GenerateScheduleInput>, now: Date) {
  if (input.idempotencyKey) {
    // Serialize concurrent requests with the same key inside this school.
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`${p.orgId}:draft:${input.idempotencyKey}`]);
    const prev = await maybeOne(db, `SELECT id FROM schedule_drafts WHERE idempotency_key = $1`, [input.idempotencyKey]);
    if (prev) return { ...(await getDraft(db, prev.id)), replayed: true };
  }
  const { inst, skipped } = await buildInstance(db, input.groupIds, input.effectiveFrom, input.effectiveTo, input.timeBudgetMs);
  if (!inst.groups.length) throw conflict('nothing_to_schedule', 'Every chosen group already has classes in this period', { skipped });
  const result = solveTimetable(inst);
  const fp = fingerprint(inst);
  const d = await one(db,
    `INSERT INTO schedule_drafts (org_id, name, group_ids, effective_from, effective_to, placements, unscheduled, skipped, stats, created_by, created_at,
                                  input_hash, input_parts, idempotency_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [p.orgId, input.name, input.groupIds, input.effectiveFrom, input.effectiveTo, JSON.stringify(result.placements),
      JSON.stringify(result.unscheduled), JSON.stringify(skipped), JSON.stringify({ ...result.stats, score: result.score }), p.userId, now,
      fp.hash, JSON.stringify(fp.parts), input.idempotencyKey ?? null]);
  await audit(db, p.orgId, p.userId, 'schedule_draft.generated', 'schedule_draft', d.id, { placed: result.placements.length, unscheduled: result.unscheduled.length, ms: result.stats.ms });
  return { ...(await getDraft(db, d.id)), replayed: false };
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
  let leave: Awaited<ReturnType<typeof leaveBlocks>>['leave'] = [];
  let changed: string[] = [];
  let currentHash: string | null = null;
  if (d.status === 'draft') {
    const built = await buildInstance(db, d.group_ids, from, to, 0);
    violations = validateTimetable(built.inst, placements);
    score = scoreTimetable(built.inst, placements);
    leave = built.leave;
    const fp = fingerprint(built.inst);
    currentHash = fp.hash;
    // Sections whose data changed since generation (drafts from before this check have no fingerprint).
    if (d.input_hash && d.input_hash !== fp.hash) {
      changed = Object.keys(fp.parts).filter((k) => (d.input_parts as Record<string, string>)[k] !== (fp.parts as Record<string, string>)[k]);
    }
  }
  const reviewedHashNow = currentHash ? reviewHash(currentHash, placements) : null;
  const review = {
    reviewedAt: d.reviewed_at, reviewedBy: d.reviewed_by,
    /** True only when the draft was reviewed as it is now (same inputs, same classes). */
    current: !!d.reviewed_hash && d.reviewed_hash === reviewedHashNow,
  };
  const names = {
    groups: Object.fromEntries((await many(db, `SELECT g.id, g.name, c.name AS campus, g.session_minutes FROM groups g JOIN campuses c ON c.id = g.campus_id WHERE g.id = ANY($1::uuid[])`, [d.group_ids])).map((g) => [g.id, { name: g.name, campus: g.campus, minutes: g.session_minutes }])),
    teachers: Object.fromEntries((await many(db, `SELECT id, display_name FROM teachers`)).map((t) => [t.id, t.display_name])),
    rooms: Object.fromEntries((await many(db, `SELECT r.id, r.name, c.name AS campus FROM rooms r JOIN campuses c ON c.id = r.campus_id`)).map((r) => [r.id, `${r.name} (${r.campus})`])),
  };
  return {
    id: d.id, name: d.name, status: d.status, effectiveFrom: from, effectiveTo: to, placements, unscheduled: d.unscheduled, skipped: d.skipped,
    stats: d.stats, score, edits: d.edits, violations, names, publishedAt: d.published_at,
    /** DEF-13: inputs changed after generation (sections), detected from the stored fingerprint, not from the browser. */
    stale: changed.length > 0, changedInputs: changed, review,
    /** DEF-06: approved leave inside the period that blocks teachers. */
    leave,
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

/**
 * DEF-13: the planner confirms they reviewed the draft as it is now. Any later change of the inputs or of the classes
 * makes the review out of date, and publication asks for a new review.
 */
export async function reviewDraft(db: Db, p: Principal, id: string, now: Date) {
  const d = await getDraft(db, id);
  if (d.status !== 'draft') throw conflict('draft_closed', 'The draft is not open');
  const built = await buildInstance(db, (await one(db, `SELECT group_ids FROM schedule_drafts WHERE id = $1`, [id])).group_ids, d.effectiveFrom, d.effectiveTo, 0);
  const h = reviewHash(fingerprint(built.inst).hash, d.placements);
  await db.query(`UPDATE schedule_drafts SET reviewed_by = $2, reviewed_at = $3, reviewed_hash = $4 WHERE id = $1`, [id, p.userId, now, h]);
  await audit(db, p.orgId, p.userId, 'schedule_draft.reviewed', 'schedule_draft', id, { violations: d.violations.length, stale: d.stale, changed: d.changedInputs });
  return getDraft(db, id);
}

/** Publishes every class as a weekly series in one transaction. Hard-rule violations and a missing or outdated review block it. */
export async function publishDraft(db: Db, p: Principal, id: string, now: Date) {
  const d = await getDraft(db, id);
  if (d.status !== 'draft') throw conflict('draft_closed', 'The draft is not open');
  if (d.violations.length) throw new ApiError(409, 'draft_has_violations', 'Fix the rule violations before publishing', d.violations);
  if (!d.review.current) {
    throw d.review.reviewedAt
      ? new ApiError(409, 'draft_stale', 'The inputs or classes changed after the review. Review the draft again before publishing.', { changedInputs: d.changedInputs })
      : new ApiError(409, 'review_required', 'Review the draft before publishing');
  }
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
