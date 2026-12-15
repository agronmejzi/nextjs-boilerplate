/**
 * Weekly timetable solver (requirement 36). Pure TypeScript so it runs in the API, in tests and in a worker.
 *
 * Hard constraints: room capacity and equipment, teacher qualification and availability, travel time between
 * campuses, existing classes and closures (as busy blocks), maximum weekly minutes, and no clash for a teacher,
 * a room or a group. Soft goals: preferred windows, fewer idle gaps for teachers, avoided weekdays, sessions of a
 * group spread over the week. Search: most-constrained-first construction with forward checking, bounded
 * backtracking and restarts, then local improvement of the soft score within a time budget.
 */
import { z } from 'zod';

export interface Window { weekday?: number; from: string; to: string }
export interface SchedTeacher {
  id: string; name: string; programIds: string[];
  /** Empty = available during all school hours. */
  availability: { weekday: number; from: string; to: string }[];
  maxWeeklyMinutes: number | null;
  avoidWeekdays: number[];
}
export interface SchedRoom { id: string; name: string; campusId: string; capacity: number; equipment: string[] }
export interface SchedGroup {
  id: string; name: string; programId: string; campusId: string; size: number;
  sessionsPerWeek: number; sessionMinutes: number; requiredEquipment: string[];
  /** Fixed teacher, if the school has decided it. */
  teacherId: string | null;
  preferredWindows: Window[];
}
/**
 * A fixed block. kind 'leave' (DEF-06) is approved teacher leave: a hard block for that teacher, but not teaching time
 * (it does not count toward the weekly maximum and needs no travel buffer).
 */
export interface Busy { teacherId?: string; roomId?: string; groupId?: string; campusId?: string; weekday: number; start: string; end: string; kind?: 'class' | 'leave' }
export interface SchedOptions {
  days: number[]; dayStart: string; dayEnd: string; stepMinutes: number;
  /** Minutes a teacher needs between classes on different campuses on the same day. */
  travelMinutes: number;
  timeBudgetMs: number;
  seed?: number;
}
export interface SchedInstance { teachers: SchedTeacher[]; rooms: SchedRoom[]; groups: SchedGroup[]; busy: Busy[]; options: SchedOptions }
export interface Placement { groupId: string; session: number; weekday: number; start: string; end: string; teacherId: string; roomId: string }
export interface Unscheduled { groupId: string; session: number; reasons: string[] }
export interface Violation { kind: string; message: string; placements: number[] }
export interface SolveResult {
  placements: Placement[]; unscheduled: Unscheduled[];
  score: { total: number; preference: number; gaps: number; avoidedDays: number; spread: number };
  stats: { ms: number; constructMs: number; restarts: number; backtracks: number; improvements: number; variables: number };
}

export const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Small deterministic PRNG (mulberry32) so runs and benchmarks repeat. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Value { day: number; s: number; e: number; t: number; r: number }
interface Var { g: number; k: number; values: Value[] }

