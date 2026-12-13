/** Group formation routes (requirement 37). Waitlist and proposals need admissions.manage; approval also groups.write. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import * as gf from '../services/group-formation';

interface Deps { database: Database; clock: Clock; today: () => string }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerGroupFormationRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const staff = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'admissions.manage');
    return p;
  };

  app.get('/v1/group-formation/options', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => gf.formationOptions(db));
  });
  app.get('/v1/waitlist', async (req) => {
    const p = await staff(req);
    const q = z.object({ programId: S.uuid.optional(), status: z.enum(['waiting', 'proposed', 'placed', 'withdrawn']).optional() }).parse(req.query);
    return tenant(p, (db) => gf.listWaitlist(db, q, today()));
  });
  app.post('/v1/waitlist', async (req, reply) => {
    const p = await staff(req);
    const input = S.WaitlistEntryInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => gf.addEntry(db, p, input, clock.now()));
  });
  app.patch('/v1/waitlist/:id', async (req) => {
    const p = await staff(req);
    const input = S.WaitlistEntryPatch.parse(req.body);
    return tenant(p, (db) => gf.updateEntry(db, p, idParam(req), input, clock.now()));
  });
  app.get('/v1/cohort-proposals', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => gf.listProposals(db));
  });
  app.post('/v1/cohort-proposals', async (req, reply) => {
    const p = await staff(req);
    const input = S.ProposeCohortsInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => gf.propose(db, p, input, clock.now()));
  });
  app.get('/v1/cohort-proposals/:id', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => gf.getProposal(db, idParam(req)));
  });
  app.post('/v1/cohort-proposals/:id/move', async (req) => {
    const p = await staff(req);
    const input = S.MoveApplicantInput.parse(req.body);
    return tenant(p, (db) => gf.moveApplicant(db, p, idParam(req), input, clock.now()));
  });
  app.post('/v1/cohort-proposals/:id/approve', async (req) => {
    const p = await staff(req);
    requirePermission(p, 'groups.write');
    const input = S.ApproveProposalInput.parse(req.body ?? {});
    return tenant(p, (db) => gf.approve(db, p, idParam(req), input, clock.now(), today()));
  });
  app.post('/v1/cohort-proposals/:id/discard', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => gf.discard(db, p, idParam(req), clock.now()));
  });
}
