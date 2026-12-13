/**
 * Browser check for campus presence (requirement 13): register a scanner, issue a student QR code,
 * scan it with the sandbox scanner, record a manual exit and void a wrong entry.
 * Prereqs: fresh `pnpm db:reset`, API on :4000, web on :3000.
 *
 *   node scripts/e2e-campus.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/campus';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('admin@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);

// 1. Register a QR scanner at the main entrance.
await page.getByRole('link', { name: 'Prezenca në kampus' }).click();
await page.getByLabel('Emri i pajisjes').fill('Hyrja kryesore');
await page.getByRole('button', { name: 'Shto pajisje' }).click();
const keyBox = page.getByRole('status').filter({ hasText: 'Çelësi i pajisjes' });
await keyBox.waitFor();
const deviceKey = (await keyBox.locator('code').textContent()).trim();

// 2. Issue Elira a QR code on her student page.
await page.getByRole('link', { name: 'Studentët' }).click();
await page.getByRole('row').filter({ hasText: 'Elira' }).getByRole('link').click();
await page.getByRole('button', { name: 'Krijo kod QR të ri' }).click();
const qrValue = (await page.locator('figure code').textContent()).trim();
await page.getByRole('img', { name: 'QR Elira Berisha' }).waitFor();
await shot('student-qr');

// 3. Scan it with the sandbox scanner.
await page.getByRole('link', { name: 'Prezenca në kampus' }).click();
await page.getByLabel('Çelësi i pajisjes').fill(deviceKey);
await page.getByLabel('Kodi i kartës ose QR').fill(qrValue);
await page.getByRole('button', { name: 'Dërgo skanimin' }).click();
await page.getByRole('status').getByText('accepted (entry)').waitFor();
await page.getByRole('button', { name: 'Provo përsëri' }).first().click();
await page.getByText('Në kampus: 1').waitFor();

// 4. Manual entry for Dren (forgot his card), then void it as a mistake.
const manual = page.locator('section').filter({ hasText: 'Regjistrim manual' });
await manual.getByLabel('Studentët').selectOption({ label: 'Berisha Dren (SCA-00002)' });
await manual.getByLabel('Shënim').fill('Pa kartë');
await manual.getByRole('button', { name: 'Regjistro' }).click();
await page.getByText('Në kampus: 2').waitFor();
const drenRow = page.locator('li').filter({ hasText: 'Dren Berisha' }).first();
await drenRow.getByRole('button', { name: 'Anulo (gabim)' }).click();
await drenRow.getByLabel('Arsyeja e anulimit').fill('Regjistruar gabimisht');
await drenRow.getByRole('button', { name: 'Anulo (gabim)' }).last().click();
await page.getByText('Në kampus: 1').waitFor();
await page.getByText('E anuluar: Regjistruar gabimisht').waitFor();
await shot('campus-presence');
await browser.close();
