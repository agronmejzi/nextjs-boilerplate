import { z } from 'zod';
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

/**
 * Splits `totalCents` in proportion to `weights` so the parts add up exactly to the total
 * (largest remainder). Used to allocate overhead without creating or losing a cent.
 * All-zero weights allocate nothing (the whole amount is reported as unallocated).
 */
export function allocateProportional(totalCents: Cents, weights: number[]): Cents[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || totalCents === 0) return weights.map(() => 0);
  const sign = totalCents < 0 ? -1 : 1;
  const abs = Math.abs(totalCents);
  const exact = weights.map((w) => (abs * w) / sum);
  const parts = exact.map(Math.floor);
  let rest = abs - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of order) { if (rest <= 0) break; parts[i]! += 1; rest -= 1; }
  return parts.map((p) => p * sign);
}

/**
 * Accrual: an enrollment's fee is earned as its classes are delivered. `held` of `planned`
 * classes fall in the period. Nothing is earned for a course with no planned classes.
 */
export function recognizedCents(totalCents: Cents, held: number, planned: number): Cents {
  if (planned <= 0 || held <= 0) return 0;
  return Math.round((totalCents * Math.min(held, planned)) / planned);
}

/** Students needed to cover costs at the current earned revenue per student. null = cannot be computed (no revenue). */
export function breakEvenStudents(costCents: Cents, earnedPerStudentCents: number): number | null {
  if (earnedPerStudentCents <= 0) return null;
  return Math.ceil(costCents / earnedPerStudentCents);
}

export const COST_KINDS = ['material', 'other'] as const;
export const GroupCostInput = z.object({
  kind: z.enum(COST_KINDS),
  /** Signed: a negative entry corrects an earlier one (entries are never edited). */
  amountCents: z.number().int().refine((v) => v !== 0, 'Amount cannot be zero'),
  incurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().trim().min(3).max(300),
});
export const OverheadInput = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  /** null = the whole school; otherwise shared only by that campus's groups. */
  campusId: z.string().uuid().nullable(),
  amountCents: z.number().int().refine((v) => v !== 0, 'Amount cannot be zero'),
  note: z.string().trim().min(3).max(300),
});
export const RoomCostInput = z.object({ hourlyCostCents: z.number().int().min(0).max(1_000_000) });

export interface CourseProfitRow {
  groupId: string;
  groupName: string;
  programName: string;
  campusId: string;
  campusName: string;
  students: number;
  capacity: number;
  classesHeld: number;
  heldHours: number;
  billedCents: number;
  earnedCents: number;
  collectedCents: number;
  receivableCents: number;
  teachingCents: number;
  roomCents: number;
  materialCents: number;
  overheadCents: number;
  totalCostCents: number;
  estimatedProfitCents: number;
  marginBasisPoints: number | null;
  costPerStudentCents: number | null;
  breakEvenStudents: number | null;
  /** Ended class records not yet approved: their teaching cost is not included. */
  unapprovedClasses: number;
}
