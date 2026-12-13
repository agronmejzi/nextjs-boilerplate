/**
 * Browser check for requirement 48: the administrator compares campuses (operations, money, trends) and exports
 * Excel and CSV; a manager sees the operations comparison without money. Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-analytics.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/analytics';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
let n = 0;
async function login(email) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })).newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
  await page.getByRole('button', { name: 'Hyr', exact: true }).click();
  await page.waitForURL(/\/app\//);
  return page;
}
const shot = async (page, name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

const admin = await login('admin@scantech.test');
await admin.goto(`${WEB}/app/analytics`);
await admin.getByRole('heading', { name: 'Regjistrimet dhe mësimi' }).waitFor();
await admin.getByRole('heading', { name: 'Paratë' }).waitFor();
await admin.getByRole('heading', { name: 'Trendet mujore' }).waitFor();
await admin.getByText('Gjithsej (studentët numërohen një herë)').first().waitFor();
await shot(admin, 'admin');
for (const [label, ext] of [['Eksporto në Excel', 'xlsx'], ['CSV', 'csv']]) {
  const [dl] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: label, exact: true }).click()]);
  if (!dl.suggestedFilename().endsWith(`.${ext}`)) throw new Error(`bad ${ext} name ${dl.suggestedFilename()}`);
  await dl.saveAs(`${OUT}/branches.${ext}`);
  console.log('✓ download', dl.suggestedFilename());
}

const manager = await login('manager@scantech.test');
await manager.goto(`${WEB}/app/analytics`);
await manager.getByRole('heading', { name: 'Regjistrimet dhe mësimi' }).waitFor();
await manager.getByText('Shumat e parave shfaqen vetëm për rolet me qasje në financa.').waitFor();
if (await manager.getByRole('heading', { name: 'Paratë' }).count()) throw new Error('manager sees money');
await shot(manager, 'manager');
await browser.close();
console.log('e2e analytics: OK');
