import type { CreateRateVersionInput, TeacherCompensationSummary } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit } from './audit';

/**
 * Rates are versioned by effective date and never edited in place, so earnings
 * already fixed at approval keep the rate they were approved with (scenario B).
 */
export async function createRateVersion(db: Db, p: Principal, input: CreateRateVersionInput) {
  const teacher = await maybeOne(db, `SELECT id FROM teachers WHERE id = $1`, [input.teacherId]);
  if (!teacher) throw notFound('Teacher');
  const r = await one<{ id: string }>(
    db,
    `INSERT INTO rate_versions (org_id, teacher_id, group_id, basis, rate_cents, effective_from, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [p.orgId, input.teacherId, input.groupId ?? null, input.basis, input.rateCents, input.effectiveFrom, p.userId],
  );
  await audit(db, p.orgId, p.userId, 'rate_version.created', 'rate_version', r.id, { ...input });
  return r;
}

export async function listRateVersions(db: Db, teacherId: string) {
  return many(
    db,
    `SELECT id, teacher_id AS "teacherId", group_id AS "groupId", basis, rate_cents AS "rateCents",
            to_char(effective_from, 'YYYY-MM-DD') AS "effectiveFrom"
     FROM rate_versions WHERE teacher_id = $1 ORDER BY effective_from DESC`,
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
