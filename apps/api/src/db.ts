import pg from 'pg';

// Return DATE columns as plain 'YYYY-MM-DD' strings (no implicit time zone shift).
pg.types.setTypeParser(1082, (v) => v);
// bigint -> number. Money values stay far below 2^53 cents.
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = pg.PoolClient;

export interface TenantContext {
  orgId: string;
  userId: string | null;
  /**
   * Campus scope (DEF-02): null/undefined = every campus of the institution. A list limits campus-bound rows through the
   * campus_scope row-level security policies (migration 037). An empty list means "no campus" (sees nothing campus-bound).
   */
  campusIds?: string[] | null;
}

/** Value for app.campus_ids. The nil UUID stands for "scoped to no campus" (nothing matches it). */
export const campusSetting = (ids: string[] | null | undefined): string =>
  ids == null ? '' : ids.length ? ids.join(',') : '00000000-0000-0000-0000-000000000000';

export class Database {
  readonly pool: pg.Pool;

  constructor(connectionString: string) {
    // A hosted database that does not answer should fail fast with a message, not hang start-up.
    this.pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 20_000 });
    this.pool.on('error', (e) => console.error(`Database connection error: ${e.message}`));
  }

  /**
   * Runs fn inside one transaction with the tenant context set for row-level
   * security. Every tenant-scoped query in the API goes through here, so a
   * missing context returns no rows rather than another school's data.
   */
  async withTenant<T>(ctx: TenantContext, fn: (db: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true), set_config('app.campus_ids', $3, true)", [
        ctx.orgId,
        ctx.userId ?? '',
        campusSetting(ctx.campusIds),
      ]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Transaction with only a user context (no tenant): login, listing own memberships. */
  async withUser<T>(userId: string | null, fn: (db: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId ?? '']);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export async function one<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T> {
  const r = await db.query(sql, params);
  if (r.rowCount !== 1) throw new Error(`Expected one row, got ${r.rowCount}`);
  return r.rows[0] as T;
}

export async function maybeOne<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | null> {
  const r = await db.query(sql, params);
  return (r.rows[0] as T) ?? null;
}

export async function many<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query(sql, params);
  return r.rows as T[];
}
