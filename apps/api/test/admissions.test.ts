/** Requirement 34: admissions CRM (intake, dedupe, follow-ups, conversion, acquisition cost, tenant routing). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_LEAD_FORM_KEY } from '../src/seed';
import { FRIDAY, setup, signWebhook, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const publicLead = (body: object) => ctx.app.inject({ method: 'POST', url: '/v1/public/leads', payload: body });
const providerLead = (provider: string, body: object, signature?: string) => {
  const s = signWebhook(body);
  return ctx.app.inject({
    method: 'POST', url: `/v1/webhooks/sandbox-leads/${provider}`, payload: s.raw,
    headers: { 'content-type': 'application/json', 'x-sandbox-signature': signature ?? s.signature },
  });
};

describe('admissions CRM', () => {
  it('takes inquiries from the web form and lead ads, merges repeats and keeps schools apart', async () => {
    const { ids } = ctx;
    const form = { formKey: DEMO_LEAD_FORM_KEY, firstName: 'Arta', lastName: 'Kelmendi', email: 'Arta.K@example.test', phone: '044 100 200', consentContact: true, message: 'Kur fillon kursi i Python?' };
    expect((await publicLead(form)).statusCode).toBe(202);
    expect((await publicLead({ ...form, formKey: 'x'.repeat(32) })).statusCode).toBe(404);
    expect((await publicLead({ ...form, consentContact: false })).statusCode).toBe(400);
    // Honeypot: accepted on the surface, nothing stored.
    expect((await publicLead({ ...form, email: 'bot@example.test', phone: '049 999 999', website: 'x' })).statusCode).toBe(202);

    const manager = await ctx.as('manager@scantech.test');
    let leads = (await manager.get('/v1/leads')).body;
    expect(leads).toHaveLength(1);
    // Contact details are normalized; the first lead goes to the least-loaded admissions person.
    expect(leads[0]).toMatchObject({ number: 'LEAD-00001', source: 'web_form', email: 'arta.k@example.test', phone: '38344100200', stage: 'new', assignedName: 'Blerta Hoxha' });
    const leadId = leads[0].id;

    // The same person writes on WhatsApp: the message joins the existing lead.
    const wa = { eventId: 'wa-evt-1', externalId: '38344000111', fullName: 'Arta Kelmendi', phone: '+383 44 100 200', message: 'Përshëndetje, a ka vende?' };
    expect((await providerLead('whatsapp', wa, '0'.repeat(64))).statusCode).toBe(401);
    const first = await providerLead('whatsapp', wa);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ leadId, merged: true, replayed: false });
    expect((await providerLead('whatsapp', wa)).json()).toMatchObject({ leadId, replayed: true });
    expect((await providerLead('facebook', { ...wa, eventId: 'x', externalId: 'unknown-page' })).statusCode).toBe(404);
    // A lead ad for the other school lands only there, whatever the payload says.
    const fbB = await providerLead('facebook', { eventId: 'fb-1', externalId: 'fb-page-demo-two', fullName: 'Rron Hasani', email: 'rron@example.test', campaign: 'Vjeshtë' });
    expect(fbB.json().merged).toBe(false);

    let lead = (await manager.get(`/v1/leads/${leadId}`)).body;
    expect(lead.activities.filter((a: any) => a.kind === 'inquiry')).toHaveLength(2);
    leads = (await manager.get('/v1/leads')).body;
    expect(leads).toHaveLength(1);
    const adminB = await ctx.as('admin@demo-two.test');
    expect((await adminB.get(`/v1/leads/${leadId}`)).status).toBe(404);
    expect((await adminB.get('/v1/leads')).body.map((l: any) => l.firstName)).toEqual(['Rron']);

    // Manual entry with the same email is flagged, not silently merged.
    const dup = await manager.post('/v1/leads', { firstName: 'Arta', email: 'arta.k@example.test', source: 'walk_in' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.leads[0].number).toBe('LEAD-00001');
    const sibling = await manager.post('/v1/leads', { firstName: 'Dea', lastName: 'Kelmendi', email: 'arta.k@example.test', source: 'walk_in', confirmDuplicate: true });
    expect(sibling.status).toBe(201);
    expect(sibling.body).toMatchObject({ number: 'LEAD-00002', assignedName: 'Driton Morina' });

    // Teachers have no access to admissions.
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.get('/v1/leads')).status).toBe(403);
    void ids;
  });

  it('tracks follow-ups, reminds the assignee and converts the lead without re-entry', async () => {
    const { ids } = ctx;
    await publicLead({ formKey: DEMO_LEAD_FORM_KEY, firstName: 'Gent', lastName: 'Hoti', email: 'gent@example.test', phone: '045 222 333', consentContact: true, campaign: 'Python vjeshtë' });
    const admin = await ctx.as('admin@scantech.test');
    const leadId = (await admin.get('/v1/leads')).body[0].id;

    // A call moves a new lead to contacted; an outbound WhatsApp is recorded as simulated.
    let lead = (await admin.post(`/v1/leads/${leadId}/activities`, { kind: 'call', body: 'Foli me prindin, interesohet për grupin e së premtes' })).body;
    expect(lead.stage).toBe('contacted');
    lead = (await admin.post(`/v1/leads/${leadId}/activities`, { kind: 'whatsapp', body: 'Ju dërgova orarin', outbound: true })).body;
    expect(lead.activities[0]).toMatchObject({ kind: 'whatsapp', outbound: true, simulated: true });

    // An appointment books the visit and moves the stage; the worker reminds the assignee before it.
    lead = (await admin.post(`/v1/leads/${leadId}/tasks`, { kind: 'appointment', title: 'Vizitë në kampus me prindin', dueAt: '2027-01-08T15:00:00Z', campusId: ids.campusPristina })).body;
    expect(lead.stage).toBe('appointment');
    expect(lead.tasks).toHaveLength(1);
    await ctx.tick();
    expect((await admin.get('/v1/notifications')).body.some((n: any) => n.eventType === 'lead_task_due')).toBe(false);
    ctx.clock.set(new Date('2027-01-08T14:50:00Z'));
    expect((await ctx.tick()).leadReminders).toBe(1);
    expect((await ctx.tick()).leadReminders).toBe(0);
    const reminder = (await admin.get('/v1/notifications')).body.find((n: any) => n.eventType === 'lead_task_due');
    expect(reminder.subject).toContain('Gent Hoti');
    expect((await admin.get('/v1/leads/my-tasks')).body).toHaveLength(1);
    expect((await admin.post(`/v1/lead-tasks/${lead.tasks[0].id}/done`)).status).toBe(200);

    // Stage rules: lost needs a reason; enrolled only through conversion.
    expect((await admin.patch(`/v1/leads/${leadId}`, { stage: 'lost' })).status).toBe(400);
    expect((await admin.patch(`/v1/leads/${leadId}`, { stage: 'enrolled' })).status).toBe(400);
    expect((await admin.patch(`/v1/leads/${leadId}`, { stage: 'applied' })).body.stage).toBe('applied');

    // Conversion reuses the lead's name and contacts, enrolls and invoices in one step.
    const conv = await admin.post(`/v1/leads/${leadId}/convert`, { dateOfBirth: '2010-05-06', campusId: ids.campusPristina, groupId: ids.groupPython, startDate: FRIDAY, installments: 2 });
    expect(conv.status).toBe(201);
    expect(conv.body.student).toMatchObject({ firstName: 'Gent', lastName: 'Hoti' });
    expect(conv.body.enrollment.invoiceId).toBeTruthy();
    expect(conv.body.lead).toMatchObject({ stage: 'enrolled', studentId: conv.body.student.id });
    const student = (await admin.get(`/v1/students/${conv.body.student.id}`)).body;
    expect(student).toMatchObject({ email: 'gent@example.test', phone: '38345222333' });
    expect((await admin.post(`/v1/leads/${leadId}/convert`, { dateOfBirth: '2010-05-06', campusId: ids.campusPristina })).status).toBe(409);
    expect((await admin.patch(`/v1/leads/${leadId}`, { stage: 'contacted' })).status).toBe(409);

    // Acquisition cost per source and campaign.
    await admin.post('/v1/admissions/costs', { source: 'web_form', campaign: 'Python vjeshtë', month: '2027-01', amountCents: 5000, note: 'Google ads to the form' });
    const report = (await admin.get('/v1/admissions/report?from=2027-01&to=2027-01')).body;
    expect(report.rows).toEqual([expect.objectContaining({ source: 'web_form', campaign: 'Python vjeshtë', leads: 1, converted: 1, costCents: 5000, costPerLeadCents: 5000, costPerEnrollmentCents: 5000 })]);
    expect(report.pipeline.enrolled).toBe(1);
    expect(report.totals.conversionRate).toBe(1);
  });
});
