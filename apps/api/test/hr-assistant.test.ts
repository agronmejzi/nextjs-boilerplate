/** HR assistant (requirement 33): authorized HR questions, staffing consequences, decisions stay human. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-02-01T09:00:00Z'); });
afterEach(async () => { await ctx.close(); });

const ask = (c: { post: (u: string, b: unknown) => Promise<{ status: number; body: any }> }, question: string) =>
  c.post('/v1/assistant/questions', { question }).then((r) => r.body);
const PDF = Buffer.from('%PDF-1.4\n%%EOF').toString('base64');

describe('HR assistant', () => {
  it('answers only what the person may see, explains consequences of proposed leave and never decides', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const types = Object.fromEntries(((await teacher.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id]));
    for (const u of [ids.users.teacher, ids.users.teacher2]) {
      await admin.post('/v1/leave-ledger', { userId: u, leaveTypeId: types.annual, year: 2027, kind: 'entitlement', days: 20, note: 'Entitlement 2027' });
      await admin.post('/v1/leave-ledger', { userId: u, leaveTypeId: types.medical, year: 2027, kind: 'entitlement', days: 10, note: 'Entitlement 2027' });
    }

    // Own balance: yes. A colleague's: no.
    const own = await ask(teacher, 'Sa ditë leje më kanë mbetur?');
    expect(own.results[0].tool).toBe('leave_balances');
    expect(own.results[0].rows.find((r: any) => r.type === 'Pushim vjetor').available).toBe('20');
    expect(own.answer).toContain('Arben Krasniqi');
    const other = await ask(teacher, 'Sa ditë leje i kanë mbetur Vesës?');
    expect(other.results[0].unavailable).toBe('no_permission');
    const mgr = await ask(manager, 'Sa ditë leje i kanë mbetur Vesës?');
    expect(mgr.results[0].rows[0].person).toBe('Vesa Bytyqi');
    expect(mgr.results[0].rows.map((r: any) => r.type)).not.toContain('Pushim mjekësor');

    // Upcoming absences hide the medical type from people without medical access.
    await teacher2.post('/v1/leave-requests', {
      leaveTypeId: types.medical, startDate: '2027-02-08', endDate: '2027-02-09', reason: 'Surgery',
      document: { filename: 'note.pdf', contentType: 'application/pdf', dataBase64: PDF },
    });
    const away = await ask(manager, 'Kush mungon në 14 ditët e ardhshme?');
    expect(away.results[0].tool).toBe('upcoming_absences');
    expect(away.results[0].rows).toEqual([expect.objectContaining({ person: 'Vesa Bytyqi', type: 'Leje', status: 'pending' })]);
    expect(JSON.stringify(away)).not.toMatch(/Surgery|Pushim mjekësor/);
    expect((await ask(teacher, 'Kush mungon në 14 ditët e ardhshme?')).results[0].unavailable).toBe('no_permission');
    const adminAway = await ask(admin, 'Kush mungon në 14 ditët e ardhshme?');
    expect(adminAway.results[0].rows[0].type).toBe('Pushim mjekësor');

    // Consequences of a proposed leave: classes, groups, students, substitutes; a person decides.
    await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherVesa, roomId: ids.roomA1, weekday: 1, start: '10:00', end: '11:30', from: '2027-03-01', to: '2027-03-31' });
    await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherVesa, roomId: ids.roomA1, weekday: 3, start: '10:00', end: '11:30', from: '2027-03-01', to: '2027-03-31' });
    await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: ids.groupPython, startDate: '2027-02-01' });
    const impact = await ask(manager, 'Çfarë ndodh nëse Vesa merr leje 2027-03-01 deri 2027-03-05?');
    expect(impact.results[0].tool).toBe('leave_impact');
    expect(impact.results[0].totals).toMatchObject({ classes: 2, groups: 1, students: 1 });
    expect(impact.results[0].rows[0]).toMatchObject({ group: 'Python Fillestar A', substitutes: 1, best: 'Arben Krasniqi' });
    expect(impact.answer).toContain('Vendimin e merr menaxheri ose HR');
    const decide = await ask(manager, 'A duhet ta miratoj lejen e Vesës 2027-03-01 deri 2027-03-05? Çfarë ndodh nëse e merr?');
    expect(decide.answer.startsWith('Këtë vendim e merr një person')).toBe(true);
    expect((await ask(manager, 'Çfarë ndodh nëse dikush merr leje?')).needsDetails).toBe(true);

    await admin.post(`/v1/staff/${ids.users.teacher}/profile`, { staffType: 'teacher', contractType: 'fixed_term', contractEnd: '2027-03-15' });
    const contracts = await ask(admin, 'Cilat kontrata mbarojnë në 60 ditë?');
    expect(contracts.results[0].rows).toEqual([expect.objectContaining({ person: 'Arben Krasniqi', kind: 'contract', date: '2027-03-15' })]);
    expect((await ask(finance, 'Sa kushton mësimi këtë muaj?')).results[0].tool).toBe('teaching_costs');
    expect((await ask(teacher, 'Sa kushton mësimi këtë muaj?')).results[0].unavailable).toBe('no_permission');
    expect((await ask(manager, 'Sa orë janë pa zëvendësim?')).results[0].tool).toBe('coverage');
    expect((await ask(manager, 'Sa orë shtesë ka stafi këtë muaj?')).results[0].tool).toBe('staff_overtime');
  });
});
