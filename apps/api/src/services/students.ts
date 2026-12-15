import { studentsMissingGuardian } from './templates';
import { assertWithinLimit } from './billing';
import type {
  CreateGuardianLinkInput,
  CreateStudentInput,
  DuplicateCandidate,
  EnrollInput,
  GuardianLink,
  StudentDetail,
  StudentSummary,
  VerifyGuardianLinkInput,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue, nextCounter } from './audit';
import { createEnrollmentInvoice } from './finance';
import { inviteIfNoPassword } from './invitations';

const studentCols = `s.id, s.student_number AS "studentNumber", s.first_name AS "firstName", s.last_name AS "lastName",
  to_char(s.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", s.status, s.campus_id AS "campusId"`;

/** Hard ceiling of the unpaged list (pickers); beyond it the caller must page. */
export const UNPAGED_MAX = 5000;

/**
 * DEF-07: students the caller may see (tenant + campus scope by row-level security), searched across all of them,
 * in a stable order (last name, first name, unique student number) so each student appears exactly once across pages.
 */
export async function listStudents(
  db: Db, q?: string, today = new Date().toISOString().slice(0, 10), paging?: { page: number; pageSize: number },
): Promise<{ items: StudentSummary[]; total: number }> {
  const like = q ? `%${q.toLowerCase()}%` : null;
  const missing = await studentsMissingGuardian(db, today);
  const where = `($1::text IS NULL OR lower(s.first_name || ' ' || s.last_name) LIKE $1 OR lower(s.student_number) LIKE $1)`;
  const total = (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM students s WHERE ${where}`, [like])).n;
  const limit = paging ? paging.pageSize : UNPAGED_MAX;
  const offset = paging ? (paging.page - 1) * paging.pageSize : 0;
  const rows = await many<StudentSummary>(
    db,
    `SELECT ${studentCols} FROM students s WHERE ${where}
     ORDER BY lower(s.last_name), lower(s.first_name), s.student_number LIMIT $2 OFFSET $3`,
    [like, limit, offset],
  );
  return { items: rows.map((r) => (missing.has(r.id) ? { ...r, guardianMissing: true } : r)), total };
}

/** Requirement 01: duplicate detection on same date of birth plus matching name or contact. */
export async function findDuplicates(db: Db, input: CreateStudentInput): Promise<DuplicateCandidate[]> {
  return many(
    db,
    `SELECT s.id, s.student_number AS "studentNumber", s.first_name AS "firstName", s.last_name AS "lastName",
            to_char(s.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth"
     FROM students s
     WHERE s.date_of_birth = $1::date
       AND ((lower(s.last_name) = lower($2) AND lower(s.first_name) = lower($3))
            OR ($4::text IS NOT NULL AND lower(s.email) = lower($4))
            OR ($5::text IS NOT NULL AND s.phone = $5))`,
    [input.dateOfBirth, input.lastName, input.firstName, input.email ?? null, input.phone ?? null],
  );
}

export async function createStudent(
  db: Db,
  p: Principal,
  input: CreateStudentInput,
  now: Date = new Date(),
): Promise<{ student: StudentSummary } | { duplicates: DuplicateCandidate[] }> {
  const campus = await maybeOne(db, 'SELECT id FROM campuses WHERE id = $1', [input.campusId]);
  if (!campus) throw notFound('Campus');
  if (!input.confirmDuplicate) {
    const duplicates = await findDuplicates(db, input);
    if (duplicates.length) return { duplicates };
  }
  // Plan limit (requirement 49): pilot schools are not limited.
  await assertWithinLimit(db, 'students', now);
  const org = await one<{ code: string }>(db, 'SELECT code FROM organizations WHERE id = $1', [p.orgId]);
  const n = await nextCounter(db, p.orgId, 'student');
  const studentNumber = `${org.code}-${String(n).padStart(5, '0')}`;
  const row = await one<StudentSummary>(
    db,
    `INSERT INTO students (org_id, campus_id, student_number, first_name, last_name, date_of_birth, email, phone)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, student_number AS "studentNumber", first_name AS "firstName", last_name AS "lastName",
       to_char(date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", status, campus_id AS "campusId"`,
    [p.orgId, input.campusId, studentNumber, input.firstName, input.lastName, input.dateOfBirth, input.email ?? null, input.phone ?? null],
  );
  await audit(db, p.orgId, p.userId, 'student.created', 'student', row.id, {
    studentNumber,
    duplicateConfirmed: !!input.confirmDuplicate,
  });
  await enqueue(db, p.orgId, 'student.created', `student.created:${row.id}`, { studentId: row.id });
  return { student: row };
}

const guardianCols = `g.id, g.student_id AS "studentId", g.guardian_user_id AS "guardianUserId", u.full_name AS "guardianName",
  u.email AS "guardianEmail", g.relationship, g.status, g.verified_at AS "verifiedAt", g.is_payer AS "isPayer"`;

export async function getStudent(db: Db, id: string): Promise<StudentDetail> {
  const s = await maybeOne(
    db,
    `SELECT ${studentCols}, s.email, s.phone FROM students s WHERE s.id = $1`,
    [id],
  );
  if (!s) throw notFound('Student');
  const guardians = await many<GuardianLink>(
    db,
    `SELECT ${guardianCols} FROM guardian_links g JOIN users u ON u.id = g.guardian_user_id
     WHERE g.student_id = $1 ORDER BY g.created_at`,
    [id],
  );
  const enrollments = await many(
    db,
    `SELECT e.id, e.student_id AS "studentId", e.group_id AS "groupId", gr.name AS "groupName", e.status,
            to_char(e.start_date, 'YYYY-MM-DD') AS "startDate"
     FROM enrollments e JOIN groups gr ON gr.id = e.group_id WHERE e.student_id = $1 ORDER BY e.created_at`,
    [id],
  );
  return { ...s, guardians, enrollments };
}

/**
 * Adds a guardian as "pending". A pending link grants no access and receives
 * no alerts until staff verify the relationship.
 */
export async function addGuardian(
  db: Db,
  p: Principal,
  studentId: string,
  input: CreateGuardianLinkInput,
  newUserPasswordHash: string | null,
): Promise<GuardianLink> {
  const student = await maybeOne(db, 'SELECT id FROM students WHERE id = $1', [studentId]);
  if (!student) throw notFound('Student');
  const found = await maybeOne<{ id: string }>(db, 'SELECT id FROM users WHERE lower(email) = lower($1)', [input.guardianEmail]);
  const user =
    found ??
    (await one<{ id: string }>(
      db,
      `INSERT INTO users (email, full_name, phone, password_hash) VALUES ($1, $2, $3, $4) RETURNING id`,
      [input.guardianEmail, input.guardianName, input.guardianPhone ?? null, newUserPasswordHash],
    ));
  const existing = await maybeOne(
    db,
    `SELECT id FROM guardian_links WHERE student_id = $1 AND guardian_user_id = $2 AND status <> 'revoked'`,
    [studentId, user.id],
  );
  if (existing) throw conflict('guardian_exists', 'This guardian is already linked to the student');
  const link = await one<{ id: string }>(
    db,
    `INSERT INTO guardian_links (org_id, student_id, guardian_user_id, relationship, is_payer)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [p.orgId, studentId, user.id, input.relationship, input.isPayer],
  );
  await audit(db, p.orgId, p.userId, 'guardian_link.created', 'guardian_link', link.id, { studentId });
  return getGuardianLink(db, link.id);
}

async function getGuardianLink(db: Db, id: string): Promise<GuardianLink> {
  const g = await maybeOne<GuardianLink>(
    db,
    `SELECT ${guardianCols} FROM guardian_links g JOIN users u ON u.id = g.guardian_user_id WHERE g.id = $1`,
    [id],
  );
  if (!g) throw notFound('Guardian link');
  return g;
}

export async function verifyGuardian(db: Db, p: Principal, linkId: string, input: VerifyGuardianLinkInput, now: Date) {
  const link = await maybeOne(db, 'SELECT id, status, guardian_user_id FROM guardian_links WHERE id = $1 FOR UPDATE', [linkId]);
  if (!link) throw notFound('Guardian link');
  if (link.status === 'revoked') throw conflict('link_revoked', 'A revoked link cannot be verified; create a new link');
  if (link.status !== 'verified') {
    await db.query(
      `UPDATE guardian_links SET status = 'verified', verified_at = $2, verified_by = $3, verification_method = $4 WHERE id = $1`,
      [linkId, now, p.userId, input.method],
    );
    // Guardian membership in this organization (idempotent).
    await db.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'guardian')
       ON CONFLICT (org_id, user_id, role) DO UPDATE SET status = 'active'`,
      [p.orgId, link.guardian_user_id],
    );
    await audit(db, p.orgId, p.userId, 'guardian_link.verified', 'guardian_link', linkId, {
      method: input.method,
      note: input.note ?? null,
    });
    // A guardian without an account password receives a single-use setup link (simulated email).
    await inviteIfNoPassword(db, p.orgId, link.guardian_user_id, p.userId, now);
  }
  return getGuardianLink(db, linkId);
}

/** Requirement G: revoking removes access immediately and suppresses queued alerts (checked at delivery time). */
export async function revokeGuardian(db: Db, p: Principal, linkId: string, now: Date) {
  const link = await maybeOne(db, 'SELECT id, status, guardian_user_id FROM guardian_links WHERE id = $1 FOR UPDATE', [linkId]);
  if (!link) throw notFound('Guardian link');
  if (link.status !== 'revoked') {
    await db.query(`UPDATE guardian_links SET status = 'revoked', revoked_at = $2 WHERE id = $1`, [linkId, now]);
    const remaining = await maybeOne(
      db,
      `SELECT 1 FROM guardian_links WHERE guardian_user_id = $1 AND status = 'verified'`,
      [link.guardian_user_id],
    );
    if (!remaining) {
      await db.query(`UPDATE memberships SET status = 'revoked' WHERE user_id = $1 AND role = 'guardian'`, [link.guardian_user_id]);
    }
    await audit(db, p.orgId, p.userId, 'guardian_link.revoked', 'guardian_link', linkId, {});
  }
  return getGuardianLink(db, linkId);
}

export async function enrollStudent(db: Db, p: Principal, studentId: string, input: EnrollInput, today: string) {
  const student = await maybeOne(db, `SELECT id, status FROM students WHERE id = $1`, [studentId]);
  if (!student) throw notFound('Student');
  if (student.status !== 'active') throw conflict('student_not_active', 'Only active students can be enrolled');
  const group = await maybeOne(
    db,
    `SELECT g.id, g.name, g.capacity, g.fee_cents, p.name AS program_name,
            (SELECT count(*)::int FROM enrollments e WHERE e.group_id = g.id AND e.status = 'active') AS enrolled
     FROM groups g JOIN programs p ON p.id = g.program_id WHERE g.id = $1 FOR UPDATE OF g`,
    [input.groupId],
  );
  if (!group) throw notFound('Group');
  const dup = await maybeOne(
    db,
    `SELECT id FROM enrollments WHERE student_id = $1 AND group_id = $2 AND status = 'active'`,
    [studentId, input.groupId],
  );
  if (dup) throw conflict('already_enrolled', 'The student is already enrolled in this group');
  if (group.enrolled >= group.capacity) {
    throw conflict('group_full', `The group is full (${group.enrolled}/${group.capacity})`);
  }
  const e = await one<{ id: string }>(
    db,
    `INSERT INTO enrollments (org_id, student_id, group_id, start_date) VALUES ($1, $2, $3, $4) RETURNING id`,
    [p.orgId, studentId, input.groupId, input.startDate],
  );
  const invoice = await createEnrollmentInvoice(db, p, {
    studentId,
    enrollmentId: e.id,
    description: `${group.program_name}: ${group.name}`,
    totalCents: group.fee_cents,
    installments: input.installments,
    issueDate: today,
    firstDueDate: input.startDate > today ? input.startDate : today,
  });
  await audit(db, p.orgId, p.userId, 'enrollment.created', 'enrollment', e.id, { studentId, groupId: input.groupId, invoiceId: invoice.id });
  await enqueue(db, p.orgId, 'enrollment.created', `enrollment.created:${e.id}`, { enrollmentId: e.id, studentId });
  return { enrollmentId: e.id, invoiceId: invoice.id };
}

/** Requirement G: a guardian may read only children with a verified link. Staff need students.read. */
export async function assertCanReadStudent(db: Db, p: Principal, studentId: string, staffAllowed: boolean): Promise<void> {
  if (staffAllowed) {
    const s = await maybeOne(db, 'SELECT id FROM students WHERE id = $1', [studentId]);
    if (!s) throw notFound('Student');
    return;
  }
  const link = await maybeOne(
    db,
    `SELECT 1 FROM guardian_links WHERE student_id = $1 AND guardian_user_id = $2 AND status = 'verified'`,
    [studentId, p.userId],
  );
  // A signed-in student may read their own record.
  const self = link ? null : await maybeOne(db, `SELECT 1 FROM students WHERE id = $1 AND user_id = $2`, [studentId, p.userId]);
  // Same response whether the child exists or not, so IDs cannot be probed.
  if (!link && !self) throw forbidden('You are not authorized to view this student');
}

export async function listMyChildren(db: Db, p: Principal) {
  return many(
    db,
    `SELECT ${studentCols}, g.relationship FROM guardian_links g JOIN students s ON s.id = g.student_id
     WHERE g.guardian_user_id = $1 AND g.status = 'verified' ORDER BY s.first_name`,
    [p.userId],
  );
}
