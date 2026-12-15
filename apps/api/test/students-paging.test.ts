/** DEF-07: server-side pagination, stable order, exact totals and search across all eligible students (500+). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

/** 500 synthetic students: 250 in Prishtina, 250 in Prizren, with deliberately repeated names to test the tie-break. */
async function bulkStudents() {
  const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
  await c.connect();
  try {
    await c.query(`INSERT INTO students (org_id, campus_id, student_number, first_name, last_name, date_of_birth)
      SELECT $1, CASE WHEN i % 2 = 0 THEN $2::uuid ELSE $3::uuid END, 'PIL-' || lpad(i::text, 5, '0'),
             'Emri' || (i % 7), 'Mbiemri' || (i % 13), date '2010-01-01' + i
      FROM generate_series(1, 500) i`, [ctx.ids.orgA, ctx.ids.campusPristina, ctx.ids.campusPrizren]);
  } finally { await c.end(); }
}

async function allPages(c: Awaited<ReturnType<Ctx['as']>>, pageSize: number, q = '') {
  const first = (await c.get(`/v1/students?page=1&pageSize=${pageSize}${q}`)).body;
  const ids: string[] = first.items.map((s: any) => s.id);
  for (let page = 2; page <= first.pages; page++) ids.push(...(await c.get(`/v1/students?page=${page}&pageSize=${pageSize}${q}`)).body.items.map((s: any) => s.id));
  return { total: first.total as number, pages: first.pages as number, ids };
}

describe('DEF-07 student list pagination', () => {
  it('reaches every authorized student exactly once across pages, with exact totals per scope', async () => {
    await bulkStudents();
    const admin = await ctx.as('admin@scantech.test');
    const a = await allPages(admin, 50);
    expect(a.total).toBe(503); // 500 + the three seeded students
    expect(a.pages).toBe(11);
    expect(a.ids).toHaveLength(503);
    expect(new Set(a.ids).size).toBe(503);
    // Same result with another page size (stable order).
    const b = await allPages(admin, 37);
    expect(b.ids).toEqual(a.ids);

    // The Prizren branch manager: exactly its 250, each once.
    const branch = await ctx.as('prizren.manager@scantech.test');
    const p = await allPages(branch, 50);
    expect(p.total).toBe(250);
    expect(new Set(p.ids).size).toBe(250);
    // The director sees everything.
    expect((await allPages(await ctx.as('manager@scantech.test'), 100)).total).toBe(503);

    // Search covers all eligible records, not only the first page.
    const last = (await admin.get('/v1/students?q=PIL-00499')).body;
    expect(last.map((s: any) => s.studentNumber)).toEqual(['PIL-00499']);
    // Odd numbers are in Prizren: the branch finds 499 but not 498 (Prishtina).
    expect((await branch.get('/v1/students?q=PIL-00499')).body).toHaveLength(1);
    expect((await branch.get('/v1/students?q=PIL-00498')).body).toEqual([]);
  });

  it('returns the full unpaged list with its total instead of cutting at 200', async () => {
    await bulkStudents();
    const admin = await ctx.as('admin@scantech.test');
    const res = await ctx.app.inject({ method: 'GET', url: '/v1/students', headers: { authorization: `Bearer ${admin.token}` } });
    expect(res.json()).toHaveLength(503);
    expect(res.headers['x-total-count']).toBe('503');
    expect(res.headers['x-truncated']).toBeUndefined();
    expect((await admin.get('/v1/students?page=0&pageSize=9999')).body).toMatchObject({ page: 1, pageSize: 200, total: 503 });
  });
});
