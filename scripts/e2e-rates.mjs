/**
 * Browser check for requirement 20: finance adds a monthly "base + overtime" version for Vesa from the
 * first of the current month and sees the monthly line on her statement. Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-rates.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/rates';
mkdirSync(OUT, { recursive: true });
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade' }).format(new Date()).slice(0, 7);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('finance@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.goto(`${WEB}/app/payroll`);
await page.getByLabel('Muaji').first().fill(month);
await page.locator('tr').filter({ hasText: 'Vesa' }).getByRole('button').click();
const form = page.getByRole('form', { name: 'Version i ri i tarifës' });
await form.getByLabel('Baza e pagesës').selectOption('base_plus_overtime');
await form.getByLabel('Baza mujore (EUR)').fill('400');
await form.getByLabel('Nga data').fill(`${month}-01`);
await form.getByLabel('Orë të përfshira në bazë').fill('20');
await form.getByLabel('Orë shtesë: EUR për 60 min').fill('16');
await form.getByLabel('Anulimi i vonuar paguhet').check();
await form.getByRole('button', { name: 'Ruaj versionin' }).click();
await page.locator('td').filter({ hasText: '20 h të përfshira' }).waitFor();
// The statement shows the monthly line after a reload of the panel.
await page.reload();
await page.getByLabel('Muaji').first().fill(month);
await page.locator('tr').filter({ hasText: 'Vesa' }).getByRole('button').click();
await page.getByText('Pagesa mujore dhe anulime të vonuara').waitFor();
await shot('finance-rates-monthly-line');
await browser.close();
console.log('e2e-rates: all steps passed');
