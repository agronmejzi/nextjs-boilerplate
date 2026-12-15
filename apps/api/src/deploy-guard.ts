import type pg from 'pg';

/**
 * Staging isolation (docs/STAGING.md). With APP_ENVIRONMENT set (e.g. "staging"), the start-up step claims an EMPTY
 * database for that environment by writing a comment on it, and refuses any database that already holds data for
 * another environment or for none. So a mistyped connection string cannot migrate, re-password or seed the existing
 * demo or a pilot database. Without APP_ENVIRONMENT nothing changes (the existing demo keeps working as before).
 * Runs before any role or schema change.
 */
export async function claimDatabaseForEnvironment(admin: pg.Client, environment: string | undefined): Promise<'claimed' | 'matches' | 'skipped'> {
  if (!environment) return 'skipped';
  if (!/^[a-z0-9-]{1,30}$/.test(environment)) throw new Error('APP_ENVIRONMENT must be lowercase letters, digits or dashes');
  const marker = `edu-environment:${environment}`;
  const r = await admin.query<{ comment: string | null; used: boolean }>(
    `SELECT shobj_description(d.oid, 'pg_database') AS comment,
            EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public') AS used
       FROM pg_database d WHERE d.datname = current_database()`,
  );
  const { comment, used } = r.rows[0] ?? { comment: null, used: true };
  if (comment === marker) return 'matches';
  if (used || (comment && comment.startsWith('edu-environment:'))) {
    throw new Error(`This database is not the ${environment} database (it already holds tables or belongs to another environment). ` +
      `Refusing to start: give ${environment} its own new, empty database.`);
  }
  await admin.query(`DO $$ BEGIN EXECUTE format('COMMENT ON DATABASE %I IS %L', current_database(), '${marker}'); END $$`);
  return 'claimed';
}
