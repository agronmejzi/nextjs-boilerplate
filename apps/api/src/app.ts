import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import * as S from '@edu/shared';
import { Database, many, maybeOne } from './db';
import { ApiError, forbidden } from './errors';
import { systemClock, type Clock } from './clock';
import {
  authenticate,
  createSession,
  hasPermission,
  hashToken,
  resolveSession,
  requirePermission,
  tenantOf,
  verifyPassword,
  type Principal,
} from './auth';
import * as students from './services/students';
import * as schedule from './services/schedule';
import * as teaching from './services/teaching';
import * as finance from './services/finance';
import * as compensation from './services/compensation';
import * as notifications from './services/notifications';
import { registerPlatformRoutes } from './routes/platform';
import { registerLearningRoutes } from './routes/learning';
import { registerAssistantRoutes } from './routes/assistant';
import { registerPayrollRoutes } from './routes/payroll';
import { registerHrRoutes } from './routes/hr';
import { registerStaffAttendanceRoutes } from './routes/staff-attendance';
import { registerVerificationRoutes } from './routes/verification';
import { registerExceptionRoutes } from './routes/exceptions';
import { registerProfitabilityRoutes } from './routes/profitability';
import { registerHrCaseRoutes } from './routes/hr-cases';
import { registerAdmissionsRoutes } from './routes/admissions';
import { registerEnrollmentRoutes } from './routes/enrollment';
import { registerScheduleGeneratorRoutes } from './routes/schedule-generator';
import { registerGroupFormationRoutes } from './routes/group-formation';
import { registerSupportRoutes } from './routes/support';
import { registerCertificateRoutes } from './routes/certificates';
import { registerAssetRoutes } from './routes/assets';
import { registerTaskRoutes } from './routes/tasks';
import { registerQualityRoutes } from './routes/quality';
import { registerMorningReportRoutes } from './routes/morning-report';
import { registerAnalyticsRoutes } from './routes/analytics';
import { registerBillingRoutes } from './routes/billing';
import { registerTemplateRoutes } from './routes/templates';
import { registerSetupRoutes } from './routes/setup';
import { registerTransportRoutes } from './routes/transport';
import { registerWalletRoutes } from './routes/wallet';
import { registerCareerRoutes } from './routes/careers';
import { registerSiteRoutes } from './routes/site';
import { redeemInvitation } from './services/invitations';
import { decryptSecret, encryptSecret, newTotpSecret, otpauthUrl, verifyTotp } from './mfa';
import * as calendar from './services/calendar';
import * as records from './services/records';
import * as campus from './services/campus';
import * as infocenter from './services/infocenter';
import { dashboard } from './services/dashboard';
import { audit } from './services/audit';
import { type MessagingProvider } from './messaging';
import { demoModeFromEnv } from './config';
import { assertNotLocked, clearFailures, recordFailure } from './login-throttle';
import { signFileLink, storageFromEnv, verifyFileLink, type ObjectStorage } from './storage';

/** Release label of this API build; the web shows it beside its own on /version. */
export const API_RELEASE = S.RELEASE;

export interface AppOptions {
  database: Database;
  clock?: Clock;
  sandboxWebhookSecret: string;
  logger?: boolean;
  /** Process the outbox right after each request (dev/test). Production runs the worker separately. */
  inlineOutbox?: boolean;
  /** Private file storage (defaults to the local driver under STORAGE_DIR). */
  storage?: ObjectStorage;
  /** HMAC secret for short-lived file links. */
  fileLinkSecret?: string;
  /** Message provider (sandbox by default; nothing is really sent). */
  messaging?: MessagingProvider;
  /**
   * Whether the synthetic ".test" demo accounts may sign in (DEF-04). Default: DEMO_MODE=true, or any NODE_ENV other
   * than production (local development and tests). A pilot or production API leaves DEMO_MODE unset.
   */
  demoMode?: boolean;
}

/**
 * DEF-21: proxy trust limited to the known topology. A hop count ("1" on Render: one platform proxy) or an address list
 * ("loopback,10.0.0.0/8"). "true" used to trust every X-Forwarded-For entry, so a client could pick its own IP (bypassing
 * the per-IP sign-in limit and faking the school network); it now means one hop.
 */
export function trustProxyFrom(value: string | undefined): string | false | ((address: string, hop: number) => boolean) {
  const tp = (value ?? '').trim();
  if (tp === '' || tp === 'false' || tp === '0') return false;
  const hops = tp === 'true' ? 1 : /^\d+$/.test(tp) ? Number(tp) : null;
  // Trust exactly `hops` proxies: req.ip is then the address the nearest proxy saw, never a client-supplied entry.
  if (hops !== null) return (_address: string, hop: number) => hop < hops;
  return tp;
}

/**
 * DEF-18: browsers may call the API only from the configured web origins (CORS_ORIGINS, comma-separated; an entry
 * starting with "." allows that domain's subdomains). Default: WEB_URL, plus localhost outside production. Requests
 * without an Origin header (mobile app, server-to-server, webhooks) are not affected by CORS.
 */
export function corsOriginCheck(env: NodeJS.ProcessEnv = process.env): (origin: string | undefined) => boolean {
  const list = (env.CORS_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!list.length) {
    if (env.WEB_URL) list.push(new URL(env.WEB_URL).origin);
    if (env.NODE_ENV !== 'production') list.push('http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3100', 'http://localhost:8081');
  }
  return (origin) => {
    if (!origin) return true;
    let host: string;
    try { host = new URL(origin).host; } catch { return false; }
    return list.some((e) => (e.startsWith('.') ? host.endsWith(e) && new URL(origin).protocol === 'https:' : e.replace(/\/$/, '') === origin));
  };
}

