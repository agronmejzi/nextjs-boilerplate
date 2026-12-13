/**
 * FIRST DELIVERY, end to end: admin -> student -> verified guardian ->
 * enrollment in Python -> weekly class -> teacher start/attendance/pause/
 * resume/end -> guardian timeline -> manager approval -> finance.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('first delivery workflow', () => {
  it('runs from student creation to finance without manual hour counting', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');

    // 1. Admin creates a student. Duplicate detection runs first.
    const studentInput = { firstName: 'Arta', lastName: 'Krasniqi', dateOfBirth: '2010-05-14', campusId: ids.campusPristina };
    const created = await admin.post('/v1/students', studentInput);
    expect(created.status).toBe(201);
    expect(created.body.studentNumber).toBe('SCA-00004');
    const studentId = created.body.id;

    const dup = await admin.post('/v1/students', studentInput);
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('possible_duplicate');
    expect(dup.body.error.details[0].id).toBe(studentId);

    // 2. Guardian link starts pending and grants nothing until verified.
    const link = await admin.post(`/v1/students/${studentId}/guardians`, {
      guardianEmail: 'guardian@scantech.test', guardianName: 'Merita Berisha', relationship: 'mother', isPayer: true,
    });
    expect(link.status).toBe(201);
    expect(link.body.status).toBe('pending');
    const guardian = await ctx.as('guardian@scantech.test');
    expect((await guardian.get(`/v1/students/${studentId}/timeline`)).status).toBe(403);

    const verified = await admin.post(`/v1/guardian-links/${link.body.id}/verify`, { method: 'id_document_checked' });
    expect(verified.status).toBe(200);
    expect(verified.body.status).toBe('verified');
    expect((await guardian.get(`/v1/students/${studentId}/timeline`)).status).toBe(200);

    // 3. Enroll in the Python group: an invoice with 3 installments is issued automatically.
    const enr = await admin.post(`/v1/students/${studentId}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY, installments: 3 });
    expect(enr.status).toBe(201);
    const invoice = (await (await ctx.as('finance@scantech.test')).get(`/v1/invoices/${enr.body.invoiceId}`)).body;
    expect(invoice.totalCents).toBe(30000);
    expect(invoice.installments.map((i: any) => i.amountCents)).toEqual([10000, 10000, 10000]);

    // 4. Preview, then publish a weekly Friday class 17:00-20:00 with a 15-minute planned break.
    const seriesInput = {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      startTime: '17:00', endTime: '20:00', plannedBreakMinutes: 15, effectiveFrom: FRIDAY, effectiveTo: '2027-03-26',
    };
    const preview = await admin.post('/v1/schedule/series/preview', seriesInput);
    expect(preview.status).toBe(200);
    expect(preview.body.conflicts).toEqual([]);
    expect(preview.body.occurrences).toHaveLength(12);
    expect(preview.body.occurrences[0]).toMatchObject({ localDate: FRIDAY, startsAt: '2027-01-08T16:00:00.000Z' });
    const series = await admin.post('/v1/schedule/series', seriesInput);
    expect(series.status).toBe(201);

    // 5. Teacher sees the class in Today's Schedule. A schedule alone creates no attendance.
    const teacher = await ctx.as('teacher@scantech.test');
    const today = await teacher.get(`/v1/teacher/today?date=${FRIDAY}`);
    expect(today.body).toHaveLength(1);
    const occ = today.body[0];
    expect(occ.teaching).toBeNull();
    const roster0 = await teacher.get(`/v1/occurrences/${occ.id}/roster`);
    expect(roster0.body.find((r: any) => r.studentId === studentId).attendance).toBeNull();

    // Attendance before the class starts is refused.
    const early = await teacher.post(`/v1/occurrences/${occ.id}/attendance`, { records: [{ studentId, status: 'present' }] });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('class_not_started');

    // 6. Start at 17:00 (server time).
    ctx.clock.set('2027-01-08T16:00:00Z');
    const start = await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'start', idempotencyKey: key() });
    expect(start.status).toBe(200);
    expect(start.body.teaching.state).toBe('in_progress');

    // Guardian sees that the class began, with no claim that the child attended.
    await ctx.drain();
    let timeline = (await guardian.get(`/v1/students/${studentId}/timeline`)).body;
    expect(timeline.map((t: any) => t.type)).toEqual(['class_started']);
    expect(timeline[0].verification).toBe('class_session');

    // 7. Teacher confirms attendance: a separate, verified event.
    ctx.clock.set('2027-01-08T16:05:00Z');
    const att = await teacher.post(`/v1/occurrences/${occ.id}/attendance`, { records: [{ studentId, status: 'present' }] });
    expect(att.status).toBe(200);
    timeline = (await guardian.get(`/v1/students/${studentId}/timeline`)).body;
    expect(timeline.map((t: any) => [t.type, t.verification])).toEqual([
      ['attendance_present', 'verified_teacher'],
      ['class_started', 'class_session'],
    ]);

    // 8. Pause 18:30, resume 18:45 (15 unpaid minutes), end 20:00.
    ctx.clock.set('2027-01-08T17:30:00Z');
    expect((await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'pause', idempotencyKey: key() })).body.teaching.state).toBe('paused');
    // Invalid transition is rejected.
    const bad = await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'pause', idempotencyKey: key() });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('invalid_transition');
    ctx.clock.set('2027-01-08T17:45:00Z');
    await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'resume', idempotencyKey: key() });
    ctx.clock.set('2027-01-08T19:00:00Z');
    const end = await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'end', idempotencyKey: key() });
    expect(end.body.teaching).toMatchObject({ state: 'ended', payableMinutes: 165, plannedMinutes: 165, approvalStatus: 'pending', exceptions: [] });

    // Guardian timeline is accurate and ordered.
    await ctx.drain();
    timeline = (await guardian.get(`/v1/students/${studentId}/timeline`)).body;
    expect(timeline.map((t: any) => t.type)).toEqual(['class_ended', 'class_resumed', 'class_paused', 'attendance_present', 'class_started']);

    // Inbox: in-app is really delivered; email and WhatsApp go through the sandbox and are labelled simulated.
    const inbox = (await guardian.get('/v1/notifications')).body.filter((n: any) => n.body.includes('Python Fillestar A') && n.subject.length);
    const forArta = inbox.filter((n: any) => n.subject.includes('Arta') || n.body.includes('Arta'));
    expect(forArta.length).toBeGreaterThan(0);
    expect(inbox.filter((n: any) => n.channel === 'in_app').every((n: any) => n.simulated === false && n.status === 'delivered')).toBe(true);
    expect(inbox.filter((n: any) => n.channel !== 'in_app').every((n: any) => n.simulated === true && n.status === 'sent')).toBe(true);
    expect(new Set(inbox.map((n: any) => n.channel))).toEqual(new Set(['in_app', 'email', 'whatsapp']));

    // 9. Manager approves; the amount comes from the rate, not manual counting.
    const manager = await ctx.as('manager@scantech.test');
    const pending = (await manager.get('/v1/approvals/teaching?status=pending')).body;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ payableMinutes: 165, pausedMinutes: 15, amountCents: 4125 });
    const approve = await manager.post(`/v1/approvals/teaching/${pending[0].teachingSessionId}/approve`, {});
    expect(approve.body).toEqual({ replayed: false, amountCents: 4125, payMonth: '2027-01' });
    const again = await manager.post(`/v1/approvals/teaching/${pending[0].teachingSessionId}/approve`, {});
    expect(again.body).toEqual({ replayed: true, amountCents: 4125, payMonth: '2027-01' });

    // 10. Finance: record one installment; student balance and teacher compensation stay separate.
    const finance = await ctx.as('finance@scantech.test');
    const pay = await finance.post('/v1/payments', {
      invoiceId: enr.body.invoiceId, amountCents: 10000, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key(),
    });
    expect(pay.status).toBe(201);
    expect(pay.body.invoice.outstandingCents).toBe(20000);
    const overview = (await finance.get('/v1/finance/overview')).body;
    const bal = overview.students.balances.find((b: any) => b.studentId === studentId);
    expect(bal).toMatchObject({ billedCents: 30000, paidCents: 10000, outstandingCents: 20000 });
    const arben = overview.teachers.summaries.find((s: any) => s.teacherId === ids.teacherArben);
    expect(arben).toMatchObject({ approvedMinutes: 165, approvedAmountCents: 4125 });

    // Audit trail captured each sensitive step.
    const audit = (await admin.get('/v1/audit')).body.map((a: any) => a.action);
    for (const a of ['student.created', 'guardian_link.verified', 'enrollment.created', 'schedule_series.published',
      'teaching_session.start', 'attendance.confirmed', 'teaching_session.end', 'teaching_session.approved', 'payment.recorded']) {
      expect(audit).toContain(a);
    }
  });
});
