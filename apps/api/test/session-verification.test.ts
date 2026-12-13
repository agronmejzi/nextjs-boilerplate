/** Requirement 19: optional room-code / location / network check at class start and end. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('session verification', () => {
  it('is off by default, flags or blocks failed checks, and stores only results', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5,
      start: '17:00', end: '19:00', from: FRIDAY, to: '2027-01-29',
    });
    const act = (occ: any, action: string, extra: object = {}) =>
      teacher.post(`/v1/occurrences/${occ.id}/session-actions`, { action, idempotencyKey: key(), ...extra });

    // Off by default: nothing asked, nothing stored.
    expect((await teacher.get('/v1/me/verification-policy')).body).toMatchObject({ mode: 'off' });
    ctx.clock.set(occurrences[0].startsAt);
    const s0 = await act(occurrences[0], 'start');
    expect(s0.status).toBe(200);
    expect(s0.body.teaching.events[0].verification).toBeNull();
    ctx.clock.set(occurrences[0].endsAt);
    await act(occurrences[0], 'end');

    // Settings are for schedulers only, and the teacher never sees room codes.
    expect((await teacher.get('/v1/verification/settings')).status).toBe(403);
    const settings = await admin.get('/v1/verification/settings');
    expect(settings.body.rooms.find((r: any) => r.id === ids.roomA1).qrCode).toBe('LABPRS42');
    expect(JSON.stringify((await teacher.get('/v1/me/verification-policy')).body)).not.toContain('LABPRS42');

    // Flag mode with room code + location, checked at start and end.
    const put = await admin.put('/v1/verification/settings', { mode: 'flag', methods: ['room_qr', 'location'], checkAt: ['start', 'end'] });
    expect(put.status).toBe(200);
    expect((await admin.put('/v1/verification/settings', { mode: 'require', methods: [], checkAt: ['start'] })).status).toBe(400);

    ctx.clock.set(occurrences[1].startsAt);
    const ok = await act(occurrences[1], 'start', { verification: { roomCode: 'labprs42' } });
    expect(ok.status).toBe(200);
    expect(ok.body.teaching.events[0].verification.verified).toBe(true);
    expect(ok.body.teaching.exceptions).not.toContain('verification_failed');
    // Location ~2 km away fails; the event keeps only the rounded distance, never the coordinates.
    ctx.clock.set(occurrences[1].endsAt);
    const far = await act(occurrences[1], 'end', { verification: { location: { lat: 42.6449, lng: 21.1655, accuracy: 20 } } });
    expect(far.status).toBe(200);
    const endEvt = far.body.teaching.events.at(-1);
    expect(endEvt.verification.verified).toBe(false);
    expect(endEvt.verification.results.find((r: any) => r.method === 'location').detail).toBe('2000m');
    expect(JSON.stringify(endEvt)).not.toContain('42.6449');
    expect(far.body.teaching.exceptions).toContain('verification_failed');
    expect(far.body.teaching.approvalStatus).toBe('needs_review');

    // Require mode: a failed check blocks the start unless the teacher gives a reason (then it goes to review).
    await admin.put('/v1/verification/settings', { mode: 'require', methods: ['room_qr', 'network'], checkAt: ['start'] });
    ctx.clock.set(occurrences[2].startsAt);
    const blocked = await act(occurrences[2], 'start', { verification: { roomCode: 'WRONG123' } });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('verification_failed');
    // The school network (test requests come from 127.0.0.1) passes on its own.
    const campus = await admin.put(`/v1/campuses/${ids.campusPristina}/verification`, { latitude: 42.6629, longitude: 21.1655, radiusM: 150, networks: ['127.0.0.0/8'] });
    expect(campus.status).toBe(200);
    const viaNet = await act(occurrences[2], 'start');
    expect(viaNet.status).toBe(200);
    expect(viaNet.body.teaching.events[0].verification.verified).toBe(true);
    ctx.clock.set(occurrences[2].endsAt);
    await act(occurrences[2], 'end');

    await admin.put(`/v1/campuses/${ids.campusPristina}/verification`, { latitude: 42.6629, longitude: 21.1655, radiusM: 150, networks: [] });
    // Rotating the room code invalidates the printed one.
    const rotated = await admin.post(`/v1/rooms/${ids.roomA1}/qr-code`);
    expect(rotated.body.qrCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    ctx.clock.set(occurrences[3].startsAt);
    expect((await act(occurrences[3], 'start', { verification: { roomCode: 'LABPRS42' } })).status).toBe(409);
    const manual = await act(occurrences[3], 'start', { verification: { roomCode: 'LABPRS42' }, manualExceptionReason: 'QR sticker was replaced today' });
    expect(manual.status).toBe(200);
    expect(manual.body.teaching.exceptions).toContain('verification_failed');
  });
});
