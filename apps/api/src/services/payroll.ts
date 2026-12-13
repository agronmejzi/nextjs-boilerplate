/**
 * Pay periods, statements, adjustments, payments and correction requests
 * (requirements 20, 21, 22; acceptance scenario B).
 *
 * - Approval fixes a gross earning (teaching.ts). Each earning counts in one
 *   statement month (pay_month).
 * - Locking a month snapshots every teacher's statement. Locked months never
 *   change: later approvals and corrections are posted to an open month, with
 *   the month they relate to and a documented reason.
 * - Payment is recorded separately from approval. Tax and deductions are not
 *   calculated; finance enters what was withheld so gross and take-home stay apart.
 */
import {
  grossEarningCents, monthBounds, type CorrectionRequestInput, type DisbursementInput, type LockPeriodInput,
  type PayAdjustmentInput, type PayMonthFigures, type ResolveCorrectionInput,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit, enqueue } from './audit';
import { approveSession, findRate } from './teaching';
import { periodLines, type PeriodLine } from './pay-bases';
import { renderPdf, type PdfLine } from '../docs/pdf';
import { renderXlsx } from '../docs/xlsx';

const first = (month: string) => `${month}-01`;
const monthLabel = (month: string) => `${month.slice(5, 7)}.${month.slice(0, 4)}`;
const nextMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** Serialises locking, approvals and postings for one month of one school. */
export async function lockMonthRow(db: Db, orgId: string, month: string) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`pay:${orgId}:${month}`]);
}

export async function isLocked(db: Db, month: string): Promise<boolean> {
  return !!(await maybeOne(db, `SELECT 1 FROM pay_periods WHERE month = $1`, [first(month)]));
}

/** First month at or after `month` that is not locked. */
export async function firstOpenMonth(db: Db, month: string): Promise<string> {
  let m = month;
  for (let i = 0; i < 120 && (await isLocked(db, m)); i++) m = nextMonth(m);
  return m;
}

function canReadPay(p: Principal, teacherId: string) {
  const own = p.teacherId === teacherId && hasPermission(p, 'compensation.read_own');
  if (!own && !hasPermission(p, 'compensation.read_all')) throw forbidden("You cannot view another teacher's pay");
}

// ------------------------------------------------------------------ statements

export interface StatementLine {
  teachingSessionId: string;
  localDate: string;
  groupName: string;
  payableMinutes: number;
  basis: string;
  rateCents: number;
  amountCents: number;
  /** Month of the class; differs from the statement month for a late approval. */
  classMonth: string;
  note: string | null;
}

export interface Statement {
  teacherId: string;
  teacherName: string;
  month: string;
  locked: boolean;
  lockedAt: string | null;
  minutes: number;
  earningsCents: number;
  adjustmentsCents: number;
  grossCents: number;
  lines: StatementLine[];
  /** Monthly bases and late cancellations (requirement 20). */
  periodLines: PeriodLine[];
  adjustments: Array<{ id: string; amountCents: number; minutes: number; reason: string; relatesToMonth: string | null; createdAt: string }>;
  payments: Array<{ id: string; grossCents: number; withheldCents: number; netCents: number; paidOn: string; method: string; reference: string | null; reversesId: string | null; reason: string | null }>;
  paidGrossCents: number;
  withheldCents: number;
  paidNetCents: number;
  outstandingCents: number;
}

async function liveStatement(db: Db, teacherId: string, month: string) {
  const lines = await many(
    db,
    `SELECT te.teaching_session_id AS "teachingSessionId", to_char(o.local_date, 'YYYY-MM-DD') AS "localDate", g.name AS "groupName",
            te.payable_minutes AS "payableMinutes", te.basis, te.rate_cents::int AS "rateCents", te.amount_cents::int AS "amountCents",
            to_char(o.local_date, 'YYYY-MM') AS "classMonth", ts.approval_note AS note
     FROM teaching_earnings te JOIN teaching_sessions ts ON ts.id = te.teaching_session_id
     JOIN occurrences o ON o.id = ts.occurrence_id JOIN groups g ON g.id = o.group_id
     WHERE te.teacher_id = $1 AND te.pay_month = $2 ORDER BY o.local_date, o.starts_at`,
    [teacherId, first(month)],
  ) as StatementLine[];
  const adjustments = (await many(
    db,
    `SELECT id, amount_cents::int AS "amountCents", minutes, reason, to_char(relates_to_month, 'YYYY-MM') AS "relatesToMonth", created_at
     FROM pay_adjustments WHERE teacher_id = $1 AND pay_month = $2 ORDER BY created_at`,
    [teacherId, first(month)],
  )).map(({ created_at, ...a }) => ({ ...a, createdAt: created_at.toISOString() }));
  const periodLinesList = await periodLines(db, teacherId, month);
  const earningsCents = lines.reduce((a, l) => a + l.amountCents, 0) + periodLinesList.reduce((a, l) => a + l.amountCents, 0);
  const adjustmentsCents = adjustments.reduce((a, x) => a + x.amountCents, 0);
  const minutes = lines.reduce((a, l) => a + l.payableMinutes, 0) + adjustments.reduce((a, x) => a + x.minutes, 0)
    + periodLinesList.reduce((a, l) => a + l.minutes, 0);
  return { lines, periodLines: periodLinesList, adjustments, earningsCents, adjustmentsCents, grossCents: earningsCents + adjustmentsCents, minutes };
}

