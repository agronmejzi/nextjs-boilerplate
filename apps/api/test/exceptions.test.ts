/** Requirement 23: thresholds, teacher reminders, explanations, missed-class review, overlapping work. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('teaching exceptions', () => {
  it('reminds, collects explanations and reviews without inventing times or pay', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const inbox = async (c: typeof admin) => ((await c.get('/v1/notifications')).body as any[]).filter((n) => n.eventType === 'teaching_reminder');

    // Thresholds are configurable; a missed threshold below the late threshold is refused.
    const s = (await admin.get('/v1/exceptions/settings')).body;
    expect(s).toMatchObject({ lateStartThresholdMin: 10, missedStartAfterMin: 15 });
    expect((await admin.put('/v1/exceptions/settings', { ...s, missedStartAfterMin: 5 })).status).toBe(400);
    expect((await teacher.put('/v1/exceptions/settings', s)).status).toBe(403);
    expect((await admin.put('/v1/exceptions/settings', { ...s, missedStartAfterMin: 20 })).body.missedStartAfterMin).toBe(20);

    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      start: '17:00', end: '19:00', from: FRIDAY, to: '2027-01-29',
    });
    const [missed, forgotten] = occurrences;

    // 1. Missed start: not before the threshold, then one reminder to the teacher and an alert to managers.
    ctx.clock.set(missed.startsAt); ctx.clock.advanceMinutes(16);
    await ctx.tick();
    expect(await inbox(teacher)).toHaveLength(0);
    ctx.clock.advanceMinutes(5);
    await ctx.tick();
    await ctx.tick();
    const reminders = await inbox(teacher);
    expect(reminders).toHaveLength(1);
    expect(reminders[0].subject).toContain('nuk është filluar');
    expect(((await manager.get('/v1/notifications')).body as any[]).some((n) => n.eventType === 'session_missed')).toBe(true);

    // The teacher sees only their own list and explains; explanations are kept in order.
    const mine = (await teacher.get(`/v1/exceptions?from=${FRIDAY}&to=${FRIDAY}`)).body;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ state: 'missed', exceptions: ['missed_start'], missedReview: null });
    expect((await teacher.post(`/v1/occurrences/${missed.id}/explanations`, { body: 'Car broke down on the way, called the office at 17:05.' })).status).toBe(201);
    const other = await ctx.as('teacher2@scantech.test');
    expect((await other.post(`/v1/occurrences/${missed.id}/explanations`, { body: 'Not my class' })).status).toBe(403);

    // Review: the teacher cannot review, a manager records the outcome once. Nothing is paid or timed.
    expect((await teacher.post(`/v1/occurrences/${missed.id}/missed-review`, { outcome: 'excused', note: 'self' })).status).toBe(403);
    const rev = await manager.post(`/v1/occurrences/${missed.id}/missed-review`, { outcome: 'makeup_planned', note: 'Makeup on Saturday' });
    expect(rev.status).toBe(200);
    expect((await manager.post(`/v1/occurrences/${missed.id}/missed-review`, { outcome: 'not_taught', note: 'again' })).body.error.code).toBe('already_reviewed');
    const all = (await manager.get(`/v1/exceptions?from=${FRIDAY}&to=${FRIDAY}`)).body;
    expect(all[0].explanations[0].body).toContain('Car broke down');
    expect(all[0].missedReview).toMatchObject({ outcome: 'makeup_planned' });
    expect((await manager.get(`/v1/exceptions?from=${FRIDAY}&to=${FRIDAY}&open=1`)).body).toHaveLength(0);
    expect((await manager.get(`/v1/approvals/teaching?from=${FRIDAY}&to=${FRIDAY}`)).body).toHaveLength(0);

    // 2. Forgotten stop: flagged and the teacher is reminded; the record stays open with no end time.
    ctx.clock.set(forgotten.startsAt);
    await teacher.post(`/v1/occurrences/${forgotten.id}/session-actions`, { action: 'start', idempotencyKey: key() });
    ctx.clock.set(forgotten.endsAt); ctx.clock.advanceMinutes(31);
    await ctx.tick(); await ctx.tick();
    expect((await inbox(teacher)).some((n) => n.subject.includes('nuk është përfunduar'))).toBe(true);
    const open = (await manager.get(`/v1/exceptions?from=${forgotten.localDate}&to=${forgotten.localDate}&open=1`)).body;
    expect(open[0]).toMatchObject({ state: 'in_progress', exceptions: ['forgotten_stop'] });
    expect(open[0].teachingSessionId).toBeTruthy();

    // Ending late keeps the real end time; the record asks for an explanation.
    ctx.clock.advanceMinutes(10);
    const end = await teacher.post(`/v1/occurrences/${forgotten.id}/session-actions`, { action: 'end', idempotencyKey: key() });
    expect(new Date(end.body.teaching.endedAt).getTime()).toBe(ctx.clock.now().getTime());
    await ctx.tick();
    expect((await inbox(teacher)).some((n) => n.subject.includes('kërkohet shpjegim'))).toBe(true);
    expect((await teacher.post(`/v1/occurrences/${forgotten.id}/explanations`, { body: 'Forgot to tap end, class ended 19:00.' })).status).toBe(201);
    const approvals = (await manager.get(`/v1/approvals/teaching?from=${forgotten.localDate}&to=${forgotten.localDate}`)).body;
    expect(approvals[0].approvalStatus).toBe('needs_review');
    expect(approvals[0].payableMinutes).toBeGreaterThan(120); // never deducted automatically; the reviewer decides
  });

  it('flags a class taught during approved leave as overlapping work', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const types = Object.fromEntries(((await teacher.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id]));
    await admin.post('/v1/leave-ledger', { userId: ids.users.teacher, leaveTypeId: types.annual, year: 2027, kind: 'entitlement', days: 20, note: 'Entitlement' });
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      start: '17:00', end: '19:00', from: FRIDAY, to: FRIDAY,
    });
    const req = await teacher.post('/v1/leave-requests', { leaveTypeId: types.annual, startDate: FRIDAY, endDate: FRIDAY, reason: 'Family' });
    expect((await manager.post(`/v1/leave-requests/${req.body.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
    ctx.clock.set(occurrences[0].startsAt);
    const s = await teacher.post(`/v1/occurrences/${occurrences[0].id}/session-actions`, { action: 'start', idempotencyKey: key() });
    expect(s.status).toBe(200);
    expect(s.body.teaching.exceptions).toContain('overlapping_work');
  });
});
