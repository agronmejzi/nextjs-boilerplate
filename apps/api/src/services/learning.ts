/**
 * Requirement 07: lessons and materials, assignments and quizzes, question
 * banks, rubrics, submissions, configurable grading scales, draft grades,
 * publication and corrections, with portals for students, teachers and
 * guardians.
 *
 * Access rules (enforced here, and tenant isolation by row-level security):
 * - teachers work only on groups they teach (a schedule series or class in
 *   that group); school admins on every group; managers read everything;
 * - students see their own groups' published lessons and assessments, and only
 *   published grades; guardians the same for children with a verified link;
 * - a draft grade is never shown to a student or guardian, and the correct
 *   answers of a quiz never leave the API for them.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  autoMark, bandLabel, CERTIFICATE_RULE, DEFAULT_SCALES, passed, pointsToScore, TEST_KINDS, validScore, weightedAverage,
  type AssessmentInput, type AssessmentUpdateInput, type DraftGradesInput, type GradeCorrectionInput, type GradingScaleInput, type LearningFileInput,
  type LessonInput, type PublishGradesInput, type QuestionInput, type QuizQuestion, type Scale, type SubmissionInput,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, type ObjectStorage } from '../storage';
import { audit, enqueue } from './audit';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

// ------------------------------------------------------------------ access

/** Groups this person may manage (null = all groups of the school). */
async function teachableGroupIds(db: Db, p: Principal): Promise<string[] | null> {
  if (hasPermission(p, 'learning.manage_all')) return null;
  if (!hasPermission(p, 'learning.teach') || !p.teacherId) return [];
  const rows = await many<{ group_id: string }>(
    db,
    `SELECT DISTINCT group_id FROM schedule_series WHERE teacher_id = $1
     UNION SELECT DISTINCT group_id FROM occurrences WHERE teacher_id = $1`,
    [p.teacherId],
  );
  return rows.map((r) => r.group_id);
}

export async function canTeachGroup(db: Db, p: Principal, groupId: string): Promise<boolean> {
  const ids = await teachableGroupIds(db, p);
  return ids === null || ids.includes(groupId);
}

async function assertTeach(db: Db, p: Principal, groupId: string) {
  const g = await maybeOne(db, `SELECT id FROM groups WHERE id = $1`, [groupId]);
  if (!g) throw notFound('Group');
  if (!(await canTeachGroup(db, p, groupId))) throw forbidden('You do not teach this group');
}

async function assertReadGroup(db: Db, p: Principal, groupId: string) {
  if (hasPermission(p, 'learning.read_all')) {
    const g = await maybeOne(db, `SELECT id FROM groups WHERE id = $1`, [groupId]);
    if (!g) throw notFound('Group');
    return;
  }
  await assertTeach(db, p, groupId);
}

/** The student record of a signed-in student, if any. */
export async function ownStudentId(db: Db, p: Principal): Promise<string | null> {
  if (!p.roles.includes('student')) return null;
  return (await maybeOne<{ id: string }>(db, `SELECT id FROM students WHERE user_id = $1`, [p.userId]))?.id ?? null;
}

/** Student self, verified guardian, or staff who may read learning records. */
export async function assertLearnerAccess(db: Db, p: Principal, studentId: string) {
  if (hasPermission(p, 'learning.read_all')) {
    if (!(await maybeOne(db, `SELECT id FROM students WHERE id = $1`, [studentId]))) throw notFound('Student');
    return;
  }
  if ((await ownStudentId(db, p)) === studentId) return;
  const link = await maybeOne(db, `SELECT 1 FROM guardian_links WHERE student_id = $1 AND guardian_user_id = $2 AND status = 'verified'`, [studentId, p.userId]);
  if (link) return;
  // A teacher may see the learning record of a student in a group they teach.
  const groups = await teachableGroupIds(db, p);
  if (groups && groups.length) {
    const e = await maybeOne(db, `SELECT 1 FROM enrollments WHERE student_id = $1 AND group_id = ANY($2::uuid[]) AND status IN ('active','completed')`, [studentId, groups]);
    if (e) return;
  }
  throw forbidden('You are not authorized to view this student');
}

async function isEnrolled(db: Db, studentId: string, groupId: string) {
  return !!(await maybeOne(db, `SELECT 1 FROM enrollments WHERE student_id = $1 AND group_id = $2 AND status IN ('active','completed')`, [studentId, groupId]));
}

// ------------------------------------------------------------------ grading scales

const SCALE_COLS = `id, name, kind, min_value AS "minValue", max_value AS "maxValue", pass_value AS "passValue", step, bands, is_default AS "isDefault"`;

function mapScale(r: any): Scale & { id: string; name: string; isDefault: boolean } {
  return { ...r, minValue: Number(r.minValue), maxValue: Number(r.maxValue), passValue: Number(r.passValue), step: Number(r.step) };
}

/** Scale columns when joined as `s` next to another table. */
const SCALE_JOIN = `s.name AS scale_name, s.kind AS scale_kind, s.min_value AS scale_min, s.max_value AS scale_max, s.pass_value AS scale_pass,
  s.step AS scale_step, s.bands AS scale_bands, s.is_default AS scale_default`;

function scaleFromJoin(r: any) {
  return mapScale({ id: r.scale_id, name: r.scale_name, kind: r.scale_kind, minValue: r.scale_min, maxValue: r.scale_max, passValue: r.scale_pass, step: r.scale_step, bands: r.scale_bands, isDefault: r.scale_default });
}

/** Every school starts with the built-in scales; it can add its own. */
export async function ensureScales(db: Db, orgId: string) {
  const n = await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM grading_scales`);
  if (n.n > 0) return;
  for (const s of DEFAULT_SCALES) {
    await db.query(
      `INSERT INTO grading_scales (org_id, name, kind, min_value, max_value, pass_value, step, bands, is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [orgId, s.name, s.kind, s.minValue, s.maxValue, s.passValue, s.step, JSON.stringify(s.bands), s.isDefault],
    );
  }
}

export async function listScales(db: Db, orgId: string) {
  await ensureScales(db, orgId);
  return (await many(db, `SELECT ${SCALE_COLS} FROM grading_scales WHERE archived_at IS NULL ORDER BY is_default DESC, name`)).map(mapScale);
}

