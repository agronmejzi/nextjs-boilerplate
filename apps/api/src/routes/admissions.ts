/** Admissions CRM routes (requirement 34). Public intake is keyed by the school's form key or a registered provider account. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import { maybeOne, type Database, type Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { ApiError, badRequest } from '../errors';
import * as adm from '../services/admissions';

interface Deps { database: Database; clock: Clock; today: () => string; webhookSecret: string }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const PROVIDERS = ['facebook', 'instagram', 'whatsapp'] as const;

export function registerAdmissionsRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today, webhookSecret } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const staff = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'admissions.manage');
    return p;
  };
  const range = (req: FastifyRequest) => {
    const q = req.query as { from?: string; to?: string };
    const to = q.to ? month.parse(q.to) : today().slice(0, 7);
    const from = q.from ? month.parse(q.from) : to;
    if (from > to) throw badRequest('invalid_range', 'The start month is after the end month');
    return { from, to };
  };

  // ---------------------------------------------------------------- public intake
  /** School website form. The form key chooses the school; nothing in the body can. */
  app.post('/v1/public/leads', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const input = S.PublicLeadInput.parse(req.body);
    // Bots fill the hidden field; answer as if accepted so they learn nothing.
    if (input.website) return reply.status(202).send({ received: true });
    const orgId = await database.withUser(null, async (db) => (await maybeOne(db, `SELECT org_for_lead_form($1) AS id`, [input.formKey]))?.id);
    if (!orgId) throw new ApiError(404, 'unknown_form', 'Unknown form');
    await database.withTenant({ orgId, userId: null }, (db) => adm.intake(db, orgId, { ...input, source: 'web_form' }, clock.now()));
    return reply.status(202).send({ received: true });
  });

  /** Sandbox adapter for lead ads and WhatsApp: HMAC-SHA256 of the raw body in x-sandbox-signature. */
  app.post('/v1/webhooks/sandbox-leads/:provider', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req) => {
    const raw = (req as FastifyRequest & { rawBody?: string }).rawBody ?? '';
    const sig = String(req.headers['x-sandbox-signature'] ?? '');
    const expected = createHmac('sha256', webhookSecret).update(raw).digest('hex');
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      throw new ApiError(401, 'invalid_signature', 'Webhook signature verification failed');
    }
    const provider = z.enum(PROVIDERS).parse((req.params as { provider: string }).provider);
    const evt = S.ProviderLeadWebhook.parse(req.body);
    const orgId = await database.withUser(null, async (db) => (await maybeOne(db, `SELECT org_for_lead_source($1, $2) AS id`, [provider, evt.externalId]))?.id);
    if (!orgId) throw new ApiError(404, 'unknown_source', 'This page or number is not registered with a school');
    return database.withTenant({ orgId, userId: null }, (db) => adm.applyProviderLead(db, orgId, provider, evt, clock.now()));
  });

  // ---------------------------------------------------------------- staff
  app.get('/v1/leads', async (req) => {
    const p = await staff(req);
    const q = req.query as { stage?: string; q?: string; mine?: string; source?: string };
    const stage = q.stage ? z.enum(S.LEAD_STAGES).parse(q.stage) : undefined;
    const source = q.source ? z.enum(S.LEAD_SOURCES).parse(q.source) : undefined;
    return tenant(p, (db) => adm.listLeads(db, { stage, source, q: q.q?.slice(0, 100), mine: q.mine === '1' ? p.userId : undefined }));
  });

  app.post('/v1/leads', async (req, reply) => {
    const p = await staff(req);
    const input = S.LeadInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => adm.createLead(db, p, input, clock.now())));
  });

  app.get('/v1/leads/staff', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => adm.admissionsStaff(db));
  });

  app.get('/v1/leads/my-tasks', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => adm.myTasks(db, p.userId));
  });

  app.get('/v1/leads/:id', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => adm.getLead(db, idParam(req)));
  });

  app.patch('/v1/leads/:id', async (req) => {
    const p = await staff(req);
    const input = S.LeadUpdateInput.parse(req.body);
    return tenant(p, (db) => adm.updateLead(db, p, idParam(req), input, clock.now()));
  });

  app.post('/v1/leads/:id/activities', async (req, reply) => {
    const p = await staff(req);
    const input = S.LeadActivityInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => adm.addActivity(db, p, idParam(req), input, clock.now())));
  });

  app.post('/v1/leads/:id/tasks', async (req, reply) => {
    const p = await staff(req);
    const input = S.LeadTaskInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => adm.addTask(db, p, idParam(req), input, clock.now())));
  });

  app.post('/v1/lead-tasks/:id/done', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => adm.completeTask(db, p, idParam(req), clock.now()));
  });

  /** Conversion creates the student (and enrollment and invoice) from the lead; it also needs those permissions. */
  app.post('/v1/leads/:id/convert', async (req, reply) => {
    const p = await staff(req);
    requirePermission(p, 'students.write');
    const input = S.ConvertLeadInput.parse(req.body);
    if (input.groupId) requirePermission(p, 'enrollments.write');
    const r = await tenant(p, (db) => adm.convertLead(db, p, idParam(req), input, clock.now(), today()));
    if ('duplicates' in r) return reply.status(409).send({ error: { code: 'possible_duplicate', message: 'A student with these details may exist', details: r } });
    return reply.status(201).send(r);
  });

  app.get('/v1/admissions/report', async (req) => {
    const p = await staff(req);
    const { from, to } = range(req);
    return tenant(p, async (db) => {
      const tz = (await maybeOne(db, `SELECT timezone FROM campuses ORDER BY name LIMIT 1`))?.timezone ?? 'Europe/Belgrade';
      return adm.admissionsReport(db, from, to, tz);
    });
  });

  app.get('/v1/admissions/costs', async (req) => {
    const p = await staff(req);
    const { from, to } = range(req);
    return tenant(p, (db) => adm.listCampaignCosts(db, from, to));
  });

  app.post('/v1/admissions/costs', async (req, reply) => {
    const p = await staff(req);
    const input = S.CampaignCostInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => adm.addCampaignCost(db, p, input, clock.now())));
  });

  app.get('/v1/admissions/intake', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => adm.getIntakeSettings(db));
  });

  app.post('/v1/admissions/intake/rotate-key', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => adm.rotateFormKey(db, p));
  });

  app.post('/v1/admissions/sources', async (req, reply) => {
    const p = await staff(req);
    const input = S.LeadSourceRegistration.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => adm.registerSource(db, p, input, clock.now())));
  });

  app.delete('/v1/admissions/sources/:id', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => adm.removeSource(db, p, idParam(req)));
  });
}
