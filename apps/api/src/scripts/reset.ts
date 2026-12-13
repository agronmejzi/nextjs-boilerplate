import { loadConfig } from '../config';
import { resetSchema, runMigrations } from '../migrations';
import { seed, DEMO_PASSWORD } from '../seed';

const cfg = loadConfig();
await resetSchema(cfg.databaseAdminUrl);
await runMigrations(cfg.databaseAdminUrl, cfg.appDbRole);
await seed(cfg.databaseAdminUrl);
console.log(`Database reset, migrated and seeded. Demo password: ${DEMO_PASSWORD}`);
