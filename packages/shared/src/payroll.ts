/**
 * Teacher pay periods, statements and payments (requirements 20, 21, 22).
 *
 * Approval fixes a gross earning; locking a month snapshots each teacher's
 * statement; payment (disbursement) is recorded separately and never changes
 * the approved amount. Tax and other deductions are not calculated: finance
 * enters the amount withheld on each payment so gross and take-home stay apart.
 */
import { z } from 'zod';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const monthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

export const BulkApproveInput = z.object({
  sessionIds: z.array(uuid).min(1).max(200),
});
export type BulkApproveInput = z.infer<typeof BulkApproveInput>;

export const LockPeriodInput = z.object({
  /** Locking with records still waiting for review needs an explicit acknowledgement and a note. */
  acknowledgeUnreviewed: z.boolean().default(false),
  note: z.string().trim().max(500).optional(),
});
export type LockPeriodInput = z.infer<typeof LockPeriodInput>;

export const PayAdjustmentInput = z.object({
  teacherId: uuid,
  /** Open month the adjustment is posted to. */
  payMonth: monthString,
  /** Locked month being corrected, if any. */
  relatesToMonth: monthString.optional(),
  teachingSessionId: uuid.optional(),
  amountCents: z.number().int().refine((n) => n !== 0, 'Amount cannot be zero'),
  minutes: z.number().int().default(0),
  reason: z.string().trim().min(5).max(500),
});
export type PayAdjustmentInput = z.infer<typeof PayAdjustmentInput>;

export const DISBURSEMENT_METHODS = ['bank_transfer', 'cash', 'other'] as const;

export const DisbursementInput = z.object({
  teacherId: uuid,
  month: monthString,
  grossCents: z.number().int().positive(),
  withheldCents: z.number().int().min(0).default(0),
  paidOn: isoDate,
  method: z.enum(DISBURSEMENT_METHODS),
  reference: z.string().trim().max(120).optional(),
  idempotencyKey: z.string().min(8).max(100),
}).refine((d) => d.withheldCents <= d.grossCents, { message: 'Withheld amount cannot exceed gross', path: ['withheldCents'] });
export type DisbursementInput = z.infer<typeof DisbursementInput>;

export const DisbursementReversalInput = z.object({ reason: z.string().trim().min(5).max(500) });

export const CorrectionRequestInput = z.object({
  month: monthString,
  teachingSessionId: uuid.optional(),
  message: z.string().trim().min(5).max(2000),
});
export type CorrectionRequestInput = z.infer<typeof CorrectionRequestInput>;

export const ResolveCorrectionInput = z.object({
  status: z.enum(['resolved', 'declined']),
  resolution: z.string().trim().min(3).max(2000),
});
export type ResolveCorrectionInput = z.infer<typeof ResolveCorrectionInput>;

/** 'YYYY-MM' -> first and last calendar day. */
export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

export function monthOf(isoDay: string): string {
  return isoDay.slice(0, 7);
}

export interface PayMonthFigures {
  month: string;
  locked: boolean;
  plannedMinutes: number;
  deliveredMinutes: number;
  approvedMinutes: number;
  pendingMinutes: number;
  disputedMinutes: number;
  overtimeMinutes: number;
  approvedCents: number;
  adjustmentsCents: number;
  /** Approved + adjustments + pending records valued at the current rate (an estimate). */
  expectedCents: number;
  grossCents: number;
  paidGrossCents: number;
  withheldCents: number;
  paidNetCents: number;
  outstandingCents: number;
}

/** Outstanding gross: what was approved (plus adjustments) and not yet paid. */
export function outstanding(grossCents: number, paidGrossCents: number): number {
  return grossCents - paidGrossCents;
}
