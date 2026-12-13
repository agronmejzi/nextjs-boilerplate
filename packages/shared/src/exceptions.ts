/**
 * Teaching exceptions (requirement 23). Detection never changes pay by itself: a flagged record goes to
 * review, and a class that was never started has no time record (none is invented).
 */
import { z } from 'zod';

export const EXCEPTION_KINDS = [
  'late_start', 'missed_start', 'early_finish', 'forgotten_stop', 'overlapping_work', 'overtime',
  'verification_failed', 'outside_window', 'attendance_missing', 'empty_class',
] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

const minutes = (max: number) => z.number().int().min(0).max(max);
export const ExceptionSettingsInput = z.object({
  startWindowBeforeMin: minutes(240),
  lateStartThresholdMin: minutes(120),
  missedStartAfterMin: z.number().int().min(1).max(240),
  earlyFinishThresholdMin: minutes(120),
  overtimeThresholdMin: minutes(240),
  forgottenStopAfterMin: z.number().int().min(5).max(720),
});
export type ExceptionSettingsInput = z.infer<typeof ExceptionSettingsInput>;

export const ExplanationInput = z.object({ body: z.string().trim().min(3).max(2000) });

export const MISSED_OUTCOMES = ['not_taught', 'excused', 'makeup_planned', 'taught_unrecorded'] as const;
export const MissedReviewInput = z.object({
  outcome: z.enum(MISSED_OUTCOMES),
  note: z.string().trim().min(3).max(1000),
});

export interface ExceptionRow {
  occurrenceId: string;
  teachingSessionId: string | null;
  teacherName: string;
  groupName: string;
  localDate: string;
  startsAt: string;
  endsAt: string;
  /** Session state, or 'missed' when the class was never started. */
  state: 'in_progress' | 'paused' | 'ended' | 'missed';
  exceptions: string[];
  approvalStatus: string | null;
  manualReason: string | null;
  explanations: { body: string; at: string; authorName: string }[];
  missedReview: { outcome: string; note: string; reviewerName: string; at: string } | null;
}