export async function createScale(db: Db, p: Principal, input: GradingScaleInput) {
  await ensureScales(db, p.orgId);
  for (const b of input.bands) if (b.min < input.minValue || b.min > input.maxValue) throw badRequest('band_range', 'Band limits must be within the scale');
  if (input.isDefault) await db.query(`UPDATE grading_scales SET is_default = false WHERE is_default`);
  const s = await one(
    db,
    `INSERT INTO grading_scales (org_id, name, kind, min_value, max_value, pass_value, step, bands, is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.orgId, input.name, input.kind, input.minValue, input.maxValue, input.passValue, input.step, JSON.stringify(input.bands), input.isDefault],
  );
  await audit(db, p.orgId, p.userId, 'grading_scale.created', 'grading_scale', s.id, { name: input.name });
  return s;
}

async function defaultScale(db: Db, orgId: string) {
  await ensureScales(db, orgId);
  return mapScale(await one(db, `SELECT ${SCALE_COLS} FROM grading_scales WHERE is_default`));
}

// ------------------------------------------------------------------ groups, lessons, files

export async function myGroups(db: Db, p: Principal) {
  const ids = await teachableGroupIds(db, p);
  const all = ids === null || hasPermission(p, 'learning.read_all');
  return many(
    db,
    `SELECT g.id, g.name, pr.name AS "programName", pr.id AS "programId", c.name AS "campusName",
            (SELECT count(*) FROM enrollments e WHERE e.group_id = g.id AND e.status = 'active')::int AS students,
            (SELECT count(*) FROM grades gr JOIN assessments a ON a.id = gr.assessment_id WHERE a.group_id = g.id AND gr.status = 'draft')::int AS "draftGrades"
     FROM groups g JOIN programs pr ON pr.id = g.program_id JOIN campuses c ON c.id = g.campus_id
     WHERE $1 OR g.id = ANY($2::uuid[]) ORDER BY g.name`,
    [all, ids ?? []],
  );
}

async function storeFile(db: Db, p: Principal, storage: ObjectStorage, ownerType: 'lesson' | 'assessment' | 'submission', ownerId: string, input: LearningFileInput) {
  const data = Buffer.from(input.dataBase64, 'base64');
  if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) throw badRequest('file_size', 'Files must be between 1 byte and 5 MB');
  if (!ALLOWED_TYPES[input.contentType]?.(data)) throw badRequest('file_type_mismatch', 'The file content does not match its type. Allowed: JPEG, PNG, PDF.');
  const key = `${p.orgId}/${randomUUID()}`;
  await storage.put(key, data);
  return one<{ id: string }>(
    db,
    `INSERT INTO learning_files (org_id, owner_type, owner_id, filename, content_type, size_bytes, sha256, storage_key, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.orgId, ownerType, ownerId, input.filename.replace(/[^\p{L}\p{N}._ -]/gu, '_'), input.contentType, data.length,
      createHash('sha256').update(data).digest('hex'), key, p.userId],
  );
}

async function filesOf(db: Db, ownerType: string, ownerIds: string[]) {
  if (!ownerIds.length) return new Map<string, any[]>();
  const rows = await many(
    db,
    `SELECT id, owner_id AS "ownerId", filename, content_type AS "contentType", size_bytes AS "sizeBytes" FROM learning_files
     WHERE owner_type = $1 AND owner_id = ANY($2::uuid[]) ORDER BY created_at`,
    [ownerType, ownerIds],
  );
  const m = new Map<string, any[]>();
  for (const r of rows) { const { ownerId, ...f } = r; m.set(ownerId, [...(m.get(ownerId) ?? []), f]); }
  return m;
}

