/**
 * Hosted start-up step (docs/DEPLOY.md): creates the application role if needed, applies migrations and, on an
 * empty database only, loads the synthetic DEMO data. Never resets or overwrites existing data.
 */
import pg from 'pg';
import { loadConfig } from '../config';
import { runMigrations } from '../migrations';
import { seed } from '../seed';
import { seedHistory } from '../seed-history';

const cfg = loadConfig();
const password = process.env.APP_DB_PASSWORD;
const admin = new pg.Client({ connectionString: cfg.databaseAdminUrl });
await admin.connect();
try {
  if (password && !process.env.DATABASE_URL) {
    const role = cfg.appDbRole;
    if (!/^[a-z_][a-z0-9_]{0,40}$/.test(role)) throw new Error(`Unexpected role name ${role}`);
    const exists = (await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount;
    const quoted = `'${password.replace(/'/g, "''")}'`;
    // A new role is NOSUPERUSER NOBYPASSRLS by default; changing those attributes needs a superuser, so we only check them.
    await admin.query(exists ? `ALTER ROLE ${role} WITH LOGIN PASSWORD ${quoted}` : `CREATE ROLE ${role} WITH LOGIN PASSWORD ${quoted}`);
    const r = (await admin.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1', [role])).rows[0];
    if (r.rolsuper || r.rolbypassrls) throw new Error(`Role ${role} bypasses row-level security; refusing to start`);
    console.log(exists ? `Role ${role} updated.` : `Role ${role} created.`);
  }
} finally {
  await admin.end();
}

const applied = await runMigrations(cfg.databaseAdminUrl, cfg.appDbRole);
console.log(applied.length ? `${applied.length} migration(s) applied.` : 'Database is up to date.');

const check = new pg.Client({ connectionString: cfg.databaseAdminUrl });
await check.connect();
const orgs = Number((await check.query('SELECT count(*) AS n FROM organizations')).rows[0].n);
await check.end();
if (orgs === 0) {
  const ids = await seed(cfg.databaseAdminUrl);
  await seedHistory(cfg.databaseAdminUrl, ids);
  console.log('Empty database: synthetic DEMO data loaded.');
} else {
  console.log(`Existing data kept (${orgs} institutions).`);
}
