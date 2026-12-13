import { loadConfig } from '../config';
import { seed, DEMO_PASSWORD } from '../seed';
import { seedHistory } from '../seed-history';

const cfg = loadConfig();
const ids = await seed(cfg.databaseAdminUrl, { truncate: true });
await seedHistory(cfg.databaseAdminUrl, ids);
console.log(`Seeded synthetic demo data. All demo accounts use the password ${DEMO_PASSWORD}`);
