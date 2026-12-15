import { loadConfig } from '../config';
import { resetSchema, runMigrations } from '../migrations';
import { seed } from '../seed';
import { seedHistory } from '../seed-history';
import { writeLocalDemoSecrets } from './demo-secrets';

const cfg = loadConfig();
await resetSchema(cfg.databaseAdminUrl);
await runMigrations(cfg.databaseAdminUrl, cfg.appDbRole);
const ids = await seed(cfg.databaseAdminUrl);
await seedHistory(cfg.databaseAdminUrl, ids);
const file = writeLocalDemoSecrets(ids.ownerTotpSecret);
console.log(`Database reset, migrated and seeded with synthetic demo data. Owner TOTP secret stored in ${file}.`);
