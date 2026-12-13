/**
 * Staff tasks (requirement 43). Every staff member sees the tasks assigned to them or created by them; people with
 * tasks.manage see and assign everyone's. Tasks can belong to an objective, carry a checklist (progress follows it),
 * comments and files, and repeat: completing a recurring task creates the next one, due one step after the previous
 * due date. The worker reminds assignees of overdue tasks (at most every 3 days per task) and writes an automatic
 * weekly report for the previous ISO week, which managers get in-app on the first tick of the new week.
 */
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import * as S from '@edu/shared';
import { nextDue, taskProgress, type TaskRow, type TaskStatus } from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, type ObjectStorage } from '../storage';
import { audit, enqueue, nextCounter } from './audit';
import { localDateIn } from './staff-attendance';

const CAMPUS_TZ = 'Europe/Belgrade';

type TaskInputT = z.infer<typeof S.TaskInput>;
type TaskPatchT = z.infer<typeof S.TaskPatch>;

const manages = (p: Principal) => hasPermission(p, 'tasks.manage');

const ROW = `t.id, t.number, t.title, t.description, t.status, t.priority, t.assignee_user_id AS "assigneeUserId", au.full_name AS "assigneeName",
  cu.full_name AS "createdByName", t.created_by AS "createdBy", to_char(t.due_on, 'YYYY-MM-DD') AS "dueOn",
  (t.status <> 'done' AND t.due_on < $1::date) AS overdue, t.objective_id AS "objectiveId", o.title AS "objectiveTitle",
  t.recurrence, t.checklist, t.progress, t.position, t.source, t.completed_at AS "completedAt", t.updated_at AS "updatedAt",
  (SELECT count(*)::int FROM task_comments c WHERE c.task_id = t.id AND c.kind = 'comment') AS comments,
  (SELECT count(*)::int FROM task_files f WHERE f.task_id = t.id) AS files`;
const FROM = `tasks t JOIN users cu ON cu.id = t.created_by LEFT JOIN users au ON au.id = t.assignee_user_id LEFT JOIN objectives o ON o.id = t.objective_id`;

type Raw = TaskRow & { createdBy: string; position: number };
const shape = (r: Raw): TaskRow & { createdBy: string } => {
  const { position: _pos, ...rest } = r;
  return { ...rest, progress: taskProgress(r) };
};

export async function listTasks(db: Db, p: Principal, today: string, q: { scope?: 'mine' | 'all'; status?: TaskStatus; assigneeUserId?: string; objectiveId?: string; q?: string }) {
  const all = q.scope === 'all' && manages(p);
  const rows = await many<Raw>(db,
    `SELECT ${ROW} FROM ${FROM}
     WHERE ($2::boolean OR t.assignee_user_id = $3 OR t.created_by = $3)
       AND ($4::text IS NULL OR t.status = $4) AND ($5::uuid IS NULL OR t.assignee_user_id = $5) AND ($6::uuid IS NULL OR t.objective_id = $6)
       AND ($7::text IS NULL OR t.title ILIKE '%' || $7 || '%' OR t.number ILIKE '%' || $7 || '%')
       AND (t.status <> 'done' OR t.completed_at > $1::date - 60)
     ORDER BY t.position, CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.due_on NULLS LAST, t.number
     LIMIT 1000`,
    [today, all, p.userId, q.status ?? null, q.assigneeUserId ?? null, q.objectiveId ?? null, q.q ?? null]);
  return rows.map(shape);
}

async function load(db: Db, p: Principal, id: string, today: string, lock = false) {
  const t = await maybeOne<Raw>(db, `SELECT ${ROW} FROM ${FROM} WHERE t.id = $2 ${lock ? 'FOR UPDATE OF t' : ''}`, [today, id]);
  if (!t) throw notFound('Task');
  if (!manages(p) && t.assigneeUserId !== p.userId && t.createdBy !== p.userId) throw notFound('Task');
  return t;
}

export async function getTask(db: Db, p: Principal, id: string, today: string) {
  const t = await load(db, p, id, today);
  const comments = await many(db,
    `SELECT c.id, c.kind, c.body, c.created_at AS "createdAt", u.full_name AS author FROM task_comments c LEFT JOIN users u ON u.id = c.author_id
     WHERE c.task_id = $1 ORDER BY c.created_at, c.id`, [id]);
  const files = await many(db,
    `SELECT f.id, f.filename, f.content_type AS "contentType", f.size_bytes AS size, f.created_at AS "createdAt", u.full_name AS "uploadedBy"
     FROM task_files f LEFT JOIN users u ON u.id = f.uploaded_by WHERE f.task_id = $1 ORDER BY f.created_at`, [id]);
  const canEdit = manages(p) || t.assigneeUserId === p.userId || t.createdBy === p.userId;
  return { ...shape(t), comments, files, canEdit, canReassign: manages(p) };
}

