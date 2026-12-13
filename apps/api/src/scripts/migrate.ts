import { loadConfig } from '../config';
import { runMigrations } from '../migrations';

const cfg = loadConfig();
const applied = await runMigrations(cfg.databaseAdminUrl, cfg.appDbRole);
console.log(applied.length ? `Done: ${applied.length} migration(s) applied.` : 'Database is up to date.');