export async function statement(db: Db, teacherId: string, month: string): Promise<Statement> {
  const t = await maybeOne(db, `SELECT id, display_name FROM teachers WHERE id = $1`, [teacherId]);
  if (!t) throw notFound('Teacher');
  const period = await maybeOne(db, `SELECT id, locked_at FROM pay_periods WHERE month = $1`, [first(month)]);
  const snap = period
    ? await maybeOne(db, `SELECT * FROM pay_statements WHERE period_id = $1 AND teacher_id = $2`, [period.id, teacherId])
    : null;
  const body = snap
    ? { periodLines: [] as PeriodLine[], ...(snap.lines as { lines: StatementLine[]; periodLines?: PeriodLine[]; adjustments: Statement['adjustments'] }), earningsCents: Number(snap.earnings_cents),
        adjustmentsCents: Number(snap.adjustments_cents), grossCents: Number(snap.gross_cents), minutes: snap.minutes }
    : period
      ? { lines: [], periodLines: [], adjustments: [], earningsCents: 0, adjustmentsCents: 0, grossCents: 0, minutes: 0 }
      : await liveStatement(db, teacherId, month);
  const payments = (await many(
    db,
    `SELECT id, gross_cents::int AS "grossCents", withheld_cents::int AS "withheldCents", to_char(paid_on, 'YYYY-MM-DD') AS "paidOn",
            method, reference, reverses_id AS "reversesId", reason
     FROM pay_disbursements WHERE teacher_id = $1 AND month = $2 ORDER BY created_at`,
    [teacherId, first(month)],
  )).map((x) => ({ ...x, netCents: x.grossCents - x.withheldCents }));
  const paidGrossCents = payments.reduce((a, x) => a + x.grossCents, 0);
  const withheldCents = payments.reduce((a, x) => a + x.withheldCents, 0);
  return {
    teacherId, teacherName: t.display_name, month, locked: !!period, lockedAt: period?.locked_at.toISOString() ?? null,
    ...body, payments, paidGrossCents, withheldCents, paidNetCents: paidGrossCents - withheldCents,
    outstandingCents: body.grossCents - paidGrossCents,
  };
}

export async function teacherStatement(db: Db, p: Principal, teacherId: string, month: string) {
  canReadPay(p, teacherId);
  return statement(db, teacherId, month);
}

// ------------------------------------------------------------------ periods

