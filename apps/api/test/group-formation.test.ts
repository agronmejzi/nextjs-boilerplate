/** Requirement 37: propose balanced cohorts from the waitlist, review and edit, then approve to create groups. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const mon = { weekday: 1, from: '16:00', to: '20:00' };
const sat = { weekday: 6, from: '09:00', to: '14:00' };

describe('group formation', () => {
  it('proposes 16/16/15 for 47 applicants, shows unmet preferences and waitlist, and needs review to create groups', async () => {
    const { ids } = ctx;
    const manager = await ctx.as('manager@scantech.test');
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.get('/v1/waitlist')).status).toBe(403);
    const py = (await admin.get('/v1/schedule/generator/resources')).body.programs.find((p: any) => p.name === 'Programim në Python').id;

    const add = (i: number, extra: object = {}) => manager.post('/v1/waitlist', {
      programId: py, campusId: ids.campusPristina, level: 'beginner', firstName: `Aplikant${i}`, lastName: 'Test',
      dateOfBirth: '2005-03-01', availability: i % 3 === 0 ? [sat] : [], ...extra,
    });
    const first = (await add(0)).body.id;
    for (let i = 1; i < 46; i++) expect((await add(i)).status).toBe(201);
    // An existing student who can only come on Mondays and wants to study with the first applicant (Saturdays only).
    expect((await add(46, { firstName: 'Luan', studentId: ids.studentLuan, togetherWithId: first, availability: [mon] })).status).toBe(201);
    expect((await add(47, { studentId: ids.studentLuan })).body.error.code).toBe('already_waiting');
    // Two advanced applicants are too few for a cohort of their own.
    await add(60, { level: 'advanced' }); await add(61, { level: 'advanced' });

    const slots = [{ weekday: 1, start: '17:00', end: '19:00' }, { weekday: 6, start: '10:00', end: '12:00' }, { weekday: 1, start: '18:00', end: '20:00' }];
    const created = await manager.post('/v1/cohort-proposals', { programId: py, capacity: 16, maxCohorts: 3, minSize: 6, slots, startDate: '2027-02-01', namePrefix: 'Python Pranverë', feeCents: 30000 });
    expect(created.status).toBe(201);
    const view = (await manager.get(`/v1/cohort-proposals/${created.body.id}`)).body;
    expect(view.cohorts.map((c: any) => c.members.length).sort()).toEqual([15, 16, 16]);
    expect(view.cohorts.map((c: any) => c.name)).toEqual(['Python Pranverë A', 'Python Pranverë B', 'Python Pranverë C']);
    expect(view.waitlisted.map((w: any) => w.reason)).toEqual(['too_few_for_cohort', 'too_few_for_cohort']);
    const luan = Object.entries(view.applicants).find(([, a]: any) => a.studentId === ids.studentLuan)![0];
    // Luan can only come on Monday; the first applicant only on Saturday: the pairing cannot be honoured.
    expect(view.unmet).toEqual([{ applicantId: luan, kinds: ['together'] }]);
    expect(view.cohorts.find((c: any) => c.members.includes(first)).slot.weekday).toBe(6);
    expect(view.cohorts.find((c: any) => c.members.includes(luan)).slot.weekday).toBe(1);

    // Staff edits: a full cohort refuses another member; an applicant can be sent back to the waitlist.
    const full = view.cohorts.findIndex((c: any) => c.members.length === 16 && !c.members.includes(luan));
    expect((await manager.post(`/v1/cohort-proposals/${created.body.id}/move`, { applicantId: luan, cohort: full })).body.error.code).toBe('cohort_full');
    expect((await manager.post(`/v1/cohort-proposals/${created.body.id}/move`, { applicantId: first, cohort: null })).status).toBe(200);
    const after = (await manager.get(`/v1/cohort-proposals/${created.body.id}`)).body;
    expect(after.waitlisted.map((w: any) => w.reason)).toContain('manual');
    expect(after.cohorts.flatMap((c: any) => c.members)).toHaveLength(46);

    // Review: a manager may propose but not create groups; another tenant cannot see it.
    expect((await manager.post(`/v1/cohort-proposals/${created.body.id}/approve`, {})).status).toBe(403);
    const other = await ctx.as('admin@demo-two.test');
    expect((await other.get(`/v1/cohort-proposals/${created.body.id}`)).status).toBe(404);
    const ok = await admin.post(`/v1/cohort-proposals/${created.body.id}/approve`, {});
    expect(ok.status).toBe(200);
    expect(ok.body.groupIds).toHaveLength(3);
    expect(ok.body.enrolled).toBe(1);
    expect((await admin.post(`/v1/cohort-proposals/${created.body.id}/approve`, {})).body.error.code).toBe('not_draft');

    const groups = (await admin.get('/v1/schedule/generator/resources')).body.groups.filter((g: any) => g.name.startsWith('Python Pranverë'));
    expect(groups.map((g: any) => g.capacity)).toEqual([16, 16, 16]);
    expect(groups.find((g: any) => g.preferredWindows[0]?.from === '10:00')).toBeTruthy();
    const placed = (await manager.get(`/v1/waitlist?programId=${py}&status=placed`)).body;
    expect(placed).toHaveLength(46);
    const waiting = (await manager.get(`/v1/waitlist?programId=${py}&status=waiting`)).body;
    expect(waiting.map((w: any) => w.firstName).sort()).toEqual(['Aplikant0', 'Aplikant60', 'Aplikant61']);
    expect(waiting[0].age).toBeGreaterThanOrEqual(18);
  });

  it('discarding returns applicants to the waitlist and a changed applicant makes approval stale', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const py = (await admin.get('/v1/schedule/generator/resources')).body.programs.find((p: any) => p.name === 'Programim në Python').id;
    const made: string[] = [];
    for (let i = 0; i < 8; i++) made.push((await admin.post('/v1/waitlist', { programId: py, campusId: ids.campusPristina, firstName: `A${i}`, lastName: 'B' })).body.id);
    const body = { programId: py, capacity: 10, maxCohorts: 1, startDate: '2027-02-01', namePrefix: 'Py', feeCents: 0 };
    const a = (await admin.post('/v1/cohort-proposals', body)).body.id;
    expect((await admin.post('/v1/cohort-proposals', body)).body.error.code).toBe('no_applicants');
    expect((await admin.post(`/v1/cohort-proposals/${a}/discard`, {})).status).toBe(200);
    const b = (await admin.post('/v1/cohort-proposals', body)).body.id;
    expect((await admin.patch(`/v1/waitlist/${made[0]}`, { status: 'withdrawn' })).status).toBe(200);
    expect((await admin.post(`/v1/cohort-proposals/${b}/approve`, {})).body.error.code).toBe('stale_proposal');
  });
});