async function checkRefs(db: Db, p: Principal, input: { assigneeUserId?: string | null; objectiveId?: string | null }) {
  if (input.assigneeUserId) {
    if (!manages(p) && input.assigneeUserId !== p.userId) throw forbidden('Only managers can assign tasks to other people');
    const m = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role NOT IN ('guardian','student')`, [input.assigneeUserId]);
    if (!m) throw badRequest('not_staff', 'Tasks can only be assigned to active staff of this school');
  }
  if (input.objectiveId && !(await maybeOne(db, `SELECT 1 FROM objectives WHERE id = $1`, [input.objectiveId]))) throw notFound('Objective');
}

async function log(db: Db, p: Principal, taskId: string, body: string, now: Date, kind: 'comment' | 'event' = 'event') {
  await db.query(`INSERT INTO task_comments (org_id, task_id, kind, body, author_id, created_at) VALUES ($1,$2,$3,$4,$5,$6)`,
    [p.orgId, taskId, kind, body, p.userId, now]);
}

async function notifyAssigned(db: Db, orgId: string, task: { id: string; number: string; title: string }, assignee: string | null, actor: string | null) {
  if (!assignee || assignee === actor) return;
  await enqueue(db, orgId, 'task_assigned', `task_assigned:${task.id}:${assignee}`, { recipientUserId: assignee, title: `${task.number} ${task.title}` });
}

export interface TaskSource { kind: 'feedback' | 'survey'; id: string; label: string }

async function insertTask(db: Db, orgId: string, createdBy: string, input: TaskInputT, now: Date, seriesId: string | null = null, source: TaskSource | null = null) {
  const n = await nextCounter(db, orgId, 'task');
  const number = `T-${String(n).padStart(6, '0')}`;
  const r = await one<{ id: string }>(db,
    `INSERT INTO tasks (org_id, number, title, description, priority, assignee_user_id, created_by, due_on, objective_id, recurrence, series_id, checklist, position, created_at, updated_at, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, extract(epoch from $13::timestamptz), $13, $13, $14) RETURNING id`,
    [orgId, number, input.title, input.description, input.priority, input.assigneeUserId, createdBy, input.dueOn, input.objectiveId,
      input.recurrence ? JSON.stringify(input.recurrence) : null, seriesId, JSON.stringify(input.checklist), now, source ? JSON.stringify(source) : null]);
  if (input.recurrence && !seriesId) await db.query(`UPDATE tasks SET series_id = id WHERE id = $1`, [r.id]);
  return { id: r.id, number };
}

export async function createTask(db: Db, p: Principal, input: TaskInputT, now: Date, source: TaskSource | null = null) {
  // Staff without tasks.manage create tasks for themselves.
  const data = { ...input, assigneeUserId: manages(p) ? input.assigneeUserId : p.userId };
  await checkRefs(db, p, data);
  if (data.recurrence && !data.dueOn) throw badRequest('recurrence_needs_due', 'A recurring task needs a first due date');
  const t = await insertTask(db, p.orgId, p.userId, data, now, null, source);
  await log(db, p, t.id, source ? `source:${source.label}` : 'created', now);
  await notifyAssigned(db, p.orgId, { ...t, title: data.title }, data.assigneeUserId, p.userId);
  await audit(db, p.orgId, p.userId, 'task.created', 'task', t.id, { number: t.number });
  return t;
}

export async function updateTask(db: Db, p: Principal, id: string, patch: TaskPatchT & { position?: number }, today: string, now: Date) {
  const cur = await load(db, p, id, today, true);
  if (patch.assigneeUserId !== undefined && patch.assigneeUserId !== cur.assigneeUserId) {
    if (!manages(p)) throw forbidden('Only managers can reassign tasks');
  }
  await checkRefs(db, p, { assigneeUserId: patch.assigneeUserId !== cur.assigneeUserId ? patch.assigneeUserId : undefined, objectiveId: patch.objectiveId });
  const next = {
    title: patch.title ?? cur.title, description: patch.description ?? cur.description, priority: patch.priority ?? cur.priority,
    assigneeUserId: patch.assigneeUserId !== undefined ? patch.assigneeUserId : cur.assigneeUserId,
    dueOn: patch.dueOn !== undefined ? patch.dueOn : cur.dueOn, objectiveId: patch.objectiveId !== undefined ? patch.objectiveId : cur.objectiveId,
    recurrence: patch.recurrence !== undefined ? patch.recurrence : cur.recurrence, checklist: patch.checklist ?? cur.checklist,
    status: patch.status ?? cur.status, progress: patch.progress ?? cur.progress, position: patch.position ?? cur.position,
  };
  if (next.recurrence && !next.dueOn) throw badRequest('recurrence_needs_due', 'A recurring task needs a due date');
  const reopening = cur.status === 'done' && next.status !== 'done';
  if (reopening && cur.recurrence) {
    const open = await maybeOne(db, `SELECT number FROM tasks WHERE series_id = (SELECT series_id FROM tasks WHERE id = $1) AND status <> 'done'`, [id]);
    if (open) throw conflict('series_open', `The next task of this series (${open.number}) is already open`);
  }
  const completing = cur.status !== 'done' && next.status === 'done';
  await db.query(
    `UPDATE tasks SET title = $2, description = $3, priority = $4, assignee_user_id = $5, due_on = $6, objective_id = $7, recurrence = $8,
       series_id = CASE WHEN $8::jsonb IS NULL THEN NULL ELSE coalesce(series_id, id) END, checklist = $9, status = $10, progress = $11, position = $12,
       completed_at = CASE WHEN $10 = 'done' THEN coalesce(completed_at, $13) ELSE NULL END,
       reminded_on = CASE WHEN $6::date IS DISTINCT FROM due_on THEN NULL ELSE reminded_on END, updated_at = $13
     WHERE id = $1`,
    [id, next.title, next.description, next.priority, next.assigneeUserId, next.dueOn, next.objectiveId,
      next.recurrence ? JSON.stringify(next.recurrence) : null, JSON.stringify(next.checklist), next.status, next.progress, next.position, now]);
  if (next.status !== cur.status) await log(db, p, id, `status:${cur.status}>${next.status}`, now);
  if (next.assigneeUserId !== cur.assigneeUserId) {
    const who = next.assigneeUserId ? (await one(db, `SELECT full_name FROM users WHERE id = $1`, [next.assigneeUserId])).full_name : '';
    await log(db, p, id, `assigned:${who}`, now);
    await notifyAssigned(db, p.orgId, { id, number: cur.number, title: next.title }, next.assigneeUserId, p.userId);
  }
  if (next.dueOn !== cur.dueOn) await log(db, p, id, `due:${next.dueOn ?? ''}`, now);
  let created: { id: string; number: string } | null = null;
  if (completing && next.recurrence && next.dueOn) {
    const due = nextDue(next.dueOn, next.recurrence, today);
    const series = await one(db, `SELECT series_id FROM tasks WHERE id = $1`, [id]);
    created = await insertTask(db, p.orgId, cur.createdBy, {
      title: next.title, description: next.description, assigneeUserId: next.assigneeUserId, priority: next.priority, dueOn: due,
      objectiveId: next.objectiveId, recurrence: next.recurrence, checklist: next.checklist.map((c) => ({ text: c.text, done: false })),
    }, now, series.series_id);
    await log(db, p, created.id, `recurring:${cur.number}`, now);
    await log(db, p, id, `next:${created.number}`, now);
  }
  if (completing) await audit(db, p.orgId, p.userId, 'task.completed', 'task', id, { number: cur.number });
  return { ok: true, next: created };
}

export async function addComment(db: Db, p: Principal, id: string, body: string, today: string, now: Date) {
  const t = await load(db, p, id, today);
  await log(db, p, id, body, now, 'comment');
  await db.query(`UPDATE tasks SET updated_at = $2 WHERE id = $1`, [id, now]);
  // Tell the other side (assignee or creator) that there is a new comment.
  for (const u of new Set([t.assigneeUserId, t.createdBy])) {
    if (u && u !== p.userId) await enqueue(db, p.orgId, 'task_comment', `task_comment:${id}:${now.getTime()}:${u}`, { recipientUserId: u, title: `${t.number} ${t.title}` });
  }
  return { ok: true };
}

export async function addFile(db: Db, p: Principal, storage: ObjectStorage, id: string, doc: z.infer<typeof S.TaskFileInput>, today: string, now: Date) {
  await load(db, p, id, today);
  const data = Buffer.from(doc.dataBase64, 'base64');
  if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) throw badRequest('file_size', 'Files must be between 1 byte and 5 MB');
  if (!ALLOWED_TYPES[doc.contentType]?.(data)) throw badRequest('file_type_mismatch', 'The file content does not match its type. Allowed: JPEG, PNG, PDF.');
  const key = `${p.orgId}/${randomUUID()}`;
  await storage.put(key, data);
  const filename = doc.filename.replace(/[^\p{L}\p{N}._ -]/gu, '_');
  const f = await one(db,
    `INSERT INTO task_files (org_id, task_id, filename, content_type, size_bytes, storage_key, uploaded_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [p.orgId, id, filename, doc.contentType, data.length, key, p.userId, now]);
  await log(db, p, id, `file:${filename}`, now);
  return { id: f.id as string };
}

export async function fileForRead(db: Db, p: Principal, fileId: string, today: string) {
  const f = await maybeOne(db, `SELECT task_id, filename, content_type, storage_key FROM task_files WHERE id = $1`, [fileId]);
  if (!f) throw notFound('File');
  await load(db, p, f.task_id, today);
  return f as { filename: string; content_type: string; storage_key: string };
}

// ------------------------------------------------------------------ objectives

export async function listObjectives(db: Db, today: string) {
  return many(db,
    `SELECT o.id, o.title, o.description, o.owner_user_id AS "ownerUserId", u.full_name AS "ownerName", to_char(o.due_on, 'YYYY-MM-DD') AS "dueOn", o.status,
            count(t.id)::int AS tasks, count(t.id) FILTER (WHERE t.status = 'done')::int AS done,
            count(t.id) FILTER (WHERE t.status <> 'done' AND t.due_on < $1::date)::int AS overdue
     FROM objectives o LEFT JOIN users u ON u.id = o.owner_user_id LEFT JOIN tasks t ON t.objective_id = o.id
     GROUP BY o.id, u.full_name ORDER BY o.status, o.due_on NULLS LAST, o.title`, [today]);
}

export async function saveObjective(db: Db, p: Principal, id: string | null, input: z.infer<typeof S.ObjectiveInput>, now: Date) {
  if (input.ownerUserId && !(await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'`, [input.ownerUserId]))) {
    throw badRequest('not_staff', 'The owner must be active staff of this school');
  }
  if (!id) {
    const r = await one(db,
      `INSERT INTO objectives (org_id, title, description, owner_user_id, due_on, status, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id`,
      [p.orgId, input.title, input.description, input.ownerUserId, input.dueOn, input.status, p.userId, now]);
    return { id: r.id as string };
  }
  const r = await db.query(`UPDATE objectives SET title = $2, description = $3, owner_user_id = $4, due_on = $5, status = $6, updated_at = $7 WHERE id = $1`,
    [id, input.title, input.description, input.ownerUserId, input.dueOn, input.status, now]);
  if (!r.rowCount) throw notFound('Objective');
  return { id };
}

export async function staffList(db: Db) {
  return many(db, `SELECT DISTINCT u.id, u.full_name AS name FROM memberships m JOIN users u ON u.id = m.user_id
                   WHERE m.status = 'active' AND m.role NOT IN ('guardian','student') ORDER BY 2`);
}

// ------------------------------------------------------------------ weekly report and reminders

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** Monday of the ISO week that contains the date. */
export const weekStart = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

export interface WeeklyReport {
  weekStart: string; weekEnd: string;
  totals: { created: number; completed: number; open: number; overdue: number; completedLate: number };
  people: { userId: string | null; name: string; completed: number; open: number; overdue: number }[];
  objectives: { id: string; title: string; done: number; tasks: number }[];
  overdueTasks: { number: string; title: string; assignee: string | null; dueOn: string }[];
}

/** Report for the week [from, from + 7 days), with open/overdue counted as of the end of that week. */
export async function buildReport(db: Db, from: string, tz = CAMPUS_TZ): Promise<WeeklyReport> {
  const to = addDays(from, 7);
  const asOf = to;
  const totals = await one(db,
    `SELECT count(*) FILTER (WHERE (created_at AT TIME ZONE $3)::date >= $1::date AND (created_at AT TIME ZONE $3)::date < $2::date)::int AS created,
            count(*) FILTER (WHERE (completed_at AT TIME ZONE $3)::date >= $1::date AND (completed_at AT TIME ZONE $3)::date < $2::date)::int AS completed,
            count(*) FILTER (WHERE (completed_at AT TIME ZONE $3)::date >= $1::date AND (completed_at AT TIME ZONE $3)::date < $2::date AND (completed_at AT TIME ZONE $3)::date > due_on)::int AS "completedLate",
            count(*) FILTER (WHERE (created_at AT TIME ZONE $3)::date < $2::date AND (completed_at IS NULL OR (completed_at AT TIME ZONE $3)::date >= $2::date))::int AS open,
            count(*) FILTER (WHERE (created_at AT TIME ZONE $3)::date < $2::date AND (completed_at IS NULL OR (completed_at AT TIME ZONE $3)::date >= $2::date) AND due_on < $2::date)::int AS overdue
     FROM tasks`, [from, asOf, tz]);
  const people = await many(db,
    `SELECT t.assignee_user_id AS "userId", coalesce(u.full_name, '-') AS name,
            count(*) FILTER (WHERE (t.completed_at AT TIME ZONE $3)::date >= $1::date AND (t.completed_at AT TIME ZONE $3)::date < $2::date)::int AS completed,
            count(*) FILTER (WHERE (t.created_at AT TIME ZONE $3)::date < $2::date AND (t.completed_at IS NULL OR (t.completed_at AT TIME ZONE $3)::date >= $2::date))::int AS open,
            count(*) FILTER (WHERE (t.created_at AT TIME ZONE $3)::date < $2::date AND (t.completed_at IS NULL OR (t.completed_at AT TIME ZONE $3)::date >= $2::date) AND t.due_on < $2::date)::int AS overdue
     FROM tasks t LEFT JOIN users u ON u.id = t.assignee_user_id GROUP BY 1, 2 ORDER BY overdue DESC, name`, [from, asOf, tz]);
  const objectives = await many(db,
    `SELECT o.id, o.title, count(t.id) FILTER (WHERE t.status = 'done')::int AS done, count(t.id)::int AS tasks
     FROM objectives o LEFT JOIN tasks t ON t.objective_id = o.id WHERE o.status = 'active' GROUP BY o.id ORDER BY o.title`);
  const overdueTasks = await many(db,
    `SELECT t.number, t.title, u.full_name AS assignee, to_char(t.due_on, 'YYYY-MM-DD') AS "dueOn" FROM tasks t LEFT JOIN users u ON u.id = t.assignee_user_id
     WHERE (t.created_at AT TIME ZONE $2)::date < $1::date AND (t.completed_at IS NULL OR (t.completed_at AT TIME ZONE $2)::date >= $1::date) AND t.due_on < $1::date
     ORDER BY t.due_on, t.number LIMIT 50`, [asOf, tz]);
  return {
    weekStart: from, weekEnd: addDays(from, 6), totals, objectives,
    people: people.filter((x) => x.completed || x.open),
    overdueTasks,
  };
}

export async function listReports(db: Db) {
  return many(db, `SELECT to_char(week_start, 'YYYY-MM-DD') AS "weekStart", data FROM task_weekly_reports ORDER BY week_start DESC LIMIT 26`);
}

/** Daily: overdue reminders to assignees (or creators of unassigned tasks), at most every 3 days per task. */
export async function runTaskReminders(database: Database, now: Date) {
  const today = localDateIn(now, CAMPUS_TZ);
  const orgs = await database.withUser(null, (db) => many<{ id: string }>(db, `SELECT * FROM orgs_with_overdue_tasks($1)`, [today]));
  let sent = 0;
  for (const o of orgs) {
    await database.withTenant({ orgId: o.id, userId: null }, async (db) => {
      const due = await many(db,
        `UPDATE tasks SET reminded_on = $1 WHERE status <> 'done' AND due_on < $1::date AND (reminded_on IS NULL OR reminded_on <= $1::date - 3)
         RETURNING id, number, title, coalesce(assignee_user_id, created_by) AS recipient, to_char(due_on, 'DD.MM.YYYY') AS due`, [today]);
      for (const t of due) {
        await enqueue(db, o.id, 'task_overdue', `task_overdue:${t.id}:${today}`, { recipientUserId: t.recipient, title: `${t.number} ${t.title}`, date: t.due });
        sent++;
      }
    });
  }
  return sent;
}

/** Weekly: on the first tick of a new week, store the previous week's report and tell managers. */
export async function runWeeklyTaskReports(database: Database, now: Date) {
  const today = localDateIn(now, CAMPUS_TZ);
  const week = addDays(weekStart(today), -7);
  const orgs = await database.withUser(null, (db) => many<{ id: string }>(db, `SELECT * FROM orgs_due_task_report($1)`, [week]));
  for (const o of orgs) {
    await database.withTenant({ orgId: o.id, userId: null }, async (db) => {
      const data = await buildReport(db, week);
      const r = await db.query(`INSERT INTO task_weekly_reports (org_id, week_start, data, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [o.id, week, JSON.stringify(data), now]);
      if (!r.rowCount) return;
      await enqueue(db, o.id, 'tasks_weekly_report', `tasks_weekly_report:${week}`, {
        title: week, reason: `${data.totals.completed} / ${data.totals.open} / ${data.totals.overdue}`,
      });
    });
  }
  return orgs.length;
}
