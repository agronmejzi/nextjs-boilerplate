/**
 * DEF-15: leave across December and January. Fixed fake clock (independent of today's date): the request is split per
 * year with correct balances, dates, working hours, approval and cancellation, and the history is kept.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Client, type Ctx } from './helpers';
import { splitByYear } from '../src/services/hr';

let ctx: Ctx;
// Thursday 10 December 2026, 09:00 in Prishtina.
beforeEach(async () => { ctx = await setup('2026-12-10T08:00:00Z'); });
afterEach(async () => { await ctx.close(); });

const days = (minutes: number) => Math.round((minutes / 360) * 100) / 100; // six-hour days in the seed
async function types(c: Client) {
  return Object.fromEntries(((await c.get('/v1/leave-types')).body as any[]).map((t) => [t.code, t.id])) as Record<string, string>;
}
async function balance(c: Client, userId: string, year: number) {
  return ((await c.get(`/v1/staff/${userId}/leave-balances?year=${year}`)).body as any[]).find((b) => b.code === 'annual');
}

describe('DEF-15 leave across the new year', () => {
  it('splits dates at each 31 December', () => {
    expect(splitByYear('2026-12-28', '2027-01-05')).toEqual([
      { startDate: '2026-12-28', endDate: '2026-12-31' }, { startDate: '2027-01-01', endDate: '2027-01-05' }]);
    expect(splitByYear('2027-03-01', '2027-03-05')).toEqual([{ startDate: '2027-03-01', endDate: '2027-03-05' }]);
    expect(splitByYear('2026-12-31', '2028-01-01')).toHaveLength(3);
  });

  it('accepts 28.12.2026–05.01.2027 as two linked parts with per-year balances, approval and cancellation', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const arben = ctx.ids.users.teacher!;
    const T = await types(teacher);
    for (const year of [2026, 2027]) {
      expect((await admin.post('/v1/leave-ledger', { userId: arben, leaveTypeId: T.annual, year, kind: 'entitlement', days: 20, note: `Annual ${year}` })).status).toBe(201);
    }
    const r = await teacher.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: '2026-12-28', endDate: '2027-01-05', reason: 'Fundviti' });
    expect(r.status).toBe(201);
    // Mon 28 – Thu 31 Dec = 4 working days; Fri 1 Jan + Mon 4 + Tue 5 Jan = 3 working days (weekend skipped).
    expect(r.body.parts.map((x: any) => [x.startDate, x.endDate, x.days])).toEqual([['2026-12-28', '2026-12-31', 4], ['2027-01-01', '2027-01-05', 3]]);
    expect(r.body.days).toBe(7);
    // Each year projects only its own part.
    expect(days((await balance(teacher, arben, 2026)).pendingMinutes)).toBe(4);
    expect(days((await balance(teacher, arben, 2027)).pendingMinutes)).toBe(3);
    // Approved per part; the ledger posts usage in the right year.
    for (const part of r.body.parts) {
      expect((await manager.post(`/v1/leave-requests/${part.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
    }
    expect(days((await balance(teacher, arben, 2026)).usedMinutes)).toBe(4);
    expect(days((await balance(teacher, arben, 2027)).usedMinutes)).toBe(3);
    expect(days((await balance(teacher, arben, 2027)).availableMinutes)).toBe(17);
    // Cancelling the January part restores only 2027; the December part and both histories remain.
    const cancel = await admin.post(`/v1/leave-requests/${r.body.parts[1].id}/cancel`, { note: 'Plans changed' });
    expect(cancel.status).toBe(200);
    expect(days((await balance(teacher, arben, 2027)).usedMinutes)).toBe(0);
    expect(days((await balance(teacher, arben, 2026)).usedMinutes)).toBe(4);
    const jan = (await admin.get(`/v1/leave-requests/${r.body.parts[1].id}`)).body;
    expect(jan.status).toBe('cancelled');
    expect(jan.events.map((e: any) => e.action)).toEqual(['submitted', 'approved', 'cancelled']);
    // An overlapping request is still refused across the boundary.
    expect((await teacher.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: '2026-12-30', endDate: '2026-12-30' })).body.error.code).toBe('overlapping_request');
  });

  it('refuses a cross-year request when one year has too little balance, naming that year', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const arben = ctx.ids.users.teacher!;
    const T = await types(teacher);
    await admin.post('/v1/leave-ledger', { userId: arben, leaveTypeId: T.annual, year: 2026, kind: 'entitlement', days: 20, note: '2026' });
    await admin.post('/v1/leave-ledger', { userId: arben, leaveTypeId: T.annual, year: 2027, kind: 'entitlement', days: 1, note: '2027' });
    const r = await teacher.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: '2026-12-28', endDate: '2027-01-05' });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'insufficient_balance', details: { year: 2027 } });
  });
});
