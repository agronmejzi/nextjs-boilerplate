/** School setup (DEF-03) and institution security settings (DEF-17). Administrators only. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { demoModeFromEnv } from '../config';
import { ApiError } from '../errors';
import { audit } from '../services/audit';
import * as setup from '../services/setup';

export function registerSetupRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock }) {
  const { database, clock } = deps;
  const admin = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'organization.configure');
    return p;
  };
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const id = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

  app.get('/v1/setup/structure', async (req) => { const p = await admin(req); return tenant(p, (db) => setup.structure(db)); });
  app.post('/v1/setup/campuses', async (req, reply) => {
    const p = await admin(req);
    return reply.status(201).send(await tenant(p, (db) => setup.createCampus(db, p, S.CampusInput.parse(req.body ?? {}), clock.now())));
  });
  app.put('/v1/setup/campuses/:id', async (req) => {
    const p = await admin(req);
    return tenant(p, (db) => setup.renameCampus(db, p, id(req), S.CampusInput.parse(req.body ?? {})));
  });
  app.post('/v1/setup/rooms', async (req, reply) => {
    const p = await admin(req);
    return reply.status(201).send(await tenant(p, (db) => setup.createRoom(db, p, S.RoomInput.parse(req.body ?? {}))));
  });
  app.post('/v1/setup/programs', async (req, reply) => {
    const p = await admin(req);
    return reply.status(201).send(await tenant(p, (db) => setup.createProgram(db, p, S.ProgramInput.parse(req.body ?? {}))));
  });
  app.post('/v1/setup/groups', async (req, reply) => {
    const p = await admin(req);
    return reply.status(201).send(await tenant(p, (db) => setup.createGroup(db, p, S.GroupInput.parse(req.body ?? {}))));
  });
  app.post('/v1/setup/staff', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = await admin(req);
    return reply.status(201).send(await tenant(p, (db) => setup.inviteStaff(db, p, S.StaffInvitationInput.parse(req.body ?? {}), clock.now())));
  });
  app.put('/v1/setup/staff/:id/campuses', async (req) => {
    const p = await admin(req);
    return tenant(p, (db) => setup.updateStaffCampuses(db, p, id(req), S.StaffCampusesInput.parse(req.body ?? {})));
  });
  app.post('/v1/setup/staff/:id/mfa-reset', async (req) => {
    const p = await admin(req);
    return tenant(p, (db) => setup.resetMfa(db, p, id(req), clock.now()));
  });

  // DEF-17: two-factor sign-in for privileged roles. Outside a dedicated demo it is always on and cannot be turned off.
  app.get('/v1/organization/security', async (req) => {
    const p = await admin(req);
    return tenant(p, async (db) => {
      const o = (await db.query(`SELECT require_mfa_privileged FROM organizations WHERE id = $1`, [p.orgId])).rows[0];
      const demo = demoModeFromEnv();
      return { requireMfaPrivileged: !demo || !!o?.require_mfa_privileged, enforcedByEnvironment: !demo };
    });
  });
  app.put('/v1/organization/security', async (req) => {
    const p = await admin(req);
    const input = S.OrgSecurityInput.parse(req.body ?? {});
    if (!input.requireMfaPrivileged && !demoModeFromEnv()) {
      throw new ApiError(400, 'mfa_required_outside_demo', 'Two-factor sign-in for administrators, managers and finance cannot be turned off outside a demo');
    }
    return tenant(p, async (db) => {
      await db.query(`UPDATE organizations SET require_mfa_privileged = $2 WHERE id = $1`, [p.orgId, input.requireMfaPrivileged]);
      await audit(db, p.orgId, p.userId, 'organization.security_changed', 'organization', p.orgId, input);
      return { requireMfaPrivileged: input.requireMfaPrivileged, enforcedByEnvironment: !demoModeFromEnv() };
    });
  });
}
