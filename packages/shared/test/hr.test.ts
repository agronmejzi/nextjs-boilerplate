import { describe, expect, it } from 'vitest';
import { computeBalance, leaveMinutes, minutesToDays, rankSubstitutes } from '../src/hr';

const SIX = { 1: 360, 2: 360, 3: 360, 4: 360, 5: 360 };

describe('leave arithmetic (scenario C)', () => {
  it('counts only scheduled minutes and skips weekends and closures', () => {
    expect(leaveMinutes({ startDate: '2027-03-01', endDate: '2027-03-07' }, SIX)).toBe(5 * 360);
    expect(leaveMinutes({ startDate: '2027-03-01', endDate: '2027-03-07' }, SIX, new Set(['2027-03-03']))).toBe(4 * 360);
    expect(leaveMinutes({ startDate: '2027-03-06', endDate: '2027-03-07' }, SIX)).toBe(0);
  });
  it('a two-hour request on a six-hour day is two hours, capped by the day', () => {
    expect(leaveMinutes({ startDate: '2027-03-15', endDate: '2027-03-15', startTime: '10:00', endTime: '12:00' }, SIX)).toBe(120);
    expect(leaveMinutes({ startDate: '2027-03-15', endDate: '2027-03-15', startTime: '08:00', endTime: '17:00' }, SIX)).toBe(360);
    expect(minutesToDays(120, 360)).toBe(0.33);
  });
  it('20 + 4 - 10 = 14; pending 5 projects 9; reversal restores', () => {
    const d = (n: number) => n * 360;
    const rows = [{ kind: 'entitlement', minutes: d(20) }, { kind: 'carryover', minutes: d(4) }, { kind: 'used', minutes: -d(10) }];
    expect(computeBalance(rows, d(5))).toMatchObject({ availableMinutes: d(14), projectedMinutes: d(9), usedMinutes: d(10) });
    const approved = [...rows, { kind: 'used', minutes: -d(5) }];
    expect(computeBalance(approved, 0).availableMinutes).toBe(d(9));
    expect(computeBalance([...approved, { kind: 'reversal', minutes: d(5) }], 0).availableMinutes).toBe(d(14));
  });
});

describe('substitute ranking (scenario D)', () => {
  it('drops busy teachers and prefers qualified, no travel, lighter week, lower cost', () => {
    const base = { busy: false, campusTravel: false, weekMinutes: 600, costCents: 2000 };
    const ranked = rankSubstitutes([
      { teacherId: 'busy', qualified: true, ...base, busy: true },
      { teacherId: 'unqualified', qualified: false, ...base },
      { teacherId: 'travel', qualified: true, ...base, campusTravel: true },
      { teacherId: 'heavy', qualified: true, ...base, weekMinutes: 1200 },
      { teacherId: 'best', qualified: true, ...base },
      { teacherId: 'costly', qualified: true, ...base, costCents: 3000 },
    ]);
    expect(ranked.map((c) => c.teacherId)).toEqual(['best', 'costly', 'heavy', 'travel', 'unqualified']);
  });
});