export async function createLesson(db: Db, p: Principal, groupId: string, input: LessonInput, now: Date) {
  await assertTeach(db, p, groupId);
  if (input.occurrenceId) {
    const o = await maybeOne(db, `SELECT id FROM occurrences WHERE id = $1 AND group_id = $2`, [input.occurrenceId, groupId]);
    if (!o) throw badRequest('occurrence_group', 'The class does not belong to this group');
  }
  const l = await one(
    db,
    `INSERT INTO lessons (org_id, group_id, occurrence_id, title, body, published_at, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [p.orgId, groupId, input.occurrenceId ?? null, input.title, input.body, input.publish ? now : null, p.userId, now],
  );
  await audit(db, p.orgId, p.userId, 'lesson.created', 'lesson', l.id, { groupId, published: input.publish });
  return l;
}

export async function publishLesson(db: Db, p: Principal, lessonId: string, now: Date) {
  const l = await maybeOne(db, `SELECT id, group_id FROM lessons WHERE id = $1`, [lessonId]);
  if (!l) throw notFound('Lesson');
  await assertTeach(db, p, l.group_id);
  await db.query(`UPDATE lessons SET published_at = COALESCE(published_at, $2) WHERE id = $1`, [lessonId, now]);
  return { ok: true };
}

export async function addOwnerFile(db: Db, p: Principal, storage: ObjectStorage, ownerType: 'lesson' | 'assessment', ownerId: string, input: LearningFileInput) {
  const table = ownerType === 'lesson' ? 'lessons' : 'assessments';
  const o = await maybeOne(db, `SELECT group_id FROM ${table} WHERE id = $1`, [ownerId]);
  if (!o) throw notFound(ownerType === 'lesson' ? 'Lesson' : 'Assessment');
  await assertTeach(db, p, o.group_id);
  const f = await storeFile(db, p, storage, ownerType, ownerId, input);
  await audit(db, p.orgId, p.userId, 'learning_file.uploaded', 'learning_file', f.id, { ownerType, ownerId });
  return f;
}

/** Loads a file only if this person may read its owner record. */
export async function fileForRead(db: Db, p: Principal, fileId: string) {
  const f = await maybeOne(db, `SELECT * FROM learning_files WHERE id = $1`, [fileId]);
  if (!f) throw notFound('File');
  const deny = () => notFound('File');
  if (f.owner_type === 'submission') {
    const s = await one(db, `SELECT s.student_id, a.group_id FROM submissions s JOIN assessments a ON a.id = s.assessment_id WHERE s.id = $1`, [f.owner_id]);
    try { await assertLearnerAccess(db, p, s.student_id); } catch { throw deny(); }
    return f;
  }
  const owner = f.owner_type === 'lesson'
    ? await one(db, `SELECT group_id, published_at IS NOT NULL AS visible FROM lessons WHERE id = $1`, [f.owner_id])
    : await one(db, `SELECT group_id, status = 'published' AS visible FROM assessments WHERE id = $1`, [f.owner_id]);
  if (hasPermission(p, 'learning.read_all') || (await canTeachGroup(db, p, owner.group_id))) return f;
  if (!owner.visible) throw deny();
  const learners = await learnersOf(db, p);
  for (const sid of learners) if (await isEnrolled(db, sid, owner.group_id)) return f;
  throw deny();
}

/** Students this person may see as a learner: themselves or their verified children. */
async function learnersOf(db: Db, p: Principal): Promise<string[]> {
  const own = await ownStudentId(db, p);
  const kids = await many<{ student_id: string }>(db, `SELECT student_id FROM guardian_links WHERE guardian_user_id = $1 AND status = 'verified'`, [p.userId]);
  return [...(own ? [own] : []), ...kids.map((k) => k.student_id)];
}

// ------------------------------------------------------------------ question bank

export async function listQuestions(db: Db, p: Principal, programId?: string) {
  if (!hasPermission(p, 'learning.teach') && !hasPermission(p, 'learning.manage_all')) throw forbidden();
  return (await many(
    db,
    `SELECT q.id, q.program_id AS "programId", pr.name AS "programName", q.topic, q.kind, q.prompt, q.options, q.correct, q.points, q.created_at AS "createdAt"
     FROM question_bank q JOIN programs pr ON pr.id = q.program_id
     WHERE q.archived_at IS NULL AND ($1::uuid IS NULL OR q.program_id = $1) ORDER BY pr.name, q.topic, q.created_at`,
    [programId ?? null],
  )).map((q) => ({ ...q, createdAt: iso(q.createdAt) }));
}

export async function createQuestion(db: Db, p: Principal, input: QuestionInput, now: Date) {
  if (!hasPermission(p, 'learning.teach') && !hasPermission(p, 'learning.manage_all')) throw forbidden();
  const pr = await maybeOne(db, `SELECT id FROM programs WHERE id = $1`, [input.programId]);
  if (!pr) throw notFound('Program');
  return one(
    db,
    `INSERT INTO question_bank (org_id, program_id, topic, kind, prompt, options, correct, points, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [p.orgId, input.programId, input.topic, input.kind, input.prompt, JSON.stringify(input.options), JSON.stringify(input.correct), input.points, p.userId, now],
  );
}

export async function archiveQuestion(db: Db, p: Principal, id: string, now: Date) {
  if (!hasPermission(p, 'learning.teach') && !hasPermission(p, 'learning.manage_all')) throw forbidden();
  const r = await db.query(`UPDATE question_bank SET archived_at = $2 WHERE id = $1 AND archived_at IS NULL`, [id, now]);
  if (!r.rowCount) throw notFound('Question');
  return { ok: true };
}

// ------------------------------------------------------------------ assessments

async function loadAssessment(db: Db, id: string) {
  const a = await maybeOne(
    db,
    `SELECT a.*, g.name AS group_name, g.program_id, ${SCALE_JOIN} FROM assessments a JOIN groups g ON g.id = a.group_id JOIN grading_scales s ON s.id = a.scale_id WHERE a.id = $1`,
    [id],
  );
  if (!a) throw notFound('Assessment');
  return { ...a, scale: scaleFromJoin(a) };
}

async function quizQuestions(db: Db, assessmentId: string) {
  return many(
    db,
    `SELECT q.id, q.kind, q.prompt, q.options, q.correct, aq.points, aq.position FROM assessment_questions aq JOIN question_bank q ON q.id = aq.question_id
     WHERE aq.assessment_id = $1 ORDER BY aq.position`,
    [assessmentId],
  );
}

export async function createAssessment(db: Db, p: Principal, groupId: string, input: AssessmentInput, now: Date) {
  await assertTeach(db, p, groupId);
  const scale = input.scaleId
    ? await maybeOne(db, `SELECT id FROM grading_scales WHERE id = $1 AND archived_at IS NULL`, [input.scaleId])
    : await defaultScale(db, p.orgId);
  if (!scale) throw notFound('Grading scale');
  if (input.kind === 'quiz' && !input.questions?.length) throw badRequest('quiz_questions', 'A quiz needs at least one question from the bank');
  if (input.rubric && input.kind === 'quiz') throw badRequest('quiz_rubric', 'Quizzes are marked from their questions, not a rubric');
  const a = await one(
    db,
    `INSERT INTO assessments (org_id, group_id, scale_id, kind, title, instructions, weight, scheduled_at, due_at, accepts_submissions, allow_late, rubric, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [p.orgId, groupId, scale.id, input.kind, input.title, input.instructions, input.weight, input.scheduledAt ?? null, input.dueAt ?? null,
      input.kind === 'quiz' ? true : input.acceptsSubmissions, input.allowLate, input.rubric ? JSON.stringify(input.rubric) : null, p.userId, now],
  );
  if (input.questions?.length) {
    const g = await one(db, `SELECT program_id FROM groups WHERE id = $1`, [groupId]);
    let pos = 0;
    for (const q of input.questions) {
      const bank = await maybeOne(db, `SELECT id, points FROM question_bank WHERE id = $1 AND program_id = $2 AND archived_at IS NULL`, [q.questionId, g.program_id]);
      if (!bank) throw badRequest('question_program', 'Every question must come from this program\'s bank');
      await db.query(`INSERT INTO assessment_questions (org_id, assessment_id, question_id, position, points) VALUES ($1,$2,$3,$4,$5)`,
        [p.orgId, a.id, q.questionId, pos++, q.points ?? bank.points]);
    }
  }
  await audit(db, p.orgId, p.userId, 'assessment.created', 'assessment', a.id, { groupId, kind: input.kind });
  if (input.publish) await publishAssessment(db, p, a.id, now);
  return a;
}

/**
 * Edits an assessment. Weight cannot change once grades are published (it would silently move averages).
 * If a published assessment gets a new date, families are told again.
 */
export async function updateAssessment(db: Db, p: Principal, id: string, input: AssessmentUpdateInput, now: Date) {
  const a = await loadAssessment(db, id);
  await assertTeach(db, p, a.group_id);
  if (a.status === 'cancelled') throw conflict('assessment_cancelled', 'This assessment was cancelled');
  if (input.weight !== undefined && input.weight !== a.weight) {
    const published = await one(db, `SELECT count(*)::int AS n FROM grades WHERE assessment_id = $1 AND status = 'published'`, [id]);
    if (published.n > 0) throw conflict('grades_published', 'Grades were already published; the weight can no longer change');
  }
  const next = {
    title: input.title ?? a.title,
    instructions: input.instructions ?? a.instructions,
    weight: input.weight ?? a.weight,
    scheduledAt: input.scheduledAt === undefined ? a.scheduled_at : input.scheduledAt ? new Date(input.scheduledAt) : null,
    dueAt: input.dueAt === undefined ? a.due_at : input.dueAt ? new Date(input.dueAt) : null,
    allowLate: input.allowLate ?? a.allow_late,
  };
  await db.query(
    `UPDATE assessments SET title = $2, instructions = $3, weight = $4, scheduled_at = $5, due_at = $6, allow_late = $7 WHERE id = $1`,
    [id, next.title, next.instructions, next.weight, next.scheduledAt, next.dueAt, next.allowLate],
  );
  const changed = Object.entries({ title: [a.title, next.title], weight: [a.weight, next.weight], scheduledAt: [iso(a.scheduled_at), iso(next.scheduledAt)],
    dueAt: [iso(a.due_at), iso(next.dueAt)], allowLate: [a.allow_late, next.allowLate], instructions: [a.instructions, next.instructions] })
    .filter(([, [b, c]]) => b !== c).map(([k]) => k);
  const dateMoved = changed.includes('scheduledAt') || changed.includes('dueAt');
  if (a.status === 'published' && dateMoved) {
    const isTest = TEST_KINDS.includes(a.kind) && (next.scheduledAt || next.dueAt);
    const type = isTest ? 'test_scheduled' : a.accepts_submissions ? 'homework_assigned' : null;
    if (type) {
      const students = await many<{ student_id: string }>(db, `SELECT student_id FROM enrollments WHERE group_id = $1 AND status = 'active'`, [a.group_id]);
      for (const s of students) {
        await enqueue(db, p.orgId, type, `${type}:${id}:${s.student_id}:${now.getTime()}`, {
          studentId: s.student_id, groupId: a.group_id, assessmentId: id, at: iso(next.scheduledAt ?? next.dueAt) ?? now.toISOString(),
        });
      }
    }
  }
  await audit(db, p.orgId, p.userId, 'assessment.updated', 'assessment', id, { changed });
  return { ok: true, changed, notified: a.status === 'published' && dateMoved };
}

/** Makes the assessment visible to students and guardians and announces it. */
export async function publishAssessment(db: Db, p: Principal, id: string, now: Date) {
  const a = await loadAssessment(db, id);
  await assertTeach(db, p, a.group_id);
  if (a.status === 'cancelled') throw conflict('assessment_cancelled', 'This assessment was cancelled');
  if (a.status === 'published') return { ok: true };
  await db.query(`UPDATE assessments SET status = 'published', published_at = $2 WHERE id = $1`, [id, now]);
  const isTest = TEST_KINDS.includes(a.kind) && (a.scheduled_at || a.due_at);
  const type = isTest ? 'test_scheduled' : a.accepts_submissions ? 'homework_assigned' : null;
  if (type) {
    const students = await many<{ student_id: string }>(db, `SELECT student_id FROM enrollments WHERE group_id = $1 AND status = 'active'`, [a.group_id]);
    for (const s of students) {
      await enqueue(db, p.orgId, type, `${type}:${id}:${s.student_id}`, {
        studentId: s.student_id, groupId: a.group_id, assessmentId: id, at: iso(a.scheduled_at ?? a.due_at) ?? now.toISOString(),
      });
    }
  }
  await audit(db, p.orgId, p.userId, 'assessment.published', 'assessment', id, {});
  return { ok: true };
}

export async function cancelAssessment(db: Db, p: Principal, id: string) {
  const a = await loadAssessment(db, id);
  await assertTeach(db, p, a.group_id);
  const published = await one(db, `SELECT count(*)::int AS n FROM grades WHERE assessment_id = $1 AND status = 'published'`, [id]);
  if (published.n > 0) throw conflict('grades_published', 'Grades were already published; correct them instead of cancelling');
  await db.query(`UPDATE assessments SET status = 'cancelled' WHERE id = $1`, [id]);
  await audit(db, p.orgId, p.userId, 'assessment.cancelled', 'assessment', id, {});
  return { ok: true };
}

/** Teacher view of a group: lessons and assessments with marking progress. */
export async function groupLearning(db: Db, p: Principal, groupId: string) {
  await assertReadGroup(db, p, groupId);
  const group = await one(db, `SELECT g.id, g.name, g.program_id AS "programId", pr.name AS "programName" FROM groups g JOIN programs pr ON pr.id = g.program_id WHERE g.id = $1`, [groupId]);
  const lessons = await many(
    db,
    `SELECT l.id, l.title, l.body, l.published_at AS "publishedAt", l.created_at AS "createdAt", to_char(o.local_date, 'YYYY-MM-DD') AS "classDate"
     FROM lessons l LEFT JOIN occurrences o ON o.id = l.occurrence_id WHERE l.group_id = $1 ORDER BY l.created_at DESC`,
    [groupId],
  );
  const assessments = await many(
    db,
    `SELECT a.id, a.kind, a.title, a.weight, a.status, a.scheduled_at AS "scheduledAt", a.due_at AS "dueAt", a.published_at AS "publishedAt",
            s.name AS "scaleName", a.rubric IS NOT NULL AS "hasRubric",
            (SELECT count(*) FROM submissions x WHERE x.assessment_id = a.id)::int AS submissions,
            (SELECT count(*) FROM grades x WHERE x.assessment_id = a.id AND x.status = 'draft')::int AS "draftGrades",
            (SELECT count(*) FROM grades x WHERE x.assessment_id = a.id AND x.status = 'published')::int AS "publishedGrades",
            (SELECT count(*) FROM enrollments e WHERE e.group_id = a.group_id AND e.status = 'active')::int AS students
     FROM assessments a JOIN grading_scales s ON s.id = a.scale_id WHERE a.group_id = $1 ORDER BY COALESCE(a.due_at, a.scheduled_at, a.created_at) DESC`,
    [groupId],
  );
  const lf = await filesOf(db, 'lesson', lessons.map((l) => l.id));
  const af = await filesOf(db, 'assessment', assessments.map((a) => a.id));
  return {
    group,
    canEdit: await canTeachGroup(db, p, groupId),
    lessons: lessons.map((l) => ({ ...l, publishedAt: iso(l.publishedAt), createdAt: iso(l.createdAt), files: lf.get(l.id) ?? [] })),
    assessments: assessments.map((a) => ({ ...a, scheduledAt: iso(a.scheduledAt), dueAt: iso(a.dueAt), publishedAt: iso(a.publishedAt), files: af.get(a.id) ?? [] })),
  };
}

/** Gradebook of one assessment: roster, submissions, current grades and their history. */
export async function gradebook(db: Db, p: Principal, id: string) {
  const a = await loadAssessment(db, id);
  await assertReadGroup(db, p, a.group_id);
  const roster = await many(
    db,
    `SELECT s.id AS "studentId", s.first_name || ' ' || s.last_name AS name, s.student_number AS "studentNumber",
            sub.id AS "submissionId", sub.body AS "submissionBody", sub.answers, sub.submitted_at AS "submittedAt", sub.late, sub.attempts,
            sub.auto_points AS "autoPoints", sub.auto_max AS "autoMax", sub.needs_review AS "needsReview",
            gr.id AS "gradeId", gr.score, gr.excused, gr.rubric_scores AS "rubricScores", gr.feedback, gr.status, gr.version,
            gr.published_at AS "publishedAt", gr.updated_by IS NULL AND gr.id IS NOT NULL AS "autoGraded", ros.enrollment_status AS "enrollmentStatus"
     -- DEF-16: one row per student. A student may hold several enrollments in the same group (completed, then active
     -- again); submissions and grades belong to the student and the assessment, so the roster is per student and the
     -- enrollment history stays untouched.
     FROM (SELECT e.student_id, CASE WHEN bool_or(e.status = 'active') THEN 'active' ELSE 'completed' END AS enrollment_status
           FROM enrollments e WHERE e.group_id = $2 AND e.status IN ('active','completed') GROUP BY e.student_id) ros
     JOIN students s ON s.id = ros.student_id
     LEFT JOIN submissions sub ON sub.assessment_id = $1 AND sub.student_id = s.id
     LEFT JOIN grades gr ON gr.assessment_id = $1 AND gr.student_id = s.id
     ORDER BY s.last_name, s.first_name`,
    [id, a.group_id],
  );
  const sf = await filesOf(db, 'submission', roster.filter((r) => r.submissionId).map((r) => r.submissionId));
  const history = await many(
    db,
    `SELECT v.grade_id AS "gradeId", v.version, v.action, v.score, v.excused, v.reason, v.at, u.full_name AS "actor"
     FROM grade_versions v JOIN grades g ON g.id = v.grade_id LEFT JOIN users u ON u.id = v.actor_id WHERE g.assessment_id = $1 ORDER BY v.id`,
    [id],
  );
  const questions = a.kind === 'quiz' ? await quizQuestions(db, id) : [];
  const files = (await filesOf(db, 'assessment', [id])).get(id) ?? [];
  return {
    assessment: {
      id: a.id, groupId: a.group_id, groupName: a.group_name, kind: a.kind, title: a.title, instructions: a.instructions, weight: a.weight,
      status: a.status, scheduledAt: iso(a.scheduled_at), dueAt: iso(a.due_at), acceptsSubmissions: a.accepts_submissions, allowLate: a.allow_late,
      rubric: a.rubric, scale: a.scale, files,
    },
    canEdit: await canTeachGroup(db, p, a.group_id),
    questions,
    rows: roster.map((r) => ({
      ...r, score: num(r.score), autoPoints: num(r.autoPoints), submittedAt: iso(r.submittedAt), publishedAt: iso(r.publishedAt),
      submissionFiles: r.submissionId ? sf.get(r.submissionId) ?? [] : [],
      label: r.score !== null ? bandLabel(Number(r.score), a.scale) : null,
      history: history.filter((h) => h.gradeId === r.gradeId).map((h) => ({ ...h, score: num(h.score), at: iso(h.at) })),
    })),
  };
}

function scoreFrom(a: { rubric: { id: string; title: string; maxPoints: number }[] | null; scale: Scale }, g: { score?: number; rubricScores?: Record<string, number>; excused: boolean }) {
  if (g.excused) return { score: null, rubricScores: null };
  if (a.rubric) {
    if (!g.rubricScores) throw badRequest('rubric_required', 'Score each rubric criterion');
    let earned = 0;
    let max = 0;
    for (const c of a.rubric) {
      const v = g.rubricScores[c.id];
      if (v === undefined || v > c.maxPoints) throw badRequest('rubric_invalid', `Criterion "${c.title}" needs 0–${c.maxPoints} points`);
      earned += v;
      max += c.maxPoints;
    }
    const unknown = Object.keys(g.rubricScores).filter((k) => !a.rubric!.some((c) => c.id === k));
    if (unknown.length) throw badRequest('rubric_invalid', 'Unknown rubric criteria');
    return { score: pointsToScore(earned, max, a.scale), rubricScores: g.rubricScores };
  }
  if (g.score === undefined) throw badRequest('score_required', 'Enter a score');
  if (!validScore(g.score, a.scale)) throw badRequest('score_off_scale', `The score must be ${a.scale.minValue}–${a.scale.maxValue} in steps of ${a.scale.step}`);
  return { score: g.score, rubricScores: null };
}

/** Saves draft grades (not visible to students or guardians until published). */
export async function saveDrafts(db: Db, p: Principal, id: string, input: DraftGradesInput, now: Date) {
  const a = await loadAssessment(db, id);
  await assertTeach(db, p, a.group_id);
  if (a.status === 'cancelled') throw conflict('assessment_cancelled', 'This assessment was cancelled');
  const saved: string[] = [];
  for (const g of input.grades) {
    if (!(await isEnrolled(db, g.studentId, a.group_id))) throw badRequest('not_in_group', 'The student is not in this group');
    const { score, rubricScores } = scoreFrom(a, g);
    const cur = await maybeOne(db, `SELECT id, status, version FROM grades WHERE assessment_id = $1 AND student_id = $2 FOR UPDATE`, [id, g.studentId]);
    if (cur?.status === 'published') throw conflict('grade_published', 'This grade is already published; submit a correction with a reason');
    const row = cur
      ? await one(db, `UPDATE grades SET score = $2, excused = $3, rubric_scores = $4, feedback = $5, updated_by = $6, updated_at = $7 WHERE id = $1 RETURNING id, version`,
        [cur.id, score, g.excused, rubricScores ? JSON.stringify(rubricScores) : null, g.feedback, p.userId, now])
      : await one(db, `INSERT INTO grades (org_id, assessment_id, student_id, score, excused, rubric_scores, feedback, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, version`,
        [p.orgId, id, g.studentId, score, g.excused, rubricScores ? JSON.stringify(rubricScores) : null, g.feedback, p.userId, now]);
    await db.query(`INSERT INTO grade_versions (org_id, grade_id, version, action, score, excused, feedback, actor_id, at) VALUES ($1,$2,$3,'drafted',$4,$5,$6,$7,$8)`,
      [p.orgId, row.id, row.version, score, g.excused, g.feedback, p.userId, now]);
    saved.push(row.id);
  }
  return { saved: saved.length };
}

export async function publishGrades(db: Db, p: Principal, id: string, input: PublishGradesInput, now: Date) {
  const a = await loadAssessment(db, id);
  await assertTeach(db, p, a.group_id);
  if (a.status !== 'published') throw conflict('assessment_not_published', 'Publish the assessment before its grades');
  const rows = await many(
    db,
    `UPDATE grades SET status = 'published', published_at = $2, published_by = $3 WHERE assessment_id = $1 AND status = 'draft'
       AND ($4::uuid[] IS NULL OR student_id = ANY($4::uuid[])) RETURNING id, student_id, version, score, excused, feedback`,
    [id, now, p.userId, input.studentIds ?? null],
  );
  for (const r of rows) {
    await db.query(`INSERT INTO grade_versions (org_id, grade_id, version, action, score, excused, feedback, actor_id, at) VALUES ($1,$2,$3,'published',$4,$5,$6,$7,$8)`,
      [p.orgId, r.id, r.version, r.score, r.excused, r.feedback, p.userId, now]);
    if (!r.excused) {
      await enqueue(db, p.orgId, 'grade_published', `grade_published:${r.id}:v${r.version}`, { studentId: r.student_id, groupId: a.group_id, gradeId: r.id });
    }
  }
  await audit(db, p.orgId, p.userId, 'grades.published', 'assessment', id, { count: rows.length });
  return { published: rows.length };
}

/** Changes a published grade: a new version with a reason, the old one kept, and a correction notice. */
export async function correctGrade(db: Db, p: Principal, gradeId: string, input: GradeCorrectionInput, now: Date) {
  const g = await maybeOne(db, `SELECT * FROM grades WHERE id = $1 FOR UPDATE`, [gradeId]);
  if (!g) throw notFound('Grade');
  const a = await loadAssessment(db, g.assessment_id);
  await assertTeach(db, p, a.group_id);
  if (g.status !== 'published') throw conflict('grade_not_published', 'Draft grades are edited directly');
  const { score, rubricScores } = scoreFrom(a, input);
  const version = g.version + 1;
  await db.query(`UPDATE grades SET score = $2, excused = $3, rubric_scores = $4, feedback = $5, version = $6, updated_by = $7, updated_at = $8 WHERE id = $1`,
    [gradeId, score, input.excused, rubricScores ? JSON.stringify(rubricScores) : null, input.feedback, version, p.userId, now]);
  await db.query(`INSERT INTO grade_versions (org_id, grade_id, version, action, score, excused, feedback, reason, actor_id, at) VALUES ($1,$2,$3,'corrected',$4,$5,$6,$7,$8,$9)`,
    [p.orgId, gradeId, version, score, input.excused, input.feedback, input.reason, p.userId, now]);
  await enqueue(db, p.orgId, 'grade_corrected', `grade_corrected:${gradeId}:v${version}`, { studentId: g.student_id, groupId: a.group_id, gradeId, reason: input.reason });
  await audit(db, p.orgId, p.userId, 'grade.corrected', 'grade', gradeId, { from: num(g.score), to: score, reason: input.reason, version });
  return { gradeId, version, score };
}

// ------------------------------------------------------------------ student side

/** Quiz questions for a student, without the answers. */
export async function quizForStudent(db: Db, p: Principal, id: string) {
  const studentId = await ownStudentId(db, p);
  if (!studentId) throw forbidden('Only the student can take this quiz');
  const a = await loadAssessment(db, id);
  if (a.status !== 'published' || !(await isEnrolled(db, studentId, a.group_id))) throw notFound('Assessment');
  if (a.kind !== 'quiz') throw badRequest('not_a_quiz', 'This assessment is not a quiz');
  const qs = await quizQuestions(db, id);
  const sub = await maybeOne(db, `SELECT submitted_at FROM submissions WHERE assessment_id = $1 AND student_id = $2`, [id, studentId]);
  return {
    id, title: a.title, instructions: a.instructions, dueAt: iso(a.due_at), submittedAt: iso(sub?.submitted_at),
    questions: qs.map((q) => ({ id: q.id, kind: q.kind, prompt: q.prompt, options: q.options, points: q.points })),
  };
}

/** A student hands in their own work (and a quiz is marked automatically as a draft for the teacher). */
export async function submit(db: Db, p: Principal, storage: ObjectStorage, id: string, input: SubmissionInput, now: Date) {
  const studentId = await ownStudentId(db, p);
  if (!studentId) throw forbidden('Only the student can hand in work');
  const a = await loadAssessment(db, id);
  if (a.status !== 'published' || !(await isEnrolled(db, studentId, a.group_id))) throw notFound('Assessment');
  if (!a.accepts_submissions) throw conflict('no_submissions', 'This assessment does not take submissions');
  const late = !!a.due_at && now.getTime() > a.due_at.getTime();
  if (late && !a.allow_late) throw conflict('past_due', 'The deadline has passed');
  const grade = await maybeOne(db, `SELECT id, status, updated_by FROM grades WHERE assessment_id = $1 AND student_id = $2 FOR UPDATE`, [id, studentId]);
  if (grade?.status === 'published') throw conflict('already_graded', 'This work has already been graded');
  if (grade && grade.updated_by) throw conflict('being_graded', 'The teacher has started grading this work');
  let auto: ReturnType<typeof autoMark> | null = null;
  if (a.kind === 'quiz') {
    if (!input.answers) throw badRequest('answers_required', 'Answer the quiz questions');
    const qs = await quizQuestions(db, id);
    const unknown = Object.keys(input.answers).filter((k) => !qs.some((q) => q.id === k));
    if (unknown.length) throw badRequest('unknown_question', 'Answers refer to questions not in this quiz');
    auto = autoMark(qs.map((q): QuizQuestion => ({ id: q.id, kind: q.kind, correct: q.correct, points: q.points })), input.answers);
  } else if (!input.body.trim() && !input.files.length) {
    throw badRequest('empty_submission', 'Add text or a file');
  }
  const sub = await one(
    db,
    `INSERT INTO submissions (org_id, assessment_id, student_id, body, answers, auto_points, auto_max, needs_review, submitted_at, late, submitted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (assessment_id, student_id) DO UPDATE SET body = EXCLUDED.body, answers = EXCLUDED.answers, auto_points = EXCLUDED.auto_points,
       auto_max = EXCLUDED.auto_max, needs_review = EXCLUDED.needs_review, submitted_at = EXCLUDED.submitted_at, late = EXCLUDED.late,
       attempts = submissions.attempts + 1
     RETURNING id, attempts`,
    [p.orgId, id, studentId, input.body, input.answers ? JSON.stringify(input.answers) : null, auto?.earned ?? null, auto?.max ?? null, auto?.needsReview ?? false, now, late, p.userId],
  );
  for (const f of input.files) await storeFile(db, p, storage, 'submission', sub.id, f);
  if (auto) {
    // The automatic mark is only a draft: the teacher reviews (especially free-text answers) and publishes.
    const score = pointsToScore(auto.earned, auto.max, a.scale);
    if (grade) {
      await db.query(`UPDATE grades SET score = $2, excused = false, updated_at = $3 WHERE id = $1`, [grade.id, score, now]);
    } else {
      const g = await one(db, `INSERT INTO grades (org_id, assessment_id, student_id, score, updated_at) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [p.orgId, id, studentId, score, now]);
      await db.query(`INSERT INTO grade_versions (org_id, grade_id, version, action, score, excused, feedback, reason, at) VALUES ($1,$2,1,'drafted',$3,false,'','automatic quiz marking',$4)`,
        [p.orgId, g.id, score, now]);
    }
  }
  return { submissionId: sub.id, attempts: sub.attempts, late, autoMarked: !!auto, needsReview: auto?.needsReview ?? false };
}

/**
 * Learning record of one student (student portal, guardian view, staff):
 * published lessons and assessments of their groups, their own submissions,
 * published grades only, weighted averages, attendance and certificate status.
 */
export async function studentLearning(db: Db, studentId: string, now: Date) {
  const groups = await many(
    db,
    // DEF-16: one entry per group even with a completed and an active enrollment in it.
    `SELECT g.id, g.name, pr.name AS "programName", CASE WHEN bool_or(e.status = 'active') THEN 'active' ELSE 'completed' END AS "enrollmentStatus"
     FROM enrollments e JOIN groups g ON g.id = e.group_id JOIN programs pr ON pr.id = g.program_id
     WHERE e.student_id = $1 AND e.status IN ('active','completed') GROUP BY g.id, g.name, pr.name ORDER BY g.name`,
    [studentId],
  );
  const groupIds = groups.map((g) => g.id);
  const assessments = await many(
    db,
    `SELECT a.id, a.group_id AS "groupId", a.kind, a.title, a.instructions, a.weight, a.scheduled_at AS "scheduledAt", a.due_at AS "dueAt",
            a.accepts_submissions AS "acceptsSubmissions", a.allow_late AS "allowLate", a.rubric,
            a.scale_id, ${SCALE_JOIN},
            sub.submitted_at AS "submittedAt", sub.late, gr.id AS "gradeId",
            CASE WHEN gr.status = 'published' THEN gr.score END AS score,
            CASE WHEN gr.status = 'published' THEN gr.excused END AS excused,
            CASE WHEN gr.status = 'published' THEN gr.feedback END AS feedback,
            CASE WHEN gr.status = 'published' THEN gr.rubric_scores END AS "rubricScores",
            CASE WHEN gr.status = 'published' THEN gr.version END AS version,
            CASE WHEN gr.status = 'published' THEN gr.published_at END AS "publishedAt"
     FROM assessments a JOIN grading_scales s ON s.id = a.scale_id
     LEFT JOIN submissions sub ON sub.assessment_id = a.id AND sub.student_id = $1
     LEFT JOIN grades gr ON gr.assessment_id = a.id AND gr.student_id = $1
     WHERE a.group_id = ANY($2::uuid[]) AND a.status = 'published'
     ORDER BY COALESCE(a.due_at, a.scheduled_at, a.published_at) DESC`,
    [studentId, groupIds],
  );
  const lessons = await many(
    db,
    `SELECT l.id, l.group_id AS "groupId", l.title, l.body, l.published_at AS "publishedAt", to_char(o.local_date, 'YYYY-MM-DD') AS "classDate"
     FROM lessons l LEFT JOIN occurrences o ON o.id = l.occurrence_id WHERE l.group_id = ANY($1::uuid[]) AND l.published_at IS NOT NULL ORDER BY l.published_at DESC LIMIT 100`,
    [groupIds],
  );
  const lf = await filesOf(db, 'lesson', lessons.map((l) => l.id));
  const af = await filesOf(db, 'assessment', assessments.map((a) => a.id));
  const attendance = await many(
    db,
    `SELECT o.group_id AS "groupId", count(*) FILTER (WHERE a.status IN ('present','late'))::int AS attended, count(*)::int AS confirmed
     FROM attendance_records a JOIN occurrences o ON o.id = a.occurrence_id WHERE a.student_id = $1 GROUP BY o.group_id`,
    [studentId],
  );
  const def = await maybeOne(db, `SELECT ${SCALE_COLS} FROM grading_scales WHERE is_default`);
  const defScale = def ? mapScale(def) : null;

  const items = assessments.map((r) => {
    const scale = scaleFromJoin(r);
    const score = num(r.score);
    const status = score !== null || r.excused ? 'graded' : r.submittedAt ? 'submitted'
      : r.acceptsSubmissions && r.dueAt && r.dueAt.getTime() < now.getTime() ? 'missing' : r.acceptsSubmissions ? 'open' : 'not_required';
    return {
      id: r.id, groupId: r.groupId, kind: r.kind, title: r.title, instructions: r.instructions, weight: r.weight,
      scheduledAt: iso(r.scheduledAt), dueAt: iso(r.dueAt), acceptsSubmissions: r.acceptsSubmissions, rubric: r.rubric,
      submittedAt: iso(r.submittedAt), late: r.late ?? false, status,
      grade: score !== null || r.excused ? {
        score, excused: !!r.excused, feedback: r.feedback, rubricScores: r.rubricScores, version: r.version, corrected: r.version > 1,
        publishedAt: iso(r.publishedAt), label: score !== null ? bandLabel(score, scale) : null, passed: score !== null ? passed(score, scale) : null,
      } : null,
      scale: { name: scale.name, kind: scale.kind, minValue: scale.minValue, maxValue: scale.maxValue, passValue: scale.passValue },
      files: af.get(r.id) ?? [],
      _scale: scale,
    };
  });

  const subjects = groups.map((g) => {
    const graded = items.filter((i) => i.groupId === g.id && i.grade && i.grade.score !== null && !i.grade.excused);
    const avg = weightedAverage(graded.map((i) => ({ value: i.grade!.score!, scale: i._scale, weight: i.weight })));
    const att = attendance.find((x) => x.groupId === g.id);
    const attendanceRate = att && att.confirmed > 0 ? Math.round((att.attended / att.confirmed) * 10000) : null;
    const onDefault = avg && defScale ? Math.round((defScale.minValue + avg.fraction * (defScale.maxValue - defScale.minValue)) * 100) / 100 : null;
    const averagePasses = avg && defScale ? onDefault! >= defScale.passValue : null;
    return {
      groupId: g.id, groupName: g.name, programName: g.programName, enrollmentStatus: g.enrollmentStatus,
      average: avg ? { percent: Math.round(avg.fraction * 10000) / 100, onDefaultScale: onDefault, defaultScaleName: defScale?.name ?? null, gradedCount: avg.count } : null,
      /** Published grades in date order, for the progress chart. */
      progress: graded.filter((i) => i.grade!.publishedAt).sort((x, y) => x.grade!.publishedAt!.localeCompare(y.grade!.publishedAt!))
        .map((i) => ({ assessmentId: i.id, title: i.title, at: i.grade!.publishedAt, percent: Math.round(((i.grade!.score! - i._scale.minValue) / (i._scale.maxValue - i._scale.minValue)) * 10000) / 100 })),
      attendanceRate,
      missing: items.filter((i) => i.groupId === g.id && i.status === 'missing').length,
      certificate: {
        attendanceOk: attendanceRate !== null ? attendanceRate >= CERTIFICATE_RULE.minAttendanceBasisPoints : null,
        gradesOk: averagePasses,
        eligible: attendanceRate !== null && averagePasses !== null ? attendanceRate >= CERTIFICATE_RULE.minAttendanceBasisPoints && averagePasses : null,
        rule: { minAttendancePercent: CERTIFICATE_RULE.minAttendanceBasisPoints / 100, passingAverage: defScale?.passValue ?? null },
      },
    };
  });

  return {
    studentId,
    subjects,
    assessments: items.map(({ _scale, ...i }) => i),
    upcoming: items.filter((i) => (i.status === 'open' && i.dueAt && i.dueAt >= now.toISOString()) || (TEST_KINDS.includes(i.kind) && i.scheduledAt && i.scheduledAt >= now.toISOString()))
      .map(({ _scale, ...i }) => i).sort((x, y) => (x.dueAt ?? x.scheduledAt ?? '').localeCompare(y.dueAt ?? y.scheduledAt ?? '')),
    lessons: lessons.map((l) => ({ ...l, publishedAt: iso(l.publishedAt), files: lf.get(l.id) ?? [] })),
  };
}

/** Grades published and homework set on a local date, and work due the next day (daily report, 17). */
export async function learningForDay(db: Db, studentId: string, date: string, tz: string) {
  const grades = await many(
    db,
    `SELECT a.title, a.kind, g.name AS "groupName", gr.score, gr.excused, gr.version, s.max_value AS "maxValue", s.min_value AS "minValue", s.bands
     FROM grades gr JOIN assessments a ON a.id = gr.assessment_id JOIN groups g ON g.id = a.group_id JOIN grading_scales s ON s.id = a.scale_id
     WHERE gr.student_id = $1 AND gr.status = 'published'
       AND EXISTS (SELECT 1 FROM grade_versions v WHERE v.grade_id = gr.id AND v.action IN ('published','corrected') AND (v.at AT TIME ZONE $3)::date = $2::date)
     ORDER BY a.title`,
    [studentId, date, tz],
  );
  const homework = await many(
    db,
    `SELECT a.id, a.title, a.kind, g.name AS "groupName", a.due_at AS "dueAt", a.scheduled_at AS "scheduledAt",
            (a.published_at AT TIME ZONE $3)::date = $2::date AS "assignedToday",
            EXISTS (SELECT 1 FROM submissions s WHERE s.assessment_id = a.id AND s.student_id = $1) AS submitted
     FROM assessments a JOIN groups g ON g.id = a.group_id
     WHERE a.status = 'published' AND a.group_id IN (SELECT group_id FROM enrollments WHERE student_id = $1 AND status = 'active')
       AND ((a.published_at AT TIME ZONE $3)::date = $2::date
            OR (COALESCE(a.due_at, a.scheduled_at) AT TIME ZONE $3)::date = $2::date + 1)
     ORDER BY COALESCE(a.due_at, a.scheduled_at)`,
    [studentId, date, tz],
  );
  return {
    grades: grades.map((g) => ({ ...g, score: num(g.score), maxValue: Number(g.maxValue), minValue: Number(g.minValue), corrected: g.version > 1 })),
    homework: homework.map((h) => ({ ...h, dueAt: iso(h.dueAt), scheduledAt: iso(h.scheduledAt) })),
  };
}

/** Academic performance for the dashboard (06): average of published grades in the period, as a fraction of each scale. */
export async function academicPerformance(db: Db, from: string, to: string, campusId: string | null, programId: string | null) {
  const rows = await many(
    db,
    `SELECT gr.score, a.weight, s.kind, s.min_value AS "minValue", s.max_value AS "maxValue", s.pass_value AS "passValue", s.step, gr.published_at AS "publishedAt"
     FROM grades gr JOIN assessments a ON a.id = gr.assessment_id JOIN grading_scales s ON s.id = a.scale_id JOIN groups g ON g.id = a.group_id
     WHERE gr.status = 'published' AND NOT gr.excused AND gr.published_at::date BETWEEN $1::date AND $2::date
       AND ($3::uuid IS NULL OR g.campus_id = $3) AND ($4::uuid IS NULL OR g.program_id = $4)`,
    [from, to, campusId, programId],
  );
  const items = rows.map((r) => {
    const scale: Scale = { kind: r.kind, minValue: Number(r.minValue), maxValue: Number(r.maxValue), passValue: Number(r.passValue), step: Number(r.step), bands: [] };
    return { value: Number(r.score), scale, weight: 1 };
  });
  const avg = weightedAverage(items);
  const passedCount = items.filter((i) => passed(i.value, i.scale)).length;
  const last = rows.reduce<Date | null>((m, r) => (!m || r.publishedAt > m ? r.publishedAt : m), null);
  return {
    /** Average position on the grading scale, in basis points (10000 = top of the scale). */
    value: avg ? Math.round(avg.fraction * 10000) : null,
    detail: { grades: items.length, passed: passedCount, passRate: items.length ? Math.round((passedCount / items.length) * 10000) : null },
    lastRecordAt: last ? last.toISOString() : null,
  };
}
