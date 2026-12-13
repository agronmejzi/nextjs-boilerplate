/** Employee self-service (requirement 32): ID, owner, status, history, attachments, restricted cases. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-11T09:00:00Z'); });
afterEach(async () => { await ctx.close(); });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');

describe('self-service requests', () => {
  it('time correction: routed to the manager, waits for the requester, internal notes stay internal, closed means closed', async () => {
    const { ids } = ctx;
    const teacher = await ctx.as('teacher@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const admin = await ctx.as('admin@scantech.test');
    const c = await teacher.post('/v1/hr-cases', {
      category: 'time_correction', subject: 'Forgot to end Monday class', details: 'Ended at 20:00', relatedDate: '2027-01-04',
      attachment: { filename: 'photo.pdf', contentType: 'application/pdf', dataBase64: PDF },
    });
    expect(c.status).toBe(201);
    expect(c.body.number).toMatch(/^HR-\d{5}$/);
    expect(c.body.ownerUserId).toBe(ids.users.manager);
    expect(((await manager.get('/v1/hr-cases?scope=assigned')).body as any[]).map((x) => x.id)).toContain(c.body.id);
    expect(((await admin.get('/v1/hr-cases?scope=all')).body as any[]).map((x) => x.id)).toContain(c.body.id);
    expect((await teacher2.get(`/v1/hr-cases/${c.body.id}`)).status).toBe(404);

    expect((await manager.post(`/v1/hr-cases/${c.body.id}/status`, { status: 'waiting_requester' })).status).toBe(400);
    const w = await manager.post(`/v1/hr-cases/${c.body.id}/status`, { status: 'waiting_requester', note: 'Who can confirm the time?' });
    expect(w.body).toMatchObject({ status: 'waiting_requester' });
    await manager.post(`/v1/hr-cases/${c.body.id}/comments`, { note: 'Check the door log first', internal: true });
    expect((await teacher.post(`/v1/hr-cases/${c.body.id}/comments`, { note: 'x', internal: true })).status).toBe(403);
    const answered = await teacher.post(`/v1/hr-cases/${c.body.id}/comments`, { note: 'Vesa saw me leave' });
    expect(answered.body.status).toBe('in_progress');
    expect(JSON.stringify(answered.body.events)).not.toContain('door log');
    const mgrView = (await manager.get(`/v1/hr-cases/${c.body.id}`)).body;
    expect(JSON.stringify(mgrView.events)).toContain('door log');
    expect(mgrView.attachments).toHaveLength(1);
    expect((await teacher.post(`/v1/hr-cases/${c.body.id}/status`, { status: 'resolved', note: 'done' })).status).toBe(403);
    const done = await manager.post(`/v1/hr-cases/${c.body.id}/status`, { status: 'resolved', note: 'Corrected in attendance' });
    expect(done.body).toMatchObject({ status: 'resolved', resolution: 'Corrected in attendance' });
    expect(done.body.closedAt).toBeTruthy();
    expect(done.body.events.map((e: any) => e.action)).toEqual(['created', 'attachment', 'status', 'comment', 'comment', 'status', 'status']);
    expect((await teacher.post(`/v1/hr-cases/${c.body.id}/comments`, { note: 'thanks' })).status).toBe(409);
    await ctx.drain();
    const notes = ((await teacher.get('/v1/notifications')).body as any[]).filter((n) => n.eventType === 'hr_case_update');
    expect(notes.length).toBeGreaterThanOrEqual(2);
  });

  it('concerns are restricted: not the manager, not finance; only the requester and restricted HR', async () => {
    const teacher = await ctx.as('teacher@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const admin = await ctx.as('admin@scantech.test');
    const c = await teacher.post('/v1/hr-cases', { category: 'concern', subject: 'Workplace concern', details: 'Private details' });
    expect(c.body.sensitive).toBe(true);
    expect((await manager.get(`/v1/hr-cases/${c.body.id}`)).status).toBe(404);
    expect((await finance.get(`/v1/hr-cases/${c.body.id}`)).status).toBe(404);
    expect(((await manager.get('/v1/hr-cases?scope=all')).body as any[]).some((x) => x.id === c.body.id)).toBe(false);
    expect((await admin.get(`/v1/hr-cases/${c.body.id}`)).body.details).toBe('Private details');
    const { ids } = ctx;
    expect((await admin.post(`/v1/hr-cases/${c.body.id}/assign`, { ownerUserId: ids.users.manager })).body.error.code).toBe('owner_not_restricted');
    expect((await teacher.post(`/v1/hr-cases/${c.body.id}/withdraw`, {})).body.status).toBe('withdrawn');
  });

  it('shift swap needs the colleague; employment letter is a PDF after HR resolves it; advances go to finance', async () => {
    const { ids } = ctx;
    const teacher = await ctx.as('teacher@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const admin = await ctx.as('admin@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    expect((await teacher.post('/v1/hr-cases', { category: 'shift_swap', subject: 'Swap Wednesday' })).status).toBe(400);
    const swap = await teacher.post('/v1/hr-cases', { category: 'shift_swap', subject: 'Swap Wednesday', relatedUserId: ids.users.teacher2, relatedDate: '2027-01-20', details: 'Doctor appointment' });
    expect((await manager.post(`/v1/hr-cases/${swap.body.id}/status`, { status: 'resolved', note: 'Looks fine' })).body.error.code).toBe('counterpart_pending');
    const seen = (await teacher2.get(`/v1/hr-cases/${swap.body.id}`)).body;
    expect(seen.access).toBe('counterpart');
    expect(seen.details).toBe('');
    expect((await teacher2.post(`/v1/hr-cases/${swap.body.id}/counterpart`, { accept: true })).status).toBe(200);
    expect((await teacher2.post(`/v1/hr-cases/${swap.body.id}/counterpart`, { accept: true })).status).toBe(409);
    expect((await manager.post(`/v1/hr-cases/${swap.body.id}/status`, { status: 'resolved', note: 'Swap approved' })).body.status).toBe('resolved');

    const letter = await teacher.post('/v1/hr-cases', { category: 'employment_letter', subject: 'Letter for the bank' });
    expect(letter.body.ownerUserId).toBe(ids.users.admin);
    const pdf = (c: { token: string }) => ctx.app.inject({ method: 'GET', url: `/v1/hr-cases/${letter.body.id}/letter.pdf`, headers: { authorization: `Bearer ${c.token}` } });
    expect((await pdf(teacher)).statusCode).toBe(409);
    await admin.post(`/v1/hr-cases/${letter.body.id}/status`, { status: 'resolved', note: 'Letter issued' });
    const ok = await pdf(teacher);
    expect(ok.statusCode).toBe(200);
    expect(ok.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await pdf(teacher2)).statusCode).toBe(404);

    expect((await teacher.post('/v1/hr-cases', { category: 'advance', subject: 'Salary advance' })).status).toBe(400);
    const adv = await teacher.post('/v1/hr-cases', { category: 'advance', subject: 'Salary advance', amountCents: 20000 });
    expect(adv.body.ownerUserId).toBe(ids.users.finance);
    expect(((await finance.get('/v1/hr-cases?scope=assigned')).body as any[]).map((x) => x.id)).toEqual([adv.body.id]);
  });
});
