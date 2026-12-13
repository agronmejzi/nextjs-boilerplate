/** Student wallet (requirement 41). Sandbox only: REAL_MONEY_ENABLED is false in @edu/shared. */
import type { FastifyInstance } from 'fastify';

import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database } from '../db';
import { authenticate, requirePermission, tenantOf } from '../auth';
import { forbidden } from '../errors';
import * as w from '../services/wallet';

export function registerWalletRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock; today: () => string }) {
  const { database, clock, today } = deps;
  const sid = (req: { params: unknown }) => S.uuid.parse((req.params as { id: string }).id);

  app.put('/v1/wallet/mode', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'wallet.manage');
    const { mode } = S.WalletModeInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), (db) => w.setMode(db, p, mode));
  });
  app.get('/v1/wallet/overview', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'wallet.manage');
    return database.withTenant(tenantOf(p), (db) => w.overview(db));
  });
  app.get('/v1/wallet/reconciliation', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'wallet.manage');
    const day = S.isoDate.optional().parse((req.query as { date?: string }).date) ?? today();
    return database.withTenant(tenantOf(p), (db) => w.reconciliation(db, day));
  });
  app.get('/v1/wallets/mine', async (req) => {
    const p = await authenticate(req, database, clock);
    if (!p.roles.includes('guardian')) throw forbidden('Guardians only');
    return database.withTenant(tenantOf(p), (db) => w.myWallets(db, p));
  });
  app.get('/v1/wallets/:id', async (req) => {
    const p = await authenticate(req, database, clock);
    return database.withTenant(tenantOf(p), (db) => w.walletView(db, p, sid(req)));
  });
  app.put('/v1/wallets/:id/limits', async (req) => {
    const p = await authenticate(req, database, clock);
    const input = S.WalletLimitsInput.parse(req.body ?? {});
    await database.withTenant(tenantOf(p), (db) => w.setLimits(db, p, sid(req), input, clock.now()));
    return { ok: true };
  });
  app.post('/v1/wallets/:id/topups', async (req, reply) => {
    const p = await authenticate(req, database, clock);
    const input = S.TopUpInput.parse(req.body ?? {});
    const r = await database.withTenant(tenantOf(p), (db) => w.topUp(db, p, sid(req), input, clock.now()));
    return reply.status(r.duplicate ? 200 : 201).send(r);
  });
  app.post('/v1/wallet/charges', async (req, reply) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'wallet.manage');
    const input = S.ChargeInput.parse(req.body ?? {});
    const r = await database.withTenant(tenantOf(p), (db) => w.charge(db, p, input, clock.now()));
    return reply.status(r.duplicate ? 200 : 201).send(r);
  });
  app.post('/v1/wallet/entries/:id/refund', async (req, reply) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'wallet.manage');
    const input = S.RefundInput.parse(req.body ?? {});
    const r = await database.withTenant(tenantOf(p), (db) => w.refund(db, p, sid(req), input, clock.now()));
    return reply.status(r.duplicate ? 200 : 201).send(r);
  });
}
