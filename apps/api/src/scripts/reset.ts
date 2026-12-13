import { loadConfig } from '../config';
import { resetSchema, runMigrations } from '../migrations';
import { seed, DEMO_PASSWORD } from '../seed';
import { seedHistory } from '../seed-history';

const cfg = loadConfig();
await resetSchema(cfg.databaseAdminUrl);
await runMigrations(cfg.databaseAdminUrl, cfg.appDbRole);
const ids = await seed(cfg.databaseAdminUrl);
await seedHistory(cfg.databaseAdminUrl, ids);
console.log(`Database reset, migrated and seeded. Demo password: ${DEMO_PASSWORD}`);
