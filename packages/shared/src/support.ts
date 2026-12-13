/**
 * Student support (requirement 38). Pure signal rules: the API gathers recent facts for a student and asks which
 * supportive follow-ups are worth a look. Signals are prompts for a conversation, never scores: there is no
 * ranking, no combined risk number, nothing is sent to the student or guardian automatically, and every signal
 * carries the records it is based on so staff can check and correct them.
 */
import { z } from 'zod';

export const SUPPORT_SIGNALS = ['repeated_absences', 'declining_results', 'missing_assignments', 'engagement_change'] as const;
export type SupportSignal = (typeof SUPPORT_SIGNALS)[number];

export interface SupportSettings {
  /** Days looked back for absences, missing work and lateness. */
  windowDays: number;
  minAbsences: number;
  /** Drop in average result (percentage points) between the earlier and the latest results. */
  resultDropPoints: number;
  minMissing: number;
  /** Late arrivals plus late submissions in the window, when also at least double the window before. */
  minLate: number;
}
export const DEFAULT_SUPPORT_SETTINGS: SupportSettings = { windowDays: 28, minAbsences: 3, resultDropPoints: 15, minMissing: 2, minLate: 3 };

export interface EvidenceItem { type: 'attendance' | 'grade' | 'assessment' | 'submission'; id: string; date: string; label: string; value?: string }
export interface SupportFacts {
  attendance: { id: string; date: string; status: 'present' | 'late' | 'absent'; label: string }[];
  /** Published, not excused grades as a percentage of the scale. */
  results: { id: string; date: string; percent: number; label: string }[];
  /** Published work past its due date with no submission and no excused grade. */
  missing: { id: string; date: string; label: string }[];
  lateSubmissions: { id: string; date: string; label: string }[];
}
export interface SignalHit { signal: SupportSignal; evidence: EvidenceItem[]; summary: Record<string, number> }

const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Which signals hold on `today`. Items in `excluded` (corrected by staff) are ignored. */
export function evaluateSupport(facts: SupportFacts, today: string, s: SupportSettings = DEFAULT_SUPPORT_SETTINGS, excluded: Set<string> = new Set()): SignalHit[] {
  const from = daysBefore(today, s.windowDays);
  const prevFrom = daysBefore(today, 2 * s.windowDays);
  const keep = <T extends { id: string }>(xs: T[]) => xs.filter((x) => !excluded.has(x.id));
  const att = keep(facts.attendance);
  const hits: SignalHit[] = [];

  const absent = att.filter((a) => a.status === 'absent' && a.date > from && a.date <= today);
  if (absent.length >= s.minAbsences) {
    const recorded = att.filter((a) => a.date > from && a.date <= today).length;
    hits.push({ signal: 'repeated_absences', evidence: absent.map((a) => ({ type: 'attendance', id: a.id, date: a.date, label: a.label, value: 'absent' })), summary: { absences: absent.length, recorded } });
  }

  const results = keep(facts.results).filter((r) => r.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  if (results.length >= 4) {
    const recent = results.slice(-2);
    const earlier = results.slice(-6, -2);
    const drop = avg(earlier.map((r) => r.percent)) - avg(recent.map((r) => r.percent));
    if (drop >= s.resultDropPoints) {
      hits.push({ signal: 'declining_results', evidence: [...earlier, ...recent].map((r) => ({ type: 'grade', id: r.id, date: r.date, label: r.label, value: `${Math.round(r.percent)}%` })),
        summary: { earlier: Math.round(avg(earlier.map((r) => r.percent))), recent: Math.round(avg(recent.map((r) => r.percent))) } });
    }
  }

  const missing = keep(facts.missing).filter((m) => m.date > from && m.date <= today);
  if (missing.length >= s.minMissing) {
    hits.push({ signal: 'missing_assignments', evidence: missing.map((m) => ({ type: 'assessment', id: m.id, date: m.date, label: m.label })), summary: { missing: missing.length } });
  }

  const lateItems = [
    ...att.filter((a) => a.status === 'late').map((a) => ({ type: 'attendance' as const, id: a.id, date: a.date, label: a.label, value: 'late' })),
    ...keep(facts.lateSubmissions).map((l) => ({ type: 'submission' as const, id: l.id, date: l.date, label: l.label, value: 'late' })),
  ];
  const nowLate = lateItems.filter((l) => l.date > from && l.date <= today);
  const before = lateItems.filter((l) => l.date > prevFrom && l.date <= from);
  if (nowLate.length >= s.minLate && nowLate.length >= 2 * before.length) {
    hits.push({ signal: 'engagement_change', evidence: nowLate, summary: { recent: nowLate.length, before: before.length } });
  }
  return hits;
}

// ------------------------------------------------------------------ API contract

export const SupportSettingsInput = z.object({
  windowDays: z.number().int().min(7).max(120),
  minAbsences: z.number().int().min(1).max(30),
  resultDropPoints: z.number().int().min(5).max(80),
  minMissing: z.number().int().min(1).max(30),
  minLate: z.number().int().min(1).max(30),
});
export const SupportCorrectionInput = z.object({
  type: z.enum(['attendance', 'grade', 'assessment', 'submission']),
  recordId: z.string().uuid(),
  reason: z.string().trim().min(3).max(500),
});
export const SupportNoteInput = z.object({
  kind: z.enum(['meeting', 'note', 'follow_up']),
  at: z.string().datetime({ offset: true }),
  participants: z.string().trim().max(300).default(''),
  summary: z.string().trim().min(3).max(4000),
  nextStep: z.string().trim().max(1000).default(''),
  followUpOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  outcome: z.enum(['improving', 'no_change', 'resolved', 'referred']).nullable().default(null),
});
export const SupportFlagUpdate = z.object({
  status: z.enum(['open', 'in_follow_up', 'resolved', 'dismissed']).optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().max(500).optional(),
});

export interface SupportFlagRow {
  id: string; studentId: string; studentName: string; signal: SupportSignal; status: 'open' | 'in_follow_up' | 'resolved' | 'dismissed' | 'cleared';
  summary: Record<string, number>; openedAt: string; updatedAt: string; assignedUserId: string | null; assignedName: string | null;
  nextFollowUp: string | null; signalHolds: boolean;
}
export interface SupportFlagDetail extends SupportFlagRow {
  evidence: EvidenceItem[];
  corrections: { id: string; type: string; recordId: string; reason: string; by: string; at: string }[];
  notes: { id: string; kind: string; at: string; participants: string; summary: string; nextStep: string; followUpOn: string | null; outcome: string | null; by: string }[];
  closedReason: string | null;
}
