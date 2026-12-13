/**
 * Learning and assessment (requirement 07): input schemas and the pure grading
 * rules shared by the API (authoritative) and the apps (previews only).
 *
 * Grades are stored on the assessment's own scale. To average across different
 * scales, each grade is first expressed as a fraction of its scale (0..1), the
 * fractions are weighted by the assessment weight, and the result is shown both
 * as a percentage and on the school's default scale.
 */
import { z } from 'zod';

const uuid = z.string().uuid();
const decimal = z.number().finite().multipleOf(0.01);

export const ASSESSMENT_KINDS = ['homework', 'project', 'quiz', 'test', 'exam', 'participation'] as const;
export type AssessmentKind = (typeof ASSESSMENT_KINDS)[number];
/** Kinds announced to guardians as a scheduled test; the rest as homework when they take submissions. */
export const TEST_KINDS: readonly AssessmentKind[] = ['quiz', 'test', 'exam'];

export const GradingScaleInput = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['numeric', 'percentage', 'pass_fail']),
  minValue: decimal,
  maxValue: decimal,
  passValue: decimal,
  step: decimal.positive().default(1),
  bands: z.array(z.object({ min: decimal, label: z.string().trim().min(1).max(40) })).max(20).default([]),
  isDefault: z.boolean().default(false),
}).refine((s) => s.maxValue > s.minValue, { message: 'maxValue must be above minValue', path: ['maxValue'] })
  .refine((s) => s.passValue >= s.minValue && s.passValue <= s.maxValue, { message: 'passValue must be within the scale', path: ['passValue'] });
export type GradingScaleInput = z.infer<typeof GradingScaleInput>;

export const LessonInput = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(20_000).default(''),
  occurrenceId: uuid.optional(),
  publish: z.boolean().default(false),
});
export type LessonInput = z.infer<typeof LessonInput>;

export const RubricCriterion = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,20}$/),
  title: z.string().trim().min(1).max(120),
  maxPoints: z.number().int().min(1).max(100),
});

export const AssessmentInput = z.object({
  kind: z.enum(ASSESSMENT_KINDS),
  title: z.string().trim().min(1).max(200),
  instructions: z.string().max(20_000).default(''),
  scaleId: uuid.optional(),
  weight: z.number().int().min(0).max(100).default(1),
  scheduledAt: z.string().datetime().optional(),
  dueAt: z.string().datetime().optional(),
  acceptsSubmissions: z.boolean().default(true),
  allowLate: z.boolean().default(true),
  rubric: z.array(RubricCriterion).min(1).max(12).optional(),
  /** Quiz: questions from the bank, in order, with optional points override. */
  questions: z.array(z.object({ questionId: uuid, points: z.number().int().min(1).max(100).optional() })).max(100).optional(),
  publish: z.boolean().default(false),
}).refine((a) => !a.rubric || new Set(a.rubric.map((c) => c.id)).size === a.rubric.length, { message: 'Rubric criteria need distinct ids', path: ['rubric'] })
  .refine((a) => a.kind === 'quiz' || !a.questions?.length, { message: 'Only quizzes take bank questions', path: ['questions'] });
export type AssessmentInput = z.infer<typeof AssessmentInput>;

/** Editing after creation. Kind, scale, rubric and quiz questions stay fixed once created (grades depend on them). */
export const AssessmentUpdateInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  instructions: z.string().max(20_000).optional(),
  weight: z.number().int().min(0).max(100).optional(),
  scheduledAt: z.string().datetime().nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
  allowLate: z.boolean().optional(),
}).refine((a) => Object.values(a).some((v) => v !== undefined), { message: 'Nothing to change' });
export type AssessmentUpdateInput = z.infer<typeof AssessmentUpdateInput>;