/** Solves the instance; never throws for infeasibility, it reports what could not be placed and why. */
export function solveTimetable(inst: SchedInstance): SolveResult {
  const t0 = Date.now();
  const o = inst.options;
  const random = rng(o.seed ?? 1);
  const T = inst.teachers, R = inst.rooms, G = inst.groups;
  const tIndex = new Map(T.map((t, i) => [t.id, i]));
  const rIndex = new Map(R.map((r, i) => [r.id, i]));
  const gIndex = new Map(G.map((g, i) => [g.id, i]));
  const dayStart = toMin(o.dayStart), dayEnd = toMin(o.dayEnd);

  // Fixed busy blocks per teacher / room / group and day.
  const fixedT = T.map(() => new Map<number, [number, number, string | null][]>());
  const leaveT = T.map(() => new Map<number, [number, number][]>());
  const fixedR = R.map(() => new Map<number, [number, number][]>());
  const fixedG = G.map(() => new Map<number, [number, number][]>());
  const push = <V>(m: Map<number, V[]>, d: number, v: V) => { const a = m.get(d) ?? []; a.push(v); m.set(d, a); };
  for (const b of inst.busy) {
    const s = toMin(b.start), e = toMin(b.end);
    if (b.teacherId && tIndex.has(b.teacherId)) {
      if (b.kind === 'leave') push(leaveT[tIndex.get(b.teacherId)!]!, b.weekday, [s, e]);
      else push(fixedT[tIndex.get(b.teacherId)!]!, b.weekday, [s, e, b.campusId ?? null]);
    }
    if (b.roomId && rIndex.has(b.roomId)) push(fixedR[rIndex.get(b.roomId)!]!, b.weekday, [s, e]);
    if (b.groupId && gIndex.has(b.groupId)) push(fixedG[gIndex.get(b.groupId)!]!, b.weekday, [s, e]);
  }
  const fixedMinutes = T.map((_, i) => [...fixedT[i]!.values()].flat().reduce((a, [s, e]) => a + e - s, 0));
  const overlaps = (a: number, b: number, c: number, d: number) => a < d && c < b;
  const teacherAvailable = (t: SchedTeacher, day: number, s: number, e: number) =>
    !t.availability.length || t.availability.some((w) => w.weekday === day && toMin(w.from) <= s && toMin(w.to) >= e);
  const roomCampus = R.map((r) => r.campusId);

  // ---------------------------------------------------------------- unary domains with reasons
  const vars: Var[] = [];
  const unscheduled: Unscheduled[] = [];
  G.forEach((g, gi) => {
    const qualified = T.map((t, ti) => ({ t, ti })).filter(({ t }) => (g.teacherId ? t.id === g.teacherId : t.programIds.includes(g.programId)));
    const campusRooms = R.map((r, ri) => ({ r, ri })).filter(({ r }) => r.campusId === g.campusId);
    const bigRooms = campusRooms.filter(({ r }) => r.capacity >= g.size);
    const rooms = bigRooms.filter(({ r }) => g.requiredEquipment.every((q) => r.equipment.includes(q)));
    const values: Value[] = [];
    let leaveRejected = 0;
    for (const day of o.days) {
      for (let s = dayStart; s + g.sessionMinutes <= dayEnd; s += o.stepMinutes) {
        const e = s + g.sessionMinutes;
        if ((fixedG[gi]!.get(day) ?? []).some(([a, b]) => overlaps(s, e, a, b))) continue;
        for (const { t, ti } of qualified) {
          if (!teacherAvailable(t, day, s, e)) continue;
          if ((fixedT[ti]!.get(day) ?? []).some(([a, b, c]) => overlaps(s, e, a, b) || (c && c !== g.campusId && overlaps(s - o.travelMinutes, e + o.travelMinutes, a, b)))) continue;
          if (t.maxWeeklyMinutes != null && fixedMinutes[ti]! + g.sessionMinutes > t.maxWeeklyMinutes) continue;
          if ((leaveT[ti]!.get(day) ?? []).some(([a, b]) => overlaps(s, e, a, b))) { leaveRejected++; continue; }
          for (const { ri } of rooms) {
            if ((fixedR[ri]!.get(day) ?? []).some(([a, b]) => overlaps(s, e, a, b))) continue;
            values.push({ day, s, e, t: ti, r: ri });
          }
        }
      }
    }
    for (let k = 0; k < g.sessionsPerWeek; k++) {
      if (values.length) { vars.push({ g: gi, k, values }); continue; }
      const reasons: string[] = [];
      if (!qualified.length) reasons.push(g.teacherId ? 'fixed_teacher_unknown' : 'no_qualified_teacher');
      if (!campusRooms.length) reasons.push('no_room_on_campus');
      else if (!bigRooms.length) reasons.push(`no_room_with_capacity:${g.size}`);
      else if (!rooms.length) reasons.push(`no_room_with_equipment:${g.requiredEquipment.join('+')}`);
      if (qualified.length && rooms.length) {
        const anyAvail = qualified.some(({ t }) => o.days.some((d) => {
          for (let s = dayStart; s + g.sessionMinutes <= dayEnd; s += o.stepMinutes) if (teacherAvailable(t, d, s, s + g.sessionMinutes)) return true;
          return false;
        }));
        if (!anyAvail) reasons.push('teacher_not_available');
        else if (qualified.every(({ t, ti }) => t.maxWeeklyMinutes != null && fixedMinutes[ti]! + g.sessionMinutes > t.maxWeeklyMinutes)) reasons.push('teacher_max_hours');
        else if (leaveRejected > 0) reasons.push('teacher_on_leave');
        else reasons.push('blocked_by_existing_classes');
      }
      if (g.sessionMinutes > dayEnd - dayStart) reasons.push('session_longer_than_day');
      unscheduled.push({ groupId: g.id, session: k, reasons });
    }
  });

  // ---------------------------------------------------------------- dynamic state
  const busyT = T.map(() => new Map<number, [number, number, number][]>()); // [s, e, roomIndex]
  const busyR = R.map(() => new Map<number, [number, number][]>());
  const busyGDays = G.map(() => new Map<number, number>()); // day -> count of sessions this week
  const minutesT = [...fixedMinutes];
  const assign: (Value | null)[] = vars.map(() => null);

  const feasible = (v: Var, x: Value): boolean => {
    const g = G[v.g]!;
    if ((busyGDays[v.g]!.get(x.day) ?? 0) > 0) return false; // one session per group per day
    const t = T[x.t]!;
    if (t.maxWeeklyMinutes != null && minutesT[x.t]! + (x.e - x.s) > t.maxWeeklyMinutes) return false;
    for (const [a, b, ri] of busyT[x.t]!.get(x.day) ?? []) {
      if (overlaps(x.s, x.e, a, b)) return false;
      if (roomCampus[ri] !== g.campusId && overlaps(x.s - o.travelMinutes, x.e + o.travelMinutes, a, b)) return false;
    }
    for (const [a, b] of busyR[x.r]!.get(x.day) ?? []) if (overlaps(x.s, x.e, a, b)) return false;
    return true;
  };
  const place = (vi: number, x: Value) => {
    assign[vi] = x;
    push(busyT[x.t]!, x.day, [x.s, x.e, x.r] as [number, number, number]);
    push(busyR[x.r]!, x.day, [x.s, x.e] as [number, number]);
    busyGDays[vars[vi]!.g]!.set(x.day, (busyGDays[vars[vi]!.g]!.get(x.day) ?? 0) + 1);
    minutesT[x.t]! += x.e - x.s;
  };
  const unplace = (vi: number) => {
    const x = assign[vi]!;
    const rm = <V extends number[]>(m: Map<number, V[]>, pred: (v: V) => boolean) => { const a = m.get(x.day)!; a.splice(a.findIndex(pred), 1); };
    rm(busyT[x.t]!, (v) => v[0] === x.s && v[1] === x.e && v[2] === x.r);
    rm(busyR[x.r]!, (v) => v[0] === x.s && v[1] === x.e);
    busyGDays[vars[vi]!.g]!.set(x.day, busyGDays[vars[vi]!.g]!.get(x.day)! - 1);
    minutesT[x.t]! -= x.e - x.s;
    assign[vi] = null;
  };

  // Soft cost of one value given the current state (lower is better).
  const prefCost = (v: Var, x: Value) => {
    const g = G[v.g]!;
    let c = 0;
    if (g.preferredWindows.length && !g.preferredWindows.some((w) => (w.weekday == null || w.weekday === x.day) && toMin(w.from) <= x.s && toMin(w.to) >= x.e)) c += 10;
    if (T[x.t]!.avoidWeekdays.includes(x.day)) c += 5;
    for (const [d, n] of busyGDays[v.g]!) if (n > 0 && Math.abs(d - x.day) === 1) c += 3;
    // Gap: distance to the teacher's nearest class that day (adjacent is free, isolated is mildly penalised).
    const day = busyT[x.t]!.get(x.day) ?? [];
    if (day.length) {
      const gap = Math.min(...day.map(([a, b]) => (x.s >= b ? x.s - b : a >= x.e ? a - x.e : 0)));
      c += Math.min(gap, 240) / 30;
    }
    return c;
  };

  // ---------------------------------------------------------------- construction with restarts
  const order = vars.map((_, i) => i).sort((a, b) => vars[a]!.values.length - vars[b]!.values.length);
  let restarts = 0, backtracks = 0;
  let best: (Value | null)[] = vars.map(() => null);
  let bestPlaced = -1;
  const constructBudget = o.timeBudgetMs * 0.6;
  const SAMPLE = 400;
  while (true) {
    for (let i = 0; i < vars.length; i++) if (assign[i]) unplace(i);
    let placed = 0;
    const seq = restarts === 0 ? order : [...order].sort((a, b) => vars[a]!.values.length * (0.7 + random() * 0.6) - vars[b]!.values.length * (0.7 + random() * 0.6));
    for (let pos = 0; pos < seq.length; pos++) {
      const vi = seq[pos]!;
      const v = vars[vi]!;
      // Sample candidate values (domains can be large), keep the cheapest feasible.
      let bestVal: Value | null = null, bestCost = Infinity;
      const n = v.values.length;
      const step = n > SAMPLE ? n / SAMPLE : 1;
      const off = Math.floor(random() * step);
      for (let j = off; j < n; j += step) {
        const x = v.values[Math.floor(j)]!;
        if (!feasible(v, x)) continue;
        const c = prefCost(v, x) + random() * 0.5;
        if (c < bestCost) { bestCost = c; bestVal = x; }
      }
      if (!bestVal && n > SAMPLE) {
        for (const x of v.values) if (feasible(v, x)) { bestVal = x; break; }
      }
      if (bestVal) { place(vi, bestVal); placed++; continue; }
      // Bounded backtracking: free one blocking placement and retry both.
      backtracks++;
      let repaired = false;
      for (const x of v.values.slice(0, 200)) {
        const blockers = assign.map((a, i) => ({ a, i })).filter(({ a, i }) => a && i !== vi && a.day === x.day && overlaps(a.s, a.e, x.s, x.e) && (a.t === x.t || a.r === x.r));
        if (blockers.length !== 1) continue;
        const bi = blockers[0]!.i;
        const old = assign[bi]!;
        unplace(bi);
        if (feasible(v, x)) {
          place(vi, x);
          const alt = vars[bi]!.values.find((y) => feasible(vars[bi]!, y));
          if (alt) { place(bi, alt); repaired = true; placed++; break; }
          unplace(vi);
        }
        place(bi, old);
      }
      if (!repaired && Date.now() - t0 > constructBudget) break;
    }
    if (placed > bestPlaced) { bestPlaced = placed; best = [...assign]; }
    if (placed === vars.length || Date.now() - t0 > constructBudget) break;
    restarts++;
  }
  for (let i = 0; i < vars.length; i++) if (assign[i]) unplace(i);
  best.forEach((x, i) => { if (x) place(i, x); });

  // ---------------------------------------------------------------- local improvement
  let improvements = 0;
  const constructMs = Date.now() - t0;
  const assigned = () => assign.map((a, i) => (a ? i : -1)).filter((i) => i >= 0);
  // Stop when the budget is used or nothing improved for a while.
  for (let idle = 0; Date.now() - t0 < o.timeBudgetMs && vars.length && idle < 3000; idle++) {
    const idx = assigned();
    if (!idx.length) break;
    const vi = idx[Math.floor(random() * idx.length)]!;
    const v = vars[vi]!;
    const cur = assign[vi]!;
    unplace(vi);
    const curCost = prefCost(v, cur);
    let pick: Value = cur, pickCost = curCost;
    for (let j = 0; j < 40; j++) {
      const x = v.values[Math.floor(random() * v.values.length)]!;
      if (!feasible(v, x)) continue;
      const c = prefCost(v, x);
      if (c < pickCost - 0.01) { pick = x; pickCost = c; }
    }
    place(vi, pick);
    if (pick !== cur) { improvements++; idle = 0; }
  }

  // ---------------------------------------------------------------- explain what is left
  vars.forEach((v, vi) => {
    if (assign[vi]) return;
    const blockers = new Map<string, number>();
    for (const x of v.values) {
      for (const [d, n] of busyGDays[v.g]!) if (n > 0 && d === x.day) blockers.set('group_already_that_day', (blockers.get('group_already_that_day') ?? 0) + 1);
      for (const [a, b] of busyT[x.t]!.get(x.day) ?? []) if (overlaps(x.s, x.e, a, b)) blockers.set(`teacher_busy:${T[x.t]!.name}`, (blockers.get(`teacher_busy:${T[x.t]!.name}`) ?? 0) + 1);
      for (const [a, b] of busyR[x.r]!.get(x.day) ?? []) if (overlaps(x.s, x.e, a, b)) blockers.set(`room_busy:${R[x.r]!.name}`, (blockers.get(`room_busy:${R[x.r]!.name}`) ?? 0) + 1);
      const t = T[x.t]!;
      if (t.maxWeeklyMinutes != null && minutesT[x.t]! + (x.e - x.s) > t.maxWeeklyMinutes) blockers.set(`teacher_max_hours:${t.name}`, (blockers.get(`teacher_max_hours:${t.name}`) ?? 0) + 1);
    }
    const reasons = [...blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
    unscheduled.push({ groupId: G[v.g]!.id, session: v.k, reasons: reasons.length ? reasons : ['no_feasible_slot'] });
  });

  const placements: Placement[] = [];
  vars.forEach((v, vi) => {
    const x = assign[vi];
    if (x) placements.push({ groupId: G[v.g]!.id, session: v.k, weekday: x.day, start: toHHMM(x.s), end: toHHMM(x.e), teacherId: T[x.t]!.id, roomId: R[x.r]!.id });
  });
  placements.sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start) || a.groupId.localeCompare(b.groupId));
  return {
    placements, unscheduled, score: scoreTimetable(inst, placements),
    stats: { ms: Date.now() - t0, constructMs, restarts, backtracks, improvements, variables: vars.length + unscheduled.filter((u) => !vars.some((v) => G[v.g]!.id === u.groupId)).length },
  };
}

