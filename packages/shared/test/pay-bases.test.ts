import { describe, expect, it } from 'vitest';
import { applyRounding, classEarning, periodEarningCents } from '../src';

describe('pay bases (requirement 20)', () => {
  it('values a class with break and rounding policy, per student, and leaves period bases to the month', () => {
    expect(classEarning({ basis: 'per_60_min', rateCents: 1500 }, { payableMinutes: 165, pausedMinutes: 15, attendedStudents: 5 })).toEqual({ minutes: 165, amountCents: 4125 });
    expect(classEarning({ basis: 'per_60_min', rateCents: 1500, breakPaid: true }, { payableMinutes: 165, pausedMinutes: 15, attendedStudents: 5 })).toEqual({ minutes: 180, amountCents: 4500 });
    expect(classEarning({ basis: 'per_45_min', rateCents: 1200, rounding: 'down_15' }, { payableMinutes: 88, pausedMinutes: 0, attendedStudents: 0 }).minutes).toBe(75);
    expect(applyRounding(52, 'nearest_15')).toBe(45);
    expect(applyRounding(53, 'nearest_15')).toBe(60);
    expect(classEarning({ basis: 'per_eligible_student', rateCents: 300 }, { payableMinutes: 90, pausedMinutes: 0, attendedStudents: 7 }).amountCents).toBe(2100);
    expect(classEarning({ basis: 'per_month', rateCents: 80000 }, { payableMinutes: 90, pausedMinutes: 0, attendedStudents: 7 }).amountCents).toBe(0);
  });

  it('values period bases from the month', () => {
    const month = { approvedMinutes: 1320, teachingDays: 8, revenueCents: 180000, courseCompleted: false };
    expect(periodEarningCents({ basis: 'per_day', rateCents: 4000 }, month).amountCents).toBe(32000);
    expect(periodEarningCents({ basis: 'per_month', rateCents: 80000 }, month).amountCents).toBe(80000);
    // 22 h taught, 20 h included, 2 h overtime at EUR 18/h.
    expect(periodEarningCents({ basis: 'base_plus_overtime', rateCents: 60000, includedMinutes: 1200, overtimeRateCents: 1800 }, month))
      .toEqual({ quantity: 1320, amountCents: 63600, overtimeMinutes: 120 });
    expect(periodEarningCents({ basis: 'revenue_share', rateCents: 0, shareBasisPoints: 2500 }, month).amountCents).toBe(45000);
    expect(periodEarningCents({ basis: 'revenue_share', rateCents: 0, shareBasisPoints: 2500 }, { ...month, revenueCents: -2000 }).amountCents).toBe(0);
    expect(periodEarningCents({ basis: 'per_completed_course', rateCents: 20000 }, month).amountCents).toBe(0);
    expect(periodEarningCents({ basis: 'per_completed_course', rateCents: 20000 }, { ...month, courseCompleted: true }).amountCents).toBe(20000);
  });
});
