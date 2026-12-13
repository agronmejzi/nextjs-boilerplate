/**
 * Student wallet (requirement 41), sandbox only (REAL_MONEY_ENABLED = false). Guardians top up and set limits for
 * their own children; finance staff charge at the point of sale (card credential or manual), refund and reconcile.
 * Balance is the sum of the append-only ledger; a purchase locks the student's wallet row order with an advisory
 * lock so two tills cannot overspend the same balance.
 */
import { randomUUID } from 'node:crypto';
import * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { hasPermission, type Principal } from '../auth';
import { ApiError, conflict, forbidden, notFound } from '../errors';
import { audit, enqueue } from './audit';
import { credentialHash } from './campus';
import { localDateIn } from './staff-attendance';

const TZ = 'Europe/Belgrade';

async function mode(db: Db): Promise<'off' | 'sandbox'> {
  return (await one(db, `SELECT wallet_mode FROM organizations WHERE id = current_setting('app.org_id')::uuid`)).wallet_mode;
}
async function requireOn(db: Db) {
  if ((await mode(db)) === 'off') throw new ApiError(409, 'wallet_off', 'The wallet is not enabled for this school');
}

export async function setMode(db: Db, p: Principal, m: 'off' | 'sandbox') {
  await db.query(`UPDATE organizations SET wallet_mode = $1 WHERE id = $2`, [m, p.orgId]);
  await audit(db, p.orgId, p.userId, 'wallet.mode', 'organization', p.orgId, { mode: m, realMoney: S.REAL_MONEY_ENABLED });
  return { mode: m, realMoneyEnabled: S.REAL_MONEY_ENABLED };
}

/** Guardians may act only for verified links; wallet managers for any student of the school. */
async function assertAccess(db: Db, p: Principal, studentId: string) {
  if (hasPermission(p, 'wallet.manage')) {
    if (!(await maybeOne(db, `SELECT 1 FROM students WHERE id = $1`, [studentId]))) throw notFound('Student');
    return;
  }
  const link = await maybeOne(db, `SELECT 1 FROM guardian_links WHERE student_id = $1 AND guardian_user_id = $2 AND status = 'verified'`, [studentId, p.userId]);
  if (!link) throw forbidden('Not your child');
}

async function limitsOf(db: Db, studentId: string): Promise<S.WalletLimits> {
  const r = await maybeOne(db, `SELECT * FROM wallet_settings WHERE student_id = $1`, [studentId]);
  return r ? { dailyLimitCents: r.daily_limit_cents, categoryLimits: r.category_limits, blockedCategories: r.blocked_categories, lowBalanceCents: r.low_balance_cents }
    : { dailyLimitCents: null, categoryLimits: {}, blockedCategories: [], lowBalanceCents: 500 };
}
const balanceOf = async (db: Db, studentId: string) => Number((await one(db, `SELECT coalesce(sum(amount_cents), 0)::bigint AS b FROM wallet_entries WHERE student_id = $1`, [studentId])).b);

export async function walletView(db: Db, p: Principal, studentId: string) {
  await assertAccess(db, p, studentId);
  const s = await one(db, `SELECT first_name || ' ' || last_name AS name FROM students WHERE id = $1`, [studentId]);
  return {
    studentId, studentName: s.name, mode: await mode(db), realMoneyEnabled: S.REAL_MONEY_ENABLED, balanceCents: await balanceOf(db, studentId), limits: await limitsOf(db, studentId),
    entries: await many(db, `SELECT e.id, e.kind, e.amount_cents AS "amountCents", e.category, e.merchant, e.reason, e.refund_of AS "refundOf", e.simulated, e.at,
        (SELECT coalesce(sum(r.amount_cents), 0)::bigint FROM wallet_entries r WHERE r.refund_of = e.id) AS "refundedCents"
      FROM wallet_entries e WHERE e.student_id = $1 ORDER BY e.at DESC LIMIT 100`, [studentId]),
  };
}

export async function myWallets(db: Db, p: Principal) {
  const kids = await many(db, `SELECT s.id FROM guardian_links g JOIN students s ON s.id = g.student_id WHERE g.guardian_user_id = $1 AND g.status = 'verified' ORDER BY s.first_name`, [p.userId]);
  const out = [];
  for (const k of kids) out.push(await walletView(db, p, k.id));
  return out;
}

