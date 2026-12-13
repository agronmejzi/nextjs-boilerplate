/**
 * Browser check for requirement 43: a manager sees the task board, creates a weekly recurring task with a checklist
 * for a teacher, comments and attaches a file, uses the list view, objectives and the weekly report; the teacher then
 * ticks the checklist and completes the task, which creates the next one. Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-tasks.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/tasks';
mkdirSync(OUT, { recursive: true });
const due = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
// A 1x1 PNG to attach.
const png = '/tmp/e2e-plan.png';
writeFileSync(png, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex'));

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

// Manager: the board shows every column and the DEMO tasks, overdue ones flagged.
let page = await login('manager@scantech.test');
await page.goto(`${WEB}/app/tasks`);
await page.getByRole('region', { name: 'Në punë' }).getByText('Përditëso planin e kursit Python').waitFor();
await page.getByRole('region', { name: 'E bllokuar' }).getByText('Porosit materiale për laboratorin').waitFor();
await shot(page, 'board');

// New weekly recurring task with a checklist for Arben.
await page.getByRole('button', { name: 'Detyrë e re' }).click();
const form = page.locator('form').filter({ hasText: 'Lista e hapave' }).first();
await form.getByLabel('Detyra', { exact: true }).fill('Kontrollo pajisjet në Sallën 1');
await form.getByLabel('Përgjegjësi').selectOption({ label: 'Arben Krasniqi' });
await form.getByLabel('Prioriteti').selectOption('high');
await form.getByLabel('Afati').fill(due);
await form.getByLabel('Objektivi').selectOption({ label: 'Gati për semestrin e ri' });
await form.getByLabel('Përsëritja').selectOption('weekly');
for (const step of ['Projektori', 'Laptopët', 'Kabllot HDMI']) {
  await form.getByLabel('Hap i ri').fill(step);
  await form.getByRole('button', { name: 'Shto', exact: true }).click();
}
await form.getByRole('button', { name: 'Ruaj' }).click();
const detail = page.locator('section').filter({ hasText: 'Aktiviteti dhe komentet' }).first();
await detail.getByText('T-000008').waitFor();
await detail.getByText('Kontrollo pajisjet në Sallën 1').first().waitFor();
await detail.getByLabel('Shkruaj një koment').fill('Ju lutem raportoni çdo defekt te Asetet.');
await detail.getByRole('button', { name: 'Dërgo' }).click();
await detail.getByText('Ju lutem raportoni çdo defekt te Asetet.').waitFor();
await detail.getByLabel(/Bashkëngjit skedar/).setInputFiles(png);
await detail.getByRole('button', { name: 'e2e-plan.png' }).waitFor();
await shot(page, 'task-detail');

// List view, objectives and this week's report.
await page.getByRole('button', { name: 'Lista', exact: true }).click();
await page.getByRole('cell', { name: 'T-000008' }).waitFor();
await shot(page, 'list');
await page.getByRole('tab', { name: 'Objektivat' }).click();
await page.getByText('Gati për semestrin e ri').waitFor();
await shot(page, 'objectives');
await page.getByRole('tab', { name: 'Raportet javore' }).click();
await page.getByText('Sipas personit').waitFor();
await shot(page, 'weekly-report');

// Teacher: sees only their own tasks, ticks the checklist and completes the recurring task.
page = await login('teacher@scantech.test');
await page.goto(`${WEB}/app/tasks`);
await page.getByText('Kontrollo pajisjet në Sallën 1').first().waitFor();
if (await page.getByText('Porosit materiale për laboratorin').count()) throw new Error('teacher sees a task that is not theirs');
await page.getByRole('button', { name: 'Kontrollo pajisjet në Sallën 1' }).click();
const mine = page.locator('section').filter({ hasText: 'Aktiviteti dhe komentet' }).first();
await mine.getByText('T-000008').waitFor();
for (const step of ['Projektori', 'Laptopët', 'Kabllot HDMI']) {
  const box = mine.getByRole('checkbox', { name: step });
  await box.click();
  await page.waitForFunction((el) => el.checked, await box.elementHandle());
}
await mine.getByText('100%').first().waitFor();
await mine.getByLabel('Statusi').selectOption('done');
await mine.getByText('U krijua detyra e radhës: T-000009').waitFor();
await page.getByRole('region', { name: 'Për t’u bërë' }).getByText('Kontrollo pajisjet në Sallën 1').waitFor();
await shot(page, 'teacher-completed');

await browser.close();
console.log('e2e tasks: OK');