/** Soft score of a timetable (lower is better), recomputed from scratch so manual edits are scored the same way. */
export function scoreTimetable(inst: SchedInstance, placements: Placement[]) {
  const G = new Map(inst.groups.map((g) => [g.id, g]));
  const T = new Map(inst.teachers.map((t) => [t.id, t]));
  let preference = 0, avoidedDays = 0, spread = 0, gaps = 0;
  for (const p of placements) {
    const g = G.get(p.groupId);
    if (g?.preferredWindows.length && !g.preferredWindows.some((w) => (w.weekday == null || w.weekday === p.weekday) && w.from <= p.start && w.to >= p.end)) preference++;
    if (T.get(p.teacherId)?.avoidWeekdays.includes(p.weekday)) avoidedDays++;
  }
  const byGroup = new Map<string, number[]>();
  for (const p of placements) byGroup.set(p.groupId, [...(byGroup.get(p.groupId) ?? []), p.weekday]);
  for (const days of byGroup.values()) { days.sort(); for (let i = 1; i < days.length; i++) if (days[i]! - days[i - 1]! === 1) spread++; }
  const byTeacherDay = new Map<string, Placement[]>();
  for (const p of placements) byTeacherDay.set(`${p.teacherId}:${p.weekday}`, [...(byTeacherDay.get(`${p.teacherId}:${p.weekday}`) ?? []), p]);
  for (const list of byTeacherDay.values()) {
    list.sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < list.length; i++) gaps += Math.max(0, toMin(list[i]!.start) - toMin(list[i - 1]!.end));
  }
  return { total: preference * 10 + avoidedDays * 5 + spread * 3 + Math.round(gaps / 30), preference, gaps, avoidedDays, spread };
}

