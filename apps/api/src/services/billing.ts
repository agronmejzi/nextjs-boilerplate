/**
 * Subscription plans, add-ons, entitlements, usage limits and platform invoices (requirement 49).
 *
 * Pricing rule: the catalog starts ILLUSTRATIVE (spec example prices). A subscription on an illustrative price gets
 * invoices with status `illustrative`: shown for planning, never payable, never chased. Only after the platform owner
 * approves a plan's (and each add-on's) pricing do new invoices become `open`. No card is ever charged: payments are
 * recorded by the owner as sandbox/manual entries with a reference.
 *
 * Billing days are UTC calendar days. Money is integer cents. Price snapshots are taken when a plan is chosen, so a
 * later catalog edit never changes a running subscription or an issued invoice.
 */
import type pg from 'pg';
import * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import type { Database } from '../db';
import { ApiError, badRequest, conflict, notFound } from '../errors';
import { enqueue, nextCounter } from './audit';

type Q = Pick<pg.ClientBase, 'query'>;

/** Inserts missing catalog rows (illustrative). Existing rows, and the owner's edits, are left alone. */
export async function ensureCatalog(db: Q): Promise<void> {
  for (const p of S.ILLUSTRATIVE_PLANS) {
    await db.query(
      `INSERT INTO billing_plans (code, name, monthly_cents, annual_cents, limits, modules, trial_days, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (code) DO NOTHING`,
      [p.code, p.name, p.monthlyCents, p.annualCents, JSON.stringify(p.limits), p.modules, p.trialDays, p.position],
    );
  }
  for (const a of S.ILLUSTRATIVE_ADDONS) {
    await db.query(`INSERT INTO billing_addons (code, monthly_cents, annual_cents) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING`,
      [a.code, a.monthlyCents, a.annualCents]);
  }
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const toPlan = (r: any): S.PlanView => ({
  code: r.code, name: r.name, monthlyCents: r.monthly_cents, annualCents: r.annual_cents, limits: r.limits, modules: r.modules,
  trialDays: r.trial_days, position: r.position, pricingStatus: r.pricing_status, approvedAt: iso(r.approved_at), active: r.active,
});
const toAddon = (r: any): S.AddonView => ({
  code: r.code, monthlyCents: r.monthly_cents, annualCents: r.annual_cents, pricingStatus: r.pricing_status, approvedAt: iso(r.approved_at), active: r.active,
});

export async function catalog(db: Db): Promise<{ plans: S.PlanView[]; addons: S.AddonView[] }> {
  return {
    plans: (await many(db, `SELECT * FROM billing_plans ORDER BY position, code`)).map(toPlan),
    addons: (await many(db, `SELECT * FROM billing_addons ORDER BY code`)).map(toAddon),
  };
}

async function platformAudit(db: Db, _actor: string, action: string, orgId: string | null, data: object) {
  await db.query(`SELECT platform_log($1, $2, $3)`, [action, orgId, JSON.stringify(data)]);
}
async function event(db: Db, orgId: string, type: string, actor: string | null, data: object, now: Date) {
  await db.query(`INSERT INTO subscription_events (org_id, type, actor_user_id, data, at) VALUES ($1, $2, $3, $4, $5)`, [orgId, type, actor, JSON.stringify(data), now]);
}

// ------------------------------------------------------------------ catalog (platform owner)

export async function createPlan(db: Db, actor: string, input: S.PlanInputT, now: Date): Promise<S.PlanView> {
  if (await maybeOne(db, `SELECT 1 FROM billing_plans WHERE code = $1`, [input.code])) throw conflict('plan_exists', 'A plan with this code exists');
  const r = await one(db,
    `INSERT INTO billing_plans (code, name, monthly_cents, annual_cents, limits, modules, trial_days, position, active, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [input.code, input.name, input.monthlyCents, input.annualCents, JSON.stringify(input.limits), input.modules, input.trialDays, input.position, input.active, now]);
  await platformAudit(db, actor, 'plan.created', null, { code: input.code });
  return toPlan(r);
}

/** Editing a price sends the plan back to illustrative: a new price needs a new approval. */
export async function updatePlan(db: Db, actor: string, code: string, patch: Partial<S.PlanInputT>, now: Date): Promise<S.PlanView> {
  const cur = await maybeOne(db, `SELECT * FROM billing_plans WHERE code = $1 FOR UPDATE`, [code]);
  if (!cur) throw notFound('Plan');
  const priceChanged = (patch.monthlyCents !== undefined && patch.monthlyCents !== cur.monthly_cents)
    || (patch.annualCents !== undefined && patch.annualCents !== cur.annual_cents);
  const r = await one(db,
    `UPDATE billing_plans SET name = coalesce($2, name), monthly_cents = CASE WHEN $3 THEN $4 ELSE monthly_cents END,
       annual_cents = CASE WHEN $5 THEN $6 ELSE annual_cents END, limits = coalesce($7, limits), modules = coalesce($8, modules),
       trial_days = coalesce($9, trial_days), position = coalesce($10, position), active = coalesce($11, active),
       pricing_status = CASE WHEN $12 THEN 'illustrative' ELSE pricing_status END,
       approved_by = CASE WHEN $12 THEN NULL ELSE approved_by END, approved_at = CASE WHEN $12 THEN NULL ELSE approved_at END,
       updated_at = $13
     WHERE code = $1 RETURNING *`,
    [code, patch.name ?? null, patch.monthlyCents !== undefined, patch.monthlyCents ?? null, patch.annualCents !== undefined, patch.annualCents ?? null,
      patch.limits ? JSON.stringify(patch.limits) : null, patch.modules ?? null, patch.trialDays ?? null, patch.position ?? null, patch.active ?? null, priceChanged, now]);
  await platformAudit(db, actor, 'plan.updated', null, { code, patch, priceChanged });
  return toPlan(r);
}

export async function updateAddon(db: Db, actor: string, code: string, patch: { monthlyCents?: number | null; annualCents?: number | null; active?: boolean }, now: Date): Promise<S.AddonView> {
  const cur = await maybeOne(db, `SELECT * FROM billing_addons WHERE code = $1 FOR UPDATE`, [code]);
  if (!cur) throw notFound('Add-on');
  const priceChanged = (patch.monthlyCents !== undefined && patch.monthlyCents !== cur.monthly_cents)
    || (patch.annualCents !== undefined && patch.annualCents !== cur.annual_cents);
  const r = await one(db,
    `UPDATE billing_addons SET monthly_cents = CASE WHEN $2 THEN $3 ELSE monthly_cents END, annual_cents = CASE WHEN $4 THEN $5 ELSE annual_cents END,
       active = coalesce($6, active), pricing_status = CASE WHEN $7 THEN 'illustrative' ELSE pricing_status END,
       approved_by = CASE WHEN $7 THEN NULL ELSE approved_by END, approved_at = CASE WHEN $7 THEN NULL ELSE approved_at END, updated_at = $8
     WHERE code = $1 RETURNING *`,
    [code, patch.monthlyCents !== undefined, patch.monthlyCents ?? null, patch.annualCents !== undefined, patch.annualCents ?? null, patch.active ?? null, priceChanged, now]);
  await platformAudit(db, actor, 'addon.updated', null, { code, patch, priceChanged });
  return toAddon(r);
}

/** The owner's explicit approval of commercial pricing (typed confirmation, audited). Running subscriptions keep their snapshot until changed. */
export async function approvePricing(db: Db, actor: string, kind: 'plan' | 'addon', code: string, note: string | undefined, now: Date) {
  const table = kind === 'plan' ? 'billing_plans' : 'billing_addons';
  const r = await maybeOne(db, `SELECT * FROM ${table} WHERE code = $1 FOR UPDATE`, [code]);
  if (!r) throw notFound(kind === 'plan' ? 'Plan' : 'Add-on');
  if (r.monthly_cents === null && r.annual_cents === null) throw conflict('by_quotation', 'A plan priced by quotation has no list price to approve');
  if (r.pricing_status === 'approved') throw conflict('already_approved', 'This pricing is already approved');
  await db.query(`UPDATE ${table} SET pricing_status = 'approved', approved_by = $2, approved_at = $3 WHERE code = $1`, [code, actor, now]);
  await platformAudit(db, actor, `${kind}.pricing_approved`, null, { code, monthlyCents: r.monthly_cents, annualCents: r.annual_cents, note: note ?? null });
}

// ------------------------------------------------------------------ subscription state

interface SubRow {
  org_id: string; plan_code: string; interval: S.BillingInterval; status: S.SubscriptionStatus; addons: S.ModuleCode[]; enabled_modules: S.ModuleCode[];
  price_cents: number | null; addon_prices: Record<string, number | null>; illustrative: boolean; trial_ends_on: string | null;
  current_period_start: string | null; current_period_end: string | null; grace_days: number; cancel_at_period_end: boolean;
  scheduled_change: { planCode: string; interval: S.BillingInterval; addons: S.ModuleCode[]; effectiveOn: string } | null;
  past_due_since: string | null; restricted_since: string | null;
}

async function loadSub(db: Db, lock = false): Promise<SubRow | null> {
  return maybeOne<SubRow>(db, `SELECT org_id, plan_code, interval, status, addons, enabled_modules, price_cents, addon_prices, illustrative,
      to_char(trial_ends_on, 'YYYY-MM-DD') AS trial_ends_on, to_char(current_period_start, 'YYYY-MM-DD') AS current_period_start,
      to_char(current_period_end, 'YYYY-MM-DD') AS current_period_end, grace_days, cancel_at_period_end, scheduled_change,
      to_char(past_due_since, 'YYYY-MM-DD') AS past_due_since, to_char(restricted_since, 'YYYY-MM-DD') AS restricted_since
    FROM subscriptions WHERE org_id = current_setting('app.org_id')::uuid ${lock ? 'FOR UPDATE' : ''}`);
}

async function planRow(db: Db, code: string) {
  const p = await maybeOne(db, `SELECT * FROM billing_plans WHERE code = $1`, [code]);
  if (!p) throw badRequest('unknown_plan', 'Unknown plan');
  return p;
}

/** Price snapshot for a plan, interval and add-ons (add-ons already in the plan cost nothing extra). */
async function priceFor(db: Db, planCode: string, interval: S.BillingInterval, addons: readonly string[]) {
  const p = await planRow(db, planCode);
  const base = interval === 'annual' ? p.annual_cents : p.monthly_cents;
  const extra = addons.filter((a) => !(p.modules as string[]).includes(a));
  const rows = extra.length ? await many(db, `SELECT * FROM billing_addons WHERE code = ANY($1)`, [extra]) : [];
  if (rows.length !== extra.length) throw badRequest('unknown_addon', 'Unknown add-on');
  const addonPrices: Record<string, number | null> = {};
  for (const a of rows) addonPrices[a.code] = interval === 'annual' ? a.annual_cents : a.monthly_cents;
  const illustrative = p.pricing_status !== 'approved' || rows.some((a) => a.pricing_status !== 'approved');
  return { plan: p, priceCents: base as number | null, addonPrices, illustrative, addons: [...new Set(addons)] as S.ModuleCode[] };
}

async function writeModules(db: Db, s: Pick<SubRow, 'status' | 'plan_code' | 'addons'>) {
  const p = await planRow(db, s.plan_code);
  const modules = S.enabledModules(s.status, p.modules, s.addons);
  await db.query(`UPDATE subscriptions SET enabled_modules = $1 WHERE org_id = current_setting('app.org_id')::uuid`, [modules]);
  return modules;
}

/** A new school starts with a trial of the chosen plan (every module on during the trial). */
export async function startTrial(db: Db, orgId: string, actor: string | null, planCode: string, now: Date): Promise<void> {
  const today = S.isoDay(now.getTime());
  const priced = await priceFor(db, planCode, 'monthly', []);
  const trialEnds = S.addDays(today, priced.plan.trial_days);
  await db.query(
    `INSERT INTO subscriptions (org_id, plan_code, interval, status, addons, price_cents, addon_prices, illustrative, trial_ends_on, created_at, updated_at)
     VALUES ($1, $2, 'monthly', 'trialing', '{}', $3, '{}', $4, $5, $6, $6)`,
    [orgId, planCode, priced.priceCents, priced.illustrative, trialEnds, now]);
  await writeModules(db, { status: 'trialing', plan_code: planCode, addons: [] });
  await event(db, orgId, 'trial_started', actor, { planCode, trialEndsOn: trialEnds }, now);
}

/** Pilot schools: all chosen modules, no invoices. */
export async function startPilot(db: Q, orgId: string, planCode: string, addons: string[], now: Date): Promise<void> {
  const p = (await db.query(`SELECT modules FROM billing_plans WHERE code = $1`, [planCode])).rows[0];
  await db.query(
    `INSERT INTO subscriptions (org_id, plan_code, interval, status, addons, enabled_modules, price_cents, illustrative, created_at, updated_at)
     VALUES ($1, $2, 'monthly', 'pilot', $3, $4, 0, true, $5, $5)`,
    [orgId, planCode, addons, S.enabledModules('pilot', p.modules, addons), now]);
}

async function issueInvoice(db: Db, orgId: string, s: Pick<SubRow, 'plan_code' | 'interval' | 'price_cents' | 'addon_prices' | 'illustrative'>,
  start: string, end: string, now: Date, kind: 'period' | 'proration' = 'period', lines?: S.InvoiceLine[]) {
  const exists = await maybeOne(db, `SELECT id FROM subscription_invoices WHERE kind = $1 AND period_start = $2 AND period_end = $3`, [kind, start, end]);
  if (exists) return exists.id as string; // idempotent: a retry or a second worker never issues twice
  const plan = await planRow(db, s.plan_code);
  const ls: S.InvoiceLine[] = lines ?? [
    { description: `${plan.name} (${s.interval})`, amountCents: s.price_cents ?? 0 },
    ...Object.entries(s.addon_prices).map(([code, c]) => ({ description: `Add-on ${code}`, module: code as S.ModuleCode, amountCents: c ?? 0 })),
  ];
  const total = ls.reduce((a, l) => a + l.amountCents, 0);
  const org = await one(db, `SELECT code, currency FROM organizations WHERE id = $1`, [orgId]);
  const n = await nextCounter(db, orgId, 'subscription_invoice');
  const today = S.isoDay(now.getTime());
  const status = s.illustrative || s.price_cents === null ? 'illustrative' : total === 0 ? 'paid' : 'open';
  const r = await one(db,
    `INSERT INTO subscription_invoices (org_id, number, period_start, period_end, issued_on, due_on, lines, total_cents, currency, status, kind, paid_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, number`,
    [orgId, `SUB-${org.code}-${String(n).padStart(5, '0')}`, start, end, today, S.addDays(today, 14), JSON.stringify(ls), total, org.currency, status, kind,
      status === 'paid' ? now : null, now]);
  await event(db, orgId, 'invoice_issued', null, { number: r.number, totalCents: total, status }, now);
  await notifyAdmins(db, orgId, 'subscription_invoice', `subscription_invoice:${r.id}`, { title: r.number, amountCents: total, reason: status }, now);
  return r.id as string;
}

async function notifyAdmins(db: Db, orgId: string, type: string, key: string, payload: Record<string, unknown>, _now: Date) {
  const admins = await many(db, `SELECT DISTINCT user_id FROM memberships WHERE org_id = $1 AND role = 'org_admin' AND status = 'active'`, [orgId]);
  for (const a of admins) await enqueue(db, orgId, type, `${key}:${a.user_id}`, { ...payload, recipientUserId: a.user_id });
}

/**
 * Applies a plan change. Upgrades (higher price) apply now with a prorated invoice for the rest of the period;
 * anything else is scheduled for the period end and refused if current usage exceeds the new plan's limits.
 */
export async function changeSubscription(db: Db, orgId: string, actor: string, input: S.SubscriptionChangeInputT, now: Date) {
  const s = await loadSub(db, true);
  if (!s) throw notFound('Subscription');
  const today = S.isoDay(now.getTime());
  const priced = await priceFor(db, input.planCode, input.interval, input.addons);
  if (!priced.plan.active) throw conflict('plan_inactive', 'This plan is not offered any more');
  const usage = await currentUsage(db, now);
  const over = S.exceededLimits(usage, priced.plan.limits);
  if (over.length) throw conflict('usage_exceeds_plan', 'Current usage is above the limits of the new plan', { limits: over });
  const oldTotal = (s.price_cents ?? 0) + Object.values(s.addon_prices).reduce((a: number, c) => a + (c ?? 0), 0);
  const newTotal = (priced.priceCents ?? 0) + Object.values(priced.addonPrices).reduce((a: number, c) => a + (c ?? 0), 0);
  const inPeriod = s.status !== 'trialing' && s.status !== 'pilot' && s.current_period_start && s.current_period_end;
  const sameInterval = input.interval === s.interval;
  const immediate = !inPeriod || (input.when === 'now' && sameInterval && newTotal >= oldTotal);
  if (input.graceDays !== undefined) await db.query(`UPDATE subscriptions SET grace_days = $1 WHERE org_id = $2`, [input.graceDays, orgId]);
  if (!immediate) {
    const change = { planCode: input.planCode, interval: input.interval, addons: priced.addons, effectiveOn: S.addDays(s.current_period_end!, 1) };
    await db.query(`UPDATE subscriptions SET scheduled_change = $1, updated_at = $2 WHERE org_id = $3`, [JSON.stringify(change), now, orgId]);
    await event(db, orgId, 'change_scheduled', actor, change, now);
  } else {
    await db.query(
      `UPDATE subscriptions SET plan_code = $1, interval = $2, addons = $3, price_cents = $4, addon_prices = $5, illustrative = $6,
         scheduled_change = NULL, cancel_at_period_end = false, updated_at = $7 WHERE org_id = $8`,
      [input.planCode, input.interval, priced.addons, priced.priceCents, JSON.stringify(priced.addonPrices), priced.illustrative, now, orgId]);
    if (s.status === 'cancelled') {
      // Re-subscribing starts a fresh period.
      const end = S.periodEnd(today, input.interval);
      await db.query(`UPDATE subscriptions SET status = 'active', current_period_start = $1, current_period_end = $2 WHERE org_id = $3`, [today, end, orgId]);
      await issueInvoice(db, orgId, { plan_code: input.planCode, interval: input.interval, price_cents: priced.priceCents, addon_prices: priced.addonPrices, illustrative: priced.illustrative }, today, end, now);
    } else if (inPeriod && newTotal > oldTotal) {
      const amount = S.prorate(oldTotal, newTotal, today, s.current_period_start!, s.current_period_end!);
      if (amount > 0) {
        await issueInvoice(db, orgId, { ...s, illustrative: priced.illustrative || s.illustrative, price_cents: amount }, today, s.current_period_end!, now, 'proration',
          [{ description: `Upgrade to ${priced.plan.name}, ${today} to ${s.current_period_end}`, amountCents: amount }]);
      }
    }
    const modules = await writeModules(db, { status: s.status === 'cancelled' ? 'active' : s.status, plan_code: input.planCode, addons: priced.addons });
    await event(db, orgId, 'plan_changed', actor, { from: s.plan_code, to: input.planCode, interval: input.interval, addons: priced.addons, modules }, now);
  }
  if (input.requestId) {
    const r = await db.query(`UPDATE subscription_change_requests SET status = 'applied', decided_by = $2, decided_at = $3 WHERE id = $1 AND status = 'open'`, [input.requestId, actor, now]);
    if (!r.rowCount) throw conflict('request_closed', 'This request is no longer open');
  }
  return { scheduled: !immediate };
}

export async function extendTrial(db: Db, orgId: string, actor: string, days: number, reason: string, now: Date) {
  const s = await loadSub(db, true);
  if (!s) throw notFound('Subscription');
  if (s.status !== 'trialing') throw conflict('not_trialing', 'Only a running trial can be extended');
  const until = S.addDays(s.trial_ends_on!, days);
  await db.query(`UPDATE subscriptions SET trial_ends_on = $1, updated_at = $2 WHERE org_id = $3`, [until, now, orgId]);
  await event(db, orgId, 'trial_extended', actor, { days, until, reason }, now);
}

export async function cancelSubscription(db: Db, orgId: string, actor: string, atPeriodEnd: boolean, reason: string, now: Date) {
  const s = await loadSub(db, true);
  if (!s) throw notFound('Subscription');
  if (s.status === 'cancelled') throw conflict('already_cancelled', 'Already cancelled');
  if (atPeriodEnd && s.current_period_end) {
    await db.query(`UPDATE subscriptions SET cancel_at_period_end = true, updated_at = $1 WHERE org_id = $2`, [now, orgId]);
  } else {
    await db.query(`UPDATE subscriptions SET status = 'cancelled', cancel_at_period_end = false, updated_at = $1 WHERE org_id = $2`, [now, orgId]);
    await writeModules(db, { ...s, status: 'cancelled' });
  }
  await event(db, orgId, atPeriodEnd ? 'cancel_scheduled' : 'cancelled', actor, { reason }, now);
}

/** Sandbox / manual payment recorded by the owner (bank transfer reference). Never charges a card. */
export async function recordPayment(db: Db, orgId: string, actor: string, invoiceId: string, reference: string, now: Date) {
  const inv = await maybeOne(db, `SELECT * FROM subscription_invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
  if (!inv) throw notFound('Invoice');
  if (inv.status === 'illustrative') throw conflict('illustrative_invoice', 'Illustrative invoices are not payable: approve the pricing first');
  if (inv.status !== 'open') throw conflict('invoice_not_open', 'This invoice is not open');
  await db.query(`UPDATE subscription_invoices SET status = 'paid', paid_at = $2, payment_reference = $3 WHERE id = $1`, [invoiceId, now, reference]);
  await event(db, orgId, 'invoice_paid', actor, { number: inv.number, reference, simulated: true }, now);
  await settleStatus(db, orgId, S.isoDay(now.getTime()), now);
}

export async function voidInvoice(db: Db, orgId: string, actor: string, invoiceId: string, reason: string, now: Date) {
  const inv = await maybeOne(db, `SELECT * FROM subscription_invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
  if (!inv) throw notFound('Invoice');
  if (inv.status === 'paid' || inv.status === 'void') throw conflict('invoice_closed', 'Paid or void invoices cannot be voided');
  await db.query(`UPDATE subscription_invoices SET status = 'void', voided_reason = $2 WHERE id = $1`, [invoiceId, reason]);
  await event(db, orgId, 'invoice_voided', actor, { number: inv.number, reason }, now);
  await settleStatus(db, orgId, S.isoDay(now.getTime()), now);
}

/** past_due after the due date, restricted (add-ons off) after the grace period, back to active once nothing is overdue. */
async function settleStatus(db: Db, orgId: string, today: string, now: Date) {
  const s = await loadSub(db, true);
  if (!s || !['active', 'past_due', 'restricted'].includes(s.status)) return;
  const overdue = await maybeOne(db, `SELECT to_char(min(due_on), 'YYYY-MM-DD') AS due FROM subscription_invoices WHERE status = 'open' AND due_on < $1`, [today]);
  let next: S.SubscriptionStatus = 'active';
  if (overdue?.due) next = S.daysBetween(overdue.due, today) > s.grace_days ? 'restricted' : 'past_due';
  if (next === s.status) return;
  await db.query(
    `UPDATE subscriptions SET status = $1, past_due_since = CASE WHEN $1 = 'active' THEN NULL ELSE coalesce(past_due_since, $2::date) END,
       restricted_since = CASE WHEN $1 = 'restricted' THEN $2::date ELSE NULL END, updated_at = $3 WHERE org_id = $4`,
    [next, today, now, orgId]);
  await writeModules(db, { ...s, status: next });
  await event(db, orgId, `status_${next}`, null, { from: s.status }, now);
  if (next !== 'active') await notifyAdmins(db, orgId, 'subscription_status', `subscription_status:${next}:${today}`, { title: next, reason: String(s.grace_days) }, now);
}

/** Daily pass for one school: trial end, period roll-over (scheduled change, cancellation, new invoice), overdue status. */
export async function processSubscription(db: Db, orgId: string, now: Date): Promise<boolean> {
  const today = S.isoDay(now.getTime());
  const claimed = await db.query(`UPDATE subscriptions SET processed_on = $1 WHERE org_id = $2 AND (processed_on IS NULL OR processed_on < $1)`, [today, orgId]);
  if (!claimed.rowCount) return false;
  let s = (await loadSub(db, true))!;
  if (s.status === 'trialing' && s.trial_ends_on && s.trial_ends_on <= today) {
    const start = s.trial_ends_on;
    const end = S.periodEnd(start, s.interval);
    await db.query(`UPDATE subscriptions SET status = 'active', current_period_start = $1, current_period_end = $2, updated_at = $3 WHERE org_id = $4`, [start, end, now, orgId]);
    await writeModules(db, { ...s, status: 'active' });
    await event(db, orgId, 'trial_ended', null, { planCode: s.plan_code }, now);
    await issueInvoice(db, orgId, s, start, end, now);
    s = (await loadSub(db, true))!;
  }
  // Roll every period that has ended (normally one; several if the worker was stopped).
  while (['active', 'past_due', 'restricted'].includes(s.status) && s.current_period_end && s.current_period_end < today) {
    const start = S.addDays(s.current_period_end, 1);
    if (s.cancel_at_period_end) {
      await db.query(`UPDATE subscriptions SET status = 'cancelled', cancel_at_period_end = false, updated_at = $1 WHERE org_id = $2`, [now, orgId]);
      await writeModules(db, { ...s, status: 'cancelled' });
      await event(db, orgId, 'cancelled', null, { at: start }, now);
      return true;
    }
    if (s.scheduled_change) {
      const c = s.scheduled_change;
      const priced = await priceFor(db, c.planCode, c.interval, c.addons);
      await db.query(
        `UPDATE subscriptions SET plan_code = $1, interval = $2, addons = $3, price_cents = $4, addon_prices = $5, illustrative = $6, scheduled_change = NULL WHERE org_id = $7`,
        [c.planCode, c.interval, priced.addons, priced.priceCents, JSON.stringify(priced.addonPrices), priced.illustrative, orgId]);
      await event(db, orgId, 'plan_changed', null, { to: c.planCode, interval: c.interval, scheduled: true }, now);
      s = (await loadSub(db, true))!;
      await writeModules(db, s);
    }
    const end = S.periodEnd(start, s.interval);
    await db.query(`UPDATE subscriptions SET current_period_start = $1, current_period_end = $2, updated_at = $3 WHERE org_id = $4`, [start, end, now, orgId]);
    await issueInvoice(db, orgId, s, start, end, now);
    s = (await loadSub(db, true))!;
  }
  await settleStatus(db, orgId, today, now);
  return true;
}

export async function runSubscriptionBilling(database: Database, now: Date): Promise<number> {
  const today = S.isoDay(now.getTime());
  const orgs = await database.withUser(null, (db) => many<{ id: string }>(db, `SELECT * FROM orgs_due_billing($1)`, [today]));
  let n = 0;
  for (const o of orgs) if (await database.withTenant({ orgId: o.id, userId: null }, (db) => processSubscription(db, o.id, now))) n++;
  return n;
}

// ------------------------------------------------------------------ usage and limits

export async function currentUsage(db: Db, now: Date): Promise<S.Usage> {
  const monthStart = `${S.isoDay(now.getTime()).slice(0, 7)}-01`;
  const r = await one(db, `SELECT
      (SELECT count(*) FROM students WHERE status = 'active')::int AS students,
      (SELECT count(DISTINCT user_id) FROM memberships WHERE org_id = current_setting('app.org_id')::uuid AND status = 'active'
         AND role IN ('org_admin','manager','teacher','finance'))::int AS staff,
      (SELECT count(*) FROM campuses)::int AS campuses,
      (SELECT coalesce(sum(b), 0) FROM (
         SELECT sum(size_bytes) AS b FROM student_documents UNION ALL SELECT sum(size_bytes) FROM learning_files
         UNION ALL SELECT sum(size_bytes) FROM leave_documents UNION ALL SELECT sum(size_bytes) FROM hr_case_attachments
         UNION ALL SELECT sum(size_bytes) FROM application_documents UNION ALL SELECT sum(size_bytes) FROM task_files) x)::bigint AS bytes,
      (SELECT count(*) FROM assistant_queries WHERE created_at >= $1::date)::int AS ai,
      (SELECT count(*) FROM notifications WHERE channel = 'whatsapp' AND status <> 'suppressed' AND created_at >= $1::date)::int AS wa`, [monthStart]);
  return { students: r.students, staff: r.staff, campuses: r.campuses, storageMb: Math.ceil(Number(r.bytes) / 1_048_576), aiQueriesPerMonth: r.ai, whatsappPerMonth: r.wa };
}

/** Refuses an action that would go over a plan limit (pilot schools are not limited). */
export async function assertWithinLimit(db: Db, key: S.LimitKey, now: Date): Promise<void> {
  const s = await maybeOne(db, `SELECT s.status, p.limits FROM subscriptions s JOIN billing_plans p ON p.code = s.plan_code`);
  if (!s || s.status === 'pilot') return;
  const limit = (s.limits as S.PlanLimits)[key];
  if (limit === null || limit === undefined) return;
  const usage = await currentUsage(db, now);
  if (usage[key] >= limit) throw new ApiError(409, 'plan_limit', `The plan allows ${limit} (${key}). Ask the administrator to change the plan.`, { key, limit });
}

export async function moduleEnabled(db: Db, module: S.ModuleCode): Promise<boolean> {
  const s = await maybeOne(db, `SELECT enabled_modules FROM subscriptions`);
  return !!s && (s.enabled_modules as string[]).includes(module);
}

// ------------------------------------------------------------------ views

export async function subscriptionView(db: Db): Promise<S.SubscriptionView | null> {
  const s = await loadSub(db);
  if (!s) return null;
  const p = await planRow(db, s.plan_code);
  return {
    orgId: s.org_id, status: s.status, planCode: s.plan_code, planName: p.name, interval: s.interval, addons: s.addons, modules: s.enabled_modules,
    trialEndsOn: s.trial_ends_on, currentPeriodStart: s.current_period_start, currentPeriodEnd: s.current_period_end, graceDays: s.grace_days,
    cancelAtPeriodEnd: s.cancel_at_period_end, priceCents: s.price_cents === null ? null : s.price_cents + Object.values(s.addon_prices).reduce((a: number, c) => a + (c ?? 0), 0),
    illustrative: s.illustrative, scheduledChange: s.scheduled_change, restrictedSince: s.restricted_since, pastDueSince: s.past_due_since,
  };
}

export async function invoices(db: Db): Promise<S.SubscriptionInvoiceView[]> {
  return many(db, `SELECT id, number, to_char(period_start, 'YYYY-MM-DD') AS "periodStart", to_char(period_end, 'YYYY-MM-DD') AS "periodEnd",
      to_char(issued_on, 'YYYY-MM-DD') AS "issuedOn", to_char(due_on, 'YYYY-MM-DD') AS "dueOn", lines, total_cents AS "totalCents", currency, status,
      paid_at AS "paidAt", payment_reference AS "paymentReference"
    FROM subscription_invoices ORDER BY issued_on DESC, number DESC`);
}

export async function requests(db: Db): Promise<S.ChangeRequestView[]> {
  return many(db, `SELECT r.id, r.plan_code AS "planCode", r.interval, r.addons, r.note, r.status, r.decision_reason AS "decisionReason",
      u.full_name AS "requestedBy", r.created_at AS "createdAt"
    FROM subscription_change_requests r LEFT JOIN users u ON u.id = r.requested_by ORDER BY r.created_at DESC LIMIT 50`);
}

export async function events(db: Db) {
  return many(db, `SELECT e.type, e.data, e.at, u.full_name AS "actorName" FROM subscription_events e LEFT JOIN users u ON u.id = e.actor_user_id ORDER BY e.id DESC LIMIT 50`);
}

/** The school's own page: plan, modules, usage against limits, invoices, requests and the catalog to choose from. */
export async function schoolOverview(db: Db, now: Date) {
  const sub = await subscriptionView(db);
  const plan = sub ? toPlan(await planRow(db, sub.planCode)) : null;
  return { subscription: sub, plan, usage: await currentUsage(db, now), invoices: await invoices(db), requests: await requests(db), catalog: await catalog(db) };
}

export async function createRequest(db: Db, orgId: string, actor: string, input: S.SubscriptionRequestInputT, now: Date) {
  await priceFor(db, input.planCode, input.interval, input.addons); // validates codes
  if (await maybeOne(db, `SELECT 1 FROM subscription_change_requests WHERE status = 'open'`)) throw conflict('request_open', 'A change request is already open');
  const r = await one(db, `INSERT INTO subscription_change_requests (org_id, plan_code, interval, addons, note, requested_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [orgId, input.planCode, input.interval, input.addons, input.note ?? null, actor, now]);
  await event(db, orgId, 'change_requested', actor, { planCode: input.planCode, interval: input.interval, addons: input.addons }, now);
  return r.id as string;
}

export async function closeRequest(db: Db, orgId: string, actor: string, id: string, status: 'withdrawn' | 'declined', reason: string | null, now: Date) {
  const r = await db.query(`UPDATE subscription_change_requests SET status = $2, decision_reason = $3, decided_by = $4, decided_at = $5 WHERE id = $1 AND status = 'open'`,
    [id, status, reason, actor, now]);
  if (!r.rowCount) throw conflict('request_closed', 'This request is no longer open');
  await event(db, orgId, `request_${status}`, actor, { id, reason }, now);
  if (status === 'declined') await notifyAdmins(db, orgId, 'subscription_status', `subscription_request:${id}`, { title: 'declined', reason: reason ?? '' }, now);
}
