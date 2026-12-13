/**
 * Browser check for requirement 39: an admin issues completion certificates to a group, downloads one, opens its
 * public verification page (no session), revokes another and sees the public page change.
 * Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-certificates.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/certificates';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (p, name) => { n++; await p.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('admin@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.getByRole('link', { name: 'Certifikatat' }).click();
await page.getByRole('tab', { name: 'Lësho' }).click();
const form = page.getByRole('form', { name: 'Lësho' });
const groupValue = await form.getByLabel('Grupi').locator('option', { hasText: 'Python Fillestar A' }).getAttribute('value');
await form.getByLabel('Grupi').selectOption(groupValue);
await form.getByLabel('Orë mësimi').fill('48');
await form.getByRole('button', { name: 'Lësho certifikatat' }).click();
await page.getByText('3 të lëshuara').waitFor();
await page.getByRole('tab', { name: 'Të lëshuara' }).click();
const dren = page.locator('tr').filter({ hasText: 'Dren Berisha' });
await dren.getByText('E vlefshme').waitFor();
await shot(page, 'certificates-issued');

// PDF: download and render the first page to an image.
const [dl] = await Promise.all([page.waitForEvent('download'), dren.getByRole('button', { name: 'Shkarko PDF' }).click()]);
const pdfPath = `${OUT}/certificate.pdf`;
await dl.saveAs(pdfPath);
execSync(`pdftoppm -png -r 80 -singlefile "${pdfPath}" "${OUT}/${String(++n).padStart(2, '0')}-certificate-pdf"`);
console.log('✓ certificate-pdf');

// Public verification in a fresh context (no session).
const verifyUrl = await dren.getByRole('link', { name: 'Verifikimi' }).getAttribute('href');
const pub = await (await browser.newContext({ viewport: { width: 800, height: 700 } })).newPage();
await pub.goto(verifyUrl);
await pub.getByText('✓ Certifikatë e vlefshme').waitFor();
await pub.getByText('Dren B.').waitFor();
await shot(pub, 'certificate-verify-valid');

// Revoke Luan's certificate; its public page says so.
const luan = page.locator('tr').filter({ hasText: 'Luan' });
const luanUrl = await luan.getByRole('link', { name: 'Verifikimi' }).getAttribute('href');
await luan.getByRole('button', { name: 'Revoko' }).click();
await page.getByLabel('Arsyeja e revokimit').fill('Lëshuar gabimisht');
await page.getByRole('button', { name: 'Konfirmo' }).click();
await luan.getByText('E revokuar').waitFor();
await pub.goto(luanUrl);
await pub.getByText('✗ Kjo certifikatë është revokuar').waitFor();
await shot(pub, 'certificate-verify-revoked');
await pub.goto(`${WEB}/verify/${'0'.repeat(32)}${'A'.repeat(22)}`);
await pub.getByText('Kjo lidhje verifikimi nuk njihet').waitFor();
await browser.close();
console.log('e2e-certificates: all steps passed');
