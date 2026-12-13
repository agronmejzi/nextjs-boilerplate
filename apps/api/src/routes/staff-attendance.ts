/** Staff attendance routes (requirement 29). Rules live in services/staff-attendance.ts. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import * as sa from '../services/staff-attendance';
import { hrDashboard } from '../services/hr-dashboard';
import * as auto from '../services/hr-automation';

interface Deps { database: Database; clock: Clock; today: () => string }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerStaffAttendanceRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);

  app.get('/v1/me/shift', async (req) => {
    const p = await auth(req);
    return tenant(p, (db) => sa.mySummary(db, p, clock.now()));
  });

  app.post('/v1/me/shift-events', async (req, reply) => {
    const p = await auth(req);
    const input = S.SelfShiftEventInput.parse(req.body ?? {});
    const r = await tenant(p, (db) => sa.recordSelf(db, p, input, clock.now()));
    return reply.status(r.replayed ? 200 : 201).send(r);
  });

  app.get('/v1/staff-attendance/day', async (req) => {
    const p = await auth(req);
    const q = req.query as { date?: string };
    const date = q.date ? S.isoDate.parse(q.date) : today();
    return tenant(p, (db) => sa.dayBoard(db, p, date, clock.now()));
  });

  app.get('/v1/staff/:id/attendance', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const q = req.query as { from?: string; to?: string };
    const to = q.to ? S.isoDate.parse(q.to) : today();
    const from = q.from ? S.isoDate.parse(q.from) : `${to.slice(0, 8)}01`;
    return tenant(p, (db) => sa.personReport(db, p, id, from, to, clock.now()));
  });

  app.post('/v1/staff/:id/shift-settings', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'hr.manage');
    const id = idParam(req);
    const input = S.ShiftSettingsInput.parse(req.body ?? {});
    await tenant(p, (db) => sa.saveShiftSettings(db, p, id, input, today()));
    return { ok: true };
  });

  app.post('/v1/staff/:id/shift-events', async (req, reply) => {
    const p = await auth(req);
    const id = idParam(req);
    const input = S.ManualShiftEventInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => sa.recordManual(db, p, id, input, clock.now())));
  });

  app.post('/v1/shift-events/:id/void', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    const { note } = S.VoidShiftEventInput.parse(req.body ?? {});
    return tenant(p, (db) => sa.voidEvent(db, p, id, note, clock.now()));
  });

  app.get('/v1/overtime/pending', async (req) => {
    const p = await auth(req);
    const q = req.query as { from?: string; to?: string };
    const to = q.to ? S.isoDate.parse(q.to) : today();
    const from = q.from ? S.isoDate.parse(q.from) : `${to.slice(0, 8)}01`;
    return tenant(p, (db) => sa.pendingOvertime(db, p, from, to, clock.now()));
  });

  app.post('/v1/overtime/decisions', async (req, reply) => {
    const p = await auth(req);
    const input = S.OvertimeDecisionInput.parse(req.body ?? {});
    return reply.status(201).send(await tenant(p, (db) => sa.decideOvertime(db, p, input, clock.now())));
  });

  app.get('/v1/hr/dashboard', async (req) => {
    const p = await auth(req);
    const q = req.query as { date?: string };
    const date = q.date ? S.isoDate.parse(q.date) : today();
    return tenant(p, (db) => hrDashboard(db, p, date, clock.now()));
  });

  // ------------------------------------------------------------ automation (31)
  app.get('/v1/hr/reminders', async (req) => {
    const p = await auth(req);
    const q = req.query as { status?: string };
    const status = q.status === 'open' || q.status === 'done' ? q.status : undefined;
    return tenant(p, (db) => auto.listReminders(db, p, status, p.locale === 'en' ? 'en' : 'sq'));
  });

  app.post('/v1/hr/reminders/:id/done', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, (db) => auto.closeReminder(db, p, id, clock.now()));
  });

  const monthParam = (req: FastifyRequest) => S.monthString.parse((req.params as { month: string }).month);

  app.get('/v1/hr/monthly-summary/:month', async (req) => {
    const p = await auth(req);
    const month = monthParam(req);
    return tenant(p, (db) => auto.monthlySummary(db, p, month, clock.now()));
  });

  app.get('/v1/hr/monthly-summary/:month/export.xlsx', async (req, reply) => {
    const p = await auth(req);
    const month = monthParam(req);
    const buf = await tenant(p, (db) => auto.monthlySummaryXlsx(db, p, month, clock.now()));
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="staff-${month}.xlsx"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });
}
