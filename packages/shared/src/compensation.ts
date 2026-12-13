import { divRoundHalfUp, type Cents } from './money';

/**
 * Requirement 20: pay bases. Class bases are valued when each class record is approved; period bases
 * are valued per pay month from approved records (and collections, for a revenue share).
 */
export const CLASS_BASES = ['per_60_min', 'per_45_min', 'per_session', 'per_eligible_student'] as const;
export const PERIOD_BASES = ['per_day', 'per_month', 'base_plus_overtime', 'revenue_share', 'per_completed_course'] as const;
export const RATE_BASES = [...CLASS_BASES, ...PERIOD_BASES] as const;
export type RateBasis = (typeof RATE_BASES)[number];
export const isPeriodBasis = (b: string) => (PERIOD_BASES as readonly string[]).includes(b);
export const ROUNDING_RULES = ['none', 'down_5', 'down_15', 'nearest_15'] as const;
export type RoundingRule = (typeof ROUNDING_RULES)[number];

export const BASIS_MINUTES: Record<'per_60_min' | 'per_45_min', number> = {
  per_60_min: 60,
  per_45_min: 45,
};

export type SessionEventType = 'start' | 'pause' | 'resume' | 'end';

export interface SessionEvent {
  type: SessionEventType;
  at: Date;
}

export type SessionState = 'not_started' | 'in_progress' | 'paused' | 'ended';

const TRANSITIONS: Record<SessionState, Partial<Record<SessionEventType, SessionState>>> = {
  not_started: { start: 'in_progress' },
  in_progress: { pause: 'paused', end: 'ended' },
  paused: { resume: 'in_progress', end: 'ended' },
  ended: {},
};

export function nextSessionState(state: SessionState, event: SessionEventType): SessionState | null {
  return TRANSITIONS[state][event] ?? null;
}

export interface SessionTotals {
  state: SessionState;
  /** Whole seconds of active teaching between start and end, excluding pauses. */
  activeSeconds: number;
  /** Whole seconds spent paused (unpaid breaks). */
  pausedSeconds: number;
  startedAt: Date | null;
  endedAt: Date | null;
}

/**
 * Replays an ordered list of server-timestamped events. Throws on an invalid
 * transition. An unfinished session has endedAt = null: we never invent an end
 * time (requirement 23).
 */
export function replaySession(events: SessionEvent[]): SessionTotals {
  let state: SessionState = 'not_started';
  let activeMs = 0;
  let pausedMs = 0;
  let lastAt: Date | null = null;
  let startedAt: Date | null = null;
  let endedAt: Date | null = null;
  for (const e of events) {
    const next = nextSessionState(state, e.type);
    if (!next) throw new Error(`Invalid transition ${state} -> ${e.type}`);
    if (lastAt && e.at.getTime() < lastAt.getTime()) throw new Error('Events out of order');
    if (lastAt) {
      const delta = e.at.getTime() - lastAt.getTime();
      if (state === 'in_progress') activeMs += delta;
      if (state === 'paused') pausedMs += delta;
    }
    if (e.type === 'start') startedAt = e.at;
    if (e.type === 'end') endedAt = e.at;
    state = next;
    lastAt = e.at;
  }
  return {
    state,
    activeSeconds: Math.floor(activeMs / 1000),
    pausedSeconds: Math.floor(pausedMs / 1000),
    startedAt,
    endedAt,
  };
}

/**
 * Payable minutes for a finished session. Rounding rule (documented in
 * docs/DECISIONS.md D-007): active seconds are truncated to whole minutes once,
 * at the session level. Hours are never rounded.
 */
export function payableMinutes(totals: SessionTotals): number {
  if (totals.state !== 'ended') throw new Error('Session is not ended; payable minutes are undefined');
  return Math.floor(totals.activeSeconds / 60);
}

export interface RateTerms {
  basis: RateBasis;
  rateCents: Cents;
}