/** Checks every hard rule for a (possibly hand-edited) timetable. An empty list means it can be published. */
export function validateTimetable(inst: SchedInstance, placements: Placement[]): Violation[] {
  const out: Violation[] = [];
  const o = inst.options;
  const G = new Map(inst.groups.map((g) => [g.id, g]));
  const T = new Map(inst.teachers.map((t) => [t.id, t]));
  const R = new Map(inst.rooms.map((r) => [r.id, r]));
  const ov = (a: string, b: string, c: string, d: string) => a < d && c < b;
  const minutes = new Map<string, number>();
  for (const b of inst.busy) if (b.teacherId && b.kind !== 'leave') minutes.set(b.teacherId, (minutes.get(b.teacherId) ?? 0) + toMin(b.end) - toMin(b.start));
  placements.forEach((p, i) => {
    const g = G.get(p.groupId), t = T.get(p.teacherId), r = R.get(p.roomId);
    if (!g || !t || !r) { out.push({ kind: 'unknown_reference', message: 'Unknown group, teacher or room', placements: [i] }); return; }
    if (toMin(p.end) - toMin(p.start) !== g.sessionMinutes) out.push({ kind: 'duration', message: `${g.name}: class must last ${g.sessionMinutes} minutes`, placements: [i] });
    if (!o.days.includes(p.weekday) || p.start < o.dayStart || p.end > o.dayEnd) out.push({ kind: 'school_hours', message: `${g.name}: outside school hours`, placements: [i] });
    if (r.campusId !== g.campusId) out.push({ kind: 'campus', message: `${g.name}: room ${r.name} is on another campus`, placements: [i] });
    if (r.capacity < g.size) out.push({ kind: 'capacity', message: `${g.name}: room ${r.name} holds ${r.capacity}, group needs ${g.size}`, placements: [i] });
    const missing = g.requiredEquipment.filter((q) => !r.equipment.includes(q));
    if (missing.length) out.push({ kind: 'equipment', message: `${g.name}: room ${r.name} lacks ${missing.join(', ')}`, placements: [i] });
    if (g.teacherId ? g.teacherId !== t.id : !t.programIds.includes(g.programId)) out.push({ kind: 'qualification', message: `${g.name}: ${t.name} is not assigned or qualified`, placements: [i] });
    if (t.availability.length && !t.availability.some((w) => w.weekday === p.weekday && w.from <= p.start && w.to >= p.end)) out.push({ kind: 'availability', message: `${g.name}: ${t.name} is not available then`, placements: [i] });
    for (const b of inst.busy) {
      if (b.weekday !== p.weekday || !ov(p.start, p.end, b.start, b.end)) continue;
      if (b.kind === 'leave') {
        if (b.teacherId === t.id) out.push({ kind: 'teacher_on_leave', message: `${g.name}: ${t.name} has approved leave then`, placements: [i] });
        continue;
      }
      if (b.teacherId === t.id || b.roomId === r.id || b.groupId === g.id) out.push({ kind: 'existing_class', message: `${g.name}: clashes with an existing class`, placements: [i] });
    }
    minutes.set(t.id, (minutes.get(t.id) ?? 0) + toMin(p.end) - toMin(p.start));
  });
  for (let i = 0; i < placements.length; i++) {
    for (let j = i + 1; j < placements.length; j++) {
      const a = placements[i]!, b = placements[j]!;
      if (a.weekday !== b.weekday) continue;
      const both = ov(a.start, a.end, b.start, b.end);
      if (both && a.teacherId === b.teacherId) out.push({ kind: 'teacher_clash', message: `${T.get(a.teacherId)?.name}: two classes at once`, placements: [i, j] });
      if (both && a.roomId === b.roomId) out.push({ kind: 'room_clash', message: `${R.get(a.roomId)?.name}: two classes at once`, placements: [i, j] });
      if (a.groupId === b.groupId) out.push({ kind: 'group_same_day', message: `${G.get(a.groupId)?.name}: two classes on the same day`, placements: [i, j] });
      if (!both && a.teacherId === b.teacherId && R.get(a.roomId)?.campusId !== R.get(b.roomId)?.campusId) {
        const gap = Math.max(toMin(b.start) - toMin(a.end), toMin(a.start) - toMin(b.end));
        if (gap < o.travelMinutes) out.push({ kind: 'travel_time', message: `${T.get(a.teacherId)?.name}: ${gap} min between campuses, needs ${o.travelMinutes}`, placements: [i, j] });
      }
    }
  }
  for (const [tid, m] of minutes) {
    const t = T.get(tid);
    if (t?.maxWeeklyMinutes != null && m > t.maxWeeklyMinutes) out.push({ kind: 'max_hours', message: `${t.name}: ${m} min per week, limit ${t.maxWeeklyMinutes}`, placements: placements.map((p, i) => (p.teacherId === tid ? i : -1)).filter((i) => i >= 0) });
  }
  return out;
}

