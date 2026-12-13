/**
 * Browser check for requirement 24: finance opens course profitability for last month (seeded by
 * `pnpm db:reset`), reads the course and branch tables, and records a material cost.
 *
 *   node scripts/e2e-profit.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/profit';
mkdirSync(OUT, { recursive: true });
const now = new Date();
const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('finance@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.goto(`${WEB}/app/profitability`);
await page.getByLabel('Nga').fill(last);
await page.getByLabel('Deri').fill(last);
const row = page.locator('tr').filter({ hasText: 'Python Fillestar A' }).first();
await row.getByText('7.0%').waitFor();
await page.locator('tr').filter({ hasText: 'Web Frontend B' }).getByText('e papërcaktuar').waitFor();
await shot('finance-profitability');

const form = page.getByRole('form', { name: 'Shto kosto për kursin' });
await form.getByLabel('Shuma (EUR)').fill('25,00');
await form.getByLabel('Data').fill(`${last}-15`);
await form.getByLabel('Shënim').fill('Libra pune për studentët');
await form.getByRole('button', { name: 'Shto' }).click();
await page.getByText('Libra pune për studentët').waitFor();
await row.getByText('4.2%').waitFor();
await shot('finance-cost-added');
await browser.close();
console.log('e2e-profit: all steps passed');
