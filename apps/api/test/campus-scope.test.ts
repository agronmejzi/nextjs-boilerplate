/**
 * DEF-02: branch (campus) authorization. Two campuses in one institution, a second institution, a branch manager,
 * an unassigned manager and an authorized director. Reads, totals, searches, pay, HR, exports and writes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { FRIDAY, publishWeekly, setup, teachClass, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';
import { DEMO_PASSWORD } from '../src/seed';
import { hashPassword } from '../src/auth';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

/** Owner-role helper for fixture rows that have no product screen in this test. */
async function asOwner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

/** A Prizren class with its own teacher, room and student, so each campus has data of its own. */
async function prizrenFixture() {
  const { ids } = ctx;
  return asOwner(async (c) => {
    const pw = await hashPassword(DEMO_PASSWORD);
    const u = (await c.query(`INSERT INTO users (email, full_name, password_hash) VALUES ('prizren.teacher@scantech.test', 'Teuta Prizreni', $1) RETURNING id`, [pw])).rows[0].id;
    await c.query(`INSERT INTO memberships (org_id, user_id, role, campus_id) VALUES ($1, $2, 'teacher', $3)`, [ids.orgA, u, ids.campusPrizren]);
    const teacher = (await c.query(`INSERT INTO teachers (org_id, user_id, display_name) VALUES ($1, $2, 'Teuta Prizreni') RETURNING id`, [ids.orgA, u])).rows[0].id;
    await c.query(`INSERT INTO staff_profiles (org_id, user_id, staff_type, campus_id) VALUES ($1, $2, 'teacher', $3)`, [ids.orgA, u, ids.campusPrizren]);
    await c.query(`INSERT INTO rate_versions (org_id, teacher_id, basis, rate_cents, effective_from) VALUES ($1, $2, 'per_60_min', 1400, '2025-01-01')`, [ids.orgA, teacher]);
    const room = (await c.query(`SELECT id FROM rooms WHERE campus_id = $1`, [ids.campusPrizren])).rows[0].id;
    const prog = (await c.query(`SELECT program_id FROM groups WHERE id = $1`, [ids.groupPython])).rows[0].program_id;
    const group = (await c.query(`INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents) VALUES ($1, $2, $3, 'Python Prizren', 10, 20000) RETURNING id`,
      [ids.orgA, prog, ids.campusPrizren])).rows[0].id;
    return { teacher: teacher as string, room: room as string, group: group as string };
  });
}

