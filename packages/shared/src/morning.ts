/** Director's morning report (requirement 46): settings, report shape and suggested actions. */
import { z } from 'zod';

export const MorningReportSettings = z.object({
  enabled: z.boolean(),
  /** Local campus time, HH:MM. */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  roles: z.array(z.enum(['org_admin', 'manager', 'finance'])).min(1),
});
export type MorningReportSettingsT = z.infer<typeof MorningReportSettings>;
export const DEFAULT_MORNING_SETTINGS: MorningReportSettingsT = { enabled: true, time: '08:00', roles: ['org_admin', 'manager'] };

/** Sections are present only when the reader may see them; null means "not for you", never zero. */
export interface MorningReport {
  day: string;
  yesterday: string;
  generatedAt: string;
  money: { receiptsCents: number; reversalsCents: number; expensesCents: number; teachingPayCents: number | null; netCents: number; overdueCents: number; overdueInvoices: number; currency: string } | null;
  students: { active: number; newEnrollments: number; withdrawals: number };
  admissions: { newLeads: number; openLeads: number; followUpsToday: number; applicationsToReview: number } | null;
  today: { classes: number; firstStart: string | null; lastEnd: string | null; cancelled: number; uncovered: number };
  staffing: { onLeave: number; onLeaveNames: string[] | null; openSubstitutions: number } | null;
  pending: { teachingApprovals: number | null; leaveRequests: number | null; hrCases: number | null; feedback: number | null; supportFlags: number | null; overdueTasks: number | null };
  actions: SuggestedAction[];
}

export interface SuggestedAction { key: 'uncovered_classes' | 'approvals' | 'leave_requests' | 'follow_ups' | 'applications' | 'overdue_balances' | 'feedback' | 'support_flags' | 'hr_cases' | 'overdue_tasks'; count: number; link: string; priority: 1 | 2 | 3 }

/** Rule-based suggestions from the report's own numbers, most urgent first. */
export function suggestActions(r: Omit<MorningReport, 'actions'>): SuggestedAction[] {
  const out: SuggestedAction[] = [];
  const add = (key: SuggestedAction['key'], count: number | null | undefined, link: string, priority: SuggestedAction['priority']) => {
    if (count && count > 0) out.push({ key, count, link, priority });
  };
  add('uncovered_classes', r.today.uncovered, '/app/substitutions', 1);
  add('applications', r.admissions?.applicationsToReview, '/app/admissions', 2);
  add('follow_ups', r.admissions?.followUpsToday, '/app/admissions', 2);
  add('leave_requests', r.pending.leaveRequests, '/app/leave', 2);
  add('approvals', r.pending.teachingApprovals, '/app/approvals', 2);
  add('feedback', r.pending.feedback, '/app/quality', 2);
  add('hr_cases', r.pending.hrCases, '/app/hr', 3);
  add('support_flags', r.pending.supportFlags, '/app/student-support', 3);
  add('overdue_tasks', r.pending.overdueTasks, '/app/tasks', 3);
  if (r.money && r.money.overdueInvoices > 0) add('overdue_balances', r.money.overdueInvoices, '/app/finance', 3);
  return out.sort((a, b) => a.priority - b.priority || b.count - a.count);
}
