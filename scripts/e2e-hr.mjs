/**
 * Browser check for leave and substitution (requirements 26-28, scenarios C and D) after `pnpm db:reset`:
 * Vesa's classes are scheduled for the week after next, she asks for that week off, the manager sees the
 * affected classes and approves, asks Arben to cover a class, Arben accepts on his Today page, and the
 * administrator sees the balance and the staff record.
 *
 *   node scripts/e2e-hr.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = process.argv[2] ?? '/tmp/hr';
mkdirSync(OUT, { recursive: true });

// Monday of the week after next, and its Friday.
const d = new Date();
d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7) + 7);
const MONDAY = d.toISOString().slice(0, 10);
d.setUTCDate(d.getUTCDate() + 4);
const FRIDAY = d.toISOString().slice(0, 10);
// DEF-15: a week across the new year is one request stored as one part per year, each charged to its own year.
const SPLIT = MONDAY.slice(0, 4) !== FRIDAY.slice(0, 4);
const daysThisYear = SPLIT ? Math.round((Date.parse(`${FRIDAY.slice(0, 4)}-01-01`) - Date.parse(MONDAY)) / 86_400_000) : 5;

// Schedule Vesa's classes for that week through the API (the schedule screens are checked by the walkthrough).
const call = async (token, method, path, body) => {
  const res = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${JSON.stringify(json)}`);
  return json;
};
const admin = (await call(null, 'POST', '/v1/auth/login', { email: 'admin@scantech.test', password: 'Demo1234!' })).token;
const catalog = await call(admin, 'GET', '/v1/catalog');
const vesa = catalog.teachers.find((t) => t.displayName === 'Vesa Bytyqi').id;
const python = catalog.groups.find((g) => g.name === 'Python Fillestar A').id;
const web = catalog.groups.find((g) => g.name === 'Web Frontend B').id;
const room = catalog.rooms.find((r) => r.name === 'Salla 2').id;
for (const [groupId, weekday, start, end] of [[python, 1, '10:00', '11:30'], [web, 2, '10:00', '11:30'], [python, 3, '10:00', '11:30']]) {
  await call(admin, 'POST', '/v1/schedule/series', { groupId, teacherId: vesa, roomId: room, weekday, startTime: start, endTime: end, plannedBreakMinutes: 0, effectiveFrom: MONDAY, effectiveTo: FRIDAY });
}
console.log('✓ scheduled', MONDAY, FRIDAY);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1360, height: 1000 } });
const page = await context.newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };
async function login(email) {
  await page.goto(`${WEB}/login`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
  await page.getByRole('button', { name: 'Hyr', exact: true }).click();
  await page.waitForURL(/\/app\//);
}

// 1. Vesa asks for the week off.
await login('teacher2@scantech.test');
await page.getByRole('link', { name: 'Lejet' }).click();
await page.getByText('Pushim vjetor').first().waitFor();
await page.getByLabel('Lloji').selectOption({ label: 'Pushim vjetor' });
await page.getByLabel('Nga data').fill(MONDAY);
await page.getByLabel('Deri më').fill(FRIDAY);
await page.getByLabel('Arsyeja').fill('Dasma e vëllait jashtë vendit');
await page.getByRole('button', { name: 'Dërgo kërkesën' }).click();
await page.getByText(SPLIT ? /Kërkesa LV-\d+, LV-\d+ u dërgua \(5 ditë pune\)/ : /Kërkesa LV-\d+ u dërgua \(5 ditë pune\)/).waitFor();
await page.getByText(/Pas kërkesave në pritje/).first().waitFor();
await shot('teacher-leave-requested');

// 2. The manager sees the classes it affects and approves.
await login('manager@scantech.test');
await page.getByRole('link', { name: 'Lejet' }).click();
await page.getByRole('tab', { name: SPLIT ? /Për të vendosur \(2\)/ : /Për të vendosur \(1\)/ }).click();
// Vesa's three classes are Monday to Wednesday, so they all fall in the first part when the week is split.
await page.getByText('3 orë mësimi në 2 grupe preken.').waitFor();
await shot('manager-leave-impact');
for (let i = 0; i < (SPLIT ? 2 : 1); i++) {
  const before = await page.getByRole('button', { name: 'Mirato', exact: true }).count();
  await page.getByRole('button', { name: 'Mirato', exact: true }).first().click();
  await page.waitForFunction((n) => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Mirato').length < n, before);
}
await page.getByText('Nuk ka kërkesa që presin vendimin tuaj.').waitFor();

// 3. The manager asks Arben to cover the Monday class.
await page.getByRole('link', { name: 'Zëvendësimet' }).click();
await page.getByRole('cell', { name: 'Web Frontend B' }).waitFor();
await page.getByRole('row', { name: /Python Fillestar A/ }).first().getByRole('button', { name: 'Gjej zëvendësues' }).click();
await page.getByText('I kualifikuar').first().waitFor();
await page.getByRole('button', { name: 'Kërko' }).first().click();
await page.locator('td').getByText('Në pritje të pranimit').first().waitFor();
await shot('manager-substitutions');

// 4. Arben accepts on his Today page.
await login('teacher@scantech.test');
await page.goto(`${WEB}/app/teacher`);
await page.getByText('Ju kërkohet të zëvendësoni').waitFor();
await shot('teacher-substitution-offer');
await page.getByRole('button', { name: 'Pranoj' }).click();
await page.locator('li').getByText('I konfirmuar').waitFor();

// 5. The administrator sees Vesa's balance and record.
await login('admin@scantech.test');
await page.getByRole('link', { name: 'Stafi' }).click();
await page.getByRole('row', { name: /Vesa Bytyqi/ }).getByRole('button', { name: 'Detajet' }).click();
await page.getByText('Bilanci i lejeve').waitFor();
// 20 days of entitlement plus 3 carried over, minus the days of this year (6 h a day for Vesa).
const left = 23 - daysThisYear;
await page.getByRole('cell', { name: new RegExp(`${left * 6},00 h · ${left} ditë`) }).waitFor();
await shot('admin-staff-balance');

await browser.close();