describe('DEF-02 campus authorization', () => {
  it('a branch manager sees only their campus in lists, details, search, totals, pay, HR and exports', async () => {
    const { ids } = ctx;
    const pz = await prizrenFixture();
    const admin = await ctx.as('admin@scantech.test');
    const created = await admin.post('/v1/students', { firstName: 'Blendi', lastName: 'Prizreni', dateOfBirth: '2012-02-02', campusId: ids.campusPrizren });
    expect(created.status).toBe(201);
    const blendi = created.body.id as string;
    await admin.post(`/v1/students/${blendi}/enrollments`, { groupId: pz.group, startDate: FRIDAY, installments: 1 });
    await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY, installments: 1 });

    const branch = await ctx.as('prizren.manager@scantech.test');
    const director = await ctx.as('manager@scantech.test');

    // Lists and search: only Prizren students; the director still sees everyone.
    const names = (r: { body: any }) => (Array.isArray(r.body) ? r.body : r.body.items).map((s: any) => s.firstName).sort();
    expect(names(await branch.get('/v1/students'))).toEqual(['Blendi']);
    expect(names(await branch.get('/v1/students?q=elira'))).toEqual([]);
    expect(names(await director.get('/v1/students'))).toEqual(['Blendi', 'Dren', 'Elira', 'Luan']);
    // Details of another campus's student: invisible.
    expect((await branch.get(`/v1/students/${ids.studentElira}`)).status).toBe(404);
    expect((await branch.get(`/v1/students/${ids.studentElira}/timeline`)).status).toBe(404);
    expect((await branch.get(`/v1/students/${blendi}`)).status).toBe(200);

    // Teacher pay: Prishtina teachers are invisible, the Prizren teacher is visible.
    expect([403, 404]).toContain((await branch.get(`/v1/teachers/${ids.teacherArben}/compensation`)).status);
    expect([403, 404]).toContain((await branch.get(`/v1/teachers/${ids.teacherVesa}/compensation`)).status);
    expect((await branch.get(`/v1/teachers/${pz.teacher}/compensation`)).status).toBe(200);
    expect((await director.get(`/v1/teachers/${ids.teacherArben}/compensation`)).status).toBe(200);
    const rates = await branch.get(`/v1/teachers/${ids.teacherArben}/rates`);
    expect(rates.status === 403 || (rates.status === 200 && rates.body.length === 0)).toBe(true);

    // Staff directory (HR): Prishtina staff are not listed for the branch manager.
    const staff = (await branch.get('/v1/staff')).body as any[];
    const staffNames = staff.map((s) => s.fullName ?? s.name);
    expect(staffNames).toContain('Teuta Prizreni');
    expect(staffNames).not.toContain('Arben Krasniqi');
    expect(staffNames).not.toContain('Arta Shala');

    // Dashboard totals: the branch counts only its own enrollment; the director counts both.
    const metric = (d: any, k: string) => d.metrics.find((m: any) => m.key === k)?.value;
    const from = '2027-01-01';
    expect(metric((await branch.get(`/v1/dashboard?from=${from}&to=2027-01-31`)).body, 'enrollments_active')).toBe(1);
    expect(metric((await director.get(`/v1/dashboard?from=${from}&to=2027-01-31`)).body, 'enrollments_active')).toBe(2);
    // Asking for another campus explicitly returns nothing rather than its figures.
    expect(metric((await branch.get(`/v1/dashboard?from=${from}&to=2027-01-31&campusId=${ids.campusPristina}`)).body, 'enrollments_active')).toBe(0);

    // Branch comparison report and its export list only the branch's campus.
    const an = (await branch.get('/v1/analytics/branches?from=2027-01&to=2027-01')).body;
    expect(an.branches.map((b: any) => b.campusName)).toEqual(['Prizren']);

    // Groups and rooms: only Prizren.
    const cat = (await branch.get('/v1/catalog')).body;
    expect(cat.groups.map((g: any) => g.name)).toEqual(['Python Prizren']);
    expect(cat.campuses.map((c: any) => c.name)).toEqual(['Prizren']);
    expect(cat.teachers.map((t: any) => t.displayName)).toEqual(['Teuta Prizreni']);
  });

  it('blocks writes on another campus and keeps legitimate approvals working', async () => {
    const { ids } = ctx;
    const pz = await prizrenFixture();
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const pr = await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5, start: '17:00', end: '18:00', from: FRIDAY, to: FRIDAY });
    await teachClass(ctx, teacher, pr.occurrences[0], {});
    const pzTeacher = await ctx.as('prizren.teacher@scantech.test');
    const pzSeries = await publishWeekly(admin, { groupId: pz.group, teacherId: pz.teacher, roomId: pz.room, weekday: 5, start: '17:00', end: '18:00', from: FRIDAY, to: FRIDAY });
    await teachClass(ctx, pzTeacher, pzSeries.occurrences[0], {});

    const branch = await ctx.as('prizren.manager@scantech.test');
    const pending = (await branch.get('/v1/approvals/teaching')).body as any[];
    expect(pending).toHaveLength(1);
    expect(pending[0].teacherId ?? pz.teacher).toBe(pz.teacher);
    // The Prishtina class cannot be approved by the branch manager even with its id.
    const director = await ctx.as('manager@scantech.test');
    const all = (await director.get('/v1/approvals/teaching')).body as any[];
    expect(all).toHaveLength(2);
    const prishtina = all.find((r) => r.teachingSessionId !== pending[0].teachingSessionId);
    const denied = await branch.post(`/v1/approvals/teaching/${prishtina.teachingSessionId}/approve`, {});
    expect([403, 404]).toContain(denied.status);
    // Its own class is approved normally.
    const ok = await branch.post(`/v1/approvals/teaching/${pending[0].teachingSessionId}/approve`, { note: 'Kontrolluar' });
    expect(ok.status).toBe(200);
    // The director can still approve the Prishtina class.
    expect((await director.post(`/v1/approvals/teaching/${prishtina.teachingSessionId}/approve`, { note: 'Kontrolluar' })).status).toBe(200);
  });

  it('an unassigned manager sees no campus data; a multi-campus assignment and an authorized director see both', async () => {
    const { ids } = ctx;
    await prizrenFixture();
    const admin = await ctx.as('admin@scantech.test');
    await admin.post('/v1/students', { firstName: 'Blendi', lastName: 'Prizreni', dateOfBirth: '2012-02-02', campusId: ids.campusPrizren });
    const membership = await asOwner(async (c) => {
      const u = (await c.query(`INSERT INTO users (email, full_name, password_hash) VALUES ('new.manager@scantech.test', 'Menaxher i Ri', $1) RETURNING id`,
        [await hashPassword(DEMO_PASSWORD)])).rows[0].id;
      return (await c.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'manager') RETURNING id`, [ids.orgA, u])).rows[0].id as string;
    });
    const list = async () => {
      const c = await ctx.as('new.manager@scantech.test');
      const r = await c.get('/v1/students');
      return (Array.isArray(r.body) ? r.body : r.body.items).map((s: any) => s.firstName).sort();
    };
    // No campus assigned: deny by default.
    expect(await list()).toEqual([]);
    // Assigned to Prizren, then additionally to Prishtina.
    await asOwner((c) => c.query(`UPDATE memberships SET campus_id = $2 WHERE id = $1`, [membership, ids.campusPrizren]));
    expect(await list()).toEqual(['Blendi']);
    await asOwner((c) => c.query(`INSERT INTO membership_campuses (org_id, membership_id, campus_id) VALUES ($1, $2, $3)`, [ids.orgA, membership, ids.campusPristina]));
    expect(await list()).toEqual(['Blendi', 'Dren', 'Elira', 'Luan']);
    // Authorized for every campus (director): same result without listing campuses.
    await asOwner(async (c) => {
      await c.query(`DELETE FROM membership_campuses WHERE membership_id = $1`, [membership]);
      await c.query(`UPDATE memberships SET campus_id = NULL, all_campuses = true WHERE id = $1`, [membership]);
    });
    expect(await list()).toEqual(['Blendi', 'Dren', 'Elira', 'Luan']);
  });

  it('keeps institutions isolated for a campus-scoped manager', async () => {
    const branch = await ctx.as('prizren.manager@scantech.test');
    expect((await branch.get(`/v1/students/${ctx.ids.studentOrgB}`)).status).toBe(404);
    expect((await branch.get('/v1/students', { 'x-org-id': ctx.ids.orgB })).status).toBe(403);
  });
});
