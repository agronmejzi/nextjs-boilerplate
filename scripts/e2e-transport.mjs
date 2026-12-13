/**
 * Browser check for requirement 40: the driver (Arben) runs today's DEMO afternoon trip from "My day": start, arrive,
 * board and drop off; the guardian sees the children's stop estimate and scans; the manager sees the route setup.
 * Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-transport.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/transport';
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

const driver = await login('teacher@scantech.test');
await driver.goto(`${WEB}/app/teacher`);
await driver.getByText('Linja Veternik (pasdite)').waitFor();
await driver.getByRole('button', { name: 'Hap' }).click();
const run = driver.getByRole('region', { name: 'Linja Veternik (pasdite)' });
await run.getByRole('button', { name: 'Nis udhëtimin' }).click();
await run.getByText('Në rrugë').waitFor();
await run.getByRole('button', { name: 'Hipi: Elira Berisha' }).click();
await run.getByRole('button', { name: 'Hipi: Dren Berisha' }).click();
await run.getByRole('button', { name: 'Mbërriti' }).first().click();
await run.getByRole('button', { name: 'Zbriti: Elira Berisha' }).click();
await run.getByText(/Zbriti \d\d:\d\d/).waitFor();
await shot(driver, 'driver-run');

const guardian = await login('guardian@scantech.test');
await guardian.getByRole('link', { name: 'Autobusi' }).click();
await guardian.getByText('Dardania', { exact: true }).waitFor();
await guardian.getByText('Veternik', { exact: true }).waitFor();
await shot(guardian, 'guardian');

// Ending with Dren still on board raises the drop-off check.
await run.getByRole('button', { name: 'Përfundo udhëtimin' }).click();
await run.getByRole('alert').getByText(/Dren Berisha/).waitFor();
await shot(driver, 'driver-end-check');

const manager = await login('manager@scantech.test');
await manager.getByRole('link', { name: 'Transporti' }).click();
await manager.getByRole('heading', { name: 'Linjat' }).waitFor();
await manager.getByText('01-DEMO-01').first().waitFor();
await shot(manager, 'manager');
await browser.close();
console.log('e2e transport: OK');
