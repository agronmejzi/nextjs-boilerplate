/**
 * Browser check for requirement 37: a manager proposes cohorts for the 47 seeded Python applicants (three rooms of
 * 16 -> 16, 16, 15), sends one applicant back to the waitlist, and an administrator approves the proposal.
 * Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-groups.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/groups';
mkdirSync(OUT, { recursive: true });
const start = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
let n = 0;
const login = async (email) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
  await page.getByRole('button', { name: 'Hyr', exact: true }).click();
  await page.waitForURL(/\/app\//);
  return page;
};
const shot = async (page, name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

const manager = await login('manager@scantech.test');
await manager.getByRole('link', { name: 'Formimi i grupeve' }).click();
await manager.getByText('49 aplikantë presin për këtë program.').waitFor();
const form = manager.getByRole('form', { name: 'Propozo grupet' });
await form.getByLabel('Kapaciteti i grupit').fill('16');
await form.getByLabel('Sa grupe mund të hapen').fill('3');
await form.getByLabel('Data e fillimit').fill(start);
await form.getByLabel('Emri i grupeve').fill('Python Pranverë');
await form.getByRole('button', { name: 'Shto orar' }).click();
await form.getByRole('button', { name: 'Propozo grupet' }).click();
const cohort = (name) => manager.getByRole('region', { name });
await cohort('Python Pranverë A').getByText('16 / 16').waitFor();
await cohort('Python Pranverë B').getByText('16 / 16').waitFor();
await cohort('Python Pranverë C').getByText('15 / 16').waitFor();
await manager.getByText('shumë pak për një grup').first().waitFor();
await manager.getByText('Miratimi kërkon administratorin e shkollës.').waitFor();
await shot(manager, 'groups-proposal');

// Staff edit: send the first member of cohort C back to the waitlist.
await cohort('Python Pranverë C').getByRole('combobox').first().selectOption('w');
await cohort('Python Pranverë C').getByText('14 / 16').waitFor();
await manager.getByText('lënë nga stafi').waitFor();

const admin = await login('admin@scantech.test');
await admin.goto(`${WEB}/app/group-formation`);
await admin.getByRole('button', { name: /Python.*\/ 16|16 \/ 16 \/ 14/ }).first().click();
await admin.getByRole('button', { name: 'Mirato dhe krijo grupet' }).click();
await admin.getByText('3 grupe u krijuan, 0 studentë u regjistruan').waitFor();
await admin.getByText('Grupi u krijua.').first().waitFor();
await shot(admin, 'groups-approved');
await admin.goto(`${WEB}/app/schedule-generator`);
// The generator is a five-step page; the groups list is step 02.
await admin.getByRole('navigation', { name: 'Hapat e gjeneruesit' }).getByRole('button', { name: /Grupet/ }).click();
await admin.getByText('Python Pranverë A').first().waitFor();
await browser.close();
console.log('e2e-groups: all steps passed');
