/** Requirement 50: institution templates on a shared core (terminology, grading, guardianship, year and billing model). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('institution templates', () => {
  it('the pilot runs the professional academy template; switching changes vocabulary, grading default and the guardian rule only', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const list = (await admin.get('/v1/templates')).body;
    expect(list).toHaveLength(13);
    expect(list.filter((t: any) => t.status === 'ready').map((t: any) => t.code)).toEqual(['professional_academy']);

    let me = (await admin.get('/v1/me')).body.memberships[0];
    expect(me).toMatchObject({ template: 'professional_academy' });
    expect(me.labels.sq['nav.students']).toBe('Studentët');
    const cur = (await admin.get('/v1/organization/template')).body;
    expect(cur).toMatchObject({ code: 'professional_academy', guardianship: 'minors', billing: 'per_course_installments', period: 'course_dates' });

    // Under the academy's "minors" rule a child without a guardian is flagged, an adult is not.
    const child = (await admin.post('/v1/students', { firstName: 'Ana', lastName: 'Fëmija', dateOfBirth: '2015-05-05', campusId: ctx.ids.campusPristina })).body;
    const adult = (await admin.post('/v1/students', { firstName: 'Blend', lastName: 'Rritur', dateOfBirth: '1990-05-05', campusId: ctx.ids.campusPristina })).body;
    const flagged = async () => (await admin.get('/v1/students')).body.filter((s: any) => s.guardianMissing).map((s: any) => s.id).filter((id: string) => [child.id, adult.id].includes(id)).sort();
    expect(await flagged()).toEqual([child.id]);

    // Teachers and managers cannot change the template.
    const manager = await ctx.as('manager@scantech.test');
    expect((await manager.put('/v1/organization/template', { template: 'university' })).status).toBe(403);

    // A primary school: pupils and classes, guardians required for everyone, 1-5 grading.
    const r = await admin.put('/v1/organization/template', { template: 'primary_school', settings: { terms: { sq: { students: 'Nxënësit tanë' } } } });
    expect(r.status).toBe(200);
    expect(r.body.gradingScale).toBe('Notat 1–5');
    me = (await admin.get('/v1/me')).body.memberships[0];
    expect(me.labels.sq['nav.students']).toBe('Nxënësit tanë');
    expect(me.labels.en['nav.students']).toBe('Pupils');
    expect(await flagged()).toEqual([child.id, adult.id].sort());

    // A university: 5-10 scale created and made default, no guardian expected.
    const u = await admin.put('/v1/organization/template', { template: 'university' });
    expect(u.body.gradingScale).toBe('Notat 5–10');
    expect(u.body.template).toMatchObject({ guardianship: 'none', billing: 'per_semester' });
    expect(await flagged()).toEqual([]);
    expect((await admin.put('/v1/organization/template', { template: 'circus' })).status).toBe(400);

    // The other school is untouched.
    const other = await ctx.as('admin@demo-two.test');
    expect((await other.get('/v1/organization/template')).body.code).toBe('professional_academy');
  });

  it('a new institution starts from the template chosen at onboarding', async () => {
    const owner = await ctx.as('owner@platform.test');
    const r = await owner.post('/v1/platform/organizations', {
      slug: 'auto-shkolla', name: 'Auto Shkolla Demo', code: 'ASD', campusName: 'Ferizaj', adminEmail: 'admin@auto-shkolla.test', adminName: 'Admin Auto',
      planCode: 'starter', template: 'driving_school',
    });
    expect(r.status).toBe(201);
    expect((await owner.post('/v1/platform/organizations', {
      slug: 'x-shkolla', name: 'XX', code: 'XS', campusName: 'Y', adminEmail: 'x@x.test', adminName: 'X', template: 'circus',
    })).body.error.code).toBe('unknown_template');
  });
});