/**
 * Synthetic benchmark the brief asks for: 50 teachers, 1,500 students, 80 groups, 15 rooms, 3 campuses, 25 programs.
 * Deterministic for a seed.
 */
export function benchmarkInstance(seed = 7, timeBudgetMs = 8000): SchedInstance {
  const r = rng(seed);
  const pick = <V>(a: V[]) => a[Math.floor(r() * a.length)]!;
  const campuses = ['c1', 'c2', 'c3'];
  const programs = Array.from({ length: 25 }, (_, i) => `p${i + 1}`);
  const rooms: SchedRoom[] = Array.from({ length: 15 }, (_, i) => ({
    id: `r${i + 1}`, name: `Room ${i + 1}`, campusId: campuses[i % 3]!, capacity: [18, 20, 22, 24, 26][Math.floor(i / 3)]!,
    equipment: i % 3 === 0 || i % 5 === 0 ? ['computers'] : [],
  }));
  const teachers: SchedTeacher[] = Array.from({ length: 50 }, (_, i) => {
    const own = new Set([programs[i % 25]!, programs[(i * 7 + 3) % 25]!]);
    if (r() < 0.5) own.add(pick(programs));
    return {
      id: `t${i + 1}`, name: `Teacher ${i + 1}`, programIds: [...own],
      availability: i % 4 === 0 ? [1, 2, 3, 4, 5].map((d) => ({ weekday: d, from: '14:00', to: '21:00' })) : [],
      maxWeeklyMinutes: 20 * 60, avoidWeekdays: i % 5 === 0 ? [6] : [],
    };
  });
  // 80 groups, 1,500 students: sizes 15-22 that add up exactly.
  const sizes = Array.from({ length: 80 }, (_, i) => 15 + (i % 8));
  let diff = 1500 - sizes.reduce((a, b) => a + b, 0);
  for (let i = 0; diff !== 0; i = (i + 1) % 80) { const d = Math.sign(diff); if (sizes[i]! + d >= 12 && sizes[i]! + d <= 24) { sizes[i]! += d; diff -= d; } }
  const groups: SchedGroup[] = sizes.map((size, i) => ({
    id: `g${i + 1}`, name: `Group ${i + 1}`, programId: programs[i % 25]!, campusId: campuses[i % 3]!, size,
    sessionsPerWeek: 2, sessionMinutes: i % 3 === 0 ? 120 : 90, requiredEquipment: i % 4 === 0 ? ['computers'] : [], teacherId: null,
    preferredWindows: i % 2 === 0 ? [{ from: '15:00', to: '20:00' }] : [],
  }));
  return { teachers, rooms, groups, busy: [], options: { days: [1, 2, 3, 4, 5, 6], dayStart: '08:00', dayEnd: '21:00', stepMinutes: 30, travelMinutes: 30, timeBudgetMs, seed } };
}

