/** Director's morning report routes (requirement 46). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { forbidden } from '../errors';
import * as mr from '../services/morning-report';

interface Deps { database: Database; clock: Clock; today: () => string }

export function registerMorningReportRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const reader = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    if (!S.can(p.roles, 'dashboard.read') && !S.can(p.roles, 'finance.read')) throw forbidden();
    return p;
  };

  app.get('/v1/morning-report', async (req) => {
    const p = await reader(req);
    const { date } = z.object({ date: S.isoDate.optional() }).parse(req.query);
    return tenant(p, (db) => mr.reportFor(db, p, date ?? today(), clock.now()));
  });
  app.get('/v1/morning-report/history', async (req) => {
    const p = await reader(req);
    return tenant(p, (db) => mr.history(db, p));
  });
  app.get('/v1/morning-report/settings', async (req) => {
    const p = await reader(req);
    return tenant(p, async (db) => ({ ...(await mr.getSettings(db)), canEdit: S.can(p.roles, 'notifications.manage') }));
  });
  app.put('/v1/morning-report/settings', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'notifications.manage');
    const input = S.MorningReportSettings.parse(req.body);
    return tenant(p, (db) => mr.saveSettings(db, input));
  });
}
