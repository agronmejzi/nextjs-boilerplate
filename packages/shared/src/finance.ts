import type { Cents } from './money';

/** Outstanding balance of one invoice given signed allocations (reversals are negative). */
export function invoiceOutstanding(totalCents: Cents, allocationCents: Cents[]): Cents {
  const paid = allocationCents.reduce((a, b) => a + b, 0);
  return totalCents - paid;
}

export interface ProfitabilityInput {
  /** Earned income (accrual basis) for the period. */
  earnedCents: Cents;
  /** Cash actually received against that earned income. */
  receivedCents: Cents;
  /** Direct + allocated costs (teaching, room, materials, overhead). */
  costCents: Cents;
}

export interface ProfitabilityResult {
  basis: 'accrual';
  receivableCents: Cents;
  estimatedProfitCents: Cents;
  /** Margin in basis points (5250 = 52.50%). null = undefined because revenue is zero. */
  marginBasisPoints: number | null;
}

/**
 * Requirement 24 / scenario F. Accrual basis: profit = earned - costs.
 * Receivable = earned - received. Margin is undefined when earned revenue is 0.
 */
export function profitability(input: ProfitabilityInput): ProfitabilityResult {
  const receivableCents = input.earnedCents - input.receivedCents;
  const estimatedProfitCents = input.earnedCents - input.costCents;
  const marginBasisPoints =
    input.earnedCents === 0 ? null : Math.round((estimatedProfitCents * 10000) / input.earnedCents);
  return { basis: 'accrual', receivableCents, estimatedProfitCents, marginBasisPoints };
}
