/** Invitations: single-use, expiring password setup links. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const post = async (url: string, payload: object) => {
  const r = await ctx.app.inject({ method: 'POST', url, payload });
  return { status: r.statusCode, body: r.json() };
};

describe('guardian invitation', () => {
  it('verifying a new guardian sends a single-use link that sets the password', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const link = await admin.post(`/v1/students/${ctx.ids.studentLuan}/guardians`, {
      guardianEmail: 'new.parent@family.test', guardianName: 'Drita Gashi', relationship: 'mother',
    });
    // No invitation before verification.
    await ctx.drain();
    expect((await admin.get('/v1/notifications?scope=all')).body.some((n: any) => n.eventType === 'invitation')).toBe(false);

    await admin.post(`/v1/guardian-links/${link.body.id}/verify`, { method: 'in_person' });
    await ctx.drain();
    const all = (await admin.get('/v1/notifications?scope=all')).body.filter((n: any) => n.eventType === 'invitation');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ channel: 'email', simulated: true, recipientName: 'Drita Gashi' });
    // Staff never see the link itself.
    expect(all[0].body).toContain('[link hidden]');

    // Read the raw link from the outbox payload (stands in for the person's mailbox).
    const url = await ctx.database.withTenant({ orgId: ctx.ids.orgA, userId: null }, async (db) =>
      (await db.query(`SELECT payload->>'url' AS url FROM outbox WHERE event_type = 'invitation'`)).rows[0].url as string);
    const token = new URL(url).searchParams.get('token')!;

    expect((await post('/v1/auth/set-password', { token, password: 'short' })).status).toBe(400);
    expect((await post('/v1/auth/set-password', { token, password: 'a-long-enough-password' })).status).toBe(200);
    expect((await post('/v1/auth/set-password', { token, password: 'another-long-password' })).body.error.code).toBe('invalid_or_expired_link');

    const login = await post('/v1/auth/login', { email: 'new.parent@family.test', password: 'a-long-enough-password' });
    expect(login.status).toBe(200);
    expect(login.body.me.memberships[0].roles).toEqual(['guardian']);
  });

  it('existing users with a password get no invitation; links expire after 72 hours', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const l1 = await admin.post(`/v1/students/${ctx.ids.studentLuan}/guardians`, { guardianEmail: 'guardian@scantech.test', guardianName: 'Merita', relationship: 'other' });
    await admin.post(`/v1/guardian-links/${l1.body.id}/verify`, { method: 'in_person' });
    const l2 = await admin.post(`/v1/students/${ctx.ids.studentLuan}/guardians`, { guardianEmail: 'late@family.test', guardianName: 'Late Parent', relationship: 'father' });
    await admin.post(`/v1/guardian-links/${l2.body.id}/verify`, { method: 'in_person' });
    const rows = await ctx.database.withTenant({ orgId: ctx.ids.orgA, userId: null }, async (db) =>
      (await db.query(`SELECT payload->>'url' AS url FROM outbox WHERE event_type = 'invitation'`)).rows);
    expect(rows).toHaveLength(1);
    ctx.clock.advanceMinutes(72 * 60 + 1);
    const token = new URL(rows[0].url).searchParams.get('token')!;
    expect((await post('/v1/auth/set-password', { token, password: 'a-long-enough-password' })).body.error.code).toBe('invalid_or_expired_link');
  });
});

describe('new institution administrator', () => {
  it('onboarding invites the first administrator inside the new institution', async () => {
    const owner = await ctx.as('owner@platform.test');
    const r = await owner.post('/v1/platform/organizations', {
      slug: 'akademia-kater', name: 'Akademia Katër', code: 'AKK', campusName: 'Ferizaj', adminEmail: 'admin@akk.test', adminName: 'Admin Katër',
    });
    const rows = await ctx.database.withTenant({ orgId: r.body.id, userId: null }, async (db) =>
      (await db.query(`SELECT payload->>'url' AS url FROM outbox WHERE event_type = 'invitation'`)).rows);
    expect(rows).toHaveLength(1);
    const token = new URL(rows[0].url).searchParams.get('token')!;
    expect((await post('/v1/auth/set-password', { token, password: 'admin-password-123' })).status).toBe(200);
    const login = await post('/v1/auth/login', { email: 'admin@akk.test', password: 'admin-password-123' });
    expect(login.body.me.memberships[0]).toMatchObject({ orgSlug: 'akademia-kater', roles: ['org_admin'] });
    // New institutions require MFA for administrators by default.
    const res = await ctx.app.inject({ method: 'GET', url: '/v1/students', headers: { authorization: `Bearer ${login.body.token}` } });
    expect(res.json().error.code).toBe('mfa_enrollment_required');
  });
});
