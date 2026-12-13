/** Online enrollment routes (requirement 35). Applicant calls carry `x-application-token`; staff calls a session. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import { maybeOne, type Database, type Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { ApiError } from '../errors';
import type { ObjectStorage } from '../storage';
import * as en from '../services/enrollment';

interface Deps { database: Database; clock: Clock; today: () => string; storage: ObjectStorage }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerEnrollmentRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today, storage } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

  const orgForKey = async (formKey: string) => {
    const orgId = await database.withUser(null, async (db) => (await maybeOne(db, `SELECT org_for_lead_form($1) AS id`, [formKey]))?.id as string | undefined);
    if (!orgId) throw new ApiError(404, 'unknown_form', 'Unknown form');
    return orgId;
  };
  /** The token alone identifies the application and its school; the id in the path must match it. */
  const applicant = async <T>(req: FastifyRequest, fn: (db: Db, appId: string) => Promise<T>) => {
    const token = String(req.headers['x-application-token'] ?? '');
    const row = token.length >= 20
      ? await database.withUser(null, async (db) => maybeOne(db, `SELECT * FROM application_for_token($1)`, [en.sha256(token)]))
      : null;
    if (!row || row.id !== idParam(req)) throw new ApiError(401, 'invalid_application_token', 'This application link is not valid. Resume with your email and code.');
    return database.withTenant({ orgId: row.org_id, userId: null }, (db) => fn(db, row.id));
  };

  // ---------------------------------------------------------------- public
  app.get('/v1/public/enrollment/options', limit(60), async (req) => {
    const { k } = req.query as { k?: string };
    const orgId = await orgForKey(z.string().min(16).max(100).parse(k));
    return database.withTenant({ orgId, userId: null }, (db) => en.enrollmentOptions(db, today()));
  });

  app.post('/v1/public/enrollment/applications', limit(10), async (req, reply) => {
    const input = S.StartApplicationInput.parse(req.body);
    if (input.website) return reply.status(202).send({ received: true });
    const orgId = await orgForKey(input.formKey);
    return reply.status(201).send(await database.withTenant({ orgId, userId: null }, (db) => en.startApplication(db, orgId, input, clock.now())));
  });

  app.post('/v1/public/enrollment/resume', limit(10), async (req) => {
    const input = S.ResumeApplicationInput.parse(req.body);
    const orgId = await orgForKey(input.formKey);
    return database.withTenant({ orgId, userId: null }, (db) => en.resumeApplication(db, input, clock.now()));
  });

  app.get('/v1/public/enrollment/applications/:id', limit(120), async (req) =>
    applicant(req, (db, id) => en.applicationView(db, id, today())));

  app.patch('/v1/public/enrollment/applications/:id', limit(120), async (req) => {
    const patch = S.ApplicationPatch.parse(req.body);
    return applicant(req, (db, id) => en.patchApplication(db, id, patch, clock.now(), today()));
  });

  app.post('/v1/public/enrollment/applications/:id/documents', { bodyLimit: 8_000_000, ...limit(20) }, async (req, reply) => {
    const input = S.ApplicationDocumentInput.parse(req.body);
    return reply.status(201).send(await applicant(req, (db, id) => en.addDocument(db, storage, id, input, clock.now())));
  });

  app.delete('/v1/public/enrollment/applications/:id/documents/:docId', limit(30), async (req) => {
    const docId = S.uuid.parse((req.params as { docId: string }).docId);
    return applicant(req, (db, id) => en.removeDocument(db, id, docId));
  });

  app.get('/v1/public/enrollment/applications/:id/contract', limit(60), async (req) =>
    applicant(req, async (db, id) => {
      const c = await en.contractFor(db, id, today());
      return { version: c.version, title: c.title, text: c.text, sha256: c.sha256, minor: c.minor };
    }));

  app.post('/v1/public/enrollment/applications/:id/sign', limit(20), async (req) => {
    const input = S.SignContractInput.parse(req.body);
    const client = { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') };
    return applicant(req, (db, id) => en.signContract(db, id, input, clock.now(), today(), client));
  });

  app.post('/v1/public/enrollment/applications/:id/submit', limit(10), async (req) => {
    const input = S.SubmitApplicationInput.parse(req.body);
    return applicant(req, (db, id) => en.submitApplication(db, storage, id, input, clock.now(), today()));
  });

  /** Sandbox card payment of the next installment. Labelled as a test payment; no card is charged. */
  app.post('/v1/public/enrollment/applications/:id/pay-sandbox', limit(10), async (req) =>
    applicant(req, (db, id) => en.paySandbox(db, id, clock.now())));

  // ---------------------------------------------------------------- staff
  const staff = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'admissions.manage');
    return p;
  };

  app.get('/v1/applications', async (req) => {
    const p = await staff(req);
    const { status } = req.query as { status?: string };
    return tenant(p, (db) => en.listApplications(db, status ? z.enum(S.APPLICATION_STATUSES).parse(status) : undefined));
  });

  app.get('/v1/applications/:id', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => en.staffApplication(db, idParam(req), today()));
  });

  app.post('/v1/applications/:id/complete', async (req) => {
    const p = await staff(req);
    requirePermission(p, 'students.write');
    requirePermission(p, 'enrollments.write');
    const input = S.CompleteApplicationInput.parse(req.body);
    return tenant(p, (db) => en.staffComplete(db, storage, p, idParam(req), input, clock.now(), today()));
  });

  app.post('/v1/applications/:id/reject', async (req) => {
    const p = await staff(req);
    const input = S.RejectApplicationInput.parse(req.body);
    return tenant(p, (db) => en.rejectApplication(db, p, idParam(req), input.reason, clock.now(), today()));
  });

  app.get('/v1/contract-templates', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => en.listContracts(db));
  });

  app.post('/v1/contract-templates', async (req, reply) => {
    const p = await staff(req);
    requirePermission(p, 'students.write');
    const input = S.ContractTemplateInput.parse(req.body);
    return reply.status(201).send(await tenant(p, (db) => en.publishContract(db, p, input, clock.now())));
  });
}
