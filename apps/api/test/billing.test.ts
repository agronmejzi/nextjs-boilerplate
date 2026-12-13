/** Requirement 49: plans, trials, entitlements, limits, invoices, upgrades, grace periods; pricing stays illustrative until approved. */
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';
import { hashPassword } from '../src/auth';
import { DEMO_PASSWORD } from '../src/seed';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-04T09:00:00Z'); });
afterEach(async () => { await ctx.close(); });

/** Onboards a school on a plan and gives its invited administrator a password (as the invitation link would). */
async function onboard(owner: Awaited<ReturnType<Ctx['as']>>, planCode: string) {
  const r = await owner.post('/v1/platform/organizations', {
    slug: 'akademia-tre', name: 'Akademia Tre', code: 'AKT', campusName: 'Gjilan', adminEmail: 'admin@akademia-tre.test', adminName: 'Admin Tre', planCode,
  });
  expect(r.status).toBe(201);
  const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
  await c.connect();
  await c.query(`UPDATE users SET password_hash = $1 WHERE email = 'admin@akademia-tre.test'`, [await hashPassword(DEMO_PASSWORD)]);
  await c.query(`UPDATE organizations SET require_mfa_privileged = false WHERE id = $1`, [r.body.id]);
  const campus = (await c.query(`SELECT id FROM campuses WHERE org_id = $1`, [r.body.id])).rows[0].id as string;
  await c.end();
  return { orgId: r.body.id as string, campusId: campus };
}
const student = (campusId: string, n: number) => ({ firstName: `Test${n}`, lastName: 'Nxënës', dateOfBirth: '2010-01-0' + n, campusId });

