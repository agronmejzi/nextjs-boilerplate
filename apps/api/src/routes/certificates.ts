/** Certificate routes (requirement 39). Managing needs certificates.manage; holders and guardians read their own. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, hasPermission, requirePermission, tenantOf, type Principal } from '../auth';
import { notFound } from '../errors';
import { assertCanReadStudent } from '../services/students';
import * as cert from '../services/certificates';

interface Deps { database: Database; clock: Clock; today: () => string; secret: string }
const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

export function registerCertificateRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock, today, secret } = deps;
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const staff = async (req: FastifyRequest) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'certificates.manage');
    return p;
  };

  app.get('/v1/certificates/settings', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => cert.certificateSettings(db));
  });
  app.put('/v1/certificates/settings', async (req) => {
    const p = await staff(req);
    const input = S.CertificateSettingsInput.parse(req.body);
    return tenant(p, (db) => cert.saveCertificateSettings(db, p, input));
  });
  app.get('/v1/certificate-templates', async (req) => {
    const p = await staff(req);
    return tenant(p, (db) => cert.listTemplates(db));
  });
  app.post('/v1/certificate-templates', async (req, reply) => {
    const p = await staff(req);
    const input = S.CertificateTemplateInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => cert.createTemplate(db, p, input, clock.now()));
  });
  app.put('/v1/certificate-templates/:id', async (req) => {
    const p = await staff(req);
    const input = S.CertificateTemplateInput.parse(req.body);
    return tenant(p, (db) => cert.updateTemplate(db, p, idParam(req), input, clock.now()));
  });
  app.get('/v1/certificates', async (req) => {
    const p = await staff(req);
    const q = z.object({ studentId: S.uuid.optional(), q: z.string().trim().max(100).optional() }).parse(req.query);
    return tenant(p, (db) => cert.listCertificates(db, secret, today(), q));
  });
  app.post('/v1/certificates/issue', async (req, reply) => {
    const p = await staff(req);
    const input = S.IssueCertificatesInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => cert.issue(db, p, input, clock.now()));
  });
  app.post('/v1/certificates/:id/revoke', async (req) => {
    const p = await staff(req);
    const input = S.RevokeCertificateInput.parse(req.body);
    return tenant(p, (db) => cert.revoke(db, p, idParam(req), input.reason, clock.now()));
  });
  app.post('/v1/certificates/:id/renew', async (req, reply) => {
    const p = await staff(req);
    const input = S.RenewCertificateInput.parse(req.body);
    reply.code(201);
    return tenant(p, (db) => cert.renew(db, p, idParam(req), input.issuedOn, clock.now()));
  });

  // Holder (student), verified guardian, or staff.
  app.get('/v1/students/:id/certificates', async (req) => {
    const p = await authenticate(req, database, clock);
    const staffOk = hasPermission(p, 'certificates.manage') || hasPermission(p, 'students.read');
    return tenant(p, async (db) => {
      await assertCanReadStudent(db, p, idParam(req), staffOk);
      return (await cert.listCertificates(db, secret, today(), { studentId: idParam(req) })).filter((c) => staffOk || c.status !== 'superseded');
    });
  });
  app.get('/v1/certificates/:id/pdf', async (req, reply) => {
    const p = await authenticate(req, database, clock);
    const staffOk = hasPermission(p, 'certificates.manage') || hasPermission(p, 'students.read');
    const out = await tenant(p, async (db) => {
      const c = await db.query(`SELECT student_id FROM certificates WHERE id = $1`, [idParam(req)]);
      if (!c.rowCount) throw notFound('Certificate');
      await assertCanReadStudent(db, p, c.rows[0].student_id, staffOk);
      return cert.certificatePdf(db, secret, idParam(req), p.locale === 'en' ? 'en' : 'sq', today());
    });
    return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${out.filename}"`)
      .header('cache-control', 'no-store').send(out.pdf);
  });

  // Public verification: the token is the only key; an unknown or forged token gets the same 404.
  app.get('/v1/public/certificates/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const token = z.string().max(80).parse((req.params as { token: string }).token);
    const r = await cert.publicVerify(database, secret, token, today());
    if (!r) throw notFound('Certificate');
    return r;
  });
}