/** Synthetic demo accounts use the reserved .test domain (RFC 2606); no real person can own one. */
export const isDemoEmail = (email: string) => /\.test$/i.test(email.trim());
export { demoModeFromEnv };

function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data ?? {});
}

/** Local calendar date for the pilot time zone (Europe/Belgrade covers Kosovo). */
export function localDate(at: Date, tz = 'Europe/Belgrade'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const { database } = opts;
  const clock = opts.clock ?? systemClock;
  const demoMode = opts.demoMode ?? demoModeFromEnv();
  // Behind a reverse proxy set TRUST_PROXY to the proxy addresses (e.g. "loopback,uniquelocal" or "10.0.0.0/8")
  // so req.ip is the client's address, which the school-network verification method relies on.
  // "true"/"false" are booleans (e.g. one platform proxy in front, as on Render); anything else is an address list.
  const trustProxy = trustProxyFrom(process.env.TRUST_PROXY);
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_000_000, maxParamLength: 400, trustProxy });

  const originAllowed = corsOriginCheck();
  await app.register(cors, {
    origin: (origin, cb) => cb(null, originAllowed(origin)),
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type', 'x-org-id', 'x-device-key', 'x-application-token'],
  });
  await app.register(rateLimit, { global: false });

  // Keep the raw body for webhook signature verification.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: string }).rawBody = body as string;
    if (!body) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ApiError(400, 'invalid_json', 'Request body is not valid JSON'), undefined);
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: 'validation_failed', message: 'Some fields are invalid', details: err.flatten() } });
    }
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const pgCode = (err as { code?: string }).code;
    if (pgCode === '23P01') {
      return reply.status(409).send({ error: { code: 'schedule_conflict', message: 'The room or teacher is already booked at that time' } });
    }
    if (pgCode === '23505') {
      return reply.status(409).send({ error: { code: 'duplicate', message: 'This record already exists' } });
    }
    if ((err as { statusCode?: number }).statusCode === 429) {
      return reply.status(429).send({ error: { code: 'rate_limited', message: 'Too many attempts. Try again shortly.' } });
    }
    req.log.error(err);
    if (process.env.DEBUG_ERRORS) console.error(err);
    if (process.env.DEBUG_ERRORS) console.error(err);
    return reply.status(500).send({ error: { code: 'internal', message: 'Unexpected error' } });
  });

  if (opts.inlineOutbox) {
    app.addHook('onResponse', async (req) => {
      if (req.method !== 'GET') {
        await notifications.drainOutbox(database, clock.now()).catch((e) => req.log.error(e));
        await notifications.deliverQueued(database, clock.now(), messaging).catch((e) => req.log.error(e));
      }
    });
  }

  const auth = async (req: FastifyRequest): Promise<Principal> => {
    req.principal = await authenticate(req, database, clock);
    return req.principal;
  };
  const tenant = <T>(p: Principal, fn: (db: import('./db').Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);
  const today = () => localDate(clock.now());
  const messaging = opts.messaging ?? notifications.defaultProvider;
  const storage = opts.storage ?? storageFromEnv().storage;
  const fileLinkSecret = opts.fileLinkSecret ?? process.env.FILE_LINK_SECRET ?? `dev-file-links:${opts.sandboxWebhookSecret}`;

  // ------------------------------------------------------------ health & auth
  app.get('/health', async () => {
    await database.pool.query('SELECT 1');
    return { ok: true, time: clock.now().toISOString() };
  });

  // Which revision this API runs, so a web build can check it talks to the same release (staging, docs/STAGING.md).
  // Public on purpose: it holds only the commit, branch, environment label and latest migration, never configuration.
  app.get('/version', async () => {
    const m = await database.pool.query<{ name: string | null }>('SELECT latest_migration() AS name');
    return {
      release: API_RELEASE,
      revision: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || 'local',
      branch: process.env.RENDER_GIT_BRANCH || process.env.GIT_BRANCH || null,
      environment: process.env.APP_ENVIRONMENT || (demoMode ? 'demo' : 'unspecified'),
      latestMigration: m.rows[0]?.name ?? null,
    };
  });

  app.post('/v1/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const input = parse(S.LoginInput, req.body);
    if (!demoMode && isDemoEmail(input.email)) {
      throw new ApiError(403, 'demo_account_disabled', 'Demo accounts are disabled in this environment');
    }
    // DEF-21: per-account throttling on top of the per-IP limit, so rotating addresses does not help guessing.
    await assertNotLocked(database.pool, 'password', input.email, clock.now());
    return database.withUser(null, async (db) => {
      const user = await maybeOne(db, `SELECT id, password_hash, mfa_enabled_at FROM users WHERE lower(email) = lower($1)`, [input.email]);
      const ok = await verifyPassword(input.password, user?.password_hash ?? null);
      if (!user || !ok) {
        await recordFailure(database.pool, 'password', input.email, clock.now());
        throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect');
      }
      await clearFailures(database.pool, 'password', input.email);
      const mfaRequired = !!user.mfa_enabled_at;
      const token = await createSession(db, user.id, clock, { mfaPending: mfaRequired, userAgent: req.headers['user-agent'] });
      if (mfaRequired) return { token, mfaRequired: true };
      await db.query("SELECT set_config('app.user_id', $1, true)", [user.id]);
      return { token, mfaRequired: false, me: await loadMe(db, user.id) };
    });
  });

  app.post('/v1/auth/logout', async (req) => {
    const header = req.headers.authorization ?? '';
    if (header.startsWith('Bearer ')) {
      await database.pool.query(`UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1`, [hashToken(header.slice(7))]);
    }
    return { ok: true };
  });

  app.get('/v1/me', async (req) => {
    return database.withUser(null, async (db) => {
      const sr = await resolveSession(db, req, clock);
      return { ...(await loadMe(db, sr.userId)), mfaEnabled: sr.mfaEnabled };
    });
  });

  /** Second step of sign-in. Each code is accepted once (replay protection). */
  app.post('/v1/auth/mfa/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { code } = parse(S.MfaCodeInput, req.body);
    return database.withUser(null, async (db) => {
      const sr = await resolveSession(db, req, clock, true);
      await assertNotLocked(database.pool, 'mfa', sr.userId, clock.now());
      const u = await maybeOne(db, `SELECT mfa_secret_enc, mfa_last_step FROM users WHERE id = $1 FOR UPDATE`, [sr.userId]);
      if (!u?.mfa_secret_enc) throw new ApiError(409, 'mfa_not_enabled', 'Two-factor authentication is not enabled');
      const step = verifyTotp(decryptSecret(u.mfa_secret_enc), code, clock.now());
      if (step === null || (u.mfa_last_step != null && step <= Number(u.mfa_last_step))) {
        await recordFailure(database.pool, 'mfa', sr.userId, clock.now());
        throw new ApiError(401, 'invalid_code', 'The code is not valid');
      }
      await clearFailures(database.pool, 'mfa', sr.userId);
      await db.query(`UPDATE users SET mfa_last_step = $2 WHERE id = $1`, [sr.userId, step]);
      await db.query(`UPDATE auth_sessions SET mfa_pending = false WHERE id = $1`, [sr.sessionId]);
      return { me: await loadMe(db, sr.userId) };
    });
  });

  app.post('/v1/auth/mfa/enroll', async (req) => {
    return database.withUser(null, async (db) => {
      const sr = await resolveSession(db, req, clock);
      if (sr.mfaEnabled) throw new ApiError(409, 'mfa_already_enabled', 'Two-factor authentication is already enabled');
      const secret = newTotpSecret();
      const u = await maybeOne(db, `UPDATE users SET mfa_pending_secret_enc = $2 WHERE id = $1 RETURNING email`, [sr.userId, encryptSecret(secret)]);
      return { secret, otpauthUrl: otpauthUrl(secret, u.email) };
    });
  });

  app.post('/v1/auth/mfa/activate', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { code } = parse(S.MfaCodeInput, req.body);
    return database.withUser(null, async (db) => {
      const sr = await resolveSession(db, req, clock);
      const u = await maybeOne(db, `SELECT mfa_pending_secret_enc FROM users WHERE id = $1 FOR UPDATE`, [sr.userId]);
      if (!u?.mfa_pending_secret_enc) throw new ApiError(409, 'mfa_not_enrolling', 'Start enrollment first');
      const step = verifyTotp(decryptSecret(u.mfa_pending_secret_enc), code, clock.now());
      if (step === null) throw new ApiError(401, 'invalid_code', 'The code is not valid');
      await db.query(
        `UPDATE users SET mfa_secret_enc = mfa_pending_secret_enc, mfa_pending_secret_enc = NULL, mfa_enabled_at = $2, mfa_last_step = $3 WHERE id = $1`,
        [sr.userId, clock.now(), step],
      );
      // Other sessions were opened without the second factor: revoke them.
      await db.query(`UPDATE auth_sessions SET revoked_at = $3 WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, [sr.userId, sr.sessionId, clock.now()]);
      return { ok: true };
    });
  });

  app.post('/v1/auth/set-password', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const input = parse(S.SetPasswordInput, req.body);
    await database.withUser(null, (db) => redeemInvitation(db, input.token, input.password, clock.now()));
    return { ok: true };
  });

  app.get('/v1/auth/sessions', async (req) => {
    return database.withUser(null, async (db) => {
      const sr = await resolveSession(db, req, clock);
      const rows = await many(
        db,
        `SELECT id, created_at AS "createdAt", expires_at AS "expiresAt", user_agent AS "userAgent", mfa_pending AS "mfaPending"
         FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > $2 ORDER BY created_at DESC`,
        [sr.userId, clock.now()],
      );
      return rows.map((r) => ({ ...r, current: r.id === sr.sessionId }));
    });
  });

  app.post('/v1/auth/sessions/:id/revoke', async (req) => {
    const id = S.uuid.parse((req.params as { id: string }).id);
    return database.withUser(null, async (db) => {
      const sr = await resolveSession(db, req, clock);
      const r = await db.query(`UPDATE auth_sessions SET revoked_at = $3 WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [id, sr.userId, clock.now()]);
      if (!r.rowCount) throw new ApiError(404, 'not_found', 'Session not found');
      return { ok: true };
    });
  });

  // ------------------------------------------------------------ catalogue
  app.get('/v1/catalog', async (req) => {
    const p = await auth(req);
    if (!hasPermission(p, 'groups.read') && !hasPermission(p, 'students.read')) throw forbidden();
    return tenant(p, async (db) => ({
      campuses: await many(db, `SELECT id, name, timezone FROM campuses ORDER BY name`),
      programs: await many(db, `SELECT id, name FROM programs ORDER BY name`),
      rooms: await many(db, `SELECT id, name, campus_id AS "campusId", capacity FROM rooms ORDER BY name`),
      teachers: await many(db, `SELECT id, display_name AS "displayName", user_id AS "userId" FROM teachers ORDER BY display_name`),
      groups: await many(
        db,
        `SELECT g.id, g.name, p.name AS "programName", g.campus_id AS "campusId", g.capacity, g.fee_cents AS "feeCents",
                (SELECT count(*)::int FROM enrollments e WHERE e.group_id = g.id AND e.status = 'active') AS "enrolledCount"
         FROM groups g JOIN programs p ON p.id = g.program_id ORDER BY g.name`,
      ),
    }));
  });

  // ------------------------------------------------------------ students & guardians
  app.get('/v1/students', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'students.read');
    const query = req.query as { q?: string; page?: string; pageSize?: string };
    // DEF-07: with ?page the answer is one page with the exact total; without it, the full list (for pickers) up to a
    // ceiling, with the total in X-Total-Count and X-Truncated when the ceiling was reached (never silently cut).
    if (query.page !== undefined) {
      const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
      const pageSize = Math.min(200, Math.max(1, Math.trunc(Number(query.pageSize ?? 50)) || 50));
      const r = await tenant(p, (db) => students.listStudents(db, query.q || undefined, today(), { page, pageSize }));
      return { items: r.items, total: r.total, page, pageSize, pages: Math.max(1, Math.ceil(r.total / pageSize)) };
    }
    const r = await tenant(p, (db) => students.listStudents(db, query.q || undefined, today()));
    reply.header('x-total-count', String(r.total));
    if (r.total > r.items.length) reply.header('x-truncated', 'true');
    return r.items;
  });

  app.post('/v1/students', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'students.write');
    const input = parse(S.CreateStudentInput, req.body);
    const result = await tenant(p, (db) => students.createStudent(db, p, input));
    if ('duplicates' in result) {
      return reply.status(409).send({
        error: { code: 'possible_duplicate', message: 'A student with the same details may already exist. Confirm to create anyway.', details: result.duplicates },
      });
    }
    return reply.status(201).send(result.student);
  });

  app.get('/v1/students/:id', async (req) => {
    const p = await auth(req);
    const { id } = req.params as { id: string };
    S.uuid.parse(id);
    return tenant(p, async (db) => {
      await students.assertCanReadStudent(db, p, id, hasPermission(p, 'students.read'));
      return students.getStudent(db, id);
    });
  });

  app.post('/v1/students/:id/guardians', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'students.write');
    const { id } = req.params as { id: string };
    const input = parse(S.CreateGuardianLinkInput, req.body);
    // New guardian accounts get no password: they are invited to set one (phase 2). Demo seeds set passwords.
    const link = await tenant(p, (db) => students.addGuardian(db, p, S.uuid.parse(id), input, null));
    return reply.status(201).send(link);
  });

  app.post('/v1/guardian-links/:id/verify', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'guardians.verify');
    const input = parse(S.VerifyGuardianLinkInput, req.body);
    return tenant(p, (db) => students.verifyGuardian(db, p, S.uuid.parse((req.params as { id: string }).id), input, clock.now()));
  });

  app.post('/v1/guardian-links/:id/revoke', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'guardians.verify');
    return tenant(p, (db) => students.revokeGuardian(db, p, S.uuid.parse((req.params as { id: string }).id), clock.now()));
  });

  app.post('/v1/students/:id/enrollments', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'enrollments.write');
    const input = parse(S.EnrollInput, req.body);
    const r = await tenant(p, (db) => students.enrollStudent(db, p, S.uuid.parse((req.params as { id: string }).id), input, today()));
    return reply.status(201).send(r);
  });

  app.get('/v1/students/:id/timeline', async (req) => {
    const p = await auth(req);
    const id = S.uuid.parse((req.params as { id: string }).id);
    return tenant(p, async (db) => {
      await students.assertCanReadStudent(db, p, id, hasPermission(p, 'students.read'));
      return notifications.studentTimeline(db, id);
    });
  });

  // ------------------------------------------------- documents, contacts, import (01)
  app.post('/v1/students/:id/documents', { bodyLimit: 8_000_000 }, async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'students.write');
    const id = S.uuid.parse((req.params as { id: string }).id);
    const input = parse(S.UploadDocumentInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => records.uploadDocument(db, p, storage, id, input)));
  });

  app.get('/v1/students/:id/documents', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'students.read');
    const id = S.uuid.parse((req.params as { id: string }).id);
    return tenant(p, (db) => records.listDocuments(db, p, id));
  });

  /** Issues a 5-minute signed link. The download route itself needs no session, so links work in <img> and new tabs. */
  app.post('/v1/documents/:id/link', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'students.read');
    const id = S.uuid.parse((req.params as { id: string }).id);
    const doc = await tenant(p, async (db) => {
      const d = await records.loadDocumentForRead(db, p, id);
      await audit(db, p.orgId, p.userId, 'student_document.link_issued', 'student_document', d.id);
      return d;
    });
    const expiresAt = new Date(clock.now().getTime() + 5 * 60_000);
    return { url: `/v1/files/${signFileLink(fileLinkSecret, doc.org_id, doc.id, expiresAt)}`, expiresAt: expiresAt.toISOString() };
  });

  app.get('/v1/files/:token', async (req, reply) => {
    const v = verifyFileLink(fileLinkSecret, (req.params as { token: string }).token, clock.now());
    if (!v) throw new ApiError(404, 'not_found', 'This link is invalid or has expired');
    // The tenant comes from the signed link, and the row must belong to it (RLS), so a link cannot cross tenants.
    const doc = await database.withTenant({ orgId: v.orgId, userId: null }, async (db) => {
      if (!v.docId.startsWith('lf:')) return records.loadDocumentForRead(db, null, v.docId);
      // Learning files (lessons, assessments, submissions); access was checked when the link was issued.
      const f = await maybeOne(db, `SELECT id, org_id, filename, content_type, storage_key FROM learning_files WHERE id = $1`, [S.uuid.parse(v.docId.slice(3))]);
      if (!f) throw new ApiError(404, 'not_found', 'This link is invalid or has expired');
      return f as { id: string; org_id: string; filename: string; content_type: string; storage_key: string };
    });
    if (!doc.storage_key.startsWith(`${v.orgId}/`)) throw new ApiError(404, 'not_found', 'This link is invalid or has expired');
    const data = await storage.get(doc.storage_key);
    const inline = doc.content_type.startsWith('image/');
    return reply
      .header('content-type', doc.content_type)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .header('content-security-policy', 'sandbox')
      .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`)
      .send(data);
  });

  app.get('/v1/students/:id/contacts', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'students.read');
    return tenant(p, (db) => records.listContacts(db, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.post('/v1/students/:id/contacts', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'students.write');
    const input = parse(S.StudentContactInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => records.addContact(db, p, S.uuid.parse((req.params as { id: string }).id), input)));
  });

  app.post('/v1/students/import/preview', { bodyLimit: 2_500_000 }, async (req) => {
    const p = await auth(req);
    requirePermission(p, 'students.write');
    const input = parse(S.StudentImportInput, req.body);
    return tenant(p, (db) => records.previewImport(db, input));
  });

  app.post('/v1/students/import/commit', { bodyLimit: 2_500_000 }, async (req) => {
    const p = await auth(req);
    requirePermission(p, 'students.write');
    const input = parse(S.StudentImportInput, req.body);
    return tenant(p, (db) => records.commitImport(db, p, input));
  });

  app.get('/v1/guardian/children', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'timeline.read_linked');
    return tenant(p, (db) => students.listMyChildren(db, p));
  });

  // ------------------------------------------------------------ information centers, reports, dashboard (06, 14, 15, 17)
  const readableStudent = async (p: Principal, db: import('./db').Db, id: string) =>
    students.assertCanReadStudent(db, p, id, hasPermission(p, 'students.read'));

  app.get('/v1/students/:id/info-center', async (req) => {
    const p = await auth(req);
    const id = S.uuid.parse((req.params as { id: string }).id);
    return tenant(p, async (db) => {
      await readableStudent(p, db, id);
      return infocenter.studentInfo(db, id, clock.now(), today());
    });
  });

  app.get('/v1/students/:id/daily-report', async (req) => {
    const p = await auth(req);
    const id = S.uuid.parse((req.params as { id: string }).id);
    const q = req.query as { date?: string };
    const date = q.date ? S.isoDate.parse(q.date) : today();
    return tenant(p, async (db) => {
      await readableStudent(p, db, id);
      return infocenter.dailyReport(db, id, date, clock.now());
    });
  });

  app.get('/v1/teacher/info-center', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'sessions.operate_own');
    const q = req.query as { from?: string; to?: string };
    const from = q.from ? S.isoDate.parse(q.from) : today();
    const to = q.to ? S.isoDate.parse(q.to) : from;
    if (to < from) throw new ApiError(400, 'invalid_range', 'to must not be before from');
    return tenant(p, (db) => infocenter.teacherInfo(db, p, from, to, clock.now()));
  });

  app.get('/v1/announcements', async (req) => {
    const p = await auth(req);
    const all = (req.query as { all?: string }).all === '1' && hasPermission(p, 'announcements.write');
    return tenant(p, (db) => infocenter.listAnnouncements(db, p, clock.now(), { includePast: all }));
  });

  app.post('/v1/announcements', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'announcements.write');
    const input = parse(S.AnnouncementInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => infocenter.createAnnouncement(db, p, input, clock.now())));
  });

  app.post('/v1/announcements/:id/respond', async (req) => {
    const p = await auth(req);
    const input = parse(S.AnnouncementResponseInput, req.body);
    return tenant(p, (db) => infocenter.respond(db, p, S.uuid.parse((req.params as { id: string }).id), input, clock.now()));
  });

  app.get('/v1/announcements/:id/responses', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'announcements.write');
    return tenant(p, (db) => infocenter.announcementResponses(db, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.get('/v1/dashboard', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'dashboard.read');
    const q = req.query as Record<string, string | undefined>;
    const to = q.to ?? today();
    const input = parse(S.DashboardQuery, { from: q.from ?? `${to.slice(0, 8)}01`, to, campusId: q.campusId || undefined, programId: q.programId || undefined });
    return tenant(p, (db) => dashboard(db, p, input, clock.now(), today()));
  });

  // ------------------------------------------------------------ schedule
  app.post('/v1/schedule/series/preview', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = parse(S.CreateScheduleSeriesInput, req.body);
    return tenant(p, (db) => schedule.previewSeries(db, input));
  });

  app.post('/v1/schedule/series', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = parse(S.CreateScheduleSeriesInput, req.body);
    const s = await tenant(p, (db) => schedule.createSeries(db, p, input));
    return reply.status(201).send(s);
  });

  app.get('/v1/schedule/series', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.read');
    return tenant(p, (db) => schedule.listSeries(db));
  });

  app.get('/v1/occurrences', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.read');
    const q = req.query as { from?: string; to?: string; groupId?: string };
    const from = q.from ?? today();
    const to = q.to ?? from;
    // Teachers without the read-all permission only ever see their own classes.
    const teacherId = hasPermission(p, 'sessions.read_all') || hasPermission(p, 'schedule.write') ? null : p.teacherId;
    if (!teacherId && !hasPermission(p, 'sessions.read_all') && !hasPermission(p, 'schedule.write')) throw forbidden();
    return tenant(p, (db) => schedule.listOccurrences(db, { from, to, teacherId, groupId: q.groupId ?? null }));
  });

  app.get('/v1/teacher/me', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'sessions.operate_own');
    if (!p.teacherId) throw forbidden('No teacher profile');
    return { teacherId: p.teacherId };
  });

  app.get('/v1/teacher/today', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'sessions.operate_own');
    if (!p.teacherId) throw forbidden('No teacher profile');
    const date = (req.query as { date?: string }).date ?? today();
    return tenant(p, (db) => schedule.listOccurrences(db, { from: date, to: date, teacherId: p.teacherId }));
  });

  app.get('/v1/occurrences/:id', async (req) => {
    const p = await auth(req);
    const id = S.uuid.parse((req.params as { id: string }).id);
    return tenant(p, async (db) => {
      const o = await schedule.getOccurrence(db, id);
      if (o.teacherId !== p.teacherId && !hasPermission(p, 'sessions.read_all') && !hasPermission(p, 'schedule.write')) throw forbidden();
      return o;
    });
  });

  // ------------------------------------------------------------ calendar, closures, single-class changes
  app.get('/v1/calendar/closures', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.read');
    return tenant(p, (db) => calendar.listClosures(db));
  });

  app.post('/v1/calendar/closures/preview', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = parse(S.ClosureInput, req.body);
    return tenant(p, (db) => calendar.previewClosure(db, input));
  });

  app.post('/v1/calendar/closures', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = parse(S.ClosureInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => calendar.applyClosure(db, p, input, clock.now())));
  });

  app.post('/v1/occurrences/:id/reschedule', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = parse(S.MoveOccurrenceInput, req.body);
    return tenant(p, (db) => calendar.rescheduleOccurrence(db, p, S.uuid.parse((req.params as { id: string }).id), input));
  });

  app.get('/v1/occurrences/:id/makeup-options', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    return tenant(p, (db) => calendar.proposeMakeup(db, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.post('/v1/occurrences/:id/makeup', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = parse(S.MoveOccurrenceInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => calendar.createMakeup(db, p, S.uuid.parse((req.params as { id: string }).id), input)));
  });

  app.get('/v1/occurrences/:id/history', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.read');
    return tenant(p, (db) => calendar.occurrenceHistory(db, S.uuid.parse((req.params as { id: string }).id)));
  });

  // ------------------------------------------------------------ teaching sessions
  app.post('/v1/occurrences/:id/session-actions', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'sessions.operate_own');
    const input = parse(S.SessionActionInput, req.body);
    return tenant(p, (db) => teaching.sessionAction(db, p, S.uuid.parse((req.params as { id: string }).id), input, clock.now(), { ip: req.ip }));
  });

  app.get('/v1/occurrences/:id/roster', async (req) => {
    const p = await auth(req);
    return tenant(p, (db) => teaching.roster(db, p, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.post('/v1/occurrences/:id/attendance', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'attendance.confirm_own');
    const input = parse(S.ConfirmAttendanceInput, req.body);
    return tenant(p, (db) => teaching.confirmAttendance(db, p, S.uuid.parse((req.params as { id: string }).id), input, clock.now()));
  });

  app.get('/v1/approvals/teaching', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'teaching.approve');
    const q = req.query as { status?: string; teacherId?: string; groupId?: string; month?: string };
    const range = q.month ? S.monthBounds(S.monthString.parse(q.month)) : null;
    return tenant(p, (db) => teaching.listApprovals(db, {
      status: q.status || undefined,
      teacherId: q.teacherId ? S.uuid.parse(q.teacherId) : undefined,
      groupId: q.groupId ? S.uuid.parse(q.groupId) : undefined,
      from: range?.from, to: range?.to,
    }));
  });

  app.post('/v1/approvals/teaching/:id/approve', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'teaching.approve');
    const input = parse(S.ApproveSessionInput, req.body);
    return tenant(p, (db) => teaching.approveSession(db, p, S.uuid.parse((req.params as { id: string }).id), input.note || undefined, clock.now()));
  });

  app.post('/v1/approvals/teaching/:id/reject', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'teaching.approve');
    const input = parse(S.RejectSessionInput, req.body);
    await tenant(p, (db) => teaching.rejectSession(db, p, S.uuid.parse((req.params as { id: string }).id), input.note));
    return { ok: true };
  });

  // ------------------------------------------------------------ compensation
  app.post('/v1/compensation/rates', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'compensation.rates.write');
    const input = parse(S.CreateRateVersionInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => compensation.createRateVersion(db, p, input)));
  });

  app.get('/v1/teachers/:id/compensation', async (req) => {
    const p = await auth(req);
    const id = S.uuid.parse((req.params as { id: string }).id);
    return tenant(p, (db) => compensation.teacherCompensation(db, p, id));
  });

  app.get('/v1/teachers/:id/rates', async (req) => {
    const p = await auth(req);
    const id = S.uuid.parse((req.params as { id: string }).id);
    if (!(p.teacherId === id || hasPermission(p, 'compensation.read_all'))) throw forbidden("You cannot view another teacher's rates");
    return tenant(p, (db) => compensation.listRateVersions(db, id));
  });

  // ------------------------------------------------------------ finance
  app.get('/v1/finance/overview', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'finance.read');
    return tenant(p, (db) => finance.financeOverview(db));
  });

  app.get('/v1/invoices', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'finance.read');
    const studentId = (req.query as { studentId?: string }).studentId;
    return tenant(p, (db) => finance.listInvoices(db, studentId ? S.uuid.parse(studentId) : undefined));
  });

  app.get('/v1/invoices/:id', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'finance.read');
    return tenant(p, (db) => finance.getInvoice(db, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.post('/v1/payments', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'finance.write');
    const input = parse(S.RecordPaymentInput, req.body);
    const r = await tenant(p, (db) => finance.recordPayment(db, p, input));
    return reply.status(r.replayed ? 200 : 201).send(r);
  });

  app.post('/v1/payments/:id/reverse', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'finance.write');
    const input = parse(S.ReversePaymentInput, req.body);
    const r = await tenant(p, (db) => finance.reversePayment(db, p, S.uuid.parse((req.params as { id: string }).id), input, today()));
    return reply.status(r.replayed ? 200 : 201).send(r);
  });

  /** Sandbox card provider webhook: HMAC-SHA256 of the raw body in x-sandbox-signature. */
  const verifySandboxSignature = (req: FastifyRequest) => {
    const raw = (req as FastifyRequest & { rawBody?: string }).rawBody ?? '';
    const sig = String(req.headers['x-sandbox-signature'] ?? '');
    const expected = createHmac('sha256', opts.sandboxWebhookSecret).update(raw).digest('hex');
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      throw new ApiError(401, 'invalid_signature', 'Webhook signature verification failed');
    }
  };

  app.post('/v1/webhooks/sandbox-payments', async (req) => {
    verifySandboxSignature(req);
    const evt = parse(S.SandboxPaymentWebhook, req.body);
    const orgId = await database.withUser(null, async (db) => (await maybeOne(db, `SELECT resolve_org_id($1) AS id`, [evt.orgSlug]))?.id);
    if (!orgId) throw new ApiError(404, 'unknown_org', 'Unknown organization');
    return database.withTenant({ orgId, userId: null }, (db) => finance.applySandboxCardPayment(db, orgId, evt));
  });

  // ------------------------------------------------------------ campus presence (13)
  app.get('/v1/campus/devices', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'campus.attendance');
    return tenant(p, (db) => campus.listDevices(db));
  });

  app.post('/v1/campus/devices', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'campus.devices');
    const input = parse(S.CreateDeviceInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => campus.createDevice(db, p, input)));
  });

  app.post('/v1/campus/devices/:id/deactivate', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'campus.devices');
    return tenant(p, (db) => campus.deactivateDevice(db, p, S.uuid.parse((req.params as { id: string }).id)));
  });

  /** Adapter endpoint for scanners, card readers and access systems. Authenticated by device key, not a user session. */
  app.post('/v1/devices/scans', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req) => {
    const dev = await campus.authenticateDevice(database, req.headers['x-device-key'] as string | undefined);
    const input = parse(S.DeviceScanInput, req.body);
    return campus.ingestScans(database, dev, input, clock.now());
  });

  app.get('/v1/students/:id/credentials', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'campus.devices');
    return tenant(p, (db) => campus.listCredentials(db, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.post('/v1/students/:id/credentials', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'campus.devices');
    const input = parse(S.IssueCredentialInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => campus.issueCredential(db, p, S.uuid.parse((req.params as { id: string }).id), input)));
  });

  app.post('/v1/credentials/:id/revoke', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'campus.devices');
    return tenant(p, (db) => campus.revokeCredential(db, p, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.get('/v1/campus/presence', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'campus.attendance');
    const q = req.query as { campusId?: string; date?: string };
    const date = q.date ? S.isoDate.parse(q.date) : today();
    return tenant(p, (db) => campus.presence(db, S.uuid.parse(q.campusId), date, clock.now()));
  });

  app.post('/v1/campus/presence/manual', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'campus.attendance');
    const input = parse(S.ManualPresenceInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => campus.recordManual(db, p, input, clock.now())));
  });

  app.post('/v1/campus/presence/:id/void', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'campus.attendance');
    const input = parse(S.VoidPresenceInput, req.body);
    return tenant(p, (db) => campus.voidEvent(db, p, S.uuid.parse((req.params as { id: string }).id), input.reason, clock.now()));
  });

  // ------------------------------------------------------------ notifications inbox
  app.get('/v1/notifications', async (req) => {
    const p = await auth(req);
    const all = hasPermission(p, 'notifications.read_all') && (req.query as { scope?: string }).scope === 'all';
    return tenant(p, (db) => notifications.listNotifications(db, all ? null : p.userId, p.userId));
  });

  app.post('/v1/notifications/:id/read', async (req) => {
    const p = await auth(req);
    return tenant(p, (db) => notifications.markRead(db, p.userId, S.uuid.parse((req.params as { id: string }).id), clock.now()));
  });

  app.get('/v1/me/notification-preferences', async (req) => {
    const p = await auth(req);
    return tenant(p, (db) => notifications.getPreferences(db, p.userId));
  });

  app.post('/v1/me/notification-preferences', async (req) => {
    const p = await auth(req);
    const input = parse(S.NotificationPreferencesInput, req.body);
    return tenant(p, (db) => notifications.savePreferences(db, p, input));
  });

  // ------------------------------------------------------------ notification control center (09, 18)
  app.get('/v1/notification-rules', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.read_all');
    return tenant(p, (db) => notifications.effectiveRules(db));
  });

  app.post('/v1/notification-rules', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.manage');
    const input = parse(S.NotificationRuleInput, req.body);
    return tenant(p, (db) => notifications.saveRule(db, p, input));
  });

  app.get('/v1/notification-templates', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.read_all');
    return tenant(p, (db) => notifications.effectiveTemplates(db));
  });

  app.post('/v1/notification-templates', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.manage');
    const input = parse(S.NotificationTemplateInput, req.body);
    return tenant(p, (db) => notifications.saveTemplate(db, p, input));
  });

  app.post('/v1/notification-templates/reset', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.manage');
    const input = parse(S.NotificationTemplateInput.pick({ eventType: true, locale: true }), req.body);
    await tenant(p, (db) => notifications.resetTemplate(db, p, input.eventType, input.locale));
    return { ok: true };
  });

  app.get('/v1/notifications/log', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.read_all');
    const q = req.query as { status?: string; channel?: string };
    return tenant(p, (db) => notifications.deliveryLog(db, p.userId, { status: q.status || undefined, channel: q.channel || undefined }));
  });

  app.get('/v1/notifications/summary', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.read_all');
    const q = req.query as { from?: string; to?: string };
    const to = q.to ? S.isoDate.parse(q.to) : today();
    const from = q.from ? S.isoDate.parse(q.from) : `${to.slice(0, 8)}01`;
    return tenant(p, (db) => notifications.deliverySummary(db, from, to));
  });

  app.post('/v1/notifications/:id/retry', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.manage');
    return tenant(p, (db) => notifications.retry(db, p, S.uuid.parse((req.params as { id: string }).id)));
  });

  app.post('/v1/notifications/:id/correction', async (req, reply) => {
    const p = await auth(req);
    requirePermission(p, 'notifications.manage');
    const input = parse(S.CorrectionInput, req.body);
    return reply.status(201).send(await tenant(p, (db) => notifications.sendCorrection(db, p, S.uuid.parse((req.params as { id: string }).id), input.body, clock.now())));
  });

  /** Sandbox provider status callbacks (delivered / read / failed), signed like the payment webhook. */
  app.post('/v1/webhooks/sandbox-messaging', async (req) => {
    verifySandboxSignature(req);
    const evt = parse(S.MessagingStatusWebhook, req.body);
    return notifications.applyProviderStatus(database, evt);
  });

  app.get('/v1/audit', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'audit.read');
    return tenant(p, (db) =>
      many(db, `SELECT a.id, a.action, a.entity_type AS "entityType", a.entity_id AS "entityId", a.data, a.at, u.full_name AS "actorName"
                FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 200`),
    );
  });

  registerPlatformRoutes(app, { database, clock });
  registerLearningRoutes(app, { database, clock, storage, fileLinkSecret });
  registerAssistantRoutes(app, { database, clock, today });
  registerPayrollRoutes(app, { database, clock });
  registerHrRoutes(app, { database, clock, storage, today });
  registerStaffAttendanceRoutes(app, { database, clock, today });
  registerVerificationRoutes(app, { database, clock });
  registerExceptionRoutes(app, { database, clock, today });
  registerProfitabilityRoutes(app, { database, clock, today });
  registerHrCaseRoutes(app, { database, clock, storage });
  registerAdmissionsRoutes(app, { database, clock, today, webhookSecret: opts.sandboxWebhookSecret });
  registerEnrollmentRoutes(app, { database, clock, today, storage });
  registerScheduleGeneratorRoutes(app, { database, clock, today });
  registerGroupFormationRoutes(app, { database, clock, today });
  registerSupportRoutes(app, { database, clock, today });
  registerAssetRoutes(app, { database, clock, today });
  registerTaskRoutes(app, { database, clock, today, storage });
  registerQualityRoutes(app, { database, clock, today });
  registerMorningReportRoutes(app, { database, clock, today });
  registerAnalyticsRoutes(app, { database, clock, today });
  registerBillingRoutes(app, { database, clock });
  registerTemplateRoutes(app, { database, clock });
  registerSetupRoutes(app, { database, clock });
  registerTransportRoutes(app, { database, clock, today });
  registerWalletRoutes(app, { database, clock, today });
  registerCertificateRoutes(app, { database, clock, today, secret: process.env.CERTIFICATE_SECRET ?? `certificates:${fileLinkSecret}` });
  registerSiteRoutes(app, { database, clock, today });
  registerCareerRoutes(app, { database, clock, today, secret: process.env.CERTIFICATE_SECRET ?? `certificates:${fileLinkSecret}` });

  return app;
}

function templateLabels(template: string, settings: unknown) {
  const t = S.effectiveTemplate(template, S.TemplateSettings.safeParse(settings ?? {}).data);
  return { sq: S.termLabels(t.terms.sq), en: S.termLabelsEn(t.terms.en) };
}

async function loadMe(db: import('./db').Db, userId: string): Promise<S.Me> {
  const u = await maybeOne(db, `SELECT id, email, full_name, locale FROM users WHERE id = $1`, [userId]);
  const ms = await many(
    db,
    `SELECT o.id AS "orgId", o.name AS "orgName", o.slug AS "orgSlug", o.template, o.template_settings AS "templateSettings", array_agg(m.role ORDER BY m.role) AS roles
     FROM memberships m JOIN organizations o ON o.id = m.org_id AND o.status = 'active'
     WHERE m.user_id = $1 AND m.status = 'active' GROUP BY o.id ORDER BY o.name`,
    [userId],
  );
  const pa = await maybeOne(db, `SELECT is_platform_admin() AS ok`);
  const mods = new Map((await many(db, `SELECT * FROM my_org_modules()`)).map((r) => [r.org_id as string, r]));
  const memberships = ms.map(({ templateSettings, ...m }) => ({ ...m, labels: templateLabels(m.template, templateSettings), modules: (mods.get(m.orgId)?.modules as string[] | undefined) ?? [], subscriptionStatus: (mods.get(m.orgId)?.status as string | undefined) ?? null }));
  return { userId: u.id, email: u.email, fullName: u.full_name, locale: u.locale, memberships, isPlatformAdmin: !!pa?.ok };
}
