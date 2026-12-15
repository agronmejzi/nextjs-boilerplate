/** Timetable generator routes (requirement 36). Planning needs schedule.write. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import * as gen from '../services/schedule-generator';

interface Deps { database: Database; clock: Clock; today: () => string }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerScheduleGeneratorRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const planner = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'schedule.write');
    return p;
  };

  app.get('/v1/schedule/generator/resources', async (req) => {
    const p = await planner(req);
    return tenant(p, (db) => gen.resources(db, today()));
  });
  app.put('/v1/schedule/generator/settings', async (req) => {
    const p = await planner(req);
    const input = S.ScheduleSettingsInput.parse(req.body);
    return tenant(p, (db) => gen.saveSettings(db, p, input));
  });
  app.put('/v1/rooms/:id/scheduling', async (req) => {
    const p = await planner(req);
    const input = S.RoomSchedulingInput.parse(req.body);
    await tenant(p, (db) => gen.setRoom(db, p, idParam(req), input));
    return { ok: true };
  });
  app.put('/v1/teachers/:id/scheduling', async (req) => {
    const p = await planner(req);
    const input = S.TeacherSchedulingInput.parse(req.body);
    await tenant(p, (db) => gen.setTeacher(db, p, idParam(req), input));
    return { ok: true };
  });
  app.put('/v1/groups/:id/scheduling', async (req) => {
    const p = await planner(req);
    const input = S.GroupSchedulingInput.parse(req.body);
    await tenant(p, (db) => gen.setGroup(db, p, idParam(req), input));
    return { ok: true };
  });

  app.get('/v1/schedule/drafts', async (req) => {
    const p = await planner(req);
    return tenant(p, (db) => gen.listDrafts(db));
  });
  app.post('/v1/schedule/drafts', async (req, reply) => {
    const p = await planner(req);
    const input = S.GenerateScheduleInput.parse(req.body);
    const draft = await tenant(p, (db) => gen.generate(db, p, input, clock.now()));
    return reply.status(draft.replayed ? 200 : 201).send(draft);
  });
  app.get('/v1/schedule/drafts/:id', async (req) => {
    const p = await planner(req);
    return tenant(p, (db) => gen.getDraft(db, idParam(req)));
  });
  app.put('/v1/schedule/drafts/:id/placements/:index', async (req) => {
    const p = await planner(req);
    const index = z.coerce.number().int().min(0).max(5000).parse((req.params as { index: string }).index);
    const input = S.EditPlacementInput.parse(req.body);
    return tenant(p, (db) => gen.editPlacement(db, p, idParam(req), index, input));
  });
  app.post('/v1/schedule/drafts/:id/review', async (req) => {
    const p = await planner(req);
    return tenant(p, (db) => gen.reviewDraft(db, p, idParam(req), clock.now()));
  });
  app.post('/v1/schedule/drafts/:id/publish', async (req) => {
    const p = await planner(req);
    return tenant(p, (db) => gen.publishDraft(db, p, idParam(req), clock.now()));
  });
  app.post('/v1/schedule/drafts/:id/discard', async (req) => {
    const p = await planner(req);
    return tenant(p, (db) => gen.discardDraft(db, p, idParam(req)));
  });
}