export async function setLimits(db: Db, p: Principal, studentId: string, input: S.WalletLimits, now: Date) {
  await assertAccess(db, p, studentId);
  await db.query(
    `INSERT INTO wallet_settings (org_id, student_id, daily_limit_cents, category_limits, blocked_categories, low_balance_cents, updated_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (org_id, student_id) DO UPDATE SET daily_limit_cents = $3, category_limits = $4, blocked_categories = $5, low_balance_cents = $6, updated_by = $7, updated_at = $8`,
    [p.orgId, studentId, input.dailyLimitCents, JSON.stringify(input.categoryLimits), input.blockedCategories, input.lowBalanceCents, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'wallet.limits', 'student', studentId, input);
}

/** Guardian top-up through the sandbox partner: the partner confirms at once and the ledger gets one entry. */
export async function topUp(db: Db, p: Principal, studentId: string, input: { amountCents: number; idempotencyKey: string }, now: Date) {
  await requireOn(db);
  if (!p.roles.includes('guardian')) throw forbidden('Only a guardian can fund a wallet');
  await assertAccess(db, p, studentId);
  const prior = await maybeOne(db, `SELECT id, status FROM wallet_topups WHERE idempotency_key = $1`, [input.idempotencyKey]);
  if (prior) return { topupId: prior.id, duplicate: true, balanceCents: await balanceOf(db, studentId) };
  const t = await one(db,
    `INSERT INTO wallet_topups (org_id, student_id, guardian_user_id, amount_cents, status, provider_ref, idempotency_key, created_at) VALUES ($1,$2,$3,$4,'pending',$5,$6,$7) RETURNING id`,
    [p.orgId, studentId, p.userId, input.amountCents, `sbx_${randomUUID()}`, input.idempotencyKey, now]);
  await confirmTopUp(db, p.orgId, t.id, now);
  return { topupId: t.id, duplicate: false, simulated: true, balanceCents: await balanceOf(db, studentId) };
}

/** Partner confirmation (sandbox: immediate). Repeated confirmations change nothing. */
export async function confirmTopUp(db: Db, orgId: string, topupId: string, now: Date) {
  const t = await maybeOne(db, `UPDATE wallet_topups SET status = 'confirmed', confirmed_at = $2 WHERE id = $1 AND status = 'pending' RETURNING *`, [topupId, now]);
  if (!t) return false;
  await db.query(
    `INSERT INTO wallet_entries (org_id, student_id, kind, amount_cents, topup_id, local_date, recorded_by, idempotency_key, at) VALUES ($1,$2,'topup',$3,$4,$5,$6,$7,$8)`,
    [orgId, t.student_id, t.amount_cents, t.id, localDateIn(now, TZ), t.guardian_user_id, `topup:${t.id}`, now]);
  await enqueue(db, orgId, 'wallet_activity', `wallet_topup:${t.id}`, { studentId: t.student_id, amountCents: Number(t.amount_cents), reason: 'top-up', title: 'sandbox' });
  return true;
}

export async function charge(db: Db, p: Principal, input: ReturnType<typeof S.ChargeInput.parse>, now: Date) {
  await requireOn(db);
  const prior = await maybeOne(db, `SELECT id, student_id FROM wallet_entries WHERE idempotency_key = $1`, [input.idempotencyKey]);
  if (prior) return { entryId: prior.id, duplicate: true, balanceCents: await balanceOf(db, prior.student_id) };
  let studentId = input.studentId ?? null;
  if (input.credential && input.source !== 'manual') {
    const c = await maybeOne(db, `SELECT student_id FROM student_credentials WHERE kind = $1 AND credential_hash = $2 AND active`, [input.source, credentialHash(p.orgId, input.source, input.credential)]);
    if (!c) throw new ApiError(404, 'unknown_credential', 'Unknown card or code');
    studentId = c.student_id;
  }
  if (!studentId || !(await maybeOne(db, `SELECT 1 FROM students WHERE id = $1 AND status = 'active'`, [studentId]))) throw notFound('Student');
  // Serialise purchases per student so two tills cannot spend the same balance.
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`wallet:${studentId}`]);
  const today = localDateIn(now, TZ);
  const spent = await one(db, `SELECT coalesce(-sum(amount_cents), 0)::bigint AS all, coalesce(-sum(amount_cents) FILTER (WHERE category = $3), 0)::bigint AS cat
                               FROM wallet_entries WHERE student_id = $1 AND kind = 'purchase' AND local_date = $2`, [studentId, today, input.category]);
  const limits = await limitsOf(db, studentId);
  const balance = await balanceOf(db, studentId);
  const check = S.checkCharge(input.amountCents, balance, Number(spent.all), Number(spent.cat), input.category, limits);
  if (!check.ok) throw new ApiError(409, check.reason!, 'Purchase declined', { balanceCents: balance });
  const e = await one(db,
    `INSERT INTO wallet_entries (org_id, student_id, kind, amount_cents, category, merchant, local_date, recorded_by, idempotency_key, at) VALUES ($1,$2,'purchase',$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.orgId, studentId, -input.amountCents, input.category, input.merchant, today, p.userId, input.idempotencyKey, now]);
  const after = balance - input.amountCents;
  await enqueue(db, p.orgId, 'wallet_activity', `wallet_purchase:${e.id}`, { studentId, amountCents: input.amountCents, reason: input.merchant, title: input.category });
  if (after < limits.lowBalanceCents && balance >= limits.lowBalanceCents) {
    await enqueue(db, p.orgId, 'wallet_low_balance', `wallet_low:${e.id}`, { studentId, amountCents: after });
  }
  return { entryId: e.id, duplicate: false, balanceCents: after, simulated: true };
}

export async function refund(db: Db, p: Principal, entryId: string, input: { amountCents: number; reason: string; idempotencyKey: string }, now: Date) {
  const prior = await maybeOne(db, `SELECT id FROM wallet_entries WHERE idempotency_key = $1`, [input.idempotencyKey]);
  if (prior) return { entryId: prior.id, duplicate: true };
  const e = await maybeOne(db, `SELECT * FROM wallet_entries WHERE id = $1`, [entryId]);
  if (!e) throw notFound('Entry');
  if (e.kind !== 'purchase') throw conflict('not_a_purchase', 'Only purchases can be refunded');
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`wallet:${e.student_id}`]);
  const done = Number((await one(db, `SELECT coalesce(sum(amount_cents), 0)::bigint AS r FROM wallet_entries WHERE refund_of = $1`, [entryId])).r);
  if (done + input.amountCents > -Number(e.amount_cents)) throw conflict('refund_exceeds_purchase', 'The refund is larger than what is left of the purchase');
  const r = await one(db,
    `INSERT INTO wallet_entries (org_id, student_id, kind, amount_cents, category, merchant, refund_of, reason, local_date, recorded_by, idempotency_key, at)
     VALUES ($1,$2,'refund',$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [p.orgId, e.student_id, input.amountCents, e.category, e.merchant, entryId, input.reason, localDateIn(now, TZ), p.userId, input.idempotencyKey, now]);
  await audit(db, p.orgId, p.userId, 'wallet.refund', 'wallet_entry', entryId, { amountCents: input.amountCents, reason: input.reason });
  await enqueue(db, p.orgId, 'wallet_activity', `wallet_refund:${r.id}`, { studentId: e.student_id, amountCents: input.amountCents, reason: input.reason, title: 'refund' });
  return { entryId: r.id, duplicate: false };
}

