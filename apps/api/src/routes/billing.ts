/**
 * Subscription plans and add-ons (requirement 49): the platform owner's catalog and subscriptions, and the school's
 * own subscription page. Platform staff reach a school's subscription only after the owner check, through that
 * school's tenant context.
 */
import type { FastifyInstance } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import { many, maybeOne, type Database, type Db } from '../db';
import { forbidden, notFound } from '../errors';
import { authenticate, authenticateUser, requirePermission, tenantOf } from '../auth';
import * as billing from '../services/billing';

export function registerBillingRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock }) {
  const { database, clock } = deps;
  const owner = async (req: Parameters<typeof authenticateUser>[0]) => {
    const u = await authenticateUser(req, database, clock);
    if (!u.isPlatformAdmin) throw forbidden('Platform owner access required');
    return u;
  };
  const asOwner = <T>(userId: string, fn: (db: Db) => Promise<T>) => database.withUser(userId, fn);
  /** Runs fn inside the school's tenant after confirming the school exists for the platform owner. */
  const inSchool = async <T>(userId: string, orgIdRaw: string, fn: (db: Db, orgId: string) => Promise<T>) => {
    const orgId = S.uuid.parse(orgIdRaw);
    const ok = await asOwner(userId, (db) => maybeOne(db, `SELECT 1 FROM platform_list_orgs() WHERE id = $1`, [orgId]));
    if (!ok) throw notFound('Organization');
    return database.withTenant({ orgId, userId }, (db) => fn(db, orgId));
  };
  const params = (req: { params: unknown }) => req.params as Record<string, string>;

  // ---------------------------------------------------------------- platform owner: catalog
  app.get('/v1/platform/billing/catalog', async (req) => {
    const u = await owner(req);
    return asOwner(u.userId, (db) => billing.catalog(db));
  });
  app.post('/v1/platform/billing/plans', async (req, reply) => {
    const u = await owner(req);
    const input = S.PlanInput.parse(req.body ?? {});
    return reply.status(201).send(await asOwner(u.userId, (db) => billing.createPlan(db, u.userId, input, clock.now())));
  });
  app.patch('/v1/platform/billing/plans/:code', async (req) => {
    const u = await owner(req);
    const patch = S.PlanPatch.parse(req.body ?? {});
    return asOwner(u.userId, (db) => billing.updatePlan(db, u.userId, params(req).code!, patch, clock.now()));
  });
  app.patch('/v1/platform/billing/addons/:code', async (req) => {
    const u = await owner(req);
    const patch = S.AddonPatch.parse(req.body ?? {});
    return asOwner(u.userId, (db) => billing.updateAddon(db, u.userId, params(req).code!, patch, clock.now()));
  });
  for (const kind of ['plans', 'addons'] as const) {
    app.post(`/v1/platform/billing/${kind}/:code/approve-pricing`, async (req) => {
      const u = await owner(req);
      const { note } = S.PricingApprovalInput.parse(req.body ?? {});
      await asOwner(u.userId, (db) => billing.approvePricing(db, u.userId, kind === 'plans' ? 'plan' : 'addon', params(req).code!, note, clock.now()));
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- platform owner: subscriptions
  app.get('/v1/platform/billing/subscriptions', async (req) => {
    const u = await owner(req);
    return asOwner(u.userId, async (db) => {
      const orgs = new Map((await many(db, `SELECT id, name, slug, status FROM platform_list_orgs()`)).map((o) => [o.id as string, o]));
      const subs = await many(db, `SELECT * FROM platform_list_subscriptions()`);
      return subs.map((s) => ({
        orgId: s.org_id, orgName: orgs.get(s.org_id)?.name ?? '', orgSlug: orgs.get(s.org_id)?.slug ?? '', orgStatus: orgs.get(s.org_id)?.status ?? '',
        status: s.status, planCode: s.plan_code, interval: s.interval, addons: s.addons, modules: s.enabled_modules,
        trialEndsOn: s.trial_ends_on, currentPeriodEnd: s.current_period_end, illustrative: s.illustrative, priceCents: s.price_cents,
        openCents: Number(s.open_cents), openRequests: s.open_requests,
      })).sort((a, b) => a.orgName.localeCompare(b.orgName));
    });
  });
  app.get('/v1/platform/organizations/:id/subscription', async (req) => {
    const u = await owner(req);
    return inSchool(u.userId, params(req).id!, async (db) => ({
      ...(await billing.schoolOverview(db, clock.now())), events: await billing.events(db),
    }));
  });
  app.post('/v1/platform/organizations/:id/subscription/change', async (req) => {
    const u = await owner(req);
    const input = S.SubscriptionChangeInput.parse(req.body ?? {});
    return inSchool(u.userId, params(req).id!, (db, orgId) => billing.changeSubscription(db, orgId, u.userId, input, clock.now()));
  });
  app.post('/v1/platform/organizations/:id/subscription/extend-trial', async (req) => {
    const u = await owner(req);
    const input = S.TrialExtensionInput.parse(req.body ?? {});
    await inSchool(u.userId, params(req).id!, (db, orgId) => billing.extendTrial(db, orgId, u.userId, input.days, input.reason, clock.now()));
    return { ok: true };
  });
  app.post('/v1/platform/organizations/:id/subscription/cancel', async (req) => {
    const u = await owner(req);
    const input = S.CancelSubscriptionInput.parse(req.body ?? {});
    await inSchool(u.userId, params(req).id!, (db, orgId) => billing.cancelSubscription(db, orgId, u.userId, input.atPeriodEnd, input.reason, clock.now()));
    return { ok: true };
  });
  /** Runs the daily billing pass for one school now (the worker does this every day). */
  app.post('/v1/platform/organizations/:id/subscription/process', async (req) => {
    const u = await owner(req);
    return inSchool(u.userId, params(req).id!, async (db, orgId) => {
      await db.query(`UPDATE subscriptions SET processed_on = NULL WHERE org_id = $1`, [orgId]);
      return { processed: await billing.processSubscription(db, orgId, clock.now()) };
    });
  });
  app.post('/v1/platform/organizations/:id/invoices/:invoiceId/payment', async (req) => {
    const u = await owner(req);
    const { reference } = S.SandboxPaymentInput.parse(req.body ?? {});
    const invoiceId = S.uuid.parse(params(req).invoiceId);
    await inSchool(u.userId, params(req).id!, (db, orgId) => billing.recordPayment(db, orgId, u.userId, invoiceId, reference, clock.now()));
    return { ok: true, simulated: true };
  });
  app.post('/v1/platform/organizations/:id/invoices/:invoiceId/void', async (req) => {
    const u = await owner(req);
    const { reason } = S.DeclineRequestInput.parse(req.body ?? {});
    const invoiceId = S.uuid.parse(params(req).invoiceId);
    await inSchool(u.userId, params(req).id!, (db, orgId) => billing.voidInvoice(db, orgId, u.userId, invoiceId, reason, clock.now()));
    return { ok: true };
  });
  app.post('/v1/platform/organizations/:id/subscription-requests/:requestId/decline', async (req) => {
    const u = await owner(req);
    const { reason } = S.DeclineRequestInput.parse(req.body ?? {});
    const requestId = S.uuid.parse(params(req).requestId);
    await inSchool(u.userId, params(req).id!, (db, orgId) => billing.closeRequest(db, orgId, u.userId, requestId, 'declined', reason, clock.now()));
    return { ok: true };
  });

  // ---------------------------------------------------------------- the school's own subscription
  app.get('/v1/subscription', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'subscription.manage');
    return database.withTenant(tenantOf(p), (db) => billing.schoolOverview(db, clock.now()));
  });
  app.post('/v1/subscription/requests', async (req, reply) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'subscription.manage');
    const input = S.SubscriptionRequestInput.parse(req.body ?? {});
    const id = await database.withTenant(tenantOf(p), (db) => billing.createRequest(db, p.orgId, p.userId, input, clock.now()));
    return reply.status(201).send({ id });
  });
  app.post('/v1/subscription/requests/:id/withdraw', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'subscription.manage');
    const id = S.uuid.parse(params(req).id);
    await database.withTenant(tenantOf(p), (db) => billing.closeRequest(db, p.orgId, p.userId, id, 'withdrawn', null, clock.now()));
    return { ok: true };
  });
}
