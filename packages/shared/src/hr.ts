/**
 * HR records, leave and substitution (requirements 25-28): input schemas and
 * the pure leave arithmetic shared by the API (authoritative) and the apps.
 *
 * Leave is measured in minutes of the person's own contracted schedule, so a
 * day off on a six-hour day costs six hours and a two-hour request costs two
 * hours (scenario C). Days are shown as minutes / the person's day length.
 */
import { z } from 'zod';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const STAFF_TYPES = ['teacher', 'administrator', 'finance', 'technical', 'other'] as const;
export const CONTRACT_TYPES = ['permanent', 'fixed_term', 'part_time', 'contractor'] as const;
export const STAFF_RECORD_KINDS = ['credential', 'evaluation', 'promotion', 'pay_change', 'contract', 'disciplinary', 'other'] as const;
/** Visible only with hr.restricted. */
export const RESTRICTED_RECORD_KINDS: readonly string[] = ['disciplinary'];

/** ISO weekday (1 = Monday) -> contracted minutes. */
export const WorkSchedule = z.partialRecord(z.enum(['1', '2', '3', '4', '5', '6', '7']), z.number().int().min(0).max(24 * 60));
export type WorkSchedule = z.infer<typeof WorkSchedule>;

export const StaffProfileInput = z.object({
  staffType: z.enum(STAFF_TYPES),
  department: z.string().trim().max(80).optional(),
  jobTitle: z.string().trim().max(80).optional(),
  managerUserId: uuid.nullable().optional(),
  campusId: uuid.nullable().optional(),
  employmentStart: isoDate.nullable().optional(),
  employmentEnd: isoDate.nullable().optional(),
  contractType: z.enum(CONTRACT_TYPES).nullable().optional(),
  contractEnd: isoDate.nullable().optional(),
  probationEnd: isoDate.nullable().optional(),
  workSchedule: WorkSchedule.optional(),
  dayMinutes: z.number().int().min(60).max(24 * 60).optional(),
});
export type StaffProfileInput = z.infer<typeof StaffProfileInput>;

export const StaffRecordInput = z.object({
  kind: z.enum(STAFF_RECORD_KINDS),
  title: z.string().trim().min(1).max(200),
  details: z.string().max(5000).default(''),
  effectiveOn: isoDate.optional(),
  validUntil: isoDate.optional(),
});
export type StaffRecordInput = z.infer<typeof StaffRecordInput>;

/** A file attached to an HR record (JPEG, PNG or PDF, at most 5 MB; checked by content). */
export const StaffRecordFileInput = z.object({
  filename: z.string().trim().min(1).max(200),
  contentType: z.enum(['image/jpeg', 'image/png', 'application/pdf']),
  dataBase64: z.string().min(4).max(7_000_000),
});
export type StaffRecordFileInput = z.infer<typeof StaffRecordFileInput>;

export const QualificationsInput = z.object({ programIds: z.array(uuid).max(100) });

/** Built-in leave categories (spec 26). Schools may add their own. */
export const DEFAULT_LEAVE_TYPES = [
  { code: 'annual', sq: 'Pushim vjetor', en: 'Annual leave', paid: true, tracked: true, annualDays: 20, carryoverMaxDays: 5, allowHours: true },
  { code: 'medical', sq: 'Pushim mjekësor', en: 'Medical leave', paid: true, tracked: true, medical: true, requiresDocument: true, annualDays: 20 },
  { code: 'unpaid', sq: 'Pushim pa pagesë', en: 'Unpaid leave', paid: false, approvalLevels: 2 },
  { code: 'maternity', sq: 'Pushim lehonie', en: 'Maternity leave', paid: true, medical: true, approvalLevels: 2 },
  { code: 'paternity', sq: 'Pushim atësie', en: 'Paternity leave', paid: true },
  { code: 'family', sq: 'Arsye familjare', en: 'Family leave', paid: true },
  { code: 'emergency', sq: 'Emergjencë', en: 'Emergency leave', paid: true },
  { code: 'marriage', sq: 'Martesë', en: 'Marriage leave', paid: true },
  { code: 'bereavement', sq: 'Zi familjare', en: 'Bereavement leave', paid: true },
  { code: 'training', sq: 'Trajnim', en: 'Training', paid: true },
  { code: 'compensatory', sq: 'Kompensim orësh', en: 'Compensatory time off', paid: true, allowHours: true },
  { code: 'short_hourly', sq: 'Leje me orë', en: 'Short hourly leave', paid: true, allowHours: true },
] as const;

