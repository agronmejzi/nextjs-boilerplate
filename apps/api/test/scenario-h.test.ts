/** Scenario H and requirement 16: closures, makeup classes and single-class moves. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

async function fridays(ctx: Ctx) {
  const admin = await ctx.as('admin@scantech.test');
  await admin.post(`/v1/students/${ctx.ids.studentElira}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
  await admin.post(`/v1/students/${ctx.ids.studentDren}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
  const py = await publishWeekly(admin, {
    groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5,
    start: '17:00', end: '20:00', from: FRIDAY, to: '2027-01-22',
  });
  return { admin, occ: py.occurrences };
}

describe('scenario H: closing the school on a Friday', () => {
  it('cancels only affected occurrences, prevents false absences and preserves the next Friday', async () => {
    const { admin, occ } = await fridays(ctx);
    const closure = { title: 'Festë zyrtare', startsOn: FRIDAY, endsOn: FRIDAY };

    const preview = await admin.post('/v1/calendar/closures/preview', closure);
    expect(preview.status).toBe(200);
    expect(preview.body.occurrences.map((o: any) => o.localDate)).toEqual([FRIDAY]);
    expect(preview.body).toMatchObject({ affectedStudents: 2, affectedTeachers: 1 });
    // Preview changes nothing.
    expect((await admin.get(`/v1/occurrences/${occ[0].id}`)).body.status).toBe('scheduled');

    const applied = await admin.post('/v1/calendar/closures', closure);
    expect(applied.status).toBe(201);
    expect(applied.body.cancelled).toBe(1);

    const after = (await admin.get(`/v1/occurrences?from=${FRIDAY}&to=2027-01-22`)).body;
    expect(after.map((o: any) => [o.localDate, o.status])).toEqual([
      ['2027-01-08', 'cancelled'], ['2027-01-15', 'scheduled'], ['2027-01-22', 'scheduled'],
    ]);

    // No false absence: the cancelled class cannot be started, so attendance cannot be recorded.
    const teacher = await ctx.as('teacher@scantech.test');
    ctx.clock.set(occ[0].startsAt);
    const start = await teacher.post(`/v1/occurrences/${occ[0].id}/session-actions`, { action: 'start', idempotencyKey: key() });
    expect(start.body.error.code).toBe('class_cancelled');
    const att = await teacher.post(`/v1/occurrences/${occ[0].id}/attendance`, { records: [{ studentId: ctx.ids.studentElira, status: 'absent' }] });
    expect(att.status).toBe(409);

    // Guardians get one cancellation alert per child per channel, without absence wording.
    await ctx.drain();
    const inbox = (await (await ctx.as('guardian@scantech.test')).get('/v1/notifications')).body.filter((n: any) => n.eventType === 'class_cancelled');
    expect(inbox).toHaveLength(6); // 2 children x 3 channels
    expect(inbox[0].body).toMatch(/Festë zyrtare/);

    // History is preserved.
    const hist = (await admin.get(`/v1/occurrences/${occ[0].id}/history`)).body;
    expect(hist.map((h: any) => h.kind)).toEqual(['cancelled']);

    // A new series does not create classes on the closed date.
    const p2 = await admin.post('/v1/schedule/series/preview', {
      groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherVesa, roomId: ctx.ids.roomA2, weekday: 5,
      startTime: '09:00', endTime: '10:00', effectiveFrom: FRIDAY, effectiveTo: '2027-01-15',
    });
    expect(p2.body.skippedForClosure).toEqual([FRIDAY]);
    expect(p2.body.occurrences.map((o: any) => o.localDate)).toEqual(['2027-01-15']);
  });

  it('proposes makeup dates and creates a makeup class linked to the cancelled one', async () => {
    const { admin, occ } = await fridays(ctx);
    await admin.post('/v1/calendar/closures', { title: 'Closure', startsOn: FRIDAY, endsOn: FRIDAY });
    const options = (await admin.get(`/v1/occurrences/${occ[0].id}/makeup-options`)).body;
    expect(options[0]).toEqual({ localDate: '2027-01-09', startTime: '17:00', endTime: '20:00' });
    expect(options.some((o: any) => o.localDate === '2027-01-15')).toBe(false); // the next Friday is occupied

    const makeup = await admin.post(`/v1/occurrences/${occ[0].id}/makeup`, { ...options[0], reason: 'Makeup for closure' });
    expect(makeup.status).toBe(201);
    expect(makeup.body).toMatchObject({ localDate: '2027-01-09', status: 'scheduled', startsAt: '2027-01-09T16:00:00.000Z' });
    const again = await admin.post(`/v1/occurrences/${occ[0].id}/makeup`, { localDate: '2027-01-10', startTime: '17:00', endTime: '20:00', reason: 'again' });
    expect(again.body.error.code).toBe('makeup_exists');
  });

  it('moving a class into an occupied room fails with a clear explanation', async () => {
    const { admin, occ } = await fridays(ctx);
    // Another group occupies Salla 2 on Saturday 9 January, 10:00-12:00.
    await publishWeekly(admin, {
      groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherVesa, roomId: ctx.ids.roomA2, weekday: 6,
      start: '10:00', end: '12:00', from: '2027-01-09', to: '2027-01-09',
    });
    const move = await admin.post(`/v1/occurrences/${occ[1].id}/reschedule`, {
      localDate: '2027-01-09', startTime: '11:00', endTime: '13:00', roomId: ctx.ids.roomA2, reason: 'Teacher request',
    });
    expect(move.status).toBe(409);
    expect(move.body.error.code).toBe('schedule_conflict');
    expect(move.body.error.message).toMatch(/Room Salla 2 is already booked/);
    // Nothing changed.
    expect((await admin.get(`/v1/occurrences/${occ[1].id}`)).body).toMatchObject({ localDate: '2027-01-15', roomId: ctx.ids.roomA1 });

    // A free slot works and is recorded in history.
    const ok = await admin.post(`/v1/occurrences/${occ[1].id}/reschedule`, {
      localDate: '2027-01-16', startTime: '10:00', endTime: '13:00', reason: 'Teacher request',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.startsAt).toBe('2027-01-16T09:00:00.000Z');
    expect((await admin.get(`/v1/occurrences/${occ[1].id}/history`)).body[0]).toMatchObject({ kind: 'rescheduled', reason: 'Teacher request' });
    // Families get one schedule-change alert per child with the new time and room, never the internal reason.
    await ctx.drain();
    const notes = ((await (await ctx.as('guardian@scantech.test')).get('/v1/notifications')).body as any[]).filter((n) => n.eventType === 'schedule_changed' && n.channel === 'in_app');
    expect(notes).toHaveLength(2); // Merita: Elira and Dren
    expect(notes[0].body).toContain('Python Fillestar A');
    expect(notes[0].body).toContain('16.01, 10:00');
    expect(JSON.stringify(notes)).not.toContain('Teacher request');
  });

  it('a closure on one campus leaves the other campus untouched', async () => {
    const { admin } = await fridays(ctx);
    const r = await admin.post('/v1/calendar/closures/preview', { title: 'Prizren only', startsOn: FRIDAY, endsOn: FRIDAY, campusId: ctx.ids.campusPrizren });
    expect(r.body.occurrences).toEqual([]);
  });
});
