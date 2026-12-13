/** Requirement 41: sandbox student wallet. Guardians fund and limit their own children; finance charges, refunds, reconciles. */
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-08T10:00:00Z'); });
afterEach(async () => { await ctx.close(); });

describe('student wallet (sandbox)', () => {
  it('funds, limits, charges, refunds and reconciles with simulated money only', async () => {
    const { ids } = ctx;
    const guardian = await ctx.as('guardian@scantech.test');
    const other = await ctx.as('guardian2@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const admin = await ctx.as('admin@scantech.test');

    // Mode off refuses everything that moves money.
    expect((await guardian.put('/v1/wallet/mode', { mode: 'off' })).status).toBe(403);
    expect((await admin.put('/v1/wallet/mode', { mode: 'off' })).body).toEqual({ mode: 'off', realMoneyEnabled: false });
    expect((await guardian.post(`/v1/wallets/${ids.studentDren}/topups`, { amountCents: 2000, idempotencyKey: key() })).body.error.code).toBe('wallet_off');
    await admin.put('/v1/wallet/mode', { mode: 'sandbox' });

    // Guardians fund only their own children; a repeated request is not a second top-up.
    const k = key();
    const t1 = await guardian.post(`/v1/wallets/${ids.studentDren}/topups`, { amountCents: 2000, idempotencyKey: k });
    expect(t1.status).toBe(201);
    expect(t1.body).toMatchObject({ simulated: true, balanceCents: 2000 });
    expect((await guardian.post(`/v1/wallets/${ids.studentDren}/topups`, { amountCents: 2000, idempotencyKey: k })).body).toMatchObject({ duplicate: true, balanceCents: 2000 });
    expect((await other.post(`/v1/wallets/${ids.studentDren}/topups`, { amountCents: 2000, idempotencyKey: key() })).status).toBe(403);
    expect((await other.get(`/v1/wallets/${ids.studentDren}`)).status).toBe(403);
    expect((await finance.post(`/v1/wallets/${ids.studentDren}/topups`, { amountCents: 2000, idempotencyKey: key() })).status).toBe(403);
    expect((await guardian.post('/v1/wallet/charges', { studentId: ids.studentDren, amountCents: 100, category: 'cafeteria', merchant: 'Kafeteria', idempotencyKey: key() })).status).toBe(403);

    // Limits: EUR 6 a day, EUR 4 a day at the cafeteria, no excursions.
    expect((await guardian.put(`/v1/wallets/${ids.studentDren}/limits`, { dailyLimitCents: 600, categoryLimits: { cafeteria: 400 }, blockedCategories: ['excursion'], lowBalanceCents: 1500 })).status).toBe(200);
    const buy = (amountCents: number, category: string, extra: object = {}) =>
      finance.post('/v1/wallet/charges', { studentId: ids.studentDren, amountCents, category, merchant: 'Kafeteria', idempotencyKey: key(), ...extra });
    const lunch = await buy(350, 'cafeteria');
    expect(lunch.status).toBe(201);
    expect(lunch.body).toMatchObject({ balanceCents: 1650, simulated: true });
    expect((await buy(100, 'cafeteria')).body.error.code).toBe('category_limit');
    expect((await buy(100, 'excursion')).body.error.code).toBe('category_blocked');
    expect((await buy(300, 'books')).body.error.code).toBe('daily_limit');

    // Card at the till: the RFID credential resolves to the student.
    await admin.post(`/v1/students/${ids.studentDren}/credentials`, { kind: 'rfid', value: '04:AA:BB:CC' });
    const card = await finance.post('/v1/wallet/charges', { credential: '04:AA:BB:CC', source: 'rfid', amountCents: 200, category: 'books', merchant: 'Libraria', idempotencyKey: key() });
    expect(card.status).toBe(201);
    expect(card.body.balanceCents).toBe(1450);
    expect((await finance.post('/v1/wallet/charges', { credential: 'nope', source: 'rfid', amountCents: 100, category: 'books', merchant: 'Libraria', idempotencyKey: key() })).body.error.code).toBe('unknown_credential');

    // Insufficient balance (no daily limit for Elira).
    expect((await finance.post('/v1/wallet/charges', { studentId: ids.studentElira, amountCents: 100, category: 'books', merchant: 'Libraria', idempotencyKey: key() })).body.error.code).toBe('insufficient_balance');

    // Partial refunds up to the purchase; refunds cannot be refunded.
    const r1 = await finance.post(`/v1/wallet/entries/${lunch.body.entryId}/refund`, { amountCents: 200, reason: 'Supa e ftohtë', idempotencyKey: key() });
    expect(r1.status).toBe(201);
    expect((await finance.post(`/v1/wallet/entries/${lunch.body.entryId}/refund`, { amountCents: 200, reason: 'Përsëri', idempotencyKey: key() })).body.error.code).toBe('refund_exceeds_purchase');
    expect((await finance.post(`/v1/wallet/entries/${r1.body.entryId}/refund`, { amountCents: 10, reason: 'Gabim', idempotencyKey: key() })).body.error.code).toBe('not_a_purchase');

    const view = (await guardian.get(`/v1/wallets/${ids.studentDren}`)).body;
    expect(view).toMatchObject({ balanceCents: 1650, realMoneyEnabled: false, mode: 'sandbox' });
    expect(view.entries).toHaveLength(4);
    expect(view.entries.every((e: any) => e.simulated)).toBe(true);
    expect(view.entries.find((e: any) => e.id === lunch.body.entryId).refundedCents).toBe(200);
    const mine = (await guardian.get('/v1/wallets/mine')).body;
    expect(mine.map((w: any) => w.studentId).sort()).toEqual([ids.studentDren, ids.studentElira].sort());
    expect((await finance.get('/v1/wallets/mine')).status).toBe(403);

    // Reconciliation: partner top-ups match ledger top-ups; nothing negative.
    const rec = (await finance.get(`/v1/wallet/reconciliation?date=${FRIDAY}`)).body;
    expect(rec).toMatchObject({ matched: true, partnerTopups: { count: 1, cents: 2000 }, negativeBalances: [], heldCents: 1650, simulated: true });
    expect(rec.ledger).toMatchObject({ topup: { count: 1, cents: 2000 }, purchase: { count: 2, cents: -550 }, refund: { count: 1, cents: 200 } });
    const ov = (await finance.get('/v1/wallet/overview')).body;
    expect(ov.students.find((s: any) => s.studentId === ids.studentDren).balanceCents).toBe(1650);
    expect((await guardian.get('/v1/wallet/overview')).status).toBe(403);

    // The ledger is append-only and guardians hear about activity; balance crossing EUR 15 sends one low-balance notice.
    await ctx.drain();
    const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await c.connect();
    const notes = (await c.query(`SELECT event_type, count(*)::int AS n FROM notifications WHERE event_type LIKE 'wallet_%' AND channel = 'in_app' GROUP BY 1`)).rows;
    await c.end();
    expect(Object.fromEntries(notes.map((r) => [r.event_type, r.n]))).toMatchObject({ wallet_activity: 4, wallet_low_balance: 1 });
  });
});
