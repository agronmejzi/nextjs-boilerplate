/** School transport (requirement 40). All paths are part of the transport module (subscription check in authenticate). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database } from '../db';
import { authenticate, requirePermission, tenantOf } from '../auth';
import * as tr from '../services/transport';

export function registerTransportRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock; today: () => string }) {
  const { database, clock, today } = deps;
  const id = (req: { params: unknown }) => S.uuid.parse((req.params as { id: string }).id);
  const day = (req: { query: unknown }) => S.isoDate.optional().parse((req.query as { date?: string }).date) ?? today();

  app.get('/v1/transport/setup', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'transport.manage');
    return database.withTenant(tenantOf(p), (db) => tr.setup(db));
  });
  for (const [path, schema, fn] of [
    ['vehicles', S.VehicleInput, tr.createVehicle],
    ['drivers', S.DriverInput, tr.createDriver],
    ['routes', S.RouteInput, tr.createRoute],
    ['assignments', S.AssignmentInput, tr.assignStudent],
  ] as const) {
    app.post(`/v1/transport/${path}`, async (req, reply) => {
      const p = await authenticate(req, database, clock);
      requirePermission(p, 'transport.manage');
      const input = (schema as { parse: (v: unknown) => any }).parse(req.body ?? {});
      return reply.status(201).send(await database.withTenant(tenantOf(p), (db) => (fn as any)(db, p, input, clock.now())));
    });
  }
  app.post('/v1/transport/assignments/:id/end', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'transport.manage');
    const { validTo } = z.object({ validTo: S.isoDate }).parse(req.body ?? {});
    await database.withTenant(tenantOf(p), (db) => tr.endAssignment(db, p, id(req), validTo));
    return { ok: true };
  });
  app.post('/v1/transport/fares', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'transport.manage');
    requirePermission(p, 'finance.write');
    const input = S.FareRunInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), (db) => tr.runFares(db, p, input));
  });

  // Trips: transport managers, or the driver of the route.
  app.get('/v1/transport/trips', async (req) => {
    const p = await authenticate(req, database, clock);
    return database.withTenant(tenantOf(p), (db) => tr.listTrips(db, p, day(req)));
  });
  app.get('/v1/transport/trips/:id', async (req) => {
    const p = await authenticate(req, database, clock);
    return database.withTenant(tenantOf(p), (db) => tr.tripDetail(db, p, id(req)));
  });
  app.post('/v1/transport/trips/:id/actions', async (req) => {
    const p = await authenticate(req, database, clock);
    const input = S.TripActionInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), (db) => tr.tripAction(db, p, id(req), input, clock.now()));
  });
  app.post('/v1/transport/trips/:id/location', async (req) => {
    const p = await authenticate(req, database, clock);
    const input = S.TripLocationInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), (db) => tr.recordLocation(db, p, id(req), input, clock.now()));
  });
  app.post('/v1/transport/trips/:id/scans', async (req) => {
    const p = await authenticate(req, database, clock);
    const input = S.TransportScanInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), (db) => tr.scan(db, p, id(req), input, clock.now()));
  });

  // Guardians: own children only.
  app.get('/v1/transport/my-children', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'timeline.read_linked');
    return database.withTenant(tenantOf(p), (db) => tr.guardianTrips(db, p, day(req), clock.now()));
  });
}
