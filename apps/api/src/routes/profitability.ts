/** Course profitability and its cost inputs (requirement 24). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { badRequest } from '../errors';
import * as pf from '../services/profitability';

interface Deps { database: Database; clock: Clock; today: () => string }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export function registerProfitabilityRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const range = (req: FastifyRequest) => {
    const q = req.query as { from?: string; to?: string };
    const to = q.to ? month.parse(q.to) : today().slice(0, 7);
    const from = q.from ? month.parse(q.from) : to;
    if (from > to) throw badRequest('invalid_range', 'The start month is after the end month');
    return { from, to };
  };
  // Teaching cost per group can reveal one teacher's pay, so it needs pay visibility as well as finance.
  const reader = async (req: FastifyRequest) => {
    const p = await auth(req);
    requirePermission(p, 'finance.read');
    requirePermission(p, 'compensation.read_all');
    return p;
  };

  app.get('/v1/profitability', async (req) => {
    const p = await reader(req);
    const { from, to } = range(req);
    return tenant(p, (db) => pf.courseProfitability(db, from, to));
  });

  app.get('/v1/profitability.csv', async (req, reply) => {
    const p = await reader(req);
    const { from, to } = range(req);
    const r = await tenant(p, (db) => pf.courseProfitability(db, from, to));
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="profitability-${from}-${to}.csv"`).send(pf.profitabilityCsv(r));
  });
  app.get('/v1/profitability.xlsx', async (req, reply) => {
    const p = await reader(req);
    const { from, to } = range(req);
    const r = await tenant(p, (db) => pf.courseProfitability(db, from, to));
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="profitability-${from}-${to}.xlsx"`).send(pf.profitabilityXlsx(r));
  });

  app.get('/v1/profitability/costs', async (req) => {
    const p = await reader(req);
    const { from, to } = range(req);
    return tenant(p, (db) => pf.listCosts(db, from, to));
  });

  app.post('/v1/groups/:id/costs', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'finance.write');
    const input = S.GroupCostInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => pf.addGroupCost(db, p, idParam(req), input, clock.now())));
  });

  app.post('/v1/overhead-costs', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'finance.write');
    const input = S.OverheadInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => pf.addOverhead(db, p, input, clock.now())));
  });

  app.put('/v1/rooms/:id/cost', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'finance.write');
    const input = S.RoomCostInput.parse(req.body);
    return tenant(p, (db) => pf.setRoomCost(db, p, idParam(req), input.hourlyCostCents));
  });
}
