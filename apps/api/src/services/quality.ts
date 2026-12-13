/**
 * Quality assurance (requirement 44).
 *
 * Surveys go to learners (their own account, or their guardians when the student has none), guardians or staff of a
 * group, a campus or the whole school. Who answered is kept apart from what they answered: `survey_recipients` only
 * says whether a person responded, and `survey_responses` carries no person and only the day. Results are shown only
 * for groups of at least `min_responses` answers (never below 3), overall and per campus. End-of-course surveys open
 * automatically in the last week of a group's timetable; periodic surveys repeat after they close.
 *
 * Complaints, suggestions and compliments can be anonymous (no submitter stored at all). Managers triage them, reply
 * to named submitters, and plan corrective actions as staff tasks that point back to their source.
 */
import type { z } from 'zod';
import * as S from '@edu/shared';
import { aggregateQuestion, END_OF_COURSE_QUESTIONS, ratingToScore, validateAnswers, addMonthsIso, type SurveyQuestionT } from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit, enqueue, nextCounter } from './audit';
import { createTask } from './tasks';
import { localDateIn } from './staff-attendance';

const TZ = 'Europe/Belgrade';
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// ------------------------------------------------------------------ surveys

async function scopeOf(db: Db, input: { campusId: string | null; groupId: string | null }) {
  if (!input.groupId) return { campusId: input.campusId, groupId: null, teacherId: null };
  const g = await maybeOne(db, `SELECT campus_id FROM groups WHERE id = $1`, [input.groupId]);
  if (!g) throw notFound('Group');
  if (input.campusId && input.campusId !== g.campus_id) throw badRequest('group_campus', 'The group belongs to another campus');
  // The group's instructor: whoever teaches most of its classes.
  const t = await maybeOne(db, `SELECT teacher_id FROM occurrences WHERE group_id = $1 AND status <> 'cancelled' GROUP BY teacher_id ORDER BY count(*) DESC LIMIT 1`, [input.groupId]);
  return { campusId: g.campus_id as string, groupId: input.groupId, teacherId: (t?.teacher_id as string) ?? null };
}

/** People to invite, one row per user with the campus their answers count for. */
async function recipientsFor(db: Db, s: { audience: string; campus_id: string | null; group_id: string | null }) {
  if (s.audience === 'staff') {
    return many<{ user_id: string; campus_id: string | null }>(db,
      `SELECT DISTINCT ON (m.user_id) m.user_id, m.campus_id FROM memberships m
       WHERE m.status = 'active' AND m.role NOT IN ('guardian','student') AND ($1::uuid IS NULL OR m.campus_id IS NULL OR m.campus_id = $1)
       ORDER BY m.user_id, m.campus_id NULLS LAST`, [s.campus_id]);
  }
  const students = `SELECT DISTINCT st.id, st.user_id, g.campus_id FROM enrollments e JOIN students st ON st.id = e.student_id JOIN groups g ON g.id = e.group_id
    WHERE e.status IN ('active','completed') AND st.status = 'active' AND ($1::uuid IS NULL OR g.campus_id = $1) AND ($2::uuid IS NULL OR g.id = $2)`;
  const guardians = `SELECT gl.guardian_user_id AS user_id, s.campus_id FROM (${students}) s JOIN guardian_links gl ON gl.student_id = s.id AND gl.status <> 'revoked'`;
  const sql = s.audience === 'guardians'
    ? guardians
    : `SELECT s.user_id, s.campus_id FROM (${students}) s JOIN memberships m ON m.user_id = s.user_id AND m.role = 'student' AND m.status = 'active'
       UNION ALL
       SELECT gl.guardian_user_id, s.campus_id FROM (${students}) s JOIN guardian_links gl ON gl.student_id = s.id AND gl.status <> 'revoked'
       WHERE s.user_id IS NULL OR NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = s.user_id AND m.role = 'student' AND m.status = 'active')`;
  return many<{ user_id: string; campus_id: string | null }>(db, `SELECT DISTINCT ON (user_id) user_id, campus_id FROM (${sql}) x ORDER BY user_id, campus_id`, [s.campus_id, s.group_id]);
}

