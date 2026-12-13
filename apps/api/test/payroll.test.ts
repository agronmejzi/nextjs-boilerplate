/** Pay periods, locked statements, payments and correction requests (requirements 20-22, scenario B). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, teachClass, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const present = () => ({ attendance: [{ studentId: ctx.ids.studentDren, status: 'present' }] });

/** Publishes Vesa's 90-minute Friday class (scenario B) and enrolls Dren so attendance can be confirmed. */
async function vesaClasses(dates: { from: string; to: string }) {
  const admin = await ctx.as('admin@scantech.test');
  await admin.post(`/v1/students/${ctx.ids.studentDren}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
  return publishWeekly(admin, {
    groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherVesa, roomId: ctx.ids.roomA2, weekday: 5,
    start: '10:00', end: '11:30', from: dates.from, to: dates.to,
  });
}

describe('scenario B: locked statements stay unchanged', () => {
  it('locks January at EUR 24, keeps it after a rate change, and posts a late approval to February', async () => {
    const { ids } = ctx;
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const { occurrences } = await vesaClasses({ from: FRIDAY, to: '2027-01-15' });
    expect(occurrences).toHaveLength(2);

    const first = await teachClass(ctx, teacher2, occurrences[0], present());
    expect((await manager.post(`/v1/approvals/teaching/${first.id}/approve`, {})).body.amountCents).toBe(2400);
    const late = await teachClass(ctx, teacher2, occurrences[1], present()); // stays pending through the lock

    // A month cannot be locked before it ends.
    expect((await finance.post('/v1/pay-periods/2027-01/lock', {})).body.error.code).toBe('month_not_over');
    ctx.clock.set('2027-02-02T09:00:00Z');
    const refused = await finance.post('/v1/pay-periods/2027-01/lock', {});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: 'unreviewed_records', details: { count: 1 } });
    expect((await finance.post('/v1/pay-periods/2027-01/lock', { acknowledgeUnreviewed: true })).body.error.code).toBe('note_required');
    const locked = await finance.post('/v1/pay-periods/2027-01/lock', { acknowledgeUnreviewed: true, note: 'One record still under review' });
    expect(locked.body).toEqual({ replayed: false, statements: 1 });
    expect((await finance.post('/v1/pay-periods/2027-01/lock', {})).body.replayed).toBe(true);

    // Only finance (payroll.manage) can lock; a manager cannot, a teacher cannot.
    expect((await manager.post('/v1/pay-periods/2027-02/lock', {})).status).toBe(403);
    expect((await teacher2.post('/v1/pay-periods/2027-02/lock', {})).status).toBe(403);

    // The rate changes from February.
    await finance.post('/v1/compensation/rates', { teacherId: ids.teacherVesa, basis: 'per_45_min', rateCents: 1500, effectiveFrom: '2027-02-01' });

    // The late January record: refused without a note, then posted to February at January's rate.
    const noNote = await manager.post(`/v1/approvals/teaching/${late.id}/approve`, {});
    expect(noNote.status).toBe(409);
    expect(noNote.body.error.code).toBe('period_locked');
    const withNote = await manager.post(`/v1/approvals/teaching/${late.id}/approve`, { note: 'Approved after the January close' });
    expect(withNote.body).toMatchObject({ amountCents: 2400, payMonth: '2027-02' });

    const jan = (await teacher2.get(`/v1/teachers/${ids.teacherVesa}/statements/2027-01`)).body;
    expect(jan).toMatchObject({ locked: true, grossCents: 2400, minutes: 90 });
    expect(jan.lines).toHaveLength(1);
    const feb = (await teacher2.get(`/v1/teachers/${ids.teacherVesa}/statements/2027-02`)).body;
    expect(feb).toMatchObject({ locked: false, grossCents: 2400 });
    expect(feb.lines[0]).toMatchObject({ classMonth: '2027-01', rateCents: 1200, note: 'Approved after the January close' });

    // The teacher is told once that the statement is ready (in-app only).
    await ctx.drain();
    const inbox = (await teacher2.get('/v1/notifications')).body;
    const ready = (inbox.items ?? inbox).filter((n: any) => n.eventType === 'pay_statement_ready');
    expect(ready).toHaveLength(1);
    expect(ready[0].subject).toContain('01.2027');
  });

  it('adjustments go only to open months; payments only for locked months; reversals restore the balance', async () => {
    const { ids } = ctx;
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const { occurrences } = await vesaClasses({ from: FRIDAY, to: FRIDAY });
    const t = await teachClass(ctx, teacher2, occurrences[0], present());
    await manager.post(`/v1/approvals/teaching/${t.id}/approve`, {});

    const pay = (over: Record<string, unknown> = {}) => finance.post('/v1/pay-disbursements', {
      teacherId: ids.teacherVesa, month: '2027-01', grossCents: 2000, withheldCents: 200, paidOn: '2027-02-05', method: 'bank_transfer',
      idempotencyKey: 'pay-vesa-jan-1', ...over,
    });
    ctx.clock.set('2027-02-02T09:00:00Z');
    expect((await pay()).body.error.code).toBe('period_open');
    await finance.post('/v1/pay-periods/2027-01/lock', {});

    const adjLocked = await finance.post('/v1/pay-adjustments', { teacherId: ids.teacherVesa, payMonth: '2027-01', amountCents: 500, reason: 'Material preparation' });
    expect(adjLocked.body.error.code).toBe('period_locked');
    const adj = await finance.post('/v1/pay-adjustments', { teacherId: ids.teacherVesa, payMonth: '2027-02', relatesToMonth: '2027-01', amountCents: 500, reason: 'Material preparation in January' });
    expect(adj.status).toBe(201);

    const p1 = await pay();
    expect(p1.status).toBe(201);
    const again = await pay();
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ id: p1.body.id, replayed: true });
    expect((await pay({ idempotencyKey: 'pay-vesa-jan-2', grossCents: 401 })).body.error.code).toBe('exceeds_outstanding');

    let jan = (await finance.get(`/v1/teachers/${ids.teacherVesa}/statements/2027-01`)).body;
    expect(jan).toMatchObject({ grossCents: 2400, paidGrossCents: 2000, withheldCents: 200, paidNetCents: 1800, outstandingCents: 400 });

    const rev = await finance.post(`/v1/pay-disbursements/${p1.body.id}/reverse`, { reason: 'Wrong bank account' });
    expect(rev.status).toBe(201);
    expect((await finance.post(`/v1/pay-disbursements/${p1.body.id}/reverse`, { reason: 'Wrong bank account' })).body.replayed).toBe(true);
    jan = (await finance.get(`/v1/teachers/${ids.teacherVesa}/statements/2027-01`)).body;
    expect(jan).toMatchObject({ grossCents: 2400, paidGrossCents: 0, outstandingCents: 2400 });
    expect(jan.payments).toHaveLength(2);

    const feb = (await teacher2.get(`/v1/teachers/${ids.teacherVesa}/statements/2027-02`)).body;
    expect(feb).toMatchObject({ grossCents: 500, adjustmentsCents: 500 });
    expect(feb.adjustments[0]).toMatchObject({ relatesToMonth: '2027-01', reason: 'Material preparation in January' });

    // Year dashboard keeps approval and payment apart.
    const dash = (await teacher2.get(`/v1/teachers/${ids.teacherVesa}/pay-dashboard?year=2027`)).body;
    expect(dash.months[0]).toMatchObject({ month: '2027-01', locked: true, plannedMinutes: 90, deliveredMinutes: 90, approvedMinutes: 90, approvedCents: 2400, paidGrossCents: 0, outstandingCents: 2400 });
    expect(dash.months[1]).toMatchObject({ month: '2027-02', adjustmentsCents: 500, grossCents: 500 });
    expect(dash.totals.grossCents).toBe(2900);

    // Exports.
    const pdf = await ctx.app.inject({ method: 'GET', url: `/v1/teachers/${ids.teacherVesa}/statements/2027-01/pdf`, headers: { authorization: `Bearer ${teacher2.token}` } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.rawPayload.toString('latin1')).toContain('Vesa Bytyqi');
    const xlsx = await ctx.app.inject({ method: 'GET', url: '/v1/pay-periods/2027-01/export.xlsx', headers: { authorization: `Bearer ${finance.token}` } });
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');
    expect(xlsx.rawPayload.toString('utf8')).toContain('Vesa Bytyqi');
  });

  it('a teacher cannot read another teacher\'s statement, dashboard or PDF (scenario G)', async () => {
    const teacher = await ctx.as('teacher@scantech.test');
    const vesa = ctx.ids.teacherVesa;
    expect((await teacher.get(`/v1/teachers/${vesa}/statements/2027-01`)).status).toBe(403);
    expect((await teacher.get(`/v1/teachers/${vesa}/pay-dashboard?year=2027`)).status).toBe(403);
    expect((await teacher.get(`/v1/teachers/${vesa}/statements/2027-01/pdf`)).status).toBe(403);
    expect((await teacher.get('/v1/pay-periods/2027-01')).status).toBe(403);
    const other = await ctx.as('admin@demo-two.test');
    expect((await other.get(`/v1/teachers/${vesa}/statements/2027-01`)).status).toBe(404);
  });
});

describe('bulk approval and correction requests', () => {
  it('approves eligible rows in bulk, skips rows that need a note, and stays idempotent', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      start: '17:00', end: '20:00', breakMin: 15, from: FRIDAY, to: '2027-01-22',
    });
    await admin.post(`/v1/students/${ids.studentDren}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });
    for (const o of occurrences.slice(0, 2)) await teachClass(ctx, teacher, o, { breakMinutes: 15, ...present() });
    // The third class ends 30 minutes early: an exception that needs a review note.
    const third = occurrences[2];
    ctx.clock.set(third.startsAt);
    await teacher.post(`/v1/occurrences/${third.id}/session-actions`, { action: 'start', idempotencyKey: key() });
    await teacher.post(`/v1/occurrences/${third.id}/attendance`, present());
    ctx.clock.set(new Date(new Date(third.endsAt).getTime() - 30 * 60_000));
    await teacher.post(`/v1/occurrences/${third.id}/session-actions`, { action: 'end', idempotencyKey: key() });

    const rows = (await manager.get(`/v1/approvals/teaching?teacherId=${ids.teacherArben}&month=2027-01`)).body;
    expect(rows).toHaveLength(3);
    const ids3 = rows.map((r: any) => r.teachingSessionId);
    const bulk = await manager.post('/v1/approvals/teaching/bulk-approve', { sessionIds: ids3 });
    expect(bulk.body).toMatchObject({ approved: 2, skipped: 1 });
    expect(bulk.body.results.find((r: any) => !r.ok).code).toBe('note_required');
    const retry = await manager.post('/v1/approvals/teaching/bulk-approve', { sessionIds: ids3 });
    expect(retry.body).toMatchObject({ approved: 0, skipped: 1 });
    expect(retry.body.results.filter((r: any) => r.replayed).map((r: any) => r.amountCents)).toEqual([4125, 4125]);
    expect((await teacher.post('/v1/approvals/teaching/bulk-approve', { sessionIds: ids3 })).status).toBe(403);
    expect((await manager.get(`/v1/approvals/teaching?groupId=${ids.groupPython}&status=needs_review`)).body).toHaveLength(1);
  });

  it('a teacher requests a correction, sees the disputed minutes, and gets the answer in-app', async () => {
    const { ids } = ctx;
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const finance = await ctx.as('finance@scantech.test');
    const { occurrences } = await vesaClasses({ from: FRIDAY, to: FRIDAY });
    const t = await teachClass(ctx, teacher2, occurrences[0], present());

    const req = await teacher2.post('/v1/pay-corrections', { month: '2027-01', teachingSessionId: t.id, message: 'I stayed 15 minutes longer for an exam review' });
    expect(req.status).toBe(201);
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.post('/v1/pay-corrections', { month: '2027-01', teachingSessionId: t.id, message: 'Not my class at all' })).body.error.code).toBe('wrong_session');
    expect((await teacher.get('/v1/pay-corrections')).body).toHaveLength(0);

    const dash = (await teacher2.get(`/v1/teachers/${ids.teacherVesa}/pay-dashboard?year=2027`)).body;
    expect(dash.months[0]).toMatchObject({ disputedMinutes: 90, pendingMinutes: 90, expectedCents: 2400 });

    const list = (await finance.get('/v1/pay-corrections?status=open')).body;
    expect(list).toHaveLength(1);
    expect((await teacher2.post(`/v1/pay-corrections/${req.body.id}/answer`, { status: 'resolved', resolution: 'ok' })).status).toBe(403);
    const ans = await finance.post(`/v1/pay-corrections/${req.body.id}/answer`, { status: 'resolved', resolution: 'Added 15 minutes as an adjustment in February' });
    expect(ans.status).toBe(200);
    expect((await finance.post(`/v1/pay-corrections/${req.body.id}/answer`, { status: 'declined', resolution: 'again' })).body.error.code).toBe('already_answered');
    await ctx.drain();
    const inbox = (await teacher2.get('/v1/notifications')).body;
    const answered = (inbox.items ?? inbox).filter((n: any) => n.eventType === 'pay_correction_answered');
    expect(answered).toHaveLength(1);
    expect(answered[0].body).toContain('Added 15 minutes');
  });
});
