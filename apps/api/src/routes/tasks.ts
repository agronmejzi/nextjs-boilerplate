/** Staff task routes (requirement 43). tasks.use for own tasks; tasks.manage for everyone's, objectives and reports. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import type { ObjectStorage } from '../storage';
import * as tasks from '../services/tasks';

interface Deps { database: Database; clock: Clock; today: () => string; storage: ObjectStorage }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerTaskRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today, storage } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const user = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'tasks.use');
    return p;
  };
  const manager = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'tasks.manage');
    return p;
  };

  app.get('/v1/tasks', async (req) => {
    const p = await user(req);
    const q = z.object({
      scope: z.enum(['mine', 'all']).optional(), status: z.enum(S.TASK_STATUSES).optional(), assigneeUserId: S.uuid.optional(),
      objectiveId: S.uuid.optional(), q: z.string().trim().max(100).optional(),
    }).parse(req.query);
    return tenant(p, (db) => tasks.listTasks(db, p, today(), q));
  });
  app.post('/v1/tasks', async (req, reply) => {
    const p = await user(req);
    const input = S.TaskInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => tasks.createTask(db, p, input, clock.now()));
  });
  app.get('/v1/tasks/options', async (req) => {
    const p = await user(req);
    return tenant(p, async (db) => ({ staff: await tasks.staffList(db), objectives: await tasks.listObjectives(db, today()) }));
  });
  app.get('/v1/tasks/:id', async (req) => {
    const p = await user(req);
    return tenant(p, (db) => tasks.getTask(db, p, idParam(req), today()));
  });
  app.patch('/v1/tasks/:id', async (req) => {
    const p = await user(req);
    const input = S.TaskPatch.extend({ position: z.number().finite().optional() }).parse(req.body);
    return tenant(p, (db) => tasks.updateTask(db, p, idParam(req), input, today(), clock.now()));
  });
  app.post('/v1/tasks/:id/comments', async (req, reply) => {
    const p = await user(req);
    const input = S.TaskCommentInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => tasks.addComment(db, p, idParam(req), input.body, today(), clock.now()));
  });
  app.post('/v1/tasks/:id/files', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const p = await user(req);
    const input = S.TaskFileInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => tasks.addFile(db, p, storage, idParam(req), input, today(), clock.now()));
  });
  app.get('/v1/task-files/:id', async (req, reply) => {
    const p = await user(req);
    const f = await tenant(p, (db) => tasks.fileForRead(db, p, idParam(req), today()));
    const data = await storage.get(f.storage_key);
    return reply.header('content-type', f.content_type)
      .header('content-disposition', `attachment; filename="${encodeURIComponent(f.filename)}"`)
      .header('cache-control', 'no-store').send(data);
  });

  app.get('/v1/objectives', async (req) => {
    const p = await user(req);
    return tenant(p, (db) => tasks.listObjectives(db, today()));
  });
  app.post('/v1/objectives', async (req, reply) => {
    const p = await manager(req);
    const input = S.ObjectiveInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => tasks.saveObjective(db, p, null, input, clock.now()));
  });
  app.put('/v1/objectives/:id', async (req) => {
    const p = await manager(req);
    const input = S.ObjectiveInput.parse(req.body);
    return tenant(p, (db) => tasks.saveObjective(db, p, idParam(req), input, clock.now()));
  });

  app.get('/v1/task-reports', async (req) => {
    const p = await manager(req);
    return tenant(p, (db) => tasks.listReports(db));
  });
  /** The current week so far, computed live (the stored report for a week is written when it ends). */
  app.get('/v1/task-reports/current', async (req) => {
    const p = await manager(req);
    return tenant(p, (db) => tasks.buildReport(db, tasks.weekStart(today())));
  });
}