// ------------------------------------------------------------------ API inputs

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const window = z.object({ weekday: z.number().int().min(1).max(7).optional(), from: hhmm, to: hhmm }).refine((w) => w.to > w.from, { message: 'End after start' });
export const ScheduleSettingsInput = z.object({
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  dayStart: hhmm, dayEnd: hhmm, travelMinutes: z.number().int().min(0).max(240),
}).refine((v) => v.dayEnd > v.dayStart, { message: 'End after start', path: ['dayEnd'] });
export const RoomSchedulingInput = z.object({ equipment: z.array(z.string().trim().min(1).max(40)).max(20) });
export const TeacherSchedulingInput = z.object({
  availability: z.array(z.object({ weekday: z.number().int().min(1).max(7), from: hhmm, to: hhmm })).max(30),
  maxWeeklyMinutes: z.number().int().min(30).max(60 * 60).nullable(),
  avoidWeekdays: z.array(z.number().int().min(1).max(7)).max(7),
  programIds: z.array(z.string().uuid()).max(50),
});
export const GroupSchedulingInput = z.object({
  sessionsPerWeek: z.number().int().min(1).max(6),
  sessionMinutes: z.number().int().min(30).max(360).refine((m) => m % 15 === 0, 'Use steps of 15 minutes'),
  requiredEquipment: z.array(z.string().trim().min(1).max(40)).max(10),
  preferredWindows: z.array(window).max(14),
  teacherId: z.string().uuid().nullable(),
});
export const GenerateScheduleInput = z.object({
  name: z.string().trim().min(2).max(120),
  groupIds: z.array(z.string().uuid()).min(1).max(300),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timeBudgetMs: z.number().int().min(500).max(30000).default(5000),
  /** DEF-14: the same key (a retry or a double click) returns the draft already created instead of a second one. */
  idempotencyKey: z.string().min(8).max(100).optional(),
}).refine((v) => v.effectiveFrom <= v.effectiveTo, { message: 'End after start', path: ['effectiveTo'] });
export const EditPlacementInput = z.object({ weekday: z.number().int().min(1).max(7), start: hhmm, teacherId: z.string().uuid(), roomId: z.string().uuid() });
