/**
 * School transport (requirement 40). Trips are generated per route and service day; drivers (staff linked to a
 * driver record) operate only their own trips; guardians see only their own children's trips, and the bus position
 * only inside the trip's time window. Scans are idempotent: a repeated scan never sends a second alert.
 * The SCAN Ride & Delivery connector is not built: there is no verified API (see DECISIONS D-049).
 */
import * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import type { Principal } from '../auth';
import { hasPermission } from '../auth';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors';
import { audit, enqueue, nextCounter } from './audit';
import { credentialHash } from './campus';

type In<T extends { parse: (v: unknown) => unknown }> = ReturnType<T['parse']>;

// ------------------------------------------------------------------ setup (transport.manage)

export async function createVehicle(db: Db, p: Principal, input: In<typeof S.VehicleInput>, now: Date) {
  const r = await one(db, `INSERT INTO transport_vehicles (org_id, plate, capacity, notes, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [p.orgId, input.plate.toUpperCase(), input.capacity, input.notes ?? null, now]);
  await audit(db, p.orgId, p.userId, 'transport.vehicle_created', 'transport_vehicle', r.id, { plate: input.plate });
  return r;
}

export async function createDriver(db: Db, p: Principal, input: In<typeof S.DriverInput>, now: Date) {
  if (input.userId && !(await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'`, [input.userId]))) throw badRequest('not_staff', 'The driver account must belong to this school');
  const r = await one(db, `INSERT INTO transport_drivers (org_id, name, phone, user_id, license_expires_on, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [p.orgId, input.name, input.phone ?? null, input.userId ?? null, input.licenseExpiresOn ?? null, now]);
  await audit(db, p.orgId, p.userId, 'transport.driver_created', 'transport_driver', r.id, { name: input.name });
  return r;
}

export async function createRoute(db: Db, p: Principal, input: In<typeof S.RouteInput>, now: Date) {
  const offsets = input.stops.map((s) => s.offsetMinutes);
  if (offsets.some((o, i) => i > 0 && o < offsets[i - 1]!)) throw badRequest('stop_order', 'Stop times must not go backwards');
  const r = await one(db,
    `INSERT INTO transport_routes (org_id, name, campus_id, direction, vehicle_id, driver_id, departure_time, weekdays, monthly_fare_cents, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [p.orgId, input.name, input.campusId, input.direction, input.vehicleId ?? null, input.driverId ?? null, input.departureTime, input.weekdays, input.monthlyFareCents, now]);
  for (const [i, s] of input.stops.entries()) {
    await db.query(`INSERT INTO transport_stops (org_id, route_id, position, name, offset_minutes, lat, lng) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [p.orgId, r.id, i + 1, s.name, s.offsetMinutes, s.lat ?? null, s.lng ?? null]);
  }
  await audit(db, p.orgId, p.userId, 'transport.route_created', 'transport_route', r.id, { name: input.name, stops: input.stops.length });
  return r;
}

export async function assignStudent(db: Db, p: Principal, input: In<typeof S.AssignmentInput>, now: Date) {
  const stop = await maybeOne(db, `SELECT s.id, r.monthly_fare_cents FROM transport_stops s JOIN transport_routes r ON r.id = s.route_id WHERE s.id = $1 AND s.route_id = $2`, [input.stopId, input.routeId]);
  if (!stop) throw badRequest('stop_not_on_route', 'The stop is not on this route');
  const overlap = await maybeOne(db,
    `SELECT 1 FROM transport_assignments a JOIN transport_routes r ON r.id = a.route_id
     WHERE a.student_id = $1 AND r.direction = (SELECT direction FROM transport_routes WHERE id = $2)
       AND a.valid_from <= coalesce($4::date, 'infinity') AND coalesce(a.valid_to, 'infinity') >= $3::date`,
    [input.studentId, input.routeId, input.validFrom, input.validTo ?? null]);
  if (overlap) throw conflict('already_assigned', 'The student already has a route in this direction for these dates');
  const r = await one(db,
    `INSERT INTO transport_assignments (org_id, student_id, route_id, stop_id, valid_from, valid_to, fare_cents, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.orgId, input.studentId, input.routeId, input.stopId, input.validFrom, input.validTo ?? null, input.fareCents ?? stop.monthly_fare_cents, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'transport.assigned', 'student', input.studentId, { routeId: input.routeId, stopId: input.stopId });
  return r;
}

export async function endAssignment(db: Db, p: Principal, id: string, validTo: string) {
  const r = await db.query(`UPDATE transport_assignments SET valid_to = $2 WHERE id = $1 AND (valid_to IS NULL OR valid_to > $2) AND valid_from <= $2`, [id, validTo]);
  if (!r.rowCount) throw conflict('cannot_end', 'The assignment cannot end on this date');
  await audit(db, p.orgId, p.userId, 'transport.unassigned', 'transport_assignment', id, { validTo });
}

export async function setup(db: Db) {
  const stops = await many(db, `SELECT id, route_id AS "routeId", position, name, offset_minutes AS "offsetMinutes", lat, lng FROM transport_stops ORDER BY route_id, position`);
  return {
    vehicles: await many(db, `SELECT id, plate, capacity, notes, active FROM transport_vehicles ORDER BY plate`),
    drivers: await many(db, `SELECT d.id, d.name, d.phone, d.user_id AS "userId", to_char(d.license_expires_on, 'YYYY-MM-DD') AS "licenseExpiresOn", d.active FROM transport_drivers d ORDER BY d.name`),
    routes: (await many(db,
      `SELECT r.id, r.name, r.campus_id AS "campusId", c.name AS "campusName", r.direction, r.vehicle_id AS "vehicleId", v.plate, r.driver_id AS "driverId", d.name AS "driverName",
              to_char(r.departure_time, 'HH24:MI') AS "departureTime", r.weekdays, r.monthly_fare_cents AS "monthlyFareCents", r.active,
              v.capacity, (SELECT count(*)::int FROM transport_assignments a WHERE a.route_id = r.id AND a.valid_to IS NULL) AS riders
       FROM transport_routes r JOIN campuses c ON c.id = r.campus_id LEFT JOIN transport_vehicles v ON v.id = r.vehicle_id LEFT JOIN transport_drivers d ON d.id = r.driver_id
       ORDER BY r.name`)).map((r) => ({ ...r, stops: stops.filter((s) => s.routeId === r.id) })),
    assignments: await many(db,
      `SELECT a.id, a.student_id AS "studentId", s.first_name || ' ' || s.last_name AS "studentName", a.route_id AS "routeId", a.stop_id AS "stopId", st.name AS "stopName",
              to_char(a.valid_from, 'YYYY-MM-DD') AS "validFrom", to_char(a.valid_to, 'YYYY-MM-DD') AS "validTo", a.fare_cents AS "fareCents"
       FROM transport_assignments a JOIN students s ON s.id = a.student_id JOIN transport_stops st ON st.id = a.stop_id ORDER BY s.last_name, s.first_name`),
  };
}

// ------------------------------------------------------------------ trips

/** Creates the day's trips for routes that run on that weekday (idempotent). */
export async function ensureTrips(db: Db, day: string) {
  await db.query(
    `INSERT INTO transport_trips (org_id, route_id, local_date, departure_at)
     SELECT r.org_id, r.id, $1::date, ($1::date + r.departure_time) AT TIME ZONE c.timezone
     FROM transport_routes r JOIN campuses c ON c.id = r.campus_id
     WHERE r.active AND extract(isodow FROM $1::date)::int = ANY(r.weekdays)
     ON CONFLICT (route_id, local_date) DO NOTHING`, [day]);
}

async function driverRoutes(db: Db, userId: string): Promise<string[]> {
  return (await many(db, `SELECT r.id FROM transport_routes r JOIN transport_drivers d ON d.id = r.driver_id WHERE d.user_id = $1 AND d.active`, [userId])).map((r) => r.id);
}

async function tripFor(db: Db, p: Principal, tripId: string, lock = false) {
  const t = await maybeOne(db, `SELECT t.*, to_char(t.local_date, 'YYYY-MM-DD') AS day FROM transport_trips t WHERE t.id = $1 ${lock ? 'FOR UPDATE' : ''}`, [tripId]);
  if (!t) throw notFound('Trip');
  if (!hasPermission(p, 'transport.manage') && !(await driverRoutes(db, p.userId)).includes(t.route_id)) throw forbidden('Only the route driver or a transport manager can do this');
  return t;
}

export async function listTrips(db: Db, p: Principal, day: string) {
  await ensureTrips(db, day);
  const manage = hasPermission(p, 'transport.manage');
  const mine = manage ? null : await driverRoutes(db, p.userId);
  if (mine && !mine.length) throw forbidden('No transport routes for this account');
  return many(db,
    `SELECT t.id, t.route_id AS "routeId", r.name AS "routeName", r.direction, t.status, t.departure_at AS "departureAt", t.started_at AS "startedAt", t.ended_at AS "endedAt",
            v.plate, d.name AS "driverName",
            (SELECT count(*)::int FROM transport_assignments a WHERE a.route_id = r.id AND a.valid_from <= t.local_date AND coalesce(a.valid_to, 'infinity') >= t.local_date) AS riders,
            (SELECT count(*)::int FROM transport_scans s WHERE s.trip_id = t.id AND s.kind = 'board') AS boarded,
            (SELECT count(*)::int FROM transport_scans s WHERE s.trip_id = t.id AND s.kind = 'alight') AS alighted
     FROM transport_trips t JOIN transport_routes r ON r.id = t.route_id LEFT JOIN transport_vehicles v ON v.id = r.vehicle_id LEFT JOIN transport_drivers d ON d.id = r.driver_id
     WHERE t.local_date = $1 AND ($2::uuid[] IS NULL OR t.route_id = ANY($2)) ORDER BY t.departure_at`, [day, mine]);
}

async function stopsOf(db: Db, routeId: string) {
  return many<{ id: string; name: string; position: number; offsetMinutes: number }>(db,
    `SELECT id, name, position, offset_minutes AS "offsetMinutes" FROM transport_stops WHERE route_id = $1 ORDER BY position`, [routeId]);
}

async function riders(db: Db, routeId: string, day: string) {
  return many(db,
    `SELECT a.student_id AS "studentId", s.first_name || ' ' || s.last_name AS "studentName", a.stop_id AS "stopId", st.position
     FROM transport_assignments a JOIN students s ON s.id = a.student_id JOIN transport_stops st ON st.id = a.stop_id
     WHERE a.route_id = $1 AND a.valid_from <= $2::date AND coalesce(a.valid_to, 'infinity') >= $2::date ORDER BY st.position, s.last_name`, [routeId, day]);
}

export async function tripDetail(db: Db, p: Principal, tripId: string) {
  const t = await tripFor(db, p, tripId);
  const stops = await stopsOf(db, t.route_id);
  const scans = await many(db, `SELECT student_id AS "studentId", kind, at, source, stop_id AS "stopId" FROM transport_scans WHERE trip_id = $1 ORDER BY at`, [tripId]);
  const roster = (await riders(db, t.route_id, t.day)).map((r) => ({
    ...r, boardedAt: scans.find((s) => s.studentId === r.studentId && s.kind === 'board')?.at ?? null,
    alightedAt: scans.find((s) => s.studentId === r.studentId && s.kind === 'alight')?.at ?? null,
  }));
  const route = await one(db, `SELECT name, direction FROM transport_routes WHERE id = $1`, [t.route_id]);
  return {
    id: t.id, routeId: t.route_id, routeName: route.name, direction: route.direction, day: t.day, status: t.status,
    departureAt: t.departure_at.toISOString(), startedAt: t.started_at?.toISOString() ?? null, endedAt: t.ended_at?.toISOString() ?? null,
    location: t.last_lat !== null ? { lat: t.last_lat, lng: t.last_lng, at: t.last_location_at.toISOString() } : null,
    stops: S.estimateStops(t.departure_at.toISOString(), stops, t.stop_arrivals, t.started_at?.toISOString() ?? null),
    roster,
    events: await many(db, `SELECT e.type, e.stop_id AS "stopId", e.at, u.full_name AS "actorName" FROM transport_trip_events e LEFT JOIN users u ON u.id = e.actor_user_id
                            WHERE e.trip_id = $1 AND e.type <> 'location' ORDER BY e.id`, [tripId]),
  };
}

async function tripEvent(db: Db, orgId: string, tripId: string, type: string, actor: string | null, now: Date, extra: { stopId?: string | null; lat?: number; lng?: number; key?: string } = {}) {
  const r = await db.query(
    `INSERT INTO transport_trip_events (org_id, trip_id, type, stop_id, actor_user_id, lat, lng, at, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (org_id, idempotency_key) DO NOTHING`,
    [orgId, tripId, type, extra.stopId ?? null, actor, extra.lat ?? null, extra.lng ?? null, now, extra.key ?? null]);
  return (r.rowCount ?? 0) > 0;
}

async function notifyRiders(db: Db, orgId: string, type: string, key: string, studentIds: string[], payload: Record<string, unknown>) {
  for (const s of studentIds) await enqueue(db, orgId, type, `${type}:${key}:${s}`, { ...payload, studentId: s });
}

export async function tripAction(db: Db, p: Principal, tripId: string, input: In<typeof S.TripActionInput>, now: Date) {
  const t = await tripFor(db, p, tripId, true);
  if (!(await tripEvent(db, p.orgId, tripId, `action:${input.action}`, p.userId, now, { stopId: input.stopId, key: input.idempotencyKey }))) return { duplicate: true };
  const route = await one(db, `SELECT name FROM transport_routes WHERE id = $1`, [t.route_id]);
  const bad = () => new ApiError(409, 'invalid_transition', `Cannot ${input.action} a trip that is ${t.status}`);
  if (input.action === 'start') {
    if (t.status !== 'planned') throw bad();
    await db.query(`UPDATE transport_trips SET status = 'in_progress', started_at = $2 WHERE id = $1`, [tripId, now]);
  } else if (input.action === 'arrive_stop') {
    if (t.status !== 'in_progress') throw bad();
    const stops = await stopsOf(db, t.route_id);
    const stop = stops.find((s) => s.id === input.stopId);
    if (!stop) throw badRequest('stop_not_on_route', 'The stop is not on this route');
    if (t.stop_arrivals[stop.id]) return { duplicate: true };
    await db.query(`UPDATE transport_trips SET stop_arrivals = stop_arrivals || jsonb_build_object($2::text, $3::text) WHERE id = $1`, [tripId, stop.id, now.toISOString()]);
    // Guardians of riders at the next stop get "the bus is approaching" (once per trip and stop).
    const next = stops.find((s) => s.position === stop.position + 1);
    if (next) {
      const at = (await riders(db, t.route_id, t.day)).filter((r) => r.stopId === next.id).map((r) => r.studentId as string);
      const eta = S.estimateStops(t.departure_at.toISOString(), stops, { ...t.stop_arrivals, [stop.id]: now.toISOString() }, t.started_at?.toISOString() ?? null).find((e) => e.stopId === next.id)!;
      await notifyRiders(db, p.orgId, 'transport_approaching', `${tripId}:${next.id}`, at, { title: route.name, reason: next.name, at: eta.estimatedAt });
    }
  } else if (input.action === 'end') {
    if (t.status !== 'in_progress') throw bad();
    await db.query(`UPDATE transport_trips SET status = 'completed', ended_at = $2 WHERE id = $1`, [tripId, now]);
    // Safety check: anyone who boarded and was not dropped off is returned to the driver and managers.
    const left = await many(db, `SELECT b.student_id FROM transport_scans b WHERE b.trip_id = $1 AND b.kind = 'board'
                                 AND NOT EXISTS (SELECT 1 FROM transport_scans a WHERE a.trip_id = $1 AND a.kind = 'alight' AND a.student_id = b.student_id)`, [tripId]);
    if (left.length) await enqueue(db, p.orgId, 'transport_not_alighted', `transport_not_alighted:${tripId}`, { title: route.name, reason: String(left.length) });
    return { notAlighted: left.map((l) => l.student_id as string) };
  } else {
    if (t.status !== 'planned') throw bad();
    await db.query(`UPDATE transport_trips SET status = 'cancelled', cancel_reason = $2 WHERE id = $1`, [tripId, input.reason ?? null]);
    const all = (await riders(db, t.route_id, t.day)).map((r) => r.studentId as string);
    await notifyRiders(db, p.orgId, 'transport_cancelled', tripId, all, { title: route.name, reason: input.reason ?? '' });
  }
  return { ok: true };
}

export async function recordLocation(db: Db, p: Principal, tripId: string, input: In<typeof S.TripLocationInput>, now: Date) {
  const t = await tripFor(db, p, tripId);
  if (t.status !== 'in_progress') throw new ApiError(409, 'trip_not_running', 'Positions are recorded only while the trip runs');
  const at = input.at ? new Date(input.at) : now;
  await db.query(`UPDATE transport_trips SET last_lat = $2, last_lng = $3, last_location_at = $4 WHERE id = $1 AND (last_location_at IS NULL OR last_location_at <= $4)`, [tripId, input.lat, input.lng, at]);
  await tripEvent(db, p.orgId, tripId, 'location', p.userId, at, { lat: input.lat, lng: input.lng });
  return { ok: true };
}

export async function scan(db: Db, p: Principal, tripId: string, input: In<typeof S.TransportScanInput>, now: Date) {
  const t = await tripFor(db, p, tripId);
  if (t.status !== 'in_progress') throw new ApiError(409, 'trip_not_running', 'Start the trip before scanning');
  let studentId = input.studentId ?? null;
  if (input.source !== 'manual') {
    if (!input.credential) throw badRequest('credential_required', 'Scan a card or code');
    const c = await maybeOne(db, `SELECT student_id FROM student_credentials WHERE kind = $1 AND credential_hash = $2 AND active`, [input.source, credentialHash(p.orgId, input.source, input.credential)]);
    if (!c) throw new ApiError(404, 'unknown_credential', 'Unknown card or code');
    studentId = c.student_id;
  }
  const rider = (await riders(db, t.route_id, t.day)).find((r) => r.studentId === studentId);
  if (!rider) throw conflict('not_assigned', 'This student is not assigned to this route today');
  if (input.kind === 'alight' && !(await maybeOne(db, `SELECT 1 FROM transport_scans WHERE trip_id = $1 AND student_id = $2 AND kind = 'board'`, [tripId, studentId]))) {
    throw conflict('not_boarded', 'The student has not boarded this trip');
  }
  const r = await db.query(
    `INSERT INTO transport_scans (org_id, trip_id, student_id, stop_id, kind, source, at, recorded_by, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT DO NOTHING`,
    [p.orgId, tripId, studentId, input.stopId ?? rider.stopId, input.kind, input.source, now, p.userId, input.idempotencyKey]);
  if (!r.rowCount) return { duplicate: true, studentId };
  const route = await one(db, `SELECT name FROM transport_routes WHERE id = $1`, [t.route_id]);
  const stop = await one(db, `SELECT name FROM transport_stops WHERE id = $1`, [input.stopId ?? rider.stopId]);
  await notifyRiders(db, p.orgId, input.kind === 'board' ? 'transport_boarded' : 'transport_dropped', tripId, [studentId!], { title: route.name, reason: stop.name, at: now.toISOString() });
  return { duplicate: false, studentId };
}

// ------------------------------------------------------------------ guardians

/** Today's trips of the guardian's own children: their stop's estimate and scans; the bus position only inside the window. */
export async function guardianTrips(db: Db, p: Principal, day: string, now: Date) {
  await ensureTrips(db, day);
  const rows = await many(db,
    `SELECT t.id, t.route_id, t.status, t.departure_at, t.started_at, t.ended_at, t.stop_arrivals, t.last_lat, t.last_lng, t.last_location_at,
            r.name AS route_name, r.direction, a.student_id, s.first_name, a.stop_id
     FROM guardian_links g JOIN transport_assignments a ON a.student_id = g.student_id
     JOIN transport_trips t ON t.route_id = a.route_id AND t.local_date = $2::date
     JOIN transport_routes r ON r.id = t.route_id JOIN students s ON s.id = a.student_id
     WHERE g.guardian_user_id = $1 AND g.status = 'verified' AND a.valid_from <= $2::date AND coalesce(a.valid_to, 'infinity') >= $2::date
     ORDER BY t.departure_at`, [p.userId, day]);
  const out = [];
  for (const r of rows) {
    const stops = await stopsOf(db, r.route_id);
    const eta = S.estimateStops(r.departure_at.toISOString(), stops, r.stop_arrivals, r.started_at?.toISOString() ?? null).find((e) => e.stopId === r.stop_id)!;
    const scans = await many(db, `SELECT kind, at FROM transport_scans WHERE trip_id = $1 AND student_id = $2 ORDER BY at`, [r.id, r.student_id]);
    const visible = r.status === 'in_progress' && S.tripVisible(r.departure_at.toISOString(), r.ended_at?.toISOString() ?? null, now);
    out.push({
      tripId: r.id, studentId: r.student_id, child: r.first_name, routeName: r.route_name, direction: r.direction, status: r.status,
      stop: { name: eta.name, plannedAt: eta.plannedAt, estimatedAt: eta.estimatedAt, arrivedAt: eta.arrivedAt },
      boardedAt: scans.find((s) => s.kind === 'board')?.at ?? null, alightedAt: scans.find((s) => s.kind === 'alight')?.at ?? null,
      location: visible && r.last_lat !== null ? { lat: r.last_lat, lng: r.last_lng, at: r.last_location_at.toISOString() } : null,
    });
  }
  return out;
}

// ------------------------------------------------------------------ fares

/** One invoice per active assignment and month (idempotent): a fare is billed in full for any month the student rides. */
export async function runFares(db: Db, p: Principal, input: In<typeof S.FareRunInput>) {
  const first = `${input.month}-01`;
  const assignments = await many(db,
    `SELECT a.id, a.student_id, a.fare_cents, r.name FROM transport_assignments a JOIN transport_routes r ON r.id = a.route_id
     WHERE a.valid_from <= ($1::date + interval '1 month' - interval '1 day') AND coalesce(a.valid_to, 'infinity') >= $1::date AND a.fare_cents > 0
       AND NOT EXISTS (SELECT 1 FROM transport_fare_invoices f WHERE f.assignment_id = a.id AND f.month = $2)`, [first, input.month]);
  let created = 0;
  for (const a of assignments) {
    const year = input.month.slice(0, 4);
    const n = await nextCounter(db, p.orgId, `invoice:${year}`);
    const inv = await one(db,
      `INSERT INTO invoices (org_id, number, student_id, description, issue_date, due_date, total_cents) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [p.orgId, `INV-${year}-${String(n).padStart(5, '0')}`, a.student_id, `Transport ${input.month}: ${a.name}`, first, input.dueDate, a.fare_cents]);
    await db.query(`INSERT INTO invoice_installments (org_id, invoice_id, seq, due_date, amount_cents) VALUES ($1,$2,1,$3,$4)`, [p.orgId, inv.id, input.dueDate, a.fare_cents]);
    await db.query(`INSERT INTO transport_fare_invoices (org_id, assignment_id, month, invoice_id) VALUES ($1,$2,$3,$4)`, [p.orgId, a.id, input.month, inv.id]);
    created++;
  }
  await audit(db, p.orgId, p.userId, 'transport.fares_billed', 'organization', p.orgId, { month: input.month, invoices: created });
  return { created };
}
