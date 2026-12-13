/**
 * Browser check for requirement 34: a visitor sends the public inquiry form, the manager finds the lead
 * on the pipeline, logs a call, books a visit, enrolls the lead as a student and reads the acquisition report.
 * Run after `pnpm db:reset` (seeds the demo pipeline and ad spend).
 *
 *   node scripts/e2e-admissions.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/admissions';
mkdirSync(OUT, { recursive: true });

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

// 1. Visitor on the school website.
await page.goto(`${WEB}/inquiry?k=scantech-demo-inquiry-form-2026&utm_campaign=Python%20vjesht%C3%AB`);
const form = page.getByRole('form', { name: 'Na shkruani' });
await form.getByLabel('Emri', { exact: true }).fill('Blerim');
await form.getByLabel('Mbiemri').fill('Zeqiri');
await form.getByLabel('Telefoni', { exact: true }).fill('049 555 321');
await form.getByLabel('Mesazhi', { exact: true }).fill('Djali im 14 vjeç dëshiron të mësojë programim.');
await form.getByLabel(/Pajtohem/).check();
await shot('public-inquiry-form');
await form.getByRole('button', { name: 'Dërgo' }).click();
await page.getByRole('status').getByText('Faleminderit').waitFor();
await shot('public-inquiry-sent');

// 2. Manager works the pipeline.
await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('manager@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.goto(`${WEB}/app/admissions`);
const newCol = page.getByRole('region', { name: 'I ri' });
await newCol.getByText('Blerim Zeqiri').waitFor();
await page.getByRole('region', { name: 'Takim' }).getByText('Era Morina').waitFor();
await shot('pipeline-board');

await newCol.getByText('Blerim Zeqiri').click();
await page.getByText('Djali im 14 vjeç').waitFor();
const log = page.getByRole('form', { name: 'Shto kontakt ose shënim' });
await log.getByLabel('Mesazhi', { exact: true }).fill('Foli me babain; vjen të shtunën për vizitë.');
await log.getByRole('button', { name: 'Shto' }).click();
await page.getByRole('region', { name: 'I kontaktuar' }).getByText('Blerim Zeqiri').waitFor();
const task = page.getByRole('form', { name: 'Shto kujtesë ose takim' });
await task.getByLabel('Shto kujtesë ose takim').selectOption('appointment');
await task.getByLabel('Përshkrimi').fill('Vizitë në kampus me babain');
const d = new Date(Date.now() + 2 * 86400000);
await task.getByLabel('Afati').fill(`${d.toISOString().slice(0, 10)}T11:00`);
await task.getByRole('button', { name: 'Shto' }).click();
await page.getByRole('region', { name: 'Takim' }).getByText('Blerim Zeqiri').waitFor();
await shot('lead-detail-followup');

// 3. The administrator (who may create students) enrolls the lead without typing the details again.
await page.evaluate(() => localStorage.clear());
await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('admin@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.goto(`${WEB}/app/admissions`);
await page.getByRole('region', { name: 'Takim' }).getByText('Blerim Zeqiri').click();
const conv = page.getByRole('form', { name: 'Regjistroje si student' });
await conv.getByLabel('Data e lindjes').fill('2012-03-14');
const groupSel = conv.getByLabel('Grupi (opsional)');
await groupSel.selectOption(await groupSel.locator('option', { hasText: 'Python Fillestar A' }).getAttribute('value'));
await conv.getByRole('button', { name: 'Regjistroje si student' }).click();
await page.getByText('U regjistrua si student ·').waitFor();
await shot('lead-converted');

// 4. Acquisition report.
await page.getByRole('tab', { name: 'Raporti' }).click();
const fb = page.locator('tr').filter({ hasText: 'Facebook' }).filter({ hasText: 'Python vjeshtë' });
await fb.waitFor();
await page.locator('tr').filter({ hasText: 'Formulari web' }).filter({ hasText: 'Python vjeshtë' }).waitFor();
await shot('acquisition-report');
await page.getByRole('tab', { name: 'Kanalet dhe kostot' }).click();
await page.getByText('fb-page-scantech').waitFor();
await shot('channels-and-costs');
await browser.close();
console.log('e2e-admissions: all steps passed');
