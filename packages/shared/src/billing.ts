/**
 * Subscription plans and add-ons (requirement 49). The catalog below is ILLUSTRATIVE: the spec gives example monthly
 * prices only, and commercial pricing is never active until the platform owner approves it. Invoices issued while a
 * price is illustrative are marked as such and are never payable or charged.
 */
import { patchOf } from './zod-compat';
import { z } from 'zod';

/** Optional modules. Everything else is the core and is never switched off by billing. */
export const MODULES = ['ai_assistant', 'whatsapp', 'transport', 'payroll', 'site_builder', 'branded_app', 'careers', 'analytics', 'rfid'] as const;
export type ModuleCode = (typeof MODULES)[number];

/** API path prefixes that belong to a module; requests outside an entitled module get 403 module_not_enabled. */
export const MODULE_PATHS: { prefix: string; module: ModuleCode }[] = [
  { prefix: '/v1/assistant', module: 'ai_assistant' },
  { prefix: '/v1/pay-periods', module: 'payroll' },
  { prefix: '/v1/pay-adjustments', module: 'payroll' },
  { prefix: '/v1/pay-disbursements', module: 'payroll' },
  { prefix: '/v1/analytics', module: 'analytics' },
  { prefix: '/v1/transport', module: 'transport' },
  { prefix: '/v1/careers', module: 'careers' },
  { prefix: '/v1/site', module: 'site_builder' },
];
export function moduleForPath(url: string): ModuleCode | null {
  const path = url.split('?')[0]!;
  return MODULE_PATHS.find((m) => path === m.prefix || path.startsWith(`${m.prefix}/`) || path.startsWith(`${m.prefix}.`))?.module ?? null;
}

export const LIMIT_KEYS = ['students', 'staff', 'campuses', 'storageMb', 'aiQueriesPerMonth', 'whatsappPerMonth'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
/** null = no limit. */
export type PlanLimits = Record<LimitKey, number | null>;

export const PRICING_STATUSES = ['illustrative', 'approved'] as const;
export type PricingStatus = (typeof PRICING_STATUSES)[number];
export const INTERVALS = ['monthly', 'annual'] as const;
export type BillingInterval = (typeof INTERVALS)[number];

export interface CatalogPlan {
  code: string;
  name: string;
  /** null = by quotation. */
  monthlyCents: number | null;
  annualCents: number | null;
  limits: PlanLimits;
  modules: ModuleCode[];
  trialDays: number;
  position: number;
}
export interface CatalogAddon { code: ModuleCode; monthlyCents: number | null; annualCents: number | null }

const L = (students: number | null, staff: number | null, campuses: number | null, storageMb: number | null, ai: number | null, wa: number | null): PlanLimits =>
  ({ students, staff, campuses, storageMb, aiQueriesPerMonth: ai, whatsappPerMonth: wa });

/** Illustrative catalog from the spec (monthly EUR 49 / 149 / 299 / 599 / by quotation). Annual = 10 months. Limits and add-on prices are placeholders for the owner to edit. */
export const ILLUSTRATIVE_PLANS: CatalogPlan[] = [
  { code: 'starter', name: 'Starter', monthlyCents: 4900, annualCents: 49000, limits: L(100, 10, 1, 2048, 100, 0), modules: [], trialDays: 30, position: 1 },
  { code: 'professional', name: 'Professional', monthlyCents: 14900, annualCents: 149000, limits: L(400, 40, 2, 10240, 500, 500), modules: ['payroll', 'analytics'], trialDays: 30, position: 2 },
  { code: 'business', name: 'Business', monthlyCents: 29900, annualCents: 299000, limits: L(1500, 150, 5, 51200, 2000, 2000), modules: ['payroll', 'analytics', 'ai_assistant', 'careers', 'whatsapp'], trialDays: 30, position: 3 },
  { code: 'enterprise', name: 'Enterprise', monthlyCents: 59900, annualCents: 599000, limits: L(5000, 500, 20, 204800, 10000, 10000), modules: ['payroll', 'analytics', 'ai_assistant', 'careers', 'whatsapp', 'site_builder', 'transport'], trialDays: 30, position: 4 },
  { code: 'university', name: 'University', monthlyCents: null, annualCents: null, limits: L(null, null, null, null, null, null), modules: [...MODULES], trialDays: 30, position: 5 },
];
export const ILLUSTRATIVE_ADDONS: CatalogAddon[] = [
  { code: 'ai_assistant', monthlyCents: 2900, annualCents: 29000 },
  { code: 'whatsapp', monthlyCents: 1900, annualCents: 19000 },
  { code: 'transport', monthlyCents: 3900, annualCents: 39000 },
  { code: 'payroll', monthlyCents: 3900, annualCents: 39000 },
  { code: 'site_builder', monthlyCents: 1900, annualCents: 19000 },
  { code: 'branded_app', monthlyCents: 9900, annualCents: 99000 },
  { code: 'careers', monthlyCents: 1900, annualCents: 19000 },
  { code: 'analytics', monthlyCents: 2900, annualCents: 29000 },
  { code: 'rfid', monthlyCents: 4900, annualCents: 49000 },
];

export const SUBSCRIPTION_STATUSES = ['pilot', 'trialing', 'active', 'past_due', 'restricted', 'cancelled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * Which modules are on. Trials include every module so a school can try everything; restricted (unpaid after the
 * grace period) and cancelled subscriptions keep only the core, so the school's records stay reachable.
 */
export function enabledModules(status: SubscriptionStatus, planModules: readonly string[], addons: readonly string[]): ModuleCode[] {
  if (status === 'trialing') return [...MODULES];
  if (status === 'restricted' || status === 'cancelled') return [];
  const on = new Set([...planModules, ...addons]);
  return MODULES.filter((m) => on.has(m));
}

const DAY = 86_400_000;
const d = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => isoDay(d(iso) + n * DAY);
/** Last day of a billing period that starts on `start` (calendar months, clamped to month end). */
export function periodEnd(start: string, interval: BillingInterval): string {
  const [y, m, day] = start.split('-').map(Number) as [number, number, number];
  const months = interval === 'annual' ? 12 : 1;
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastOfTarget = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return addDays(isoDay(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, lastOfTarget))), -1);
}
export const daysBetween = (from: string, to: string) => Math.round((d(to) - d(from)) / DAY);

