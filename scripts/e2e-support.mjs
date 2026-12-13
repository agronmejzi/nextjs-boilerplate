/**
 * Browser check for requirement 38: a manager runs the support check, reads the evidence for Dren (seeded DEMO
 * results and homework in Web Frontend B), corrects a wrong record and records a meeting with a follow-up date.
 * Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-support.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/support';
mkdirSync(OUT, { recursive: true });
const pad = (n) => String(n).padStart(2, '0');
const d = new Date();
const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(Math.min(d.getHours(), 22))}:00`;
const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('manager@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.getByRole('link', { name: 'Mbështetja e studentëve' }).click();
await page.getByRole('button', { name: 'Kontrollo tani' }).click();
await page.getByRole('status').filter({ hasText: 'studentë u kontrolluan' }).waitFor();
const missingRow = page.locator('tr').filter({ hasText: 'Detyra që mungojnë' });
await missingRow.getByText('2 detyra pa dorëzuar pas afatit').waitFor();
await page.locator('tr').filter({ hasText: 'Rezultate në rënie' }).getByText('Mesatarja ra nga 85% në 55%').waitFor();
await shot('support-list');

// The contact form homework was handed in on paper: correct it, and the signal no longer holds.
await missingRow.getByRole('button', { name: 'Dren Berisha' }).click();
await page.locator('tr').filter({ hasText: 'formulari i kontaktit' }).getByRole('button', { name: 'Korrigjo' }).click();
await page.getByLabel('Pse është gabim ky regjistrim?').fill('Dorëzuar në letër te mësuesja');
await page.getByRole('button', { name: 'Ruaj korrigjimin' }).click();
await page.getByText('sinjali nuk vlen më').first().waitFor();
await page.getByText('Korrigjuar').waitFor();

// Results: a meeting with the guardian and a follow-up next week.
await page.locator('tr').filter({ hasText: 'Rezultate në rënie' }).getByRole('button', { name: 'Dren Berisha' }).click();
const note = page.getByRole('form', { name: 'Regjistro takim ose shënim' });
await note.getByLabel('Kur').fill(local);
await note.getByLabel('Pjesëmarrësit').fill('Kujdestari, mësuesja Vesa');
await note.getByLabel('Përmbledhja').fill('Dren e ka të vështirë JavaScript-in; do të ndjekë dy orë ushtrime shtesë.');
await note.getByLabel('Hapi i radhës').fill('Orë ushtrimesh të shtunën');
await note.getByLabel('Ndjekja më').fill(nextWeek);
await note.getByRole('button', { name: 'Ruaj' }).click();
await page.getByText('Orë ushtrimesh të shtunën').first().waitFor();
await page.locator('tr').filter({ hasText: 'Rezultate në rënie' }).getByText('Në ndjekje').waitFor();
await shot('support-follow-up');
await browser.close();
console.log('e2e-support: all steps passed');
