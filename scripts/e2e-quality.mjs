/**
 * Browser check for requirement 44: a manager reviews branch trends and DEMO survey results, starts a learner survey,
 * plans an action on an anonymous safety complaint; a student answers the survey and sends a named suggestion; the
 * manager replies and the student sees the reply. Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-quality.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/quality';
mkdirSync(OUT, { recursive: true });
const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);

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
/** The select of a Field whose label text is exactly `text` (wrapping labels also name the select by its value). */
const sel = (scope, text) => scope.locator('label').filter({ has: scope.page().locator(`span:text-is("${text}")`) }).locator('select');
const shot = async (page, name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

// Manager: trends across branches, then the results of the latest DEMO survey.
let page = await login('manager@scantech.test');
await page.goto(`${WEB}/app/quality`);
await page.getByRole('tab', { name: 'Trendet sipas degëve' }).click();
await page.getByText('Kënaqësia (0-100)').waitFor();
await page.getByRole('cell', { name: 'Prizren' }).first().waitFor();
await shot(page, 'trends');
await page.getByRole('tab', { name: 'Anketat' }).click();
await page.getByRole('button', { name: /Kënaqësia e studentëve, dhjetor/ }).click();
await page.getByText('Sipas degës (mesatarja 1-5)').waitFor();
await page.getByText(/NPS/).first().waitFor();
await shot(page, 'survey-results');

// New learner survey for the whole school, open today.
await page.getByRole('button', { name: 'Anketë e re' }).click();
const form = page.locator('form').filter({ hasText: 'Pragu i anonimitetit' }).first();
await form.getByLabel('Titulli').fill('Si po shkon mësimi? (provë)');
await sel(form, 'Lloji').selectOption('custom');
await form.getByRole('button', { name: 'Përdor pyetjet standarde të fundit të kursit' }).click();
await sel(form, 'Lloji i pyetjes').selectOption('choice');
await form.getByLabel('Pyetja').fill('Cili orar ju përshtatet më shumë?');
await form.getByLabel('Opsionet (me presje)').fill('Mëngjes, Pasdite, Mbrëmje');
await form.getByRole('button', { name: 'Shto pyetjen' }).click();
await form.getByText('Pyetjet (8)').waitFor();
await form.getByRole('button', { name: 'Krijo anketën' }).click();
const results = page.locator('section').filter({ hasText: 'Pragu i anonimitetit:' }).first();
await results.getByText(/Ka më pak përgjigje se pragu/).waitFor();

// Anonymous safety complaint: owner, corrective action, status follows.
await page.getByRole('tab', { name: 'Ankesat dhe sugjerimet' }).click();
await page.getByRole('button', { name: 'Dalja emergjente e bllokuar' }).click();
const item = page.locator('section').filter({ hasText: 'Mesazhi është anonim' }).first();
await sel(item, 'Përgjegjësi').first().selectOption({ label: 'Fatmire Kryeziu' });
await item.getByLabel(/Shënim i brendshëm/).fill('Kontrolli i sigurisë në Prizren këtë javë.');
await item.getByRole('button', { name: 'Ruaj' }).click();
await item.getByText('Kontrolli i sigurisë në Prizren këtë javë.').waitFor();
await item.getByLabel('Veprimi').fill('Lirimi i daljes emergjente dhe kontrolli i shenjave');
await sel(item, 'Përgjegjësi').last().selectOption({ label: 'Fatmire Kryeziu' });
await item.getByLabel('Afati').fill(due);
await item.getByRole('button', { name: 'Shto veprim' }).click();
await item.getByText(/T-0000\d\d/).first().waitFor();
await item.getByText('E re → Veprim i planifikuar').waitFor();
await shot(page, 'complaint-action');

// Student: answers the survey and sends a named suggestion.
const student = await login('student@scantech.test');
await student.goto(`${WEB}/app/feedback`);
const survey = student.getByRole('form', { name: 'Si po shkon mësimi? (provë)' });
await survey.waitFor();
const pick = async (legend, value) => survey.locator('fieldset').filter({ hasText: legend }).getByText(String(value), { exact: true }).click();
await pick('Sa i kënaqur jeni me kursin', 5);
await pick('Si e vlerësoni mësimdhënësin', 4);
await pick('Sa qartë u shpjeguan temat', 4);
await pick('Si e vlerësoni sallën', 3);
await pick('Sa gjasa ka', 9);
await survey.locator('fieldset').filter({ hasText: 'Cili orar' }).getByLabel('Pasdite').check();
await survey.getByLabel('Çfarë ju pëlqeu më shumë?').fill('Projektet në grup');
await shot(student, 'student-survey');
await survey.getByRole('button', { name: 'Dërgo përgjigjet' }).click();
await student.getByText('Faleminderit! Përgjigjet tuaja u ruajtën në mënyrë anonime.').waitFor();
await sel(student.locator('form').filter({ hasText: 'Dërgoje në mënyrë anonime' }), 'Lloji').selectOption('suggestion');
await student.getByLabel('Tema').fill('Klub programimi të shtunën');
await student.getByLabel('Përshkrimi').fill('Do të donim një klub programimi të shtunën për projekte personale.');
await student.getByRole('button', { name: 'Dërgo', exact: true }).click();
await student.getByText(/U dërgua. Numri: F-000004/).waitFor();

// Manager replies; the student sees the reply.
await page.reload();
await page.getByRole('tab', { name: 'Ankesat dhe sugjerimet' }).click();
await page.getByRole('button', { name: 'Klub programimi të shtunën' }).click();
const sug = page.locator('section').filter({ hasText: 'Përgjigje për dërguesin' }).first();
await sel(sug, 'Statusi').selectOption('in_review');
await sug.getByLabel('Përgjigje për dërguesin').fill('Ide e mirë! Do ta diskutojmë në mbledhjen e mësuesve të premten.');
await sug.getByRole('button', { name: 'Ruaj' }).click();
await sug.getByText('Ide e mirë!', { exact: false }).first().waitFor();
await student.reload();
await student.getByText('Ide e mirë! Do ta diskutojmë në mbledhjen e mësuesve të premten.').waitFor();
await student.getByText('Në shqyrtim').first().waitFor();
await shot(student, 'student-reply');

await browser.close();
console.log('e2e quality: OK');
