/** Requirement 39: issue certificates with serials and QR verification, revoke, renew and remind before expiry. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });
const anon = { get: async (url: string) => { const r = await ctx.app.inject({ method: 'GET', url }); return { status: r.statusCode, body: r.json() }; } };

describe('certificates', () => {
  it('issues to a group, verifies publicly with minimum information, revokes, renews and reminds', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    for (const s of [ids.studentElira, ids.studentDren]) await admin.post(`/v1/students/${s}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.get('/v1/certificate-templates')).status).toBe(403);
    const tpl = (await admin.get('/v1/certificate-templates')).body.find((t: any) => t.name === 'Certifikatë përfundimi');
    expect(tpl.validityMonths).toBe(24);

    const out = await admin.post('/v1/certificates/issue', { templateId: tpl.id, groupId: ids.groupPython, issuedOn: '2027-01-08', hours: '48' });
    expect(out.status).toBe(201);
    expect(out.body.issued).toHaveLength(2);
    expect(out.body.issued[0].serial).toMatch(/^SCA-2027-00000[12]-[0-9A-Z]$/);
    // Issuing again skips holders of a valid certificate.
    expect((await admin.post('/v1/certificates/issue', { templateId: tpl.id, groupId: ids.groupPython, issuedOn: '2027-01-08' })).body.skipped).toHaveLength(2);

    const list = (await admin.get(`/v1/certificates?studentId=${ids.studentDren}`)).body;
    const dren = list[0];
    expect(dren).toMatchObject({ holderName: 'Dren Berisha', issuedOn: '2027-01-08', expiresOn: '2029-01-08', status: 'valid', groupName: 'Python Fillestar A' });
    const token = dren.verifyUrl.split('/verify/')[1];
    expect(token).toMatch(/^[0-9a-f]{32}[A-Za-z0-9_-]{22}$/);

    // Public page: no session, only the minimum (masked name by default), forged tokens look like unknown ones.
    const pub = await anon.get(`/v1/public/certificates/${token}`);
    expect(pub.body).toEqual({ valid: true, status: 'valid', serial: dren.serial, kind: 'certificate', title: 'Certifikatë përfundimi',
      holder: 'Dren B.', school: 'Scantech Academy', issuedOn: '2027-01-08', expiresOn: '2029-01-08' });
    const forged = token.slice(0, 32) + 'A'.repeat(22);
    expect((await anon.get(`/v1/public/certificates/${forged}`)).status).toBe(404);
    expect((await anon.get(`/v1/public/certificates/${dren.id}`)).status).toBe(404);

    // PDF for staff and the guardian; another family cannot download it.
    const pdf = await ctx.app.inject({ method: 'GET', url: `/v1/certificates/${dren.id}/pdf`, headers: { authorization: `Bearer ${admin.token}` } });
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.slice(0, 5)).toBe('%PDF-');
    expect(pdf.body).toContain('Dren Berisha');
    const guardian = await ctx.as('guardian@scantech.test');
    expect((await guardian.get(`/v1/students/${ids.studentDren}/certificates`)).body).toHaveLength(1);
    // The student information center (14) lists it too.
    expect((await guardian.get(`/v1/students/${ids.studentDren}/info-center`)).body.certificates)
      .toEqual([{ id: dren.id, serial: dren.serial, kind: 'certificate', title: 'Certifikatë përfundimi', issuedOn: '2027-01-08', expiresOn: '2029-01-08', status: 'valid' }]);
    expect((await (await ctx.as('student@scantech.test')).get(`/v1/students/${ids.studentDren}/certificates`)).status).toBe(403);

    // Revocation is visible publicly; renewal supersedes the old certificate.
    const elira = (await admin.get(`/v1/certificates?studentId=${ids.studentElira}`)).body[0];
    expect((await admin.post(`/v1/certificates/${elira.id}/revoke`, { reason: 'Lëshuar gabimisht' })).status).toBe(200);
    expect((await anon.get(`/v1/public/certificates/${elira.verifyUrl.split('/verify/')[1]}`)).body).toMatchObject({ valid: false, status: 'revoked' });
    expect((await admin.post(`/v1/certificates/${elira.id}/renew`, { issuedOn: '2027-02-01' })).body.error.code).toBe('not_valid');

    // 30 days before expiry managers get one reminder; then the school renews.
    ctx.clock.set('2028-12-15T08:00:00Z');
    await ctx.tick();
    await ctx.drain();
    const manager = await ctx.as('manager@scantech.test');
    const notes = (await manager.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'certificate_expiring');
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain('08.01.2029');
    await ctx.tick(); await ctx.drain();
    expect((await manager.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'certificate_expiring')).toHaveLength(1);
    const renewed = await admin.post(`/v1/certificates/${dren.id}/renew`, { issuedOn: '2028-12-15' });
    expect(renewed.status).toBe(201);
    expect(renewed.body.serial).toMatch(/^SCA-2028-000001-/);
    expect((await anon.get(`/v1/public/certificates/${token}`)).body).toMatchObject({ valid: false, status: 'superseded' });
    const after = (await admin.get(`/v1/certificates?studentId=${ids.studentDren}`)).body;
    expect(after.map((c: any) => c.status).sort()).toEqual(['superseded', 'valid']);
    expect(after.find((c: any) => c.status === 'valid')).toMatchObject({ renewedFromId: dren.id, expiresOn: '2030-12-15' });

    // Another school never sees it.
    expect((await (await ctx.as('admin@demo-two.test')).get(`/v1/certificates/${dren.id}/pdf`)).status).toBe(404);
  });
});
