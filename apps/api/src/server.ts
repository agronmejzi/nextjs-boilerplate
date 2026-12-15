import { loadConfig } from './config';
import { Database } from './db';
import { buildApp } from './app';
import { lockedWorkerTick } from './worker';
import { storageFromEnv } from './storage';
import { ensureCatalog } from './services/billing';

// Start-up failures are printed in plain words (hosted logs otherwise show only an exit code).
process.on('unhandledRejection', (e) => { console.error('Unhandled rejection:', e); process.exit(1); });
const fail = (step: string) => (e: unknown) => {
  console.error(`Start-up failed while ${step}: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
};

const cfg = loadConfig();
const dbHost = new URL(cfg.databaseUrl).host;
console.log(`API starting: database ${dbHost} as role ${cfg.appDbRole}, port ${cfg.port}`);
const database = new Database(cfg.databaseUrl);
await database.pool.query('SELECT 1').catch(fail(`connecting to the database as ${cfg.appDbRole}`));
// Illustrative plan catalog (requirement 49): inserts missing rows only, never overwrites the owner's edits.
await database.withUser(null, (db) => ensureCatalog(db)).catch(fail('loading the plan catalog'));
const app = await buildApp({ database, sandboxWebhookSecret: cfg.sandboxWebhookSecret, logger: true, inlineOutbox: true }).catch(fail('building the app'));

// Storage is checked at start-up so a misconfigured pilot fails loudly instead of losing files later (DEF-05).
try { console.log(`File storage: ${storageFromEnv().description}`); } catch (e) { fail('checking file storage')(e); }

// Background worker: in-process unless WORKER_MODE=separate (then dist/worker.js runs as its own service).
// The advisory lock keeps two processes from running the same tick at once (DEF-05).
if (process.env.WORKER_MODE !== 'separate') {
  setInterval(() => {
    lockedWorkerTick(database, new Date()).catch((e) => app.log.error(e));
  }, 15_000);
} else console.log('Background worker: separate process (WORKER_MODE=separate)');

await app.listen({ port: cfg.port, host: '0.0.0.0' }).catch(fail(`listening on port ${cfg.port}`));
console.log(`API listening on port ${cfg.port}`);
