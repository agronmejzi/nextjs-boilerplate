/**
 * Quality assurance (requirement 44): surveys (periodic, end-of-course, instructor, facility), complaints and
 * suggestions with action tracking, anonymity through aggregation thresholds, and branch trends.
 */
import { z } from 'zod';

export const SURVEY_KINDS = ['periodic', 'end_of_course', 'instructor', 'facility', 'custom'] as const;
/** learners: the student's own account, or their guardians when the student has none. */
export const SURVEY_AUDIENCES = ['learners', 'guardians', 'staff'] as const;
export const QUESTION_TYPES = ['rating', 'nps', 'choice', 'text'] as const;
export const QUESTION_TOPICS = ['course', 'instructor', 'facility', 'general'] as const;
export const FEEDBACK_KINDS = ['complaint', 'suggestion', 'compliment'] as const;
export const FEEDBACK_CATEGORIES = ['instruction', 'facility', 'administration', 'safety', 'communication', 'other'] as const;
export const FEEDBACK_STATUSES = ['new', 'in_review', 'action_planned', 'resolved', 'rejected'] as const;
/** Smallest group whose answers are ever shown; schools can raise it per survey, never lower it. */
export const MIN_ANONYMITY_THRESHOLD = 3;
export const DEFAULT_ANONYMITY_THRESHOLD = 5;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const SurveyQuestion = z.object({
  id: z.string().regex(/^[a-z0-9_]{1,20}$/),
  type: z.enum(QUESTION_TYPES),
  text: z.string().trim().min(3).max(300),
  topic: z.enum(QUESTION_TOPICS).default('general'),
  options: z.array(z.string().trim().min(1).max(100)).max(10).default([]),
  required: z.boolean().default(true),
}).refine((q) => q.type !== 'choice' || q.options.length >= 2, { message: 'A choice question needs at least two options', path: ['options'] });
export type SurveyQuestionT = z.infer<typeof SurveyQuestion>;

export const SurveyInput = z.object({
  title: z.string().trim().min(3).max(200),
  kind: z.enum(SURVEY_KINDS),
  audience: z.enum(SURVEY_AUDIENCES),
  campusId: z.string().uuid().nullable().default(null),
  groupId: z.string().uuid().nullable().default(null),
  opensOn: day,
  closesOn: day,
  minResponses: z.number().int().min(MIN_ANONYMITY_THRESHOLD).max(50).default(DEFAULT_ANONYMITY_THRESHOLD),
  repeatEveryMonths: z.number().int().min(1).max(12).nullable().default(null),
  questions: z.array(SurveyQuestion).min(1).max(30),
}).refine((s) => s.closesOn >= s.opensOn, { message: 'The survey closes before it opens', path: ['closesOn'] })
  .refine((s) => new Set(s.questions.map((q) => q.id)).size === s.questions.length, { message: 'Question ids must be unique', path: ['questions'] });
export type SurveyInputT = z.infer<typeof SurveyInput>;

export const SurveyAnswerInput = z.object({ answers: z.record(z.string(), z.union([z.number(), z.string().max(2000)])) });

/** Checks answers against the questions; returns the cleaned answers or a list of problems. */
export function validateAnswers(questions: SurveyQuestionT[], answers: Record<string, number | string>): { ok: true; answers: Record<string, number | string> } | { ok: false; errors: string[] } {
  const out: Record<string, number | string> = {};
  const errors: string[] = [];
  for (const q of questions) {
    const v = answers[q.id];
    if (v === undefined || v === '') { if (q.required) errors.push(`${q.id}: required`); continue; }
    if (q.type === 'rating' && !(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 5)) errors.push(`${q.id}: 1-5`);
    else if (q.type === 'nps' && !(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10)) errors.push(`${q.id}: 0-10`);
    else if (q.type === 'choice' && !q.options.includes(String(v))) errors.push(`${q.id}: option`);
    else if (q.type === 'text' && typeof v !== 'string') errors.push(`${q.id}: text`);
    else out[q.id] = q.type === 'text' ? String(v).trim().slice(0, 2000) : v;
  }
  return errors.length ? { ok: false, errors } : { ok: true, answers: out };
}