export async function periodOverview(db: Db, month: string) {
  const { from, to } = monthBounds(month);
  const period = await maybeOne(
    db,
    `SELECT pp.locked_at, pp.note, u.full_name FROM pay_periods pp JOIN users u ON u.id = pp.locked_by WHERE pp.month = $1`,
    [first(month)],
  );
  const unreviewed = await one<{ n: number }>(
    db,
    `SELECT count(*)::int AS n FROM teaching_sessions ts JOIN occurrences o ON o.id = ts.occurrence_id
     WHERE o.local_date BETWEEN $1 AND $2 AND ts.approval_status IN ('not_ready','pending','needs_review')`,
    [from, to],
  );
  const openCorrections = await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM pay_correction_requests WHERE month = $1 AND status = 'open'`, [first(month)]);
  const teachers = await many(db, `SELECT id FROM teachers ORDER BY display_name`);
  const statements: Statement[] = [];
  for (const t of teachers) statements.push(await statement(db, t.id, month));
  return {
    month, locked: !!period, lockedAt: period?.locked_at.toISOString() ?? null, lockedBy: period?.full_name ?? null, note: period?.note ?? null,
    unreviewedRecords: unreviewed.n, openCorrections: openCorrections.n,
    teachers: statements.map(({ lines, periodLines: pl, adjustments, payments, ...s }) => ({ ...s, lineCount: lines.length + pl.length, adjustmentCount: adjustments.length, paymentCount: payments.length })),
    totals: {
      grossCents: statements.reduce((a, s) => a + s.grossCents, 0),
      paidGrossCents: statements.reduce((a, s) => a + s.paidGrossCents, 0),
      outstandingCents: statements.reduce((a, s) => a + s.outstandingCents, 0),
    },
  };
}

export async function lockPeriod(db: Db, p: Principal, month: string, input: LockPeriodInput, now: Date) {
  await lockMonthRow(db, p.orgId, month);
  const existing = await maybeOne(db, `SELECT id FROM pay_periods WHERE month = $1`, [first(month)]);
  if (existing) return { replayed: true, statements: (await many(db, `SELECT id FROM pay_statements WHERE period_id = $1`, [existing.id])).length };
  const { from, to } = monthBounds(month);
  if (now.toISOString().slice(0, 10) <= to) throw conflict('month_not_over', 'A month can be locked only after it has ended');
  const unreviewed = await one<{ n: number }>(
    db,
    `SELECT count(*)::int AS n FROM teaching_sessions ts JOIN occurrences o ON o.id = ts.occurrence_id
     WHERE o.local_date BETWEEN $1 AND $2 AND ts.approval_status IN ('not_ready','pending','needs_review')`,
    [from, to],
  );
  if (unreviewed.n > 0 && !input.acknowledgeUnreviewed) {
    throw conflict('unreviewed_records', `${unreviewed.n} teaching records of this month are not reviewed yet. Review them, or confirm that they will be paid later through an open month.`, { count: unreviewed.n });
  }
  if (unreviewed.n > 0 && !input.note) throw badRequest('note_required', 'Add a note explaining why the month is locked with unreviewed records');
  const period = await one<{ id: string }>(
    db,
    `INSERT INTO pay_periods (org_id, month, status, locked_by, locked_at, note) VALUES ($1, $2, 'locked', $3, $4, $5) RETURNING id`,
    [p.orgId, first(month), p.userId, now, input.note ?? null],
  );
  const teachers = await many(db, `SELECT id, user_id FROM teachers ORDER BY display_name`);
  let count = 0;
  for (const t of teachers) {
    const s = await liveStatement(db, t.id, month);
    if (s.lines.length === 0 && s.adjustments.length === 0 && s.periodLines.length === 0) continue;
    const st = await one<{ id: string }>(
      db,
      `INSERT INTO pay_statements (org_id, period_id, teacher_id, month, minutes, earnings_cents, adjustments_cents, gross_cents, lines, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [p.orgId, period.id, t.id, first(month), s.minutes, s.earningsCents, s.adjustmentsCents, s.grossCents,
        JSON.stringify({ lines: s.lines, periodLines: s.periodLines, adjustments: s.adjustments }), now],
    );
    // One in-app notice per statement; the teacher reads the figures after signing in.
    await enqueue(db, p.orgId, 'pay_statement_ready', `pay_statement:${st.id}`, { recipientUserId: t.user_id, title: monthLabel(month) });
    count++;
  }
  await audit(db, p.orgId, p.userId, 'pay_period.locked', 'pay_period', period.id, { month, statements: count, unreviewed: unreviewed.n, note: input.note ?? null });
  return { replayed: false, statements: count };
}

// ------------------------------------------------------------------ approvals in bulk

export async function bulkApprove(db: Db, p: Principal, sessionIds: string[], now: Date) {
  const results: Array<{ teachingSessionId: string; ok: boolean; amountCents?: number; replayed?: boolean; code?: string; message?: string }> = [];
  for (const id of [...new Set(sessionIds)]) {
    await db.query('SAVEPOINT bulk_item');
    try {
      const r = await approveSession(db, p, id, undefined, now);
      await db.query('RELEASE SAVEPOINT bulk_item');
      results.push({ teachingSessionId: id, ok: true, amountCents: r.amountCents, replayed: r.replayed });
    } catch (err) {
      await db.query('ROLLBACK TO SAVEPOINT bulk_item');
      if (!(err instanceof ApiError)) throw err;
      results.push({ teachingSessionId: id, ok: false, code: err.code, message: err.message });
    }
  }
  return { approved: results.filter((r) => r.ok && !r.replayed).length, skipped: results.filter((r) => !r.ok).length, results };
}

// ------------------------------------------------------------------ adjustments

