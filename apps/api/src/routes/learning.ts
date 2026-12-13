/**
 * Learning and assessment routes (requirement 07). Permission checks here are
 * coarse; the per-group and per-student rules live in services/learning.ts.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { ApiError, forbidden } from '../errors';
import { authenticate, hasPermission, requirePermission, tenantOf, type Principal } from '../auth';
import { signFileLink, type ObjectStorage } from '../storage';
import { audit } from '../services/audit';
import * as learning from '../services/learning';

interface Deps { database: Database; clock: Clock; storage: ObjectStorage; fileLinkSecret: string }

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerLearningRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, storage, fileLinkSecret } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const staff = (p: Principal) => {
    if (!['learning.teach', 'learning.manage_all', 'learning.read_all'].some((x) => hasPermission(p, x as S.Permission))) throw forbidden();
  };
  const teach = (p: Principal) => {
    if (!hasPermission(p, 'learning.teach') && !hasPermission(p, 'learning.manage_all')) throw forbidden();
  };

  // ------------------------------------------------------------ scales
  app.get('/v1/grading-scales', async (req) => {
    const p = await auth(req);
    staff(p);
    return tenant(p, (db) => learning.listScales(db, p.orgId));
  });

  app.post('/v1/grading-scales', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'learning.manage_all');
    const input = S.GradingScaleInput.parse(req.body ?? {});
    reply.status(201);
    return tenant(p, (db) => learning.createScale(db, p, input));
  });

  // ------------------------------------------------------------ teacher side
  app.get('/v1/learning/groups', async (req) => {
    const p = await auth(req);
    staff(p);
    return tenant(p, (db) => learning.myGroups(db, p));
  });

  app.get('/v1/groups/:id/learning', async (req) => {
    const p = await auth(req);
    staff(p);
    return tenant(p, (db) => learning.groupLearning(db, p, idParam(req)));
  });

  app.post('/v1/groups/:id/lessons', async (req, reply) => {
    const p = await auth(req);
    teach(p);
    const input = S.LessonInput.parse(req.body ?? {});
    reply.status(201);
    return tenant(p, (db) => learning.createLesson(db, p, idParam(req), input, clock.now()));
  });

  app.post('/v1/lessons/:id/publish', async (req) => {
    const p = await auth(req);
    teach(p);
    return tenant(p, (db) => learning.publishLesson(db, p, idParam(req), clock.now()));
  });

  for (const owner of ['lesson', 'assessment'] as const) {
    app.post(`/v1/${owner}s/:id/files`, { bodyLimit: 8_000_000 }, async (req, reply) => {
      const p = await auth(req);
      teach(p);
      const input = S.LearningFileInput.parse(req.body ?? {});
      reply.status(201);
      return tenant(p, (db) => learning.addOwnerFile(db, p, storage, owner, idParam(req), input));
    });
  }

  app.post('/v1/groups/:id/assessments', async (req, reply) => {
    const p = await auth(req);
    teach(p);
    const input = S.AssessmentInput.parse(req.body ?? {});
    reply.status(201);
    return tenant(p, (db) => learning.createAssessment(db, p, idParam(req), input, clock.now()));
  });

  app.patch('/v1/assessments/:id', async (req) => {
    const p = await auth(req);
    teach(p);
    const input = S.AssessmentUpdateInput.parse(req.body ?? {});
    return tenant(p, (db) => learning.updateAssessment(db, p, idParam(req), input, clock.now()));
  });

  app.post('/v1/assessments/:id/publish', async (req) => {
    const p = await auth(req);
    teach(p);
    return tenant(p, (db) => learning.publishAssessment(db, p, idParam(req), clock.now()));
  });

  app.post('/v1/assessments/:id/cancel', async (req) => {
    const p = await auth(req);
    teach(p);
    return tenant(p, (db) => learning.cancelAssessment(db, p, idParam(req)));
  });

  app.get('/v1/assessments/:id/gradebook', async (req) => {
    const p = await auth(req);
    staff(p);
    return tenant(p, (db) => learning.gradebook(db, p, idParam(req)));
  });

  app.post('/v1/assessments/:id/grades', async (req) => {
    const p = await auth(req);
    teach(p);
    const input = S.DraftGradesInput.parse(req.body ?? {});
    return tenant(p, (db) => learning.saveDrafts(db, p, idParam(req), input, clock.now()));
  });

  app.post('/v1/assessments/:id/grades/publish', async (req) => {
    const p = await auth(req);
    teach(p);
    const input = S.PublishGradesInput.parse(req.body ?? {});
    return tenant(p, (db) => learning.publishGrades(db, p, idParam(req), input, clock.now()));
  });

  app.post('/v1/grades/:id/correction', async (req) => {
    const p = await auth(req);
    teach(p);
    const input = S.GradeCorrectionInput.parse(req.body ?? {});
    return tenant(p, (db) => learning.correctGrade(db, p, idParam(req), input, clock.now()));
  });

  app.get('/v1/question-bank', async (req) => {
    const p = await auth(req);
    const q = req.query as { programId?: string };
    return tenant(p, (db) => learning.listQuestions(db, p, q.programId ? S.uuid.parse(q.programId) : undefined));
  });

  app.post('/v1/question-bank', async (req, reply) => {
    const p = await auth(req);
    const input = S.QuestionInput.parse(req.body ?? {});
    reply.status(201);
    return tenant(p, (db) => learning.createQuestion(db, p, input, clock.now()));
  });

  app.post('/v1/question-bank/:id/archive', async (req) => {
    const p = await auth(req);
    return tenant(p, (db) => learning.archiveQuestion(db, p, idParam(req), clock.now()));
  });

  // ------------------------------------------------------------ student and guardian side
  app.get('/v1/me/student', async (req) => {
    const p = await auth(req);
    return tenant(p, async (db) => ({ studentId: await learning.ownStudentId(db, p) }));
  });

  app.get('/v1/students/:id/learning', async (req) => {
    const p = await auth(req);
    const id = idParam(req);
    return tenant(p, async (db) => {
      await learning.assertLearnerAccess(db, p, id);
      return learning.studentLearning(db, id, clock.now());
    });
  });

  app.get('/v1/assessments/:id/quiz', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'learning.submit');
    return tenant(p, (db) => learning.quizForStudent(db, p, idParam(req)));
  });

  app.post('/v1/assessments/:id/submissions', { bodyLimit: 25_000_000 }, async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'learning.submit');
    const input = S.SubmissionInput.parse(req.body ?? {});
    reply.status(201);
    return tenant(p, (db) => learning.submit(db, p, storage, idParam(req), input, clock.now()));
  });

  /** Short-lived link to a lesson, assessment or submission file, after an access check. */
  app.post('/v1/learning-files/:id/link', async (req) => {
    const p = await auth(req);
    const f = await tenant(p, async (db) => {
      const file = await learning.fileForRead(db, p, idParam(req));
      if (file.owner_type === 'submission') await audit(db, p.orgId, p.userId, 'learning_file.link_issued', 'learning_file', file.id);
      return file;
    });
    const expiresAt = new Date(clock.now().getTime() + 5 * 60_000);
    if (!f.storage_key.startsWith(`${p.orgId}/`)) throw new ApiError(404, 'not_found', 'File not found');
    return { url: `/v1/files/${signFileLink(fileLinkSecret, p.orgId, `lf:${f.id}`, expiresAt)}`, expiresAt: expiresAt.toISOString() };
  });
}
