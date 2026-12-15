/**
 * Group formation (requirement 37). Pure functions: the API loads waitlist entries, calls proposeCohorts, stores
 * the proposal as a draft, and staff review, edit and approve it before any group is created.
 *
 * Applicants are first split into compatible pools (campus, level, and age band when enabled). Each pool gets
 * ceil(n / capacity) cohorts, limited by the cohorts the school can run, and sizes are balanced: 47 applicants with
 * three rooms of 16 become 16, 16 and 15. Applicants who cannot be placed are waitlisted with a reason. Each cohort
 * gets the candidate weekly slot that most of its pool can attend, and applicants go to a cohort whose slot they can
 * attend whenever possible; everything that could not be honoured is reported as an unmet preference.
 */
import { patchOf } from './zod-compat';
import { z } from 'zod';

export const LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
export type Level = (typeof LEVELS)[number];
export const AGE_BANDS = ['child', 'teen', 'adult'] as const;
export type AgeBand = (typeof AGE_BANDS)[number];

export interface CohortSlot { weekday: number; start: string; end: string }
export interface Applicant {
  id: string;
  name: string;
  campusId: string | null;
  level: Level | null;
  /** Age on the cohort start date, if the date of birth is known. */
  age: number | null;
  /** Weekly windows the applicant can attend. Empty = any time. */
  availability: { weekday: number; from: string; to: string }[];
  /** Another waitlist entry the applicant wants to study with. */
  togetherWith: string | null;
  /** Lower = earlier on the waitlist. */
  priority: number;
}
export interface CohortParams {
  capacity: number;
  /** Cohorts the school can run (for example, rooms free at the time). Shared by all pools. */
  maxCohorts: number;
  /** A pool smaller than this does not get a cohort of its own. */
  minSize: number;
  ageBands: boolean;
  slots: CohortSlot[];
  /** Campus used for applicants who accept any campus, when there is no pool to join. */
  defaultCampusId: string | null;
}
export interface Cohort {
  key: string;
  campusId: string;
  level: Level | null;
  ageBand: AgeBand | null;
  slot: CohortSlot | null;
  capacity: number;
  members: string[];
}
export type WaitReason = 'no_capacity' | 'too_few_for_cohort' | 'no_campus' | 'manual';
export interface Waitlisted { applicantId: string; reason: WaitReason }
export type UnmetKind = 'availability' | 'together';
export interface Unmet { applicantId: string; kinds: UnmetKind[] }
export interface CohortProposal { cohorts: Cohort[]; waitlisted: Waitlisted[]; unmet: Unmet[] }

const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

export function ageBand(age: number | null): AgeBand | null {
  if (age === null) return null;
  return age < 12 ? 'child' : age < 18 ? 'teen' : 'adult';
}

/** True if the applicant can attend the slot (no availability given = any time). */
export function canAttend(a: Pick<Applicant, 'availability'>, slot: CohortSlot | null): boolean {
  if (!slot || a.availability.length === 0) return true;
  return a.availability.some((w) => w.weekday === slot.weekday && toMin(w.from) <= toMin(slot.start) && toMin(w.to) >= toMin(slot.end));
}

/** Balanced sizes: m people over k cohorts, never above capacity. */
export function balancedSizes(m: number, k: number): number[] {
  if (k <= 0) return [];
  const base = Math.floor(m / k);
  return Array.from({ length: k }, (_, i) => base + (i < m % k ? 1 : 0));
}

