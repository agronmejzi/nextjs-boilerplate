/**
 * Money is always an integer number of minor units (cents for EUR).
 * Never use floating point for stored or summed amounts.
 */
export type Cents = number;

export function assertCents(value: number, label = 'amount'): Cents {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be an integer number of minor units, got ${value}`);
  }
  return value;
}

/**
 * Divide a non-negative integer numerator by a positive integer denominator
 * and round half up. Used once, at the end of a calculation, so intermediate
 * values are never rounded.
 */
export function divRoundHalfUp(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new Error('divRoundHalfUp requires safe integers and a positive denominator');
  }
  const sign = numerator < 0 ? -1 : 1;
  const n = Math.abs(numerator);
  const q = Math.floor(n / denominator);
  const r = n - q * denominator;
  return sign * (r * 2 >= denominator ? q + 1 : q);
}

export function formatMoney(cents: Cents, currency = 'EUR', locale = 'sq-AL'): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);
}

/** Parse a user-typed decimal amount such as "41.25" or "41,25" into cents without float math. */
export function parseMoneyToCents(input: string): Cents {
  const s = input.trim().replace(',', '.');
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`Invalid amount: ${input}`);
  const whole = Number(m[2]);
  const frac = Number((m[3] ?? '').padEnd(2, '0'));
  const cents = whole * 100 + frac;
  return m[1] ? -cents : cents;
}
