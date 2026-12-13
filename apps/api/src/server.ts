import { loadConfig } from './config';
import { Database } from './db';
import { buildApp } from './app';
import { drainOutbox } from './services/notifications';
import { runExceptionScan } from './worker';

const cfg = loadConfig();
const database = new Database(cfg.databaseUrl);
const app = await buildApp({ database, sandboxWebhookSecret: cfg.sandboxWebhookSecret, logger: true, inlineOutbox: true });

// In-process background worker for local development. Production runs it as a separate process.
setInterval(() => {
  drainOutbox(database).catch((e) => app.log.error(e));
  runExceptionScan(database, new Date()).catch((e) => app.log.error(e));
}, 15_000);

await app.listen({ port: cfg.port, host: '0.0.0.0' });
