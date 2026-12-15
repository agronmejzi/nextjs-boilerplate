/** Staging isolation: a staging start-up claims only an empty database and refuses the demo's or anybody else's. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { TEST_ADMIN_URL } from './global-setup';
import { claimDatabaseForEnvironment } from '../src/deploy-guard';

const NAME = `guard_${process.pid}`;
const server = new pg.Client({ connectionString: TEST_ADMIN_URL });
const urlFor = (db: string) => { const u = new URL(TEST_ADMIN_URL); u.pathname = `/${db}`; return u.toString(); };
async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: urlFor(NAME) });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

beforeAll(async () => { await server.connect(); await server.query(`CREATE DATABASE ${NAME}`); });
afterAll(async () => { await server.query(`DROP DATABASE IF EXISTS ${NAME}`); await server.end(); });

describe('claimDatabaseForEnvironment', () => {
  it('does nothing without APP_ENVIRONMENT (the existing demo start-up is unchanged)', async () => {
    expect(await claimDatabaseForEnvironment(server, undefined)).toBe('skipped');
  });

  it('claims an empty database once, then recognises it on every restart', async () => {
    expect(await withDb((c) => claimDatabaseForEnvironment(c, 'staging'))).toBe('claimed');
    await withDb((c) => c.query('CREATE TABLE organizations (id int)'));
    expect(await withDb((c) => claimDatabaseForEnvironment(c, 'staging'))).toBe('matches');
  });

  it('refuses the database of another environment', async () => {
    await expect(withDb((c) => claimDatabaseForEnvironment(c, 'pilot'))).rejects.toThrow(/not the pilot database/);
  });

  it('refuses an unclaimed database that already has tables (e.g. the existing demo)', async () => {
    await expect(claimDatabaseForEnvironment(server, 'staging')).rejects.toThrow(/not the staging database/);
  });
});