describe('subscriptions', () => {
  it('pilot schools keep every module and are never invoiced; only owners and school administrators see billing', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const me = (await admin.get('/v1/me')).body;
    expect(me.memberships[0]).toMatchObject({ subscriptionStatus: 'pilot' });
    expect(me.memberships[0].modules).toEqual(expect.arrayContaining(['analytics', 'payroll', 'ai_assistant', 'rfid']));
    const mine = (await admin.get('/v1/subscription')).body;
    expect(mine.subscription).toMatchObject({ status: 'pilot', planCode: 'enterprise' });
    expect(mine.catalog.plans.map((p: any) => [p.code, p.monthlyCents, p.pricingStatus])).toEqual([
      ['starter', 4900, 'illustrative'], ['professional', 14900, 'illustrative'], ['business', 29900, 'illustrative'],
      ['enterprise', 59900, 'illustrative'], ['university', null, 'illustrative'],
    ]);
    const manager = await ctx.as('manager@scantech.test');
    expect((await manager.get('/v1/subscription')).status).toBe(403);
    expect((await admin.get('/v1/platform/billing/catalog')).status).toBe(403);
    ctx.clock.set('2027-03-10T09:00:00Z');
    await ctx.tick();
    expect((await admin.get('/v1/subscription')).body.invoices).toEqual([]);
  });

  it('trial, limits, end of trial with an illustrative invoice, owner approval, upgrade with proration', async () => {
    const owner = await ctx.as('owner@platform.test');
    const { orgId, campusId } = await onboard(owner, 'starter');
    const school = await ctx.as('admin@akademia-tre.test');

    // Trial: every module on, 30 days.
    let sub = (await school.get('/v1/subscription')).body;
    expect(sub.subscription).toMatchObject({ status: 'trialing', planCode: 'starter', trialEndsOn: '2027-02-03' });
    expect((await school.get('/v1/analytics/branches')).status).toBe(200);

    // Usage limit (the owner lowers the starter limit to make the test small): the second student is refused.
    const limits = sub.plan.limits;
    expect((await owner.patch('/v1/platform/billing/plans/starter', { limits: { ...limits, students: 1 } })).body.pricingStatus).toBe('illustrative');
    expect((await school.post('/v1/students', student(campusId, 1))).status).toBe(201);
    const over = await school.post('/v1/students', student(campusId, 2));
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('plan_limit');

    // Trial ends: the subscription is active, modules follow the plan, the first invoice is illustrative and cannot be paid.
    ctx.clock.set('2027-02-03T06:00:00Z');
    expect((await ctx.tick()).subscriptions).toBe(1);
    expect((await ctx.tick()).subscriptions).toBe(0);
    sub = (await school.get('/v1/subscription')).body;
    expect(sub.subscription).toMatchObject({ status: 'active', currentPeriodStart: '2027-02-03', currentPeriodEnd: '2027-03-02', modules: [] });
    expect(sub.invoices).toHaveLength(1);
    expect(sub.invoices[0]).toMatchObject({ status: 'illustrative', totalCents: 4900, periodStart: '2027-02-03' });
    const denied = await school.get('/v1/analytics/branches');
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('module_not_enabled');
    expect((await owner.post(`/v1/platform/organizations/${orgId}/invoices/${sub.invoices[0].id}/payment`, { reference: 'TEST-1' })).body.error.code).toBe('illustrative_invoice');

    // Commercial pricing needs the owner's typed approval; changing an approved price needs a new approval.
    expect((await owner.post('/v1/platform/billing/plans/professional/approve-pricing', { confirm: 'yes' })).status).toBe(400);
    for (const p of ['professional', 'starter']) expect((await owner.post(`/v1/platform/billing/plans/${p}/approve-pricing`, { confirm: 'APPROVE PRICING' })).status).toBe(200);
    expect((await owner.post('/v1/platform/billing/addons/ai_assistant/approve-pricing', { confirm: 'APPROVE PRICING' })).status).toBe(200);
    expect((await owner.patch('/v1/platform/billing/plans/starter', { monthlyCents: 5900 })).body.pricingStatus).toBe('illustrative');
    expect((await owner.patch('/v1/platform/billing/plans/starter', { monthlyCents: 4900 })).body.pricingStatus).toBe('illustrative');
    expect((await owner.get('/v1/platform/audit')).body.map((a: any) => a.action)).toContain('plan.pricing_approved');

    // The school asks for Professional with the assistant; the owner applies it now (upgrade, prorated for 14 of 28 days).
    ctx.clock.set('2027-02-17T09:00:00Z');
    const req = await school.post('/v1/subscription/requests', { planCode: 'professional', interval: 'monthly', addons: ['ai_assistant'], note: 'Need analytics' });
    expect(req.status).toBe(201);
    expect((await school.post('/v1/subscription/requests', { planCode: 'business', interval: 'monthly' })).body.error.code).toBe('request_open');
    const list = (await owner.get('/v1/platform/billing/subscriptions')).body;
    expect(list.find((s: any) => s.orgId === orgId)).toMatchObject({ status: 'active', planCode: 'starter', openRequests: 1 });
    const applied = await owner.post(`/v1/platform/organizations/${orgId}/subscription/change`, { planCode: 'professional', interval: 'monthly', addons: ['ai_assistant'], when: 'now', requestId: req.body.id });
    expect(applied.body).toEqual({ scheduled: false });
    sub = (await school.get('/v1/subscription')).body;
    expect(sub.subscription.modules).toEqual(['ai_assistant', 'payroll', 'analytics']);
    expect(sub.subscription).toMatchObject({ illustrative: false, priceCents: 17800 });
    expect(sub.requests[0].status).toBe('applied');
    const proration = sub.invoices.find((i: any) => i.periodStart === '2027-02-17');
    // (14900 + 2900 - 4900) x 14 / 28 = 6450; the old price was illustrative, so the difference is too.
    expect(proration).toMatchObject({ totalCents: 6450, status: 'illustrative', periodEnd: '2027-03-02' });
    expect((await school.get('/v1/analytics/branches')).status).toBe(200);

    // Next period: an open invoice at the approved price.
    ctx.clock.set('2027-03-03T06:00:00Z');
    await ctx.tick();
    sub = (await school.get('/v1/subscription')).body;
    const march = sub.invoices.find((i: any) => i.periodStart === '2027-03-03');
    expect(march).toMatchObject({ status: 'open', totalCents: 17800, dueOn: '2027-03-17', periodEnd: '2027-04-02' });
  });

  it('unpaid invoices: past due, restricted after the grace period, restored by a recorded payment; downgrades wait for the period end', async () => {
    const owner = await ctx.as('owner@platform.test');
    expect((await owner.post('/v1/platform/billing/plans/professional/approve-pricing', { confirm: 'APPROVE PRICING' })).status).toBe(200);
    const { orgId } = await onboard(owner, 'professional');
    const school = await ctx.as('admin@akademia-tre.test');

    ctx.clock.set('2027-02-03T06:00:00Z');
    await ctx.tick();
    let sub = (await school.get('/v1/subscription')).body;
    const feb = sub.invoices[0];
    expect(feb).toMatchObject({ status: 'open', totalCents: 14900, dueOn: '2027-02-17' });
    expect(sub.subscription.modules).toEqual(['payroll', 'analytics']);

    // Past due the day after the due date; modules stay on during the grace period.
    ctx.clock.set('2027-02-18T06:00:00Z');
    await ctx.tick();
    expect((await school.get('/v1/subscription')).body.subscription).toMatchObject({ status: 'past_due', pastDueSince: '2027-02-18' });
    expect((await school.get('/v1/analytics/branches')).status).toBe(200);

    // After 14 grace days: restricted, add-ons off, school records still reachable. The March period rolls the same day.
    ctx.clock.set('2027-03-04T06:00:00Z');
    await ctx.tick();
    sub = (await school.get('/v1/subscription')).body;
    expect(sub.subscription).toMatchObject({ status: 'restricted', restrictedSince: '2027-03-04', modules: [], currentPeriodStart: '2027-03-03' });
    expect(sub.invoices.map((i: any) => i.periodStart)).toEqual(['2027-03-03', '2027-02-03']);
    expect((await school.get('/v1/analytics/branches')).body.error.code).toBe('module_not_enabled');
    expect((await school.get('/v1/students')).status).toBe(200);
    await ctx.drain();
    const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await c.connect();
    const notes = (await c.query(`SELECT event_type, channel FROM notifications WHERE org_id = $1`, [orgId])).rows.map((r) => `${r.event_type}/${r.channel}`);
    await c.end();
    expect(notes).toEqual(expect.arrayContaining(['subscription_invoice/in_app', 'subscription_status/in_app', 'subscription_status/email']));

    // A recorded (sandbox) payment of the overdue invoice restores the modules at once.
    expect((await owner.post(`/v1/platform/organizations/${orgId}/invoices/${feb.id}/payment`, { reference: 'BANK-0001' })).body).toEqual({ ok: true, simulated: true });
    sub = (await school.get('/v1/subscription')).body;
    expect(sub.subscription).toMatchObject({ status: 'active', restrictedSince: null, pastDueSince: null });
    expect(sub.subscription.modules).toContain('analytics');
    expect((await owner.post(`/v1/platform/organizations/${orgId}/invoices/${feb.id}/payment`, { reference: 'again' })).body.error.code).toBe('invoice_not_open');

    // A downgrade is scheduled for the period end and applies when the period rolls.
    expect((await owner.post(`/v1/platform/organizations/${orgId}/subscription/change`, { planCode: 'starter', interval: 'monthly', when: 'now' })).body).toEqual({ scheduled: true });
    expect((await school.get('/v1/subscription')).body.subscription.scheduledChange).toMatchObject({ planCode: 'starter', effectiveOn: '2027-04-03' });
    ctx.clock.set('2027-04-03T06:00:00Z');
    await owner.post(`/v1/platform/organizations/${orgId}/invoices/${sub.invoices[0].id}/payment`, { reference: 'BANK-0002' });
    await ctx.tick();
    sub = (await school.get('/v1/subscription')).body;
    expect(sub.subscription).toMatchObject({ status: 'active', planCode: 'starter', modules: [], scheduledChange: null, currentPeriodStart: '2027-04-03' });
    expect(sub.invoices.find((i: any) => i.periodStart === '2027-04-03')).toMatchObject({ totalCents: 4900, status: 'illustrative' });

    // Another school's administrator only ever sees their own subscription.
    const other = await ctx.as('admin@demo-two.test');
    expect((await other.get('/v1/subscription')).body.subscription.orgId).toBe(ctx.ids.orgB);
  });
});
