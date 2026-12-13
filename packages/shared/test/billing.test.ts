import { describe, expect, it } from 'vitest';
import { enabledModules, exceededLimits, ILLUSTRATIVE_PLANS, moduleForPath, periodEnd, prorate } from '../src/billing';

describe('subscription rules (49)', () => {
  it('periods follow calendar months, clamped to the month end; upgrades are prorated by days left, rounded down', () => {
    expect(periodEnd('2027-02-03', 'monthly')).toBe('2027-03-02');
    expect(periodEnd('2027-01-31', 'monthly')).toBe('2027-02-27');
    expect(periodEnd('2027-03-03', 'annual')).toBe('2028-03-02');
    expect(prorate(4900, 17800, '2027-02-17', '2027-02-03', '2027-03-02')).toBe(6450);
    expect(prorate(4900, 14900, '2027-03-02', '2027-02-03', '2027-03-02')).toBe(357); // 10000 x 1 / 28 = 357.14
    expect(prorate(14900, 4900, '2027-02-17', '2027-02-03', '2027-03-02')).toBe(0);
  });

  it('modules: trials get everything, restricted and cancelled keep only the core; paths map to modules', () => {
    const pro = ILLUSTRATIVE_PLANS.find((p) => p.code === 'professional')!;
    expect(enabledModules('active', pro.modules, ['ai_assistant'])).toEqual(['ai_assistant', 'payroll', 'analytics']);
    expect(enabledModules('trialing', [], [])).toHaveLength(9);
    expect(enabledModules('restricted', pro.modules, ['ai_assistant'])).toEqual([]);
    expect(moduleForPath('/v1/analytics/branches.xlsx?fromMonth=2027-01')).toBe('analytics');
    expect(moduleForPath('/v1/pay-periods/2027-01/lock')).toBe('payroll');
    expect(moduleForPath('/v1/students')).toBeNull();
    expect(moduleForPath('/v1/assistantx')).toBeNull();
    expect(exceededLimits({ students: 120, staff: 3, campuses: 1, storageMb: 10, aiQueriesPerMonth: 0, whatsappPerMonth: 0 }, ILLUSTRATIVE_PLANS[0]!.limits)).toEqual(['students']);
    expect(ILLUSTRATIVE_PLANS.map((p) => p.monthlyCents)).toEqual([4900, 14900, 29900, 59900, null]);
  });
});
