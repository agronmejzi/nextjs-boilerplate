/** Acceptance scenarios E (attendance evidence), F (payments), G (access control), H (room conflicts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { FRIDAY, key, publishWeekly, setup, signWebhook, type Ctx } from './helpers';
import { TEST_APP_URL } from './global-setup';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

async function friday17(ctx: Ctx) {
  const admin = await ctx.as('admin@scantech.test');
  for (const s of [ctx.ids.studentElira, ctx.ids.studentDren, ctx.ids.studentLuan]) {
    await admin.post(`/v1/students/${s}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
  }
  const { occurrences } = await publishWeekly(admin, {
    groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5,
    start: '17:00', end: '20:00', from: FRIDAY, to: '2027-01-15',
  });
  return { admin, occurrences };
}

describe('scenario E: attendance evidence and duplicate protection', () => {
  it('retries create no duplicate events or alerts', async () => {
    const { occurrences } = await friday17(ctx);
    const o = occurrences[0];
    const teacher = await ctx.as('teacher@scantech.test');
    const guardian = await ctx.as('guardian@scantech.test');

    ctx.clock.set(o.startsAt);
    const k = key();
    const first = await teacher.post(`/v1/occurrences/${o.id}/session-actions`, { action: 'start', idempotencyKey: k });
    const retry = await teacher.post(`/v1/occurrences/${o.id}/session-actions`, { action: 'start', idempotencyKey: k });
    expect(first.body.replayed).toBe(false);
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);

    const records = [{ studentId: ctx.ids.studentElira, status: 'present' }, { studentId: ctx.ids.studentDren, status: 'late' }];
    await teacher.post(`/v1/occurrences/${o.id}/attendance`, { records });
    await teacher.post(`/v1/occurrences/${o.id}/attendance`, { records }); // repeated submit
    await ctx.drain();
    await ctx.drain();

    const elira = (await guardian.get(`/v1/students/${ctx.ids.studentElira}/timeline`)).body;
    expect(elira.map((t: any) => t.type)).toEqual(['attendance_present', 'class_started']);
    const inbox = (await guardian.get('/v1/notifications')).body;
    // 2 children x (start + attendance) x 3 channels, each exactly once.
    expect(inbox).toHaveLength(12);
    const keys = inbox.map((n: any) => `${n.eventType}|${n.channel}|${n.body}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a pending guardian link receives nothing', async () => {
    const { admin, occurrences } = await friday17(ctx);
    await admin.post(`/v1/students/${ctx.ids.studentLuan}/guardians`, { guardianEmail: 'newparent@family.test', guardianName: 'New Parent', relationship: 'mother' });
    const teacher = await ctx.as('teacher@scantech.test');
    ctx.clock.set(occurrences[0].startsAt);
    await teacher.post(`/v1/occurrences/${occurrences[0].id}/session-actions`, { action: 'start', idempotencyKey: key() });
    await ctx.drain();
    const all = (await (await ctx.as('manager@scantech.test')).get('/v1/notifications?scope=all')).body;
    expect(all.some((n: any) => n.recipientName === 'New Parent')).toBe(false);
  });
});

describe('scenario F: installments, webhook retries and reversals', () => {
  it('EUR 300 invoice: 100 + 80 leaves 120; repeated webhook changes nothing; EUR 20 reversal restores 140', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const enr = await admin.post(`/v1/students/${ctx.ids.studentElira}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY, installments: 3 });
    const invoiceId = enr.body.invoiceId;

    const p1 = await finance.post('/v1/payments', { invoiceId, amountCents: 10000, method: 'bank_transfer', receivedOn: FRIDAY, idempotencyKey: key() });
    expect(p1.body.invoice.outstandingCents).toBe(20000);

    const evt = { eventId: 'evt_sandbox_001', type: 'payment.succeeded', orgSlug: 'scantech', invoiceId, amountCents: 8000, occurredAt: '2027-01-08T12:00:00Z' };
    const { raw, signature } = signWebhook(evt);
    const send = (sig: string) => ctx.app.inject({ method: 'POST', url: '/v1/webhooks/sandbox-payments', payload: raw, headers: { 'content-type': 'application/json', 'x-sandbox-signature': sig } });
    expect((await send('0'.repeat(64))).statusCode).toBe(401);
    const w1 = await send(signature);
    const w2 = await send(signature);
    expect(w1.json().replayed).toBe(false);
    expect(w2.json().replayed).toBe(true);

    let inv = (await finance.get(`/v1/invoices/${invoiceId}`)).body;
    expect(inv.outstandingCents).toBe(12000);

    const rk = key();
    const rev = await finance.post(`/v1/payments/${p1.body.paymentId}/reverse`, { amountCents: 2000, reason: 'Bank returned part of transfer', idempotencyKey: rk });
    expect(rev.status).toBe(201);
    const revRetry = await finance.post(`/v1/payments/${p1.body.paymentId}/reverse`, { amountCents: 2000, reason: 'Bank returned part of transfer', idempotencyKey: rk });
    expect(revRetry.body.replayed).toBe(true);
    inv = (await finance.get(`/v1/invoices/${invoiceId}`)).body;
    expect(inv.outstandingCents).toBe(14000);
    expect(inv.payments.map((p: any) => [p.kind, p.amountCents])).toEqual([['payment', 10000], ['payment', 8000], ['reversal', 2000]]);

    // Overpayment and over-reversal are refused.
    const over = await finance.post('/v1/payments', { invoiceId, amountCents: 20000, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key() });
    expect(over.body.error.code).toBe('overpayment');
    const overRev = await finance.post(`/v1/payments/${p1.body.paymentId}/reverse`, { amountCents: 9000, reason: 'too much', idempotencyKey: key() });
    expect(overRev.body.error.code).toBe('reversal_exceeds_payment');
  });

  it('only finance may record payments', async () => {
    const teacher = await ctx.as('teacher@scantech.test');
    const r = await teacher.post('/v1/payments', { invoiceId: ctx.ids.orgA, amountCents: 100, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key() });
    expect(r.status).toBe(403);
  });
});

describe('scenario G: access control and tenant isolation', () => {
  it('a guardian linked to two siblings cannot access a third child', async () => {
    const guardian = await ctx.as('guardian@scantech.test');
    const kids = (await guardian.get('/v1/guardian/children')).body.map((c: any) => c.firstName).sort();
    expect(kids).toEqual(['Dren', 'Elira']);
    expect((await guardian.get(`/v1/students/${ctx.ids.studentElira}/timeline`)).status).toBe(200);
    expect((await guardian.get(`/v1/students/${ctx.ids.studentLuan}/timeline`)).status).toBe(403);
    expect((await guardian.get(`/v1/students/${ctx.ids.studentLuan}`)).status).toBe(403);
    expect((await guardian.get('/v1/students')).status).toBe(403);
  });

  it('revoking a link removes access and suppresses alerts already queued', async () => {
    const { admin, occurrences } = await friday17(ctx);
    const guardian = await ctx.as('guardian@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    ctx.clock.set(occurrences[0].startsAt);
    await teacher.post(`/v1/occurrences/${occurrences[0].id}/session-actions`, { action: 'start', idempotencyKey: key() });
    // Alerts are queued but not yet delivered; revoke Elira's link now.
    expect((await admin.post(`/v1/guardian-links/${ctx.ids.linkEliraGuardian}/revoke`)).body.status).toBe('revoked');
    await ctx.drain();

    expect((await guardian.get(`/v1/students/${ctx.ids.studentElira}/timeline`)).status).toBe(403);
    expect((await guardian.get(`/v1/students/${ctx.ids.studentDren}/timeline`)).status).toBe(200);
    const inbox = (await guardian.get('/v1/notifications')).body;
    expect(inbox.some((n: any) => n.body.includes('Elira'))).toBe(false);
    expect(inbox.some((n: any) => n.body.includes('Dren'))).toBe(true);
    const all = (await admin.get('/v1/notifications?scope=all')).body;
    expect(all.filter((n: any) => n.suppressedReason === 'guardian_link_revoked')).toHaveLength(3);
  });

  it("a teacher cannot read another teacher's salary", async () => {
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.get(`/v1/teachers/${ctx.ids.teacherArben}/compensation`)).status).toBe(200);
    expect((await teacher.get(`/v1/teachers/${ctx.ids.teacherVesa}/compensation`)).status).toBe(403);
    expect((await teacher.get(`/v1/teachers/${ctx.ids.teacherVesa}/rates`)).status).toBe(403);
    expect((await teacher.get('/v1/finance/overview')).status).toBe(403);
  });

  it('a manager cannot reach another institution by changing an ID or the org header', async () => {
    const manager = await ctx.as('prizren.manager@scantech.test');
    const adminB = await ctx.as('admin@demo-two.test');
    // Another school's student ID: invisible (row-level security), not merely forbidden.
    expect((await manager.get(`/v1/students/${ctx.ids.studentOrgB}`)).status).toBe(404);
    expect((await adminB.get(`/v1/students/${ctx.ids.studentElira}`)).status).toBe(404);
    expect((await adminB.get(`/v1/students/${ctx.ids.studentElira}/timeline`)).status).toBe(404);
    // Spoofed tenant header is refused because there is no membership.
    expect((await manager.get('/v1/students', { 'x-org-id': ctx.ids.orgB })).status).toBe(403);
    // Cross-tenant references cannot be written either.
    const enr = await adminB.post(`/v1/students/${ctx.ids.studentOrgB}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
    expect(enr.status).toBe(404);
    const list = (await adminB.get('/v1/students')).body;
    expect(list.map((s: any) => s.firstName)).toEqual(['Rina']);
  });

  it('the application database role sees nothing without a tenant context', async () => {
    const c = new pg.Client({ connectionString: TEST_APP_URL });
    await c.connect();
    try {
      expect((await c.query('SELECT count(*)::int AS n FROM students')).rows[0].n).toBe(0);
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.org_id', $1, true)", [ctx.ids.orgB]);
      expect((await c.query('SELECT count(*)::int AS n FROM students')).rows[0].n).toBe(1);
      await expect(c.query('UPDATE payments SET amount_cents = 1')).rejects.toThrow(/permission denied/);
      await c.query('ROLLBACK');
    } finally {
      await c.end();
    }
  });
});

describe('scenario H (partial): room conflicts are explained before publication', () => {
  it('scheduling into an occupied room fails with a clear explanation and publishes nothing', async () => {
    const { admin } = await friday17(ctx);
    const clash = {
      groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherVesa, roomId: ctx.ids.roomA1, weekday: 5,
      startTime: '19:00', endTime: '21:00', effectiveFrom: FRIDAY, effectiveTo: '2027-01-08',
    };
    const preview = await admin.post('/v1/schedule/series/preview', clash);
    expect(preview.body.conflicts.map((c: any) => c.kind).sort()).toEqual(['group', 'room']);
    const r = await admin.post('/v1/schedule/series', clash);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('schedule_conflict');
    expect(r.body.error.details[0].description).toMatch(/Salla 1/);
    expect((await admin.get('/v1/schedule/series')).body).toHaveLength(1);
  });
});
