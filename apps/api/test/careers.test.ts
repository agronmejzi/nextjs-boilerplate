/** Requirement 45: verified employers, vacancies, CVs, voluntary credential sharing, guardian consent for minors, placements. */
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';
import { hashPassword } from '../src/auth';
import { DEMO_PASSWORD } from '../src/seed';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-08T10:00:00Z'); });
afterEach(async () => { await ctx.close(); });

async function sql(text: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}

describe('career center', () => {
  it('runs verified employers, minors with guardian consent, snapshots only, and placements', async () => {
    const { ids } = ctx;
    const manager = await ctx.as('manager@scantech.test');
    const reg = { name: 'Kodi Labs SH.P.K.', registrationNo: '811234567', sector: 'Software', description: 'Zhvillim softueri (DEMO)', contactName: 'Besa Kodra', contactEmail: 'hr@kodilabs.test' };
    const emp = await manager.post('/v1/careers/employers', reg);
    expect(emp.status).toBe(201);
    expect((await manager.post('/v1/careers/employers', reg)).body.error.code).toBe('employer_exists');
    expect((await manager.post('/v1/careers/employers', { ...reg, registrationNo: '899999999', contactEmail: 'guardian@scantech.test' })).body.error.code).toBe('contact_is_member');
    await sql(`UPDATE users SET password_hash = $1 WHERE email = 'hr@kodilabs.test'`, [await hashPassword(DEMO_PASSWORD)]);

    // Not verified yet: the account has no active membership.
    const pendingLogin = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'hr@kodilabs.test', password: DEMO_PASSWORD } });
    const token = pendingLogin.json().token;
    expect((await ctx.app.inject({ method: 'GET', url: '/v1/careers/employer', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    expect((await manager.post(`/v1/careers/employers/${emp.body.id}/verify`, { note: 'ARBK: biznes aktiv, kontrolluar 08.01.2027' })).status).toBe(200);

    const employer = await ctx.as('hr@kodilabs.test');
    // Employers reach only their own career area, whatever else exists.
    for (const path of ['/v1/students', `/v1/students/${ids.studentElira}`, '/v1/catalog', '/v1/careers/admin/applications', '/v1/careers/vacancies', '/v1/dashboard']) {
      expect((await employer.get(path)).status, path).toBe(403);
    }
    const intern = await employer.post('/v1/careers/employer/vacancies', { kind: 'internship', title: 'Praktikë Python', description: 'Praktikë verore me mentor, 4 javë.', location: 'Prishtinë', skills: ['Python', 'Git'], minAge: 15, closesOn: '2027-02-28', hoursPerWeek: 20 });
    expect(intern.status).toBe(201);
    const job = await employer.post('/v1/careers/employer/vacancies', { kind: 'job', title: 'Zhvillues junior', description: 'Punë me orar të plotë në ekipin web.', location: 'Prishtinë', skills: ['JavaScript', 'HTML'], closesOn: '2027-02-28' });

    // Elira (15) builds a CV, sees the match, cannot apply to an 18+ job, shares only her own certificate.
    const admin = await ctx.as('admin@scantech.test');
    await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });
    const tpl = (await admin.get('/v1/certificate-templates')).body.find((t: any) => t.name === 'Certifikatë përfundimi');
    await admin.post('/v1/certificates/issue', { templateId: tpl.id, groupId: ids.groupPython, issuedOn: FRIDAY, hours: '48' });
    const elira = await ctx.as('student@scantech.test');
    expect((await elira.put('/v1/careers/profile', { headline: 'Nxënëse e programimit', skills: ['python', 'HTML'], languages: ['Shqip', 'Anglisht'], contactEmail: 'elira@example.test' })).status).toBe(200);
    const list = (await elira.get('/v1/careers/vacancies')).body;
    expect(list.find((v: any) => v.id === intern.body.id)).toMatchObject({ eligible: true, needsGuardian: true, match: { score: 50, matched: ['Python'], missing: ['Git'] } });
    expect(list.find((v: any) => v.id === job.body.id).eligible).toBe(false);
    expect((await elira.post(`/v1/careers/vacancies/${job.body.id}/apply`, {})).body.error.code).toBe('below_min_age');
    const creds = (await elira.get('/v1/careers/credentials')).body;
    expect(creds).toHaveLength(1);
    const dren = (await sql(`SELECT id FROM certificates WHERE student_id = $1`, [ids.studentDren]))[0];
    if (dren) expect((await elira.post(`/v1/careers/vacancies/${intern.body.id}/apply`, { credentialIds: [dren.id] })).status).toBe(403);
    const app = await elira.post(`/v1/careers/vacancies/${intern.body.id}/apply`, { coverNote: 'Dua të mësoj në një ekip të vërtetë.', credentialIds: [creds[0].id] });
    expect(app.body).toMatchObject({ status: 'awaiting_guardian' });
    expect((await elira.post(`/v1/careers/vacancies/${intern.body.id}/apply`, {})).body.error.code).toBe('already_applied');

    // Until a guardian consents the employer sees nothing; another family's guardian cannot decide.
    expect((await employer.get(`/v1/careers/employer/vacancies/${intern.body.id}/applications`)).body).toEqual([]);
    const other = await ctx.as('guardian2@scantech.test');
    expect((await other.get('/v1/careers/consents')).body).toEqual([]);
    expect((await other.post(`/v1/careers/consents/${app.body.id}`, { decision: 'approve' })).status).toBe(404);
    const guardian = await ctx.as('guardian@scantech.test');
    const pending = (await guardian.get('/v1/careers/consents')).body;
    expect(pending).toMatchObject([{ child: 'Elira Berisha', title: 'Praktikë Python', employerName: 'Kodi Labs SH.P.K.', sharedCredentials: 1 }]);
    expect((await guardian.post(`/v1/careers/consents/${app.body.id}`, { decision: 'approve' })).status).toBe(200);

    // The employer sees the snapshot: no student id, no birth date, a verification link for the shared certificate.
    const apps = (await employer.get(`/v1/careers/employer/vacancies/${intern.body.id}/applications`)).body;
    expect(apps).toHaveLength(1);
    expect(apps[0].snapshot).toMatchObject({ name: 'Elira Berisha', minor: true, skills: ['python', 'HTML'], contactEmail: 'elira@example.test', coverNote: 'Dua të mësoj në një ekip të vërtetë.' });
    expect(apps[0].snapshot.credentials[0].verifyUrl).toMatch(/\/verify\//);
    expect(JSON.stringify(apps[0])).not.toMatch(new RegExp(`${ids.studentElira}|2011-04-12|dateOfBirth|studentId`));
    expect((await employer.post(`/v1/careers/employer/applications/${apps[0].id}/status`, { status: 'hired', startDate: '2027-02-01' })).body.error.code).toBe('invalid_transition');
    for (const status of ['interview', 'offered']) expect((await employer.post(`/v1/careers/employer/applications/${apps[0].id}/status`, { status })).status).toBe(200);
    expect((await employer.post(`/v1/careers/employer/applications/${apps[0].id}/status`, { status: 'hired', startDate: '2027-02-01' })).status).toBe(200);
    expect((await elira.get('/v1/careers/applications')).body[0]).toMatchObject({ status: 'hired', employerName: 'Kodi Labs SH.P.K.' });

    // An adult student's application goes straight to the employer.
    const adult = (await admin.post('/v1/students', { firstName: 'Arta', lastName: 'Krasniqi', dateOfBirth: '2000-05-05', campusId: ids.campusPristina })).body;
    const [u] = await sql(`INSERT INTO users (email, full_name, password_hash) VALUES ('arta@example.test', 'Arta Krasniqi', $1) RETURNING id`, [await hashPassword(DEMO_PASSWORD)]);
    await sql(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'student')`, [ids.orgA, u.id]);
    await sql(`UPDATE students SET user_id = $2 WHERE id = $1`, [adult.id, u.id]);
    const arta = await ctx.as('arta@example.test');
    expect((await arta.post(`/v1/careers/vacancies/${job.body.id}/apply`, {})).body).toMatchObject({ status: 'submitted' });
    expect((await employer.get(`/v1/careers/employer/vacancies/${job.body.id}/applications`)).body[0].snapshot).toMatchObject({ name: 'Arta Krasniqi', minor: false, contactEmail: null });

    // Placement report and staff-only matching.
    const rep = (await manager.get('/v1/careers/admin/placements?from=2027-01-01&to=2027-12-31')).body;
    expect(rep.totals).toMatchObject({ verifiedEmployers: 1, openVacancies: 2, applications: 2, placements: 1 });
    expect(rep.programs.find((r: any) => r.program === 'Programim në Python')).toMatchObject({ applied: 1, placed: 1, internships: 1, jobs: 0, medianDaysToStart: 24 });
    expect((await manager.get(`/v1/careers/admin/vacancies/${intern.body.id}/matches`)).body[0]).toMatchObject({ name: 'Elira Berisha', score: 50, applied: true });
    expect((await employer.get(`/v1/careers/admin/vacancies/${intern.body.id}/matches`)).status).toBe(403);

    await ctx.drain();
    const notes = await sql(`SELECT event_type, count(*)::int AS n FROM notifications WHERE event_type LIKE 'career_%' AND channel = 'in_app' GROUP BY 1`);
    expect(Object.fromEntries(notes.map((r) => [r.event_type, r.n]))).toMatchObject({ career_consent_needed: 1, career_application: 2, career_status: 4 });

    // Suspension closes vacancies and ends employer access.
    expect((await manager.post(`/v1/careers/employers/${emp.body.id}/suspend`, { reason: 'Ankesë e verifikuar nga studentët' })).status).toBe(200);
    expect((await manager.get('/v1/careers/admin/vacancies')).body.every((v: any) => v.status === 'closed')).toBe(true);
    expect((await employer.get('/v1/careers/employer')).status).toBe(403);

  });
});
