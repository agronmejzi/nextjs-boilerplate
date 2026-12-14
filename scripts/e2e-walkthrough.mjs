/**
 * Browser walkthrough of the first delivery workflow through the real web UI.
 * Prereqs: API on :4000 and web on :3000 against a freshly reset dev database
 * (pnpm db:reset). Uses Playwright with the installed Chrome.
 *
 *   node scripts/e2e-walkthrough.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/walkthrough';
mkdirSync(OUT, { recursive: true });
const PASSWORD = 'Demo1234!';
const TZ = 'Europe/Belgrade';

// Local "now" in the campus time zone.
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
  .formatToParts(new Date()).map((p) => [p.type, p.value]));
const today = `${parts.year}-${parts.month}-${parts.day}`;
const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
const hour = Number(parts.hour);
if (hour > 20) throw new Error('Run before 21:00 local time so the class fits in today');
const start = `${String(hour).padStart(2, '0')}:00`;
const end = `${String(hour + 3).padStart(2, '0')}:00`;

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

async function login(email) {
  await page.goto(`${WEB}/login`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Fjalëkalimi').fill(PASSWORD);
  await page.getByRole('button', { name: 'Hyr', exact: true }).click();
  await page.waitForURL(/\/app\//);
}

// 1. Administrator: student, guardian, verification, enrollment.
await login('admin@scantech.test');
await page.goto(`${WEB}/app/students`);
await page.getByText('Student i ri', { exact: true }).click(); // registration panel (UI redesign)
await page.getByLabel('Emri', { exact: true }).fill('Arta');
await page.getByLabel('Mbiemri').fill('Krasniqi');
await page.getByLabel('Data e lindjes').fill('2010-05-14');
await page.getByRole('button', { name: 'Ruaj' }).click();
await page.getByRole('status').getByRole('link').waitFor();
await shot('admin-student-created');
await page.getByRole('status').getByRole('link').click();
await page.waitForURL(/\/app\/students\/.+/);
await page.getByLabel('Emri i plotë').fill('Merita Berisha');
await page.locator('form').filter({ hasText: 'Shto kujdestar' }).getByLabel('Email').fill('guardian@scantech.test');
await page.getByRole('button', { name: 'Shto kujdestar' }).click();
await page.getByText('Në pritje të verifikimit').waitFor();
await shot('admin-guardian-pending');
await page.getByRole('button', { name: 'Verifiko lidhjen' }).click();
await page.getByText('E verifikuar').waitFor();
await page.getByLabel('Grupi').selectOption({ label: /Python Fillestar A/ }).catch(async () => {
  const opt = await page.getByLabel('Grupi').locator('option', { hasText: 'Python Fillestar A' }).getAttribute('value');
  await page.getByLabel('Grupi').selectOption(opt);
});
await page.getByLabel('Data e fillimit').fill(today);
await page.getByRole('button', { name: 'Regjistro në grup' }).click();
await page.getByText('INV-').first().waitFor();
await shot('admin-enrolled-invoice');

// 2. Weekly class with a teacher and a room, previewed before publishing.
await page.goto(`${WEB}/app/schedule`);
await page.getByText('Planifiko orë javore', { exact: true }).click(); // scheduling panel (UI redesign)
await page.getByLabel('Dita e javës').selectOption(String(weekday));
await page.getByLabel('Fillimi').fill(start);
await page.getByLabel('Mbarimi').fill(end);
await page.getByRole('button', { name: 'Shiko paraprakisht' }).click();
await page.getByText('Nuk ka përplasje').waitFor();
await page.getByRole('button', { name: 'Publiko' }).click();
await page.getByText(/data do të krijohen/).first().waitFor();
await shot('admin-schedule-published');

// 3. Teacher: start, confirm attendance, pause, resume, end.
await login('teacher@scantech.test');
await page.goto(`${WEB}/app/teacher`);
await page.getByRole('button', { name: 'Fillo orën' }).click();
await page.getByRole('button', { name: 'Pauzë' }).waitFor();
await page.getByRole('button', { name: 'Konfirmo pjesëmarrjen' }).click();
await page.getByText('✓ I pranishëm').first().waitFor();
await shot('teacher-started-attendance');
await page.getByRole('button', { name: 'Pauzë' }).click();
await page.getByRole('button', { name: 'Vazhdo' }).click();
await page.getByRole('button', { name: 'Përfundo orën' }).click();
await page.getByText('Minuta të paguara').waitFor();
await shot('teacher-ended');

// 4. Guardian: accurate timeline for the selected child.
await login('guardian@scantech.test');
await page.goto(`${WEB}/app/guardian`);
await page.getByRole('tab', { name: 'Arta' }).click();
await page.getByText('Mësimi përfundoi').waitFor();
await shot('guardian-timeline');
await page.goto(`${WEB}/app/inbox`);
await page.getByText('SIMULUAR').first().waitFor();
await shot('guardian-inbox-simulated');

// 5. Manager approves (the short demo class is flagged, so a note is required).
await login('manager@scantech.test');
await page.goto(`${WEB}/app/approvals`);
await page.getByLabel('Shënim shqyrtimi').first().fill('Demo: orë e shkurtër, e kontrolluar');
await page.getByRole('button', { name: 'Mirato', exact: true }).first().click();
await page.locator('td span', { hasText: 'Miratuar' }).first().waitFor();
await shot('manager-approved');

// 6. Finance: amount due, one installment, balance separate from teacher pay.
await login('finance@scantech.test');
await page.goto(`${WEB}/app/finance`);
const card = page.locator('div.rounded-md').filter({ hasText: 'Arta Krasniqi' }).first();
await card.getByLabel('Shuma (EUR)').fill('100');
await card.getByRole('button', { name: 'Regjistro pagesë' }).click();
await card.getByText(/Para në dorë ·/).waitFor();
await shot('finance-installment-recorded');

// 7. English switch.
await page.getByRole('button', { name: 'en', exact: true }).click();
await page.getByText('Student balances').waitFor();
await shot('finance-english');

await browser.close();
console.log(`Screenshots in ${OUT}`);
