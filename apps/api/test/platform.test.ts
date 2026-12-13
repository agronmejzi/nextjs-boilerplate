/** Requirement 10: platform owner console core and audited, time-limited support access. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, setup, signWebhook, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('platform owner console', () => {
  it('only platform admins reach platform routes; metrics are aggregate counts', async () => {
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.get('/v1/platform/organizations')).status).toBe(403);
    const owner = await ctx.as('owner@platform.test');
    const orgs = (await owner.get('/v1/platform/organizations')).body;
    expect(orgs.map((o: any) => o.slug)).toEqual(['scantech', 'demo-two']);
    expect(orgs[0]).toMatchObject({ campuses: 2, activeStudents: 3, status: 'active' });
    expect(Object.keys(orgs[0])).not.toContain('students');
  });

  it('a platform admin has no school data access without a grant', async () => {
    const owner = await ctx.as('owner@platform.test');
    expect((await owner.get('/v1/students', { 'x-org-id': ctx.ids.orgA })).status).toBe(403);
  });

  it('onboards a new institution with its first administrator', async () => {
    const owner = await ctx.as('owner@platform.test');
    const r = await owner.post('/v1/platform/organizations', {
      slug: 'akademia-tre', name: 'Akademia Tre', code: 'AKT', campusName: 'Gjilan', adminEmail: 'admin@akademia-tre.test', adminName: 'Admin Tre',
    });
    expect(r.status).toBe(201);
    const dup = await owner.post('/v1/platform/organizations', {
      slug: 'akademia-tre', name: 'Dup School', code: 'XX', campusName: 'Y', adminEmail: 'x@y.test', adminName: 'X',
    });
    expect(dup.status).toBe(409);
    const audit = (await owner.get('/v1/platform/audit')).body.map((a: any) => a.action);
    expect(audit).toContain('org.onboarded');
  });

  it('suspension blocks school sign-in context and webhooks; reactivation restores them', async () => {
    const owner = await ctx.as('owner@platform.test');
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.get('/v1/students')).status).toBe(200);
    expect((await owner.post(`/v1/platform/organizations/${ctx.ids.orgA}/suspend`, { reason: 'Unpaid subscription (test)' })).status).toBe(200);
    expect((await admin.get('/v1/students')).status).toBe(403);
    expect((await admin.get('/v1/me')).body.memberships).toEqual([]);
    // Other institutions are unaffected.
    expect((await (await ctx.as('admin@demo-two.test')).get('/v1/students')).status).toBe(200);

    const enrollAfter = async () => {
      const evt = { eventId: 'evt_susp', type: 'payment.succeeded', orgSlug: 'scantech', invoiceId: ctx.ids.orgA, amountCents: 100, occurredAt: '2027-01-08T12:00:00Z' };
      const { raw, signature } = signWebhook(evt);
      return ctx.app.inject({ method: 'POST', url: '/v1/webhooks/sandbox-payments', payload: raw, headers: { 'content-type': 'application/json', 'x-sandbox-signature': signature } });
    };
    expect((await enrollAfter()).statusCode).toBe(404);

    expect((await owner.post(`/v1/platform/organizations/${ctx.ids.orgA}/reactivate`, { reason: 'Paid' })).status).toBe(200);
    expect((await admin.get('/v1/students')).status).toBe(200);
  });
});

describe('support access to school data', () => {
  it('requires the school admin to approve, is read-only, audited and expires', async () => {
    const owner = await ctx.as('owner@platform.test');
    const admin = await ctx.as('admin@scantech.test');
    const adminB = await ctx.as('admin@demo-two.test');
    const asSupport = { 'x-org-id': ctx.ids.orgA };

    const req = await owner.post('/v1/platform/support-requests', { orgId: ctx.ids.orgA, reason: 'Investigate invoice question', minutes: 60 });
    expect(req.status).toBe(201);
    expect((await owner.get('/v1/students', asSupport)).status).toBe(403); // still pending

    // Another institution cannot see or approve it.
    expect((await adminB.get('/v1/support-requests')).body).toEqual([]);
    expect((await adminB.post(`/v1/support-requests/${req.body.id}/approve`)).status).toBe(404);
    // Non-admin staff cannot approve.
    expect((await (await ctx.as('manager@scantech.test')).post(`/v1/support-requests/${req.body.id}/approve`)).status).toBe(403);

    const ok = await admin.post(`/v1/support-requests/${req.body.id}/approve`);
    expect(ok.status).toBe(200);
    const list = await owner.get('/v1/students', asSupport);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(3);
    // Read-only: writes and finance are refused.
    expect((await owner.post('/v1/students', { firstName: 'X', lastName: 'Y', dateOfBirth: '2010-01-01', campusId: ctx.ids.campusPristina }, asSupport)).status).toBe(403);
    expect((await owner.get('/v1/finance/overview', asSupport)).status).toBe(403);
    // The grant does not extend to another school.
    expect((await owner.get('/v1/students', { 'x-org-id': ctx.ids.orgB })).status).toBe(403);

    const audit = (await admin.get('/v1/audit')).body;
    expect(audit.filter((a: any) => a.action === 'support.access').length).toBeGreaterThanOrEqual(3);
    expect(audit.some((a: any) => a.action === 'support.approved')).toBe(true);

    // Expiry after 60 minutes.
    ctx.clock.advanceMinutes(61);
    const ownerAgain = await ctx.as('owner@platform.test');
    expect((await ownerAgain.get('/v1/students', asSupport)).status).toBe(403);
  });

  it('the school admin can revoke an active grant immediately', async () => {
    const owner = await ctx.as('owner@platform.test');
    const admin = await ctx.as('admin@scantech.test');
    const req = await owner.post('/v1/platform/support-requests', { orgId: ctx.ids.orgA, reason: 'Check schedule import', minutes: 120 });
    await admin.post(`/v1/support-requests/${req.body.id}/approve`);
    expect((await owner.get(`/v1/occurrences?from=${FRIDAY}`, { 'x-org-id': ctx.ids.orgA })).status).toBe(200);
    await admin.post(`/v1/support-requests/${req.body.id}/revoke`);
    expect((await owner.get(`/v1/occurrences?from=${FRIDAY}`, { 'x-org-id': ctx.ids.orgA })).status).toBe(403);
  });
});
