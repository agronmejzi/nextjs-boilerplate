import { loadConfig } from './config';
import { Database } from './db';
import { buildApp } from './app';
import { workerTick } from './worker';
import { ensureCatalog } from './services/billing';

const cfg = loadConfig();
const database = new Database(cfg.databaseUrl);
// Illustrative plan catalog (requirement 49): inserts missing rows only, never overwrites the owner's edits.
await database.withUser(null, (db) => ensureCatalog(db));
const app = await buildApp({ database, sandboxWebhookSecret: cfg.sandboxWebhookSecret, logger: true, inlineOutbox: true });

// In-process background worker for local development. Production runs it as a separate process.
setInterval(() => {
  workerTick(database, new Date()).catch((e) => app.log.error(e));
}, 15_000);

await app.listen({ port: cfg.port, host: '0.0.0.0' });
