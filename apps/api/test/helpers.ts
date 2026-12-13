import { createHmac, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/storage';
import { FakeClock } from '../src/clock';
import { Database } from '../src/db';
import { deliverQueued, drainOutbox } from '../src/services/notifications';
import { SandboxProvider } from '../src/messaging';
import { workerTick } from '../src/worker';
import { seed, DEMO_OWNER_TOTP_SECRET, DEMO_PASSWORD, type SeedIds } from '../src/seed';
import { stepOf, totpAt } from '../src/mfa';
import { TEST_ADMIN_URL, TEST_APP_URL } from './global-setup';

export const WEBHOOK_SECRET = 'test-webhook-secret';

export interface Ctx {
  app: FastifyInstance;
  database: Database;
  clock: FakeClock;
  ids: SeedIds;
  as: (email: string) => Promise<Client>;
  drain: () => Promise<number>;
  /** Full worker tick at the fake clock's time (scans, outbox, delivery). */
  tick: () => ReturnType<typeof workerTick>;
  messaging: SandboxProvider;
  close: () => Promise<void>;
}

export interface Client {
  token: string;
  get: (url: string, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  post: (url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  put: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
  patch: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
  del: (url: string) => Promise<{ status: number; body: any }>;
}

/** 2027-01-08 is a Friday. Europe/Belgrade is UTC+1 in January. */
export const FRIDAY = '2027-01-08';

export async function setup(now = '2027-01-08T08:00:00Z'): Promise<Ctx> {
  const ids = await seed(TEST_ADMIN_URL, { truncate: true });
  const database = new Database(TEST_APP_URL);
  const clock = new FakeClock(new Date(now));
  const messaging = new SandboxProvider();
  const app = await buildApp({ database, clock, messaging, sandboxWebhookSecret: WEBHOOK_SECRET, storage: new MemoryStorage(), fileLinkSecret: 'test-file-links' });
  const call = async (token: string | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({
      method,
      url,
      payload: payload === undefined ? undefined : (payload as object),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const as = async (email: string): Promise<Client> => {
    const login = async () => {
      const r = await call(null, 'POST', '/v1/auth/login', { email, password: DEMO_PASSWORD });
      if (r.status !== 200) throw new Error(`login failed for ${email}: ${JSON.stringify(r.body)}`);
      if (r.body.mfaRequired) {
        // Each TOTP code is accepted once: move to a fresh 30-second step, like a person waiting for the next code.
        clock.advanceMinutes(0.5);
        const code = totpAt(DEMO_OWNER_TOTP_SECRET, stepOf(clock.now()));
        const v = await call(r.body.token, 'POST', '/v1/auth/mfa/verify', { code });
        if (v.status !== 200) throw new Error(`mfa failed for ${email}: ${JSON.stringify(v.body)}`);
      }
      return r.body.token as string;
    };
    let token = await login();
    // Sessions expire after 12 hours; tests that move the clock across weeks sign in again, like a real user.
    const withRelogin = async (fn: (t: string) => Promise<{ status: number; body: any }>) => {
      const r = await fn(token);
      if (r.status === 401 && r.body?.error?.code === 'unauthenticated') {
        token = await login();
        return fn(token);
      }
      return r;
    };
    return {
      get token() { return token; },
      get: (url, headers) => withRelogin((t) => call(t, 'GET', url, undefined, headers)),
      post: (url, body, headers) => withRelogin((t) => call(t, 'POST', url, body ?? {}, headers)),
      put: (url, body) => withRelogin((t) => call(t, 'PUT', url, body ?? {})),
      patch: (url, body) => withRelogin((t) => call(t, 'PATCH', url, body ?? {})),
      del: (url) => withRelogin((t) => call(t, 'DELETE', url)),
    };
  };
  return {
    app, database, clock, ids, as,
    messaging,
    drain: async () => {
      const n = await drainOutbox(database, clock.now());
      await deliverQueued(database, clock.now(), messaging);
      return n;
    },
    tick: () => workerTick(database, clock.now(), messaging),
    close: async () => { await app.close(); await database.close(); },
  };
}

export const key = () => `k-${randomUUID()}`;

export function signWebhook(body: object): { raw: string; signature: string } {
  const raw = JSON.stringify(body);
  return { raw, signature: createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex') };
}

/** Publishes a weekly series and returns its occurrences ordered by date. */
export async function publishWeekly(
  admin: Client,
  args: { groupId: string; teacherId: string; roomId: string; weekday: number; start: string; end: string; breakMin?: number; from: string; to: string },
) {
  const r = await admin.post('/v1/schedule/series', {
    groupId: args.groupId, teacherId: args.teacherId, roomId: args.roomId, weekday: args.weekday,
    startTime: args.start, endTime: args.end, plannedBreakMinutes: args.breakMin ?? 0,
    effectiveFrom: args.from, effectiveTo: args.to,
  });
  if (r.status !== 201) throw new Error(`publish failed: ${JSON.stringify(r.body)}`);
  const occ = await admin.get(`/v1/occurrences?from=${args.from}&to=${args.to}&groupId=${args.groupId}`);
  return { series: r.body, occurrences: (occ.body as any[]).filter((o) => o.seriesId === r.body.id) };
}

/** Runs one class through start, pause/resume (unpaid break), and end at exact server times. */
export async function teachClass(
  ctx: Ctx, teacher: Client, occurrence: { id: string; startsAt: string; endsAt: string },
  opts: { breakMinutes?: number; attendance?: { studentId: string; status: string }[] } = {},
) {
  const act = (action: string) => teacher.post(`/v1/occurrences/${occurrence.id}/session-actions`, { action, idempotencyKey: key() });
  ctx.clock.set(occurrence.startsAt);
  const s = await act('start');
  if (s.status !== 200) throw new Error(`start failed: ${JSON.stringify(s.body)}`);
  if (opts.attendance) await teacher.post(`/v1/occurrences/${occurrence.id}/attendance`, { records: opts.attendance });
  if (opts.breakMinutes) {
    ctx.clock.advanceMinutes(60);
    await act('pause');
    ctx.clock.advanceMinutes(opts.breakMinutes);
    await act('resume');
  }
  ctx.clock.set(occurrence.endsAt);
  const e = await act('end');
  if (e.status !== 200) throw new Error(`end failed: ${JSON.stringify(e.body)}`);
  return e.body.teaching;
}
