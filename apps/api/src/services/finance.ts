import type {
  FinanceOverview,
  InvoiceView,
  PaymentView,
  RecordPaymentInput,
  ReversePaymentInput,
  SandboxPaymentWebhook,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue, nextCounter } from './audit';
import { compensationSummaries } from './compensation';

function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(d, lastDay));
  return dt.toISOString().slice(0, 10);
}

/** Split a total into n integer installments; any remainder cent goes to the last one. */
export function splitInstallments(totalCents: number, n: number): number[] {
  const base = Math.floor(totalCents / n);
  const parts = Array.from({ length: n }, () => base);
  parts[n - 1]! += totalCents - base * n;
  return parts;
}

export async function createEnrollmentInvoice(
  db: Db,
  p: Principal,
  args: {
    studentId: string;
    enrollmentId: string;
    description: string;
    totalCents: number;
    installments: number;
    issueDate: string;
    firstDueDate: string;
  },
): Promise<{ id: string }> {
  const year = args.issueDate.slice(0, 4);
  const n = await nextCounter(db, p.orgId, `invoice:${year}`);
  const number = `INV-${year}-${String(n).padStart(5, '0')}`;
  const parts = splitInstallments(args.totalCents, args.installments);
  const lastDue = addMonths(args.firstDueDate, parts.length - 1);
  const inv = await one<{ id: string }>(
    db,
    `INSERT INTO invoices (org_id, number, student_id, enrollment_id, description, issue_date, due_date, total_cents)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [p.orgId, number, args.studentId, args.enrollmentId, args.description, args.issueDate, lastDue, args.totalCents],
  );
  for (const [i, amount] of parts.entries()) {
    await db.query(
      `INSERT INTO invoice_installments (org_id, invoice_id, seq, due_date, amount_cents) VALUES ($1, $2, $3, $4, $5)`,
      [p.orgId, inv.id, i + 1, addMonths(args.firstDueDate, i), amount],
    );
  }
  await audit(db, p.orgId, p.userId, 'invoice.issued', 'invoice', inv.id, { number, totalCents: args.totalCents });
  return inv;
}

const paymentCols = `p.id, p.kind, p.amount_cents AS "amountCents", p.method, to_char(p.received_on, 'YYYY-MM-DD') AS "receivedOn",
  p.reference, p.reversal_of AS "reversalOf", p.created_at AS "createdAt"`;

export async function getInvoice(db: Db, id: string): Promise<InvoiceView> {
  const inv = await maybeOne(
    db,
    `SELECT i.id, i.number, i.student_id AS "studentId", s.first_name || ' ' || s.last_name AS "studentName",
            i.description, to_char(i.issue_date, 'YYYY-MM-DD') AS "issueDate", to_char(i.due_date, 'YYYY-MM-DD') AS "dueDate",
            i.total_cents AS "totalCents", i.currency,
            COALESCE((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.invoice_id = i.id), 0)::bigint AS "paidCents"
     FROM invoices i JOIN students s ON s.id = i.student_id WHERE i.id = $1`,
    [id],
  );
  if (!inv) throw notFound('Invoice');
  const installments = await many(
    db,
    `SELECT seq, to_char(due_date, 'YYYY-MM-DD') AS "dueDate", amount_cents AS "amountCents"
     FROM invoice_installments WHERE invoice_id = $1 ORDER BY seq`,
    [id],
  );
  const payments = await many<PaymentView>(
    db,
    `SELECT DISTINCT ${paymentCols} FROM payments p JOIN payment_allocations a ON a.payment_id = p.id
     WHERE a.invoice_id = $1 ORDER BY "createdAt"`,
    [id],
  );
  return { ...inv, outstandingCents: inv.totalCents - inv.paidCents, installments, payments };
}

export async function listInvoices(db: Db, studentId?: string): Promise<InvoiceView[]> {
  const ids = await many<{ id: string }>(
    db,
    `SELECT id FROM invoices WHERE ($1::uuid IS NULL OR student_id = $1) ORDER BY issue_date DESC, number DESC LIMIT 200`,
    [studentId ?? null],
  );
  const out: InvoiceView[] = [];
  for (const r of ids) out.push(await getInvoice(db, r.id));
  return out;
}

async function lockInvoiceOutstanding(db: Db, invoiceId: string) {
  const inv = await maybeOne(db, `SELECT id, student_id, total_cents FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
  if (!inv) throw notFound('Invoice');
  const paid = await one<{ paid: number }>(
    db,
    `SELECT COALESCE(sum(amount_cents), 0)::bigint AS paid FROM payment_allocations WHERE invoice_id = $1`,
    [invoiceId],
  );
  return { studentId: inv.student_id as string, outstanding: Number(inv.total_cents) - Number(paid.paid) };
}

/**
 * Records a cash or bank payment and allocates it to one invoice. The
 * idempotency key makes retries return the original payment unchanged.
 */
export async function recordPayment(db: Db, p: Principal, input: RecordPaymentInput) {
  const existing = await maybeOne(db, `SELECT id FROM payments WHERE idempotency_key = $1`, [input.idempotencyKey]);
  if (existing) return { paymentId: existing.id as string, replayed: true, invoice: await getInvoice(db, input.invoiceId) };
  const { studentId, outstanding } = await lockInvoiceOutstanding(db, input.invoiceId);
  if (input.amountCents > outstanding) {
    throw conflict('overpayment', `Amount exceeds the outstanding balance (${outstanding} cents)`, { outstandingCents: outstanding });
  }
  const pay = await one<{ id: string }>(
    db,
    `INSERT INTO payments (org_id, student_id, kind, amount_cents, method, received_on, reference, idempotency_key, recorded_by)
     VALUES ($1, $2, 'payment', $3, $4, $5, $6, $7, $8) RETURNING id`,
    [p.orgId, studentId, input.amountCents, input.method, input.receivedOn, input.reference ?? null, input.idempotencyKey, p.userId],
  );
  await db.query(
    `INSERT INTO payment_allocations (org_id, payment_id, invoice_id, amount_cents) VALUES ($1, $2, $3, $4)`,
    [p.orgId, pay.id, input.invoiceId, input.amountCents],
  );
  await audit(db, p.orgId, p.userId, 'payment.recorded', 'payment', pay.id, { invoiceId: input.invoiceId, amountCents: input.amountCents, method: input.method });
  await enqueue(db, p.orgId, 'payment.recorded', `payment.recorded:${pay.id}`, { paymentId: pay.id, studentId, invoiceId: input.invoiceId, amountCents: input.amountCents });
  return { paymentId: pay.id, replayed: false, invoice: await getInvoice(db, input.invoiceId) };
}

/** Posted payments are never edited: a reversal is a new, negative allocation. */
export async function reversePayment(db: Db, p: Principal, paymentId: string, input: ReversePaymentInput, today: string) {
  const existing = await maybeOne(db, `SELECT id FROM payments WHERE idempotency_key = $1`, [input.idempotencyKey]);
  const original = await maybeOne(
    db,
    `SELECT p.id, p.student_id, p.amount_cents, p.method, p.kind, a.invoice_id FROM payments p
     JOIN payment_allocations a ON a.payment_id = p.id WHERE p.id = $1`,
    [paymentId],
  );
  if (!original) throw notFound('Payment');
  if (existing) return { paymentId: existing.id as string, replayed: true, invoice: await getInvoice(db, original.invoice_id) };
  if (original.kind !== 'payment') throw badRequest('not_reversible', 'Only payments can be reversed');
  // Payments are append-only (no UPDATE grant), so concurrent reversals serialize on the invoice row lock.
  await lockInvoiceOutstanding(db, original.invoice_id);
  const already = await one<{ total: number }>(
    db,
    `SELECT COALESCE(sum(amount_cents), 0)::bigint AS total FROM payments WHERE reversal_of = $1`,
    [paymentId],
  );
  if (Number(already.total) + input.amountCents > Number(original.amount_cents)) {
    throw conflict('reversal_exceeds_payment', 'The reversal exceeds the remaining amount of the original payment');
  }
  const rev = await one<{ id: string }>(
    db,
    `INSERT INTO payments (org_id, student_id, kind, amount_cents, method, received_on, reversal_of, reason, idempotency_key, recorded_by)
     VALUES ($1, $2, 'reversal', $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [p.orgId, original.student_id, input.amountCents, original.method, today, paymentId, input.reason, input.idempotencyKey, p.userId],
  );
  await db.query(
    `INSERT INTO payment_allocations (org_id, payment_id, invoice_id, amount_cents) VALUES ($1, $2, $3, $4)`,
    [p.orgId, rev.id, original.invoice_id, -input.amountCents],
  );
  await audit(db, p.orgId, p.userId, 'payment.reversed', 'payment', rev.id, { reversalOf: paymentId, amountCents: input.amountCents, reason: input.reason });
  await enqueue(db, p.orgId, 'payment.reversed', `payment.reversed:${rev.id}`, { paymentId: rev.id, reversalOf: paymentId, studentId: original.student_id, amountCents: input.amountCents });
  return { paymentId: rev.id, replayed: false, invoice: await getInvoice(db, original.invoice_id) };
}

/** Sandbox card provider: signature already verified by the route. Provider event ID deduplicates retries. */
export async function applySandboxCardPayment(db: Db, orgId: string, evt: SandboxPaymentWebhook) {
  const existing = await maybeOne(db, `SELECT id FROM payments WHERE provider_event_id = $1`, [evt.eventId]);
  if (existing) return { paymentId: existing.id as string, replayed: true };
  const { studentId, outstanding } = await lockInvoiceOutstanding(db, evt.invoiceId);
  if (evt.amountCents > outstanding) throw conflict('overpayment', 'Amount exceeds outstanding balance');
  const pay = await one<{ id: string }>(
    db,
    `INSERT INTO payments (org_id, student_id, kind, amount_cents, method, received_on, provider_event_id, idempotency_key)
     VALUES ($1, $2, 'payment', $3, 'card_sandbox', $4::timestamptz::date, $5, $6) RETURNING id`,
    [orgId, studentId, evt.amountCents, evt.occurredAt, evt.eventId, `webhook:${evt.eventId}`],
  );
  await db.query(
    `INSERT INTO payment_allocations (org_id, payment_id, invoice_id, amount_cents) VALUES ($1, $2, $3, $4)`,
    [orgId, pay.id, evt.invoiceId, evt.amountCents],
  );
  await audit(db, orgId, null, 'payment.webhook_applied', 'payment', pay.id, { providerEventId: evt.eventId, sandbox: true });
  await enqueue(db, orgId, 'payment.recorded', `payment.recorded:${pay.id}`, { paymentId: pay.id, studentId, invoiceId: evt.invoiceId, amountCents: evt.amountCents });
  return { paymentId: pay.id, replayed: false };
}

/**
 * Finance overview. Student receivables and teacher payables are computed from
 * separate ledgers and returned in separate sections; they are never netted.
 */
export async function financeOverview(db: Db): Promise<FinanceOverview> {
  const balances = await many(
    db,
    `SELECT s.id AS "studentId", s.first_name || ' ' || s.last_name AS "studentName",
            COALESCE(b.billed, 0)::bigint AS "billedCents", COALESCE(pd.paid, 0)::bigint AS "paidCents",
            (COALESCE(b.billed, 0) - COALESCE(pd.paid, 0))::bigint AS "outstandingCents"
     FROM students s
     JOIN (SELECT student_id, sum(total_cents) AS billed FROM invoices GROUP BY student_id) b ON b.student_id = s.id
     LEFT JOIN (SELECT i.student_id, sum(a.amount_cents) AS paid FROM payment_allocations a
                JOIN invoices i ON i.id = a.invoice_id GROUP BY i.student_id) pd ON pd.student_id = s.id
     ORDER BY "outstandingCents" DESC, "studentName"`,
  );
  const sum = (k: 'billedCents' | 'paidCents' | 'outstandingCents') => balances.reduce((a, r) => a + Number(r[k]), 0);
  const summaries = await compensationSummaries(db, null);
  const org = await one<{ currency: string }>(db, `SELECT currency FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  return {
    currency: org.currency,
    students: { billedCents: sum('billedCents'), paidCents: sum('paidCents'), outstandingCents: sum('outstandingCents'), balances },
    teachers: {
      approvedAmountCents: summaries.reduce((a, s) => a + s.approvedAmountCents, 0),
      approvedMinutes: summaries.reduce((a, s) => a + s.approvedMinutes, 0),
      summaries,
    },
  };
}
