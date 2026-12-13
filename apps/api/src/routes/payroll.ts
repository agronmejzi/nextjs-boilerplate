/** Pay periods, statements, payments, correction requests and exports (requirements 20, 21, 22). */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { badRequest } from '../errors';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import * as payroll from '../services/payroll';

interface Deps { database: Database; clock: Clock }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);
const monthParam = (req: FastifyRequest) => S.monthString.parse((req.params as { month: string }).month);

export function registerPayrollRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);

  app.post('/v1/approvals/teaching/bulk-approve', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'teaching.approve');
    const input = S.BulkApproveInput.parse(req.body ?? {});
    return tenant(p, (db) => payroll.bulkApprove(db, p, input.sessionIds, clock.now()));
  });

  // ------------------------------------------------------------ periods
  app.get('/v1/pay-periods/:month', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'compensation.read_all');
    const month = monthParam(req);
    return tenant(p, (db) => payroll.periodOverview(db, month));
  });

  app.post('/v1/pay-periods/:month/lock', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'payroll.manage');
    const month = monthParam(req);
    const input = S.LockPeriodInput.parse(req.body ?? {});
    return tenant(p, (db) => payroll.lockPeriod(db, p, month, input, clock.now()));
  });

  app.get('/v1/pay-periods/:month/export.xlsx', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'payroll.manage');
    const month = monthParam(req);
    const buf = await tenant(p, (db) => payroll.periodXlsx(db, p, month));
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="pay-${month}.xlsx"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });

  app.post('/v1/pay-adjustments', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'payroll.manage');
    const input = S.PayAdjustmentInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => payroll.addAdjustment(db, p, input, clock.now())));
  });

  app.post('/v1/pay-disbursements', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'payroll.manage');
    const input = S.DisbursementInput.parse(req.body ?? {});
    const r = await tenant(p, (db) => payroll.recordDisbursement(db, p, input, clock.now()));
    return reply.status(r.replayed ? 200 : 201).send(r);
  });

  app.post('/v1/pay-disbursements/:id/reverse', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'payroll.manage');
    const { reason } = S.DisbursementReversalInput.parse(req.body ?? {});
    const id = idParam(req);
    const r = await tenant(p, (db) => payroll.reverseDisbursement(db, p, id, reason, clock.now()));
    return reply.status(r.replayed ? 200 : 201).send(r);
  });

  // ------------------------------------------------------------ teacher views (own, or all with compensation.read_all)
  app.get('/v1/teachers/:id/pay-dashboard', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const year = Number((req.query as { year?: string }).year ?? clock.now().getUTCFullYear());
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest('invalid_year', 'Invalid year');
    return tenant(p, (db) => payroll.payDashboard(db, p, id, year, clock.now()));
  });

  app.get('/v1/teachers/:id/statements/:month', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const month = monthParam(req);
    return tenant(p, (db) => payroll.teacherStatement(db, p, id, month));
  });

  app.get('/v1/teachers/:id/statements/:month/pdf', async (req, reply) => {
    const p = await auth(req);
    const id = idParam(req);
    const month = monthParam(req);
    const buf = await tenant(p, (db) => payroll.statementPdf(db, p, id, month));
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', `attachment; filename="statement-${month}.pdf"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });

  // ------------------------------------------------------------ correction requests
  app.get('/v1/pay-corrections', async (req) => {
    const p = await auth(req);
    const q = req.query as { teacherId?: string; status?: string; month?: string };
    return tenant(p, (db) => payroll.listCorrections(db, p, {
      teacherId: q.teacherId ? S.uuid.parse(q.teacherId) : undefined,
      status: q.status && ['open', 'resolved', 'declined'].includes(q.status) ? q.status : undefined,
      month: q.month ? S.monthString.parse(q.month) : undefined,
    }));
  });

  app.post('/v1/pay-corrections', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'compensation.read_own');
    const input = S.CorrectionRequestInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => payroll.createCorrection(db, p, input, clock.now())));
  });

  app.post('/v1/pay-corrections/:id/answer', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'payroll.manage');
    const input = S.ResolveCorrectionInput.parse(req.body ?? {});
    const id = idParam(req);
    await tenant(p, (db) => payroll.resolveCorrection(db, p, id, input, clock.now()));
    return { ok: true };
  });
}
