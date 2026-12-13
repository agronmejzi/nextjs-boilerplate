/** Requirements 06 (dashboard), 14/15 (information centers, announcements), 17 (daily guardian report). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, teachClass, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

/** Elira and Dren in Python Fillestar A, Fridays 17:00–20:00 local, two weeks. */
async function fridays() {
  const admin = await ctx.as('admin@scantech.test');
  const enr = [];
  for (const s of [ctx.ids.studentElira, ctx.ids.studentDren]) enr.push((await admin.post(`/v1/students/${s}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY })).body);
  const { occurrences } = await publishWeekly(admin, {
    groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5, start: '17:00', end: '20:00', breakMin: 15, from: FRIDAY, to: '2027-01-15',
  });
  return { admin, occurrences, enr };
}

const metric = (d: any, k: string) => d.metrics.find((m: any) => m.key === k);

describe('institutional dashboard', () => {
  it('computes metrics from records, links each to its records, and hides finance without permission', async () => {
    const { occurrences, enr } = await fridays();
    const teacher = await ctx.as('teacher@scantech.test');
    await teachClass(ctx, teacher, occurrences[0], { attendance: [{ studentId: ctx.ids.studentElira, status: 'present' }, { studentId: ctx.ids.studentDren, status: 'late' }] });
    const finance = await ctx.as('finance@scantech.test');
    const pay = await finance.post('/v1/payments', { invoiceId: enr[0].invoiceId, amountCents: 10000, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key() });
    await finance.post(`/v1/payments/${pay.body.paymentId}/reverse`, { amountCents: 1000, reason: 'Counted twice', idempotencyKey: key() });
    const manager = await ctx.as('manager@scantech.test');
    const rows = (await manager.get('/v1/approvals/teaching?status=pending')).body;
    expect(rows).toHaveLength(1);
    expect((await manager.post(`/v1/approvals/teaching/${rows[0].teachingSessionId}/approve`, {})).status).toBe(200);

    const admin = await ctx.as('admin@scantech.test');
    const dr = await admin.get('/v1/dashboard?from=2027-01-01&to=2027-01-31');
    if (dr.status !== 200) throw new Error(JSON.stringify(dr.body));
    const d = dr.body;
    expect(metric(d, 'enrollments_active')).toMatchObject({ value: 2, detail: { new: 0 }, link: '/app/students' });
    expect(metric(d, 'classes_scheduled').value).toBe(2);
    expect(metric(d, 'classes_delivered').value).toBe(1);
    expect(metric(d, 'attendance_rate')).toMatchObject({ value: 10000, detail: { present: 1, late: 1, absent: 0 } });
    expect(metric(d, 'collections')).toMatchObject({ value: 9000, currency: 'EUR', detail: { reversals: 1 } });
    expect(metric(d, 'teaching_pay_approved').value).toBeGreaterThan(0);
    expect(metric(d, 'other_costs')).toMatchObject({ value: 0, detail: { entries: 0 }, link: '/app/profitability' });
    expect(metric(d, 'academic_performance')).toMatchObject({ value: null, detail: { grades: 0 }, link: '/app/learning' });
    expect(Date.parse(metric(d, 'classes_delivered').lastRecordAt)).toBe(Date.parse(occurrences[0].endsAt));

    // Managers have no finance permission: those figures are withheld, not zero.
    const md = (await manager.get('/v1/dashboard?from=2027-01-01&to=2027-01-31')).body;
    expect(metric(md, 'collections')).toMatchObject({ value: null, unavailable: 'no_permission', link: null });
    expect(metric(md, 'other_costs')).toMatchObject({ value: null, unavailable: 'no_permission' });
    // Campus filter: nothing in Prizren.
    const pz = (await admin.get(`/v1/dashboard?from=2027-01-01&to=2027-01-31&campusId=${ctx.ids.campusPrizren}`)).body;
    expect(metric(pz, 'classes_scheduled').value).toBe(0);
    expect(metric(pz, 'collections').value).toBe(0);
    // Other school and other roles.
    const other = (await (await ctx.as('admin@demo-two.test')).get('/v1/dashboard?from=2027-01-01&to=2027-01-31')).body;
    expect(metric(other, 'classes_scheduled').value).toBe(0);
    expect((await teacher.get('/v1/dashboard')).status).toBe(403);
    expect((await admin.get('/v1/dashboard?from=2027-02-01&to=2027-01-01')).status).toBe(400);
  });
});

describe('student and teacher information centers', () => {
  it('shows the guardian the current and next lesson with countdown, delays and holidays', async () => {
    const { occurrences, admin } = await fridays();
    await admin.post('/v1/calendar/closures', { title: 'Dita e Pavarësisë', startsOn: '2027-02-17', endsOn: '2027-02-17' });
    const guardian = await ctx.as('guardian@scantech.test');
    ctx.clock.set('2027-01-08T15:30:00Z'); // 16:30 local
    let info = (await guardian.get(`/v1/students/${ctx.ids.studentElira}/info-center`)).body;
    expect(info.current).toBeNull();
    expect(info.next).toMatchObject({ groupName: 'Python Fillestar A', roomName: expect.any(String), teacherName: 'Arben Krasniqi', plannedBreakMinutes: 15, startsInSeconds: 1800 });
    expect(info.calendar.map((c: any) => c.title)).toContain('Dita e Pavarësisë');
    expect(info.certificates).toEqual([]);

    // 17:05, the teacher has not started: shown as not started yet, not as a lesson in progress.
    ctx.clock.set('2027-01-08T16:05:00Z');
    info = (await guardian.get(`/v1/students/${ctx.ids.studentElira}/info-center`)).body;
    expect(info.current).toMatchObject({ id: occurrences[0].id, notStartedYet: true, startedLateMinutes: null });
    const teacher = await ctx.as('teacher@scantech.test');
    await teacher.post(`/v1/occurrences/${occurrences[0].id}/session-actions`, { action: 'start', idempotencyKey: key(), manualExceptionReason: 'Trafik' });
    info = (await guardian.get(`/v1/students/${ctx.ids.studentElira}/info-center`)).body;
    expect(info.current).toMatchObject({ notStartedYet: false, startedLateMinutes: 5, sessionState: 'in_progress' });
    expect(info.next.id).toBe(occurrences[1].id);
    // Ended early: no longer shown as the current lesson.
    ctx.clock.advanceMinutes(30);
    await teacher.post(`/v1/occurrences/${occurrences[0].id}/session-actions`, { action: 'end', idempotencyKey: key(), manualExceptionReason: 'Mbaroi herët' });
    expect((await guardian.get(`/v1/students/${ctx.ids.studentElira}/info-center`)).body.current).toBeNull();

    expect((await (await ctx.as('guardian2@scantech.test')).get(`/v1/students/${ctx.ids.studentElira}/info-center`)).status).toBe(403);
  });

  it("shows the teacher's month with cancellations, non-working days and changes", async () => {
    const { admin } = await fridays();
    await admin.post('/v1/calendar/closures', { title: 'Pushim', startsOn: '2027-01-15', endsOn: '2027-01-15' });
    const teacher = await ctx.as('teacher@scantech.test');
    const info = (await teacher.get('/v1/teacher/info-center?from=2027-01-01&to=2027-01-31')).body;
    expect(info.totals).toEqual({ classes: 1, cancelled: 1, plannedMinutes: 165 });
    expect(info.nonWorkingDays.map((d: any) => d.title)).toEqual(['Pushim']);
    expect(info.recentChanges[0]).toMatchObject({ kind: 'cancelled', groupName: 'Python Fillestar A' });
    expect((await (await ctx.as('teacher2@scantech.test')).get('/v1/teacher/info-center?from=2027-01-01&to=2027-01-31')).body.schedule).toHaveLength(0);
    expect((await (await ctx.as('guardian@scantech.test')).get('/v1/teacher/info-center')).status).toBe(403);
  });
});

describe('announcements', () => {
  it('teachers acknowledge and RSVP; audiences are respected; publishers see responses', async () => {
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.post('/v1/announcements', { kind: 'meeting', audience: 'teachers', title: 'X', body: 'Y' })).status).toBe(403);
    const meeting = await manager.post('/v1/announcements', {
      kind: 'meeting', audience: 'teachers', title: 'Mbledhja e stafit', body: 'E hënë 18:00, salla 1.', startsAt: '2027-01-11T17:00:00Z', important: true, requiresAck: true, rsvp: true,
    });
    expect(meeting.status).toBe(201);
    const list = (await teacher.get('/v1/announcements')).body;
    expect(list[0]).toMatchObject({ title: 'Mbledhja e stafit', requiresAck: true, acknowledgedAt: null, myRsvp: null });
    expect(list[0].ackCount).toBeUndefined();
    await teacher.post(`/v1/announcements/${meeting.body.id}/respond`, { acknowledge: true });
    await teacher.post(`/v1/announcements/${meeting.body.id}/respond`, { rsvp: 'yes' });
    expect((await teacher.get('/v1/announcements')).body[0]).toMatchObject({ acknowledgedAt: '2027-01-08T08:00:00.000Z', myRsvp: 'yes' });
    expect((await manager.get(`/v1/announcements/${meeting.body.id}/responses`)).body).toEqual([{ name: 'Arben Krasniqi', acknowledgedAt: '2027-01-08T08:00:00.000Z', rsvp: 'yes' }]);

    // Guardians never see teacher-only items and cannot respond to them.
    const guardian = await ctx.as('guardian@scantech.test');
    expect((await guardian.get('/v1/announcements')).body).toHaveLength(0);
    expect((await guardian.post(`/v1/announcements/${meeting.body.id}/respond`, { acknowledge: true })).status).toBe(404);
    // Other schools neither.
    expect((await (await ctx.as('teacher@demo-two.test')).get('/v1/announcements')).body).toHaveLength(0);
  });

  it('an emergency reaches every verified guardian on all emergency channels; a school event by in-app and email', async () => {
    const admin = await ctx.as('admin@scantech.test');
    await admin.post('/v1/announcements', { kind: 'emergency', audience: 'everyone', title: 'Shkolla mbyllet sot në ora 12 për shkak të borës', body: 'Ju lutemi merrni fëmijët.' });
    await admin.post('/v1/announcements', { kind: 'event', audience: 'guardians', title: 'Dita e hapur', body: 'Ejani!', startsAt: '2027-01-20T16:00:00Z' });
    await ctx.drain();
    const log = (await admin.get('/v1/notifications/log')).body;
    const em = log.filter((n: any) => n.eventType === 'emergency');
    expect(new Set(em.map((n: any) => n.recipientName))).toEqual(new Set(['Merita Berisha', 'Ilir Gashi']));
    // Merita has two children but gets one message per channel.
    expect(em.filter((n: any) => n.recipientName === 'Merita Berisha').map((n: any) => `${n.channel}:${n.status}`).sort())
      .toEqual(['email:sent', 'in_app:delivered', 'sms:suppressed', 'whatsapp:sent']);
    expect(em[0]).toMatchObject({ urgency: 'emergency' });
    const ev = log.filter((n: any) => n.eventType === 'school_event' && n.recipientName === 'Ilir Gashi');
    expect(ev.map((n: any) => n.channel).sort()).toEqual(['email', 'in_app']);
    expect(ev[0].subject).toBe('Event: Dita e hapur'); // Ilir reads English
    expect((await (await ctx.as('guardian@scantech.test')).get('/v1/announcements')).body.map((a: any) => a.kind).sort()).toEqual(['emergency', 'event']);
  });
});

describe('daily guardian report', () => {
  it('summarizes verified campus events, lessons, unconfirmed items and tomorrow; delivered once at the report time', async () => {
    const { occurrences } = await fridays();
    const admin = await ctx.as('admin@scantech.test');
    const dev = (await admin.post('/v1/campus/devices', { campusId: ctx.ids.campusPristina, name: 'Hyrja', kind: 'qr', directionMode: 'entry' })).body;
    const qr = (await admin.post(`/v1/students/${ctx.ids.studentElira}/credentials`, { kind: 'qr' })).body.qrValue;
    ctx.clock.set('2027-01-08T15:45:00Z');
    await ctx.app.inject({ method: 'POST', url: '/v1/devices/scans', headers: { 'x-device-key': dev.deviceKey }, payload: { events: [{ deviceEventId: '1', credential: qr, occurredAt: '2027-01-08T15:44:00Z' }] } });
    const teacher = await ctx.as('teacher@scantech.test');
    await teachClass(ctx, teacher, occurrences[0], { attendance: [{ studentId: ctx.ids.studentElira, status: 'present' }] });

    const guardian = await ctx.as('guardian@scantech.test');
    const r = (await guardian.get(`/v1/students/${ctx.ids.studentElira}/daily-report?date=${FRIDAY}`)).body;
    expect(r.campus).toMatchObject({ entryStatus: 'verified', exitStatus: 'unconfirmed', entry: { at: '2027-01-08T15:44:00.000Z', source: 'qr' }, exit: null });
    expect(r.lessons[0]).toMatchObject({ groupName: 'Python Fillestar A', attendance: 'present' });
    expect(r.counts).toEqual({ attended: 1, late: 0, absent: 0, unconfirmed: 0, cancelled: 0 });
    expect(r.grades).toEqual({ available: true, items: [] });
    expect(r.tomorrow.date).toBe('2027-01-09');

    // Dren was not marked by the teacher and has no gate event: both shown as unconfirmed, not as absent.
    const d = (await guardian.get(`/v1/students/${ctx.ids.studentDren}/daily-report?date=${FRIDAY}`)).body;
    expect(d.campus.entryStatus).toBe('unconfirmed');
    expect(d.lessons[0].attendance).toBe('unconfirmed');
    expect(d.counts).toMatchObject({ absent: 0, unconfirmed: 1 });
    expect((await (await ctx.as('guardian2@scantech.test')).get(`/v1/students/${ctx.ids.studentElira}/daily-report?date=${FRIDAY}`)).status).toBe(403);

    // 18:59 local: not yet. 19:00: one report per child; Luan had nothing today.
    ctx.clock.set('2027-01-08T17:59:00Z');
    expect((await ctx.tick()).dailyReports).toBe(0);
    ctx.clock.set('2027-01-08T18:00:00Z');
    expect((await ctx.tick()).dailyReports).toBe(2);
    expect((await ctx.tick()).dailyReports).toBe(0);
    const inbox = (await guardian.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'daily_report' && n.channel === 'in_app');
    expect(inbox.map((n: any) => n.subject).sort()).toEqual(['Raporti ditor i Dren: 08.01.2027', 'Raporti ditor i Elira: 08.01.2027']);
    // The message holds a link to the signed-in view, not the child's details.
    expect(inbox[0].body).toMatch(/\/app\/guardian\?child=[0-9a-f-]+&report=2027-01-08$/);
    expect(inbox[0].body).not.toContain('present');
    // Individual alerts were still sent: the summary does not replace them.
    expect((await guardian.get('/v1/notifications')).body.some((n: any) => n.eventType === 'attendance_present')).toBe(true);
  });
});
