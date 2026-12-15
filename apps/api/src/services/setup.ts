/**
 * School setup without SQL (DEF-03). Every change is audited; duplicates and capacity are checked with explanations.
 * Staff are invited by a single-use password link through the (sandbox) outbox, never with a default password.
 */
import type * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { ApiError, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit } from './audit';
import { assertWithinLimit } from './billing';
import { inviteIfNoPassword } from './invitations';

const dup = (what: string) => new ApiError(409, 'duplicate_name', `${what} already exists`, { what });

export async function structure(db: Db) {
  return {
    campuses: await many(db, `SELECT c.id, c.name, c.timezone,
        (SELECT count(*)::int FROM rooms r WHERE r.campus_id = c.id) AS rooms,
        (SELECT count(*)::int FROM groups g WHERE g.campus_id = c.id) AS groups
      FROM campuses c ORDER BY c.name`),
    rooms: await many(db, `SELECT id, campus_id AS "campusId", name, capacity, equipment FROM rooms ORDER BY name`),
    programs: await many(db, `SELECT id, code, name FROM programs ORDER BY name`),
    groups: await many(db, `SELECT g.id, g.name, g.program_id AS "programId", g.campus_id AS "campusId", g.capacity, g.fee_cents AS "feeCents",
        (SELECT count(*)::int FROM enrollments e WHERE e.group_id = g.id AND e.status = 'active') AS enrolled
      FROM groups g ORDER BY g.name`),
    staff: await many(db, `SELECT u.id AS "userId", u.full_name AS "fullName", u.email, array_agg(m.role ORDER BY m.role) AS roles,
        bool_or(m.all_campuses) AS "allCampuses",
        array_remove(array_agg(DISTINCT m.campus_id), NULL) || COALESCE((SELECT array_agg(DISTINCT mc.campus_id) FROM membership_campuses mc
          JOIN memberships m2 ON m2.id = mc.membership_id WHERE m2.user_id = u.id), '{}') AS "campusIds",
        (u.password_hash IS NULL) AS "invitationPending", (u.mfa_enabled_at IS NOT NULL) AS "mfaEnabled"
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.status = 'active' AND m.role IN ('org_admin','manager','teacher','finance')
      GROUP BY u.id ORDER BY u.full_name`),
  };
}

export async function createCampus(db: Db, p: Principal, input: S.CampusInputT, now: Date) {
  if (await maybeOne(db, `SELECT 1 FROM campuses WHERE lower(name) = lower($1)`, [input.name])) throw dup('Campus');
  if (!Intl.supportedValuesOf('timeZone').includes(input.timezone) && input.timezone !== 'UTC') {
    throw new ApiError(400, 'invalid_timezone', 'Unknown time zone', { timezone: input.timezone });
  }
  await assertWithinLimit(db, 'campuses', now);
  const c = await one(db, `INSERT INTO campuses (org_id, name, timezone) VALUES ($1, $2, $3) RETURNING id, name, timezone`, [p.orgId, input.name, input.timezone]);
  await audit(db, p.orgId, p.userId, 'campus.created', 'campus', c.id, { name: input.name });
  return c;
}

export async function renameCampus(db: Db, p: Principal, id: string, input: S.CampusInputT) {
  if (await maybeOne(db, `SELECT 1 FROM campuses WHERE lower(name) = lower($1) AND id <> $2`, [input.name, id])) throw dup('Campus');
  const c = await maybeOne(db, `UPDATE campuses SET name = $2, timezone = $3 WHERE id = $1 RETURNING id, name, timezone`, [id, input.name, input.timezone]);
  if (!c) throw notFound('Campus');
  await audit(db, p.orgId, p.userId, 'campus.updated', 'campus', id, { name: input.name });
  return c;
}

