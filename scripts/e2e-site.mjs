/**
 * Browser check for requirement 47 (website builder): the manager edits the draft, previews, publishes; the public
   * site shows the change, live courses and the contact form; pricing hides unapproved prices; demo request.
 * Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-site.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/site';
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
const inp = (scope, label) => scope.locator('label', { has: (scope.page ? scope.page() : scope).locator(`span:text-is("${label}")`) }).locator('input');
const anon = async () => (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();

// Manager: change the tagline, save, preview the draft, publish.
const manager = await login('manager@scantech.test');
await manager.getByRole('link', { name: 'Faqja e shkollës' }).click();
await manager.getByText('Publikuar, versioni 1', { exact: false }).waitFor();
await inp(manager, 'Mesazhi kryesor (SQ)').fill('Mëso programim në Prishtinë (DEMO)');
await manager.getByRole('button', { name: 'Ruaj draftin' }).click();
await manager.getByText('Drafti u ruajt.').waitFor();
await manager.getByText('Ka ndryshime të papublikuara').waitFor();
await shot(manager, 'editor');

const preview = await manager.context().newPage();
await preview.goto(`${WEB}/app/site/preview`);
await preview.getByRole('note').getByText(/PARAPAMJE/).waitFor();
await preview.getByRole('heading', { name: 'Mëso programim në Prishtinë (DEMO)' }).waitFor();
await shot(preview, 'preview');

// Public still shows version 1 until publishing.
const visitor = await anon();
await visitor.goto(`${WEB}/s/scantech`);
await visitor.getByRole('heading', { name: 'Mirë se vini në Scantech Academy' }).waitFor();
await manager.getByRole('button', { name: 'Publiko' }).click();
await manager.getByText('Faqja u publikua.').waitFor();
await visitor.reload();
await visitor.getByRole('heading', { name: 'Mëso programim në Prishtinë (DEMO)' }).waitFor();
await visitor.getByRole('heading', { name: 'Kurset dhe tarifat' }).waitFor();
await shot(visitor, 'public-home');

// English version and the contact form feeding admissions.
await visitor.goto(`${WEB}/s/scantech/kontakt?lang=en`);
await visitor.getByRole('heading', { name: 'Contact us' }).waitFor();
await visitor.getByLabel('Name').fill('Vizitor DEMO');
await visitor.getByLabel('Email').fill('vizitor@example.test');
await visitor.getByLabel(/I agree/).check();
await visitor.getByRole('button', { name: 'Send' }).click();
await visitor.getByRole('status').getByText(/Thank you/).waitFor();
await shot(visitor, 'public-contact-en');

// SaaS pages: pricing without unapproved prices, demo request.
await visitor.goto(`${WEB}/pricing`);
await visitor.getByRole('note').getByText(/Çmimet nuk janë publikuar/).waitFor();
await visitor.getByText('Çmimi sipas ofertës').first().waitFor();
await shot(visitor, 'pricing');
await visitor.goto(`${WEB}/demo?plan=professional`);
await visitor.getByLabel('Emri i shkollës').fill('Shkolla DEMO e Re');
await visitor.getByLabel('Emri juaj').fill('Drita Demo');
await visitor.getByLabel('Email').fill('drita@example.test');
await visitor.getByLabel(/Pajtohem/).check();
await visitor.getByRole('button', { name: 'Dërgo' }).click();
await visitor.getByRole('status').getByText(/Faleminderit/).waitFor();

await browser.close();
console.log('e2e-site passed');