/**
 * Upgrade in the middle of a period: charge the price difference for the days left, including today.
 * Rounded down to the cent (in the school's favour). Downgrades are never prorated: they take effect at period end.
 */
export function prorate(oldCents: number, newCents: number, today: string, start: string, end: string): number {
  const total = daysBetween(start, end) + 1;
  const left = Math.max(0, daysBetween(today, end) + 1);
  if (newCents <= oldCents || total <= 0) return 0;
  return Math.floor(((newCents - oldCents) * left) / total);
}

export interface Usage { students: number; staff: number; campuses: number; storageMb: number; aiQueriesPerMonth: number; whatsappPerMonth: number }
/** Limits the usage exceeds (for refusing a downgrade or warning). */
export function exceededLimits(usage: Usage, limits: PlanLimits): LimitKey[] {
  return LIMIT_KEYS.filter((k) => limits[k] !== null && usage[k] > (limits[k] as number));
}

const cents = z.number().int().min(0).max(100_000_000).nullable();
const limitsSchema = z.object(Object.fromEntries(LIMIT_KEYS.map((k) => [k, z.number().int().min(0).max(10_000_000).nullable()])) as Record<LimitKey, z.ZodNullable<z.ZodNumber>>);

export const PlanInput = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  name: z.string().trim().min(1).max(80),
  monthlyCents: cents,
  annualCents: cents,
  limits: limitsSchema,
  modules: z.array(z.enum(MODULES)).max(MODULES.length),
  trialDays: z.number().int().min(0).max(180),
  position: z.number().int().min(0).max(100).default(50),
  active: z.boolean().default(true),
});
export const PlanPatch = patchOf(PlanInput.omit({ code: true }));
export const AddonPatch = z.object({ monthlyCents: cents.optional(), annualCents: cents.optional(), active: z.boolean().optional() });
/** The owner types the confirmation so commercial pricing is never switched on by a stray click. */
export const PricingApprovalInput = z.object({ confirm: z.literal('APPROVE PRICING'), note: z.string().trim().max(500).optional() });

export const SubscriptionChangeInput = z.object({
  planCode: z.string().min(1).max(32),
  interval: z.enum(INTERVALS),
  addons: z.array(z.enum(MODULES)).max(MODULES.length).default([]),
  /** Upgrades may apply now (prorated); downgrades always apply at the end of the period. */
  when: z.enum(['now', 'period_end']).default('now'),
  graceDays: z.number().int().min(0).max(60).optional(),
  requestId: z.string().uuid().optional(),
});
export const SubscriptionRequestInput = z.object({
  planCode: z.string().min(1).max(32),
  interval: z.enum(INTERVALS),
  addons: z.array(z.enum(MODULES)).max(MODULES.length).default([]),
  note: z.string().trim().max(1000).optional(),
});
export const TrialExtensionInput = z.object({ days: z.number().int().min(1).max(90), reason: z.string().trim().min(3).max(500) });
export const CancelSubscriptionInput = z.object({ atPeriodEnd: z.boolean().default(true), reason: z.string().trim().min(3).max(500) });
export const SandboxPaymentInput = z.object({ reference: z.string().trim().min(1).max(120) });
export const DeclineRequestInput = z.object({ reason: z.string().trim().min(3).max(500) });

export type PlanInputT = z.infer<typeof PlanInput>;
export type SubscriptionChangeInputT = z.infer<typeof SubscriptionChangeInput>;
export type SubscriptionRequestInputT = z.infer<typeof SubscriptionRequestInput>;

export interface PlanView extends CatalogPlan { pricingStatus: PricingStatus; approvedAt: string | null; active: boolean }
export interface AddonView extends CatalogAddon { pricingStatus: PricingStatus; approvedAt: string | null; active: boolean }
export interface InvoiceLine { description: string; module?: ModuleCode; amountCents: number }
export interface SubscriptionInvoiceView {
  id: string; number: string; periodStart: string; periodEnd: string; issuedOn: string; dueOn: string;
  lines: InvoiceLine[]; totalCents: number; currency: string;
  /** illustrative: issued while pricing was not approved, never payable. */
  status: 'illustrative' | 'open' | 'paid' | 'void'; paidAt: string | null; paymentReference: string | null;
}
export interface SubscriptionView {
  orgId: string; status: SubscriptionStatus; planCode: string; planName: string; interval: BillingInterval;
  addons: ModuleCode[]; modules: ModuleCode[]; trialEndsOn: string | null; currentPeriodStart: string | null; currentPeriodEnd: string | null;
  graceDays: number; cancelAtPeriodEnd: boolean; priceCents: number | null; illustrative: boolean;
  scheduledChange: { planCode: string; interval: BillingInterval; addons: ModuleCode[]; effectiveOn: string } | null;
  restrictedSince: string | null; pastDueSince: string | null;
}
export interface ChangeRequestView {
  id: string; planCode: string; interval: BillingInterval; addons: ModuleCode[]; note: string | null;
  status: 'open' | 'applied' | 'declined' | 'withdrawn'; decisionReason: string | null; requestedBy: string | null; createdAt: string;
}