export type QuestionResult =
  | { id: string; type: 'rating'; n: number; average: number; distribution: number[] }
  | { id: string; type: 'nps'; n: number; average: number; nps: number; promoters: number; passives: number; detractors: number }
  | { id: string; type: 'choice'; n: number; counts: Record<string, number> }
  | { id: string; type: 'text'; n: number; comments: string[] };

/**
 * Aggregates one question. Returns null when fewer than `threshold` people answered it, so small groups never see
 * individual answers. Comments are returned in a stable but meaningless order (sorted), never in submission order.
 */
export function aggregateQuestion(q: SurveyQuestionT, values: (number | string)[], threshold: number): QuestionResult | null {
  const vals = values.filter((v) => v !== undefined && v !== null && v !== '');
  if (vals.length < Math.max(threshold, MIN_ANONYMITY_THRESHOLD)) return null;
  const n = vals.length;
  const avg = (xs: number[]) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100;
  if (q.type === 'rating') {
    const xs = vals.map(Number);
    return { id: q.id, type: 'rating', n, average: avg(xs), distribution: [1, 2, 3, 4, 5].map((k) => xs.filter((x) => x === k).length) };
  }
  if (q.type === 'nps') {
    const xs = vals.map(Number);
    const promoters = xs.filter((x) => x >= 9).length, detractors = xs.filter((x) => x <= 6).length;
    return { id: q.id, type: 'nps', n, average: avg(xs), nps: Math.round(((promoters - detractors) / n) * 100), promoters, passives: n - promoters - detractors, detractors };
  }
  if (q.type === 'choice') {
    const counts: Record<string, number> = Object.fromEntries(q.options.map((o) => [o, 0]));
    for (const v of vals) counts[String(v)] = (counts[String(v)] ?? 0) + 1;
    return { id: q.id, type: 'choice', n, counts };
  }
  return { id: q.id, type: 'text', n, comments: vals.map(String).sort((a, b) => a.localeCompare(b)) };
}

/** A satisfaction score 0-100 from rating questions (1-5), used for trends across branches. */
export const ratingToScore = (r: number) => Math.round(((r - 1) / 4) * 100);

/** Built-in end-of-course questionnaire (in the school's language). */
export const END_OF_COURSE_QUESTIONS: SurveyQuestionT[] = [
  { id: 'overall', type: 'rating', topic: 'course', text: 'Sa i kënaqur jeni me kursin në përgjithësi?', options: [], required: true },
  { id: 'instructor', type: 'rating', topic: 'instructor', text: 'Si e vlerësoni mësimdhënësin?', options: [], required: true },
  { id: 'clarity', type: 'rating', topic: 'instructor', text: 'Sa qartë u shpjeguan temat?', options: [], required: true },
  { id: 'facility', type: 'rating', topic: 'facility', text: 'Si e vlerësoni sallën dhe pajisjet?', options: [], required: true },
  { id: 'recommend', type: 'nps', topic: 'general', text: 'Sa gjasa ka ta rekomandoni shkollën tonë te një mik (0-10)?', options: [], required: true },
  { id: 'best', type: 'text', topic: 'course', text: 'Çfarë ju pëlqeu më shumë?', options: [], required: false },
  { id: 'improve', type: 'text', topic: 'general', text: 'Çfarë duhet të përmirësojmë?', options: [], required: false },
];

export const FeedbackInput = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  category: z.enum(FEEDBACK_CATEGORIES),
  campusId: z.string().uuid().nullable().default(null),
  groupId: z.string().uuid().nullable().default(null),
  subject: z.string().trim().min(3).max(200),
  body: z.string().trim().min(10).max(4000),
  anonymous: z.boolean().default(false),
});
export const FeedbackUpdate = z.object({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  ownerUserId: z.string().uuid().nullable().optional(),
  severity: z.enum(['low', 'medium', 'high']).optional(),
  /** Internal note (staff only). */
  note: z.string().trim().max(2000).optional(),
  /** Reply shown to the submitter (named submissions only). */
  reply: z.string().trim().max(2000).optional(),
});
export const QualityActionInput = z.object({
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(2000).default(''),
  assigneeUserId: z.string().uuid(),
  dueOn: day,
});
