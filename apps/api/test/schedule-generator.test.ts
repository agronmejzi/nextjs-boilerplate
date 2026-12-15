/** Requirement 36: generate a timetable from the school's constraints, edit it, then publish. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('schedule generator', () => {
  it('respects equipment, availability and existing classes, explains infeasibility and publishes after review', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.get('/v1/schedule/generator/resources')).status).toBe(403);

    const res = (await admin.get('/v1/schedule/generator/resources')).body;
    const web = res.groups.find((g: any) => g.name === 'Web Frontend B');
    const py = res.programs.find((p: any) => p.name === 'Programim në Python').id;
    expect((await admin.put('/v1/schedule/generator/settings', { days: [1, 2, 3, 4, 5], dayStart: '08:00', dayEnd: '21:00', travelMinutes: 45 })).status).toBe(200);
    expect((await admin.put(`/v1/rooms/${ids.roomA1}/scheduling`, { equipment: ['Computers'] })).status).toBe(200);
    await admin.put(`/v1/teachers/${ids.teacherArben}/scheduling`, { availability: [1, 3, 5].map((d) => ({ weekday: d, from: '16:00', to: '21:00' })), maxWeeklyMinutes: 600, avoidWeekdays: [], programIds: [py] });
    await admin.put(`/v1/teachers/${ids.teacherVesa}/scheduling`, { availability: [], maxWeeklyMinutes: 240, avoidWeekdays: [5], programIds: [] });
    await admin.put(`/v1/groups/${ids.groupPython}/scheduling`, { sessionsPerWeek: 2, sessionMinutes: 120, requiredEquipment: ['computers'], preferredWindows: [{ from: '17:00', to: '20:00' }], teacherId: null });

    // Web Frontend B already meets on Mondays 17:00-19:00 in the lab with Arben.
    await publishWeekly(admin, { groupId: web.id, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 1, start: '17:00', end: '19:00', from: '2027-01-11', to: '2027-03-26' });

    const period = { effectiveFrom: '2027-01-11', effectiveTo: '2027-03-26', timeBudgetMs: 1000 };
    const draft = (await admin.post('/v1/schedule/drafts', { name: 'Pranvera 2027', groupIds: [ids.groupPython, web.id], ...period })).body;
    expect(draft.skipped).toEqual([{ groupId: web.id, reason: 'already_has_classes_in_period' }]);
    expect(draft.unscheduled).toEqual([]);
    expect(draft.placements).toHaveLength(2);
    expect(draft.violations).toEqual([]);
    for (const p of draft.placements) {
      expect(p).toMatchObject({ groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1 });
      expect([1, 3, 5]).toContain(p.weekday);
      expect(p.weekday === 1 && p.start < '19:00').toBe(false);
      expect(p.start >= '17:00' && p.end <= '20:00').toBe(true);
    }
    expect(draft.placements[0].weekday).not.toBe(draft.placements[1].weekday);

    // A hand edit onto the Monday lab booking is saved but blocks publication.
    const bad = (await admin.put(`/v1/schedule/drafts/${draft.id}/placements/0`, { weekday: 1, start: '17:00', teacherId: ids.teacherArben, roomId: ids.roomA1 })).body;
    expect(bad.violations.map((v: any) => v.kind)).toContain('existing_class');
    expect((await admin.post(`/v1/schedule/drafts/${draft.id}/publish`)).body.error.code).toBe('draft_has_violations');
    const room2 = (await admin.put(`/v1/schedule/drafts/${draft.id}/placements/0`, { weekday: 2, start: '17:00', teacherId: ids.teacherArben, roomId: ids.roomA2 })).body;
    expect(room2.violations.map((v: any) => v.kind).sort()).toEqual(['availability', 'equipment']);
    const ok = (await admin.put(`/v1/schedule/drafts/${draft.id}/placements/0`, { weekday: 3, start: '18:00', teacherId: ids.teacherArben, roomId: ids.roomA1 })).body;
    expect(ok.violations.filter((v: any) => v.kind !== 'group_same_day')).toEqual([]);
    if (ok.violations.length) await admin.put(`/v1/schedule/drafts/${draft.id}/placements/1`, { weekday: 5, start: '18:00', teacherId: ids.teacherArben, roomId: ids.roomA1 });

    // DEF-13: publication needs a review of the draft as it is now.
    expect((await admin.post(`/v1/schedule/drafts/${draft.id}/publish`)).body.error.code).toBe('review_required');
    expect((await admin.post(`/v1/schedule/drafts/${draft.id}/review`)).body.review.current).toBe(true);
    const pub = await admin.post(`/v1/schedule/drafts/${draft.id}/publish`);
    expect(pub.status).toBe(200);
    expect(pub.body.status).toBe('published');
    expect(pub.body.series).toHaveLength(2);
    const series = (await admin.get('/v1/schedule/series')).body.filter((s: any) => s.groupId === ids.groupPython);
    expect(series).toHaveLength(2);

    // Infeasible request: no room has the equipment, and the reason says so.
    await admin.put(`/v1/groups/${web.id}/scheduling`, { sessionsPerWeek: 1, sessionMinutes: 90, requiredEquipment: ['fume_hood'], preferredWindows: [], teacherId: null });
    const later = (await admin.post('/v1/schedule/drafts', { name: 'Vera', groupIds: [web.id], effectiveFrom: '2027-04-05', effectiveTo: '2027-06-25', timeBudgetMs: 500 })).body;
    expect(later.placements).toEqual([]);
    expect(later.unscheduled[0].reasons).toEqual(expect.arrayContaining(['no_room_with_equipment:fume_hood']));
  });
});
