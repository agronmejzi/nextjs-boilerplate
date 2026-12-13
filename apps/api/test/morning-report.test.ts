/** Requirement 46: the director's morning report at the configured local time, scoped by each reader's permissions. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
// 07:00 in Prishtinë, before the default 08:00 send time.
beforeEach(async () => { ctx = await setup('2027-01-08T06:00:00Z'); });
afterEach(async () => { await ctx.close(); });

describe('morning report', () => {
  it('sends each reader a report with only what they may see, once, after the local send time', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const enr = (await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: ids.groupPython, startDate: '2027-01-04' })).body;
    await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5, start: '17:00', end: '19:00', from: FRIDAY, to: FRIDAY });
    const finance = await ctx.as('finance@scantech.test');
    expect((await finance.post('/v1/payments', { invoiceId: enr.invoiceId, amountCents: 12000, method: 'cash', receivedOn: '2027-01-07', idempotencyKey: key() })).status).toBe(201);
    await finance.post('/v1/payments', { invoiceId: enr.invoiceId, amountCents: 5000, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key() });

    await ctx.tick();
    const manager = await ctx.as('manager@scantech.test');
    expect((await manager.get('/v1/morning-report')).body.stored).toBe(false);
    ctx.clock.set('2027-01-08T07:05:00Z');
    // Scantech: administrator, manager, Prizren manager; the second school: its administrator.
    expect((await ctx.tick()).morningReports).toBe(4);
    expect((await ctx.tick()).morningReports).toBe(0);
    await ctx.drain();

    const mine = (await manager.get('/v1/morning-report')).body;
    expect(mine.stored).toBe(true);
    expect(mine.report).toMatchObject({ day: FRIDAY, yesterday: '2027-01-07', money: null, students: { active: 1 }, today: { classes: 1, firstStart: '17:00', lastEnd: '19:00', uncovered: 0 } });
    expect(mine.report.admissions).not.toBeNull();
    expect(mine.report.staffing).toMatchObject({ onLeave: 0, onLeaveNames: [] });
    const adminReport = (await admin.get('/v1/morning-report')).body.report;
    // Only yesterday's receipts count; today's 50 € waits for tomorrow's report.
    expect(adminReport.money).toMatchObject({ receiptsCents: 12000, reversalsCents: 0, netCents: 12000, currency: 'EUR' });
    expect(adminReport.money).toMatchObject({ overdueCents: 0, overdueInvoices: 0 });
    expect(adminReport.actions.map((a: any) => a.key)).not.toContain('overdue_balances');
    // The notification carries counts, not amounts.
    const note = (await manager.get('/v1/notifications')).body.find((n: any) => n.eventType === 'morning_report');
    expect(note.subject).toBe('Raporti i mëngjesit, 08.01.2027');
    expect(note.body).not.toMatch(/€|EUR|120/);
    expect((await manager.get('/v1/morning-report/history')).body).toEqual([{ day: FRIDAY }]);

    // Finance is not a default reader but can open the live report: money, no admissions.
    const fin = (await finance.get('/v1/morning-report')).body;
    expect(fin).toMatchObject({ stored: false, report: { admissions: null, staffing: null, money: { receiptsCents: 12000 } } });
    expect(fin.report.pending).toMatchObject({ teachingApprovals: null, leaveRequests: null, feedback: null });
    expect((await (await ctx.as('teacher@scantech.test')).get('/v1/morning-report')).status).toBe(403);
    expect((await manager.put('/v1/morning-report/settings', { enabled: true, time: '07:30', roles: ['org_admin'] })).status).toBe(403);
    expect((await admin.put('/v1/morning-report/settings', { enabled: true, time: '07:30', roles: ['org_admin', 'finance'] })).status).toBe(200);
    expect((await admin.get('/v1/morning-report/settings')).body).toMatchObject({ time: '07:30', roles: ['org_admin', 'finance'], canEdit: true });
  });
});
