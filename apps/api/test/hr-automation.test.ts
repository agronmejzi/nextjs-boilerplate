/** HR automation (requirement 31): reminders once, privacy of messages, monthly finance summary. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-25T06:00:00Z'); });
afterEach(async () => { await ctx.close(); });

describe('HR reminders', () => {
  it('contracts, probation, credentials, conflicts, lateness and the monthly summary: once each, no leave details', async () => {
    const { ids } = ctx;
    ctx.clock.set('2027-02-01T08:00:00Z');
    const admin = await ctx.as('admin@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');

    // Finance was late three days in a row (08:30 local against 08:00), recorded by HR from the door log.
    for (const d of ['2027-01-25', '2027-01-26', '2027-01-27']) {
      await admin.post(`/v1/staff/${ids.users.finance}/shift-events`, { kind: 'check_in', occurredAt: `${d}T07:30:00Z`, note: 'From the door log' });
      await admin.post(`/v1/staff/${ids.users.finance}/shift-events`, { kind: 'check_out', occurredAt: `${d}T15:00:00Z`, note: 'From the door log' });
    }
    await admin.post(`/v1/staff/${ids.users.teacher}/profile`, { staffType: 'teacher', department: 'Mësimdhënia', managerUserId: ids.users.manager, contractType: 'fixed_term', contractEnd: '2027-02-20', employmentStart: '2024-09-01' });
    await admin.post(`/v1/staff/${ids.users.teacher2}/profile`, { staffType: 'teacher', department: 'Mësimdhënia', managerUserId: ids.users.manager, contractType: 'permanent', probationEnd: '2027-02-10', employmentStart: '2026-11-01' });
    await admin.post(`/v1/staff/${ids.users.finance}/records`, { kind: 'credential', title: 'Licenca e kontabilistit', validUntil: '2027-02-25' });
    const types = Object.fromEntries(((await teacher.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id]));
    await teacher.post('/v1/leave-requests', { leaveTypeId: types.family, startDate: '2027-02-15', endDate: '2027-02-15', reason: 'Family wedding' });
    await teacher2.post('/v1/leave-requests', { leaveTypeId: types.family, startDate: '2027-02-15', endDate: '2027-02-16', reason: 'Moving house' });

    await ctx.tick();
    const list = (await admin.get('/v1/hr/reminders')).body as any[];
    const kinds = list.map((r) => r.kind).sort();
    for (const k of ['contract_expiring', 'probation_review', 'credential_expiring', 'leave_conflict', 'recurring_lateness', 'monthly_summary']) expect(kinds).toContain(k);
    const conflict = list.find((r) => r.kind === 'leave_conflict');
    expect(conflict.text).toContain('15.02.2027');
    ctx.clock.set('2027-02-01T10:00:00Z');
    await ctx.tick();
    expect(((await admin.get('/v1/hr/reminders')).body as any[]).length).toBe(list.length);

    const inbox = async (c: typeof admin) => ((await c.get('/v1/notifications')).body as any[]).filter((n) => n.eventType === 'hr_reminder');
    const adminNotes = await inbox(admin);
    expect(adminNotes.length).toBeGreaterThanOrEqual(6);
    const all = JSON.stringify(adminNotes);
    expect(all).not.toMatch(/Family|Moving|familjare|Arsye/);
    // The manager hears about their own team; the person concerned is not messaged by this channel.
    expect((await inbox(manager)).some((n) => n.body.includes('20.02.2027'))).toBe(true);
    expect((await inbox(teacher)).length).toBe(0);
    // Finance gets the summary notice only, and sees only summary reminders.
    const fin = await inbox(finance);
    expect(fin.length).toBe(1);
    expect(((await finance.get('/v1/hr/reminders')).body as any[]).map((r) => r.kind)).toEqual(['monthly_summary']);

    const sum = (await finance.get('/v1/hr/monthly-summary/2027-01')).body;
    const f = sum.rows.find((r: any) => r.userId === ids.users.finance);
    expect(f).toMatchObject({ lateDays: 3, shiftMinutes: 3 * 450 });
    const x = await ctx.app.inject({ method: 'GET', url: '/v1/hr/monthly-summary/2027-01/export.xlsx', headers: { authorization: `Bearer ${finance.token}` } });
    expect(x.statusCode).toBe(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    expect((await teacher.get('/v1/hr/monthly-summary/2027-01')).status).toBe(403);

    expect((await admin.post(`/v1/hr/reminders/${conflict.id}/done`, {})).status).toBe(200);
    expect(((await admin.get('/v1/hr/reminders?status=open')).body as any[]).some((r) => r.id === conflict.id)).toBe(false);
  });
});
