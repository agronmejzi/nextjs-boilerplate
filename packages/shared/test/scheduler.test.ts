import { describe, expect, it } from 'vitest';
import { benchmarkInstance, solveTimetable, validateTimetable, type SchedInstance } from '../src';

const small = (): SchedInstance => ({
  teachers: [
    { id: 'ana', name: 'Ana', programIds: ['py'], availability: [], maxWeeklyMinutes: null, avoidWeekdays: [] },
    { id: 'ben', name: 'Ben', programIds: ['web'], availability: [{ weekday: 1, from: '16:00', to: '20:00' }, { weekday: 3, from: '16:00', to: '20:00' }], maxWeeklyMinutes: 240, avoidWeekdays: [] },
  ],
  rooms: [
    { id: 'lab', name: 'Lab', campusId: 'pr', capacity: 16, equipment: ['computers'] },
    { id: 'r2', name: 'Room 2', campusId: 'pr', capacity: 20, equipment: [] },
    { id: 'pz', name: 'Prizren 1', campusId: 'pz', capacity: 16, equipment: ['computers'] },
  ],
  groups: [
    { id: 'py1', name: 'Python A', programId: 'py', campusId: 'pr', size: 16, sessionsPerWeek: 2, sessionMinutes: 120, requiredEquipment: ['computers'], teacherId: null, preferredWindows: [{ from: '17:00', to: '20:00' }] },
    { id: 'py2', name: 'Python Prizren', programId: 'py', campusId: 'pz', size: 14, sessionsPerWeek: 2, sessionMinutes: 90, requiredEquipment: [], teacherId: null, preferredWindows: [] },
    { id: 'web1', name: 'Web B', programId: 'web', campusId: 'pr', size: 18, sessionsPerWeek: 2, sessionMinutes: 120, requiredEquipment: [], teacherId: null, preferredWindows: [] },
  ],
  busy: [{ roomId: 'lab', weekday: 1, start: '17:00', end: '19:00' }],
  options: { days: [1, 2, 3, 4, 5], dayStart: '08:00', dayEnd: '21:00', stepMinutes: 30, travelMinutes: 45, timeBudgetMs: 1500, seed: 3 },
});

describe('timetable solver', () => {
  it('places every class without breaking a hard rule and honours preferences', () => {
    const inst = small();
    const r = solveTimetable(inst);
    expect(r.unscheduled).toEqual([]);
    expect(r.placements).toHaveLength(6);
    expect(validateTimetable(inst, r.placements)).toEqual([]);
    // Equipment, availability and the existing lab booking.
    for (const p of r.placements.filter((x) => x.groupId === 'py1')) {
      expect(p.roomId).toBe('lab');
      expect(p.start >= '17:00' && p.end <= '20:00').toBe(true);
      expect(p.weekday === 1 && p.start < '19:00').toBe(false);
    }
    expect(r.placements.filter((x) => x.groupId === 'web1').every((p) => [1, 3].includes(p.weekday) && p.start >= '16:00')).toBe(true);
    expect(new Set(r.placements.filter((x) => x.groupId === 'py2').map((p) => p.weekday)).size).toBe(2);
  });

  it('explains infeasible classes instead of failing silently', () => {
    const inst = small();
    inst.groups.push(
      { id: 'big', name: 'Big', programId: 'py', campusId: 'pr', size: 30, sessionsPerWeek: 1, sessionMinutes: 90, requiredEquipment: [], teacherId: null, preferredWindows: [] },
      { id: 'chem', name: 'Chemistry', programId: 'chem', campusId: 'pr', size: 10, sessionsPerWeek: 1, sessionMinutes: 90, requiredEquipment: ['fume_hood'], teacherId: null, preferredWindows: [] },
      { id: 'web2', name: 'Web C', programId: 'web', campusId: 'pr', size: 10, sessionsPerWeek: 1, sessionMinutes: 120, requiredEquipment: [], teacherId: null, preferredWindows: [] },
    );
    const r = solveTimetable(inst);
    const why = Object.fromEntries(r.unscheduled.map((u) => [u.groupId, u.reasons]));
    expect(why.big).toContain('no_room_with_capacity:30');
    expect(why.chem).toEqual(expect.arrayContaining(['no_qualified_teacher', 'no_room_with_equipment:fume_hood']));
    // Ben's 240 weekly minutes are used by Web B, so Web C cannot be placed and the reason names the limit.
    expect(why.web2?.[0]).toMatch(/teacher_max_hours:Ben|teacher_busy:Ben/);
    expect(validateTimetable(inst, r.placements)).toEqual([]);
  });

  it('flags hand edits that break rules, including travel time between campuses', () => {
    const inst = small();
    const r = solveTimetable(inst);
    const edited = r.placements.map((p) => ({ ...p }));
    const a = edited.find((p) => p.groupId === 'py1')!;
    const b = edited.find((p) => p.groupId === 'py2')!;
    // Python Prizren straight after Python A, same teacher, other campus: no time to travel.
    const endMin = Number(a.end.slice(0, 2)) * 60 + Number(a.end.slice(3)) + 90;
    Object.assign(b, { weekday: a.weekday, start: a.end, end: `${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`, teacherId: 'ana' });
    const kinds = validateTimetable(inst, edited).map((v) => v.kind);
    expect(kinds).toContain('travel_time');
    const c = edited.find((p) => p.groupId === 'web1')!;
    c.roomId = 'lab';
    c.weekday = 1; c.start = '17:00'; c.end = '19:00';
    expect(validateTimetable(inst, edited).map((v) => v.kind)).toEqual(expect.arrayContaining(['capacity', 'existing_class']));
  });

  it('solves the benchmark of 50 teachers, 1,500 students, 80 groups, 15 rooms, 3 campuses, 25 programs', () => {
    const inst = benchmarkInstance(7, 8000);
    expect(inst.teachers).toHaveLength(50);
    expect(inst.groups).toHaveLength(80);
    expect(inst.groups.reduce((a, g) => a + g.size, 0)).toBe(1500);
    expect(inst.rooms).toHaveLength(15);
    expect(new Set(inst.rooms.map((r) => r.campusId)).size).toBe(3);
    expect(new Set(inst.groups.map((g) => g.programId)).size).toBe(25);
    const r = solveTimetable(inst);
    console.log(`benchmark: ${r.placements.length} classes placed in ${r.stats.ms} ms (construction ${r.stats.constructMs} ms), score ${r.score.total}`);
    expect(r.unscheduled).toEqual([]);
    expect(r.placements).toHaveLength(160);
    expect(validateTimetable(inst, r.placements)).toEqual([]);
    expect(r.stats.ms).toBeLessThan(8000);
  });
});
