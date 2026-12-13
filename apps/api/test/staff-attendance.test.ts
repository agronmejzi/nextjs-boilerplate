/** Staff attendance (requirement 29). Times: Europe/Belgrade is UTC+1 in January, so 08:00 local = 07:00Z. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { key, publishWeekly, setup, teachClass, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-11T06:00:00Z'); });
afterEach(async () => { await ctx.close(); });

const MON = '2027-01-11';
const at = (hhmmZ: string, date = MON) => `${date}T${hhmmZ}:00Z`;

describe('staff shifts', () => {
  it('check-in, break, personal exit, errand, checkout: late, early departure, contracted vs actual', async () => {
    const { ids } = ctx;
    const finance = await ctx.as('finance@scantech.test');
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const act = async (kind: string, time: string, k = key()) => {
      ctx.clock.set(at(time));
      return finance.post('/v1/me/shift-events', { kind, idempotencyKey: k });
    };

    const k1 = key();
    expect((await act('check_in', '07:12', k1)).status).toBe(201);
    const replay = await act('check_in', '07:13', k1);
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect((await act('check_in', '07:14')).body.error.code).toBe('invalid_transition');
    expect((await act('break_start', '11:00')).status).toBe(201);
    expect((await act('return', '11:10')).status).toBe(409);
    await act('break_end', '11:30');
    await act('exit_personal', '12:00');
    await act('return', '12:20');
    await act('exit_errand', '13:00');
    await act('return', '14:00');
    const out = await act('check_out', '14:40');
    const day = out.body.day;
    expect(day.status).toBe('checked_out');
    expect(day.workedMinutes).toBe(398); // 448 present - 30 break - 20 personal; the 60-min errand counts
    expect(day.errandMinutes).toBe(60);
    expect(day.lateMinutes).toBe(12);
    expect(day.earlyDepartureMinutes).toBe(20);
    expect(day.contractedMinutes).toBe(480);
    expect(day.differenceMinutes).toBe(-82);
    expect(day.overtimeMinutes).toBe(0);

    // Teachers paid per class do not check in unless HR enables shifts for them.
    expect((await teacher.post('/v1/me/shift-events', { kind: 'check_in', idempotencyKey: key() })).status).toBe(403);

    ctx.clock.set(at('15:00'));
    const board = (await manager.get(`/v1/staff-attendance/day?date=${MON}`)).body;
    const byUser = Object.fromEntries(board.rows.map((r: any) => [r.userId, r]));
    expect(byUser[ids.users.finance!].status).toBe('checked_out');
    expect(byUser[ids.users.manager!].status).toBe('absent');

    const report = (await admin.get(`/v1/staff/${ids.users.finance}/attendance?from=${MON}&to=${MON}`)).body;
    expect(report.totals).toMatchObject({ contractedMinutes: 480, shiftMinutes: 398, lateDays: 1, earlyDepartureDays: 1, absentDays: 0 });
    expect((await finance.get(`/v1/staff/${ids.users.finance}/attendance?from=${MON}&to=${MON}`)).status).toBe(200);
    expect((await teacher.get(`/v1/staff/${ids.users.finance}/attendance?from=${MON}&to=${MON}`)).status).toBe(403);
    expect((await teacher.get(`/v1/staff-attendance/day?date=${MON}`)).status).toBe(403);
  });

  it('teaching inside a shift is counted once; overtime waits for a manager decision', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await admin.post(`/v1/staff/${ids.users.teacher}/shift-settings`, {
      tracksShifts: true, shiftTimes: { 1: { start: '08:00', end: '14:00' } }, lateGraceMinutes: 5,
    })).status).toBe(200);
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 1, start: '15:00', end: '16:00', from: MON, to: MON,
    });

    ctx.clock.set(at('07:00'));
    await teacher.post('/v1/me/shift-events', { kind: 'check_in', idempotencyKey: key() });
    await teachClass(ctx, teacher, occurrences[0]);
    ctx.clock.set(at('16:00'));
    const day = (await teacher.post('/v1/me/shift-events', { kind: 'check_out', idempotencyKey: key() })).body.day;
    expect(day.workedMinutes).toBe(540); // 08:00-17:00 local
    expect(day.teachingOverlapMinutes).toBe(60);
    expect(day.shiftMinutes).toBe(480);
    expect(day.contractedMinutes).toBe(360);
    expect(day.overtimeMinutes).toBe(120);

    // Days before shift tracking started are not absences.
    const before = (await admin.get(`/v1/staff/${ids.users.teacher}/attendance?from=2027-01-04&to=${MON}`)).body;
    expect(before.totals).toMatchObject({ absentDays: 0, contractedMinutes: 360 });
    const pending = (await manager.get(`/v1/overtime/pending?from=${MON}&to=${MON}`)).body;
    expect(pending).toEqual([expect.objectContaining({ userId: ids.users.teacher, date: MON, overtimeMinutes: 120 })]);
    expect((await teacher.post('/v1/overtime/decisions', { userId: ids.users.teacher, workDate: MON, approve: true })).status).toBe(403);
    expect((await manager.post('/v1/overtime/decisions', { userId: ids.users.teacher, workDate: MON, approve: false })).status).toBe(400);
    const ok = await manager.post('/v1/overtime/decisions', { userId: ids.users.teacher, workDate: MON, approve: true });
    expect(ok.status).toBe(201);
    expect(ok.body.overtimeDecision).toMatchObject({ approved: true, minutes: 120 });
    expect((await manager.post('/v1/overtime/decisions', { userId: ids.users.teacher, workDate: MON, approve: true })).status).toBe(409);
    expect((await manager.get(`/v1/overtime/pending?from=${MON}&to=${MON}`)).body).toEqual([]);
    const ev = ok.body.events[0].id;
    expect((await admin.post(`/v1/shift-events/${ev}/void`, { note: 'Wrong entry' })).body.error.code).toBe('overtime_decided');
  });

  it('forgotten checkout stays open until HR corrects it with a note; corrections are voided, never edited; leave shows as leave', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    ctx.clock.set(at('07:00'));
    await finance.post('/v1/me/shift-events', { kind: 'check_in', idempotencyKey: key() });
    ctx.clock.set(at('09:00', '2027-01-12'));
    let r = (await admin.get(`/v1/staff/${ids.users.finance}/attendance?from=${MON}&to=${MON}`)).body;
    expect(r.rows[0]).toMatchObject({ open: true, overtimeMinutes: 0 });
    expect(r.totals.openDays).toBe(1);

    expect((await admin.post(`/v1/staff/${ids.users.finance}/shift-events`, { kind: 'check_out', occurredAt: at('15:00') })).status).toBe(400);
    expect((await admin.post(`/v1/staff/${ids.users.finance}/shift-events`, { kind: 'return', occurredAt: at('10:00'), note: 'Came back' })).body.error.code).toBe('invalid_sequence');
    expect((await admin.post(`/v1/staff/${ids.users.finance}/shift-events`, { kind: 'check_out', occurredAt: at('15:00', '2027-01-13'), note: 'x'.repeat(5) })).body.error.code).toBe('future_time');
    expect((await finance.post(`/v1/staff/${ids.users.finance}/shift-events`, { kind: 'check_out', occurredAt: at('15:00'), note: 'Forgot' })).status).toBe(403);
    const fixed = await admin.post(`/v1/staff/${ids.users.finance}/shift-events`, { kind: 'check_out', occurredAt: at('15:00'), note: 'Forgot to check out, confirmed by phone' });
    expect(fixed.status).toBe(201);
    expect(fixed.body).toMatchObject({ status: 'checked_out', workedMinutes: 480, open: false });
    const manual = fixed.body.events.find((e: any) => e.source === 'manual');
    const voided = (await admin.post(`/v1/shift-events/${manual.id}/void`, { note: 'Wrong time' })).body;
    expect(voided.open).toBe(true);
    expect((await admin.post(`/v1/shift-events/${manual.id}/void`, { note: 'Again' })).status).toBe(409);

    // Approved leave: the day shows as leave, not absence.
    const types = Object.fromEntries(((await finance.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id]));
    const lr = await finance.post('/v1/leave-requests', { leaveTypeId: types.family, startDate: '2027-01-14', endDate: '2027-01-14', reason: 'Family' });
    expect(lr.status).toBe(201);
    expect((await admin.post(`/v1/leave-requests/${lr.body.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
    ctx.clock.set(at('15:00', '2027-01-14'));
    const board = (await admin.get('/v1/staff-attendance/day?date=2027-01-14')).body;
    const row = board.rows.find((x: any) => x.userId === ids.users.finance);
    expect(row.status).toBe('on_leave');
    expect(row.leave).toMatchObject({ minutes: 480 });
  });
});

describe('HR dashboard', () => {
  it('headcount buckets add up to all staff; indicators overlap and are not summed', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    // Finance checks in late; the manager is on medical leave today; Vesa asks for leave next month; Arben's contract ends soon.
    const types = Object.fromEntries(((await finance.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id]));
    await admin.post('/v1/leave-ledger', { userId: ids.users.manager, leaveTypeId: types.medical, year: 2027, kind: 'entitlement', days: 20, note: 'Entitlement' });
    const PDF = Buffer.from('%PDF-1.4\n%%EOF').toString('base64');
    const sick = await manager.post('/v1/leave-requests', {
      leaveTypeId: types.medical, startDate: MON, endDate: MON, reason: 'Flu',
      document: { filename: 'note.pdf', contentType: 'application/pdf', dataBase64: PDF },
    });
    expect(sick.status).toBe(201);
    await admin.post(`/v1/leave-requests/${sick.body.id}/decision`, { action: 'approve' });
    await teacher2.post('/v1/leave-requests', { leaveTypeId: types.family, startDate: '2027-02-15', endDate: '2027-02-15' });
    await admin.post(`/v1/staff/${ids.users.teacher}/profile`, { staffType: 'teacher', contractType: 'fixed_term', contractEnd: '2027-02-28' });
    ctx.clock.set(at('07:30'));
    await finance.post('/v1/me/shift-events', { kind: 'check_in', idempotencyKey: key() });

    const d = (await admin.get(`/v1/hr/dashboard?date=${MON}`)).body;
    const sum = Object.values(d.headcount as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(sum).toBe(d.totalStaff);
    expect(d.headcount).toMatchObject({ present: 1, on_leave: 1 });
    expect(d.indicators.late).toEqual([expect.objectContaining({ userId: ids.users.finance, minutes: 30 })]);
    expect(d.indicators.pendingLeaveRequests.count).toBe(1);
    expect(d.indicators.expiring).toEqual([expect.objectContaining({ userId: ids.users.teacher, kind: 'contract', date: '2027-02-28' })]);
    // Without hr.medical the leave type is not revealed.
    const mgrView = (await manager.get(`/v1/hr/dashboard?date=${MON}`)).body;
    expect(mgrView.leaveByType).toEqual([expect.objectContaining({ code: 'restricted', count: 1 })]);
    expect(JSON.stringify(mgrView)).not.toContain('Flu');
    expect((await finance.get(`/v1/hr/dashboard?date=${MON}`)).status).toBe(403);
  });
});
