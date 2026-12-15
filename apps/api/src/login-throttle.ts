import { createHash } from 'node:crypto';
import { ApiError } from './errors';

/** DEF-21: after FAILURES wrong attempts within WINDOW, the account is locked for LOCK, from any IP address. */
export const LOGIN_THROTTLE = { failures: 5, windowMinutes: 15, lockMinutes: 15 } as const;

/** Any query runner. Failures are written through the pool (autocommit) so a refused sign-in cannot roll them back. */
type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

const keyOf = (kind: 'password' | 'mfa', id: string) => createHash('sha256').update(`${kind}:${id.trim().toLowerCase()}`).digest('hex');

/** Refuses the attempt while the account is locked. Same answer for existing and unknown accounts. */
export async function assertNotLocked(db: Q, kind: 'password' | 'mfa', id: string, now: Date): Promise<void> {
  const r = (await db.query(`SELECT locked_until FROM login_throttle WHERE key_hash = $1`, [keyOf(kind, id)])).rows[0];
  if (r?.locked_until && new Date(r.locked_until) > now) {
    const retryAfterSeconds = Math.ceil((new Date(r.locked_until).getTime() - now.getTime()) / 1000);
    throw new ApiError(429, 'account_locked', 'Too many failed attempts for this account. Try again later.', { retryAfterSeconds });
  }
}

/** Records a failed attempt and locks the account once the threshold is reached. */
export async function recordFailure(db: Q, kind: 'password' | 'mfa', id: string, now: Date): Promise<void> {
  const { failures, windowMinutes, lockMinutes } = LOGIN_THROTTLE;
  await db.query(
    `INSERT INTO login_throttle (key_hash, failures, window_start) VALUES ($1, 1, $2)
     ON CONFLICT (key_hash) DO UPDATE SET
       failures = CASE WHEN login_throttle.window_start < $2::timestamptz - make_interval(mins => $3) THEN 1 ELSE login_throttle.failures + 1 END,
       window_start = CASE WHEN login_throttle.window_start < $2::timestamptz - make_interval(mins => $3) THEN $2 ELSE login_throttle.window_start END`,
    [keyOf(kind, id), now, windowMinutes],
  );
  await db.query(
    `UPDATE login_throttle SET locked_until = $2::timestamptz + make_interval(mins => $4), failures = 0, window_start = $2
     WHERE key_hash = $1 AND failures >= $3`,
    [keyOf(kind, id), now, failures, lockMinutes],
  );
}

export async function clearFailures(db: Q, kind: 'password' | 'mfa', id: string): Promise<void> {
  await db.query(`DELETE FROM login_throttle WHERE key_hash = $1`, [keyOf(kind, id)]);
}
