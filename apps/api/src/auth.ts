import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyRequest } from 'fastify';
import { can, moduleForPath, type Permission, type Role } from '@edu/shared';
import type { Database, Db, TenantContext } from './db';
import { ApiError, forbidden } from './errors';
import type { Clock } from './clock';
import { demoModeFromEnv } from './config';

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

export async function createSession(db: Db, userId: string, clock: Clock, opts: { mfaPending?: boolean; userAgent?: string } = {}): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(clock.now().getTime() + SESSION_HOURS * 3600_000);
  await db.query('INSERT INTO auth_sessions (user_id, token_hash, expires_at, mfa_pending, user_agent) VALUES ($1, $2, $3, $4, $5)', [
    userId,
    hashToken(token),
    expires,
    !!opts.mfaPending,
    opts.userAgent?.slice(0, 200) ?? null,
  ]);
  return token;
}

export interface SessionRow {
  sessionId: string;
  userId: string;
  fullName: string;
  locale: string;
  mfaPending: boolean;
  mfaEnabled: boolean;
}

/**
 * Looks up the bearer session. A session waiting for its second factor is
 * refused everywhere except the MFA endpoints (allowMfaPending).
 */
export async function resolveSession(db: Db, req: FastifyRequest, clock: Clock, allowMfaPending = false): Promise<SessionRow> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw new ApiError(401, 'unauthenticated', 'Sign in required');
  const s = (
    await db.query(
      `SELECT s.id, s.user_id, s.mfa_pending, u.full_name, u.locale, u.mfa_enabled_at FROM auth_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2`,
      [hashToken(header.slice(7)), clock.now()],
    )
  ).rows[0];
  if (!s) throw new ApiError(401, 'unauthenticated', 'Session expired or revoked');
  if (s.mfa_pending && !allowMfaPending) throw new ApiError(401, 'mfa_required', 'Enter the code from your authenticator app');
  await db.query("SELECT set_config('app.user_id', $1, true)", [s.user_id]);
  return { sessionId: s.id, userId: s.user_id, fullName: s.full_name, locale: s.locale, mfaPending: s.mfa_pending, mfaEnabled: !!s.mfa_enabled_at };
}

/**
 * Roles that must use MFA (DEF-17): always outside a dedicated demo, and in a demo when the institution requires it.
 * Managers are included because they approve pay and see student records.
 */
export const PRIVILEGED: Role[] = ['org_admin', 'finance', 'manager'];

/** Authenticated principal, scoped to exactly one organization per request. */
export interface Principal {
  userId: string;
  fullName: string;
  locale: string;
  orgId: string;
  roles: Role[];
  /** Teacher record of this user in the current org, if any. */
  teacherId: string | null;
  /** Set when a platform admin acts inside a school through an approved support grant. */
  supportGrantId: string | null;
  /** Campuses this principal may see (DEF-02); null = all campuses of the institution. */
  campusIds: string[] | null;
}

/** Roles whose data access follows their campus assignment (DEF-02). Others are scoped by record (own classes, children). */
export const CAMPUS_SCOPED_ROLES: Role[] = ['manager', 'finance'];

/**
 * Campus scope of a member: administrators and members without a campus-scoped role see every campus; a manager or
 * finance member sees every campus only when explicitly authorized (all_campuses), otherwise only the assigned ones.
 */
