/** School transport (requirement 40): vehicles, drivers, routes, stops, assignments, trips, scans, estimates, fares. */
import { z } from 'zod';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Guardians see a trip's live position only from this long before departure until this long after it ends. */
export const TRIP_VISIBILITY_MINUTES = 30;

export const VehicleInput = z.object({ plate: z.string().trim().min(2).max(20), capacity: z.number().int().min(1).max(100), notes: z.string().trim().max(500).optional() });
export const DriverInput = z.object({
  name: z.string().trim().min(2).max(120), phone: z.string().trim().max(40).optional(), userId: uuid.nullable().optional(), licenseExpiresOn: isoDate.optional(),
});
export const StopInput = z.object({
  name: z.string().trim().min(1).max(120), offsetMinutes: z.number().int().min(0).max(240),
  lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(),
});
export const RouteInput = z.object({
  name: z.string().trim().min(2).max(120), campusId: uuid, direction: z.enum(['to_school', 'from_school']),
  vehicleId: uuid.nullable().optional(), driverId: uuid.nullable().optional(),
  departureTime: hm, weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  monthlyFareCents: z.number().int().min(0).max(1_000_000), stops: z.array(StopInput).min(1).max(40),
});
export const AssignmentInput = z.object({ studentId: uuid, routeId: uuid, stopId: uuid, validFrom: isoDate, validTo: isoDate.nullable().optional(), fareCents: z.number().int().min(0).max(1_000_000).optional() });
export const TripActionInput = z.object({ action: z.enum(['start', 'arrive_stop', 'end', 'cancel']), stopId: uuid.optional(), reason: z.string().trim().max(300).optional(), idempotencyKey: z.string().min(8).max(100) });
export const TripLocationInput = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), at: z.string().datetime().optional() });
export const TransportScanInput = z.object({
  /** QR or RFID credential value, or a student id for a manual mark. */
  credential: z.string().trim().min(1).max(200).optional(), studentId: uuid.optional(),
  kind: z.enum(['board', 'alight']), stopId: uuid.optional(), source: z.enum(['qr', 'rfid', 'manual']), idempotencyKey: z.string().min(8).max(100),
}).refine((v) => v.credential || v.studentId, 'credential or studentId required');
export const FareRunInput = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), dueDate: isoDate });

export interface StopEta { stopId: string; name: string; position: number; plannedAt: string; estimatedAt: string; arrivedAt: string | null }

/**
 * Estimates: planned time of each stop shifted by the delay seen at the last stop reached (never earlier than
 * planned). Without a start the plan is the estimate. Times are ISO strings.
 */
export function estimateStops(
  departureAt: string, stops: { id: string; name: string; position: number; offsetMinutes: number }[],
  arrivals: Record<string, string>, startedAt: string | null,
): StopEta[] {
  const dep = Date.parse(departureAt);
  const sorted = [...stops].sort((a, b) => a.position - b.position);
  let delay = startedAt ? Math.max(0, Date.parse(startedAt) - dep) : 0;
  for (const s of sorted) {
    const a = arrivals[s.id];
    if (a) delay = Math.max(0, Date.parse(a) - (dep + s.offsetMinutes * 60_000));
  }
  return sorted.map((s) => {
    const planned = dep + s.offsetMinutes * 60_000;
    return { stopId: s.id, name: s.name, position: s.position, plannedAt: new Date(planned).toISOString(),
      estimatedAt: arrivals[s.id] ?? new Date(planned + delay).toISOString(), arrivedAt: arrivals[s.id] ?? null };
  });
}

/** Is the live position visible to a guardian at `now`? */
export function tripVisible(departureAt: string, endedAt: string | null, now: Date): boolean {
  const w = TRIP_VISIBILITY_MINUTES * 60_000;
  const from = Date.parse(departureAt) - w;
  const to = endedAt ? Date.parse(endedAt) + w : Number.POSITIVE_INFINITY;
  return now.getTime() >= from && now.getTime() <= to;
}
