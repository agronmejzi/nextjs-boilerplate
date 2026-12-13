/** Teaching exceptions (requirement 23): thresholds, explanations, review list, missed-class outcomes. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, hasPermission, requirePermission, tenantOf, type Principal } from '../auth';
import * as ex from '../services/exceptions';

interface Deps { database: Database; clock: Clock; today: () => string }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerExceptionRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);

  app.get('/v1/exceptions/settings', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    return tenant(p, ex.getSettings);
  });

  app.put('/v1/exceptions/settings', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = S.ExceptionSettingsInput.parse(req.body);
    return tenant(p, (db) => ex.saveSettings(db, p, input));
  });

  /** Reviewers see every teacher; a teacher sees only their own classes. */
  app.get('/v1/exceptions', async (req) => {
    const p = await auth(req);
    const q = req.query as { from?: string; to?: string; open?: string; teacherId?: string };
    const to = q.to ? S.isoDate.parse(q.to) : today();
    const from = q.from ? S.isoDate.parse(q.from) : `${to.slice(0, 7)}-01`;
    let teacherId = q.teacherId ? S.uuid.parse(q.teacherId) : undefined;
    if (!hasPermission(p, 'teaching.approve')) {
      requirePermission(p, 'sessions.operate_own');
      teacherId = p.teacherId ?? '00000000-0000-0000-0000-000000000000';
    }
    return tenant(p, (db) => ex.listExceptions(db, { from, to, teacherId, open: q.open === '1' }, clock.now()));
  });

  app.post('/v1/occurrences/:id/explanations', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'sessions.operate_own');
    const input = S.ExplanationInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => ex.addExplanation(db, p, idParam(req), input.body, clock.now())));
  });

  app.post('/v1/occurrences/:id/missed-review', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'teaching.approve');
    const input = S.MissedReviewInput.parse(req.body);
    return tenant(p, (db) => ex.reviewMissed(db, p, idParam(req), input, clock.now()));
  });
}
