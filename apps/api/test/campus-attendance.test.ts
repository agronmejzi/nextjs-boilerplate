/** Requirement 13: campus presence through device adapters and manual entry, separate from class attendance. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

async function device(directionMode: 'entry' | 'exit' | 'both' = 'entry', kind: 'qr' | 'rfid' | 'nfc' | 'access_system' = 'qr') {
  const admin = await ctx.as('admin@scantech.test');
  const d = await admin.post('/v1/campus/devices', { campusId: ctx.ids.campusPristina, name: `Hyrja ${directionMode}`, kind, directionMode });
  expect(d.status).toBe(201);
  return d.body as { id: string; deviceKey: string };
}

async function qrFor(studentId: string) {
  const admin = await ctx.as('admin@scantech.test');
  const c = await admin.post(`/v1/students/${studentId}/credentials`, { kind: 'qr' });
  expect(c.status).toBe(201);
  return c.body.qrValue as string;
}

const scan = (deviceKey: string, events: { deviceEventId: string; credential: string; occurredAt: string; direction?: string }[]) =>
  ctx.app.inject({ method: 'POST', url: '/v1/devices/scans', payload: { events }, headers: { 'x-device-key': deviceKey } });

const presence = async (date = FRIDAY) =>
  (await (await ctx.as('manager@scantech.test')).get(`/v1/campus/presence?campusId=${ctx.ids.campusPristina}&date=${date}`)).body;

const guardianCampus = async () =>
  (await (await ctx.as('guardian@scantech.test')).get('/v1/notifications')).body.filter((n: any) => n.eventType.startsWith('campus_') && n.channel === 'in_app');

describe('device scans', () => {
  it('records an entry with device, times and source; alerts the guardian once; handles duplicates, replays and unknown cards', async () => {
    const d = await device('entry');
    const qr = await qrFor(ctx.ids.studentElira);
    ctx.clock.set('2027-01-08T15:50:00Z');
    const r1 = await scan(d.deviceKey, [{ deviceEventId: 'e1', credential: qr, occurredAt: '2027-01-08T15:49:58Z' }]);
    expect(r1.statusCode).toBe(200);
    expect(r1.json().results[0]).toMatchObject({ status: 'accepted', direction: 'entry', alerted: true });
    // Same card again 40 s later: kept as a duplicate, no second alert. Same device event id again: replay.
    const r2 = await scan(d.deviceKey, [
      { deviceEventId: 'e2', credential: qr, occurredAt: '2027-01-08T15:50:38Z' },
      { deviceEventId: 'e1', credential: qr, occurredAt: '2027-01-08T15:49:58Z' },
      { deviceEventId: 'e3', credential: 'EDU1.not-a-real-card', occurredAt: '2027-01-08T15:50:40Z' },
      { deviceEventId: 'e4', credential: qr, occurredAt: '2027-01-08T16:30:00Z' },
    ]);
    expect(r2.json().results.map((x: any) => x.status)).toEqual(['replayed', 'duplicate', 'unknown_credential', 'rejected_future_time']);
    await ctx.drain();

    const alerts = await guardianCampus();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].body).toBe('Elira hyri në Prishtinë në 08.01, 16:49.');

    const p = await presence();
    const elira = p.students.find((s: any) => s.studentId === ctx.ids.studentElira);
    expect(elira.state).toBe('on_campus');
    expect(elira.events).toHaveLength(2);
    expect(elira.events[0]).toMatchObject({ source: 'qr', deviceName: 'Hyrja entry', direction: 'entry', occurredAt: '2027-01-08T15:49:58.000Z', receivedAt: '2027-01-08T15:50:00.000Z' });
    expect(elira.events[1].duplicateOf).toBe(elira.events[0].id);
    expect(p.counts.onCampus).toBe(1);
  });

  it('rejects bad, deactivated and foreign device keys; a card from one school means nothing in another', async () => {
    const d = await device('entry');
    const qr = await qrFor(ctx.ids.studentElira);
    expect((await scan(`${d.id}.wrong-secret`, [{ deviceEventId: 'x', credential: qr, occurredAt: '2027-01-08T07:59:00Z' }])).statusCode).toBe(401);
    expect((await scan('garbage', [{ deviceEventId: 'x', credential: qr, occurredAt: '2027-01-08T07:59:00Z' }])).statusCode).toBe(401);

    const other = await ctx.as('admin@demo-two.test');
    const od = await other.post('/v1/campus/devices', { campusId: ctx.ids.campusB, name: 'Gate', kind: 'qr', directionMode: 'entry' });
    const r = await scan(od.body.deviceKey, [{ deviceEventId: 'x', credential: qr, occurredAt: '2027-01-08T07:59:00Z' }]);
    expect(r.json().results[0].status).toBe('unknown_credential');
    // A school cannot register a device on another school's campus.
    expect((await other.post('/v1/campus/devices', { campusId: ctx.ids.campusPristina, name: 'X', kind: 'qr', directionMode: 'entry' })).status).toBe(404);

    await (await ctx.as('admin@scantech.test')).post(`/v1/campus/devices/${d.id}/deactivate`);
    expect((await scan(d.deviceKey, [{ deviceEventId: 'y', credential: qr, occurredAt: '2027-01-08T07:59:00Z' }])).statusCode).toBe(401);
  });

  it('a two-way reader alternates entry and exit; RFID UIDs match in any reader format; one card per student', async () => {
    const d = await device('both', 'rfid');
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.post(`/v1/students/${ctx.ids.studentDren}/credentials`, { kind: 'rfid', value: '04:A2:B3:C4' })).status).toBe(201);
    expect((await admin.post(`/v1/students/${ctx.ids.studentElira}/credentials`, { kind: 'rfid', value: '04a2b3c4' })).status).toBe(409);
    await scan(d.deviceKey, [
      { deviceEventId: 'a', credential: '04a2b3c4', occurredAt: '2027-01-08T07:00:00Z' },
      { deviceEventId: 'b', credential: '04 A2 B3 C4', occurredAt: '2027-01-08T07:45:00Z' },
    ]);
    await ctx.drain();
    const dren = (await presence()).students.find((s: any) => s.studentId === ctx.ids.studentDren);
    expect(dren.events.map((e: any) => `${e.direction}:${e.source}`)).toEqual(['entry:rfid', 'exit:rfid']);
    expect(dren.state).toBe('left');
    expect((await guardianCampus()).map((n: any) => n.eventType).sort()).toEqual(['campus_entry', 'campus_exit']);
    // Credentials are listed without their values.
    const creds = (await admin.get(`/v1/students/${ctx.ids.studentDren}/credentials`)).body;
    expect(creds[0]).toMatchObject({ kind: 'rfid', label: '•••B3C4', active: true });
    expect(JSON.stringify(creds)).not.toContain('04A2');
  });

  it('accepts a delayed batch in time order but does not send stale "live" alerts', async () => {
    const d = await device('both');
    const qr = await qrFor(ctx.ids.studentElira);
    ctx.clock.set('2027-01-08T12:00:00Z'); // device was offline since the morning
    const r = await scan(d.deviceKey, [
      { deviceEventId: 'late-2', credential: qr, occurredAt: '2027-01-08T09:30:00Z' },
      { deviceEventId: 'late-1', credential: qr, occurredAt: '2027-01-08T07:10:00Z' },
    ]);
    expect(r.json().results.map((x: any) => `${x.deviceEventId}:${x.direction}:${x.alerted}`)).toEqual(['late-1:entry:false', 'late-2:exit:false']);
    await ctx.drain();
    expect(await guardianCampus()).toHaveLength(0);
    const elira = (await presence()).students[0];
    expect(elira.events.every((e: any) => e.delayed)).toBe(true);
  });
});

describe('manual entry, missed exits and corrections', () => {
  it('staff record manually; a missing exit is flagged after closing; a wrong scan is voided and the guardian gets a correction', async () => {
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const body = { studentId: ctx.ids.studentElira, campusId: ctx.ids.campusPristina, direction: 'entry', note: 'Erdhi pa kartë' };
    expect((await teacher.post('/v1/campus/presence/manual', body)).status).toBe(403);
    const m = await manager.post('/v1/campus/presence/manual', body);
    expect(m.status).toBe(201);
    await ctx.drain();
    let p = await presence();
    expect(p.students[0]).toMatchObject({ state: 'on_campus' });
    expect(p.students[0].events[0]).toMatchObject({ source: 'manual', actorName: 'Driton Morina', note: 'Erdhi pa kartë' });

    // 22:30 local: no exit was recorded.
    ctx.clock.set('2027-01-08T21:30:00Z');
    p = await presence();
    expect(p.students[0].state).toBe('exit_missing');
    expect(p.counts.exitMissing).toBe(1);

    // It was Dren with his sister's card: void it.
    const v = await manager.post(`/v1/campus/presence/${m.body.id}/void`, { reason: 'Kartë e gabuar' });
    expect(v.body.corrections).toBe(3); // in-app, email, WhatsApp
    expect((await manager.post(`/v1/campus/presence/${m.body.id}/void`, { reason: 'again' })).body.error.code).toBe('already_voided');
    await ctx.drain();
    p = await presence();
    expect(p.students[0]).toMatchObject({ state: 'left', since: null });
    expect(p.students[0].events[0]).toMatchObject({ voided: true, voidReason: 'Kartë e gabuar' });
    const inbox = (await (await ctx.as('guardian@scantech.test')).get('/v1/notifications')).body;
    expect(inbox.some((n: any) => n.correctionOf && n.body.includes('anuloi'))).toBe(true);
  });
});

describe('entered campus but not confirmed in class', () => {
  async function friday() {
    const admin = await ctx.as('admin@scantech.test');
    for (const s of [ctx.ids.studentElira, ctx.ids.studentDren]) await admin.post(`/v1/students/${s}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
    const { occurrences } = await publishWeekly(admin, {
      groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5, start: '17:00', end: '20:00', from: FRIDAY, to: FRIDAY,
    });
    const d = await device('entry');
    const qrE = await qrFor(ctx.ids.studentElira);
    const qrD = await qrFor(ctx.ids.studentDren);
    ctx.clock.set('2027-01-08T15:52:00Z');
    await scan(d.deviceKey, [
      { deviceEventId: 'e', credential: qrE, occurredAt: '2027-01-08T15:50:00Z' },
      { deviceEventId: 'd', credential: qrD, occurredAt: '2027-01-08T15:51:00Z' },
    ]);
    return occurrences[0];
  }

  it('after the grace period, alerts the guardian and staff with careful wording, once', async () => {
    const occ = await friday();
    const teacher = await ctx.as('teacher@scantech.test');
    ctx.clock.set(occ.startsAt);
    await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'start', idempotencyKey: key() });
    await teacher.post(`/v1/occurrences/${occ.id}/attendance`, { records: [{ studentId: ctx.ids.studentDren, status: 'present' }] });
    ctx.clock.advanceMinutes(19);
    expect((await ctx.tick()).unconfirmed).toBe(0);
    ctx.clock.advanceMinutes(2);
    expect((await ctx.tick()).unconfirmed).toBe(1); // Elira only: Dren is confirmed
    expect((await ctx.tick()).unconfirmed).toBe(0);

    const g = (await guardianCampus()).find((n: any) => n.eventType === 'campus_unconfirmed');
    expect(g.body).toBe('Elira hyri në Prishtinë në 08.01, 16:50, por mësuesi ende nuk e ka konfirmuar në orën Python Fillestar A që filloi në 08.01, 17:00. Kjo nuk do të thotë domosdoshmërisht mungesë; stafi po e verifikon.');
    expect(g.urgency).toBe('high');
    const staff = (await (await ctx.as('manager@scantech.test')).get('/v1/notifications')).body.filter((n: any) => n.eventType === 'campus_unconfirmed_staff');
    expect(staff.length).toBeGreaterThan(0);
    expect(staff[0].subject).toBe('Për t’u verifikuar: Elira Berisha');
  });

  it('no alert when the child left before class', async () => {
    const occ = await friday();
    const manager = await ctx.as('manager@scantech.test');
    await manager.post('/v1/campus/presence/manual', { studentId: ctx.ids.studentElira, campusId: ctx.ids.campusPristina, direction: 'exit', occurredAt: '2027-01-08T15:53:00Z' });
    const teacher = await ctx.as('teacher@scantech.test');
    ctx.clock.set(occ.startsAt);
    await teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'start', idempotencyKey: key() });
    await teacher.post(`/v1/occurrences/${occ.id}/attendance`, { records: [{ studentId: ctx.ids.studentDren, status: 'present' }] });
    ctx.clock.advanceMinutes(30);
    expect((await ctx.tick()).unconfirmed).toBe(0);
  });

  it('no alert when the class was cancelled by a closure', async () => {
    await friday();
    await (await ctx.as('admin@scantech.test')).post('/v1/calendar/closures', { title: 'Festë', startsOn: FRIDAY, endsOn: FRIDAY });
    ctx.clock.set('2027-01-08T16:30:00Z');
    expect((await ctx.tick()).unconfirmed).toBe(0);
  });
});
