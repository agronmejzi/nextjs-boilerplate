/**
 * Student wallet (requirement 41). REAL MONEY IS DISABLED: there is no verified payment partner and local
 * requirements (e-money, payment services, consumer and child protection) are not reviewed. A school can run the
 * wallet only in `sandbox` mode, where top-ups are simulated and every entry is marked as such.
 */
import { z } from 'zod';

/** Hard switch. Turning this on needs a verified provider adapter, legal review and a code change, not a setting. */
export const REAL_MONEY_ENABLED = false as const;

export const WALLET_MODES = ['off', 'sandbox'] as const;
export const WALLET_CATEGORIES = ['cafeteria', 'books', 'excursion', 'activity', 'other'] as const;
export type WalletCategory = (typeof WALLET_CATEGORIES)[number];

const uuid = z.string().uuid();
const cents = z.number().int().min(1).max(100_000);

export const WalletModeInput = z.object({ mode: z.enum(WALLET_MODES) });
export const TopUpInput = z.object({ amountCents: z.number().int().min(100).max(50_000), idempotencyKey: z.string().min(8).max(100) });
export const WalletLimitsInput = z.object({
  dailyLimitCents: z.number().int().min(0).max(100_000).nullable(),
  categoryLimits: z.partialRecord(z.enum(WALLET_CATEGORIES), z.number().int().min(0).max(100_000)).default({}),
  blockedCategories: z.array(z.enum(WALLET_CATEGORIES)).default([]),
  lowBalanceCents: z.number().int().min(0).max(100_000).default(500),
});
export const ChargeInput = z.object({
  studentId: uuid.optional(), credential: z.string().trim().min(1).max(200).optional(), source: z.enum(['qr', 'rfid', 'manual']).default('manual'),
  amountCents: cents, category: z.enum(WALLET_CATEGORIES), merchant: z.string().trim().min(1).max(80), idempotencyKey: z.string().min(8).max(100),
}).refine((v) => v.studentId || v.credential, 'studentId or credential required');
export const RefundInput = z.object({ amountCents: cents, reason: z.string().trim().min(3).max(300), idempotencyKey: z.string().min(8).max(100) });

export type WalletLimits = z.infer<typeof WalletLimitsInput>;

export interface ChargeCheck { ok: boolean; reason?: 'insufficient_balance' | 'daily_limit' | 'category_limit' | 'category_blocked' }
/** Pure decision for a purchase: balance, blocked category, daily budget and per-category daily limit. */
export function checkCharge(amount: number, balance: number, spentToday: number, spentTodayInCategory: number, category: WalletCategory, limits: WalletLimits): ChargeCheck {
  if (limits.blockedCategories.includes(category)) return { ok: false, reason: 'category_blocked' };
  if (amount > balance) return { ok: false, reason: 'insufficient_balance' };
  if (limits.dailyLimitCents !== null && spentToday + amount > limits.dailyLimitCents) return { ok: false, reason: 'daily_limit' };
  const cat = limits.categoryLimits[category];
  if (cat !== undefined && spentTodayInCategory + amount > cat) return { ok: false, reason: 'category_limit' };
  return { ok: true };
}

export interface WalletEntryView {
  id: string; kind: 'topup' | 'purchase' | 'refund'; amountCents: number; category: WalletCategory | null; merchant: string | null;
  reason: string | null; refundOf: string | null; simulated: boolean; at: string; refundedCents: number;
}
export interface WalletView {
  studentId: string; studentName: string; mode: 'off' | 'sandbox'; realMoneyEnabled: boolean; balanceCents: number; limits: WalletLimits; entries: WalletEntryView[];
}
export interface WalletOverview { mode: 'off' | 'sandbox'; realMoneyEnabled: boolean; students: { studentId: string; name: string; balanceCents: number; entries: number }[] }
export interface WalletReconciliation {
  day: string; partnerTopups: { count: number; cents: number }; ledger: Partial<Record<'topup' | 'purchase' | 'refund', { count: number; cents: number }>>;
  matched: boolean; unmatched: { id: string; amountCents: number; providerRef: string }[]; negativeBalances: { studentId: string; balanceCents: number }[]; heldCents: number; simulated: true;
}
