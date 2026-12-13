import { divRoundHalfUp, type Cents } from './money';

/** Requirement 19/20: billing bases for a teaching rate. */
export type RateBasis = 'per_60_min' | 'per_45_min' | 'per_session';

export const BASIS_MINUTES: Record<Exclude<RateBasis, 'per_session'>, number> = {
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

/**
 * Gross earning for one approved delivery. Computed from integer minutes and
 * integer cents, rounding half up only once at the end.
 * Scenario A: 165 min at 1500/60 -> 4125. Scenario B: 90 min at 1200/45 -> 2400.
 */
export function grossEarningCents(minutes: number, terms: RateTerms): Cents {
  if (!Number.isSafeInteger(minutes) || minutes < 0) throw new Error('minutes must be a non-negative integer');
  if (terms.basis === 'per_session') return terms.rateCents;
  return divRoundHalfUp(minutes * terms.rateCents, BASIS_MINUTES[terms.basis]);
}

/** Display helper: minutes -> decimal hours string without rounding stored values. */
export function minutesToHoursLabel(minutes: number): string {
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(2).replace(/0$/, '');
}
