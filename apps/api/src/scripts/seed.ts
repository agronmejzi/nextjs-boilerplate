import { loadConfig } from '../config';
import { seed, DEMO_PASSWORD } from '../seed';

const cfg = loadConfig();
await seed(cfg.databaseAdminUrl, { truncate: true });
console.log(`Seeded synthetic demo data. All demo accounts use the password ${DEMO_PASSWORD}`);
