/**
 * Browser check for requirement 49: a school administrator sees the pilot subscription and sends a change request;
 * the platform owner (with two-factor sign-in) reviews the illustrative catalog, approves one price with the typed
 * confirmation, declines the pilot's request and applies the second school's upgrade (prorated, illustrative).
 * Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-billing.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/billing';
mkdirSync(OUT, { recursive: true });

// Synthetic demo TOTP secret of owner@platform.test (seed.ts). Never a real secret.
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
function totp(secret, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
let n = 0;
async function login(email, mfa = false) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
  await page.getByRole('button', { name: 'Hyr', exact: true }).click();
  if (mfa) {
    await page.getByLabel('Kodi 6-shifror nga aplikacioni i autentifikimit').fill(totp(SECRET));
    await page.getByRole('button', { name: 'Verifiko' }).click();
  }
  await page.waitForURL(/\/app\//);
  return page;
}
const shot = async (page, name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };
const sel = (scope, label) => scope.locator('label', { has: scope.locator(`span:text-is("${label}")`) }).locator('select');

// School administrator: pilot subscription, modules, usage; request Business.
const admin = await login('admin@scantech.test');
await admin.getByRole('link', { name: 'Abonimi', exact: true }).click();
await admin.getByText('Shkolla pilot: të gjitha modulet e zgjedhura janë aktive dhe nuk lëshohen fatura.').waitFor();
await admin.getByText('Studentë aktivë').waitFor();
await sel(admin, 'Paketa').selectOption('business');
await admin.getByLabel('Shënim').fill('Provë: a mund të kalojmë në Business?');
await admin.getByRole('button', { name: 'Dërgo kërkesën' }).click();
await admin.getByText('Kërkesa u dërgua.').waitFor();
await shot(admin, 'school-subscription');

// Platform owner: catalog is illustrative; approving needs the typed confirmation.
const owner = await login('owner@platform.test', true);
await owner.goto(`${WEB}/app/platform/billing`);
await owner.getByRole('heading', { name: 'Katalogu' }).waitFor();
const approveStarter = owner.getByRole('row', { name: /Starter/ }).getByRole('button', { name: 'Mirato çmimin' });
if (!(await approveStarter.isDisabled())) throw new Error('approve enabled without confirmation');
await owner.getByLabel(/Konfirmimi: shkruani APPROVE PRICING/).fill('APPROVE PRICING');
await approveStarter.click();
await owner.getByRole('row', { name: /Starter/ }).getByText('I miratuar').waitFor();
await shot(owner, 'owner-catalog');

// Decline the pilot's request with a reason.
await owner.getByRole('row', { name: /Scantech Academy/ }).getByRole('button', { name: 'Menaxho' }).click();
const scantech = owner.getByRole('region', { name: 'Scantech Academy' });
await scantech.getByLabel('Arsyeja').fill('Pilot: paketa mbetet Enterprise deri në fund të pilotit.');
await scantech.getByRole('button', { name: 'Refuzo' }).click();
await scantech.getByText('E refuzuar').waitFor();

// Second school: active Professional with illustrative invoices; apply its request for Business now (prorated).
await owner.getByRole('row', { name: /Akademia Demo Dy/ }).getByRole('button', { name: 'Menaxho' }).click();
const two = owner.getByRole('region', { name: 'Akademia Demo Dy' });
await two.getByText('SUB-ADD-00002').waitFor();
await two.getByRole('button', { name: 'Zbato kërkesën' }).click();
await two.getByText('Ndryshimi u zbatua.').waitFor();
await two.getByText(/Upgrade to Business/).waitFor();
await shot(owner, 'owner-school-detail');

// The administrator sees the declined request.
await admin.reload();
await admin.getByText('Pilot: paketa mbetet Enterprise deri në fund të pilotit.').waitFor();
await browser.close();
console.log('e2e billing: OK');
