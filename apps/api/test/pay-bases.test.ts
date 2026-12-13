/** Requirement 20: more pay bases, break/rounding policy, late cancellations, snapshot on lock. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('pay bases', () => {
  it('pays base plus overtime per month, per student present, and late cancellations; the lock keeps the lines', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const web = ((await admin.get('/v1/catalog')).body.groups as any[]).find((g) => g.name === 'Web Frontend B').id;

    // Arben: base EUR 300 a month covering 3 h, overtime EUR 18/h. A monthly basis must start on the 1st.
    const bpo = { teacherId: ids.teacherArben, basis: 'base_plus_overtime', rateCents: 30000, includedMinutes: 180, overtimeRateCents: 1800 };
    expect((await admin.post('/v1/compensation/rates', { ...bpo, effectiveFrom: '2027-01-05' })).body.error.code).toBe('period_basis_month_start');
    expect((await admin.post('/v1/compensation/rates', { ...bpo, effectiveFrom: '2027-01-01' })).status).toBe(201);
    expect((await admin.post('/v1/compensation/rates', { teacherId: ids.teacherArben, basis: 'revenue_share', rateCents: 0, effectiveFrom: '2027-01-01' })).status).toBe(400);
    // Vesa: EUR 3 per student present in Web Frontend B; otherwise EUR 12 per 45 min, late cancellations (< 24 h) paid.
    await admin.post('/v1/compensation/rates', { teacherId: ids.teacherVesa, groupId: web, basis: 'per_eligible_student', rateCents: 300, effectiveFrom: '2027-01-01' });
    await admin.post('/v1/compensation/rates', { teacherId: ids.teacherVesa, basis: 'per_45_min', rateCents: 1200, effectiveFrom: '2027-01-01', lateCancelPaid: true, lateCancelHours: 24 });

    const py = (await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5, start: '17:00', end: '19:00', from: FRIDAY, to: '2027-01-15' })).occurrences;
    const wb = (await publishWeekly(admin, { groupId: web, teacherId: ids.teacherVesa, roomId: ids.roomA2, weekday: 3, start: '17:00', end: '18:30', from: '2027-01-13', to: '2027-01-13' })).occurrences;
    const pyVesa = (await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherVesa, roomId: ids.roomA2, weekday: 3, start: '10:00', end: '11:30', from: '2027-01-20', to: '2027-01-20' })).occurrences;
    for (const s of [ids.studentElira, ids.studentDren]) await admin.post(`/v1/students/${s}/enrollments`, { groupId: web, startDate: '2027-01-13', installments: 1 });

    const act = (c: any, o: any, action: string) => c.post(`/v1/occurrences/${o.id}/session-actions`, { action, idempotencyKey: key() });
    const arben = await ctx.as('teacher@scantech.test');
    for (const o of py) { ctx.clock.set(o.startsAt); await act(arben, o, 'start'); ctx.clock.set(o.endsAt); await act(arben, o, 'end'); }
    ctx.clock.set(wb[0]!.startsAt);
    const vesa = await ctx.as('teacher2@scantech.test');
    await act(vesa, wb[0], 'start');
    await vesa.post(`/v1/occurrences/${wb[0]!.id}/attendance`, { records: [{ studentId: ids.studentElira, status: 'present' }, { studentId: ids.studentDren, status: 'absent' }] });
    ctx.clock.set(wb[0]!.endsAt); await act(vesa, wb[0], 'end');

    // Closure announced on the morning of Vesa's 10:00 class (about 3 h notice).
    ctx.clock.set('2027-01-20T06:00:00Z');
    expect((await admin.post('/v1/calendar/closures', { title: 'Heating failure', startsOn: '2027-01-20', endsOn: '2027-01-20' })).status).toBe(201);

    const manager = await ctx.as('manager@scantech.test');
    const rows = (await manager.get('/v1/approvals/teaching?from=2027-01-01&to=2027-01-31')).body as any[];
    for (const r of rows) expect((await manager.post(`/v1/approvals/teaching/${r.teachingSessionId}/approve`, { note: 'Checked' })).status).toBe(200);

    // Arben: classes are listed at EUR 0 and paid once through the month: 300 + 1 h x 18 = 318.
    ctx.clock.set('2027-02-02T09:00:00Z');
    const finance = await ctx.as('finance@scantech.test');
    const sa = (await finance.get(`/v1/teachers/${ids.teacherArben}/statements/2027-01`)).body;
    expect(sa.lines.map((l: any) => l.amountCents)).toEqual([0, 0]);
    expect(sa.periodLines).toHaveLength(1);
    expect(sa.periodLines[0]).toMatchObject({ basis: 'base_plus_overtime', amountCents: 31800, overtimeMinutes: 60 });
    expect(sa.grossCents).toBe(31800);

    // Vesa: one student present = EUR 3; the late-cancelled 90-minute class = EUR 24.
    const sv = (await finance.get(`/v1/teachers/${ids.teacherVesa}/statements/2027-01`)).body;
    expect(sv.lines.map((l: any) => [l.basis, l.amountCents])).toEqual([['per_eligible_student', 300]]);
    expect(sv.periodLines).toEqual([expect.objectContaining({ kind: 'late_cancellation', amountCents: 2400, minutes: 90, localDate: '2027-01-20' })]);
    expect(sv.grossCents).toBe(2700);
    expect(pyVesa).toHaveLength(1);

    // Locking keeps the lines; a later rate version changes nothing in the locked month.
    expect((await finance.post('/v1/pay-periods/2027-01/lock', {})).status).toBe(200);
    await admin.post('/v1/compensation/rates', { ...bpo, rateCents: 50000, effectiveFrom: '2027-01-01' });
    const locked = (await finance.get(`/v1/teachers/${ids.teacherArben}/statements/2027-01`)).body;
    expect(locked.locked).toBe(true);
    expect(locked.periodLines[0].amountCents).toBe(31800);
    expect(locked.grossCents).toBe(31800);
  });
});
