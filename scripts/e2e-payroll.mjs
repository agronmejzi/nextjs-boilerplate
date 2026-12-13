/**
 * Browser check for teacher pay (requirements 20-22) on the demo history that `pnpm db:reset`
 * seeds for last month: the manager bulk-approves the pending record, the teacher sees the month
 * and asks for a correction, finance locks the month, records a payment, downloads the PDF and
 * Excel exports and answers the request; the teacher then sees the locked, paid statement.
 * Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-payroll.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/payroll';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1360, height: 1000 }, acceptDownloads: true });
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
const now = new Date();
const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const MONTH = last.toISOString().slice(0, 7);
const SQ = ['janar', 'shkurt', 'mars', 'prill', 'maj', 'qershor', 'korrik', 'gusht', 'shtator', 'tetor', 'nëntor', 'dhjetor'];
const MONTH_LABEL = `${SQ[last.getUTCMonth()]} ${last.getUTCFullYear()}`;

// 1. Manager approves last month's pending record in bulk.
await login('manager@scantech.test');
await page.getByRole('link', { name: 'Miratimet' }).click();
await page.getByLabel('Muaji').fill(MONTH);
await page.getByLabel('Statusi').selectOption('pending');
await page.getByRole('cell', { name: 'Vesa Bytyqi' }).first().waitFor();
await page.getByLabel(/Zgjidh të gjitha të hapurat/).check();
await page.getByRole('button', { name: /Mirato të zgjedhurat/ }).click();
await page.getByText(/U miratuan 1; u anashkaluan 0/).waitFor();
await shot('bulk-approved');

// 2. The teacher sees the month and asks for a correction.
await login('teacher2@scantech.test');
await page.goto(`${WEB}/app/my-pay`);
await page.getByLabel('Viti').selectOption(String(last.getUTCFullYear()));
await page.getByRole('row', { name: new RegExp(MONTH_LABEL) }).getByRole('button', { name: 'Detajet' }).click();
await page.getByRole('heading', { name: 'Orët e miratuara' }).waitFor();
await page.getByLabel('Cila orë?').selectOption({ index: 1 });
await page.getByLabel('Çfarë nuk është në rregull?').fill('Ora zgjati 15 minuta më shumë për provimin përfundimtar.');
await page.getByRole('button', { name: 'Dërgo kërkesën' }).click();
await page.getByText('Kërkesa u dërgua.').waitFor();
await shot('teacher-month-and-request');

// 3. Finance locks the month, pays Vesa, downloads the exports and answers the request.
await login('finance@scantech.test');
await page.getByRole('link', { name: 'Pagat e mësuesve' }).click();
await page.getByRole('cell', { name: 'Vesa Bytyqi' }).first().waitFor();
await page.getByRole('button', { name: 'Mbyll muajin' }).click();
await page.getByText(/Mbyllur nga Arta Shala/).waitFor();
await page.getByRole('row', { name: /Vesa Bytyqi/ }).getByRole('button', { name: 'Detajet' }).click();
await page.getByLabel(/Mbajtur \(tatime/).fill('10,00');
await page.getByRole('button', { name: 'Regjistro pagesën' }).last().click();
await page.getByText(/Transfertë bankare/).waitFor();
const pdf = page.waitForEvent('download');
await page.getByRole('button', { name: 'Shkarko PDF' }).click();
console.log('✓ pdf', await (await pdf).suggestedFilename());
const xlsx = page.waitForEvent('download');
await page.getByRole('button', { name: 'Shkarko Excel' }).click();
console.log('✓ excel', await (await xlsx).suggestedFilename());
await page.getByLabel('Përgjigja').fill('U shtuan 15 minuta si rregullim në muajin e hapur.');
await page.getByRole('button', { name: 'Zgjidh', exact: true }).click();
await page.getByText('Kërkesa për korrigjim të hapura (0)').waitFor();
await shot('finance-locked-paid');

// 4. The teacher sees a locked, paid statement and the answer.
await login('teacher2@scantech.test');
await page.goto(`${WEB}/app/my-pay`);
await page.getByLabel('Viti').selectOption(String(last.getUTCFullYear()));
await page.getByRole('row', { name: new RegExp(MONTH_LABEL) }).getByText('I mbyllur').waitFor();
await page.getByText('E zgjidhur').waitFor();
await shot('teacher-locked-paid');

await browser.close();
