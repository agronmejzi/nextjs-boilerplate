/** Employee self-service routes (requirement 32). Access rules live in services/hr-cases.ts. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import { many, type Database, type Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import type { ObjectStorage } from '../storage';
import * as cases from '../services/hr-cases';

interface Deps { database: Database; clock: Clock; storage: ObjectStorage }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerHrCaseRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, storage } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);

  app.post('/v1/hr-cases', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'leave.request'); // staff only
    const input = S.HrCaseInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => cases.createCase(db, p, storage, input, clock.now())));
  });

  app.get('/v1/hr-cases', async (req) => {
    const p = await auth(req);
    const q = req.query as { scope?: string; status?: string };
    const scope = q.scope === 'assigned' || q.scope === 'all' ? q.scope : 'mine';
    const status = (S.HR_CASE_STATUSES as readonly string[]).includes(q.status ?? '') ? q.status : undefined;
    return tenant(p, (db) => cases.listCases(db, p, scope, status));
  });

  app.get('/v1/hr-cases/:id', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, (db) => cases.getCase(db, p, id));
  });

  app.post('/v1/hr-cases/:id/comments', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const input = S.HrCaseCommentInput.parse(req.body ?? {});
    return tenant(p, (db) => cases.comment(db, p, storage, id, input, clock.now()));
  });

  app.post('/v1/hr-cases/:id/status', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const input = S.HrCaseStatusInput.parse(req.body ?? {});
    return tenant(p, (db) => cases.setStatus(db, p, id, input, clock.now()));
  });

  app.post('/v1/hr-cases/:id/assign', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const input = S.HrCaseAssignInput.parse(req.body ?? {});
    return tenant(p, (db) => cases.assign(db, p, id, input, clock.now()));
  });

  app.post('/v1/hr-cases/:id/withdraw', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, (db) => cases.withdrawCase(db, p, id, clock.now()));
  });

  app.post('/v1/hr-cases/:id/counterpart', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const input = S.HrCaseCounterpartInput.parse(req.body ?? {});
    return tenant(p, (db) => cases.counterpartAnswer(db, p, id, input, clock.now()));
  });

  app.get('/v1/hr-case-attachments/:id', async (req, reply) => {
    const p = await auth(req);
    const id = idParam(req);
    const d = await tenant(p, (db) => cases.attachmentForRead(db, p, id));
    const data = await storage.get(d.storage_key);
    return reply
      .header('content-type', d.content_type)
      .header('content-disposition', `attachment; filename="${encodeURIComponent(d.filename)}"`)
      .header('cache-control', 'no-store')
      .send(data);
  });

  app.get('/v1/hr-cases/:id/letter.pdf', async (req, reply) => {
    const p = await auth(req);
    const id = idParam(req);
    const buf = await tenant(p, (db) => cases.employmentLetter(db, p, id, clock.now()));
    return reply.header('content-type', 'application/pdf').header('content-disposition', 'attachment; filename="vertetim-punesimi.pdf"').header('cache-control', 'no-store').send(buf);
  });

  /** Colleagues a staff member can name in a request (shift swap). Names only. */
  app.get('/v1/colleagues', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'leave.request');
    return tenant(p, (db) => many(
      db,
      `SELECT DISTINCT u.id, u.full_name AS "fullName" FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.status = 'active' AND m.role IN ('org_admin','manager','teacher','finance') AND u.id <> $1 ORDER BY 2`,
      [p.userId],
    ));
  });
}
