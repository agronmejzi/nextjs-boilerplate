/** DEF-21 proxy trust and account throttling, DEF-04 demo accounts, DEF-17 MFA outside a demo, DEF-18 CORS allow-list. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { setup, WEBHOOK_SECRET, type Ctx } from './helpers';
import { TEST_ADMIN_URL, TEST_APP_URL } from './global-setup';
import { buildApp, corsOriginCheck, trustProxyFrom } from '../src/app';
import { Database } from '../src/db';
import { MemoryStorage } from '../src/storage';
import { hashPassword } from '../src/auth';
import { DEMO_PASSWORD } from '../src/seed';
import { LOGIN_THROTTLE } from '../src/login-throttle';

let ctx: Ctx;
const saved = { ...process.env };
beforeEach(async () => { process.env.TRUST_PROXY = '1'; ctx = await setup(); });
afterEach(async () => { process.env = { ...saved }; await ctx.close(); });

const login = (email: string, password: string, ip: string) =>
  ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password }, headers: { 'x-forwarded-for': ip } });

describe('DEF-21 sign-in throttling and proxy trust', () => {
  it('"true" and hop counts trust a fixed number of proxies, never the client', () => {
    const one = trustProxyFrom('true') as (a: string, hop: number) => boolean;
    expect(one('10.0.0.1', 0)).toBe(true);
    expect(one('203.0.113.9', 1)).toBe(false);
    expect(trustProxyFrom('')).toBe(false);
    expect(trustProxyFrom('loopback,10.0.0.0/8')).toBe('loopback,10.0.0.0/8');
  });

  it('a forged X-Forwarded-For no longer bypasses the per-IP limit', async () => {
    // The platform proxy appends the real client address last; the forged entries in front are ignored.
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await login(`nobody${i}@example.com`, 'wrong', `198.51.100.${i}, 203.0.113.7`)).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429, 429, 429]);
  });

  it('locks one account after repeated failures from different addresses, and the right password works after the lock', async () => {
    const email = 'teacher@scantech.test';
    for (let i = 0; i < LOGIN_THROTTLE.failures; i++) expect((await login(email, 'wrong', `203.0.113.${i}`)).statusCode).toBe(401);
    const locked = await login(email, DEMO_PASSWORD, '203.0.113.50');
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.code).toBe('account_locked');
    // Unknown accounts answer the same way (no hint that an account exists).
    for (let i = 0; i < LOGIN_THROTTLE.failures; i++) await login('ghost@example.com', 'wrong', `203.0.113.${60 + i}`);
    expect((await login('ghost@example.com', 'wrong', '203.0.113.99')).json().error.code).toBe('account_locked');
    // Other accounts are unaffected; the locked one recovers after the lock period.
    expect((await login('teacher2@scantech.test', DEMO_PASSWORD, '203.0.113.51')).statusCode).toBe(200);
    ctx.clock.advanceMinutes(LOGIN_THROTTLE.lockMinutes + 1);
    expect((await login(email, DEMO_PASSWORD, '203.0.113.52')).statusCode).toBe(200);
  });
});

describe('DEF-04 / DEF-17 outside a dedicated demo', () => {
  it('refuses .test demo accounts and requires two-factor sign-in for privileged roles', async () => {
    const database = new Database(TEST_APP_URL);
    const app = await buildApp({ database, clock: ctx.clock, sandboxWebhookSecret: WEBHOOK_SECRET, storage: new MemoryStorage(), demoMode: false });
    try {
      process.env.NODE_ENV = 'production';
      process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
      delete process.env.DEMO_MODE;
      const r = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'admin@scantech.test', password: DEMO_PASSWORD } });
      expect(r.statusCode).toBe(403);
      expect(r.json().error.code).toBe('demo_account_disabled');
      // A real (non-.test) administrator of an institution whose own setting says "no MFA": still required here.
      const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
      await c.connect();
      const u = (await c.query(`INSERT INTO users (email, full_name, password_hash) VALUES ('drejtoresha@scantech.example', 'Drejtoresha', $1) RETURNING id`,
        [await hashPassword('a-long-pilot-password')])).rows[0].id;
      await c.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'org_admin')`, [ctx.ids.orgA, u]);
      await c.end();
      const ok = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'drejtoresha@scantech.example', password: 'a-long-pilot-password' } });
      expect(ok.statusCode).toBe(200);
      const token = ok.json().token;
      const data = await app.inject({ method: 'GET', url: '/v1/students', headers: { authorization: `Bearer ${token}` } });
      expect(data.statusCode).toBe(403);
      expect(data.json().error.code).toBe('mfa_enrollment_required');
      // Enrollment itself stays reachable.
      expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/enroll', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    } finally {
      await app.close();
      await database.close();
    }
  });

  it('a demo administrator cannot switch two-factor sign-in off outside a demo', async () => {
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.get('/v1/organization/security')).body).toEqual({ requireMfaPrivileged: false, enforcedByEnvironment: false });
    expect((await admin.put('/v1/organization/security', { requireMfaPrivileged: true })).status).toBe(200);
    process.env.NODE_ENV = 'production';
    process.env.DEMO_MODE = 'false';
    // The admin's own session now needs MFA (enforced), so the check runs through the enforcement message itself.
    expect((await admin.put('/v1/organization/security', { requireMfaPrivileged: false })).body.error.code).toBe('mfa_enrollment_required');
  });
});

describe('DEF-18 CORS allow-list', () => {
  it('allows configured web origins and requests without an Origin, and refuses others', async () => {
    const check = corsOriginCheck({ NODE_ENV: 'production', WEB_URL: 'https://app.scantech.example', CORS_ORIGINS: '' } as NodeJS.ProcessEnv);
    expect(check('https://app.scantech.example')).toBe(true);
    expect(check('https://evil.example')).toBe(false);
    expect(check('http://localhost:3000')).toBe(false);
    expect(check(undefined)).toBe(true);
    const previews = corsOriginCheck({ NODE_ENV: 'production', CORS_ORIGINS: 'https://app.scantech.example,.vercel.app' } as NodeJS.ProcessEnv);
    expect(previews('https://nextjs-boilerplate-abc.vercel.app')).toBe(true);
    expect(previews('http://nextjs-boilerplate-abc.vercel.app')).toBe(false);
    const res = await ctx.app.inject({ method: 'OPTIONS', url: '/v1/auth/login', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const ok = await ctx.app.inject({ method: 'OPTIONS', url: '/v1/auth/login', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST' } });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3000');
  });
});
