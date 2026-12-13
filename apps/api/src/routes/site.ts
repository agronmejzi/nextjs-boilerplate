/** Website builder and white label (requirement 47); public marketing endpoints for the platform. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import { maybeOne, type Database, type Db } from '../db';
import { authenticate, authenticateUser, requirePermission, tenantOf } from '../auth';
import { ApiError, forbidden } from '../errors';
import * as site from '../services/site';

export function registerSiteRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock; today: () => string }) {
  const { database, clock, today } = deps;
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
  const id = (req: { params: unknown }) => S.uuid.parse((req.params as { id: string }).id);
  const staff = async (req: Parameters<typeof authenticate>[0]) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'site.manage');
    return p;
  };

  // ------------------------------------------------------------- school staff (site_builder module)
  app.get('/v1/site', async (req) => { const p = await staff(req); return database.withTenant(tenantOf(p), (db) => site.editorState(db, p, clock.now())); });
  app.put('/v1/site/draft', { bodyLimit: 1_000_000 }, async (req) => {
    const p = await staff(req);
    const doc = S.SiteDocInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), (db) => site.saveDraft(db, p, doc, clock.now()));
  });
  app.post('/v1/site/publish', async (req) => { const p = await staff(req); return database.withTenant(tenantOf(p), (db) => site.publish(db, p, clock.now())); });
  app.post('/v1/site/unpublish', async (req) => { const p = await staff(req); return database.withTenant(tenantOf(p), (db) => site.unpublish(db, p, clock.now())); });
  app.get('/v1/site/preview/:page', async (req) => {
    const p = await staff(req);
    const page = z.string().regex(/^[a-z0-9-]{1,40}$/).parse((req.params as { page: string }).page);
    return database.withTenant(tenantOf(p), (db) => site.previewPage(db, p, page, clock.now(), today()));
  });
  app.post('/v1/site/assets', { bodyLimit: 1_000_000 }, async (req, reply) => {
    const p = await staff(req);
    const input = S.SiteAssetInput.parse(req.body ?? {});
    return reply.status(201).send(await database.withTenant(tenantOf(p), (db) => site.uploadAsset(db, p, input, clock.now())));
  });
  app.get('/v1/site/assets/:id', async (req, reply) => {
    const p = await staff(req);
    const a = await database.withTenant(tenantOf(p), (db) => site.asset(db, id(req), false));
    return reply.header('content-type', a.mime).header('cache-control', 'private, max-age=300').header('x-content-type-options', 'nosniff').send(a.bytes);
  });
  app.post('/v1/site/domains', async (req, reply) => {
    const p = await staff(req);
    const { domain } = S.DomainInput.parse(req.body ?? {});
    return reply.status(201).send(await database.withTenant(tenantOf(p), (db) => site.addDomain(db, p, domain, clock.now())));
  });
  app.post('/v1/site/domains/:id/verify', async (req) => { const p = await staff(req); return database.withTenant(tenantOf(p), (db) => site.verifyDomain(db, p, id(req), clock.now())); });
  app.delete('/v1/site/domains/:id', async (req) => { const p = await staff(req); return database.withTenant(tenantOf(p), (db) => site.removeDomain(db, p, id(req))); });

  // ------------------------------------------------------------- public school sites
  /** `ref` is the school slug, or `~domain` for a verified custom domain. */
  const publicSite = async <T>(ref: string, fn: (db: Db) => Promise<T>) => {
    const r = z.string().regex(/^(~[a-z0-9.-]{4,200}|[a-z0-9-]{2,40})$/).safeParse(ref.toLowerCase());
    if (!r.success) throw new ApiError(404, 'site_not_found', 'Site not found');
    const orgId = await database.withUser(null, async (db) => (await maybeOne(db, `SELECT site_org($1) AS id`, [r.data]))?.id as string | null);
    if (!orgId) throw new ApiError(404, 'site_not_found', 'Site not found');
    return database.withTenant({ orgId, userId: null }, fn);
  };
  const ref = (req: { params: unknown }) => (req.params as { ref: string }).ref;
  app.get('/v1/public/sites/:ref/pages/:page', limit(240), async (req, reply) => {
    const page = (req.params as { page: string }).page;
    const out = await publicSite(ref(req), (db) => site.publicPage(db, page, today()));
    return reply.header('cache-control', 'public, max-age=30').send(out);
  });
  app.get('/v1/public/sites/:ref/sitemap', limit(60), async (req) => publicSite(ref(req), (db) => site.sitemap(db)));
  app.get('/v1/public/sites/:ref/assets/:id', limit(600), async (req, reply) => {
    const a = await publicSite(ref(req), (db) => site.asset(db, id(req), true));
    return reply.header('content-type', a.mime).header('cache-control', 'public, max-age=3600').header('x-content-type-options', 'nosniff').send(a.bytes);
  });

  // ------------------------------------------------------------- platform marketing
  app.get('/v1/public/plans', limit(120), async () => database.withUser(null, (db) => site.publicPlans(db)));
  app.post('/v1/public/demo-requests', limit(10), async (req, reply) => {
    const input = S.DemoRequestInput.parse(req.body ?? {});
    if (input.website) return reply.status(202).send({ received: true });
    await database.withUser(null, (db) => site.addDemoRequest(db, input, clock.now()));
    return reply.status(202).send({ received: true });
  });
  app.get('/v1/platform/demo-requests', async (req) => {
    const u = await authenticateUser(req, database, clock);
    if (!u.isPlatformAdmin) throw forbidden('Platform owner access required');
    return database.withUser(u.userId, async (db) => (await db.query(`SELECT id, school_name AS "schoolName", contact_name AS "contactName", email, phone, country, students,
      institution_type AS "institutionType", message, status, note, created_at AS "createdAt" FROM platform_demo_requests_list($1)`, [u.userId])).rows);
  });
  app.post('/v1/platform/demo-requests/:id/status', async (req) => {
    const u = await authenticateUser(req, database, clock);
    if (!u.isPlatformAdmin) throw forbidden('Platform owner access required');
    const input = S.DemoRequestStatusInput.parse(req.body ?? {});
    const ok = await database.withUser(u.userId, async (db) => (await maybeOne(db, `SELECT platform_demo_request_status($1, $2, $3, $4, $5) AS ok`, [u.userId, id(req), input.status, input.note ?? null, clock.now()]))?.ok);
    if (!ok) throw new ApiError(404, 'not_found', 'Demo request not found');
    return { ok: true };
  });
}
