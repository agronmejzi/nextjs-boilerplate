/**
 * Teaching-session verification settings (requirement 19): school mode and methods, campus
 * location and networks, and the per-room code printed as a QR sticker. The check itself runs in
 * services/teaching.ts at start/end.
 */
import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database, Db } from '../db';
import { authenticate, requirePermission, tenantOf, type Principal } from '../auth';
import { many, maybeOne, one } from '../db';
import { notFound } from '../errors';
import { audit } from '../services/audit';

interface Deps { database: Database; clock: Clock }

// No 0/O/1/I so a code read off a sticker is not mistyped.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newRoomCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

const idParam = (req: FastifyRequest) => S.uuid.parse((req.params as { id: string }).id);

async function policy(db: Db) {
  const o = await one(db, `SELECT verify_mode, verify_methods, verify_at FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  return { mode: o.verify_mode as S.VerifyMode, methods: o.verify_methods as S.VerifyMethod[], checkAt: o.verify_at as ('start' | 'end')[] };
}

export function registerVerificationRoutes(app: FastifyInstance, deps: Deps) {
  const { database, clock } = deps;
  const auth = (req: FastifyRequest) => authenticate(req, database, clock);
  const tenant = <T>(p: Principal, fn: (db: Db) => Promise<T>) => database.withTenant(tenantOf(p), fn);

  /** What a teacher's start/end screen has to ask for. Contains no codes or coordinates. */
  app.get('/v1/me/verification-policy', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'sessions.operate_own');
    return tenant(p, policy);
  });

  app.get('/v1/verification/settings', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    return tenant(p, async (db) => ({
      ...(await policy(db)),
      campuses: await many(db,
        `SELECT id, name, latitude, longitude, radius_m AS "radiusM", allowed_networks AS networks FROM campuses ORDER BY name`),
      rooms: await many(db, `SELECT id, name, campus_id AS "campusId", qr_code AS "qrCode" FROM rooms ORDER BY name`),
    }));
  });

  app.put('/v1/verification/settings', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = S.VerificationSettingsInput.parse(req.body);
    return tenant(p, async (db) => {
      await db.query(`UPDATE organizations SET verify_mode = $2, verify_methods = $3, verify_at = $4 WHERE id = $1`,
        [p.orgId, input.mode, [...new Set(input.methods)], [...new Set(input.checkAt)]]);
      await audit(db, p.orgId, p.userId, 'verification.settings_changed', 'organization', p.orgId, input);
      return policy(db);
    });
  });

  app.put('/v1/campuses/:id/verification', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const input = S.CampusVerificationInput.parse(req.body);
    const id = idParam(req);
    return tenant(p, async (db) => {
      const row = await maybeOne(db,
        `UPDATE campuses SET latitude = $2, longitude = $3, radius_m = $4, allowed_networks = $5 WHERE id = $1
         RETURNING id, name, latitude, longitude, radius_m AS "radiusM", allowed_networks AS networks`,
        [id, input.latitude, input.longitude, input.radiusM, input.networks.filter(Boolean)]);
      if (!row) throw notFound('Campus');
      await audit(db, p.orgId, p.userId, 'verification.campus_changed', 'campus', id, input);
      return row;
    });
  });

  /** Issues a new code for the room. Stickers with the old code stop working. */
  app.post('/v1/rooms/:id/qr-code', async (req) => {
    const p = await auth(req);
    requirePermission(p, 'schedule.write');
    const id = idParam(req);
    return tenant(p, async (db) => {
      const row = await maybeOne(db, `UPDATE rooms SET qr_code = $2 WHERE id = $1 RETURNING id, name, qr_code AS "qrCode"`, [id, newRoomCode()]);
      if (!row) throw notFound('Room');
      await audit(db, p.orgId, p.userId, 'verification.room_code_issued', 'room', id);
      return row;
    });
  });
}