async function openSurvey(db: Db, orgId: string, id: string) {
  const s = await one(db, `UPDATE surveys SET status = 'open' WHERE id = $1 RETURNING id, title, audience, campus_id, group_id, to_char(closes_on, 'DD.MM.YYYY') AS closes`, [id]);
  const people = await recipientsFor(db, s);
  for (const r of people) {
    await db.query(`INSERT INTO survey_recipients (org_id, survey_id, user_id, campus_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [orgId, id, r.user_id, r.campus_id]);
    await enqueue(db, orgId, 'survey_open', `survey_open:${id}:${r.user_id}`, { recipientUserId: r.user_id, title: s.title, date: s.closes });
  }
  return people.length;
}

export async function createSurvey(db: Db, p: Principal, input: S.SurveyInputT, today: string, now: Date) {
  if (input.closesOn < today) throw badRequest('closes_in_past', 'The survey would already be closed');
  const scope = await scopeOf(db, input);
  const s = await one<{ id: string }>(db,
    `INSERT INTO surveys (org_id, title, kind, audience, campus_id, group_id, teacher_id, opens_on, closes_on, min_responses, repeat_every_months, questions, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [p.orgId, input.title, input.kind, input.audience, scope.campusId, scope.groupId, scope.teacherId, input.opensOn, input.closesOn, input.minResponses,
      input.repeatEveryMonths, JSON.stringify(input.questions), p.userId, now]);
  const invited = input.opensOn <= today ? await openSurvey(db, p.orgId, s.id) : 0;
  await audit(db, p.orgId, p.userId, 'survey.created', 'survey', s.id, { title: input.title, invited });
  return { id: s.id, invited };
}

const SURVEY_ROW = `s.id, s.title, s.kind, s.audience, s.campus_id AS "campusId", c.name AS "campusName", s.group_id AS "groupId", g.name AS "groupName",
  t.display_name AS "teacherName", to_char(s.opens_on, 'YYYY-MM-DD') AS "opensOn", to_char(s.closes_on, 'YYYY-MM-DD') AS "closesOn",
  s.min_responses AS "minResponses", s.repeat_every_months AS "repeatEveryMonths", s.status, s.questions,
  (SELECT count(*)::int FROM survey_recipients r WHERE r.survey_id = s.id) AS invited,
  (SELECT count(*)::int FROM survey_responses x WHERE x.survey_id = s.id) AS responses`;
const SURVEY_FROM = `surveys s LEFT JOIN campuses c ON c.id = s.campus_id LEFT JOIN groups g ON g.id = s.group_id LEFT JOIN teachers t ON t.id = s.teacher_id`;

export async function listSurveys(db: Db) {
  return many(db, `SELECT ${SURVEY_ROW} FROM ${SURVEY_FROM} ORDER BY s.opens_on DESC, s.title LIMIT 300`);
}

function aggregate(questions: SurveyQuestionT[], rows: { answers: Record<string, number | string> }[], threshold: number, topics?: string[]) {
  return questions.filter((q) => !topics || topics.includes(q.topic)).map((q) => ({
    id: q.id, text: q.text, type: q.type, topic: q.topic,
    result: aggregateQuestion(q, rows.map((r) => r.answers[q.id]!).filter((v) => v !== undefined), threshold),
  }));
}

export async function surveyResults(db: Db, id: string) {
  const s = await maybeOne(db, `SELECT ${SURVEY_ROW} FROM ${SURVEY_FROM} WHERE s.id = $1`, [id]);
  if (!s) throw notFound('Survey');
  const rows = await many<{ answers: Record<string, number | string>; campus_id: string | null; campus: string | null }>(db,
    `SELECT x.answers, x.campus_id, c.name AS campus FROM survey_responses x LEFT JOIN campuses c ON c.id = x.campus_id WHERE x.survey_id = $1`, [id]);
  const threshold = s.minResponses as number;
  const enough = rows.length >= threshold;
  // Per campus only for school-wide surveys, and each campus on its own threshold.
  const byCampus = s.campusId ? [] : [...new Set(rows.map((r) => r.campus_id))].map((cid) => {
    const part = rows.filter((r) => r.campus_id === cid);
    return { campusId: cid, campus: part[0]?.campus ?? null, responses: part.length >= threshold ? part.length : null,
      questions: part.length >= threshold ? aggregate(s.questions, part, threshold).filter((q) => q.type !== 'text') : null };
  });
  const actions = await many(db,
    `SELECT t.id, t.number, t.title, t.status, au.full_name AS assignee, to_char(t.due_on, 'YYYY-MM-DD') AS "dueOn" FROM tasks t LEFT JOIN users au ON au.id = t.assignee_user_id
     WHERE t.source->>'kind' = 'survey' AND t.source->>'id' = $1 ORDER BY t.number`, [id]);
  return {
    ...s, responseRate: s.invited ? Math.round((s.responses / s.invited) * 100) : null,
    suppressed: !enough, questions: enough ? aggregate(s.questions, rows, threshold) : null, definition: s.questions, byCampus, actions,
  };
}

export async function closeSurvey(db: Db, p: Principal, id: string, status: 'closed' | 'cancelled', today: string) {
  const s = await maybeOne(db, `SELECT status FROM surveys WHERE id = $1 FOR UPDATE`, [id]);
  if (!s) throw notFound('Survey');
  if (['closed', 'cancelled'].includes(s.status)) throw conflict('survey_closed', 'The survey is already closed');
  // The next round keeps the planned length, so schedule it before shortening this one.
  if (status === 'closed') await repeatIfPeriodic(db, id);
  await db.query(`UPDATE surveys SET status = $2, closes_on = least(closes_on, $3::date) WHERE id = $1`, [id, status, today]);
  await audit(db, p.orgId, p.userId, `survey.${status}`, 'survey', id, {});
  return { ok: true };
}

/** A periodic survey schedules its next round when it closes. */
async function repeatIfPeriodic(db: Db, id: string) {
  const s = await one(db, `SELECT *, to_char(opens_on, 'YYYY-MM-DD') AS o, to_char(closes_on, 'YYYY-MM-DD') AS c FROM surveys WHERE id = $1`, [id]);
  if (!s.repeat_every_months || (await maybeOne(db, `SELECT 1 FROM surveys WHERE previous_id = $1`, [id]))) return;
  const opens = addMonthsIso(s.o, s.repeat_every_months);
  const length = (Date.parse(s.c) - Date.parse(s.o)) / 86400000;
  await db.query(
    `INSERT INTO surveys (org_id, title, kind, audience, campus_id, group_id, teacher_id, opens_on, closes_on, min_responses, repeat_every_months, questions, previous_id, created_by, created_at)
     SELECT org_id, title, kind, audience, campus_id, group_id, teacher_id, $2, $3, min_responses, repeat_every_months, questions, id, created_by, now() FROM surveys WHERE id = $1`,
    [id, opens, addDays(opens, length)]);
}

/** Open surveys waiting for this person. */
export async function mySurveys(db: Db, p: Principal, today: string) {
  return many(db,
    `SELECT s.id, s.title, s.kind, to_char(s.closes_on, 'YYYY-MM-DD') AS "closesOn", s.questions, g.name AS "groupName", t.display_name AS "teacherName"
     FROM survey_recipients r JOIN surveys s ON s.id = r.survey_id LEFT JOIN groups g ON g.id = s.group_id LEFT JOIN teachers t ON t.id = s.teacher_id
     WHERE r.user_id = $1 AND NOT r.responded AND s.status = 'open' AND s.closes_on >= $2::date ORDER BY s.closes_on`, [p.userId, today]);
}

export async function respond(db: Db, p: Principal, id: string, answers: Record<string, number | string>, today: string) {
  const r = await maybeOne(db,
    `SELECT r.responded, r.campus_id, s.status, s.closes_on < $3::date AS late, s.questions, s.campus_id AS s_campus, s.group_id, s.teacher_id
     FROM survey_recipients r JOIN surveys s ON s.id = r.survey_id WHERE r.survey_id = $1 AND r.user_id = $2 FOR UPDATE OF r`, [id, p.userId, today]);
  if (!r) throw notFound('Survey');
  if (r.responded) throw conflict('already_responded', 'You have already answered this survey');
  if (r.status !== 'open' || r.late) throw conflict('survey_closed', 'This survey is closed');
  const v = validateAnswers(r.questions, answers);
  if (!v.ok) throw badRequest('invalid_answers', 'Some answers are missing or invalid', v.errors);
  await db.query(`UPDATE survey_recipients SET responded = true WHERE survey_id = $1 AND user_id = $2`, [id, p.userId]);
  await db.query(`INSERT INTO survey_responses (org_id, survey_id, campus_id, group_id, teacher_id, answers, submitted_on) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [p.orgId, id, r.s_campus ?? r.campus_id, r.group_id, r.teacher_id, JSON.stringify(v.answers), today]);
  return { ok: true };
}

/** A teacher's own instructor feedback: only instructor questions, only surveys over the threshold. */
export async function myInstructorFeedback(db: Db, p: Principal) {
  if (!p.teacherId) return [];
  const surveys = await many(db,
    `SELECT s.id, s.title, s.questions, s.min_responses, g.name AS "groupName", to_char(s.closes_on, 'YYYY-MM-DD') AS "closesOn", s.status
     FROM surveys s LEFT JOIN groups g ON g.id = s.group_id WHERE s.teacher_id = $1 AND s.status IN ('open','closed') ORDER BY s.closes_on DESC`, [p.teacherId]);
  const out = [];
  for (const s of surveys) {
    const rows = await many(db, `SELECT answers FROM survey_responses WHERE survey_id = $1 AND teacher_id = $2`, [s.id, p.teacherId]);
    const enough = rows.length >= s.min_responses;
    out.push({ id: s.id, title: s.title, groupName: s.groupName, closesOn: s.closesOn, status: s.status, responses: enough ? rows.length : null,
      questions: enough ? aggregate(s.questions, rows, s.min_responses, ['instructor']) : null });
  }
  return out;
}

/** Satisfaction (rating questions as 0-100) and feedback volume per campus and month. Cells below the threshold are null. */
export async function trends(db: Db, today: string, months: number) {
  const from = addMonthsIso(`${today.slice(0, 7)}-01`, -(months - 1));
  const responses = await many<{ campus_id: string | null; month: string; answers: Record<string, number | string>; questions: SurveyQuestionT[] }>(db,
    `SELECT x.campus_id, to_char(x.submitted_on, 'YYYY-MM') AS month, x.answers, s.questions FROM survey_responses x JOIN surveys s ON s.id = x.survey_id
     WHERE x.submitted_on >= $1::date`, [from]);
  const campuses = await many<{ id: string; name: string }>(db, `SELECT id, name FROM campuses ORDER BY name`);
  const monthList: string[] = [];
  for (let m = from; m <= today; m = addMonthsIso(m, 1)) monthList.push(m.slice(0, 7));
  const scoreOf = (rs: typeof responses) => {
    const scores: number[] = [];
    for (const r of rs) for (const q of r.questions) if (q.type === 'rating' && typeof r.answers[q.id] === 'number') scores.push(ratingToScore(r.answers[q.id] as number));
    return scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  };
  const cell = (rs: typeof responses) => rs.length >= S.DEFAULT_ANONYMITY_THRESHOLD ? { responses: rs.length, score: scoreOf(rs) } : { responses: rs.length ? null : 0, score: null };
  const feedback = await many(db,
    `SELECT campus_id, to_char(submitted_on, 'YYYY-MM') AS month, kind, count(*)::int AS n FROM feedback_items WHERE submitted_on >= $1::date GROUP BY 1, 2, 3`, [from]);
  const fb = (cid: string | null | undefined, m: string) => Object.fromEntries(S.FEEDBACK_KINDS.map((k) => [k,
    feedback.filter((f) => (cid === undefined || f.campus_id === cid) && f.month === m && f.kind === k).reduce((a, f) => a + f.n, 0)]));
  return {
    months: monthList, threshold: S.DEFAULT_ANONYMITY_THRESHOLD,
    rows: [
      ...campuses.map((c) => ({ campusId: c.id, campus: c.name, cells: monthList.map((m) => ({ month: m, ...cell(responses.filter((r) => r.campus_id === c.id && r.month === m)), feedback: fb(c.id, m) })) })),
      { campusId: null, campus: null, cells: monthList.map((m) => ({ month: m, ...cell(responses.filter((r) => r.month === m)), feedback: fb(undefined, m) })) },
    ],
  };
}

// ------------------------------------------------------------------ complaints, suggestions, compliments

export async function submitFeedback(db: Db, p: Principal, input: z.infer<typeof S.FeedbackInput>, today: string, now: Date) {
  let campusId = input.campusId;
  if (input.groupId) {
    const g = await maybeOne(db, `SELECT campus_id FROM groups WHERE id = $1`, [input.groupId]);
    if (!g) throw notFound('Group');
    campusId = g.campus_id;
  }
  const n = await nextCounter(db, p.orgId, 'feedback');
  const number = `F-${String(n).padStart(6, '0')}`;
  const role = p.roles.includes('student') ? 'student' : p.roles.includes('guardian') ? 'guardian' : 'staff';
  const f = await one<{ id: string }>(db,
    `INSERT INTO feedback_items (org_id, number, kind, category, campus_id, group_id, subject, body, submitted_by, submitter_role, severity, submitted_on, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13) RETURNING id`,
    [p.orgId, number, input.kind, input.category, campusId, input.groupId, input.subject, input.body, input.anonymous ? null : p.userId, role,
      input.kind === 'complaint' && input.category === 'safety' ? 'high' : input.kind === 'complaint' ? 'medium' : 'low', today, now]);
  // Managers get the number and kind only; the text stays in the app.
  await enqueue(db, p.orgId, 'feedback_received', `feedback_received:${f.id}`, { title: number, reason: input.kind });
  return { id: f.id, number };
}

const FB_ROW = `f.id, f.number, f.kind, f.category, f.campus_id AS "campusId", c.name AS "campusName", f.group_id AS "groupId", g.name AS "groupName",
  f.subject, f.body, f.status, f.severity, f.owner_user_id AS "ownerUserId", ou.full_name AS "ownerName", f.submitter_role AS "submitterRole",
  (f.submitted_by IS NULL) AS anonymous, to_char(f.submitted_on, 'YYYY-MM-DD') AS "submittedOn", f.resolved_at AS "resolvedAt",
  (SELECT count(*)::int FROM tasks t WHERE t.source->>'kind' = 'feedback' AND t.source->>'id' = f.id::text) AS actions,
  (SELECT count(*)::int FROM tasks t WHERE t.source->>'kind' = 'feedback' AND t.source->>'id' = f.id::text AND t.status <> 'done') AS "openActions"`;
const FB_FROM = `feedback_items f LEFT JOIN campuses c ON c.id = f.campus_id LEFT JOIN groups g ON g.id = f.group_id LEFT JOIN users ou ON ou.id = f.owner_user_id`;

export async function listFeedback(db: Db, q: { status?: string; kind?: string; campusId?: string }) {
  return many(db,
    `SELECT ${FB_ROW} FROM ${FB_FROM} WHERE ($1::text IS NULL OR f.status = $1) AND ($2::text IS NULL OR f.kind = $2) AND ($3::uuid IS NULL OR f.campus_id = $3)
     ORDER BY CASE f.status WHEN 'new' THEN 0 WHEN 'in_review' THEN 1 WHEN 'action_planned' THEN 2 ELSE 3 END, CASE f.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, f.created_at DESC
     LIMIT 500`, [q.status ?? null, q.kind ?? null, q.campusId ?? null]);
}

export async function getFeedback(db: Db, id: string) {
  const f = await maybeOne(db, `SELECT ${FB_ROW}, su.full_name AS "submitterName" FROM ${FB_FROM} LEFT JOIN users su ON su.id = f.submitted_by WHERE f.id = $1`, [id]);
  if (!f) throw notFound('Feedback');
  const events = await many(db,
    `SELECT e.id, e.kind, e.body, e.created_at AS "createdAt", u.full_name AS actor FROM feedback_events e LEFT JOIN users u ON u.id = e.actor_id
     WHERE e.feedback_id = $1 ORDER BY e.created_at, e.id`, [id]);
  const actions = await many(db,
    `SELECT t.id, t.number, t.title, t.status, au.full_name AS assignee, to_char(t.due_on, 'YYYY-MM-DD') AS "dueOn" FROM tasks t LEFT JOIN users au ON au.id = t.assignee_user_id
     WHERE t.source->>'kind' = 'feedback' AND t.source->>'id' = $1 ORDER BY t.number`, [id]);
  return { ...f, events, actionList: actions };
}

async function fbEvent(db: Db, p: Principal, id: string, kind: string, body: string, now: Date) {
  await db.query(`INSERT INTO feedback_events (org_id, feedback_id, kind, body, actor_id, created_at) VALUES ($1,$2,$3,$4,$5,$6)`, [p.orgId, id, kind, body, p.userId, now]);
}

export async function updateFeedback(db: Db, p: Principal, id: string, u: z.infer<typeof S.FeedbackUpdate>, now: Date) {
  const f = await maybeOne(db, `SELECT * FROM feedback_items WHERE id = $1 FOR UPDATE`, [id]);
  if (!f) throw notFound('Feedback');
  if (u.reply && !f.submitted_by) throw badRequest('anonymous', 'Anonymous submissions cannot receive a reply');
  if (u.ownerUserId && !(await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role IN ('org_admin','manager')`, [u.ownerUserId]))) {
    throw badRequest('not_manager', 'The owner must be an administrator or manager');
  }
  if (u.status && u.status !== f.status) {
    if (['resolved', 'rejected'].includes(u.status) && !(u.reply || u.note)) throw badRequest('reason_required', 'Add a note or a reply when closing');
    await db.query(`UPDATE feedback_items SET status = $2, resolved_at = CASE WHEN $2 IN ('resolved','rejected') THEN $3::timestamptz ELSE NULL END WHERE id = $1`, [id, u.status, now]);
    await fbEvent(db, p, id, 'status', `${f.status}>${u.status}`, now);
  }
  if (u.ownerUserId !== undefined && u.ownerUserId !== f.owner_user_id) {
    await db.query(`UPDATE feedback_items SET owner_user_id = $2 WHERE id = $1`, [id, u.ownerUserId]);
    const name = u.ownerUserId ? (await one(db, `SELECT full_name FROM users WHERE id = $1`, [u.ownerUserId])).full_name : '';
    await fbEvent(db, p, id, 'owner', name, now);
  }
  if (u.severity && u.severity !== f.severity) await db.query(`UPDATE feedback_items SET severity = $2 WHERE id = $1`, [id, u.severity]);
  if (u.note) await fbEvent(db, p, id, 'note', u.note, now);
  if (u.reply) await fbEvent(db, p, id, 'reply', u.reply, now);
  await db.query(`UPDATE feedback_items SET updated_at = $2 WHERE id = $1`, [id, now]);
  if (f.submitted_by && ((u.status && u.status !== f.status) || u.reply)) {
    await enqueue(db, p.orgId, 'feedback_update', `feedback_update:${id}:${now.getTime()}`, { recipientUserId: f.submitted_by, title: f.number });
  }
  return { ok: true };
}

