/** Acceptance scenarios A and B (teacher pay). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runExceptionScan } from '../src/worker';
import { FRIDAY, key, publishWeekly, setup, teachClass, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('scenario A: 60-minute rate with unpaid breaks', () => {
  it('four 17:00-20:00 classes with 15 unpaid minutes plus one four-hour class = 15 h and EUR 225, idempotent', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const manager = await ctx.as('manager@scantech.test');

    const fridays = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      start: '17:00', end: '20:00', breakMin: 15, from: FRIDAY, to: '2027-01-29',
    });
    expect(fridays.occurrences).toHaveLength(4);
    const saturday = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 6,
      start: '09:00', end: '13:00', from: '2027-01-09', to: '2027-01-09',
    });
    const roster = [{ studentId: ids.studentElira, status: 'present' }];
    await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });

    for (const o of fridays.occurrences) {
      const t = await teachClass(ctx, teacher, o, { breakMinutes: 15, attendance: roster });
      expect(t.payableMinutes).toBe(165); // 2.75 hours
    }
    const four = await teachClass(ctx, teacher, saturday.occurrences[0], { attendance: roster });
    expect(four.payableMinutes).toBe(240);

    const rows = (await manager.get('/v1/approvals/teaching?status=pending')).body;
    expect(rows).toHaveLength(5);
    const amounts: number[] = [];
    for (const r of rows) amounts.push((await manager.post(`/v1/approvals/teaching/${r.teachingSessionId}/approve`, {})).body.amountCents);
    expect(amounts.sort()).toEqual([4125, 4125, 4125, 4125, 6000]);

    // Retry every approval: nothing changes.
    for (const r of rows) {
      const again = await manager.post(`/v1/approvals/teaching/${r.teachingSessionId}/approve`, {});
      expect(again.body.replayed).toBe(true);
    }
    const comp = (await teacher.get(`/v1/teachers/${ids.teacherArben}/compensation`)).body;
    expect(comp.approvedMinutes).toBe(900); // 15 hours
    expect(comp.approvedAmountCents).toBe(22500); // EUR 225.00
  });

  it('a teacher cannot approve their own record', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const { occurrences } = await publishWeekly(admin, {
      groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5,
      start: '17:00', end: '20:00', from: FRIDAY, to: FRIDAY,
    });
    const t = await teachClass(ctx, teacher, occurrences[0]);
    const r = await teacher.post(`/v1/approvals/teaching/${t.id}/approve`, {});
    expect(r.status).toBe(403);
  });
});

describe('scenario B: 45-minute academic hour, rate change, forgotten stop', () => {
  it('90 minutes at EUR 12 per 45 minutes earns EUR 24 and a later rate change does not alter it', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const finance = await ctx.as('finance@scantech.test');

    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherVesa, roomId: ids.roomA2, weekday: 5,
      start: '10:00', end: '11:30', from: FRIDAY, to: FRIDAY,
    });
    await admin.post(`/v1/students/${ids.studentDren}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });
    const t = await teachClass(ctx, teacher2, occurrences[0], { attendance: [{ studentId: ids.studentDren, status: 'present' }] });
    expect(t.payableMinutes).toBe(90);
    const approved = await manager.post(`/v1/approvals/teaching/${t.id}/approve`, {});
    expect(approved.body.amountCents).toBe(2400);

    // Next month's rate changes to EUR 15 per 45 minutes.
    const rate = await finance.post('/v1/compensation/rates', { teacherId: ids.teacherVesa, basis: 'per_45_min', rateCents: 1500, effectiveFrom: '2027-02-01' });
    expect(rate.status).toBe(201);
    const comp = (await teacher2.get(`/v1/teachers/${ids.teacherVesa}/compensation`)).body;
    expect(comp.approvedAmountCents).toBe(2400);
    expect(comp.lines[0]).toMatchObject({ rateCents: 1200, basis: 'per_45_min', amountCents: 2400 });
  });

  it('a forgotten stop goes to review and never gets an invented end time', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherVesa, roomId: ids.roomA2, weekday: 5,
      start: '10:00', end: '11:30', from: FRIDAY, to: FRIDAY,
    });
    const o = occurrences[0];
    ctx.clock.set(o.startsAt);
    await teacher2.post(`/v1/occurrences/${o.id}/session-actions`, { action: 'start', idempotencyKey: key() });

    // 20 minutes after planned end: still inside the 30-minute grace period.
    ctx.clock.set(new Date(new Date(o.endsAt).getTime() + 20 * 60_000));
    expect(await runExceptionScan(ctx.database, ctx.clock.now())).toBe(0);
    // 45 minutes after: flagged.
    ctx.clock.set(new Date(new Date(o.endsAt).getTime() + 45 * 60_000));
    expect(await runExceptionScan(ctx.database, ctx.clock.now())).toBe(1);
    expect(await runExceptionScan(ctx.database, ctx.clock.now())).toBe(0); // not flagged twice

    const rows = (await manager.get('/v1/approvals/teaching?status=needs_review')).body;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ exceptions: ['forgotten_stop'], endedAt: null, payableMinutes: null, amountCents: null });
    const r = await manager.post(`/v1/approvals/teaching/${rows[0].teachingSessionId}/approve`, { note: 'checked' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('not_ended');
  });

  it('records with exceptions need a review note; starting outside the window needs a reason', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      start: '17:00', end: '20:00', from: FRIDAY, to: FRIDAY,
    });
    const o = occurrences[0];
    ctx.clock.set('2027-01-08T10:00:00Z'); // 11:00 local, far before the class
    const refused = await teacher.post(`/v1/occurrences/${o.id}/session-actions`, { action: 'start', idempotencyKey: key() });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('outside_start_window');
    const manual = await teacher.post(`/v1/occurrences/${o.id}/session-actions`, {
      action: 'start', idempotencyKey: key(), manualExceptionReason: 'Class moved earlier by agreement with parents',
    });
    expect(manual.status).toBe(200);
    ctx.clock.advanceMinutes(30);
    const end = await teacher.post(`/v1/occurrences/${o.id}/session-actions`, { action: 'end', idempotencyKey: key() });
    expect(end.body.teaching.approvalStatus).toBe('needs_review');
    expect(end.body.teaching.exceptions).toEqual(expect.arrayContaining(['outside_window', 'early_finish', 'attendance_missing']));
    const noNote = await manager.post(`/v1/approvals/teaching/${end.body.teaching.id}/approve`, {});
    expect(noNote.status).toBe(400);
    expect(noNote.body.error.code).toBe('note_required');
    const withNote = await manager.post(`/v1/approvals/teaching/${end.body.teaching.id}/approve`, { note: 'Confirmed with the teacher' });
    expect(withNote.body.amountCents).toBe(750); // 30 min at EUR 15/h
  });

  it('prevents overlapping open sessions for one teacher', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const a = await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5, start: '17:00', end: '18:00', from: FRIDAY, to: FRIDAY });
    const b = await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5, start: '18:00', end: '19:00', from: FRIDAY, to: FRIDAY });
    ctx.clock.set('2027-01-08T16:50:00Z');
    expect((await teacher.post(`/v1/occurrences/${a.occurrences[0].id}/session-actions`, { action: 'start', idempotencyKey: key() })).status).toBe(200);
    const second = await teacher.post(`/v1/occurrences/${b.occurrences[0].id}/session-actions`, { action: 'start', idempotencyKey: key() });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('overlapping_session');
  });
});