export const QuestionInput = z.object({
  programId: uuid,
  topic: z.string().trim().max(120).default(''),
  kind: z.enum(['single_choice', 'multiple_choice', 'short_text']),
  prompt: z.string().trim().min(1).max(4000),
  options: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
  /** Choice: indexes of correct options. Short text: accepted answers. */
  correct: z.array(z.union([z.number().int().min(0).max(9), z.string().trim().min(1).max(200)])).min(1).max(10),
  points: z.number().int().min(1).max(100).default(1),
}).superRefine((q, ctx) => {
  if (q.kind === 'short_text') {
    if (q.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Short-text questions have no options' });
    if (!q.correct.every((c) => typeof c === 'string')) ctx.addIssue({ code: 'custom', path: ['correct'], message: 'Give accepted answers as text' });
    return;
  }
  if (q.options.length < 2) ctx.addIssue({ code: 'custom', path: ['options'], message: 'At least two options' });
  if (!q.correct.every((c) => typeof c === 'number' && c < q.options.length)) ctx.addIssue({ code: 'custom', path: ['correct'], message: 'Correct answers must point to options' });
  if (q.kind === 'single_choice' && q.correct.length !== 1) ctx.addIssue({ code: 'custom', path: ['correct'], message: 'Exactly one correct option' });
});
export type QuestionInput = z.infer<typeof QuestionInput>;

const FileInput = z.object({
  filename: z.string().trim().min(1).max(200),
  contentType: z.enum(['image/jpeg', 'image/png', 'application/pdf']),
  dataBase64: z.string().min(4).max(7_000_000),
});
export const LearningFileInput = FileInput;
export type LearningFileInput = z.infer<typeof LearningFileInput>;

export const SubmissionInput = z.object({
  body: z.string().max(20_000).default(''),
  /** Quiz answers by question id: option indexes or text. */
  answers: z.record(uuid, z.union([z.array(z.number().int().min(0).max(9)).max(10), z.string().max(500)])).optional(),
  files: z.array(FileInput).max(3).default([]),
});
export type SubmissionInput = z.infer<typeof SubmissionInput>;

const GradeValue = z.object({
  score: decimal.optional(),
  rubricScores: z.record(z.string(), z.number().int().min(0).max(100)).optional(),
  excused: z.boolean().default(false),
  feedback: z.string().max(4000).default(''),
});

export const DraftGradesInput = z.object({
  grades: z.array(GradeValue.extend({ studentId: uuid })).min(1).max(200),
});
export type DraftGradesInput = z.infer<typeof DraftGradesInput>;

export const PublishGradesInput = z.object({
  /** Omit to publish every draft grade of the assessment. */
  studentIds: z.array(uuid).max(200).optional(),
});
export type PublishGradesInput = z.infer<typeof PublishGradesInput>;

export const GradeCorrectionInput = GradeValue.extend({ reason: z.string().trim().min(3).max(500) });
export type GradeCorrectionInput = z.infer<typeof GradeCorrectionInput>;

// ------------------------------------------------------------------ grading rules

export interface Scale { kind: 'numeric' | 'percentage' | 'pass_fail'; minValue: number; maxValue: number; passValue: number; step: number; bands: { min: number; label: string }[] }

export const PASS_FAIL_POINTS_CUT = 0.5;

/** Snap to the scale's step and clamp to its range. */
export function snapToScale(value: number, s: Scale): number {
  const steps = Math.round((value - s.minValue) / s.step);
  const v = s.minValue + steps * s.step;
  return Math.round(Math.min(s.maxValue, Math.max(s.minValue, v)) * 100) / 100;
}

/** A score is valid when it lies on the scale (within range and on a step). */
export function validScore(value: number, s: Scale): boolean {
  return value >= s.minValue && value <= s.maxValue && Math.abs(snapToScale(value, s) - value) < 1e-9;
}

/** 0..1 position of a score on its scale. */
export function fraction(value: number, s: Scale): number {
  return (value - s.minValue) / (s.maxValue - s.minValue);
}

/** Converts earned/max points (rubric or quiz) to a score on the scale. */
export function pointsToScore(earned: number, max: number, s: Scale): number {
  // Pass/fail from points: half the points or more passes (the scale itself has only two values).
  if (s.kind === 'pass_fail') return max > 0 && earned / max >= PASS_FAIL_POINTS_CUT ? s.maxValue : s.minValue;
  return snapToScale(s.minValue + (max > 0 ? earned / max : 0) * (s.maxValue - s.minValue), s);
}

export function passed(value: number, s: Scale): boolean {
  return value >= s.passValue;
}

export function bandLabel(value: number, s: Scale): string | null {
  const sorted = [...s.bands].sort((a, b) => b.min - a.min);
  return sorted.find((b) => value >= b.min)?.label ?? null;
}

/**
 * Weighted average of published, non-excused grades. Returns null when nothing
 * counts yet (never a misleading zero).
 */
export function weightedAverage(items: { value: number; scale: Scale; weight: number }[]): { fraction: number; count: number } | null {
  const counted = items.filter((i) => i.weight > 0);
  const totalWeight = counted.reduce((s, i) => s + i.weight, 0);
  if (!counted.length || totalWeight === 0) return null;
  const f = counted.reduce((s, i) => s + fraction(i.value, i.scale) * i.weight, 0) / totalWeight;
  return { fraction: Math.round(f * 10000) / 10000, count: counted.length };
}

export interface QuizQuestion { id: string; kind: 'single_choice' | 'multiple_choice' | 'short_text'; correct: (number | string)[]; points: number }

/**
 * Automatic marking. Choice questions: all-or-nothing on the exact set.
 * Short text: case- and space-insensitive match against accepted answers;
 * no match is left for the teacher to review rather than marked wrong.
 */
export function autoMark(questions: QuizQuestion[], answers: Record<string, number[] | string>): { earned: number; max: number; needsReview: boolean; perQuestion: Record<string, number | null> } {
  let earned = 0;
  let max = 0;
  let needsReview = false;
  const perQuestion: Record<string, number | null> = {};
  const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const q of questions) {
    max += q.points;
    const a = answers[q.id];
    if (q.kind === 'short_text') {
      if (typeof a === 'string' && a.trim() && q.correct.some((c) => norm(String(c)) === norm(a))) { earned += q.points; perQuestion[q.id] = q.points; }
      else if (typeof a === 'string' && a.trim()) { needsReview = true; perQuestion[q.id] = null; }
      else perQuestion[q.id] = 0;
      continue;
    }
    const given = Array.isArray(a) ? [...new Set(a)].sort() : [];
    const right = [...q.correct as number[]].sort();
    const ok = given.length === right.length && given.every((v, i) => v === right[i]);
    perQuestion[q.id] = ok ? q.points : 0;
    if (ok) earned += q.points;
  }
  return { earned, max, needsReview, perQuestion };
}

