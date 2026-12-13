/** Student support routes (requirement 38). Everything needs support.manage. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import * as sup from '../services/support';

interface Deps { database: Database; clock: Clock; today: () => string }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerSupportRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const staff = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'support.manage');
    return p;
  };

  app.get('/v1/support/flags', async (req) => {
    const p = await staff(req);
    const q = z.object({ status: z.enum(['active', 'closed']).optional(), studentId: S.uuid.optional() }).parse(req.query);
    return tenant(p, (db) => sup.listFlags(db, q));
  });
  app.get('/v1/support/flags/:id', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => sup.getFlag(db, idParam(req)));
  });
  app.patch('/v1/support/flags/:id', async (req) => {
    const p = await staff(req);
    const input = S.SupportFlagUpdate.parse(req.body);
    return tenant(p, (db) => sup.updateFlag(db, p, idParam(req), input, clock.now()));
  });
  app.post('/v1/support/flags/:id/notes', async (req) => {
    const p = await staff(req);
    const input = S.SupportNoteInput.parse(req.body);
    return tenant(p, (db) => sup.addNote(db, p, idParam(req), input, clock.now()));
  });
  app.post('/v1/support/flags/:id/corrections', async (req) => {
    const p = await staff(req);
    const input = S.SupportCorrectionInput.parse(req.body);
    return tenant(p, (db) => sup.addCorrection(db, p, idParam(req), input, today(), clock.now()));
  });
  app.post('/v1/support/scan', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => sup.scanSchool(db, p.orgId, today(), clock.now()));
  });
  app.get('/v1/support/settings', async (req) => {
    const p = await staff(req);
    return tenant(p, async (db) => ({ settings: await sup.getSupportSettings(db), staff: await sup.supportStaff(db) }));
  });
  app.put('/v1/support/settings', async (req) => {
    const p = await staff(req);
    const input = S.SupportSettingsInput.parse(req.body);
    return tenant(p, (db) => sup.saveSupportSettings(db, p, input));
  });
}