/** What a person submitted under their name, with replies and status (internal notes stay internal). */
export async function myFeedback(db: Db, p: Principal) {
  const items = await many(db,
    `SELECT f.id, f.number, f.kind, f.category, f.subject, f.status, to_char(f.submitted_on, 'YYYY-MM-DD') AS "submittedOn" FROM feedback_items f
     WHERE f.submitted_by = $1 ORDER BY f.created_at DESC LIMIT 100`, [p.userId]);
  const replies = await many(db,
    `SELECT e.feedback_id, e.body, e.created_at AS "createdAt" FROM feedback_events e JOIN feedback_items f ON f.id = e.feedback_id
     WHERE f.submitted_by = $1 AND e.kind = 'reply' ORDER BY e.created_at`, [p.userId]);
  return items.map((i) => ({ ...i, replies: replies.filter((r) => r.feedback_id === i.id).map(({ feedback_id: _f, ...r }) => r) }));
}

export async function addAction(db: Db, p: Principal, source: { kind: 'feedback' | 'survey'; id: string }, input: z.infer<typeof S.QualityActionInput>, now: Date) {
  const src = source.kind === 'feedback'
    ? await maybeOne(db, `SELECT number AS label, status FROM feedback_items WHERE id = $1 FOR UPDATE`, [source.id])
    : await maybeOne(db, `SELECT title AS label, status FROM surveys WHERE id = $1`, [source.id]);
  if (!src) throw notFound(source.kind === 'feedback' ? 'Feedback' : 'Survey');
  if (!hasPermission(p, 'tasks.manage')) throw forbidden();
  const t = await createTask(db, p, {
    title: input.title, description: input.description, assigneeUserId: input.assigneeUserId, priority: 'normal', dueOn: input.dueOn,
    objectiveId: null, recurrence: null, checklist: [],
  }, now, { kind: source.kind, id: source.id, label: src.label });
  if (source.kind === 'feedback') {
    await fbEvent(db, p, source.id, 'action', `${t.number} ${input.title}`, now);
    if (['new', 'in_review'].includes(src.status)) {
      await db.query(`UPDATE feedback_items SET status = 'action_planned', updated_at = $2 WHERE id = $1`, [source.id, now]);
      await fbEvent(db, p, source.id, 'status', `${src.status}>action_planned`, now);
    }
  }
  return t;
}