/** Built-in scales created for every school on first use (editable afterwards). */
export const DEFAULT_SCALES: (Omit<Scale, 'bands'> & { name: string; bands: { min: number; label: string }[]; isDefault: boolean })[] = [
  {
    name: 'Notat 1–5', kind: 'numeric', minValue: 1, maxValue: 5, passValue: 2, step: 1, isDefault: true,
    bands: [{ min: 5, label: 'Shkëlqyeshëm' }, { min: 4, label: 'Shumë mirë' }, { min: 3, label: 'Mirë' }, { min: 2, label: 'Mjaftueshëm' }, { min: 1, label: 'Pamjaftueshëm' }],
  },
  { name: 'Përqindje 0–100', kind: 'percentage', minValue: 0, maxValue: 100, passValue: 50, step: 1, isDefault: false, bands: [] },
  { name: 'Kaloi / Nuk kaloi', kind: 'pass_fail', minValue: 0, maxValue: 1, passValue: 1, step: 1, isDefault: false, bands: [{ min: 1, label: 'Kaloi' }, { min: 0, label: 'Nuk kaloi' }] },
];

/** Certificate eligibility rule (decision D-025): enough attendance and a passing average. */
export const CERTIFICATE_RULE = { minAttendanceBasisPoints: 8000 } as const;
