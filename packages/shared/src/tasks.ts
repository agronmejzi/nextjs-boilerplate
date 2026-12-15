/** Staff task management (requirement 43): tasks, board columns, recurrence, objectives and weekly reports. */
import { patchOf } from './zod-compat';
import { z } from 'zod';
import { addMonthsIso } from './certificates';

export const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'done'] as const;
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const Recurrence = z.object({ freq: z.enum(['daily', 'weekly', 'monthly']), interval: z.number().int().min(1).max(12) });
export type RecurrenceT = z.infer<typeof Recurrence>;

/** Next due date of a recurring task: from the previous due date, so a late completion does not drift the schedule. */
export function nextDue(prevDue: string, r: RecurrenceT, today: string): string {
  const step = (d: string) => r.freq === 'monthly' ? addMonthsIso(d, r.interval)
    : new Date(Date.parse(`${d}T00:00:00Z`) + (r.freq === 'weekly' ? 7 : 1) * r.interval * 86400000).toISOString().slice(0, 10);
  let next = step(prevDue);
  // Skip occurrences already in the past (e.g. after a long absence), but never more than a year of them.
  for (let i = 0; i < 400 && next < today; i++) next = step(next);
  return next;
}

export const TaskInput = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).default(''),
  assigneeUserId: z.string().uuid().nullable().default(null),
  priority: z.enum(TASK_PRIORITIES).default('normal'),
  dueOn: day.nullable().default(null),
  objectiveId: z.string().uuid().nullable().default(null),
  recurrence: Recurrence.nullable().default(null),
  checklist: z.array(z.object({ text: z.string().trim().min(1).max(200), done: z.boolean().default(false) })).max(30).default([]),
});
export type TaskInputT = z.infer<typeof TaskInput>;
export const TaskPatch = patchOf(TaskInput).extend({
  status: z.enum(TASK_STATUSES).optional(),
  /** Manual progress 0-100 when the task has no checklist. */
  progress: z.number().int().min(0).max(100).optional(),
});
export const TaskCommentInput = z.object({ body: z.string().trim().min(1).max(4000) });
export const TaskFileInput = z.object({ filename: z.string().trim().min(1).max(200), contentType: z.string().max(100), dataBase64: z.string().min(1) });
export const ObjectiveInput = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
  ownerUserId: z.string().uuid().nullable().default(null),
  dueOn: day.nullable().default(null),
  status: z.enum(['active', 'achieved', 'dropped']).default('active'),
});

/** Progress of a task: its checklist if it has one, otherwise the manual value (done = 100). */
export function taskProgress(t: { status: TaskStatus; progress: number; checklist: { done: boolean }[] }): number {
  if (t.status === 'done') return 100;
  if (t.checklist.length) return Math.round((t.checklist.filter((c) => c.done).length / t.checklist.length) * 100);
  return t.progress;
}

export interface TaskRow {
  id: string; number: string; title: string; description: string; status: TaskStatus; priority: (typeof TASK_PRIORITIES)[number];
  assigneeUserId: string | null; assigneeName: string | null; createdByName: string; dueOn: string | null; overdue: boolean;
  objectiveId: string | null; objectiveTitle: string | null; recurrence: RecurrenceT | null; checklist: { text: string; done: boolean }[];
  progress: number; comments: number; files: number; completedAt: string | null; updatedAt: string;
  /** Set for corrective actions from quality assurance (requirement 44). */
  source: { kind: 'feedback' | 'survey'; id: string; label: string } | null;
}
