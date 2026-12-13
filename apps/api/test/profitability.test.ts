/** Requirement 24: course profitability on an accrual basis, with costs counted once. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, teachClass, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('course profitability', () => {
  it('earns fees as classes are held, allocates overhead exactly and labels the basis', async () => {
    const { ids } = ctx;
    // The login rate limit counts real time while the test clock jumps weeks (each jump expires sessions),
    // so classes are taught first and the reviewers sign in afterwards.
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');

    // 12 Friday classes of 2 h; two students enrolled at EUR 300 each (one invoice each).
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      start: '17:00', end: '19:00', from: FRIDAY, to: '2027-03-26',
    });
    expect(occurrences).toHaveLength(12);
    const invoices: string[] = [];
    for (const [first, dob] of [['Dren', '2011-02-03'], ['Blerta', '2012-04-05']] as const) {
      const s = await admin.post('/v1/students', { firstName: first, lastName: 'Gashi', dateOfBirth: dob, campusId: ids.campusPristina });
      const e = await admin.post(`/v1/students/${s.body.id}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY, installments: 1 });
      invoices.push(e.body.invoiceId);
    }
    // Four classes held in January (approved below) and one in February (left unapproved).
    const january = [];
    for (const o of occurrences.slice(0, 4)) january.push(await teachClass(ctx, teacher, o));
    await teachClass(ctx, teacher, occurrences[4]!);
    const finance = await ctx.as('finance@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    for (const t of january) {
      expect((await manager.post(`/v1/approvals/teaching/${t.id}/approve`, { note: 'Checked against the register' })).status).toBe(200);
    }
    await finance.post('/v1/payments', { invoiceId: invoices[0], amountCents: 15000, method: 'cash', receivedOn: '2027-01-10', idempotencyKey: key() });

    // Costs: room EUR 5/h, materials EUR 20, school overhead EUR 100 (January), Prizren overhead EUR 30 (no classes there).
    expect((await finance.put(`/v1/rooms/${ids.roomA1}/cost`, { hourlyCostCents: 500 })).status).toBe(200);
    expect((await finance.post(`/v1/groups/${ids.groupPython}/costs`, { kind: 'material', amountCents: 2000, incurredOn: '2027-01-12', note: 'Arduino kits' })).status).toBe(201);
    await finance.post('/v1/overhead-costs', { month: '2027-01', campusId: null, amountCents: 10000, note: 'Rent share and utilities' });
    await finance.post('/v1/overhead-costs', { month: '2027-01', campusId: ids.campusPrizren, amountCents: 3000, note: 'Prizren cleaning' });
    expect((await manager.get('/v1/profitability?from=2027-01&to=2027-01')).status).toBe(403);
    expect((await teacher.post(`/v1/groups/${ids.groupPython}/costs`, { kind: 'other', amountCents: 100, incurredOn: '2027-01-12', note: 'nope' })).status).toBe(403);

    const r = (await finance.get('/v1/profitability?from=2027-01&to=2027-01')).body;
    // Export: CSV with one row per group, Excel workbook; same permissions as the report.
    expect((await manager.get('/v1/profitability.csv?from=2027-01&to=2027-01')).status).toBe(403);
    const csv = await ctx.app.inject({ method: 'GET', url: '/v1/profitability.csv?from=2027-01&to=2027-01', headers: { authorization: `Bearer ${finance.token}` } });
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.payload.split('\n')[0]).toMatch(/^Program,Group,Campus,Students/);
    const xlsx = await ctx.app.inject({ method: 'GET', url: '/v1/profitability.xlsx?from=2027-01&to=2027-01', headers: { authorization: `Bearer ${finance.token}` } });
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');
    expect(r.basis).toBe('accrual');
    expect(r.currency).toBe('EUR');
    const py = r.groups.find((g: any) => g.groupId === ids.groupPython);
    expect(py).toMatchObject({
      students: 2, classesHeld: 4, heldHours: 8,
      billedCents: 60000, earnedCents: 20000, collectedCents: 15000, receivableCents: 5000,
      teachingCents: 12000, roomCents: 4000, materialCents: 2000, overheadCents: 10000, totalCostCents: 28000,
      estimatedProfitCents: -8000, marginBasisPoints: -4000, costPerStudentCents: 14000, breakEvenStudents: 3, unapprovedClasses: 0,
    });
    // A group without revenue shows an undefined margin, not 0% or -100%.
    const other = r.groups.find((g: any) => g.groupId !== ids.groupPython);
    expect(other.earnedCents).toBe(0);
    expect(other.marginBasisPoints).toBeNull();
    // Overhead with no classes to carry it stays visible as unallocated; nothing is lost or doubled.
    expect(r.unallocatedOverheadCents).toBe(3000);
    expect(r.totals.overheadCents + r.unallocatedOverheadCents).toBe(13000);
    expect(r.campuses.reduce((a: number, c: any) => a + c.earnedCents, 0)).toBe(r.totals.earnedCents);

    // February: one more class earns 1/12 of each invoice; nothing is billed again; its pay is not yet approved.
    const feb = (await finance.get('/v1/profitability?from=2027-02&to=2027-02')).body.groups.find((g: any) => g.groupId === ids.groupPython);
    expect(feb).toMatchObject({ billedCents: 0, earnedCents: 5000, unapprovedClasses: 1, teachingCents: 0 });
    const both = (await finance.get('/v1/profitability?from=2027-01&to=2027-02')).body.groups.find((g: any) => g.groupId === ids.groupPython);
    expect(both.earnedCents).toBe(25000);

    // A correction is a negative entry; the original stays in the list.
    await finance.post(`/v1/groups/${ids.groupPython}/costs`, { kind: 'material', amountCents: -500, incurredOn: '2027-01-13', note: 'Returned one kit' });
    const costs = (await finance.get('/v1/profitability/costs?from=2027-01&to=2027-01')).body;
    expect(costs.groupCosts.map((c: any) => c.amountCents).sort()).toEqual([-500, 2000]);

    // The dashboard (06) shows the same costs: 20 - 5 + 100 + 30 = EUR 145; Prizren only its own overhead.
    const oc = (d: any) => d.metrics.find((m: any) => m.key === 'other_costs');
    expect(oc((await admin.get('/v1/dashboard?from=2027-01-01&to=2027-01-31')).body)).toMatchObject({ value: 14500, detail: { entries: 4 } });
    expect(oc((await admin.get(`/v1/dashboard?from=2027-01-01&to=2027-01-31&campusId=${ids.campusPrizren}`)).body).value).toBe(3000);
  });
});