/** Daily reconciliation: partner-confirmed top-ups against ledger top-ups, totals by kind, and any negative balance. */
export async function reconciliation(db: Db, day: string) {
  const partner = await one(db, `SELECT count(*)::int AS n, coalesce(sum(amount_cents), 0)::bigint AS cents FROM wallet_topups WHERE status = 'confirmed' AND (confirmed_at AT TIME ZONE '${TZ}')::date = $1`, [day]);
  const ledger = await many(db, `SELECT kind, count(*)::int AS n, coalesce(sum(amount_cents), 0)::bigint AS cents FROM wallet_entries WHERE local_date = $1 GROUP BY kind`, [day]);
  const unmatched = await many(db, `SELECT t.id, t.amount_cents AS "amountCents", t.provider_ref AS "providerRef" FROM wallet_topups t
                                    WHERE t.status = 'confirmed' AND NOT EXISTS (SELECT 1 FROM wallet_entries e WHERE e.topup_id = t.id)`);
  const negative = await many(db, `SELECT student_id AS "studentId", sum(amount_cents)::bigint AS "balanceCents" FROM wallet_entries GROUP BY student_id HAVING sum(amount_cents) < 0`);
  const total = Number((await one(db, `SELECT coalesce(sum(amount_cents), 0)::bigint AS b FROM wallet_entries`)).b);
  const lt = ledger.find((l) => l.kind === 'topup');
  return {
    day, partnerTopups: { count: partner.n, cents: Number(partner.cents) }, ledger: Object.fromEntries(ledger.map((l) => [l.kind, { count: l.n, cents: Number(l.cents) }])),
    matched: Number(partner.cents) === Number(lt?.cents ?? 0) && unmatched.length === 0, unmatched, negativeBalances: negative, heldCents: total, simulated: true,
  };
}

export async function overview(db: Db) {
  return {
    mode: await mode(db), realMoneyEnabled: S.REAL_MONEY_ENABLED,
    students: await many(db, `SELECT s.id AS "studentId", s.first_name || ' ' || s.last_name AS name, coalesce(sum(e.amount_cents), 0)::bigint AS "balanceCents", count(e.id)::int AS entries
      FROM students s LEFT JOIN wallet_entries e ON e.student_id = s.id WHERE s.status = 'active' GROUP BY s.id ORDER BY s.last_name, s.first_name`),
  };
}
