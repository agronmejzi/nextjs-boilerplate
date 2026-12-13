/**
 * Requirement 20: pay lines that are not one approved class. Computed from approved records only,
 * shown live on an open month's statement and fixed in the snapshot when the month is locked.
 *
 * - Period bases (per day, per month, base plus overtime, revenue share, completed course) take the
 *   version in effect at the month's end. They start on the first of a month (validated on creation),
 *   so one version covers the whole month.
 * - Late cancellations: a class of a time or session rate cancelled less than `late_cancel_hours`
 *   before its start pays the planned minutes, if the version says so.
 * - Substitutions need no rule here: a class is paid to the teacher who taught it, at that teacher's rate.
 */
import { classEarning, isPeriodBasis, monthBounds, periodEarningCents, recognizedCents, type RateBasis } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { findRate, termsOf, type RateRow } from './teaching';

export interface PeriodLine {
  kind: 'period' | 'late_cancellation';
  basis: RateBasis;
  rateVersionId: string;
  groupName: string | null;
  localDate: string | null;
  /** Days, classes' minutes, revenue cents or 1, depending on the basis. */
  quantity: number;
  rateCents: number;
  amountCents: number;
  overtimeMinutes: number;
  /** Minutes these lines add to the statement's hours (late cancellations only; period classes are already listed). */
  minutes: number;
  detail: Record<string, number | string | boolean | null>;
}

async function groupRevenue(db: Db, groupId: string, from: string, to: string, basis: 'collected' | 'earned') {
  if (basis === 'collected') {
    const r = await one(db,
      `SELECT coalesce(sum(pa.amount_cents), 0)::bigint AS cents FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
       JOIN invoices i ON i.id = pa.invoice_id JOIN enrollments e ON e.id = i.enrollment_id
       WHERE e.group_id = $1 AND p.received_on BETWEEN $2 AND $3`, [groupId, from, to]);
    return Number(r.cents);
  }
  const rows = await many(db,
    `SELECT i.total_cents::bigint AS total,
            (SELECT count(*)::int FROM occurrences o WHERE o.group_id = e.group_id AND o.status <> 'cancelled'
               AND o.local_date >= e.start_date AND (e.end_date IS NULL OR o.local_date <= e.end_date)) AS planned,
            (SELECT count(*)::int FROM occurrences o WHERE o.group_id = e.group_id AND o.status = 'completed'
               AND o.local_date >= e.start_date AND (e.end_date IS NULL OR o.local_date <= e.end_date) AND o.local_date BETWEEN $2 AND $3) AS held
     FROM invoices i JOIN enrollments e ON e.id = i.enrollment_id WHERE e.group_id = $1 AND i.issue_date <= $3`, [groupId, from, to]);
  return rows.reduce((a, r) => a + recognizedCents(Number(r.total), r.held, r.planned), 0);
}

/** The group's course is complete in this month: its last planned class falls in the month and every class record is approved. */
async function courseCompletedIn(db: Db, groupId: string, from: string, to: string) {
  const r = await maybeOne(db,
    `SELECT to_char(max(o.local_date), 'YYYY-MM-DD') AS last,
            bool_and(o.status = 'completed') AS all_held,
            bool_and(ts.approval_status = 'approved') AS all_approved
     FROM occurrences o LEFT JOIN teaching_sessions ts ON ts.occurrence_id = o.id
     WHERE o.group_id = $1 AND o.status <> 'cancelled'`, [groupId]);
  return !!r?.last && r.last >= from && r.last <= to && !!r.all_held && !!r.all_approved;
}

