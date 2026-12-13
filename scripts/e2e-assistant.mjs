/**
 * Browser check for the read-only assistant (requirement 11): finance asks about collections
 * and old debts, the manager about free rooms and is refused finance figures.
 * Run after scripts/e2e-walkthrough.mjs (which records payments), waiting a minute for the login rate limit.
 *
 *   node scripts/e2e-assistant.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/assistant';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();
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

await login('finance@scantech.test');
await page.getByRole('link', { name: 'Asistenti' }).click();
await page.getByRole('button', { name: 'Sa kemi arkëtuar në muajt e fundit?' }).click();
await page.getByText('Arkëtimet neto').waitFor();
await page.getByText('Metoda').first().waitFor();
await page.getByRole('cell', { name: /€/ }).first().waitFor();
const download = page.waitForEvent('download');
await page.getByRole('button', { name: 'Shkarko CSV (Excel)' }).click();
const file = await download;
console.log('✓ csv', await file.suggestedFilename());
await page.getByRole('button', { name: /Regjistrat burimorë/ }).click();
await shot('assistant-collections');

await page.getByLabel('Pyetja juaj').fill('Cilat borxhe janë më të vjetra se 0 ditë?');
await page.getByRole('button', { name: 'Pyet', exact: true }).click();
await page.getByText('Borxhet e vonuara').waitFor();
await shot('assistant-debts');

await login('manager@scantech.test');
await page.goto(`${WEB}/app/assistant`);
await page.getByLabel('Pyetja juaj').fill('Cilat salla janë të lira nesër 17:00-19:00?');
await page.getByRole('button', { name: 'Pyet', exact: true }).click();
await page.getByText('Sallat e lira').waitFor();
await page.getByText('e lirë').first().waitFor();
await shot('assistant-rooms');
await page.getByLabel('Pyetja juaj').fill('Sa kemi arkëtuar këtë muaj?');
await page.getByRole('button', { name: 'Pyet', exact: true }).click();
await page.getByText('Nuk keni leje për këto të dhëna.').first().waitFor();
console.log('✓ manager refused finance figures');
await browser.close();