/** Every corrective action with its source, for the action tracker. */
export async function listActions(db: Db, today: string) {
  return many(db,
    `SELECT t.id, t.number, t.title, t.status, t.source, au.full_name AS assignee, to_char(t.due_on, 'YYYY-MM-DD') AS "dueOn",
            (t.status <> 'done' AND t.due_on < $1::date) AS overdue, t.completed_at AS "completedAt"
     FROM tasks t LEFT JOIN users au ON au.id = t.assignee_user_id WHERE t.source IS NOT NULL
     ORDER BY (t.status = 'done'), t.due_on NULLS LAST, t.number`, [today]);
}

export async function qualityOptions(db: Db) {
  return {
    campuses: await many(db, `SELECT id, name FROM campuses ORDER BY name`),
    groups: await many(db, `SELECT id, name, campus_id AS "campusId" FROM groups ORDER BY name`),
    managers: await many(db, `SELECT DISTINCT u.id, u.full_name AS name FROM memberships m JOIN users u ON u.id = m.user_id
                              WHERE m.status = 'active' AND m.role IN ('org_admin','manager') ORDER BY 2`),
    staff: await many(db, `SELECT DISTINCT u.id, u.full_name AS name FROM memberships m JOIN users u ON u.id = m.user_id
                           WHERE m.status = 'active' AND m.role NOT IN ('guardian','student') ORDER BY 2`),
    endOfCourseQuestions: END_OF_COURSE_QUESTIONS,
  };
}