export async function campusScopeOf(db: Db, orgId: string, userId: string, roles: Role[]): Promise<string[] | null> {
  if (roles.includes('org_admin') || !roles.some((r) => CAMPUS_SCOPED_ROLES.includes(r))) return null;
  const rows = (
    await db.query(
      `SELECT m.all_campuses, m.campus_id, ARRAY(SELECT mc.campus_id FROM membership_campuses mc WHERE mc.membership_id = m.id) AS extra
       FROM memberships m WHERE m.org_id = $1 AND m.user_id = $2 AND m.status = 'active' AND m.role = ANY($3)`,
      [orgId, userId, CAMPUS_SCOPED_ROLES],
    )
  ).rows as { all_campuses: boolean; campus_id: string | null; extra: string[] }[];
  if (rows.some((r) => r.all_campuses)) return null;
  return [...new Set(rows.flatMap((r) => [r.campus_id, ...r.extra]).filter((x): x is string => !!x))].sort();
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
const EMPLOYER_PATHS = ['/v1/careers/employer', '/v1/me', '/v1/auth', '/v1/notifications'];

export async function authenticate(req: FastifyRequest, database: Database, clock: Clock): Promise<Principal> {
  const requestedOrg = (req.headers['x-org-id'] as string | undefined) ?? null;

  return database.withUser(null, async (db) => {
    const sr = await resolveSession(db, req, clock);
    const session = { user_id: sr.userId, full_name: sr.fullName, locale: sr.locale };
    // Memberships in suspended institutions are ignored: suspension blocks all school access.
    const memberships = (
      await db.query(
        `SELECT m.org_id, array_agg(m.role) AS roles FROM memberships m
         JOIN organizations o ON o.id = m.org_id AND o.status = 'active'
         WHERE m.user_id = $1 AND m.status = 'active' GROUP BY m.org_id`,
        [session.user_id],
      )
    ).rows as { org_id: string; roles: Role[] }[];
    let chosen: { org_id: string; roles: Role[] } | undefined = memberships[0];
    let supportGrantId: string | null = null;
    if (requestedOrg) {
      chosen = memberships.find((x) => x.org_id === requestedOrg);
      if (!chosen) {
        const grant = (await db.query('SELECT active_support_grant($1, $2::uuid, $3) AS id', [session.user_id, requestedOrg, clock.now()])).rows[0];
        if (!grant?.id) throw forbidden('You are not a member of this organization');
        if (!sr.mfaEnabled) throw new ApiError(403, 'mfa_enrollment_required', 'Platform accounts must use two-factor authentication');
        supportGrantId = grant.id;
        chosen = { org_id: requestedOrg, roles: ['support'] };
      }
    } else if (memberships.length > 1) {
      throw new ApiError(400, 'org_required', 'Select an organization with the X-Org-Id header');
    }
    if (!chosen) throw forbidden('No active membership');
    if (!sr.mfaEnabled && chosen.roles.some((r) => PRIVILEGED.includes(r))) {
      const org = (await db.query('SELECT require_mfa_privileged FROM organizations WHERE id = $1', [chosen.org_id])).rows[0];
      if (org?.require_mfa_privileged || !demoModeFromEnv()) {
        throw new ApiError(403, 'mfa_enrollment_required', 'This account must set up two-factor authentication before continuing');
      }
    }
    await db.query("SELECT set_config('app.org_id', $1, true)", [chosen.org_id]);
    // Optional modules (requirement 49): the subscription decides, checked on the server for every gated path.
    const module = moduleForPath(req.url);
    if (module) {
      const on = await db.query(`SELECT 1 FROM subscriptions WHERE $1 = ANY(enabled_modules)`, [module]);
      if (!on.rowCount) throw new ApiError(403, 'module_not_enabled', 'This module is not part of the school\'s subscription', { module });
    }
    // Employer accounts (requirement 45) are external: whatever permissions a route checks, they reach only their own
    // career area and account basics, so a forgotten check elsewhere cannot expose school records to them.
    if (chosen.roles.every((r) => r === 'employer')) {
      const path = req.url.split('?')[0]!;
      if (!EMPLOYER_PATHS.some((x) => path === x || path.startsWith(`${x}/`))) throw new ApiError(403, 'employer_scope', 'Employer accounts can use only the career center');
    }
    if (supportGrantId) {
      // Every request made under a support grant is recorded in the school's own audit log.
      await db.query(
        `INSERT INTO audit_events (org_id, actor_user_id, action, entity_type, entity_id, data) VALUES ($1, $2, 'support.access', 'support_grant', $3, $4)`,
        [chosen.org_id, session.user_id, supportGrantId, JSON.stringify({ method: req.method, path: req.url })],
      );
    }
    const teacher = supportGrantId ? null : (await db.query('SELECT id FROM teachers WHERE user_id = $1', [session.user_id])).rows[0];
    const campusIds = supportGrantId ? null : await campusScopeOf(db, chosen.org_id, session.user_id, chosen.roles);
    return {
      campusIds,
      userId: session.user_id,
      fullName: session.full_name,
      locale: session.locale,
      orgId: chosen.org_id,
      roles: chosen.roles,
      teacherId: teacher?.id ?? null,
      supportGrantId,
    };
  });
}

/** Resolves only the signed-in user (no organization): used by platform owner routes. */
export async function authenticateUser(req: FastifyRequest, database: Database, clock: Clock): Promise<{ userId: string; isPlatformAdmin: boolean }> {
  return database.withUser(null, async (db) => {
    const sr = await resolveSession(db, req, clock);
    const pa = (await db.query('SELECT is_platform_admin() AS ok')).rows[0];
    // Platform staff can reach every institution's metadata: MFA is always required for them.
    if (pa.ok && !sr.mfaEnabled) throw new ApiError(403, 'mfa_enrollment_required', 'Platform accounts must use two-factor authentication');
    return { userId: sr.userId, isPlatformAdmin: !!pa.ok };
  });
}

export function requirePermission(p: Principal, permission: Permission): void {
  if (!can(p.roles, permission)) throw forbidden();
}

export function hasPermission(p: Principal, permission: Permission): boolean {
  return can(p.roles, permission);
}

export const tenantOf = (p: Principal): TenantContext => ({ orgId: p.orgId, userId: p.userId, campusIds: p.campusIds });
