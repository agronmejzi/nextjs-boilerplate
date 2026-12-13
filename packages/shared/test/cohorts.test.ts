import { describe, expect, it } from 'vitest';
import { proposeCohorts, unmetPreferences, balancedSizes, type Applicant, type CohortParams } from '../src/cohorts';

const A = (i: number, x: Partial<Applicant> = {}): Applicant => ({
  id: `a${i}`, name: `Applicant ${i}`, campusId: 'pr', level: 'beginner', age: 20, availability: [], togetherWith: null, priority: i, ...x,
});
const base: CohortParams = { capacity: 16, maxCohorts: 3, minSize: 6, ageBands: false, slots: [], defaultCampusId: null };

describe('group formation', () => {
  it('splits 47 compatible applicants over three rooms of 16 as 16, 16 and 15', () => {
    const r = proposeCohorts(Array.from({ length: 47 }, (_, i) => A(i)), base);
    expect(r.cohorts.map((c) => c.members.length)).toEqual([16, 16, 15]);
    expect(r.waitlisted).toEqual([]);
    expect(balancedSizes(47, 3)).toEqual([16, 16, 15]);
  });

  it('waitlists the latest applicants when there is no room, and small pools', () => {
    const r = proposeCohorts([...Array.from({ length: 50 }, (_, i) => A(i)), A(100, { level: 'advanced' }), A(101, { level: 'advanced' })], base);
    expect(r.cohorts.map((c) => c.members.length)).toEqual([16, 16, 16]);
    expect(r.waitlisted.filter((w) => w.reason === 'no_capacity').map((w) => w.applicantId)).toEqual(['a48', 'a49']);
    expect(r.waitlisted.filter((w) => w.reason === 'too_few_for_cohort').map((w) => w.applicantId).sort()).toEqual(['a100', 'a101']);
  });

  it('keeps campuses, levels and age bands apart and places open-campus applicants in the largest pool', () => {
    const list = [
      ...Array.from({ length: 10 }, (_, i) => A(i, { campusId: 'pr' })),
      ...Array.from({ length: 8 }, (_, i) => A(20 + i, { campusId: 'pz' })),
      ...Array.from({ length: 7 }, (_, i) => A(40 + i, { campusId: 'pr', age: 14 })),
      A(60, { campusId: null }),
    ];
    const r = proposeCohorts(list, { ...base, maxCohorts: 5, ageBands: true });
    const pr = r.cohorts.find((c) => c.campusId === 'pr' && c.ageBand === 'adult')!;
    expect(pr.members).toContain('a60');
    expect(r.cohorts.find((c) => c.ageBand === 'teen')!.members).toHaveLength(7);
    expect(r.cohorts.find((c) => c.campusId === 'pz')!.members).toHaveLength(8);
  });

  it('chooses slots people can attend and reports unmet preferences', () => {
    const mon = { weekday: 1, from: '16:00', to: '20:00' };
    const sat = { weekday: 6, from: '09:00', to: '13:00' };
    const list = [
      ...Array.from({ length: 9 }, (_, i) => A(i, { availability: [mon] })),
      ...Array.from({ length: 9 }, (_, i) => A(10 + i, { availability: [sat] })),
      A(30, { availability: [{ weekday: 3, from: '10:00', to: '11:00' }] }),
      A(31, { togetherWith: 'a0', availability: [sat] }),
    ];
    const slots = [{ weekday: 1, start: '17:00', end: '19:00' }, { weekday: 6, start: '10:00', end: '12:00' }, { weekday: 4, start: '08:00', end: '10:00' }];
    const r = proposeCohorts(list, { ...base, capacity: 12, maxCohorts: 2, slots });
    expect(r.cohorts.map((c) => c.slot!.weekday).sort()).toEqual([1, 6]);
    const monC = r.cohorts.find((c) => c.slot!.weekday === 1)!;
    expect(Array.from({ length: 9 }, (_, i) => `a${i}`).every((id) => monC.members.includes(id))).toBe(true);
    const unmet = Object.fromEntries(r.unmet.map((u) => [u.applicantId, u.kinds]));
    expect(unmet.a30).toEqual(['availability']);
    expect(unmet.a31).toEqual(['together']);
    // Moving a31 next to a0 trades the friend preference for the availability one.
    const moved = r.cohorts.map((c) => ({ ...c, members: c.members.filter((m) => m !== 'a31') }));
    moved.find((c) => c.slot!.weekday === 1)!.members.push('a31');
    const again = unmetPreferences(moved, new Map(list.map((a) => [a.id, a])));
    expect(again.find((u) => u.applicantId === 'a31')!.kinds).toEqual(['availability']);
  });
});
