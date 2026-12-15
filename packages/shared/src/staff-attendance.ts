/**
 * Staff attendance (requirement 29): shift check-in, breaks, personal exits, official errands,
 * returns and checkout, and the daily figures derived from them.
 *
 * Rules:
 * - Breaks and personal exits are unpaid; official errands count as work.
 * - Teaching time that overlaps an employment shift is counted once, as teaching (it is paid through
 *   teaching pay), so it is removed from shift time and never produces shift overtime.
 * - Nothing is invented: a shift without a checkout stays open and is flagged, it is not closed for the person.
 */
import { z } from 'zod';
import { isoDate, uuid } from './schemas';

export const SHIFT_EVENT_KINDS = ['check_in', 'break_start', 'break_end', 'exit_personal', 'exit_errand', 'return', 'check_out'] as const;
export type ShiftEventKind = (typeof SHIFT_EVENT_KINDS)[number];

export type ShiftState = 'off' | 'working' | 'break' | 'personal' | 'errand' | 'done';

/** Allowed transitions. `done` = checked out; a new check-in the same day starts another stint. */
const NEXT: Record<ShiftState, Partial<Record<ShiftEventKind, ShiftState>>> = {
  off: { check_in: 'working' },
  done: { check_in: 'working' },
  working: { break_start: 'break', exit_personal: 'personal', exit_errand: 'errand', check_out: 'done' },
  break: { break_end: 'working' },
  personal: { return: 'working' },
  errand: { return: 'working' },
};

export function nextShiftState(state: ShiftState, kind: ShiftEventKind): ShiftState | null {
  return NEXT[state][kind] ?? null;
}

/** Which actions a person can take next, for the buttons on the screen. */
export function allowedShiftActions(state: ShiftState): ShiftEventKind[] {
  return Object.keys(NEXT[state]) as ShiftEventKind[];
}

export const ShiftTimes = z.partialRecord(
  z.enum(['1', '2', '3', '4', '5', '6', '7']),
  z.object({ start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) }),
);
export type ShiftTimes = z.infer<typeof ShiftTimes>;

export const ShiftSettingsInput = z.object({
  tracksShifts: z.boolean(),
  shiftTimes: ShiftTimes.default({}),
  lateGraceMinutes: z.number().int().min(0).max(120).default(5),
});
export type ShiftSettingsInput = z.infer<typeof ShiftSettingsInput>;

export const SelfShiftEventInput = z.object({
  kind: z.enum(SHIFT_EVENT_KINDS),
  idempotencyKey: z.string().min(8).max(100),
  note: z.string().trim().max(500).optional(),
});

export const ManualShiftEventInput = z.object({
  kind: z.enum(SHIFT_EVENT_KINDS),
  occurredAt: z.string().datetime({ offset: true }),
  note: z.string().trim().min(3).max(500),
});

export const VoidShiftEventInput = z.object({ note: z.string().trim().min(3).max(500) });

export const OvertimeDecisionInput = z.object({
  userId: uuid,
  workDate: isoDate,
  approve: z.boolean(),
  note: z.string().trim().max(500).optional(),
});

export interface ShiftEventLike {
  kind: ShiftEventKind;
  /** epoch milliseconds */
  at: number;
}

export interface Interval { start: number; end: number }

export interface ShiftDayInput {
  events: ShiftEventLike[];
  contractedMinutes: number;
  plannedStart?: number | null;
  plannedEnd?: number | null;
  graceMinutes: number;
  /** Delivered teaching (active parts of sessions), epoch ms. */
  teaching: Interval[];
  /** Used to measure a still-open stint; the result marks the day open. */
  now: number;
}

export interface ShiftDay {
  state: ShiftState;
  firstIn: number | null;
  lastOut: number | null;
  workedMinutes: number;
  breakMinutes: number;
  personalMinutes: number;
  errandMinutes: number;
  teachingOverlapMinutes: number;
  /** Worked minutes credited to the employment shift (teaching overlap removed). */
  shiftMinutes: number;
  contractedMinutes: number;
  differenceMinutes: number;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  overtimeMinutes: number;
  open: boolean;
  invalid: boolean;
}

const MIN = 60_000;
const minutes = (ms: number) => Math.floor(ms / MIN);

export function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

export function overlapMs(a: Interval[], b: Interval[]): number {
  const x = mergeIntervals(a);
  const y = mergeIntervals(b);
  let total = 0;
  for (const i of x) for (const j of y) total += Math.max(0, Math.min(i.end, j.end) - Math.max(i.start, j.start));
  return total;
}

