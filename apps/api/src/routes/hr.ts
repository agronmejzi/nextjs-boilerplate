/** HR records, leave and substitution routes (requirements 25-28). Record-level rules live in services/hr.ts. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { badRequest } from '../errors';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import type { ObjectStorage } from '../storage';
import * as hr from '../services/hr';

interface Deps { database: Database; clock: Clock; storage: ObjectStorage; today: () => string }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);
const yearOf = (req: FastifyRequest, fallback: string) => {
  const y = Number((req.query as { year?: string }).year ?? fallback.slice(0, 4));
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw badRequest('invalid_year', 'Invalid year');
  return y;
};

export function registerHrRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, storage, today } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);

  // ------------------------------------------------------------ staff (25)
  app.get('/v1/staff', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'hr.read');
    return tenant(p, (db) => hr.listStaff(db, p, today()));
  });

  app.get('/v1/staff/:id', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, (db) => hr.getStaff(db, p, id));
  });

  app.post('/v1/staff/:id/profile', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'hr.manage');
    const id = idParam(req);
    const input = S.StaffProfileInput.parse(req.body ?? {});
    await tenant(p, (db) => hr.saveProfile(db, p, id, input));
    return { ok: true };
  });

  app.post('/v1/staff/:id/records', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'hr.manage');
    const id = idParam(req);
    const input = S.StaffRecordInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => hr.addStaffRecord(db, p, id, input, clock.now())));
  });

  app.post('/v1/staff-records/:id/files', { bodyLimit: 8_000_000 }, async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'hr.manage');
    const id = idParam(req);
    const input = S.StaffRecordFileInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => hr.addStaffRecordFile(db, p, storage, id, input, clock.now())));
  });

  app.get('/v1/staff-record-files/:id', async (req, reply) => {
    const p = await auth(req);
    const id = idParam(req);
    const f = await tenant(p, (db) => hr.staffRecordFileForRead(db, p, id));
    const data = await storage.get(f.storage_key);
    return reply
      .header('content-type', f.content_type)
      .header('content-disposition', `attachment; filename="${encodeURIComponent(f.file_name)}"`)
      .header('cache-control', 'no-store')
      .send(data);
  });

  app.post('/v1/teachers/:id/qualifications', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'hr.manage');
    const id = idParam(req);
    const { programIds } = S.QualificationsInput.parse(req.body ?? {});
    await tenant(p, (db) => hr.setQualifications(db, p, id, programIds));
    return { ok: true };
  });

  // ------------------------------------------------------------ leave (26, 27)
  app.get('/v1/leave-types', async (req) => {
    const p = await auth(req);
    return tenant(p, (db) => hr.listLeaveTypes(db, p.orgId));
  });

  app.post('/v1/leave-types', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'hr.manage');
    const input = S.LeaveTypeInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => hr.createLeaveType(db, p, input)));
  });

  app.get('/v1/leave-requests', async (req) => {
    const p = await auth(req);
    const q = req.query as { scope?: string; status?: string };
    const scope = q.scope === 'to_decide' || q.scope === 'all' ? q.scope : 'mine';
    const status = q.status && ['pending', 'info_requested', 'approved', 'declined', 'withdrawn', 'cancelled'].includes(q.status) ? q.status : undefined;
    return tenant(p, (db) => hr.listRequests(db, p, scope, today(), status));
  });

  app.post('/v1/leave-requests', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'leave.request');
    const input = S.LeaveRequestInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => hr.createLeaveRequest(db, p, storage, input, clock.now())));
  });

  app.get('/v1/leave-requests/:id', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, (db) => hr.getRequest(db, p, id, today()));
  });

  app.get('/v1/leave-requests/:id/impact', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, (db) => hr.requestImpact(db, p, id, today()));
  });

  app.post('/v1/leave-requests/:id/decision', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const input = S.LeaveDecisionInput.parse(req.body ?? {});
    return tenant(p, (db) => hr.decide(db, p, id, input, clock.now(), today()));
  });

  app.post('/v1/leave-requests/:id/respond', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const input = S.LeaveRespondInput.parse(req.body ?? {});
    return tenant(p, (db) => hr.respond(db, p, id, input, clock.now(), today()));
  });

  app.post('/v1/leave-requests/:id/withdraw', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, (db) => hr.withdraw(db, p, id, clock.now(), today()));
  });

  app.post('/v1/leave-requests/:id/cancel', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const { note } = S.LeaveCancelInput.parse(req.body ?? {});
    return tenant(p, (db) => hr.cancelApproved(db, p, id, note, clock.now(), today()));
  });

  app.get('/v1/leave-documents/:id', async (req, reply) => {
    const p = await auth(req);
    const id = idParam(req);
    const d = await tenant(p, (db) => hr.documentForRead(db, p, id, today()));
    const data = await storage.get(d.storage_key);
    return reply
      .header('content-type', d.content_type)
      .header('content-disposition', `attachment; filename="${encodeURIComponent(d.file_name)}"`)
      .header('cache-control', 'no-store')
      .send(data);
  });

  app.post('/v1/leave-delegations', async (req, reply) => {
    const p = await auth(req);
    const input = S.DelegationInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => hr.addDelegation(db, p, input, clock.now())));
  });

  app.get('/v1/staff/:id/leave-balances', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const year = yearOf(req, today());
    return tenant(p, (db) => hr.balances(db, p, id, year, today()));
  });

  app.get('/v1/staff/:id/leave-ledger', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const year = yearOf(req, today());
    return tenant(p, (db) => hr.ledger(db, p, id, year));
  });

  app.post('/v1/leave-ledger', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'hr.manage');
    const input = S.LeaveAdjustmentInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => hr.adjustBalance(db, p, input, clock.now())));
  });

  // ------------------------------------------------------------ substitution (28)
  app.get('/v1/substitutions', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'substitution.manage');
    const status = (req.query as { status?: string }).status;
    return tenant(p, (db) => hr.listSubstitutions(db, status && ['open', 'proposed', 'confirmed', 'uncovered'].includes(status) ? status : undefined));
  });

  app.get('/v1/substitutions/:id/candidates', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'substitution.manage');
    const id = idParam(req);
    return tenant(p, (db) => hr.substitutionCandidates(db, id));
  });

  app.post('/v1/substitutions/:id/propose', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'substitution.manage');
    const id = idParam(req);
    const input = S.ProposeSubstituteInput.parse(req.body ?? {});
    await tenant(p, (db) => hr.proposeSubstitute(db, p, id, input.teacherId, input.note, clock.now()));
    return { ok: true };
  });

  app.post('/v1/substitutions/:id/uncovered', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'substitution.manage');
    const id = idParam(req);
    const note = (req.body as { note?: string } | undefined)?.note;
    await tenant(p, (db) => hr.markUncovered(db, p, id, typeof note === 'string' ? note.slice(0, 500) : undefined));
    return { ok: true };
  });

  app.get('/v1/me/substitution-offers', async (req) => {
    const p = await auth(req);
    return tenant(p, (db) => hr.myOffers(db, p));
  });

  app.post('/v1/substitutions/:id/respond', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'sessions.operate_own');
    const id = idParam(req);
    const input = S.SubstitutionResponseInput.parse(req.body ?? {});
    return tenant(p, (db) => hr.respondToOffer(db, p, id, input.accept, input.note, clock.now()));
  });
}
