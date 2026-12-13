/** Career center (requirement 45). Part of the careers module (subscription check in authenticate). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { forbidden } from '../errors';
import * as c from '../services/careers';

export function registerCareerRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock; today: () => string; secret: string }) {
  const { database, clock, today, secret } = deps;
  const id = (req: { params: unknown }) => S.uuid.parse((req.params as { id: string }).id);
  const as = (perm: S.Permission) => async (req: Parameters<typeof authenticate>[0]) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, perm);
    return p;
  };
  const staff = as('careers.manage');
  const employer = as('careers.employer');
  const student = as('careers.apply');
  const run = <T>(p: Principal, fn: (db: Parameters<Parameters<Database['withTenant']>[1]>[0]) => Promise<T>) => database.withTenant(tenantOf(p), fn);

  // Staff
  app.get('/v1/careers/employers', async (req) => { const p = await staff(req); return run(p, (db) => c.listEmployers(db)); });
  app.post('/v1/careers/employers', async (req, reply) => {
    const p = await staff(req);
    const input = S.EmployerInput.parse(req.body ?? {});
    return reply.status(201).send(await run(p, (db) => c.createEmployer(db, p, input, clock.now())));
  });
  app.post('/v1/careers/employers/:id/verify', async (req) => {
    const p = await staff(req);
    const { note } = S.EmployerVerifyInput.parse(req.body ?? {});
    return run(p, (db) => c.verifyEmployer(db, p, id(req), note, clock.now()));
  });
  app.post('/v1/careers/employers/:id/suspend', async (req) => {
    const p = await staff(req);
    const { reason } = S.EmployerSuspendInput.parse(req.body ?? {});
    return run(p, (db) => c.suspendEmployer(db, p, id(req), reason));
  });
  app.get('/v1/careers/admin/vacancies', async (req) => { const p = await staff(req); return run(p, (db) => c.staffVacancies(db)); });
  app.post('/v1/careers/admin/vacancies/:id/close', async (req) => {
    const p = await staff(req);
    const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body ?? {});
    return run(p, (db) => c.closeVacancy(db, p, id(req), true, reason));
  });
  app.get('/v1/careers/admin/vacancies/:id/matches', async (req) => { const p = await staff(req); return run(p, (db) => c.vacancyMatches(db, id(req), clock.now())); });
  app.get('/v1/careers/admin/applications', async (req) => { const p = await staff(req); return run(p, (db) => c.staffApplications(db)); });
  app.get('/v1/careers/admin/placements', async (req) => {
    const p = await staff(req);
    const q = z.object({ from: S.isoDate.optional(), to: S.isoDate.optional() }).parse(req.query ?? {});
    const to = q.to ?? today();
    const from = q.from ?? `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`;
    return run(p, (db) => c.placementReport(db, from, to));
  });

  // Employers (the only /v1 area an employer account can reach)
  app.get('/v1/careers/employer', async (req) => { const p = await employer(req); return run(p, (db) => c.employerHome(db, p)); });
  app.post('/v1/careers/employer/vacancies', async (req, reply) => {
    const p = await employer(req);
    const input = S.VacancyInput.parse(req.body ?? {});
    return reply.status(201).send(await run(p, (db) => c.createVacancy(db, p, input, clock.now())));
  });
  app.post('/v1/careers/employer/vacancies/:id/close', async (req) => {
    const p = await employer(req);
    return run(p, (db) => c.closeVacancy(db, p, id(req), false, 'closed_by_employer'));
  });
  app.get('/v1/careers/employer/vacancies/:id/applications', async (req) => { const p = await employer(req); return run(p, (db) => c.employerApplications(db, p, id(req))); });
  app.post('/v1/careers/employer/applications/:id/status', async (req) => {
    const p = await employer(req);
    const input = S.EmployerStatusInput.parse(req.body ?? {});
    return run(p, (db) => c.employerSetStatus(db, p, id(req), input, clock.now()));
  });

  // Students
  app.get('/v1/careers/profile', async (req) => { const p = await student(req); return run(p, (db) => c.getProfile(db, p)); });
  app.put('/v1/careers/profile', async (req) => {
    const p = await student(req);
    const input = S.ProfileInput.parse(req.body ?? {});
    return run(p, (db) => c.saveProfile(db, p, input, clock.now()));
  });
  app.get('/v1/careers/vacancies', async (req) => { const p = await student(req); return run(p, (db) => c.studentVacancies(db, p, clock.now())); });
  app.get('/v1/careers/credentials', async (req) => { const p = await student(req); return run(p, (db) => c.myCredentials(db, p, secret)); });
  app.post('/v1/careers/vacancies/:id/apply', async (req, reply) => {
    const p = await student(req);
    const input = S.ApplyInput.parse(req.body ?? {});
    return reply.status(201).send(await run(p, (db) => c.apply(db, p, id(req), input, clock.now(), secret)));
  });
  app.get('/v1/careers/applications', async (req) => { const p = await student(req); return run(p, (db) => c.myApplications(db, p)); });
  app.post('/v1/careers/applications/:id/withdraw', async (req) => { const p = await student(req); return run(p, (db) => c.withdraw(db, p, id(req), clock.now())); });

  // Guardians of minors
  const guardian = async (req: Parameters<typeof authenticate>[0]) => {
    const p = await authenticate(req, database, clock);
    if (!p.roles.includes('guardian')) throw forbidden('Guardians only');
    return p;
  };
  app.get('/v1/careers/consents', async (req) => { const p = await guardian(req); return run(p, (db) => c.pendingConsents(db, p)); });
  app.post('/v1/careers/consents/:id', async (req) => {
    const p = await guardian(req);
    const input = S.ConsentInput.parse(req.body ?? {});
    return run(p, (db) => c.decideConsent(db, p, id(req), input, clock.now(), secret));
  });
}
