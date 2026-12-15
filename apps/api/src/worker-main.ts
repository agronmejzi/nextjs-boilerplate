/**
 * DEF-05: the background worker as its own process (reports, reminders, scans, outbox delivery). Run it as a
 * hosted "background worker" that never sleeps, with WORKER_MODE=separate on the web service so that the API
 * does not also run it. State lives only in PostgreSQL, so a restart resumes where it stopped.
 */
import { loadConfig } from './config';
import { Database } from './db';
import { lockedWorkerTick } from './worker';

const cfg = loadConfig();
const database = new Database(cfg.databaseUrl);
const everyMs = Number(process.env.WORKER_INTERVAL_MS ?? 15_000);
let stopping = false;
let running: Promise<unknown> | null = null;

async function loop() {
  while (!stopping) {
    const started = Date.now();
    running = lockedWorkerTick(database, new Date())
      .then((r) => { if (r === null) console.log('worker: another process holds the lock, skipped'); })
      .catch((e) => console.error('worker tick failed:', e instanceof Error ? e.message : e));
    await running;
    running = null;
    await new Promise((r) => setTimeout(r, Math.max(1000, everyMs - (Date.now() - started))));
  }
}

const stop = async (sig: string) => {
  console.log(`worker: ${sig}, finishing the current tick`);
  stopping = true;
  await running;
  await database.pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
console.log(`worker started, every ${everyMs} ms`);
void loop();
