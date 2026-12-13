/**
 * Password setup invitations. The raw token appears only in the (simulated)
 * email to the invited person; the database keeps its hash.
 */
import { randomBytes } from 'node:crypto';
import { hashPassword, hashToken } from '../auth';
import { maybeOne, type Db } from '../db';
import { ApiError } from '../errors';
import { enqueue } from './audit';

const INVITE_HOURS = 72;

export const webUrl = () => process.env.WEB_URL ?? 'http://localhost:3000';

/** Creates an invitation for a user without a password and queues its email. Returns null if not needed. */
export async function inviteIfNoPassword(db: Db, orgId: string, userId: string, createdBy: string | null, now: Date): Promise<string | null> {
  const u = await maybeOne(db, `SELECT password_hash FROM users WHERE id = $1`, [userId]);
  if (!u || u.password_hash) return null;
  const token = randomBytes(32).toString('base64url');
  const inv = await maybeOne<{ id: string }>(
    db,
    `INSERT INTO password_setup_tokens (user_id, org_id, token_hash, expires_at, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [userId, orgId, hashToken(token), new Date(now.getTime() + INVITE_HOURS * 3600_000), createdBy],
  );
  await enqueue(db, orgId, 'invitation', `invitation:${inv!.id}`, { userId, url: `${webUrl()}/set-password?token=${token}` });
  return inv!.id;
}

export async function redeemInvitation(db: Db, token: string, password: string, now: Date): Promise<string> {
  const t = await maybeOne(
    db,
    `SELECT id, user_id, expires_at, used_at FROM password_setup_tokens WHERE token_hash = $1 FOR UPDATE`,
    [hashToken(token)],
  );
  if (!t || t.used_at || t.expires_at <= now) throw new ApiError(400, 'invalid_or_expired_link', 'This link is invalid, already used or expired. Ask the school for a new one.');
  await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [t.user_id, await hashPassword(password)]);
  await db.query(`UPDATE password_setup_tokens SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL`, [t.user_id, now]);
  await db.query(`UPDATE auth_sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`, [t.user_id, now]);
  return t.user_id;
}
