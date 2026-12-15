import { loadConfig } from '../config';
import { seed } from '../seed';
import { seedHistory } from '../seed-history';
import { writeLocalDemoSecrets } from './demo-secrets';

if (process.env.NODE_ENV === 'production') throw new Error('db:seed loads synthetic DEMO accounts and is refused in production.');
const cfg = loadConfig();
const ids = await seed(cfg.databaseAdminUrl, { truncate: true });
await seedHistory(cfg.databaseAdminUrl, ids);
const file = writeLocalDemoSecrets(ids.ownerTotpSecret);
console.log(`Seeded synthetic demo data (local only). Demo accounts: see README; owner TOTP secret stored in ${file}.`);
