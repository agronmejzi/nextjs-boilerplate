/** Requirement 48: branch comparison without double counting, filters, permissions and exports. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('multi-branch analytics', () => {
  it('compares campuses, counts a shared student once in the total, hides money without finance access and exports', async () => {
    const { ids } = ctx;
    const { prizrenGroup, webGroup, progWeb } = await ctx.database.withTenant({ orgId: ids.orgA, userId: null }, async (db) => {
      const py = (await db.query(`SELECT program_id FROM groups WHERE id = $1`, [ids.groupPython])).rows[0].program_id;
      const g = (await db.query(`INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents) VALUES ($1, $2, $3, 'Python Prizren', 10, 20000) RETURNING id`,
        [ids.orgA, py, ids.campusPrizren])).rows[0].id;
      const w = (await db.query(`SELECT id, program_id FROM groups WHERE name = 'Web Frontend B'`)).rows[0];
      return { prizrenGroup: g as string, webGroup: w.id as string, progWeb: w.program_id as string };
    });
    const admin = await ctx.as('admin@scantech.test');
    const e1 = (await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY, installments: 1 })).body;
    await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: prizrenGroup, startDate: FRIDAY, installments: 1 });
    await admin.post(`/v1/students/${ids.studentDren}/enrollments`, { groupId: webGroup, startDate: FRIDAY, installments: 1 });
    const finance = await ctx.as('finance@scantech.test');
    await finance.post('/v1/payments', { invoiceId: e1.invoiceId, amountCents: 10000, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key() });

    const a = (await admin.get('/v1/analytics/branches?from=2027-01&to=2027-01')).body;
    const pr = a.branches.find((b: any) => b.campusName === 'Prishtinë');
    const pz = a.branches.find((b: any) => b.campusName === 'Prizren');
    expect(pr).toMatchObject({ groups: 2, capacity: 32, activeEnrollments: 2, students: 2, newEnrollments: 2, utilizationBasisPoints: 625 });
    expect(pz).toMatchObject({ groups: 1, capacity: 10, activeEnrollments: 1, students: 1, utilizationBasisPoints: 1000 });
    // Elira studies at both campuses: once per campus, once in the school total.
    expect(a.total).toMatchObject({ capacity: 42, activeEnrollments: 3, students: 2, sharedStudents: 1 });
    expect(a.currency).toBe('EUR');
    expect(pr.money).toMatchObject({ billedCents: 75000, collectedCents: 10000 });
    expect(pz.money).toMatchObject({ billedCents: 20000, collectedCents: 0 });
    expect(a.total.money.billedCents).toBe(95000);
    expect(a.trends.find((t: any) => t.campusName === 'Prishtinë').points).toEqual([{ month: '2027-01', newEnrollments: 2, attendanceRateBasisPoints: null, collectedCents: 10000 }]);
    expect(pr.links.students).toBe(`/app/students?campusId=${ids.campusPristina}`);

    // Filters: one campus, one program.
    expect((await admin.get(`/v1/analytics/branches?from=2027-01&to=2027-01&campusId=${ids.campusPrizren}`)).body.branches.map((b: any) => b.campusName)).toEqual(['Prizren']);
    const web = (await admin.get(`/v1/analytics/branches?from=2027-01&to=2027-01&programId=${progWeb}`)).body;
    expect(web.branches.find((b: any) => b.campusName === 'Prishtinë')).toMatchObject({ activeEnrollments: 1, money: { billedCents: 45000 } });
    expect(web.total.sharedStudents).toBe(0);

    // A manager sees operations but no money; finance without dashboard access is refused.
    const manager = await ctx.as('manager@scantech.test');
    const m = (await manager.get('/v1/analytics/branches?from=2027-01&to=2027-01')).body;
    expect(m).toMatchObject({ financeVisible: false, currency: null });
    expect(m.branches[0].money).toBeNull();
    expect(m.trends[0].points[0].collectedCents).toBeNull();
    expect((await finance.get('/v1/analytics/branches')).status).toBe(403);
    expect((await admin.get('/v1/analytics/branches?from=2027-03&to=2027-01')).body.error.code).toBe('period');

    // Exports.
    const csv = await ctx.app.inject({ method: 'GET', url: '/v1/analytics/branches.csv?from=2027-01&to=2027-01', headers: { authorization: `Bearer ${admin.token}` } });
    expect(csv.body.split('\n')[0]).toContain('Billed (EUR)');
    expect(csv.body).toContain('Total (students counted once)');
    const mcsv = await ctx.app.inject({ method: 'GET', url: '/v1/analytics/branches.csv?from=2027-01&to=2027-01', headers: { authorization: `Bearer ${manager.token}` } });
    expect(mcsv.body).not.toContain('Billed');
    const xlsx = await ctx.app.inject({ method: 'GET', url: '/v1/analytics/branches.xlsx?from=2027-01&to=2027-01', headers: { authorization: `Bearer ${admin.token}` } });
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });
});
