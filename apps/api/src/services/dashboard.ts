/**
 * Institutional dashboard (requirement 06). Every figure is computed from the
 * records it summarizes, carries a link to those records and the time of the
 * newest record behind it. Finance figures need finance permissions.
 */
import type { DashboardQuery } from '@edu/shared';
import { one, type Db } from '../db';
import { hasPermission, type Principal } from '../auth';
import { academicPerformance } from './learning';

export interface Metric {
  key: string;
  value: number | null;
  /** For money metrics. */
  currency?: string;
  /** Extra numbers that explain the value (e.g. numerator/denominator). */
  detail?: Record<string, number>;
  /** Web page with the underlying records, already filtered. */
  link: string | null;
  /** Newest underlying record (null when there are none). */
  lastRecordAt: string | null;
  /** Why the value is missing (no permission, feature not available yet). */
  unavailable?: 'no_permission' | 'not_available_yet';
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export async function dashboard(db: Db, p: Principal, q: DashboardQuery, now: Date, today: string) {
  // Group filter shared by most metrics.
  const gf = `(g.campus_id = $3::uuid OR $3::uuid IS NULL) AND (g.program_id = $4::uuid OR $4::uuid IS NULL)`;
  const args = [q.from, q.to, q.campusId ?? null, q.programId ?? null];
  const qs = new URLSearchParams({ from: q.from, to: q.to, ...(q.campusId ? { campusId: q.campusId } : {}) }).toString();
  const metrics: Metric[] = [];

  const enr = await one(db,
    `SELECT count(*) FILTER (WHERE e.status = 'active' AND e.start_date <= $2::date AND (e.end_date IS NULL OR e.end_date >= $1::date))::int AS active,
            count(*) FILTER (WHERE e.created_at::date BETWEEN $1::date AND $2::date)::int AS new,
            max(e.created_at) AS last
     FROM enrollments e JOIN groups g ON g.id = e.group_id WHERE ${gf}`, args);
  metrics.push({ key: 'enrollments_active', value: enr.active, detail: { new: enr.new }, link: '/app/students', lastRecordAt: iso(enr.last) });

  const cls = await one(db,
    `SELECT count(*) FILTER (WHERE o.status <> 'cancelled')::int AS scheduled,
            count(*) FILTER (WHERE ts.state = 'ended')::int AS delivered,
            count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
            count(*) FILTER (WHERE o.status <> 'cancelled' AND ts.id IS NULL AND o.ends_at < $5)::int AS missed,
            greatest(max(ts.ended_at), max(o.starts_at) FILTER (WHERE o.starts_at <= $5)) AS last
     FROM occurrences o JOIN groups g ON g.id = o.group_id LEFT JOIN teaching_sessions ts ON ts.occurrence_id = o.id
     WHERE o.local_date BETWEEN $1::date AND $2::date AND ${gf}`, [...args, now]);
  metrics.push({ key: 'classes_scheduled', value: cls.scheduled, link: `/app/schedule?${qs}`, lastRecordAt: iso(cls.last) });
  metrics.push({ key: 'classes_delivered', value: cls.delivered, detail: { missed: cls.missed }, link: `/app/approvals`, lastRecordAt: iso(cls.last) });
  metrics.push({ key: 'classes_cancelled', value: cls.cancelled, link: `/app/schedule?${qs}`, lastRecordAt: iso(cls.last) });

  const att = await one(db,
    `SELECT count(*) FILTER (WHERE a.status = 'present')::int AS present, count(*) FILTER (WHERE a.status = 'late')::int AS late,
            count(*) FILTER (WHERE a.status = 'absent')::int AS absent, max(a.confirmed_at) AS last
     FROM attendance_records a JOIN occurrences o ON o.id = a.occurrence_id JOIN groups g ON g.id = o.group_id
     WHERE o.local_date BETWEEN $1::date AND $2::date AND ${gf}`, args);
  const recorded = att.present + att.late + att.absent;
  // Basis points so the client never has to divide; null when nothing was recorded.
  metrics.push({
    key: 'attendance_rate', value: recorded ? Math.round(((att.present + att.late) * 10000) / recorded) : null,
    detail: { present: att.present, late: att.late, absent: att.absent }, link: `/app/approvals`, lastRecordAt: iso(att.last),
  });

  const currency = (await one(db, `SELECT currency FROM organizations WHERE id = current_setting('app.org_id')::uuid`)).currency as string;
  if (hasPermission(p, 'finance.read')) {
    // With a campus/program filter, payments count when their invoice belongs to a matching enrollment.
    const col = await one(db,
      `SELECT COALESCE(sum(CASE WHEN pm.kind = 'payment' THEN pm.amount_cents ELSE -pm.amount_cents END), 0)::bigint AS net,
              count(*) FILTER (WHERE pm.kind = 'reversal')::int AS reversals, max(pm.created_at) AS last
       FROM payments pm
       WHERE pm.received_on BETWEEN $1::date AND $2::date
         AND (($3::uuid IS NULL AND $4::uuid IS NULL) OR EXISTS (
           SELECT 1 FROM payment_allocations pa JOIN invoices i ON i.id = pa.invoice_id JOIN enrollments e ON e.id = i.enrollment_id
           JOIN groups g ON g.id = e.group_id WHERE pa.payment_id = COALESCE(pm.reversal_of, pm.id) AND ${gf}))`, args);
    metrics.push({ key: 'collections', value: Number(col.net), currency, detail: { reversals: col.reversals }, link: '/app/finance', lastRecordAt: iso(col.last) });

    const od = await one(db,
      `SELECT COALESCE(sum(greatest(due.amount - COALESCE(paid.amount, 0), 0)), 0)::bigint AS overdue,
              count(*) FILTER (WHERE due.amount - COALESCE(paid.amount, 0) > 0)::int AS invoices, max(i.created_at) AS last
       FROM invoices i
       JOIN (SELECT invoice_id, sum(amount_cents) AS amount FROM invoice_installments WHERE due_date < $5::date GROUP BY invoice_id) due ON due.invoice_id = i.id
       LEFT JOIN (SELECT invoice_id, sum(amount_cents) AS amount FROM payment_allocations GROUP BY invoice_id) paid ON paid.invoice_id = i.id
       LEFT JOIN enrollments e ON e.id = i.enrollment_id LEFT JOIN groups g ON g.id = e.group_id
       -- Overdue is as of today whatever the period; $1/$2 are typed so the shared argument list stays valid.
       WHERE $1::date IS NOT NULL AND $2::date IS NOT NULL AND (($3::uuid IS NULL AND $4::uuid IS NULL) OR ${gf})`, [...args, today]);
    metrics.push({ key: 'overdue_balances', value: Number(od.overdue), currency, detail: { invoices: od.invoices }, link: '/app/finance', lastRecordAt: iso(od.last) });
  } else {
    metrics.push({ key: 'collections', value: null, link: null, lastRecordAt: null, unavailable: 'no_permission' });
    metrics.push({ key: 'overdue_balances', value: null, link: null, lastRecordAt: null, unavailable: 'no_permission' });
  }

  if (hasPermission(p, 'finance.read') || hasPermission(p, 'compensation.read_all')) {
    // Spending: approved teaching pay, plus recorded course and overhead costs (24) as a separate figure.
    const sp = await one(db,
      `SELECT COALESCE(sum(te.amount_cents), 0)::bigint AS amount, count(*)::int AS sessions, max(te.approved_at) AS last
       FROM teaching_earnings te JOIN teaching_sessions ts ON ts.id = te.teaching_session_id
       JOIN occurrences o ON o.id = ts.occurrence_id JOIN groups g ON g.id = o.group_id
       WHERE o.local_date BETWEEN $1::date AND $2::date AND ${gf}`, args);
    metrics.push({ key: 'teaching_pay_approved', value: Number(sp.amount), currency, detail: { sessions: sp.sessions }, link: '/app/finance', lastRecordAt: iso(sp.last) });
  } else {
    metrics.push({ key: 'teaching_pay_approved', value: null, link: null, lastRecordAt: null, unavailable: 'no_permission' });
  }

  if (hasPermission(p, 'finance.read')) {
    // Course costs follow the group filters. Overhead is per month and campus, so it counts the months that start in the
    // period, and only when no program filter is set (it cannot be attributed to a program).
    const oc = await one(db,
      `SELECT COALESCE(sum(amount), 0)::bigint AS amount, count(*)::int AS entries, max(at) AS last FROM (
         SELECT gc.amount_cents AS amount, gc.created_at AS at FROM group_costs gc JOIN groups g ON g.id = gc.group_id
         WHERE gc.incurred_on BETWEEN $1::date AND $2::date AND ${gf}
         UNION ALL
         SELECT oh.amount_cents, oh.created_at FROM overhead_costs oh
         WHERE oh.month BETWEEN $1::date AND $2::date AND $4::uuid IS NULL AND ($3::uuid IS NULL OR oh.campus_id = $3::uuid)
       ) x`, args);
    metrics.push({ key: 'other_costs', value: Number(oc.amount), currency, detail: { entries: oc.entries }, link: '/app/profitability', lastRecordAt: iso(oc.last) });
  } else {
    metrics.push({ key: 'other_costs', value: null, link: null, lastRecordAt: null, unavailable: 'no_permission' });
  }

  // Published grades only (drafts are not results yet), as the average position on each grade's scale.
  if (hasPermission(p, 'learning.read_all')) {
    const ap = await academicPerformance(db, q.from, q.to, q.campusId ?? null, q.programId ?? null);
    const detail: Record<string, number> = { grades: ap.detail.grades, passed: ap.detail.passed };
    metrics.push({ key: 'academic_performance', value: ap.value, detail, link: '/app/learning', lastRecordAt: ap.lastRecordAt });
  } else {
    metrics.push({ key: 'academic_performance', value: null, link: null, lastRecordAt: null, unavailable: 'no_permission' });
  }

  return { from: q.from, to: q.to, campusId: q.campusId ?? null, programId: q.programId ?? null, computedAt: now.toISOString(), metrics };
}
