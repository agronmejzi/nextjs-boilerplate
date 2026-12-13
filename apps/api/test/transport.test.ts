/** Requirement 40: routes, stops, assignments, trips, scans, estimates, guardian alerts and visibility windows, fares. */
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';

let ctx: Ctx;
// 09:00 in Prishtinë on a Friday; the morning route departs at 10:00 local (09:00Z).
beforeEach(async () => { ctx = await setup('2027-01-08T08:00:00Z'); });
afterEach(async () => { await ctx.close(); });

describe('school transport', () => {
  it('runs a trip end to end: driver-only operation, idempotent scans, estimates, guardian alerts and visibility window', async () => {
    const { ids } = ctx;
    const manager = await ctx.as('manager@scantech.test');
    const guardian = await ctx.as('guardian@scantech.test');
    expect((await guardian.get('/v1/transport/setup')).status).toBe(403);

    const vehicle = (await manager.post('/v1/transport/vehicles', { plate: '01-234-AB', capacity: 18 })).body;
    const driver = (await manager.post('/v1/transport/drivers', { name: 'Arben Krasniqi', phone: '+383 44 000 000', userId: ids.users.teacher })).body;
    const route = await manager.post('/v1/transport/routes', {
      name: 'Linja Veternik', campusId: ids.campusPristina, direction: 'to_school', vehicleId: vehicle.id, driverId: driver.id,
      departureTime: '10:00', weekdays: [1, 2, 3, 4, 5], monthlyFareCents: 2500,
      stops: [{ name: 'Veternik', offsetMinutes: 0 }, { name: 'Dardania', offsetMinutes: 10 }, { name: 'Kampusi', offsetMinutes: 25 }],
    });
    expect(route.status).toBe(201);
    const stops = (await manager.get('/v1/transport/setup')).body.routes[0].stops;
    const [veternik, dardania, kampusi] = stops.map((s: any) => s.id);
    expect((await manager.post('/v1/transport/assignments', { studentId: ids.studentDren, routeId: route.body.id, stopId: veternik, validFrom: '2027-01-01' })).status).toBe(201);
    expect((await manager.post('/v1/transport/assignments', { studentId: ids.studentElira, routeId: route.body.id, stopId: dardania, validFrom: '2027-01-01' })).status).toBe(201);
    expect((await manager.post('/v1/transport/assignments', { studentId: ids.studentElira, routeId: route.body.id, stopId: veternik, validFrom: '2027-01-05' })).body.error.code).toBe('already_assigned');

    // Only the route's driver (or a manager) sees and runs the trip.
    const arben = await ctx.as('teacher@scantech.test');
    const trips = (await arben.get(`/v1/transport/trips?date=${FRIDAY}`)).body;
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ routeName: 'Linja Veternik', status: 'planned', riders: 2, plate: '01-234-AB' });
    const trip = trips[0].id;
    const vesa = await ctx.as('teacher2@scantech.test');
    expect((await vesa.get(`/v1/transport/trips?date=${FRIDAY}`)).status).toBe(403);
    expect((await vesa.post(`/v1/transport/trips/${trip}/actions`, { action: 'start', idempotencyKey: key() })).status).toBe(403);

    // Guardian before the window: plan only, no position.
    let mine = (await guardian.get(`/v1/transport/my-children?date=${FRIDAY}`)).body;
    expect(mine.map((m: any) => m.child).sort()).toEqual(['Dren', 'Elira']);
    expect(mine.find((m: any) => m.child === 'Elira').stop).toMatchObject({ name: 'Dardania', plannedAt: '2027-01-08T09:10:00.000Z', estimatedAt: '2027-01-08T09:10:00.000Z' });
    expect((await (await ctx.as('guardian2@scantech.test')).get(`/v1/transport/my-children?date=${FRIDAY}`)).body).toEqual([]);

    ctx.clock.set('2027-01-08T08:58:00Z');
    const start = key();
    expect((await arben.post(`/v1/transport/trips/${trip}/actions`, { action: 'start', idempotencyKey: start })).body).toEqual({ ok: true });
    expect((await arben.post(`/v1/transport/trips/${trip}/actions`, { action: 'start', idempotencyKey: start })).body).toEqual({ duplicate: true });
    await arben.post(`/v1/transport/trips/${trip}/location`, { lat: 42.64, lng: 21.17 });
    mine = (await guardian.get(`/v1/transport/my-children?date=${FRIDAY}`)).body;
    expect(mine[0].location).toMatchObject({ lat: 42.64, lng: 21.17 });

    // Dren boards at Veternik; a repeated scan (retry or second tap) sends nothing more.
    ctx.clock.set('2027-01-08T09:03:00Z');
    const b = key();
    expect((await arben.post(`/v1/transport/trips/${trip}/scans`, { studentId: ids.studentDren, kind: 'board', source: 'manual', idempotencyKey: b })).body.duplicate).toBe(false);
    expect((await arben.post(`/v1/transport/trips/${trip}/scans`, { studentId: ids.studentDren, kind: 'board', source: 'manual', idempotencyKey: b })).body.duplicate).toBe(true);
    expect((await arben.post(`/v1/transport/trips/${trip}/scans`, { studentId: ids.studentDren, kind: 'board', source: 'manual', idempotencyKey: key() })).body.duplicate).toBe(true);
    expect((await arben.post(`/v1/transport/trips/${trip}/scans`, { studentId: ids.studentLuan, kind: 'board', source: 'manual', idempotencyKey: key() })).body.error.code).toBe('not_assigned');
    expect((await arben.post(`/v1/transport/trips/${trip}/scans`, { studentId: ids.studentElira, kind: 'alight', source: 'manual', idempotencyKey: key() })).body.error.code).toBe('not_boarded');

    // Leaving Veternik 3 minutes late: Dardania is now expected at 10:13 and Elira's guardian is told.
    await arben.post(`/v1/transport/trips/${trip}/actions`, { action: 'arrive_stop', stopId: veternik, idempotencyKey: key() });
    mine = (await guardian.get(`/v1/transport/my-children?date=${FRIDAY}`)).body;
    expect(mine.find((m: any) => m.child === 'Elira').stop.estimatedAt).toBe('2027-01-08T09:13:00.000Z');
    expect(mine.find((m: any) => m.child === 'Dren').boardedAt).toBe('2027-01-08T09:03:00.000Z');

    ctx.clock.set('2027-01-08T09:14:00Z');
    await arben.post(`/v1/transport/trips/${trip}/actions`, { action: 'arrive_stop', stopId: dardania, idempotencyKey: key() });
    await arben.post(`/v1/transport/trips/${trip}/scans`, { studentId: ids.studentElira, kind: 'board', source: 'manual', idempotencyKey: key() });
    ctx.clock.set('2027-01-08T09:27:00Z');
    await arben.post(`/v1/transport/trips/${trip}/actions`, { action: 'arrive_stop', stopId: kampusi, idempotencyKey: key() });
    await arben.post(`/v1/transport/trips/${trip}/scans`, { studentId: ids.studentDren, kind: 'alight', source: 'manual', idempotencyKey: key() });
    // Ending with Elira still on board is flagged to the driver and managers.
    expect((await arben.post(`/v1/transport/trips/${trip}/actions`, { action: 'end', idempotencyKey: key() })).body).toEqual({ notAlighted: [ids.studentElira] });
    const detail = (await manager.get(`/v1/transport/trips/${trip}`)).body;
    expect(detail.stops.map((s: any) => s.arrivedAt)).toEqual(['2027-01-08T09:03:00.000Z', '2027-01-08T09:14:00.000Z', '2027-01-08T09:27:00.000Z']);
    expect(detail.roster.find((r: any) => r.studentId === ids.studentElira)).toMatchObject({ boardedAt: '2027-01-08T09:14:00.000Z', alightedAt: null });

    // After the trip the guardian keeps the scans but no longer sees a position (completed trip).
    mine = (await guardian.get(`/v1/transport/my-children?date=${FRIDAY}`)).body;
    expect(mine.every((m: any) => m.location === null)).toBe(true);

    await ctx.drain();
    const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await c.connect();
    const notes = (await c.query(`SELECT event_type, count(*)::int AS n FROM notifications WHERE event_type LIKE 'transport_%' AND channel = 'in_app' GROUP BY 1 ORDER BY 1`)).rows;
    await c.end();
    // Boarded: Dren once (not three times) and Elira; dropped: Dren; approaching: Dardania (Elira) and Kampusi (nobody assigned there).
    expect(Object.fromEntries(notes.map((r) => [r.event_type, r.n]))).toMatchObject({ transport_boarded: 2, transport_dropped: 1, transport_approaching: 1 });
    expect(notes.find((r) => r.event_type === 'transport_not_alighted')?.n).toBeGreaterThan(0);

    // Fares: one invoice per rider and month, once.
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.post('/v1/transport/fares', { month: '2027-01', dueDate: '2027-01-15' })).body).toEqual({ created: 2 });
    expect((await admin.post('/v1/transport/fares', { month: '2027-01', dueDate: '2027-01-15' })).body).toEqual({ created: 0 });
    expect((await manager.post('/v1/transport/fares', { month: '2027-02', dueDate: '2027-02-15' })).status).toBe(403);
  });
});
