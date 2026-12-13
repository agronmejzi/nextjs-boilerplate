/** Requirement 35: online enrollment from application to invoice, account activation and timetable. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_LEAD_FORM_KEY } from '../src/seed';
import { FRIDAY, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]).toString('base64');
const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, token?: string, payload?: object) => {
  const r = await ctx.app.inject({ method, url, payload, headers: token ? { 'x-application-token': token } : {} });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};
const base = (id: string) => `/v1/public/enrollment/applications/${id}`;

async function openCourse() {
  const admin = await ctx.as('admin@scantech.test');
  await publishWeekly(admin, { groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5, start: '17:00', end: '19:00', from: FRIDAY, to: '2027-03-26' });
  return admin;
}

async function fill(token: string, id: string, student: object, guardian: object | null) {
  expect((await call('PATCH', base(id), token, { step: 'course', student, guardian, preferences: { groupId: ctx.ids.groupPython, availability: [{ weekday: 5, from: '16:00', to: '20:00' }] }, installments: 2 })).status).toBe(200);
  expect((await call('POST', `${base(id)}/documents`, token, { kind: 'id_document', filename: 'leternjoftimi.png', contentType: 'image/png', dataBase64: PNG })).status).toBe(201);
}
async function sign(token: string, id: string, signerName: string, relationship: string) {
  const c = await call('GET', `${base(id)}/contract`, token);
  return call('POST', `${base(id)}/sign`, token, { signerName, relationship, agree: true, contractSha256: c.body.sha256 });
}

describe('online enrollment', () => {
  it('takes a minor from application to enrollment, invoice, guardian account and timetable', async () => {
    const admin = await openCourse();
    const opts = await call('GET', `/v1/public/enrollment/options?k=${DEMO_LEAD_FORM_KEY}`);
    const py = opts.body.groups.find((g: any) => g.id === ctx.ids.groupPython);
    expect(py).toMatchObject({ feeCents: 30000, seatsLeft: 16, slots: [{ weekday: 5, start: '17:00', end: '19:00' }] });
    expect(opts.body.contractVersion).toBe(1);

    const start = await call('POST', '/v1/public/enrollment/applications', undefined, { formKey: DEMO_LEAD_FORM_KEY, email: 'Mimoza@Example.test', phone: '044 777 888', consentContact: true });
    expect(start.status).toBe(201);
    const { token, code } = start.body;
    const id = start.body.application.id;
    expect(code).toMatch(/^[A-Z2-9]{10}$/);
    // A second start with the same email does not hand out the open draft.
    expect((await call('POST', '/v1/public/enrollment/applications', undefined, { formKey: DEMO_LEAD_FORM_KEY, email: 'mimoza@example.test', consentContact: true })).body.error.code).toBe('draft_exists');
    expect((await call('GET', base(id), 'x'.repeat(43))).status).toBe(401);

    await fill(token, id, { firstName: 'Lira', lastName: 'Hoxha', dateOfBirth: '2012-05-01' }, { fullName: 'Mimoza Hoxha', email: 'mimoza@example.test', phone: '044 777 888', relationship: 'mother' });
    const contract = (await call('GET', `${base(id)}/contract`, token)).body;
    expect(contract.minor).toBe(true);
    expect(contract.text).toContain('Lira Hoxha');
    expect(contract.text).toContain('300,00 EUR');
    expect(contract.text).toContain('e premte 17:00–19:00');
    // A minor does not sign; the named guardian does, with the exact text they saw.
    expect((await sign(token, id, 'Lira Hoxha', 'self')).body.error.code).toBe('signer_must_be_guardian');
    expect((await call('POST', `${base(id)}/sign`, token, { signerName: 'Mimoza Hoxha', relationship: 'mother', agree: true, contractSha256: '0'.repeat(64) })).body.error.code).toBe('contract_changed');
    expect((await sign(token, id, 'mimoza  hoxha', 'mother')).body.signedAt).toBeTruthy();

    // Interrupted: the applicant comes back on another device with email and code; the old token stops working.
    const resumed = await call('POST', '/v1/public/enrollment/resume', undefined, { formKey: DEMO_LEAD_FORM_KEY, email: 'mimoza@example.test', code });
    expect(resumed.status).toBe(200);
    expect((await call('GET', base(id), token)).status).toBe(401);
    const t2 = resumed.body.token;
    expect((await call('POST', '/v1/public/enrollment/resume', undefined, { formKey: DEMO_LEAD_FORM_KEY, email: 'mimoza@example.test', code: 'WRONGCODE2' })).status).toBe(404);

    // Changing what the contract shows clears the signature; a new contract version must be signed again.
    expect((await call('PATCH', base(id), t2, { installments: 3 })).body.signedAt).toBeNull();
    await sign(t2, id, 'Mimoza Hoxha', 'mother');
    await admin.post('/v1/contract-templates', { title: 'Kontrata e regjistrimit v2', body: 'Kontrata v2 për {student}, grupi {group}, tarifa {fee} në {installments} këste. Nënshkruar nga {guardian}.' });
    expect((await call('POST', `${base(id)}/submit`, t2, { paymentChoice: 'card_sandbox' })).body.error.code).toBe('contract_changed');
    await sign(t2, id, 'Mimoza Hoxha', 'mother');
    const done = await call('POST', `${base(id)}/submit`, t2, { paymentChoice: 'card_sandbox' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'completed', contractVersion: 2 });
    expect(done.body.result).toMatchObject({ totalCents: 30000, outstandingCents: 30000, groupName: 'Python Fillestar A', accountEmail: 'mimoza@example.test' });
    expect(done.body.result.installments.map((i: any) => i.amountCents)).toEqual([10000, 10000, 10000]);
    expect((await call('PATCH', base(id), t2, { installments: 1 })).body.error.code).toBe('application_submitted');

    // Sandbox card payment of the first installment; replays are not charged twice.
    expect((await call('POST', `${base(id)}/pay-sandbox`, t2)).body.result.outstandingCents).toBe(20000);

    // Student, guardian link, documents, lead and messages.
    const student = (await admin.get(`/v1/students/${(await admin.get(`/v1/applications/${id}`)).body.studentId}`)).body;
    expect(student.guardians[0]).toMatchObject({ guardianEmail: 'mimoza@example.test', status: 'verified', relationship: 'mother' });
    const docs = (await admin.get(`/v1/students/${student.id}/documents`)).body;
    expect(docs.map((d: any) => d.kind).sort()).toEqual(['contract', 'id_document']);
    const leads = (await admin.get('/v1/leads?q=mimoza')).body;
    expect(leads[0]).toMatchObject({ stage: 'enrolled', studentId: student.id, firstName: 'Lira' });
    await ctx.drain();
    const sent = await ctx.database.withTenant({ orgId: ctx.ids.orgA, userId: null }, async (db) =>
      (await db.query(`SELECT n.event_type, n.channel, n.body FROM notifications n JOIN users u ON u.id = n.recipient_user_id WHERE u.email = 'mimoza@example.test' ORDER BY 1, 2`)).rows);
    expect(sent.map((n) => `${n.event_type}:${n.channel}`)).toEqual(expect.arrayContaining(['enrollment_confirmed:email', 'enrollment_confirmed:in_app', 'invitation:email']));
    expect(sent.find((n) => n.event_type === 'enrollment_confirmed').body).toContain('e premte 17:00–19:00');

    // The same student cannot be enrolled twice through a second application.
    const again = await call('POST', '/v1/public/enrollment/applications', undefined, { formKey: DEMO_LEAD_FORM_KEY, email: 'other@example.test', consentContact: true });
    await fill(again.body.token, again.body.application.id, { firstName: 'Lira', lastName: 'Hoxha', dateOfBirth: '2012-05-01' }, { fullName: 'Agim Hoxha', email: 'agim@example.test', phone: '044 777 999', relationship: 'father' });
    await sign(again.body.token, again.body.application.id, 'Agim Hoxha', 'father');
    expect((await call('POST', `${base(again.body.application.id)}/submit`, again.body.token, { paymentChoice: 'at_school' })).body.error.code).toBe('duplicate_application');
  });

  it('sends a possible existing student to review, and lets an adult enroll themselves', async () => {
    const admin = await openCourse();
    // Dren Berisha is already a student: the application waits for staff.
    const a = (await call('POST', '/v1/public/enrollment/applications', undefined, { formKey: DEMO_LEAD_FORM_KEY, email: 'guardian@scantech.test', consentContact: true })).body;
    await fill(a.token, a.application.id, { firstName: 'Dren', lastName: 'Berisha', dateOfBirth: '2013-09-03' }, { fullName: 'Arta Berisha', email: 'guardian@scantech.test', phone: '044 111 222', relationship: 'mother' });
    expect((await call('POST', `${base(a.application.id)}/submit`, a.token, { paymentChoice: 'at_school' })).body.error.code).toBe('not_signed');
    await sign(a.token, a.application.id, 'Arta Berisha', 'mother');
    const sub = await call('POST', `${base(a.application.id)}/submit`, a.token, { paymentChoice: 'at_school' });
    expect(sub.body).toMatchObject({ status: 'review', reviewReason: 'possible_existing_student' });

    const manager = await ctx.as('manager@scantech.test');
    const queue = (await manager.get('/v1/applications?status=review')).body;
    expect(queue.map((x: any) => x.studentName)).toEqual(['Dren Berisha']);
    const detail = (await manager.get(`/v1/applications/${a.application.id}`)).body;
    expect(detail.candidates.map((c: any) => c.id)).toEqual([ctx.ids.studentDren]);
    expect((await manager.post(`/v1/applications/${a.application.id}/complete`, { existingStudentId: ctx.ids.studentDren })).status).toBe(403);
    expect((await admin.post(`/v1/applications/${a.application.id}/complete`, {})).body.error.code).toBe('decide_duplicate');
    const linked = await admin.post(`/v1/applications/${a.application.id}/complete`, { existingStudentId: ctx.ids.studentDren });
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({ status: 'completed', studentId: ctx.ids.studentDren });
    expect((await admin.get('/v1/students')).body.filter((s: any) => s.firstName === 'Dren')).toHaveLength(1);

    // An adult signs for themselves and receives the student account.
    const b = (await call('POST', '/v1/public/enrollment/applications', undefined, { formKey: DEMO_LEAD_FORM_KEY, email: 'besa.adult@example.test', consentContact: true })).body;
    await fill(b.token, b.application.id, { firstName: 'Besa', lastName: 'Krasniqi', dateOfBirth: '1998-02-10' }, null);
    expect((await sign(b.token, b.application.id, 'Arta Berisha', 'mother')).body.error.code).toBe('signer_must_be_student');
    await sign(b.token, b.application.id, 'Besa Krasniqi', 'self');
    const done = (await call('POST', `${base(b.application.id)}/submit`, b.token, { paymentChoice: 'at_school' })).body;
    expect(done).toMatchObject({ status: 'completed', minor: false });
    expect((await call('POST', `${base(b.application.id)}/pay-sandbox`, b.token)).body.error.code).toBe('pay_at_school');
    const roles = await ctx.database.withTenant({ orgId: ctx.ids.orgA, userId: null }, async (db) =>
      (await db.query(`SELECT m.role, s.student_number FROM users u JOIN memberships m ON m.user_id = u.id JOIN students s ON s.user_id = u.id WHERE u.email = 'besa.adult@example.test'`)).rows);
    expect(roles).toEqual([{ role: 'student', student_number: done.result.studentNumber }]);
  });
});
