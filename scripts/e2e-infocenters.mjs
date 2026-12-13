/**
 * Browser check for the dashboard (06), announcements and teacher information center (15),
 * and the guardian information center with the daily report (14, 17).
 * Run after scripts/e2e-walkthrough.mjs (it creates today's class), waiting a minute for the login rate limit.
 *
 *   node scripts/e2e-infocenters.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/infocenters';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };
async function login(email) {
  await page.goto(`${WEB}/login`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
  await page.getByRole('button', { name: 'Hyr', exact: true }).click();
  await page.waitForURL(/\/app\//);
}

// Administrator: dashboard, then a staff meeting that needs a read confirmation and RSVP.
await login('admin@scantech.test');
await page.getByRole('link', { name: 'Paneli' }).click();
await page.getByText('Orë të mbajtura').waitFor();
await page.getByText('Arkëtime (neto)').waitFor();
await page.getByText('Ende jo në dispozicion').waitFor();
await shot('dashboard');

await page.getByRole('link', { name: 'Njoftimet e shkollës' }).click();
await page.getByLabel('Lloji').selectOption('meeting');
await page.getByLabel('Për kë').selectOption('teachers');
await page.getByLabel('Titulli').fill('Mbledhja e stafit');
await page.getByLabel('Teksti').fill('E hënë në ora 18:00 në sallën 1.');
await page.getByLabel('Kërkon konfirmim leximi').check();
await page.getByLabel('Kërkon përgjigje (RSVP)').check();
await page.getByRole('button', { name: 'Publiko' }).click();
await page.getByRole('status').getByText('U ruajt.').waitFor();
await page.getByText('Mbledhja e stafit').first().waitFor();

// Teacher: information center, confirm and RSVP.
await login('teacher@scantech.test');
await page.getByRole('link', { name: 'Qendra e informacionit' }).click();
await page.getByText('Python Fillestar A').first().waitFor();
await page.getByRole('button', { name: 'E lexova' }).click();
await page.getByText('✓ Konfirmuar').waitFor();
await page.getByRole('button', { name: 'Po', exact: true }).click();
await page.getByRole('button', { name: 'Po', exact: true, pressed: true }).waitFor();
await shot('teacher-info');

// Guardian: information center and today's report for Arta.
await login('guardian@scantech.test');
await page.goto(`${WEB}/app/guardian`);
await page.getByRole('tab', { name: 'Arta' }).click();
await page.getByText('Raporti ditor').waitFor();
await page.getByText('Hyrja në kampus').waitFor();
await page.getByText('E pakonfirmuar').first().waitFor();
await page.locator('li').filter({ hasText: 'Python Fillestar A' }).getByText('I pranishëm').first().waitFor();
await shot('guardian-info-report');
await browser.close();
