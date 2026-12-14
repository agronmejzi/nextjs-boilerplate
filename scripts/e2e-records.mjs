/**
 * Browser check for student records (requirement 01): CSV import with preview,
 * emergency contacts, document upload and opening through a signed link.
 * Prereqs as for e2e-walkthrough.mjs (fresh `pnpm db:reset`).
 *
 *   node scripts/e2e-records.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/records';
mkdirSync(OUT, { recursive: true });
const tmp = path.join(os.tmpdir(), 'edu-records-fixtures');
mkdirSync(tmp, { recursive: true });
const csvPath = path.join(tmp, 'students.csv');
writeFileSync(csvPath, [
  'first_name;last_name;date_of_birth;email;phone;campus',
  'Arbër;Gashi;03.02.2013;;+38344123456;Prishtinë',
  'Blerta;Hoxha;2012-11-20;jo-email;;Prizren',
  'Elira;Berisha;12.04.2011;;;Prishtinë',
].join('\n'));
const pngPath = path.join(tmp, 'foto.png');
// 1x1 PNG
writeFileSync(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
const page = await context.newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name, p = page) => { n++; await p.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('admin@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);

await page.goto(`${WEB}/app/students`);
await page.getByText('Importo studentë nga CSV', { exact: true }).click(); // import panel (UI redesign)
await page.getByLabel('Skedari CSV').setInputFiles(csvPath);
await page.getByText('1 të vlefshëm · 1 dublikatë të mundshëm · 1 me gabime').waitFor();
await shot('import-preview');
await page.getByRole('button', { name: 'Importo rreshtat e vlefshëm' }).click();
await page.getByText('U krijuan 1 studentë.').waitFor();
await page.getByRole('cell', { name: 'Arbër' }).waitFor();
await shot('import-done');

await page.getByRole('row').filter({ hasText: 'Berisha' }).filter({ hasText: 'Elira' }).getByRole('link').click();
await page.waitForURL(/\/app\/students\/.+/);
const contacts = page.locator('section').filter({ hasText: 'Kontaktet emergjente' });
await contacts.getByLabel('Emri').fill('Gjyshja Hana');
await contacts.getByLabel('Lidhja').fill('gjyshja');
await contacts.getByLabel('Telefoni').fill('+383 44 000 002');
await contacts.getByRole('button', { name: 'Shto kontakt' }).click();
await contacts.getByText('1. Gjyshja Hana').waitFor();

const docs = page.locator('section').filter({ hasText: 'Dokumentet dhe fotot' });
await docs.getByLabel(/Skedari/).setInputFiles(pngPath);
await docs.getByRole('button', { name: 'Ngarko' }).click();
await docs.getByText('foto.png').waitFor();
await shot('student-records');
const [popup] = await Promise.all([context.waitForEvent('page'), docs.getByRole('button', { name: 'Hap' }).click()]);
await popup.waitForLoadState();
const resp = await context.request.get(popup.url());
if (resp.status() !== 200 || !(await resp.body()).subarray(1, 4).equals(Buffer.from('PNG')) || resp.headers()['content-type'] !== 'image/png') throw new Error(`file link returned ${resp.status()} ${resp.headers()['content-type']}`);
console.log('✓ signed link opened', popup.url().replace(/files\/.*/, 'files/…'));
await browser.close();