export const LeaveTypeInput = z.object({
  code: z.string().regex(/^[a-z_]{2,40}$/),
  nameSq: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80),
  paid: z.boolean().default(true),
  tracked: z.boolean().default(false),
  medical: z.boolean().default(false),
  requiresDocument: z.boolean().default(false),
  allowHours: z.boolean().default(false),
  approvalLevels: z.number().int().min(1).max(2).default(1),
  annualDays: z.number().min(0).max(365).optional(),
  carryoverMaxDays: z.number().min(0).max(365).optional(),
});
export type LeaveTypeInput = z.infer<typeof LeaveTypeInput>;

export const LeaveRequestInput = z.object({
  leaveTypeId: uuid,
  startDate: isoDate,
  endDate: isoDate,
  /** Partial day: both times on a single date. */
  startTime: hhmm.optional(),
  endTime: hhmm.optional(),
  reason: z.string().trim().max(2000).optional(),
  document: z.object({ filename: z.string().min(1).max(200), contentType: z.string().min(3).max(100), dataBase64: z.string().min(4) }).optional(),
}).refine((r) => r.endDate >= r.startDate, { message: 'End date is before start date', path: ['endDate'] })
  .refine((r) => (r.startTime == null) === (r.endTime == null), { message: 'Give both start and end time', path: ['endTime'] })
  .refine((r) => r.startTime == null || (r.startDate === r.endDate && r.endTime! > r.startTime), { message: 'Hourly leave is one day with an end after the start', path: ['endTime'] });
export type LeaveRequestInput = z.infer<typeof LeaveRequestInput>;

export const LEAVE_DECISIONS = ['approve', 'decline', 'request_info', 'suggest_dates', 'escalate'] as const;
export const LeaveDecisionInput = z.object({
  action: z.enum(LEAVE_DECISIONS),
  note: z.string().trim().max(1000).optional(),
  suggestedStart: isoDate.optional(),
  suggestedEnd: isoDate.optional(),
}).refine((d) => d.action !== 'decline' || (d.note && d.note.length >= 3), { message: 'Give a reason for declining', path: ['note'] })
  .refine((d) => d.action !== 'request_info' || (d.note && d.note.length >= 3), { message: 'Say what information is needed', path: ['note'] })
  .refine((d) => d.action !== 'suggest_dates' || (d.suggestedStart && d.suggestedEnd && d.suggestedEnd >= d.suggestedStart), { message: 'Give the suggested dates', path: ['suggestedStart'] });
export type LeaveDecisionInput = z.infer<typeof LeaveDecisionInput>;

export const LeaveAdjustmentInput = z.object({
  userId: uuid,
  leaveTypeId: uuid,
  year: z.number().int().min(2000).max(2100),
  kind: z.enum(['entitlement', 'carryover', 'adjustment', 'expiry']),
  /** Whole or partial days; converted with the person's day length. */
  days: z.number().min(-366).max(366).refine((n) => n !== 0, 'Cannot be zero'),
  note: z.string().trim().min(3).max(500),
});
export type LeaveAdjustmentInput = z.infer<typeof LeaveAdjustmentInput>;

export const DelegationInput = z.object({ toUserId: uuid, startsOn: isoDate, endsOn: isoDate });

export const ProposeSubstituteInput = z.object({ teacherId: uuid, note: z.string().trim().max(500).optional() });
export const SubstitutionResponseInput = z.object({ accept: z.boolean(), note: z.string().trim().max(500).optional() });
export const LeaveRespondInput = z.object({ note: z.string().trim().max(1000).optional(), acceptSuggestion: z.boolean().default(false) });
export const LeaveCancelInput = z.object({ note: z.string().trim().min(3).max(500) });

// ------------------------------------------------------------------ pure leave arithmetic

