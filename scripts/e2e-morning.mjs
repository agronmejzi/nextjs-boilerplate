/**
 * Browser check for requirement 46: the administrator reads the morning report (money, admissions, staffing, actions)
 * and changes the send time; a manager sees the same day without money. Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-morning.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/morning';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
let n = 0;
async function login(email) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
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
await admin.goto(`${WEB}/app/morning-report`);
await admin.getByRole('heading', { name: 'Veprime të sugjeruara' }).waitFor();
await admin.getByRole('heading', { name: /Paratë dje/ }).waitFor();
await admin.getByRole('heading', { name: 'Pranimet' }).waitFor();
await admin.getByText('Arkëtime').waitFor();
await shot(admin, 'admin');
await admin.getByLabel('Ora (koha lokale)').fill('07:30');
await admin.getByRole('button', { name: 'Ruaj' }).click();
await admin.getByText('U ruajt.').waitFor();

const manager = await login('manager@scantech.test');
await manager.goto(`${WEB}/app/morning-report`);
await manager.getByRole('heading', { name: 'Veprime të sugjeruara' }).waitFor();
await manager.getByRole('heading', { name: 'Pranimet' }).waitFor();
if (await manager.getByRole('heading', { name: /Paratë dje/ }).count()) throw new Error('manager sees money');
if (!(await manager.getByLabel('Ora (koha lokale)').isDisabled())) throw new Error('manager can edit settings');
await shot(manager, 'manager');
await browser.close();
console.log('e2e morning: OK');