export function proposeCohorts(applicants: Applicant[], params: CohortParams): CohortProposal {
  const waitlisted: Waitlisted[] = [];
  const byId = new Map(applicants.map((a) => [a.id, a]));
  // Pools: campus + level + age band. Applicants open to any campus join the largest matching pool.
  const keyOf = (campusId: string, a: Applicant) => [campusId, a.level ?? '-', params.ageBands ? ageBand(a.age) ?? '-' : '-'].join('|');
  const pools = new Map<string, Applicant[]>();
  const sorted = [...applicants].sort((x, y) => x.priority - y.priority);
  for (const a of sorted.filter((x) => x.campusId)) {
    const k = keyOf(a.campusId!, a);
    pools.set(k, [...(pools.get(k) ?? []), a]);
  }
  for (const a of sorted.filter((x) => !x.campusId)) {
    const options = [...pools.entries()].filter(([k]) => k.split('|').slice(1).join('|') === keyOf('', a).split('|').slice(1).join('|'));
    options.sort((x, y) => y[1].length - x[1].length);
    const target = options[0]?.[0] ?? (params.defaultCampusId ? keyOf(params.defaultCampusId, a) : null);
    if (!target) { waitlisted.push({ applicantId: a.id, reason: 'no_campus' }); continue; }
    pools.set(target, [...(pools.get(target) ?? []), a].sort((x, y) => x.priority - y.priority));
  }

  // Share the cohorts the school can run: biggest demand first, small pools wait.
  const entries = [...pools.entries()].sort((x, y) => y[1].length - x[1].length || (x[0] < y[0] ? -1 : 1));
  let left = params.maxCohorts;
  const plan: { key: string; pool: Applicant[]; k: number }[] = [];
  for (const [key, pool] of entries) {
    if (pool.length < params.minSize) { for (const a of pool) waitlisted.push({ applicantId: a.id, reason: 'too_few_for_cohort' }); continue; }
    const want = Math.ceil(pool.length / params.capacity);
    const k = Math.min(want, left);
    left -= k;
    if (k === 0) { for (const a of pool) waitlisted.push({ applicantId: a.id, reason: 'no_capacity' }); continue; }
    plan.push({ key, pool, k });
  }

  const cohorts: Cohort[] = [];
  for (const { key, pool, k } of plan) {
    const [campusId, level, band] = key.split('|') as [string, string, string];
    // Slots: each cohort takes the slot that the most not-yet-covered applicants can attend.
    const chosen: (CohortSlot | null)[] = [];
    const covered = new Set<string>();
    for (let i = 0; i < k; i++) {
      if (!params.slots.length) { chosen.push(null); continue; }
      let best = params.slots[0]!; let bestScore = -1;
      for (const s of params.slots) {
        const fresh = pool.filter((a) => !covered.has(a.id) && canAttend(a, s)).length;
        const all = pool.filter((a) => canAttend(a, s)).length;
        const used = chosen.some((c) => c && c.weekday === s.weekday && c.start === s.start) ? 1 : 0;
        const score = fresh * 10000 + all * 10 - used;
        if (score > bestScore) { best = s; bestScore = score; }
      }
      chosen.push(best);
      for (const a of pool) if (canAttend(a, best)) covered.add(a.id);
    }
    // Who gets a seat: applicants who can attend a chosen slot first, then by waitlist order.
    const fits = (a: Applicant) => chosen.some((s) => canAttend(a, s));
    const ordered = [...pool].sort((x, y) => Number(fits(y)) - Number(fits(x)) || x.priority - y.priority);
    const seats = Math.min(pool.length, k * params.capacity);
    const placed = ordered.slice(0, seats);
    for (const a of ordered.slice(seats)) waitlisted.push({ applicantId: a.id, reason: 'no_capacity' });
    const sizes = balancedSizes(placed.length, k);
    const group: Cohort[] = chosen.map((slot, i) => ({
      key: `${key}|${i + 1}`, campusId, level: level === '-' ? null : (level as Level), ageBand: band === '-' ? null : (band as AgeBand),
      slot, capacity: params.capacity, members: [],
    }));
    const where = new Map<string, number>();
    // Most constrained first: fewest cohorts the applicant can attend; those who fit none go last.
    const options = (a: Applicant) => group.filter((c) => canAttend(a, c.slot)).length || Number.MAX_SAFE_INTEGER;
    const queue = [...placed].sort((x, y) => options(x) - options(y) || x.priority - y.priority);
    for (const a of queue) {
      const room = group.map((c, i) => ({ c, i })).filter(({ c, i }) => c.members.length < sizes[i]!);
      const ok = room.filter(({ c }) => canAttend(a, c.slot));
      const pickFrom = ok.length ? ok : room;
      const friend = a.togetherWith ? where.get(a.togetherWith) : undefined;
      pickFrom.sort((x, y) => Number(y.i === friend) - Number(x.i === friend) || (sizes[y.i]! - y.c.members.length) - (sizes[x.i]! - x.c.members.length) || x.i - y.i);
      const pick = pickFrom[0]!;
      pick.c.members.push(a.id);
      where.set(a.id, pick.i);
    }
    cohorts.push(...group);
  }
  return { cohorts, waitlisted, unmet: unmetPreferences(cohorts, byId) };
}

