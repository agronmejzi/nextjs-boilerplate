import { describe, expect, it } from 'vitest';
import { REAL_MONEY_ENABLED, WalletLimitsInput, checkCharge } from '../src/wallet';

const limits = WalletLimitsInput.parse({ dailyLimitCents: 600, categoryLimits: { cafeteria: 400 }, blockedCategories: ['excursion'] });

describe('wallet charge decision', () => {
  it('checks blocked category, balance, daily and category limits in that order', () => {
    expect(checkCharge(100, 1000, 0, 0, 'excursion', limits)).toEqual({ ok: false, reason: 'category_blocked' });
    expect(checkCharge(1100, 1000, 0, 0, 'books', limits)).toEqual({ ok: false, reason: 'insufficient_balance' });
    expect(checkCharge(300, 1000, 350, 0, 'books', limits)).toEqual({ ok: false, reason: 'daily_limit' });
    expect(checkCharge(100, 1000, 350, 350, 'cafeteria', limits)).toEqual({ ok: false, reason: 'category_limit' });
    expect(checkCharge(250, 1000, 350, 0, 'books', limits)).toEqual({ ok: true });
    expect(checkCharge(1000, 1000, 0, 0, 'books', { ...limits, dailyLimitCents: null })).toEqual({ ok: true });
  });
  it('keeps real money off in code', () => {
    expect(REAL_MONEY_ENABLED).toBe(false);
  });
});
