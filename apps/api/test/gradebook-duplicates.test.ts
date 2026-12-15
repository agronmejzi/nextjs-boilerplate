/** DEF-16: a student with a completed and a new active enrollment in the same group appears once in the grade register. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { FRIDAY, publishWeekly, setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('DEF-16 grade register without duplicates', () => {
  it('lists the student once, attributes the grade once and keeps both enrollments', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const first = await admin.post(`/v1/students/${ctx.ids.studentElira}/enrollments`, { groupId: ctx.ids.groupPython, startDate: '2026-09-01' });
    expect(first.status).toBe(201);
    // The first enrollment is completed (history), then she enrolls again in the same group.
    const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await c.connect();
    await c.query(`UPDATE enrollments SET status = 'completed', end_date = '2026-12-20' WHERE student_id = $1 AND group_id = $2`, [ctx.ids.studentElira, ctx.ids.groupPython]);
    await c.end();
    expect((await admin.post(`/v1/students/${ctx.ids.studentElira}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY })).status).toBe(201);
    await admin.post(`/v1/students/${ctx.ids.studentDren}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
    await publishWeekly(admin, { groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5, start: '17:00', end: '18:00', from: FRIDAY, to: FRIDAY });

    const teacher = await ctx.as('teacher@scantech.test');
    const hw = await teacher.post(`/v1/groups/${ctx.ids.groupPython}/assessments`, { kind: 'homework', title: 'Kalkulatori', dueAt: '2027-01-12T22:00:00Z', publish: true });
    expect(hw.status).toBe(201);
    const student = await ctx.as('student@scantech.test');
    expect((await student.post(`/v1/assessments/${hw.body.id}/submissions`, { body: 'Kodi im' })).status).toBe(201);

    const book = (await teacher.get(`/v1/assessments/${hw.body.id}/gradebook`)).body;
    const elira = book.rows.filter((r: any) => r.studentId === ctx.ids.studentElira);
    expect(elira).toHaveLength(1);
    expect(elira[0]).toMatchObject({ submissionBody: 'Kodi im', enrollmentStatus: 'active' });
    expect(book.rows).toHaveLength(2);

    expect((await teacher.post(`/v1/assessments/${hw.body.id}/grades`, { grades: [{ studentId: ctx.ids.studentElira, score: 5 }] })).status).toBe(200);
    const after = (await teacher.get(`/v1/assessments/${hw.body.id}/gradebook`)).body.rows.filter((r: any) => r.studentId === ctx.ids.studentElira);
    expect(after).toHaveLength(1);
    expect(after[0].score).toBe(5);

    // The student portal shows the group once; both enrollments remain in the records.
    const mine = (await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body;
    expect(mine.subjects.filter((g: any) => g.groupId === ctx.ids.groupPython)).toHaveLength(1);
    const detail = (await admin.get(`/v1/students/${ctx.ids.studentElira}`)).body;
    expect(detail.enrollments.filter((e: any) => e.groupId === ctx.ids.groupPython).map((e: any) => e.status).sort()).toEqual(['active', 'completed']);
  });
});
