/**
 * Browser check for requirement 41 (sandbox wallet): the guardian sees the DEMO balance, tops up and sets limits;
  * finance charges at the till, is refused by a blocked category, refunds and checks reconciliation.
 * Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-wallet.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/wallet';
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
const sel = (scope, label) => scope.locator('label', { has: scope.page().locator(`span:text-is("${label}")`) }).locator('select');
const inp = (scope, label) => scope.locator('label', { has: scope.page().locator(`span:text-is("${label}")`) }).locator('input');
const card = (page, heading) => page.locator('section', { has: page.getByRole('heading', { name: heading, exact: true }) });

// Guardian: Elira's DEMO balance (20.00 - 3.50 - 1.80 + 1.00), then a simulated top-up and limits for Dren.
const guardian = await login('guardian@scantech.test');
await guardian.getByRole('link', { name: 'Portofoli i fëmijës' }).click();
await guardian.getByRole('note').getByText(/SIMULIM/).waitFor();
const elira = card(guardian, 'Elira Berisha');
await elira.getByText('15,70 €').first().waitFor();
const dren = card(guardian, 'Dren Berisha');
await inp(dren, 'Shuma e rimbushjes (€)').fill('10');
await dren.getByRole('button', { name: 'Rimbush (simulim)' }).click();
await dren.getByRole('status').getByText('Rimbushja simuluese u konfirmua.').waitFor();
await dren.getByText('10,00 €').first().waitFor();
await dren.getByRole('button', { name: 'Kufijtë e shpenzimit' }).click();
await inp(dren, 'Kufiri ditor (€)').fill('6');
await dren.locator('label', { hasText: 'Blloko' }).nth(2).locator('input').check(); // excursions
await dren.getByRole('button', { name: 'Ruaj kufijtë' }).click();
await dren.getByText('U ruajt.').waitFor();
await shot(guardian, 'guardian');

// Finance: till charge for Dren, a blocked excursion, then a refund on Elira's lunch and the day's reconciliation.
const finance = await login('finance@scantech.test');
await finance.getByRole('link', { name: 'Portofoli', exact: true }).click();
const pos = card(finance, 'Arka');
await sel(pos, 'Studenti').selectOption({ label: 'Dren Berisha' });
await inp(pos, 'Shuma (€)').fill('3,50');
await pos.getByRole('button', { name: 'Paguaj nga portofoli' }).click();
await pos.getByRole('status').getByText(/U pagua\. Bilanci i mbetur: 6\.50/).waitFor();
await sel(pos, 'Kategoria').selectOption('excursion');
await inp(pos, 'Shuma (€)').fill('2');
await pos.getByRole('button', { name: 'Paguaj nga portofoli' }).click();
await pos.getByRole('alert').getByText('Prindi e ka bllokuar këtë kategori.').waitFor();
await shot(finance, 'finance-pos');

const balances = card(finance, 'Bilancet');
await balances.getByRole('row', { name: /Elira Berisha/ }).getByRole('button', { name: 'Hap' }).click();
const ew = card(finance, 'Elira Berisha');
await ew.getByRole('button', { name: 'Kthe' }).first().click();
await inp(ew, 'Shuma (€)').fill('1');
await inp(ew, 'Arsyeja').fill('Produkt i papërshtatshëm (DEMO)');
await ew.getByRole('button', { name: 'Konfirmo kthimin' }).click();
await ew.getByText('16,70 €').first().waitFor();
const rec = card(finance, 'Rakordimi ditor');
await rec.getByText('Përputhet').waitFor();
await shot(finance, 'finance-refund-reconciliation');

await browser.close();
console.log('e2e-wallet passed');