/** Groups a person can name in feedback: their own (student, guardian's children, teacher) or all for staff. */
export async function feedbackOptions(db: Db, p: Principal) {
  const groups = await many(db,
    `SELECT DISTINCT g.id, g.name, g.campus_id AS "campusId" FROM groups g
     WHERE $2::boolean OR EXISTS (SELECT 1 FROM enrollments e JOIN students st ON st.id = e.student_id
       LEFT JOIN guardian_links gl ON gl.student_id = st.id AND gl.status <> 'revoked'
       WHERE e.group_id = g.id AND (st.user_id = $1 OR gl.guardian_user_id = $1))
     ORDER BY g.name`, [p.userId, !p.roles.every((r) => r === 'guardian' || r === 'student')]);
  return { campuses: await many(db, `SELECT id, name FROM campuses ORDER BY name`), groups };
}

// ------------------------------------------------------------------ worker

/** Daily per school: open scheduled surveys, close finished ones (scheduling periodic repeats), start end-of-course surveys. */
export async function runQualityScan(database: Database, now: Date) {
  const today = localDateIn(now, TZ);
  const orgs = await database.withUser(null, (db) => many<{ id: string }>(db, `SELECT * FROM orgs_due_quality_scan($1)`, [today]));
  let opened = 0;
  for (const o of orgs) {
    await database.withTenant({ orgId: o.id, userId: null }, async (db) => {
      const org = await one(db, `UPDATE organizations SET quality_scanned_on = $2 WHERE id = $1 RETURNING quality_settings`, [o.id, today]);
      const closing = await many(db, `UPDATE surveys SET status = 'closed' WHERE status = 'open' AND closes_on < $1::date RETURNING id`, [today]);
      for (const s of closing) await repeatIfPeriodic(db, s.id);
      const due = await many(db, `SELECT id FROM surveys WHERE status = 'scheduled' AND opens_on <= $1::date AND closes_on >= $1::date`, [today]);
      for (const s of due) { await openSurvey(db, o.id, s.id); opened++; }
      await db.query(`UPDATE surveys SET status = 'closed' WHERE status = 'scheduled' AND closes_on < $1::date`, [today]);
      const settings = org.quality_settings as { autoEndOfCourse?: boolean; endOfCourseDays?: number };
      if (settings.autoEndOfCourse === false) return;
      const days = settings.endOfCourseDays ?? 7;
      // Groups whose last scheduled class falls within the coming days and that have no end-of-course survey yet.
      const ending = await many(db,
        `SELECT o.group_id, g.name, g.campus_id, to_char(max(o.local_date), 'YYYY-MM-DD') AS last_day FROM occurrences o JOIN groups g ON g.id = o.group_id
         WHERE o.status <> 'cancelled' GROUP BY o.group_id, g.name, g.campus_id
         HAVING max(o.local_date) BETWEEN $1::date AND $1::date + $2::int
            AND NOT EXISTS (SELECT 1 FROM surveys s WHERE s.group_id = o.group_id AND s.kind = 'end_of_course' AND s.status <> 'cancelled')`, [today, days]);
      for (const g of ending) {
        const scope = await scopeOf(db, { campusId: g.campus_id, groupId: g.group_id });
        const s = await one(db,
          `INSERT INTO surveys (org_id, title, kind, audience, campus_id, group_id, teacher_id, opens_on, closes_on, min_responses, questions, created_at)
           VALUES ($1, $2, 'end_of_course', 'learners', $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [o.id, `Vlerësimi i kursit: ${g.name}`, scope.campusId, g.group_id, scope.teacherId, today, addDays(g.last_day, 7), S.DEFAULT_ANONYMITY_THRESHOLD,
            JSON.stringify(END_OF_COURSE_QUESTIONS), now]);
        await openSurvey(db, o.id, s.id);
        opened++;
      }
    });
  }
  return opened;
}
