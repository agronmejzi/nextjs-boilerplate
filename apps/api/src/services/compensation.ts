import { isPeriodBasis, type CreateRateVersionInput, type TeacherCompensationSummary } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit } from './audit';

/**
 * Rates are versioned by effective date and never edited in place, so earnings
 * already fixed at approval keep the rate they were approved with (scenario B).
 */
export async function createRateVersion(db: Db, p: Principal, input: CreateRateVersionInput) {
  const teacher = await maybeOne(db, `SELECT id FROM teachers WHERE id = $1`, [input.teacherId]);
  if (!teacher) throw notFound('Teacher');
  if (isPeriodBasis(input.basis) && !input.effectiveFrom.endsWith('-01')) {
    throw badRequest('period_basis_month_start', 'A monthly pay basis starts on the first day of a month');
  }
  const r = await one<{ id: string }>(
    db,
    `INSERT INTO rate_versions (org_id, teacher_id, group_id, basis, rate_cents, effective_from, created_by, break_paid, rounding,
                                included_minutes, overtime_rate_cents, share_basis_points, revenue_basis, late_cancel_paid, late_cancel_hours)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
    [p.orgId, input.teacherId, input.groupId ?? null, input.basis, input.rateCents, input.effectiveFrom, p.userId,
      input.breakPaid, input.rounding, input.basis === 'base_plus_overtime' ? input.includedMinutes : null,
      input.basis === 'base_plus_overtime' ? input.overtimeRateCents : null, input.basis === 'revenue_share' ? input.shareBasisPoints : null,
      input.revenueBasis, input.lateCancelPaid, input.lateCancelHours],
  );
  await audit(db, p.orgId, p.userId, 'rate_version.created', 'rate_version', r.id, { ...input });
  return r;
}

export async function listRateVersions(db: Db, teacherId: string) {
  return many(
    db,
    `SELECT rv.id, rv.teacher_id AS "teacherId", rv.group_id AS "groupId", g.name AS "groupName", rv.basis, rv.rate_cents::int AS "rateCents",
            to_char(rv.effective_from, 'YYYY-MM-DD') AS "effectiveFrom", rv.break_paid AS "breakPaid", rv.rounding,
            rv.included_minutes AS "includedMinutes", rv.overtime_rate_cents::int AS "overtimeRateCents", rv.share_basis_points AS "shareBasisPoints",
            rv.revenue_basis AS "revenueBasis", rv.late_cancel_paid AS "lateCancelPaid", rv.late_cancel_hours AS "lateCancelHours"
     FROM rate_versions rv LEFT JOIN groups g ON g.id = rv.group_id WHERE rv.teacher_id = $1 ORDER BY rv.effective_from DESC, rv.created_at DESC`,
    [teacherId],
  );
}

export async function compensationSummaries(db: Db, teacherId: string | null): Promise<TeacherCompensationSummary[]> {
  const teachers = await many(
    db,
    `SELECT id, display_name FROM teachers WHERE ($1::uuid IS NULL OR id = $1) ORDER BY display_name`,
    [teacherId],
  );
  const out: TeacherCompensationSummary[] = [];
  for (const t of teachers) {
    const lines = await many(
      db,
      `SELECT te.teaching_session_id AS "teachingSessionId", to_char(o.local_date, 'YYYY-MM-DD') AS "localDate",
              g.name AS "groupName", te.payable_minutes AS "payableMinutes", te.basis, te.rate_cents AS "rateCents",
              te.amount_cents AS "amountCents", te.approved_at AS "approvedAt"
       FROM teaching_earnings te JOIN teaching_sessions ts ON ts.id = te.teaching_session_id
       JOIN occurrences o ON o.id = ts.occurrence_id JOIN groups g ON g.id = o.group_id
       WHERE te.teacher_id = $1 ORDER BY o.local_date DESC`,
      [t.id],
    );
    const pending = await one<{ n: number }>(
      db,
      `SELECT count(*)::int AS n FROM teaching_sessions WHERE teacher_id = $1 AND approval_status IN ('pending','needs_review','not_ready')`,
      [t.id],
    );
    out.push({
      teacherId: t.id,
      teacherName: t.display_name,
      approvedMinutes: lines.reduce((a, l) => a + l.payableMinutes, 0),
      approvedAmountCents: lines.reduce((a, l) => a + Number(l.amountCents), 0),
      pendingSessions: pending.n,
      lines: lines.map((l) => ({ ...l, approvedAt: l.approvedAt.toISOString() })),
    });
  }
  return out;
}

/** Scenario G: a teacher may read only their own compensation. */
export async function teacherCompensation(db: Db, p: Principal, teacherId: string) {
  const ownRecord = p.teacherId === teacherId && hasPermission(p, 'compensation.read_own');
  if (!ownRecord && !hasPermission(p, 'compensation.read_all')) {
    throw forbidden("You cannot view another teacher's compensation");
  }
  const [summary] = await compensationSummaries(db, teacherId);
  if (!summary) throw notFound('Teacher');
  return summary;
}
