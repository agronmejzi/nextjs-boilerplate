/** Read-only assistant (requirement 11): request schema and the shape of each answer. */
import { z } from 'zod';

export const AssistantQuestionInput = z.object({
  question: z.string().trim().min(3).max(500),
});
export type AssistantQuestionInput = z.infer<typeof AssistantQuestionInput>;

export const ASSISTANT_TOOLS = [
  'monthly_collections', 'overdue_debts', 'enrollment_trend', 'cancellations', 'room_availability', 'repeated_absences',
  // HR (requirement 33)
  'leave_balances', 'upcoming_absences', 'expiring_contracts', 'staff_overtime', 'teaching_costs', 'coverage', 'leave_impact',
] as const;
export type AssistantTool = (typeof ASSISTANT_TOOLS)[number];

export type ColumnType = 'text' | 'int' | 'money' | 'date' | 'month' | 'time';

/** One scoped query the assistant ran, with everything needed to check it. */
export interface AssistantResult {
  tool: AssistantTool;
  input: Record<string, unknown>;
  /** Period the figures cover (inclusive local dates), or the "as of" date. */
  range: { from: string | null; to: string };
  /** How the figures were calculated, in plain words. */
  method: { sq: string; en: string };
  columns: { key: string; label: { sq: string; en: string }; type: ColumnType }[];
  rows: Record<string, string | number | null>[];
  /** The records behind the figures (first 50) with a link to each list. */
  sources: { type: string; id: string; label: string; link: string }[];
  sourceCount: number;
  totals?: Record<string, number>;
  /** Set when the person may not read this data: nothing else is returned. */
  unavailable?: 'no_permission';
}

export interface AssistantAnswer {
  id: string;
  question: string;
  provider: 'rules' | 'claude';
  answer: string;
  results: AssistantResult[];
  /** The question was not understood or lacks details; examples the person can try. */
  needsDetails?: boolean;
  createdAt: string;
}
