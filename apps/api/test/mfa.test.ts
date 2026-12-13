/** MFA for privileged accounts and session revocation. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { base32Decode, base32Encode, stepOf, totpAt, verifyTotp } from '../src/mfa';
import { DEMO_PASSWORD } from '../src/seed';
import { setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const raw = async (method: 'GET' | 'POST', url: string, token?: string, payload?: object) => {
  const r = await ctx.app.inject({ method, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};

describe('TOTP primitives', () => {
  it('matches the RFC 6238 SHA-1 test vector', () => {
    // RFC 6238 Appendix B: secret "12345678901234567890", T = 59 s -> 94287082 (8 digits); 6-digit = 287082.
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(totpAt(secret, stepOf(new Date(59_000)))).toBe('287082');
    expect(verifyTotp(secret, '287082', new Date(59_000))).toBe(1);
    expect(verifyTotp(secret, '000000', new Date(59_000))).toBeNull();
  });
});

describe('MFA enforcement', () => {
  it('requires MFA enrollment for administrators when the institution demands it, then a code at each sign-in', async () => {
    const db = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await db.connect();
    await db.query(`UPDATE organizations SET require_mfa_privileged = true WHERE slug = 'scantech'`);
    await db.end();

    const login = await raw('POST', '/v1/auth/login', undefined, { email: 'admin@scantech.test', password: DEMO_PASSWORD });
    expect(login.body.mfaRequired).toBe(false);
    const token = login.body.token;
    const blocked = await raw('GET', '/v1/students', token);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('mfa_enrollment_required');
    // Teachers are not privileged: unaffected.
    const tLogin = await raw('POST', '/v1/auth/login', undefined, { email: 'teacher@scantech.test', password: DEMO_PASSWORD });
    expect((await raw('GET', '/v1/teacher/today', tLogin.body.token)).status).toBe(200);

    const enroll = await raw('POST', '/v1/auth/mfa/enroll', token);
    expect(enroll.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    expect((await raw('POST', '/v1/auth/mfa/activate', token, { code: '000000' })).status).toBe(401);
    const act = await raw('POST', '/v1/auth/mfa/activate', token, { code: totpAt(enroll.body.secret, stepOf(ctx.clock.now())) });
    expect(act.status).toBe(200);
    expect((await raw('GET', '/v1/students', token)).status).toBe(200);

    // Next sign-in needs the code; the pending session can do nothing else.
    const next = await raw('POST', '/v1/auth/login', undefined, { email: 'admin@scantech.test', password: DEMO_PASSWORD });
    expect(next.body).toMatchObject({ mfaRequired: true });
    expect(next.body.me).toBeUndefined();
    const pending = await raw('GET', '/v1/students', next.body.token);
    expect(pending.body.error.code).toBe('mfa_required');
    // The code used for activation cannot be replayed.
    const replay = await raw('POST', '/v1/auth/mfa/verify', next.body.token, { code: totpAt(enroll.body.secret, stepOf(ctx.clock.now())) });
    expect(replay.status).toBe(401);
    ctx.clock.advanceMinutes(0.5);
    const ok = await raw('POST', '/v1/auth/mfa/verify', next.body.token, { code: totpAt(enroll.body.secret, stepOf(ctx.clock.now())) });
    expect(ok.status).toBe(200);
    expect((await raw('GET', '/v1/students', next.body.token)).status).toBe(200);
  });

  it('platform accounts always need MFA', async () => {
    const login = await raw('POST', '/v1/auth/login', undefined, { email: 'owner@platform.test', password: DEMO_PASSWORD });
    expect(login.body.mfaRequired).toBe(true);
    expect((await raw('GET', '/v1/platform/organizations', login.body.token)).body.error.code).toBe('mfa_required');
    const owner = await ctx.as('owner@platform.test'); // helper completes the TOTP step
    expect((await owner.get('/v1/platform/organizations')).status).toBe(200);
  });
});

describe('sessions', () => {
  it('lists own sessions and revokes one immediately', async () => {
    const a = await raw('POST', '/v1/auth/login', undefined, { email: 'teacher@scantech.test', password: DEMO_PASSWORD });
    const b = await raw('POST', '/v1/auth/login', undefined, { email: 'teacher@scantech.test', password: DEMO_PASSWORD });
    const list = (await raw('GET', '/v1/auth/sessions', a.body.token)).body;
    expect(list).toHaveLength(2);
    const other = list.find((s: any) => !s.current);
    expect((await raw('POST', `/v1/auth/sessions/${other.id}/revoke`, a.body.token)).status).toBe(200);
    expect((await raw('GET', '/v1/teacher/today', b.body.token)).status).toBe(401);
    expect((await raw('GET', '/v1/teacher/today', a.body.token)).status).toBe(200);
    // Cannot revoke someone else's session.
    const g = await raw('POST', '/v1/auth/login', undefined, { email: 'guardian@scantech.test', password: DEMO_PASSWORD });
    const mine = (await raw('GET', '/v1/auth/sessions', a.body.token)).body[0].id;
    expect((await raw('POST', `/v1/auth/sessions/${mine}/revoke`, g.body.token)).status).toBe(404);
  });
});
