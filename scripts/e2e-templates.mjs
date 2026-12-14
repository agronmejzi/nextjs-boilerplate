/**
 * Browser check for requirement 50: the administrator previews templates, switches the school to a primary school
 * (pupils, classes, guardians required), sees the vocabulary in the menu and missing-guardian flags, then returns to
 * the professional academy. Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-templates.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/templates';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };
await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('admin@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);

await page.getByRole('link', { name: 'Lloji i institucionit' }).click();
await page.getByRole('radio', { name: /Akademi profesionale.*Gati.*Aktual/ }).waitFor();
await page.getByRole('radio', { name: /Shkollë fillore/ }).click();
await page.getByRole('heading', { name: 'Shkollë fillore' }).waitFor();
if (await page.getByLabel('Kujdestaria').inputValue() !== 'required') throw new Error('guardianship not required');
await page.getByLabel('Shumës: studentët').fill('Nxënësit');
await shot('primary-preview');
await page.getByRole('button', { name: 'Zbato' }).click();
await page.getByText('U zbatua. Të dhënat ekzistuese nuk ndryshuan.').waitFor();
await page.getByRole('link', { name: 'Nxënësit', exact: true }).click();
await page.getByRole('heading', { name: 'Nxënësit' }).waitFor();
// A new pupil without a guardian is flagged under the "required" rule.
await page.locator('summary').first().click(); // registration panel (UI redesign); its title follows the template wording
await page.getByLabel('Emri', { exact: true }).fill('Era');
await page.getByLabel('Mbiemri', { exact: true }).fill('Demo');
await page.getByLabel('Data e lindjes').fill('2016-04-12');
await page.getByRole('button', { name: 'Ruaj' }).click();
await page.getByRole('status').getByText(/Era Demo/).waitFor();
await page.reload();
await page.getByText('Pa prind/kujdestar').first().waitFor();
await shot('pupils-list');

// Back to the pilot's template.
await page.getByRole('link', { name: 'Lloji i institucionit' }).click();
await page.getByRole('radio', { name: /Akademi profesionale/ }).click();
await page.getByRole('button', { name: 'Zbato' }).click();
await page.getByText('U zbatua. Të dhënat ekzistuese nuk ndryshuan.').waitFor();
await page.getByRole('link', { name: 'Studentët', exact: true }).waitFor();
await browser.close();
console.log('e2e templates: OK');
