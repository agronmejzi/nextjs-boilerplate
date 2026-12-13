/** Assets and inventory routes (requirement 42). Everything needs assets.manage. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import * as inv from '../services/assets';

interface Deps { database: Database; clock: Clock; today: () => string }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerAssetRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const staff = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'assets.manage');
    return p;
  };

  app.get('/v1/assets', async (req) => {
    const p = await staff(req);
    const q = z.object({
      q: z.string().trim().max(100).optional(), campusId: S.uuid.optional(), status: z.enum(S.ASSET_STATUSES).optional(),
      category: z.enum(S.ASSET_CATEGORIES).optional(), tag: z.string().trim().max(20).optional(),
    }).parse(req.query);
    return tenant(p, (db) => inv.listAssets(db, today(), q));
  });
  app.post('/v1/assets', async (req, reply) => {
    const p = await staff(req);
    const input = S.AssetInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => inv.createAsset(db, p, input, today(), clock.now()));
  });
  app.get('/v1/assets/staff', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => inv.staffList(db));
  });
  app.get('/v1/assets/alerts', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => inv.alerts(db, today()));
  });
  app.get('/v1/assets/labels.pdf', async (req, reply) => {
    const p = await staff(req);
    const ids = z.string().max(20000).parse((req.query as { ids?: string }).ids ?? '').split(',').filter(Boolean).map((x) => S.uuid.parse(x));
    const pdf = await tenant(p, (db) => inv.labelsPdf(db, ids));
    return reply.header('content-type', 'application/pdf').header('content-disposition', 'attachment; filename="asset-labels.pdf"').send(pdf);
  });
  app.get('/v1/assets/:id', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => inv.getAsset(db, idParam(req), today()));
  });
  app.put('/v1/assets/:id', async (req) => {
    const p = await staff(req);
    const input = S.AssetInput.parse(req.body);
    return tenant(p, (db) => inv.updateAsset(db, p, idParam(req), input, today(), clock.now()));
  });
  app.post('/v1/assets/:id/status', async (req) => {
    const p = await staff(req);
    const input = S.AssetStatusInput.parse(req.body);
    return tenant(p, (db) => inv.setStatus(db, p, idParam(req), input, today(), clock.now()));
  });
  app.post('/v1/assets/:id/events', async (req) => {
    const p = await staff(req);
    const input = S.AssetEventInput.parse(req.body);
    return tenant(p, (db) => inv.addEvent(db, p, idParam(req), input, clock.now()));
  });
  app.post('/v1/assets/:id/loan', async (req) => {
    const p = await staff(req);
    const input = S.LoanInput.parse(req.body);
    return tenant(p, (db) => inv.lend(db, p, idParam(req), input, today(), clock.now()));
  });
  app.post('/v1/assets/:id/return', async (req) => {
    const p = await staff(req);
    const input = S.ReturnInput.parse(req.body);
    return tenant(p, (db) => inv.returnLoan(db, p, idParam(req), input, today(), clock.now()));
  });
  app.get('/v1/stock-items', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => inv.listStock(db));
  });
  app.post('/v1/stock-items', async (req, reply) => {
    const p = await staff(req);
    const input = S.StockItemInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => inv.createStockItem(db, p, input, clock.now()));
  });
  app.post('/v1/stock-items/:id/movements', async (req) => {
    const p = await staff(req);
    const input = S.StockMovementInput.parse(req.body);
    return tenant(p, (db) => inv.moveStock(db, p, idParam(req), input, clock.now()));
  });
  app.get('/v1/stock-items/:id/movements', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => inv.stockHistory(db, idParam(req)));
  });
}