export async function createRoom(db: Db, p: Principal, input: S.RoomInputT) {
  if (!(await maybeOne(db, `SELECT 1 FROM campuses WHERE id = $1`, [input.campusId]))) throw notFound('Campus');
  if (await maybeOne(db, `SELECT 1 FROM rooms WHERE campus_id = $1 AND lower(name) = lower($2)`, [input.campusId, input.name])) throw dup('Room');
  const r = await one(db, `INSERT INTO rooms (org_id, campus_id, name, capacity, equipment) VALUES ($1, $2, $3, $4, $5)
    RETURNING id, campus_id AS "campusId", name, capacity, equipment`, [p.orgId, input.campusId, input.name, input.capacity, input.equipment]);
  await audit(db, p.orgId, p.userId, 'room.created', 'room', r.id, { name: input.name, capacity: input.capacity });
  return r;
}

export async function createProgram(db: Db, p: Principal, input: S.ProgramInputT) {
  if (await maybeOne(db, `SELECT 1 FROM programs WHERE code = $1`, [input.code])) throw new ApiError(409, 'duplicate_code', 'A program with this code already exists', { code: input.code });
  const r = await one(db, `INSERT INTO programs (org_id, code, name) VALUES ($1, $2, $3) RETURNING id, code, name`, [p.orgId, input.code, input.name]);
  await audit(db, p.orgId, p.userId, 'program.created', 'program', r.id, { code: input.code });
  return r;
}

/** Capacity check: a group larger than every room of its campus is created with a warning, not silently. */
export async function createGroup(db: Db, p: Principal, input: S.GroupInputT) {
  if (!(await maybeOne(db, `SELECT 1 FROM campuses WHERE id = $1`, [input.campusId]))) throw notFound('Campus');
  if (!(await maybeOne(db, `SELECT 1 FROM programs WHERE id = $1`, [input.programId]))) throw notFound('Program');
  if (await maybeOne(db, `SELECT 1 FROM groups WHERE campus_id = $1 AND lower(name) = lower($2)`, [input.campusId, input.name])) throw dup('Group');
  const room = await one(db, `SELECT COALESCE(max(capacity), 0)::int AS cap FROM rooms WHERE campus_id = $1`, [input.campusId]);
  const g = await one(db, `INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents, sessions_per_week, session_minutes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, name, capacity, fee_cents AS "feeCents"`,
    [p.orgId, input.programId, input.campusId, input.name, input.capacity, input.feeCents, input.sessionsPerWeek, input.sessionMinutes]);
  await audit(db, p.orgId, p.userId, 'group.created', 'group', g.id, { name: input.name, capacity: input.capacity });
  const warnings = room.cap < input.capacity ? [{ code: 'no_room_for_capacity', largestRoom: room.cap }] : [];
  return { ...g, warnings };
}

async function setScope(db: Db, orgId: string, userId: string, campusIds: string[], allCampuses: boolean) {
  const ms = await many<{ id: string; role: string }>(db, `SELECT id, role FROM memberships WHERE user_id = $1 AND status = 'active' AND role IN ('manager','finance','teacher','org_admin')`, [userId]);
  for (const m of ms) {
    await db.query(`DELETE FROM membership_campuses WHERE membership_id = $1`, [m.id]);
    await db.query(`UPDATE memberships SET campus_id = $2, all_campuses = $3 WHERE id = $1`, [m.id, campusIds[0] ?? null, allCampuses && m.role !== 'teacher']);
    for (const c of campusIds.slice(1)) await db.query(`INSERT INTO membership_campuses (org_id, membership_id, campus_id) VALUES ($1, $2, $3)`, [orgId, m.id, c]);
  }
}

async function assertCampuses(db: Db, ids: string[]) {
  const n = (await one(db, `SELECT count(*)::int AS n FROM campuses WHERE id = ANY($1)`, [ids])).n;
  if (n !== new Set(ids).size) throw notFound('Campus');
}

