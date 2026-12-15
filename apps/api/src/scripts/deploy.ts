/**
 * Hosted start-up step (docs/DEPLOY.md): creates the application role if needed, applies migrations and, on an
 * empty database only and only when SEED_DEMO=true (a dedicated synthetic demo), loads the DEMO data. A pilot
 * environment leaves SEED_DEMO unset, so no demo account or known password is ever created there (DEF-04).
 * Never resets or overwrites existing data.
 */
import pg from 'pg';
import { loadConfig } from '../config';
import { runMigrations } from '../migrations';
import { seed } from '../seed';
import { seedHistory } from '../seed-history';
import { claimDatabaseForEnvironment } from '../deploy-guard';

const cfg = loadConfig();
const password = process.env.APP_DB_PASSWORD;
const admin = new pg.Client({ connectionString: cfg.databaseAdminUrl });
await admin.connect();
try {
  const claim = await claimDatabaseForEnvironment(admin, process.env.APP_ENVIRONMENT);
  if (claim === 'claimed') console.log(`Empty database claimed for ${process.env.APP_ENVIRONMENT}.`);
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
if (orgs === 0 && process.env.SEED_DEMO === 'true') {
  if (process.env.DEMO_MODE !== 'true') throw new Error('SEED_DEMO=true needs DEMO_MODE=true: demo accounts are only for a dedicated synthetic demo.');
  // The owner TOTP secret comes from DEMO_OWNER_TOTP_SECRET (a provider secret) or is random; it is never logged.
  const ids = await seed(cfg.databaseAdminUrl);
  await seedHistory(cfg.databaseAdminUrl, ids);
  console.log('Empty database: synthetic DEMO data loaded (dedicated demo environment).');
} else if (orgs === 0) {
  console.log('Empty database: no demo data loaded (SEED_DEMO is not true). Create the platform owner with the owner bootstrap step in docs/DEPLOY.md.');
} else {
  console.log(`Existing data kept (${orgs} institutions).`);
}