/** Replays the day's events in time order. Returns null if the order is impossible. */
export interface ShiftReplay { state: ShiftState; since: number; work: Interval[]; brk: Interval[]; personal: Interval[]; errand: Interval[] }

export function replayShift(events: ShiftEventLike[]): ShiftReplay | null {
  const sorted = [...events].sort((a, b) => a.at - b.at);
  let state: ShiftState = 'off';
  let since = 0;
  const work: Interval[] = [];
  const brk: Interval[] = [];
  const personal: Interval[] = [];
  const errand: Interval[] = [];
  for (const e of sorted) {
    const next = nextShiftState(state, e.kind);
    if (!next) return null;
    if (state === 'working') work.push({ start: since, end: e.at });
    if (state === 'break') brk.push({ start: since, end: e.at });
    if (state === 'personal') personal.push({ start: since, end: e.at });
    if (state === 'errand') errand.push({ start: since, end: e.at });
    state = next;
    since = e.at;
  }
  return { state, since, work, brk, personal, errand };
}

export function computeShiftDay(input: ShiftDayInput): ShiftDay {
  const sorted = [...input.events].sort((a, b) => a.at - b.at);
  const replay = replayShift(sorted);
  const empty: ShiftDay = {
    state: 'off', firstIn: null, lastOut: null, workedMinutes: 0, breakMinutes: 0, personalMinutes: 0, errandMinutes: 0,
    teachingOverlapMinutes: 0, shiftMinutes: 0, contractedMinutes: input.contractedMinutes, differenceMinutes: -input.contractedMinutes,
    lateMinutes: 0, earlyDepartureMinutes: 0, overtimeMinutes: 0, open: false, invalid: replay === null,
  };
  if (!replay || sorted.length === 0) return empty;

  const { state } = replay;
  const work = [...replay.work];
  const brk = [...replay.brk];
  const personal = [...replay.personal];
  const errand = [...replay.errand];
  const open = state !== 'done' && state !== 'off';
  if (open) {
    const end = Math.max(replay.since, input.now);
    const piece = { start: replay.since, end };
    if (state === 'working') work.push(piece);
    if (state === 'break') brk.push(piece);
    if (state === 'personal') personal.push(piece);
    if (state === 'errand') errand.push(piece);
  }
  const sum = (l: Interval[]) => l.reduce((a, i) => a + (i.end - i.start), 0);
  const paid = [...work, ...errand];
  const workedMinutes = minutes(sum(paid));
  const teachingOverlapMinutes = Math.min(workedMinutes, minutes(overlapMs(paid, input.teaching)));
  const shiftMinutes = workedMinutes - teachingOverlapMinutes;
  const firstIn = sorted.find((e) => e.kind === 'check_in')?.at ?? null;
  const outs = sorted.filter((e) => e.kind === 'check_out');
  const lastOut = state === 'done' && outs.length ? outs[outs.length - 1]!.at : null;
  const grace = input.graceMinutes;
  const late = firstIn !== null && input.plannedStart != null ? minutes(firstIn - input.plannedStart) : 0;
  const early = lastOut !== null && input.plannedEnd != null ? minutes(input.plannedEnd - lastOut) : 0;
  return {
    state,
    firstIn,
    lastOut,
    workedMinutes,
    breakMinutes: minutes(sum(brk)),
    personalMinutes: minutes(sum(personal)),
    errandMinutes: minutes(sum(errand)),
    teachingOverlapMinutes,
    shiftMinutes,
    contractedMinutes: input.contractedMinutes,
    differenceMinutes: shiftMinutes - input.contractedMinutes,
    lateMinutes: late > grace ? late : 0,
    earlyDepartureMinutes: early > grace ? early : 0,
    // Overtime is only claimed for a closed day, on shift time (teaching never counts twice).
    overtimeMinutes: open ? 0 : Math.max(0, shiftMinutes - input.contractedMinutes),
    open,
    invalid: false,
  };
}

/** Active parts of a teaching session from its start/pause/resume/end events. */
export function teachingIntervals(events: { type: 'start' | 'pause' | 'resume' | 'end'; at: number }[], now: number): Interval[] {
  const out: Interval[] = [];
  let since: number | null = null;
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    if (e.type === 'start' || e.type === 'resume') since = e.at;
    else if (since !== null) {
      out.push({ start: since, end: e.at });
      since = null;
    }
  }
  if (since !== null) out.push({ start: since, end: Math.max(since, now) });
  return out;
}