/** Invites a staff member with roles and campus assignments. Re-sending to an existing member with the same role is a 409. */
export async function inviteStaff(db: Db, p: Principal, input: S.StaffInvitationInputT, now: Date) {
  const scoped = input.roles.some((r) => r === 'manager' || r === 'finance') && !input.roles.includes('org_admin');
  if (scoped && !input.allCampuses && input.campusIds.length === 0) {
    throw new ApiError(400, 'campus_required', 'Choose at least one campus or "all campuses" for a manager or finance member');
  }
  await assertCampuses(db, input.campusIds);
  await assertWithinLimit(db, 'staff', now);
  const user = (await maybeOne<{ id: string }>(db, `SELECT id FROM users WHERE lower(email) = lower($1)`, [input.email]))
    ?? (await one<{ id: string }>(db, `INSERT INTO users (email, full_name) VALUES ($1, $2) RETURNING id`, [input.email, input.fullName]));
  const existing = await many<{ role: string }>(db, `SELECT role FROM memberships WHERE user_id = $1 AND status = 'active'`, [user.id]);
  const clash = input.roles.filter((r) => existing.some((e) => e.role === r));
  if (clash.length) throw new ApiError(409, 'already_member', 'This person already has this role in the school', { roles: clash });
  for (const role of input.roles) {
    await db.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)
      ON CONFLICT (org_id, user_id, role) DO UPDATE SET status = 'active'`, [p.orgId, user.id, role]);
  }
  await setScope(db, p.orgId, user.id, input.campusIds, input.allCampuses);
  const staffType = input.roles.includes('teacher') ? 'teacher' : input.roles.includes('finance') ? 'finance' : 'administrator';
  await db.query(`INSERT INTO staff_profiles (org_id, user_id, staff_type, campus_id) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id, user_id) DO NOTHING`,
    [p.orgId, user.id, staffType, input.campusIds[0] ?? null]);
  let teacherId: string | null = null;
  if (input.roles.includes('teacher')) {
    teacherId = (await one(db, `INSERT INTO teachers (org_id, user_id, display_name) VALUES ($1, $2, $3)
      ON CONFLICT (org_id, user_id) DO UPDATE SET display_name = teachers.display_name RETURNING id`, [p.orgId, user.id, input.fullName])).id;
  }
  const invitationId = await inviteIfNoPassword(db, p.orgId, user.id, p.userId, now);
  await audit(db, p.orgId, p.userId, 'staff.invited', 'user', user.id, { roles: input.roles, campusIds: input.campusIds, allCampuses: input.allCampuses });
  return { userId: user.id, teacherId, invitationSent: !!invitationId };
}

export async function updateStaffCampuses(db: Db, p: Principal, userId: string, input: { campusIds: string[]; allCampuses: boolean }) {
  if (!(await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role IN ('manager','finance','teacher','org_admin')`, [userId]))) throw notFound('Staff member');
  await assertCampuses(db, input.campusIds);
  await setScope(db, p.orgId, userId, input.campusIds, input.allCampuses);
  await audit(db, p.orgId, p.userId, 'staff.campuses_changed', 'user', userId, input);
  return { ok: true };
}

/** DEF-17 recovery: an administrator clears a lost authenticator; the person enrolls again at the next sign-in. */
export async function resetMfa(db: Db, p: Principal, userId: string, now: Date) {
  if (userId === p.userId) throw new ApiError(400, 'own_account', 'Ask another administrator or platform support to reset your own two-factor sign-in');
  // Only members of this school (RLS); platform staff have no school membership and are managed by the platform owner.
  if (!(await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'`, [userId]))) throw notFound('Member');
  await db.query(`UPDATE users SET mfa_secret_enc = NULL, mfa_pending_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL WHERE id = $1`, [userId]);
  await db.query(`UPDATE auth_sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`, [userId, now]);
  await audit(db, p.orgId, p.userId, 'staff.mfa_reset', 'user', userId, {});
  return { ok: true };
}
