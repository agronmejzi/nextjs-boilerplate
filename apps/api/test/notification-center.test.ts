/** Requirements 09, 12, 18: rule matrix, templates, preferences, retries, failed queue, corrections, provider status, manager alerts. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, signWebhook, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const GUARDIAN_PHONE = '+383 44 000 101';

async function weeklyClass() {
  const admin = await ctx.as('admin@scantech.test');
  await admin.post(`/v1/students/${ctx.ids.studentElira}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
  const { occurrences } = await publishWeekly(admin, {
    groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5,
    start: '17:00', end: '20:00', from: FRIDAY, to: '2027-01-15',
  });
  await ctx.drain();
  return { admin, occ: occurrences[0], all: occurrences };
}

async function markAbsent(occ: { id: string; startsAt: string }) {
  const teacher = await ctx.as('teacher@scantech.test');
  ctx.clock.set(occ.startsAt);
  await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'start', idempotencyKey: key() });
  await teacher.post(`/v1/occurrences/${occ.id}/attendance`, { records: [{ studentId: ctx.ids.studentElira, status: 'absent' }] });
  await ctx.drain();
}

const log = async (q = '') => (await (await ctx.as('admin@scantech.test')).get(`/v1/notifications/log${q}`)).body as any[];
const absences = async () => (await log()).filter((n) => n.eventType === 'attendance_absent');

describe('rule matrix', () => {
  it('lists every event with defaults; admins change channels, managers only read', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const rules = (await admin.get('/v1/notification-rules')).body;
    expect(rules.find((r: any) => r.eventType === 'class_started')).toMatchObject({ channels: ['in_app', 'email', 'whatsapp'], customized: false, emitted: true });
    expect(rules.find((r: any) => r.eventType === 'emergency')).toMatchObject({ emitted: true, urgency: 'emergency' });
    expect(rules.find((r: any) => r.eventType === 'schedule_changed')).toMatchObject({ emitted: true });
    expect(rules.find((r: any) => r.eventType === 'discipline_note')).toMatchObject({ emitted: false });
    expect(rules.find((r: any) => r.eventType === 'session_missed').audience).toBe('managers');

    const manager = await ctx.as('manager@scantech.test');
    expect((await manager.get('/v1/notification-rules')).status).toBe(200);
    expect((await manager.post('/v1/notification-rules', { eventType: 'attendance_absent', channels: ['email'], urgency: 'high', enabled: true, escalateAfterMinutes: null })).status).toBe(403);

    // Absence by SMS instead of WhatsApp; in-app is always kept.
    const saved = await admin.post('/v1/notification-rules', { eventType: 'attendance_absent', channels: ['email', 'sms'], urgency: 'high', enabled: true, escalateAfterMinutes: null });
    expect(saved.body.channels).toEqual(['in_app', 'email', 'sms']);

    const { occ } = await weeklyClass();
    await markAbsent(occ);
    const rows = await absences();
    expect(rows.map((n) => `${n.channel}:${n.status}:${n.suppressedReason ?? ''}`).sort()).toEqual([
      'email:sent:', 'in_app:delivered:', 'sms:suppressed:opted_out', // SMS is opt-in for guardians
    ]);
  });

  it('a disabled event creates no notifications', async () => {
    const admin = await ctx.as('admin@scantech.test');
    await admin.post('/v1/notification-rules', { eventType: 'class_started', channels: ['in_app'], urgency: 'normal', enabled: false, escalateAfterMinutes: null });
    const { occ } = await weeklyClass();
    await markAbsent(occ);
    const all = await log();
    expect(all.some((n) => n.eventType === 'class_started')).toBe(false);
    expect(all.some((n) => n.eventType === 'attendance_absent')).toBe(true);
  });
});

describe('templates and preferences', () => {
  it('uses the school template in the recipient language; rejects unknown placeholders; reset restores the default', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const bad = await admin.post('/v1/notification-templates', { eventType: 'attendance_absent', locale: 'sq', subject: 'Mungesë', body: 'Fatura {invoice}' });
    expect(bad.body.error.code).toBe('unknown_placeholders');
    const ok = await admin.post('/v1/notification-templates', {
      eventType: 'attendance_absent', locale: 'sq', subject: 'Mungesë: {child}', body: '{child} nuk erdhi sot në {group}. Ju lutemi na kontaktoni.', whatsappTemplate: 'absence_alert_v1',
    });
    expect(ok.body).toMatchObject({ customized: true, version: 1 });

    const { occ } = await weeklyClass();
    await markAbsent(occ);
    const email = (await absences()).find((n) => n.channel === 'email');
    expect(email.subject).toBe('Mungesë: Elira');
    expect(email.body).toBe('Elira nuk erdhi sot në Python Fillestar A. Ju lutemi na kontaktoni.');
    const wa = ctx.messaging.sent.find((m) => m.channel === 'whatsapp' && m.subject === 'Mungesë: Elira');
    expect(wa?.whatsappTemplate).toBe('absence_alert_v1');

    await admin.post('/v1/notification-templates/reset', { eventType: 'attendance_absent', locale: 'sq' });
    const t = (await admin.get('/v1/notification-templates')).body.find((x: any) => x.eventType === 'attendance_absent' && x.locale === 'sq');
    expect(t).toMatchObject({ customized: false, subject: '{child} mungon' });
  });

  it('a guardian who turns WhatsApp off still gets in-app and email', async () => {
    const guardian = await ctx.as('guardian@scantech.test');
    expect((await guardian.get('/v1/me/notification-preferences')).body).toEqual({ inApp: true, email: true, whatsapp: true, sms: false });
    await guardian.post('/v1/me/notification-preferences', { email: true, whatsapp: false, sms: false });
    const { occ } = await weeklyClass();
    await markAbsent(occ);
    const byChannel = Object.fromEntries((await absences()).map((n) => [n.channel, n]));
    expect(byChannel.whatsapp).toMatchObject({ status: 'suppressed', suppressedReason: 'opted_out' });
    expect(byChannel.email.status).toBe('sent');
    expect(byChannel.in_app.status).toBe('delivered');
  });
});

describe('delivery, retries and the failed-delivery queue', () => {
  it('retries transient failures with backoff and sends once', async () => {
    const { occ } = await weeklyClass();
    ctx.messaging.failNext(GUARDIAN_PHONE, 2);
    await markAbsent(occ);
    const wa = () => absences().then((r) => r.find((n) => n.channel === 'whatsapp'));
    // class_started also goes to WhatsApp first and uses one failure; the absence uses the second.
    expect((await wa())).toMatchObject({ status: 'queued', attempts: 1 });
    await ctx.drain(); // not due yet
    expect((await wa()).attempts).toBe(1);
    ctx.clock.advanceMinutes(1);
    await ctx.drain();
    const sent = await wa();
    expect(sent).toMatchObject({ status: 'sent', attempts: 2, simulated: true, costCents: 2 });
    expect(ctx.messaging.sent.filter((m) => m.channel === 'whatsapp' && m.subject.includes('mungon'))).toHaveLength(1);
  });

  it('moves permanent failures to the failed queue; staff retry or send a correction', async () => {
    const { occ } = await weeklyClass();
    ctx.messaging.failNext(GUARDIAN_PHONE, 10);
    await markAbsent(occ);
    for (const m of [1, 5, 15]) { ctx.clock.advanceMinutes(m); await ctx.drain(); }
    const failed = (await log('?status=failed')).filter((n) => n.eventType === 'attendance_absent');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ channel: 'whatsapp', attempts: 4, lastError: expect.stringContaining('temporarily') });
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.get('/v1/notifications/summary?from=2027-01-01&to=2027-01-31')).body.failedOpen).toBeGreaterThan(0);

    // Managers can see the queue but not act on it; another school cannot touch it.
    expect((await (await ctx.as('manager@scantech.test')).post(`/v1/notifications/${failed[0].id}/retry`)).status).toBe(403);
    expect((await (await ctx.as('admin@demo-two.test')).post(`/v1/notifications/${failed[0].id}/retry`)).body.error.code).toBe('not_failed');

    ctx.messaging.clearFailures(); // provider recovered
    expect((await admin.post(`/v1/notifications/${failed[0].id}/retry`)).status).toBe(200);
    expect((await admin.post(`/v1/notifications/${failed[0].id}/retry`)).body.error.code).toBe('not_failed');
    await ctx.drain();
    const after = (await absences()).find((n) => n.id === failed[0].id);
    expect(after.status).toBe('sent');

    // The teacher marked the wrong child: send a correction on the same channel, linked to the original.
    const corr = await admin.post(`/v1/notifications/${failed[0].id}/correction`, { body: 'Na vjen keq: Elira ishte e pranishme sot.' });
    expect(corr.status).toBe(201);
    await ctx.drain();
    const c = (await log()).find((n) => n.id === corr.body.id);
    expect(c).toMatchObject({ channel: 'whatsapp', status: 'sent', correctionOf: failed[0].id, subject: 'Korrigjim: Elira mungon' });
    const guardianInbox = (await (await ctx.as('guardian@scantech.test')).get('/v1/notifications')).body;
    expect(guardianInbox.some((n: any) => n.correctionOf === failed[0].id)).toBe(true);
  });

  it('a bounced email fails at once without retries', async () => {
    await ctx.database.withUser(null, (db) => db.query(`UPDATE users SET email = 'merita@bounce.test' WHERE id = $1`, [ctx.ids.users.guardian]));
    const { occ } = await weeklyClass();
    await markAbsent(occ);
    const email = (await absences()).find((n) => n.channel === 'email');
    expect(email).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('tracks delivered and read from signed provider callbacks; repeats and late callbacks change nothing', async () => {
    const { occ } = await weeklyClass();
    await markAbsent(occ);
    const wa = (await absences()).find((n) => n.channel === 'whatsapp');
    const pmid = await ctx.database.withTenant({ orgId: ctx.ids.orgA, userId: null }, async (db) =>
      (await db.query(`SELECT provider_message_id FROM notifications WHERE id = $1`, [wa.id])).rows[0].provider_message_id as string);
    const send = (status: string, at: string) => {
      const { raw, signature } = signWebhook({ providerMessageId: pmid, status, occurredAt: at });
      return ctx.app.inject({ method: 'POST', url: '/v1/webhooks/sandbox-messaging', payload: raw, headers: { 'content-type': 'application/json', 'x-sandbox-signature': signature } });
    };
    const bad = await ctx.app.inject({ method: 'POST', url: '/v1/webhooks/sandbox-messaging', payload: { providerMessageId: pmid, status: 'read', occurredAt: '2027-01-08T16:05:00Z' }, headers: { 'x-sandbox-signature': '0'.repeat(64) } });
    expect(bad.statusCode).toBe(401);
    expect((await send('delivered', '2027-01-08T16:01:00Z')).json().duplicate).toBe(false);
    expect((await send('delivered', '2027-01-08T16:01:00Z')).json().duplicate).toBe(true);
    expect((await send('read', '2027-01-08T16:03:00Z')).statusCode).toBe(200);
    let row = (await absences()).find((n) => n.id === wa.id);
    expect(row).toMatchObject({ status: 'read', deliveredAt: '2027-01-08T16:01:00.000Z', readAt: '2027-01-08T16:03:00.000Z' });
    // A failure report after "read" does not undo it.
    await send('failed', '2027-01-08T16:04:00Z');
    row = (await absences()).find((n) => n.id === wa.id);
    expect(row.status).toBe('read');
    // Unknown message ids are rejected (the tenant is never taken from the request).
    const { raw, signature } = signWebhook({ providerMessageId: 'sbx_unknown', status: 'read', occurredAt: '2027-01-08T16:03:00Z' });
    expect((await ctx.app.inject({ method: 'POST', url: '/v1/webhooks/sandbox-messaging', payload: raw, headers: { 'content-type': 'application/json', 'x-sandbox-signature': signature } })).statusCode).toBe(404);
  });

  it('summarizes deliveries and sandbox costs by channel', async () => {
    const { occ } = await weeklyClass();
    await markAbsent(occ);
    const s = (await (await ctx.as('manager@scantech.test')).get('/v1/notifications/summary?from=2027-01-01&to=2027-01-31')).body;
    const wa = s.byChannel.filter((r: any) => r.channel === 'whatsapp' && r.status === 'sent');
    expect(wa[0].count).toBeGreaterThan(0);
    expect(s.totalCostCents).toBe(wa[0].costCents); // email costs 0 in the sandbox, in-app nothing
  });
});

describe('manager alerts and escalation', () => {
  it('alerts managers about a class that was not started, once, respecting campus scope', async () => {
    const { occ } = await weeklyClass();
    ctx.clock.set(occ.startsAt);
    ctx.clock.advanceMinutes(10);
    expect((await ctx.tick()).missed).toBe(0);
    ctx.clock.advanceMinutes(10);
    expect((await ctx.tick()).missed).toBe(1);
    expect((await ctx.tick()).missed).toBe(0);
    const missed = (await log()).filter((n) => n.eventType === 'session_missed');
    const names = new Set(missed.map((n) => n.recipientName));
    expect(names).toEqual(new Set(['Blerta Hoxha', 'Driton Morina'])); // not the Prizren branch manager
    expect(missed.find((n) => n.channel === 'in_app').body).toContain('Arben Krasniqi');
  });

  it('tells managers about new enrollments and payment reversals', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const enr = await admin.post(`/v1/students/${ctx.ids.studentElira}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
    const pay = await finance.post('/v1/payments', { invoiceId: enr.body.invoiceId, amountCents: 10000, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key() });
    await finance.post(`/v1/payments/${pay.body.paymentId}/reverse`, { amountCents: 2500, reason: 'Counted twice', idempotencyKey: key() });
    await ctx.drain();
    const manager = await ctx.as('manager@scantech.test');
    const inbox = (await manager.get('/v1/notifications')).body;
    expect(inbox.find((n: any) => n.eventType === 'enrollment_created').body).toBe('Elira Berisha u regjistrua në Python Fillestar A.');
    expect(inbox.find((n: any) => n.eventType === 'payment_reversed' && n.channel === 'email').body).toContain('25,00');
    // Guardians do not get staff alerts.
    const guardian = (await (await ctx.as('guardian@scantech.test')).get('/v1/notifications')).body;
    expect(guardian.some((n: any) => n.eventType === 'payment_reversed' || n.eventType === 'enrollment_created')).toBe(false);
  });

  it('escalates an unread absence alert to managers; a read alert is not escalated', async () => {
    const { occ } = await weeklyClass();
    await markAbsent(occ);
    ctx.clock.advanceMinutes(61);
    expect((await ctx.tick()).escalated).toBe(1);
    expect((await ctx.tick()).escalated).toBe(0);
    const esc = (await log()).filter((n) => n.eventType === 'escalation' && n.channel === 'in_app');
    expect(esc.length).toBe(2);
    expect(esc[0].body).toContain('attendance_absent');

    // Next week the guardian reads the in-app alert in time.
    const next = (await (await ctx.as('admin@scantech.test')).get(`/v1/occurrences?from=2027-01-15&to=2027-01-15&groupId=${ctx.ids.groupPython}`)).body[0];
    await markAbsent(next);
    const guardian = await ctx.as('guardian@scantech.test');
    const mine = (await guardian.get('/v1/notifications')).body.find((n: any) => n.eventType === 'attendance_absent' && n.channel === 'in_app' && n.status === 'delivered');
    expect((await guardian.post(`/v1/notifications/${mine.id}/read`)).status).toBe(200);
    // Nobody else can mark it read.
    expect((await (await ctx.as('guardian2@scantech.test')).post(`/v1/notifications/${mine.id}/read`)).status).toBe(404);
    ctx.clock.advanceMinutes(61);
    expect((await ctx.tick()).escalated).toBe(0);
  });
});

describe('V2.1 pilot checks (sections 09, 12, 17, 18, 46)', () => {
  it('stops alerts after a guardian link is revoked, delivers a repeated event once, and labels outbound channels simulated', async () => {
    const { admin, occ, all } = await weeklyClass();
    expect(all).toHaveLength(2);
    await markAbsent(occ);
    const before = await absences();
    // One absence event, one row per channel: repeating the attendance save does not repeat the alert.
    expect(before.map((n) => n.channel).sort()).toEqual(['email', 'in_app', 'whatsapp']);
    const teacher = await ctx.as('teacher@scantech.test');
    await teacher.post(`/v1/occurrences/${occ.id}/attendance`, { records: [{ studentId: ctx.ids.studentElira, status: 'absent' }] });
    await ctx.drain();
    expect(await absences()).toHaveLength(3);
    // Outbound channels are simulated in the pilot: nothing leaves the system and every row says so.
    for (const n of before.filter((x) => x.channel !== 'in_app')) expect(n).toMatchObject({ simulated: true });
    expect(ctx.messaging.name).toBe('sandbox');

    const guardian = await ctx.as('guardian@scantech.test');
    expect((await guardian.get('/v1/guardian/children')).body.map((c: any) => c.id)).toContain(ctx.ids.studentElira);
    // Revoke the guardian link: the next absence reaches nobody in that family.
    expect((await admin.post(`/v1/guardian-links/${ctx.ids.linkEliraGuardian}/revoke`, { reason: 'Court order (test)' })).status).toBe(200);
    await markAbsent(all[1]);
    // Still only the three rows of the first absence: the second absence created nothing for the family.
    expect(await absences()).toHaveLength(3);
    expect((await guardian.get('/v1/guardian/children')).body.map((c: any) => c.id)).not.toContain(ctx.ids.studentElira);
  });
});
