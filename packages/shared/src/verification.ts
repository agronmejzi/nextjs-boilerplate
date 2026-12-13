/**
 * Teaching-session verification (requirement 19): room QR code, a location check at the moment of
 * start/end, or the school's network. Only the result is kept (method, pass/fail, distance rounded to
 * 10 m); coordinates are never stored and nothing is tracked between start and end.
 */
import { z } from 'zod';

export const VERIFY_METHODS = ['room_qr', 'location', 'network'] as const;
export type VerifyMethod = (typeof VERIFY_METHODS)[number];
/** off: nothing checked. flag: a failed check marks the record for review. require: a failed check blocks
 * the action unless the teacher gives a manual-exception reason (then it is flagged). */
export const VERIFY_MODES = ['off', 'flag', 'require'] as const;
export type VerifyMode = (typeof VERIFY_MODES)[number];

export const VerificationSignals = z.object({
  roomCode: z.string().trim().max(40).optional(),
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100_000).optional() }).optional(),
});
export type VerificationSignals = z.infer<typeof VerificationSignals>;

export const VerificationSettingsInput = z.object({
  mode: z.enum(VERIFY_MODES),
  methods: z.array(z.enum(VERIFY_METHODS)).max(3),
  checkAt: z.array(z.enum(['start', 'end'])).min(1).max(2),
}).refine((s) => s.mode === 'off' || s.methods.length > 0, { message: 'Choose at least one method', path: ['methods'] });

export const CampusVerificationInput = z.object({
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  radiusM: z.number().int().min(20).max(5000),
  networks: z.array(z.string().trim().max(50)).max(20),
});

export interface VerificationContext {
  methods: readonly VerifyMethod[];
  roomCode: string | null;
  campus: { latitude: number | null; longitude: number | null; radiusM: number };
  networks: readonly string[];
  ip: string | null;
}

export interface VerificationResult { method: VerifyMethod; ok: boolean; detail: string }

/** Great-circle distance in metres. */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function ipv4ToInt(ip: string): number | null {
  const m = ip.replace(/^::ffff:/, '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

/** IPv4 CIDR ("85.94.0.0/16") or an exact address (IPv4 or IPv6). */
export function ipInNetworks(ip: string | null, networks: readonly string[]): boolean {
  if (!ip) return false;
  for (const n of networks) {
    const [base, bitsStr] = n.split('/');
    if (!bitsStr) { if (base === ip || base === ip.replace(/^::ffff:/, '')) return true; continue; }
    const a = ipv4ToInt(ip);
    const b = ipv4ToInt(base!);
    const bits = Number(bitsStr);
    if (a === null || b === null || !(bits >= 0 && bits <= 32)) continue;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    if (((a & mask) >>> 0) === ((b & mask) >>> 0)) return true;
  }
  return false;
}

/** Evaluates the configured methods. The action is verified when at least one method passes. */
export function evaluateVerification(ctx: VerificationContext, signals: VerificationSignals | undefined): { verified: boolean; results: VerificationResult[] } {
  const results: VerificationResult[] = [];
  for (const m of ctx.methods) {
    if (m === 'room_qr') {
      if (!signals?.roomCode) results.push({ method: m, ok: false, detail: 'no_code' });
      else results.push({ method: m, ok: !!ctx.roomCode && signals.roomCode.toUpperCase() === ctx.roomCode.toUpperCase(), detail: 'code' });
    } else if (m === 'location') {
      const { latitude, longitude, radiusM } = ctx.campus;
      if (latitude == null || longitude == null) results.push({ method: m, ok: false, detail: 'campus_not_configured' });
      else if (!signals?.location) results.push({ method: m, ok: false, detail: 'no_location' });
      else {
        const d = distanceM({ lat: latitude, lng: longitude }, signals.location);
        // A fix less precise than the allowed radius cannot confirm presence either way.
        const imprecise = (signals.location.accuracy ?? 0) > radiusM;
        results.push({ method: m, ok: !imprecise && d <= radiusM, detail: imprecise ? 'imprecise' : `${Math.round(d / 10) * 10}m` });
      }
    } else {
      results.push({ method: m, ok: ipInNetworks(ctx.ip, ctx.networks), detail: ctx.networks.length ? 'network' : 'no_networks' });
    }
  }
  return { verified: results.some((r) => r.ok), results };
}