/** ISO weekday (1 = Monday .. 7 = Sunday) of a YYYY-MM-DD date. */
export function isoWeekday(day: string): number {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Minutes of contracted work a request covers. Non-working weekdays and the
 * given closure/holiday dates are excluded. An hourly request counts its own
 * length, capped at the scheduled minutes of that day.
 */
export function leaveMinutes(
  req: { startDate: string; endDate: string; startTime?: string | null; endTime?: string | null },
  schedule: Record<string, number>,
  nonWorking: ReadonlySet<string> = new Set(),
): number {
  const dayMinutes = (day: string) => (nonWorking.has(day) ? 0 : schedule[String(isoWeekday(day))] ?? 0);
  if (req.startTime && req.endTime) {
    return Math.min(toMin(req.endTime) - toMin(req.startTime), dayMinutes(req.startDate));
  }
  return eachDay(req.startDate, req.endDate).reduce((a, d) => a + dayMinutes(d), 0);
}

/** Minutes -> days on the person's own day length, rounded to 2 decimals for display only. */
export function minutesToDays(minutes: number, dayMinutes: number): number {
  return Math.round((minutes / dayMinutes) * 100) / 100;
}

export function daysToMinutes(days: number, dayMinutes: number): number {
  return Math.round(days * dayMinutes);
}

export interface LeaveBalance {
  leaveTypeId: string;
  code: string;
  name: string;
  tracked: boolean;
  medical: boolean;
  year: number;
  dayMinutes: number;
  entitlementMinutes: number;
  carryoverMinutes: number;
  adjustmentMinutes: number;
  usedMinutes: number;
  /** Approved requests that have not started yet (already included in used). */
  approvedFutureMinutes: number;
  pendingMinutes: number;
  availableMinutes: number;
  /** Available minus pending: what would remain if everything pending were approved. */
  projectedMinutes: number;
}

/**
 * Balance from ledger rows. "used" rows are negative and "reversal" rows give
 * them back, so a cancelled request restores the balance without deleting history.
 */
export function computeBalance(
  rows: { kind: string; minutes: number }[],
  pendingMinutes: number,
): Pick<LeaveBalance, 'entitlementMinutes' | 'carryoverMinutes' | 'adjustmentMinutes' | 'usedMinutes' | 'pendingMinutes' | 'availableMinutes' | 'projectedMinutes'> {
  const sum = (k: string[]) => rows.filter((r) => k.includes(r.kind)).reduce((a, r) => a + r.minutes, 0);
  const entitlementMinutes = sum(['entitlement']);
  const carryoverMinutes = sum(['carryover']);
  const adjustmentMinutes = sum(['adjustment', 'expiry']);
  const usedMinutes = -sum(['used', 'reversal']);
  const availableMinutes = entitlementMinutes + carryoverMinutes + adjustmentMinutes - usedMinutes;
  return { entitlementMinutes, carryoverMinutes, adjustmentMinutes, usedMinutes, pendingMinutes, availableMinutes, projectedMinutes: availableMinutes - pendingMinutes };
}

// ------------------------------------------------------------------ substitute ranking

export interface SubstituteCandidateFacts {
  teacherId: string;
  qualified: boolean;
  /** Busy at that time (teaching or on leave): never offered. */
  busy: boolean;
  /** Has another class at a different campus within 60 minutes before or after. */
  campusTravel: boolean;
  /** Scheduled minutes in the same ISO week. */
  weekMinutes: number;
  /** Gross cost of covering the class at the candidate's rate, if known. */
  costCents: number | null;
}

/**
 * Orders available candidates: qualified first, then no campus travel, then
 * lower weekly workload, then lower cost. Busy teachers are removed.
 */
export function rankSubstitutes<T extends SubstituteCandidateFacts>(candidates: T[]): T[] {
  return candidates
    .filter((c) => !c.busy)
    .sort((a, b) =>
      Number(b.qualified) - Number(a.qualified)
      || Number(a.campusTravel) - Number(b.campusTravel)
      || a.weekMinutes - b.weekMinutes
      || (a.costCents ?? Number.MAX_SAFE_INTEGER) - (b.costCents ?? Number.MAX_SAFE_INTEGER));
}
