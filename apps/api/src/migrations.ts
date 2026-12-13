import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

/** Tables the application may append to but never update or delete (financial and audit ledgers). */
const APPEND_ONLY = [
  'staff_record_files',
  'site_publications',
  'career_application_events',
  'wallet_entries',
  'transport_trip_events',
  'transport_scans',
  'subscription_events',
  'task_comments',
  'survey_responses',
  'feedback_events',
  'asset_events',
  'stock_movements',
  'support_notes',
  'support_corrections',
  'audit_events',
  'staff_shift_events',
  'hr_case_events',
  'staff_overtime_decisions',
  'payments',
  'payment_allocations',
  'teaching_earnings',
  'teaching_session_events',
  'teaching_explanations',
  'lead_activities',
  'application_events',
  'contract_templates',
  'group_costs',
  'overhead_costs',
  'timeline_events',
  'occurrence_changes',
  'campus_presence_events',
  'grade_versions',
  'pay_periods',
  'pay_statements',
  'pay_adjustments',
  'pay_disbursements',
  'leave_request_events',
  'leave_ledger',
];

/** Reachable only through SECURITY DEFINER functions that re-check the caller. */
const PRIVATE = ['schema_migrations', 'platform_admins', 'platform_audit_events', 'platform_demo_requests'];

function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return name;
}

export async function runMigrations(adminUrl: string, appRole: string, log = console.log): Promise<string[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
        log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    const role = ident(appRole);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
    for (const t of PRIVATE) await client.query(`REVOKE ALL ON ${ident(t)} FROM ${role}`);
    for (const t of APPEND_ONLY) await client.query(`REVOKE UPDATE, DELETE ON ${ident(t)} FROM ${role}`);
    await client.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
    await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${role}`);
  } finally {
    await client.end();
  }
  return applied;
}

/** Drops and recreates the public schema. Development and tests only. */
export async function resetSchema(adminUrl: string): Promise<void> {
  const url = new URL(adminUrl);
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to reset a production database');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await client.end();
  }
}