/** Extra terms of a rate version (requirement 20). Unset values mean the default policy. */
export interface RatePolicy {
  /** Planned/unpaid breaks become paid time. Default false. */
  breakPaid?: boolean;
  /** Applied once to a class's minutes, after breaks. Default none. */
  rounding?: RoundingRule;
  /** base_plus_overtime: minutes covered by the base each month, and the overtime rate per 60 minutes. */
  includedMinutes?: number | null;
  overtimeRateCents?: Cents | null;
  /** revenue_share: share in basis points (2500 = 25%) of the group's collected or earned income in the month. */
  shareBasisPoints?: number | null;
  revenueBasis?: 'collected' | 'earned';
}

export function applyRounding(minutes: number, rule: RoundingRule = 'none'): number {
  if (rule === 'down_5') return Math.floor(minutes / 5) * 5;
  if (rule === 'down_15') return Math.floor(minutes / 15) * 15;
  if (rule === 'nearest_15') return Math.round(minutes / 15) * 15;
  return minutes;
}

/**
 * One approved class under its rate version. Period bases return 0 here: their pay is computed for
 * the month (`periodEarningCents`), so a class is never paid twice.
 */
export function classEarning(
  terms: RateTerms & RatePolicy,
  delivery: { payableMinutes: number; pausedMinutes: number; attendedStudents: number },
): { minutes: number; amountCents: Cents } {
  const minutes = applyRounding(delivery.payableMinutes + (terms.breakPaid ? delivery.pausedMinutes : 0), terms.rounding);
  if (isPeriodBasis(terms.basis)) return { minutes, amountCents: 0 };
  if (terms.basis === 'per_eligible_student') return { minutes, amountCents: terms.rateCents * delivery.attendedStudents };
  return { minutes, amountCents: grossEarningCents(minutes, terms) };
}

/** Monthly amount for a period basis, with the quantity it was computed from. */
export function periodEarningCents(
  terms: RateTerms & RatePolicy,
  month: { approvedMinutes: number; teachingDays: number; revenueCents: Cents; courseCompleted: boolean },
): { quantity: number; amountCents: Cents; overtimeMinutes: number } {
  switch (terms.basis) {
    case 'per_day': return { quantity: month.teachingDays, amountCents: month.teachingDays * terms.rateCents, overtimeMinutes: 0 };
    case 'per_month': return { quantity: 1, amountCents: terms.rateCents, overtimeMinutes: 0 };
    case 'base_plus_overtime': {
      const over = Math.max(0, month.approvedMinutes - (terms.includedMinutes ?? 0));
      return { quantity: month.approvedMinutes, amountCents: terms.rateCents + divRoundHalfUp(over * (terms.overtimeRateCents ?? 0), 60), overtimeMinutes: over };
    }
    case 'revenue_share':
      return { quantity: month.revenueCents, amountCents: Math.max(0, divRoundHalfUp(month.revenueCents * (terms.shareBasisPoints ?? 0), 10000)), overtimeMinutes: 0 };
    case 'per_completed_course': return { quantity: month.courseCompleted ? 1 : 0, amountCents: month.courseCompleted ? terms.rateCents : 0, overtimeMinutes: 0 };
    default: return { quantity: 0, amountCents: 0, overtimeMinutes: 0 };
  }
}

/**
 * Gross earning for one approved delivery. Computed from integer minutes and
 * integer cents, rounding half up only once at the end.
 * Scenario A: 165 min at 1500/60 -> 4125. Scenario B: 90 min at 1200/45 -> 2400.
 */
export function grossEarningCents(minutes: number, terms: RateTerms): Cents {
  if (!Number.isSafeInteger(minutes) || minutes < 0) throw new Error('minutes must be a non-negative integer');
  if (terms.basis === 'per_session') return terms.rateCents;
  // Not valued per minute: per student (needs attendance) or a period basis (valued per month).
  if (terms.basis !== 'per_60_min' && terms.basis !== 'per_45_min') return 0;
  return divRoundHalfUp(minutes * terms.rateCents, BASIS_MINUTES[terms.basis]);
}

/** Display helper: minutes -> decimal hours string without rounding stored values. */
export function minutesToHoursLabel(minutes: number): string {
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(2).replace(/0$/, '');
}
