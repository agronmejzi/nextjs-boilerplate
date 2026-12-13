import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { can, type Permission, type Role } from '@edu/shared';
import type { Database, Db, TenantContext } from './db';
import { ApiError, forbidden } from './errors';
import type { Clock } from './clock';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [algo, saltB64, keyB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(expected, actual);
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const SESSION_HOURS = 12;

export async function createSession(db: Db, userId: string, clock: Clock): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(clock.now().getTime() + SESSION_HOURS * 3600_000);
  await db.query('INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)', [
    userId,
    hashToken(token),
    expires,
  ]);
  return token;
}

/** Authenticated principal, scoped to exactly one organization per request. */
export interface Principal {
  userId: string;
  fullName: string;
  locale: string;
  orgId: string;
  roles: Role[];
  /** Teacher record of this user in the current org, if any. */
  teacherId: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
  }
}

/**
 * Resolves the bearer token and the requested organization. The X-Org-Id
 * header is only a selector: it is honoured only when the user holds an active
 * membership in that organization (never trusted on its own).
 */
export async function authenticate(req: FastifyRequest, database: Database, clock: Clock): Promise<Principal> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw new ApiError(401, 'unauthenticated', 'Sign in required');
  const tokenHash = hashToken(header.slice(7));
  const requestedOrg = (req.headers['x-org-id'] as string | undefined) ?? null;

  return database.withUser(null, async (db) => {
    const session = (
      await db.query(
        `SELECT s.user_id, u.full_name, u.locale FROM auth_sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2`,
        [tokenHash, clock.now()],
      )
    ).rows[0];
    if (!session) throw new ApiError(401, 'unauthenticated', 'Session expired or revoked');
    await db.query("SELECT set_config('app.user_id', $1, true)", [session.user_id]);
    const memberships = (
      await db.query(
        `SELECT org_id, array_agg(role) AS roles FROM memberships
         WHERE user_id = $1 AND status = 'active' GROUP BY org_id`,
        [session.user_id],
      )
    ).rows as { org_id: string; roles: Role[] }[];
    if (memberships.length === 0) throw forbidden('No active membership');
    let chosen = memberships[0]!;
    if (requestedOrg) {
      const m = memberships.find((x) => x.org_id === requestedOrg);
      if (!m) throw forbidden('You are not a member of this organization');
      chosen = m;
    } else if (memberships.length > 1) {
      throw new ApiError(400, 'org_required', 'Select an organization with the X-Org-Id header');
    }
    await db.query("SELECT set_config('app.org_id', $1, true)", [chosen.org_id]);
    const teacher = (await db.query('SELECT id FROM teachers WHERE user_id = $1', [session.user_id])).rows[0];
    return {
      userId: session.user_id,
      fullName: session.full_name,
      locale: session.locale,
      orgId: chosen.org_id,
      roles: chosen.roles,
      teacherId: teacher?.id ?? null,
    };
  });
}

export function requirePermission(p: Principal, permission: Permission): void {
  if (!can(p.roles, permission)) throw forbidden();
}

export function hasPermission(p: Principal, permission: Permission): boolean {
  return can(p.roles, permission);
}

export const tenantOf = (p: Principal): TenantContext => ({ orgId: p.orgId, userId: p.userId });
