/**
 * DEF-06 approved leave as a hard constraint in generation, edits and publication; DEF-13 stale drafts and required
 * review; DEF-14 idempotent draft creation; generation never publishes or notifies.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Client, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-04T08:00:00Z'); });
afterEach(async () => { await ctx.close(); });

const period = { effectiveFrom: '2027-01-11', effectiveTo: '2027-02-05', timeBudgetMs: 800 };

/** Python Fillestar A: 1 class of 120 min, Arben only (fixed teacher), Mon-Fri 08:00-21:00, any room. */
async function prepare(admin: Client) {
  const { ids } = ctx;
  await admin.put('/v1/schedule/generator/settings', { days: [1, 2, 3, 4, 5], dayStart: '08:00', dayEnd: '21:00', travelMinutes: 30 });
  await admin.put(`/v1/groups/${ids.groupPython}/scheduling`, { sessionsPerWeek: 1, sessionMinutes: 120, requiredEquipment: [], preferredWindows: [], teacherId: ids.teacherArben });
  await admin.put(`/v1/teachers/${ids.teacherArben}/scheduling`, { availability: [], maxWeeklyMinutes: null, avoidWeekdays: [], programIds: [] });
}

async function approvedLeave(teacher: Client, manager: Client, body: Record<string, unknown>) {
  const types = Object.fromEntries(((await teacher.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id]));
  const r = await teacher.post('/v1/leave-requests', { leaveTypeId: body.type === 'unpaid' ? types.unpaid : types.annual, ...body, type: undefined });
  expect(r.status).toBe(201);
  for (const part of r.body.parts) expect((await manager.post(`/v1/leave-requests/${part.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
  return r.body;
}

async function entitlement(admin: Client) {
  const types = Object.fromEntries(((await admin.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id]));
  await admin.post('/v1/leave-ledger', { userId: ctx.ids.users.teacher, leaveTypeId: types.annual, year: 2027, kind: 'entitlement', days: 20, note: '2027' });
}

describe('DEF-06 approved leave in timetable generation', () => {
  it('never places a teacher on approved leave days; partial-day leave blocks only its hours; adjacent is allowed', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    await prepare(admin);
    await entitlement(admin);
    // Full-day leave on Mon 18 and Tue 19 Jan blocks Mondays and Tuesdays for the weekly pattern.
    await approvedLeave(teacher, manager, { startDate: '2027-01-18', endDate: '2027-01-19' });
    // Partial-day leave on Wed 13 Jan 08:00-19:00 leaves only 19:00-21:00 on Wednesdays (adjacent, not overlapping).
    await approvedLeave(teacher, manager, { startDate: '2027-01-13', endDate: '2027-01-13', startTime: '08:00', endTime: '19:00' });
    // Thursday and Friday: cancelled leave does not block (it is approved first, then cancelled).
    const cancelled = await approvedLeave(teacher, manager, { startDate: '2027-01-14', endDate: '2027-01-15' });
    expect((await admin.post(`/v1/leave-requests/${cancelled.parts[0].id}/cancel`, { note: 'Plans changed' })).status).toBe(200);

    const draft = (await admin.post('/v1/schedule/drafts', { name: 'Janar', groupIds: [ctx.ids.groupPython], ...period })).body;
    expect(draft.leave.map((l: any) => [l.from, l.to])).toEqual([['2027-01-13', '2027-01-13'], ['2027-01-18', '2027-01-19']]);
    expect(draft.placements).toHaveLength(1);
    const pl = draft.placements[0];
    expect([1, 2]).not.toContain(pl.weekday);
    if (pl.weekday === 3) expect(pl.start >= '19:00').toBe(true);

    // A manual edit onto a leave day is saved but flagged, and publication is refused.
    const bad = (await admin.put(`/v1/schedule/drafts/${draft.id}/placements/0`, { weekday: 1, start: '10:00', teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1 })).body;
    expect(bad.violations.map((v: any) => v.kind)).toEqual(['teacher_on_leave']);
    await admin.post(`/v1/schedule/drafts/${draft.id}/review`);
    expect((await admin.post(`/v1/schedule/drafts/${draft.id}/publish`)).body.error.code).toBe('draft_has_violations');
    // Adjacent to the partial leave (Wed 19:00-21:00) is fine.
    const adj = (await admin.put(`/v1/schedule/drafts/${draft.id}/placements/0`, { weekday: 3, start: '19:00', teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1 })).body;
    expect(adj.violations).toEqual([]);
  });

  it('reports infeasibility when leave covers every possible day', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    await prepare(admin);
    await entitlement(admin);
    await approvedLeave(teacher, manager, { startDate: '2027-01-11', endDate: '2027-01-15' });
    const draft = (await admin.post('/v1/schedule/drafts', { name: 'Janar', groupIds: [ctx.ids.groupPython], ...period })).body;
    expect(draft.placements).toEqual([]);
    expect(draft.unscheduled[0].reasons).toEqual(['teacher_on_leave']);
  });

  it('catches leave approved after the draft was generated: stale draft, new review, publication blocked', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    await prepare(admin);
    await entitlement(admin);
    const draft = (await admin.post('/v1/schedule/drafts', { name: 'Janar', groupIds: [ctx.ids.groupPython], ...period })).body;
    expect(draft.stale).toBe(false);
    expect((await admin.post(`/v1/schedule/drafts/${draft.id}/review`)).body.review.current).toBe(true);
    // Leave on the weekday the draft chose, approved afterwards.
    const day = { 1: '2027-01-25', 2: '2027-01-26', 3: '2027-01-27', 4: '2027-01-28', 5: '2027-01-29' }[draft.placements[0].weekday as 1]!;
    await approvedLeave(teacher, manager, { startDate: day, endDate: day });
    // Seen after a refresh and by another user: the stored fingerprint differs.
    const other = await ctx.as('manager@scantech.test');
    expect((await other.get(`/v1/schedule/drafts/${draft.id}`)).status).toBe(403); // managers do not plan
    const again = (await admin.get(`/v1/schedule/drafts/${draft.id}`)).body;
    expect(again.stale).toBe(true);
    expect(again.changedInputs).toEqual(['leave']);
    expect(again.review.current).toBe(false);
    expect(again.violations.map((v: any) => v.kind)).toEqual(['teacher_on_leave']);
    expect((await admin.post(`/v1/schedule/drafts/${draft.id}/publish`)).body.error.code).toBe('draft_has_violations');
  });
});

describe('DEF-13/14 draft review and idempotent creation', () => {
  it('a retry with the same key returns the same draft; a new key makes a new draft; nothing is published or sent', async () => {
    const admin = await ctx.as('admin@scantech.test');
    await prepare(admin);
    const body = { name: 'Janar', groupIds: [ctx.ids.groupPython], ...period, idempotencyKey: 'click-0001-abcdef' };
    const [a, b] = await Promise.all([admin.post('/v1/schedule/drafts', body), admin.post('/v1/schedule/drafts', body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id);
    const c = await admin.post('/v1/schedule/drafts', { ...body, idempotencyKey: 'click-0002-abcdef' });
    expect(c.status).toBe(201);
    expect(c.body.id).not.toBe(a.body.id);
    expect((await admin.get('/v1/schedule/drafts')).body).toHaveLength(2);
    // Generation and review never publish or notify.
    await admin.post(`/v1/schedule/drafts/${a.body.id}/review`);
    expect((await admin.get('/v1/schedule/series')).body.filter((s: any) => s.groupId === ctx.ids.groupPython)).toEqual([]);
    const outbox = await ctx.database.withTenant({ orgId: ctx.ids.orgA, userId: null }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM outbox`)).rows[0].n);
    expect(outbox).toBe(0);
    // An edit after the review makes it out of date.
    const pl = a.body.placements[0];
    await admin.put(`/v1/schedule/drafts/${a.body.id}/placements/0`, { weekday: pl.weekday === 5 ? 4 : 5, start: '10:00', teacherId: pl.teacherId, roomId: pl.roomId });
    const pub = await admin.post(`/v1/schedule/drafts/${a.body.id}/publish`);
    expect(pub.body.error.code).toBe('draft_stale');
  });
});