/** Unmet preferences for a (possibly hand-edited) set of cohorts. */
export function unmetPreferences(cohorts: Cohort[], byId: Map<string, Applicant>): Unmet[] {
  const where = new Map<string, number>();
  cohorts.forEach((c, i) => c.members.forEach((m) => where.set(m, i)));
  const out: Unmet[] = [];
  for (const [id, i] of where) {
    const a = byId.get(id);
    if (!a) continue;
    const kinds: UnmetKind[] = [];
    if (!canAttend(a, cohorts[i]!.slot)) kinds.push('availability');
    if (a.togetherWith && byId.has(a.togetherWith) && where.get(a.togetherWith) !== i) kinds.push('together');
    if (kinds.length) out.push({ applicantId: id, kinds });
  }
  return out;
}

// ------------------------------------------------------------------ API contract

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const availability = z.array(z.object({ weekday: z.number().int().min(1).max(7), from: hhmm, to: hhmm }).refine((w) => w.to > w.from, { message: 'End after start' })).max(21);

export const WaitlistEntryInput = z.object({
  programId: z.string().uuid(),
  campusId: z.string().uuid().nullable().default(null),
  level: z.enum(LEVELS).nullable().default(null),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  email: z.string().trim().email().max(200).nullable().default(null),
  phone: z.string().trim().max(40).nullable().default(null),
  availability: availability.default([]),
  togetherWithId: z.string().uuid().nullable().default(null),
  notes: z.string().trim().max(1000).nullable().default(null),
  studentId: z.string().uuid().nullable().default(null),
  leadId: z.string().uuid().nullable().default(null),
});
export type WaitlistEntryInputT = z.infer<typeof WaitlistEntryInput>;
export const WaitlistEntryPatch = patchOf(WaitlistEntryInput).extend({ status: z.enum(['waiting', 'withdrawn']).optional() });

export const ProposeCohortsInput = z.object({
  programId: z.string().uuid(),
  campusIds: z.array(z.string().uuid()).default([]),
  capacity: z.number().int().min(1).max(200),
  maxCohorts: z.number().int().min(1).max(50),
  minSize: z.number().int().min(1).max(200).default(6),
  ageBands: z.boolean().default(false),
  slots: z.array(z.object({ weekday: z.number().int().min(1).max(7), start: hhmm, end: hhmm }).refine((s) => s.end > s.start, { message: 'End after start' })).max(20).default([]),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  namePrefix: z.string().trim().min(1).max(60),
  feeCents: z.number().int().min(0).max(100_000_00),
});
export type ProposeCohortsInputT = z.infer<typeof ProposeCohortsInput>;
/** Move an applicant to another cohort (index) or to the waitlist (null). */
export const MoveApplicantInput = z.object({ applicantId: z.string().uuid(), cohort: z.number().int().min(0).nullable() });
export const ApproveProposalInput = z.object({ names: z.array(z.string().trim().min(1).max(80)).optional() });

export interface WaitlistRow {
  id: string; programId: string; programName: string; campusId: string | null; campusName: string | null; level: Level | null;
  firstName: string; lastName: string; dateOfBirth: string | null; age: number | null; email: string | null; phone: string | null;
  availability: { weekday: number; from: string; to: string }[]; togetherWithId: string | null; notes: string | null;
  studentId: string | null; leadId: string | null; status: 'waiting' | 'proposed' | 'placed' | 'withdrawn'; groupId: string | null;
  source: string; createdAt: string;
}
export interface ProposalView {
  id: string; status: 'draft' | 'approved' | 'discarded'; programId: string; programName: string; params: ProposeCohortsInputT;
  cohorts: (Cohort & { name: string; campusName: string; groupId: string | null })[];
  waitlisted: Waitlisted[]; unmet: Unmet[];
  applicants: Record<string, { name: string; age: number | null; level: Level | null; studentId: string | null; availability: { weekday: number; from: string; to: string }[] }>;
  createdBy: string; createdAt: string; reviewedBy: string | null; reviewedAt: string | null;
}