export async function periodLines(db: Db, teacherId: string, month: string): Promise<PeriodLine[]> {
  const { from, to } = monthBounds(month);
  const lines: PeriodLine[] = [];

  // One version per scope (whole teacher or one group): the latest effective by the month's end.
  const versions = await many<RateRow & { group_name: string | null }>(db,
    `SELECT DISTINCT ON (rv.group_id) rv.*, g.name AS group_name
     FROM rate_versions rv LEFT JOIN groups g ON g.id = rv.group_id
     WHERE rv.teacher_id = $1 AND rv.effective_from <= $2
     ORDER BY rv.group_id, rv.effective_from DESC, rv.created_at DESC`, [teacherId, to]);
  for (const v of versions.filter((x) => isPeriodBasis(x.basis))) {
    const cls = await one(db,
      `SELECT coalesce(sum(te.payable_minutes), 0)::int AS minutes, count(DISTINCT o.local_date)::int AS days, count(*)::int AS classes
       FROM teaching_earnings te JOIN teaching_sessions ts ON ts.id = te.teaching_session_id JOIN occurrences o ON o.id = ts.occurrence_id
       WHERE te.rate_version_id = $1 AND o.local_date BETWEEN $2 AND $3`, [v.id, from, to]);
    const revenueCents = v.basis === 'revenue_share' && v.group_id ? await groupRevenue(db, v.group_id, from, to, v.revenue_basis) : 0;
    const courseCompleted = v.basis === 'per_completed_course' && v.group_id ? await courseCompletedIn(db, v.group_id, from, to) : false;
    const r = periodEarningCents(termsOf(v), { approvedMinutes: cls.minutes, teachingDays: cls.days, revenueCents, courseCompleted });
    if (r.amountCents === 0 && v.basis !== 'per_month') continue;
    lines.push({
      kind: 'period', basis: v.basis, rateVersionId: v.id, groupName: v.group_name, localDate: null,
      quantity: r.quantity, rateCents: Number(v.rate_cents), amountCents: r.amountCents, overtimeMinutes: r.overtimeMinutes, minutes: 0,
      detail: {
        classes: cls.classes, approvedMinutes: cls.minutes, teachingDays: cls.days,
        includedMinutes: v.included_minutes, overtimeRateCents: v.overtime_rate_cents == null ? null : Number(v.overtime_rate_cents),
        shareBasisPoints: v.share_basis_points, revenueBasis: v.basis === 'revenue_share' ? v.revenue_basis : null, revenueCents: v.basis === 'revenue_share' ? revenueCents : null,
      },
    });
  }

  // Late cancellations of this teacher's classes in the month.
  const cancelled = await many(db,
    `SELECT o.id, o.group_id, g.name AS group_name, to_char(o.local_date, 'YYYY-MM-DD') AS day, o.starts_at, o.ends_at, o.planned_break_minutes,
            (SELECT max(c.at) FROM occurrence_changes c WHERE c.occurrence_id = o.id AND c.kind = 'cancelled') AS cancelled_at,
            EXISTS (SELECT 1 FROM occurrence_changes c WHERE c.occurrence_id = o.id AND c.kind = 'makeup_created') AS has_makeup
     FROM occurrences o JOIN groups g ON g.id = o.group_id
     WHERE o.teacher_id = $1 AND o.status = 'cancelled' AND o.local_date BETWEEN $2 AND $3 ORDER BY o.starts_at`, [teacherId, from, to]);
  for (const o of cancelled) {
    // A class replaced by a makeup class is paid once, when the makeup is taught.
    if (!o.cancelled_at || o.has_makeup) continue;
    const rate = await findRate(db, teacherId, o.group_id, o.day);
    if (!rate || !rate.late_cancel_paid || isPeriodBasis(rate.basis) || rate.basis === 'per_eligible_student') continue;
    const noticeHours = (o.starts_at.getTime() - o.cancelled_at.getTime()) / 3_600_000;
    if (noticeHours >= rate.late_cancel_hours) continue;
    const planned = Math.round((o.ends_at.getTime() - o.starts_at.getTime()) / 60_000) - o.planned_break_minutes;
    const e = classEarning(termsOf(rate), { payableMinutes: planned, pausedMinutes: o.planned_break_minutes, attendedStudents: 0 });
    lines.push({
      kind: 'late_cancellation', basis: rate.basis, rateVersionId: rate.id, groupName: o.group_name, localDate: o.day,
      quantity: e.minutes, rateCents: Number(rate.rate_cents), amountCents: e.amountCents, overtimeMinutes: 0, minutes: e.minutes,
      detail: { noticeHours: Math.round(noticeHours * 10) / 10, lateCancelHours: rate.late_cancel_hours },
    });
  }
  return lines;
}
