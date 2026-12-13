/** Multi-branch analytics routes (requirement 48): dashboard.read; money columns need finance.read. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { badRequest } from '../errors';
import * as an from '../services/analytics';

interface Deps { database: Database; clock: Clock; today: () => string }
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export function registerAnalyticsRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const query = (req: FastifyRequest) => {
    const cur = today().slice(0, 7);
    const q = z.object({ from: month.default(cur), to: month.default(cur), campusId: S.uuid.optional(), programId: S.uuid.optional() }).parse(req.query);
    if (q.from > q.to) throw badRequest('period', 'The period ends before it starts');
    const [fy, fm] = q.from.split('-').map(Number) as [number, number];
    const [ty, tm] = q.to.split('-').map(Number) as [number, number];
    if ((ty - fy) * 12 + (tm - fm) > 23) throw badRequest('period_too_long', 'At most 24 months');
    return { fromMonth: q.from, toMonth: q.to, campusId: q.campusId, programId: q.programId };
  };
  const auth = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'dashboard.read');
    return p;
  };

  app.get('/v1/analytics/branches', async (req) => {
    const p = await auth(req);
    const q = query(req);
    return tenant(p, (db) => an.branchAnalytics(db, p, q));
  });
  app.get('/v1/analytics/branches.csv', async (req, reply) => {
    const p = await auth(req);
    const q = query(req);
    const a = await tenant(p, (db) => an.branchAnalytics(db, p, q));
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="branches-${q.fromMonth}-${q.toMonth}.csv"`).send(an.analyticsCsv(a));
  });
  app.get('/v1/analytics/branches.xlsx', async (req, reply) => {
    const p = await auth(req);
    const q = query(req);
    const a = await tenant(p, (db) => an.branchAnalytics(db, p, q));
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="branches-${q.fromMonth}-${q.toMonth}.xlsx"`).send(an.analyticsXlsx(a));
  });
}
