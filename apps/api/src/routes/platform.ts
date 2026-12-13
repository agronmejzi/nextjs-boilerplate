/**
 * Platform owner console (requirement 10) and the school side of support access.
 */
import type { FastifyInstance } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import { many, maybeOne, type Database } from '../db';
import { ApiError, conflict, forbidden, notFound } from '../errors';
import { authenticate, authenticateUser, requirePermission, tenantOf } from '../auth';
import { audit } from '../services/audit';
import { inviteIfNoPassword } from '../services/invitations';
import * as billing from '../services/billing';

const grantCols = `g.id, g.org_id AS "orgId", u.full_name AS "platformUserName", g.reason, g.requested_minutes AS "requestedMinutes",
  g.status, g.approved_at AS "approvedAt", g.expires_at AS "expiresAt", g.created_at AS "createdAt"`;

export function registerPlatformRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock }) {
  const { database, clock } = deps;

  const platform = async (req: Parameters<typeof authenticateUser>[0]) => {
    const u = await authenticateUser(req, database, clock);
    if (!u.isPlatformAdmin) throw forbidden('Platform owner access required');
    return u;
  };
  const asPlatform = <T>(userId: string, fn: (db: import('../db').Db) => Promise<T>) => database.withUser(userId, fn);

  app.get('/v1/platform/organizations', async (req) => {
    const u = await platform(req);
    return asPlatform(u.userId, async (db) => {
      const rows = await many(db, `SELECT * FROM platform_list_orgs()`);
      return rows.map((r): S.PlatformOrganization => ({
        id: r.id, slug: r.slug, name: r.name, code: r.code, status: r.status, template: r.template,
        defaultLocale: r.default_locale, currency: r.currency, createdAt: r.created_at.toISOString(),
        suspendedAt: r.suspended_at?.toISOString() ?? null, campuses: r.campuses, activeStudents: r.active_students,
        activeEnrollments: r.active_enrollments, staff: r.staff,
      }));
    });
  });

  app.post('/v1/platform/organizations', async (req, reply) => {
    const u = await platform(req);
    const input = S.OnboardOrganizationInput.parse(req.body ?? {});
    const id = await asPlatform(u.userId, async (db) => {
      const exists = await maybeOne(db, `SELECT 1 FROM platform_list_orgs() WHERE slug = $1`, [input.slug]);
      if (exists) throw conflict('slug_taken', 'This institution address is already used');
      const plan = await maybeOne(db, `SELECT 1 FROM billing_plans WHERE code = $1 AND active`, [input.planCode]);
      if (!plan) throw conflict('unknown_plan', 'Unknown or inactive plan');
      if (!(S.TEMPLATE_CODES as readonly string[]).includes(input.template)) throw conflict('unknown_template', 'Unknown institution template');
      // The first administrator gets no password: they are invited to set one (same flow as guardians, phase 2).
      const r = await maybeOne(db, `SELECT platform_onboard_org($1, $2, $3, $4, $5, $6, $7, NULL) AS id`, [
        input.slug, input.name, input.code, input.campusName, input.timezone, input.adminEmail, input.adminName,
      ]);
      return r.id as string;
    });
    // The first administrator gets a password setup link, sent inside the new institution's tenant.
    await database.withTenant({ orgId: id, userId: u.userId }, async (db) => {
      await db.query(`UPDATE organizations SET template = $1 WHERE id = $2`, [input.template, id]);
      await billing.startTrial(db, id, u.userId, input.planCode, clock.now());
      const admin = await maybeOne(db, `SELECT user_id FROM memberships WHERE org_id = $1 AND role = 'org_admin' LIMIT 1`, [id]);
      if (admin) await inviteIfNoPassword(db, id, admin.user_id, u.userId, clock.now());
    });
    return reply.status(201).send({ id });
  });

  for (const [path, status] of [['suspend', 'suspended'], ['reactivate', 'active']] as const) {
    app.post(`/v1/platform/organizations/:id/${path}`, async (req) => {
      const u = await platform(req);
      const id = S.uuid.parse((req.params as { id: string }).id);
      const { reason } = S.OrgStatusChangeInput.parse(req.body ?? {});
      await asPlatform(u.userId, async (db) => {
        try {
          await db.query(`SELECT platform_set_org_status($1, $2, $3)`, [id, status, reason]);
        } catch (e) {
          if ((e as { code?: string }).code === 'P0002') throw notFound('Organization');
          throw e;
        }
      });
      return { ok: true, status };
    });
  }

  app.post('/v1/platform/support-requests', async (req, reply) => {
    const u = await platform(req);
    const input = S.SupportRequestInput.parse(req.body ?? {});
    const id = await asPlatform(u.userId, async (db) => {
      const org = await maybeOne(db, `SELECT 1 FROM platform_list_orgs() WHERE id = $1`, [input.orgId]);
      if (!org) throw notFound('Organization');
      return (await maybeOne(db, `SELECT platform_request_support($1, $2, $3) AS id`, [input.orgId, input.reason, input.minutes])).id as string;
    });
    return reply.status(201).send({ id, status: 'pending' });
  });

  app.get('/v1/platform/audit', async (req) => {
    const u = await platform(req);
    return asPlatform(u.userId, (db) => many(db, `SELECT * FROM platform_audit(200)`));
  });

  // ----------------------------------------------------------- school side
  app.get('/v1/support-requests', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'support.approve');
    return database.withTenant(tenantOf(p), (db) =>
      many<S.SupportGrant>(db, `SELECT ${grantCols} FROM support_access_grants g JOIN users u ON u.id = g.platform_user_id ORDER BY g.created_at DESC`),
    );
  });

  app.post('/v1/support-requests/:id/approve', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'support.approve');
    const id = S.uuid.parse((req.params as { id: string }).id);
    return database.withTenant(tenantOf(p), async (db) => {
      const g = await maybeOne(db, `SELECT id, status, requested_minutes FROM support_access_grants WHERE id = $1 FOR UPDATE`, [id]);
      if (!g) throw notFound('Support request');
      if (g.status !== 'pending') throw conflict('not_pending', 'Only pending requests can be approved');
      const now = clock.now();
      const expires = new Date(now.getTime() + g.requested_minutes * 60_000);
      await db.query(`UPDATE support_access_grants SET status = 'active', approved_by = $2, approved_at = $3, expires_at = $4 WHERE id = $1`, [id, p.userId, now, expires]);
      await audit(db, p.orgId, p.userId, 'support.approved', 'support_grant', id, { expiresAt: expires.toISOString() });
      return { ok: true, expiresAt: expires.toISOString() };
    });
  });

  app.post('/v1/support-requests/:id/revoke', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'support.approve');
    const id = S.uuid.parse((req.params as { id: string }).id);
    return database.withTenant(tenantOf(p), async (db) => {
      const r = await db.query(`UPDATE support_access_grants SET status = 'revoked', revoked_at = $2 WHERE id = $1 AND status <> 'revoked' RETURNING id`, [id, clock.now()]);
      if (!r.rowCount) throw new ApiError(404, 'not_found', 'Support request not found or already revoked');
      await audit(db, p.orgId, p.userId, 'support.revoked', 'support_grant', id, {});
      return { ok: true };
    });
  });
}
