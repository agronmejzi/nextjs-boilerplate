import { describe, expect, it } from 'vitest';
import {
  allocateProportional, breakEvenStudents, can, recognizedCents, divRoundHalfUp, grossEarningCents, invoiceOutstanding, parseMoneyToCents, payableMinutes, profitability, replaySession,
} from '../src';

const at = (hhmm: string) => new Date(`2027-01-08T${hhmm}:00Z`);

describe('teaching time', () => {
  it('17:00-20:00 with a 15-minute pause = 165 payable minutes', () => {
    const t = replaySession([
      { type: 'start', at: at('17:00') }, { type: 'pause', at: at('18:30') },
      { type: 'resume', at: at('18:45') }, { type: 'end', at: at('20:00') },
    ]);
    expect(payableMinutes(t)).toBe(165);
    expect(t.pausedSeconds).toBe(15 * 60);
  });
  it('rejects invalid transitions and never invents an end', () => {
    expect(() => replaySession([{ type: 'pause', at: at('17:00') }])).toThrow(/Invalid transition/);
    const open = replaySession([{ type: 'start', at: at('17:00') }]);
    expect(open.endedAt).toBeNull();
    expect(() => payableMinutes(open)).toThrow();
  });
});

describe('compensation (scenarios A and B)', () => {
  it('165 min at EUR 15 / 60 min = EUR 41.25', () => {
    expect(grossEarningCents(165, { basis: 'per_60_min', rateCents: 1500 })).toBe(4125);
  });
  it('4 x 165 + 240 minutes = 15 h = EUR 225', () => {
    const total = [165, 165, 165, 165, 240].reduce((a, m) => a + grossEarningCents(m, { basis: 'per_60_min', rateCents: 1500 }), 0);
    expect(total).toBe(22500);
  });
  it('90 min at EUR 12 / 45 min = EUR 24', () => {
    expect(grossEarningCents(90, { basis: 'per_45_min', rateCents: 1200 })).toBe(2400);
  });
  it('rounds half up once at the end', () => {
    expect(divRoundHalfUp(5, 2)).toBe(3);
    expect(divRoundHalfUp(7, 3)).toBe(2);
    expect(grossEarningCents(1, { basis: 'per_45_min', rateCents: 1000 })).toBe(22); // 22.2 cents
  });
});

describe('finance (scenario F)', () => {
  it('300 - 100 - 80 = 120; a 20 reversal restores 140', () => {
    expect(invoiceOutstanding(30000, [10000, 8000])).toBe(12000);
    expect(invoiceOutstanding(30000, [10000, 8000, -2000])).toBe(14000);
  });
  it('group profitability: 2000 earned, 1800 received, 950 costs', () => {
    expect(profitability({ earnedCents: 200000, receivedCents: 180000, costCents: 95000 })).toEqual({
      basis: 'accrual', receivableCents: 20000, estimatedProfitCents: 105000, marginBasisPoints: 5250,
    });
  });
  it('margin is undefined when revenue is zero', () => {
    expect(profitability({ earnedCents: 0, receivedCents: 0, costCents: 500 }).marginBasisPoints).toBeNull();
  });
  it('parses typed amounts without floating point', () => {
    expect(parseMoneyToCents('41,25')).toBe(4125);
    expect(parseMoneyToCents('0.1')).toBe(10);
    expect(() => parseMoneyToCents('1.234')).toThrow();
  });
});

describe('permissions', () => {
  it('teachers cannot read all compensation; finance can', () => {
    expect(can(['teacher'], 'compensation.read_all')).toBe(false);
    expect(can(['finance'], 'compensation.read_all')).toBe(true);
    expect(can(['guardian'], 'students.read')).toBe(false);
  });
});

describe('course profitability helpers (requirement 24)', () => {
  it('allocates overhead exactly, earns fees as classes are held, and computes break-even', () => {
    expect(allocateProportional(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
    expect(allocateProportional(10000, [3, 1]).reduce((a, b) => a + b, 0)).toBe(10000);
    expect(allocateProportional(-500, [1, 1])).toEqual([-250, -250]);
    expect(allocateProportional(1000, [0, 0])).toEqual([0, 0]);
    expect(recognizedCents(30000, 4, 12)).toBe(10000);
    expect(recognizedCents(30000, 0, 12)).toBe(0);
    expect(recognizedCents(30000, 3, 0)).toBe(0);
    expect(breakEvenStudents(95000, 20000)).toBe(5);
    expect(breakEvenStudents(95000, 0)).toBeNull();
  });
});
