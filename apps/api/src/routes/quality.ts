/** Quality assurance routes (requirement 44). quality.participate to answer and submit; quality.manage for the rest. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import * as qa from '../services/quality';

interface Deps { database: Database; clock: Clock; today: () => string }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerQualityRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const member = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'quality.participate');
    return p;
  };
  const manager = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'quality.manage');
    return p;
  };

  // Participants
  app.get('/v1/my/surveys', async (req) => {
    const p = await member(req);
    return tenant(p, (db) => qa.mySurveys(db, p, today()));
  });
  app.post('/v1/my/surveys/:id/response', async (req, reply) => {
    const p = await member(req);
    const input = S.SurveyAnswerInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => qa.respond(db, p, idParam(req), input.answers, today()));
  });
  app.get('/v1/my/feedback', async (req) => {
    const p = await member(req);
    return tenant(p, (db) => qa.myFeedback(db, p));
  });
  app.get('/v1/my/feedback/options', async (req) => {
    const p = await member(req);
    return tenant(p, (db) => qa.feedbackOptions(db, p));
  });
  app.post('/v1/feedback', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const p = await member(req);
    const input = S.FeedbackInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => qa.submitFeedback(db, p, input, today(), clock.now()));
  });
  app.get('/v1/my/instructor-feedback', async (req) => {
    const p = await member(req);
    return tenant(p, (db) => qa.myInstructorFeedback(db, p));
  });

  // Quality team
  app.get('/v1/quality/options', async (req) => {
    const p = await manager(req);
    return tenant(p, (db) => qa.qualityOptions(db));
  });
  app.get('/v1/surveys', async (req) => {
    const p = await manager(req);
    return tenant(p, (db) => qa.listSurveys(db));
  });
  app.post('/v1/surveys', async (req, reply) => {
    const p = await manager(req);
    const input = S.SurveyInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => qa.createSurvey(db, p, input, today(), clock.now()));
  });
  app.get('/v1/surveys/:id/results', async (req) => {
    const p = await manager(req);
    return tenant(p, (db) => qa.surveyResults(db, idParam(req)));
  });
  app.post('/v1/surveys/:id/close', async (req) => {
    const p = await manager(req);
    const { status } = z.object({ status: z.enum(['closed', 'cancelled']).default('closed') }).parse(req.body ?? {});
    return tenant(p, (db) => qa.closeSurvey(db, p, idParam(req), status, today()));
  });
  app.post('/v1/surveys/:id/actions', async (req, reply) => {
    const p = await manager(req);
    const input = S.QualityActionInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => qa.addAction(db, p, { kind: 'survey', id: idParam(req) }, input, clock.now()));
  });
  app.get('/v1/feedback', async (req) => {
    const p = await manager(req);
    const q = z.object({ status: z.enum(S.FEEDBACK_STATUSES).optional(), kind: z.enum(S.FEEDBACK_KINDS).optional(), campusId: S.uuid.optional() }).parse(req.query);
    return tenant(p, (db) => qa.listFeedback(db, q));
  });
  app.get('/v1/feedback/:id', async (req) => {
    const p = await manager(req);
    return tenant(p, (db) => qa.getFeedback(db, idParam(req)));
  });
  app.patch('/v1/feedback/:id', async (req) => {
    const p = await manager(req);
    const input = S.FeedbackUpdate.parse(req.body);
    return tenant(p, (db) => qa.updateFeedback(db, p, idParam(req), input, clock.now()));
  });
  app.post('/v1/feedback/:id/actions', async (req, reply) => {
    const p = await manager(req);
    const input = S.QualityActionInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => qa.addAction(db, p, { kind: 'feedback', id: idParam(req) }, input, clock.now()));
  });
  app.get('/v1/quality/actions', async (req) => {
    const p = await manager(req);
    return tenant(p, (db) => qa.listActions(db, today()));
  });
  app.get('/v1/quality/trends', async (req) => {
    const p = await manager(req);
    const { months } = z.object({ months: z.coerce.number().int().min(1).max(24).default(6) }).parse(req.query);
    return tenant(p, (db) => qa.trends(db, today(), months));
  });
}
