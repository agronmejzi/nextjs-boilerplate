import { many, type Database } from './db';
import { flagForgottenStop } from './services/teaching';

/** Flags forgotten stops across tenants; each session is updated inside its own tenant context. */
export async function runExceptionScan(database: Database, now: Date): Promise<number> {
  const open = await database.withUser(null, (db) => many<{ id: string; org_id: string }>(db, `SELECT * FROM open_teaching_sessions()`));
  let flagged = 0;
  for (const s of open) {
    const hit = await database.withTenant({ orgId: s.org_id, userId: null }, (db) => flagForgottenStop(db, s.id, now));
    if (hit) flagged++;
  }
  return flagged;
}
