/**
 * Browser check for requirement 45 (career center): the student applies to the DEMO internship with a certificate,
   * the guardian consents, the employer sees only the snapshot and invites to interview, the manager verifies an employer.
 * Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-careers.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/careers';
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
const inp = (scope, label) => scope.locator('label', { has: scope.page().locator(`span:text-is("${label}")`) }).locator('input');

// Student (Elira, 15): CV match, apply to the internship (certificate issued for the demo if she has one).
const student = await login('student@scantech.test');
await student.getByRole('link', { name: 'Karriera ime' }).click();
await student.getByRole('note').getByText(/Punëdhënësit nuk e shohin/).waitFor();
const intern = student.locator('li', { hasText: 'Praktikë verore në Python (DEMO)' });
await intern.getByText('Përputhja 67%').waitFor();
await student.locator('li', { hasText: 'Zhvillues/e junior web (DEMO)' }).getByText(/Nën moshën minimale/).waitFor();
await intern.getByRole('button', { name: 'Apliko' }).click();
await intern.getByText(/prindi juaj ta lejojë/).waitFor();
await intern.locator('textarea').fill('Kam përfunduar Python Fillestar dhe dua të mësoj në një ekip të vërtetë.');
await shot(student, 'student-apply');
await intern.getByRole('button', { name: 'Dërgo aplikimin' }).click();
await intern.getByText('Pret pëlqimin e prindit').first().waitFor();

// Employer before consent: nothing to see.
const employer = await login('employer@scantech.test');
await employer.getByRole('heading', { name: 'Kodi Labs (DEMO)' }).waitFor();
const vac = employer.locator('li', { hasText: 'Praktikë verore në Python (DEMO)' });
await vac.getByRole('button', { name: /Aplikimet \(0\)/ }).waitFor();

// Guardian consents.
const guardian = await login('guardian@scantech.test');
await guardian.getByRole('link', { name: 'Pëlqime për punë' }).click();
await guardian.getByText('Elira Berisha · Praktikë verore në Python (DEMO)').waitFor();
await shot(guardian, 'guardian-consent');
await guardian.getByRole('button', { name: 'Lejo aplikimin' }).click();
await guardian.getByText('Asnjë kërkesë për pëlqim.').waitFor();

// Employer now sees the snapshot only, and invites to interview.
await employer.reload();
await vac.getByRole('button', { name: /Aplikimet \(1\)/ }).click();
const card = employer.getByRole('region', { name: 'Elira Berisha' });
await card.getByText('I mitur, me pëlqim të prindit').waitFor();
await card.getByRole('button', { name: 'Fto në intervistë' }).click();
await card.getByText('Intervistë').first().waitFor();
await shot(employer, 'employer-applications');

// Manager verifies the pending employer and sees the placement report.
const manager = await login('manager@scantech.test');
await manager.getByRole('link', { name: 'Karriera', exact: true }).click();
const pending = manager.locator('li', { hasText: 'Dizajn Studio (DEMO)' });
await inp(pending, 'Si u verifikua').fill('ARBK: biznes aktiv, kontrolluar sot (DEMO)');
await pending.getByRole('button', { name: 'Verifiko' }).click();
await pending.getByText('I verifikuar').waitFor();
await shot(manager, 'manager-employers');
await manager.getByRole('tab', { name: 'Raporti i punësimit' }).click();
await manager.getByText('Punëdhënës të verifikuar').waitFor();
await shot(manager, 'manager-report');

await browser.close();
console.log('e2e-careers passed');