export async function addAdjustment(db: Db, p: Principal, input: PayAdjustmentInput, now: Date) {
  await lockMonthRow(db, p.orgId, input.payMonth);
  if (await isLocked(db, input.payMonth)) throw conflict('period_locked', 'This month is locked. Post the adjustment to an open month.');
  const t = await maybeOne(db, `SELECT id, user_id FROM teachers WHERE id = $1`, [input.teacherId]);
  if (!t) throw notFound('Teacher');
  if (t.user_id === p.userId) throw forbidden('You cannot adjust your own pay');
  if (input.teachingSessionId) {
    const s = await maybeOne(db, `SELECT teacher_id FROM teaching_sessions WHERE id = $1`, [input.teachingSessionId]);
    if (!s || s.teacher_id !== input.teacherId) throw badRequest('wrong_session', 'The teaching record does not belong to this teacher');
  }
  const a = await one<{ id: string }>(
    db,
    `INSERT INTO pay_adjustments (org_id, teacher_id, pay_month, relates_to_month, teaching_session_id, amount_cents, minutes, reason, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [p.orgId, input.teacherId, first(input.payMonth), input.relatesToMonth ? first(input.relatesToMonth) : null, input.teachingSessionId ?? null,
      input.amountCents, input.minutes, input.reason, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, 'pay_adjustment.created', 'pay_adjustment', a.id, { ...input });
  return a;
}

// ------------------------------------------------------------------ payments

export async function recordDisbursement(db: Db, p: Principal, input: DisbursementInput, now: Date) {
  const prior = await maybeOne(db, `SELECT id, teacher_id, gross_cents FROM pay_disbursements WHERE idempotency_key = $1`, [input.idempotencyKey]);
  if (prior) {
    if (prior.teacher_id !== input.teacherId || Number(prior.gross_cents) !== input.grossCents) {
      throw conflict('idempotency_mismatch', 'This idempotency key was used for a different payment');
    }
    return { id: prior.id, replayed: true };
  }
  await lockMonthRow(db, p.orgId, input.month);
  if (!(await isLocked(db, input.month))) throw conflict('period_open', 'Lock the month before recording payments for it');
  const s = await statement(db, input.teacherId, input.month);
  const t = await one(db, `SELECT user_id FROM teachers WHERE id = $1`, [input.teacherId]);
  if (t.user_id === p.userId) throw forbidden('You cannot record a payment to yourself');
  if (input.grossCents > s.outstandingCents) {
    throw conflict('exceeds_outstanding', 'The payment is larger than the outstanding gross amount for this month', { outstandingCents: s.outstandingCents });
  }
  const r = await one<{ id: string }>(
    db,
    `INSERT INTO pay_disbursements (org_id, teacher_id, month, gross_cents, withheld_cents, paid_on, method, reference, idempotency_key, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [p.orgId, input.teacherId, first(input.month), input.grossCents, input.withheldCents, input.paidOn, input.method, input.reference ?? null,
      input.idempotencyKey, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, 'pay_disbursement.recorded', 'pay_disbursement', r.id, { ...input });
  return { id: r.id, replayed: false };
}

export async function reverseDisbursement(db: Db, p: Principal, id: string, reason: string, now: Date) {
  // Append-only table: serialise reversals of one payment with an advisory lock instead of FOR UPDATE.
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`pay-reversal:${id}`]);
  const d = await maybeOne(db, `SELECT * FROM pay_disbursements WHERE id = $1`, [id]);
  if (!d) throw notFound('Payment');
  if (d.reverses_id) throw conflict('is_reversal', 'A reversal cannot be reversed');
  const already = await maybeOne(db, `SELECT id FROM pay_disbursements WHERE reverses_id = $1`, [id]);
  if (already) return { id: already.id, replayed: true };
  const r = await one<{ id: string }>(
    db,
    `INSERT INTO pay_disbursements (org_id, teacher_id, month, gross_cents, withheld_cents, paid_on, method, reference, idempotency_key, reverses_id, reason, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [p.orgId, d.teacher_id, d.month, -Number(d.gross_cents), -Number(d.withheld_cents), now.toISOString().slice(0, 10), d.method, d.reference,
      `reversal:${id}`, id, reason, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, 'pay_disbursement.reversed', 'pay_disbursement', r.id, { reverses: id, reason });
  return { id: r.id, replayed: false };
}

// ------------------------------------------------------------------ correction requests

export async function createCorrection(db: Db, p: Principal, input: CorrectionRequestInput, now: Date) {
  if (!p.teacherId || !hasPermission(p, 'compensation.read_own')) throw forbidden('Only teachers can request a pay correction');
  if (input.teachingSessionId) {
    const s = await maybeOne(db, `SELECT teacher_id FROM teaching_sessions WHERE id = $1`, [input.teachingSessionId]);
    if (!s || s.teacher_id !== p.teacherId) throw badRequest('wrong_session', 'The teaching record is not yours');
  }
  const r = await one<{ id: string }>(
    db,
    `INSERT INTO pay_correction_requests (org_id, teacher_id, month, teaching_session_id, message, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [p.orgId, p.teacherId, first(input.month), input.teachingSessionId ?? null, input.message, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, 'pay_correction.requested', 'pay_correction_request', r.id, { month: input.month });
  return r;
}

export async function listCorrections(db: Db, p: Principal, opts: { teacherId?: string; status?: string; month?: string }) {
  const teacherId = hasPermission(p, 'compensation.read_all') ? (opts.teacherId ?? null) : p.teacherId;
  if (!teacherId && !hasPermission(p, 'compensation.read_all')) throw forbidden();
  const rows = await many(
    db,
    `SELECT c.id, c.teacher_id AS "teacherId", t.display_name AS "teacherName", to_char(c.month, 'YYYY-MM') AS month,
            c.teaching_session_id AS "teachingSessionId", to_char(o.local_date, 'YYYY-MM-DD') AS "classDate", c.message, c.status,
            c.resolution, u.full_name AS "resolvedBy", c.resolved_at, c.created_at
     FROM pay_correction_requests c JOIN teachers t ON t.id = c.teacher_id
     LEFT JOIN teaching_sessions ts ON ts.id = c.teaching_session_id LEFT JOIN occurrences o ON o.id = ts.occurrence_id
     LEFT JOIN users u ON u.id = c.resolved_by
     WHERE ($1::uuid IS NULL OR c.teacher_id = $1) AND ($2::text IS NULL OR c.status = $2) AND ($3::date IS NULL OR c.month = $3)
     ORDER BY c.created_at DESC LIMIT 200`,
    [teacherId, opts.status ?? null, opts.month ? first(opts.month) : null],
  );
  return rows.map(({ resolved_at, created_at, ...r }) => ({ ...r, resolvedAt: resolved_at?.toISOString() ?? null, createdAt: created_at.toISOString() }));
}

export async function resolveCorrection(db: Db, p: Principal, id: string, input: ResolveCorrectionInput, now: Date) {
  const c = await maybeOne(db, `SELECT c.*, to_char(c.month, 'YYYY-MM') AS month_key, t.user_id FROM pay_correction_requests c JOIN teachers t ON t.id = c.teacher_id WHERE c.id = $1 FOR UPDATE OF c`, [id]);
  if (!c) throw notFound('Correction request');
  if (c.user_id === p.userId) throw forbidden('You cannot answer your own correction request');
  if (c.status !== 'open') throw conflict('already_answered', 'This request was already answered');
  await db.query(
    `UPDATE pay_correction_requests SET status = $2, resolution = $3, resolved_by = $4, resolved_at = $5 WHERE id = $1`,
    [id, input.status, input.resolution, p.userId, now],
  );
  const month = c.month_key as string;
  await enqueue(db, p.orgId, 'pay_correction_answered', `pay_correction:${id}`, { recipientUserId: c.user_id, title: monthLabel(month), reason: input.resolution });
  await audit(db, p.orgId, p.userId, 'pay_correction.answered', 'pay_correction_request', id, { status: input.status });
}

// ------------------------------------------------------------------ teacher financial dashboard

export async function payDashboard(db: Db, p: Principal, teacherId: string, year: number, now: Date = new Date()) {
  canReadPay(p, teacherId);
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const byMonth = async (sql: string) => {
    const rows = await many(db, sql, [teacherId, from, to]);
    return new Map(rows.map((r) => [r.month as string, r]));
  };
  const planned = await byMonth(
    `SELECT to_char(local_date, 'YYYY-MM') AS month,
            sum(extract(epoch FROM ends_at - starts_at)::int / 60 - planned_break_minutes)::int AS minutes
     FROM occurrences WHERE teacher_id = $1 AND local_date BETWEEN $2 AND $3 AND status <> 'cancelled' GROUP BY 1`,
  );
  const delivered = await byMonth(
    `SELECT to_char(o.local_date, 'YYYY-MM') AS month, sum(ts.payable_minutes)::int AS minutes,
            sum(greatest(0, ts.payable_minutes - ts.planned_minutes))::int AS overtime
     FROM teaching_sessions ts JOIN occurrences o ON o.id = ts.occurrence_id
     WHERE ts.teacher_id = $1 AND o.local_date BETWEEN $2 AND $3 AND ts.state = 'ended' AND ts.approval_status <> 'rejected' GROUP BY 1`,
  );
  const approved = await byMonth(
    `SELECT to_char(pay_month, 'YYYY-MM') AS month, sum(payable_minutes)::int AS minutes, sum(amount_cents)::int AS cents
     FROM teaching_earnings WHERE teacher_id = $1 AND pay_month BETWEEN $2 AND $3 GROUP BY 1`,
  );
  const adjustments = await byMonth(
    `SELECT to_char(pay_month, 'YYYY-MM') AS month, sum(amount_cents)::int AS cents
     FROM pay_adjustments WHERE teacher_id = $1 AND pay_month BETWEEN $2 AND $3 GROUP BY 1`,
  );
  const paid = await byMonth(
    `SELECT to_char(month, 'YYYY-MM') AS month, sum(gross_cents)::int AS gross, sum(withheld_cents)::int AS withheld
     FROM pay_disbursements WHERE teacher_id = $1 AND month BETWEEN $2 AND $3 GROUP BY 1`,
  );
  const disputed = await byMonth(
    `SELECT to_char(o.local_date, 'YYYY-MM') AS month, sum(coalesce(ts.payable_minutes, 0))::int AS minutes
     FROM pay_correction_requests c JOIN teaching_sessions ts ON ts.id = c.teaching_session_id JOIN occurrences o ON o.id = ts.occurrence_id
     WHERE c.teacher_id = $1 AND o.local_date BETWEEN $2 AND $3 AND c.status = 'open' GROUP BY 1`,
  );
  const locked = new Set((await many(db, `SELECT to_char(month, 'YYYY-MM') AS m FROM pay_periods WHERE month BETWEEN $1 AND $2`, [from, to])).map((r) => r.m));
  // Pending records valued at the rate in effect on the class date: an estimate, labelled as such in the UI.
  const pendingRows = await many(
    db,
    `SELECT to_char(o.local_date, 'YYYY-MM') AS month, to_char(o.local_date, 'YYYY-MM-DD') AS day, o.group_id, ts.payable_minutes
     FROM teaching_sessions ts JOIN occurrences o ON o.id = ts.occurrence_id
     WHERE ts.teacher_id = $1 AND o.local_date BETWEEN $2 AND $3 AND ts.state = 'ended' AND ts.approval_status IN ('pending','needs_review')`,
    [teacherId, from, to],
  );
  const pending = new Map<string, { minutes: number; cents: number }>();
  for (const r of pendingRows) {
    const rate = await findRate(db, teacherId, r.group_id, r.day);
    const cents = rate ? grossEarningCents(r.payable_minutes, { basis: rate.basis, rateCents: Number(rate.rate_cents) }) : 0;
    const cur = pending.get(r.month) ?? { minutes: 0, cents: 0 };
    pending.set(r.month, { minutes: cur.minutes + r.payable_minutes, cents: cur.cents + cents });
  }
  const months: PayMonthFigures[] = [];
  for (let m = 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    // Monthly bases and late cancellations count once the month has started (requirement 20).
    const periodCents = key <= now.toISOString().slice(0, 7)
      ? (await statement(db, teacherId, key)).periodLines.reduce((a, l) => a + l.amountCents, 0) : 0;
    const approvedCents = (approved.get(key)?.cents ?? 0) + periodCents;
    const adjustmentsCents = adjustments.get(key)?.cents ?? 0;
    const grossCents = approvedCents + adjustmentsCents;
    const paidGrossCents = paid.get(key)?.gross ?? 0;
    const withheldCents = paid.get(key)?.withheld ?? 0;
    months.push({
      month: key, locked: locked.has(key),
      plannedMinutes: planned.get(key)?.minutes ?? 0,
      deliveredMinutes: delivered.get(key)?.minutes ?? 0,
      approvedMinutes: approved.get(key)?.minutes ?? 0,
      pendingMinutes: pending.get(key)?.minutes ?? 0,
      disputedMinutes: disputed.get(key)?.minutes ?? 0,
      overtimeMinutes: delivered.get(key)?.overtime ?? 0,
      approvedCents, adjustmentsCents,
      expectedCents: grossCents + (pending.get(key)?.cents ?? 0),
      grossCents, paidGrossCents, withheldCents, paidNetCents: paidGrossCents - withheldCents,
      outstandingCents: grossCents - paidGrossCents,
    });
  }
  const sum = (k: keyof PayMonthFigures) => months.reduce((a, x) => a + (x[k] as number), 0);
  const totals = Object.fromEntries(
    (['plannedMinutes', 'deliveredMinutes', 'approvedMinutes', 'pendingMinutes', 'disputedMinutes', 'overtimeMinutes', 'approvedCents', 'adjustmentsCents',
      'expectedCents', 'grossCents', 'paidGrossCents', 'withheldCents', 'paidNetCents', 'outstandingCents'] as const).map((k) => [k, sum(k)]),
  );
  const t = await one(db, `SELECT display_name FROM teachers WHERE id = $1`, [teacherId]);
  return { teacherId, teacherName: t.display_name, year, months, totals };
}

// ------------------------------------------------------------------ exports

const L = {
  sq: {
    title: 'Pasqyra e pagës', teacher: 'Mësuesi', month: 'Muaji', locked: 'E mbyllur më', draft: 'DRAFT: muaji nuk është mbyllur; shifrat mund të ndryshojnë.',
    date: 'Data', group: 'Grupi', minutes: 'Minuta', rate: 'Tarifa', amount: 'Shuma', lines: 'Orët e miratuara', adjustments: 'Rregullimet e dokumentuara',
    earnings: 'Fitimet nga orët', adjTotal: 'Rregullimet', gross: 'Bruto', payments: 'Pagesat', paidGross: 'Paguar (bruto)', withheld: 'Mbajtur (tatime/kontribute)',
    net: 'Paguar neto', outstanding: 'Mbetur për t’u paguar (bruto)', late: 'miratim i vonuar për', reason: 'Arsyeja', none: 'Asnjë',
    grossNote: 'Shumat janë bruto. Platforma nuk llogarit tatime ose kontribute; shuma e mbajtur regjistrohet nga financat në çdo pagesë.',
    hours: 'Orë', paidOn: 'Data e pagesës', method: 'Mënyra', reversal: 'kthim', summary: 'Përmbledhje', basis: 'Baza', classMonth: 'Muaji i orës',
    per_60_min: 'për 60 min', per_45_min: 'për 45 min', per_session: 'për seancë', per_eligible_student: 'për student të pranishëm',
    per_day: 'për ditë mësimi', per_month: 'në muaj', base_plus_overtime: 'bazë + orë shtesë', revenue_share: 'pjesë nga të ardhurat',
    per_completed_course: 'për kurs të përfunduar', late_cancellation: 'anulim i vonuar', periodLines: 'Pagesa mujore dhe anulime të vonuara', bank_transfer: 'transfertë bankare', cash: 'para në dorë', other: 'tjetër',
  },
  en: {
    title: 'Pay statement', teacher: 'Teacher', month: 'Month', locked: 'Locked on', draft: 'DRAFT: the month is not locked; figures may change.',
    date: 'Date', group: 'Group', minutes: 'Minutes', rate: 'Rate', amount: 'Amount', lines: 'Approved classes', adjustments: 'Documented adjustments',
    earnings: 'Class earnings', adjTotal: 'Adjustments', gross: 'Gross', payments: 'Payments', paidGross: 'Paid (gross)', withheld: 'Withheld (tax/contributions)',
    net: 'Paid net', outstanding: 'Outstanding (gross)', late: 'late approval for', reason: 'Reason', none: 'None',
    grossNote: 'Amounts are gross. The platform does not calculate tax or contributions; finance records the amount withheld on each payment.',
    hours: 'Hours', paidOn: 'Paid on', method: 'Method', reversal: 'reversal', summary: 'Summary', basis: 'Basis', classMonth: 'Class month',
    per_60_min: 'per 60 min', per_45_min: 'per 45 min', per_session: 'per session', per_eligible_student: 'per student present',
    per_day: 'per teaching day', per_month: 'per month', base_plus_overtime: 'base + overtime', revenue_share: 'revenue share',
    per_completed_course: 'per completed course', late_cancellation: 'late cancellation', periodLines: 'Monthly pay and late cancellations', bank_transfer: 'bank transfer', cash: 'cash', other: 'other',
  },
};
type Lang = keyof typeof L;
const lang = (p: Principal): Lang => (p.locale === 'en' ? 'en' : 'sq');
const money = (cents: number, l: Lang) => new Intl.NumberFormat(l === 'sq' ? 'de-DE' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const day = (iso: string, l: Lang) => (l === 'sq' ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso);
const label = (l: Lang, k: string) => (L[l] as Record<string, string>)[k] ?? k;

export async function statementPdf(db: Db, p: Principal, teacherId: string, month: string): Promise<Buffer> {
  canReadPay(p, teacherId);
  const s = await statement(db, teacherId, month);
  const org = await one(db, `SELECT name FROM organizations WHERE id = $1`, [p.orgId]);
  const l = lang(p);
  const T = L[l];
  const R = 545;
  const out: PdfLine[] = [
    { text: org.name, size: 9 },
    { text: `${T.title}: ${s.teacherName}`, bold: true, size: 16, gap: 4 },
    { text: `${T.month}: ${monthLabel(month)}` },
    { text: s.locked ? `${T.locked} ${day(s.lockedAt!.slice(0, 10), l)}` : T.draft, bold: !s.locked },
    { text: T.lines, bold: true, size: 12, gap: 10 },
    { text: T.date, bold: true, cols: [[T.minutes, 330], [T.rate, 430], [T.amount, R]] },
  ];
  if (s.lines.length === 0) out.push({ text: T.none });
  for (const x of s.lines) {
    const late = x.classMonth !== month ? ` (${T.late} ${monthLabel(x.classMonth)})` : '';
    out.push({ text: `${day(x.localDate, l)}  ${x.groupName}${late}`.slice(0, 60), cols: [[String(x.payableMinutes), 330], [`${money(x.rateCents, l)} ${label(l, x.basis)}`, 430], [money(x.amountCents, l), R]] });
  }
  if (s.periodLines.length > 0) {
    out.push({ text: label(l, 'periodLines'), bold: true, size: 12, gap: 10 });
    for (const x of s.periodLines) {
      const what = x.kind === 'late_cancellation' ? `${day(x.localDate!, l)}  ${label(l, 'late_cancellation')}` : label(l, x.basis);
      out.push({ text: `${what}${x.groupName ? `  ${x.groupName}` : ''}`.slice(0, 60), cols: [[x.minutes ? String(x.minutes) : '', 330], [money(x.amountCents, l), R]] });
    }
  }
  out.push({ text: T.adjustments, bold: true, size: 12, gap: 10 });
  if (s.adjustments.length === 0) out.push({ text: T.none });
  for (const a of s.adjustments) {
    out.push({ text: `${a.reason}${a.relatesToMonth ? ` (${monthLabel(a.relatesToMonth)})` : ''}`.slice(0, 70), cols: [[String(a.minutes || ''), 330], [money(a.amountCents, l), R]] });
  }
  out.push(
    { text: T.earnings, gap: 10, cols: [[money(s.earningsCents, l), R]] },
    { text: T.adjTotal, cols: [[money(s.adjustmentsCents, l), R]] },
    { text: `${T.gross} (${(s.minutes / 60).toFixed(2)} ${T.hours.toLowerCase()})`, bold: true, cols: [[money(s.grossCents, l), R]] },
    { text: T.payments, bold: true, size: 12, gap: 10 },
  );
  if (s.payments.length === 0) out.push({ text: T.none });
  for (const x of s.payments) {
    out.push({ text: `${day(x.paidOn, l)}  ${label(l, x.method)}${x.reversesId ? ` (${T.reversal}: ${x.reason ?? ''})` : ''}${x.reference ? `  ${x.reference}` : ''}`.slice(0, 70), cols: [[money(x.grossCents, l), R]] });
  }
  out.push(
    { text: T.paidGross, gap: 6, cols: [[money(s.paidGrossCents, l), R]] },
    { text: T.withheld, cols: [[money(s.withheldCents, l), R]] },
    { text: T.net, cols: [[money(s.paidNetCents, l), R]] },
    { text: T.outstanding, bold: true, cols: [[money(s.outstandingCents, l), R]] },
    { text: T.grossNote, size: 8, gap: 14 },
  );
  return renderPdf(out, `${org.name} · ${T.title} ${monthLabel(month)}`);
}

export async function periodXlsx(db: Db, p: Principal, month: string): Promise<Buffer> {
  const l = lang(p);
  const T = L[l];
  const overview = await periodOverview(db, month);
  const full: Statement[] = [];
  for (const t of overview.teachers) full.push(await statement(db, t.teacherId, month));
  const eur = (c: number) => c / 100;
  return renderXlsx([
    {
      name: T.summary,
      rows: [
        [T.teacher, T.month, T.hours, T.earnings, T.adjTotal, T.gross, T.paidGross, T.withheld, T.net, T.outstanding],
        ...full.map((s) => [s.teacherName, month, Math.round(s.minutes / 60 * 100) / 100, eur(s.earningsCents), eur(s.adjustmentsCents), eur(s.grossCents),
          eur(s.paidGrossCents), eur(s.withheldCents), eur(s.paidNetCents), eur(s.outstandingCents)]),
        [overview.locked ? `${T.locked} ${overview.lockedAt?.slice(0, 10)}` : T.draft],
        [T.grossNote],
      ],
    },
    {
      name: T.lines,
      rows: [
        [T.teacher, T.date, T.group, T.minutes, T.basis, T.rate, T.amount, T.classMonth, T.reason],
        ...full.flatMap((s) => s.lines.map((x) => [s.teacherName, x.localDate, x.groupName, x.payableMinutes, label(l, x.basis), eur(x.rateCents), eur(x.amountCents), x.classMonth, x.note])),
        ...full.flatMap((s) => s.periodLines.map((x) => [s.teacherName, x.localDate ?? month, x.groupName ?? '', x.minutes || x.quantity,
          x.kind === 'late_cancellation' ? label(l, 'late_cancellation') : label(l, x.basis), eur(x.rateCents), eur(x.amountCents), month, null])),
      ],
    },
    {
      name: T.adjustments,
      rows: [
        [T.teacher, T.amount, T.minutes, T.reason, T.classMonth],
        ...full.flatMap((s) => s.adjustments.map((a) => [s.teacherName, eur(a.amountCents), a.minutes, a.reason, a.relatesToMonth])),
      ],
    },
    {
      name: T.payments,
      rows: [
        [T.teacher, T.paidOn, T.method, T.paidGross, T.withheld, T.net, T.reason],
        ...full.flatMap((s) => s.payments.map((x) => [s.teacherName, x.paidOn, label(l, x.method), eur(x.grossCents), eur(x.withheldCents), eur(x.netCents), x.reason])),
      ],
    },
  ]);
}
