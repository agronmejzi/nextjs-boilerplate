/**
 * Browser check for staff attendance, HR dashboard, reminders, self-service and the HR assistant
 * (requirements 29-33) after `pnpm db:reset`. Finance checks in and takes a break, asks HR for an
 * employment letter; the administrator sees the dashboard and attendance, resolves the request and asks
 * the assistant about leave; finance downloads the letter and checks out.
 *
 *   node scripts/e2e-hrops.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = process.argv[2] ?? '/tmp/hrops';
mkdirSync(OUT, { recursive: true });

const call = async (token, method, path, body) => {
  const res = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${JSON.stringify(json)}`);
  return json;
};
// The demo office shift is Monday to Friday 08:00-16:00; for a check at any hour of any day, finance gets
// an eight-hour shift starting now (local time) every day.
const admin = (await call(null, 'POST', '/v1/auth/login', { email: 'admin@scantech.test', password: 'Demo1234!' })).token;
const staff = await call(admin, 'GET', '/v1/staff');
const finance = staff.find((s) => s.role === 'finance').userId;
const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
const startMin = Math.floor((Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5))) / 5) * 5;
const fmtHm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const all = ['1', '2', '3', '4', '5', '6', '7'];
await call(admin, 'POST', `/v1/staff/${finance}/profile`, { staffType: 'finance', workSchedule: Object.fromEntries(all.map((d) => [d, 480])) });
await call(admin, 'POST', `/v1/staff/${finance}/shift-settings`, {
  tracksShifts: true, lateGraceMinutes: 5, shiftTimes: Object.fromEntries(all.map((d) => [d, { start: fmtHm(startMin), end: fmtHm(Math.min(startMin + 480, 23 * 60 + 55)) }])),
});
console.log('✓ finance shift every day');

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1360, height: 1000 }, acceptDownloads: true });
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

// 1. Finance checks in, takes a break and asks for an employment letter.
await login('finance@scantech.test');
await page.getByRole('link', { name: 'Puna ime' }).click();
await page.getByRole('button', { name: 'Fillo turnin' }).click();
await page.getByText('Në punë', { exact: true }).first().waitFor();
await page.getByRole('button', { name: 'Fillo pushimin' }).click();
await page.getByText('Në pushim', { exact: true }).first().waitFor();
await page.getByRole('button', { name: 'Mbaro pushimin' }).click();
await page.getByRole('button', { name: 'Mbaro turnin' }).waitFor();
await page.getByLabel('Lloji').selectOption({ label: 'Vërtetim punësimi' });
await page.getByLabel('Tema').fill('Vërtetim për bankën');
await page.getByLabel('Përshkrimi').fill('Më duhet për kredinë e banesës.');
await page.getByRole('button', { name: 'Dërgo kërkesën' }).click();
await page.getByText(/Kërkesa HR-\d+ u dërgua\./).waitFor();
await shot('finance-shift-and-request');

// 2. The administrator: dashboard, attendance, the request, reminders, the assistant.
await login('admin@scantech.test');
await page.getByRole('link', { name: 'Burimet njerëzore' }).click();
await page.getByText('Stafi sot: secili person numërohet një herë').waitFor();
await page.getByText('Treguesit: mund të mbivendosen, nuk mblidhen').waitFor();
await shot('hr-dashboard');
await page.getByRole('tab', { name: 'Prezenca' }).click();
await page.getByRole('cell', { name: 'Në punë' }).first().waitFor();
await page.getByRole('row', { name: /Në punë/ }).getByRole('button', { name: 'Regjistrimet' }).click();
await page.getByText('Regjistrim manual').waitFor();
await shot('hr-attendance');
await page.getByRole('tab', { name: 'Kërkesat e stafit' }).click();
await page.getByText('Vërtetim për bankën').click();
await page.getByText('Më duhet për kredinë e banesës.').waitFor();
await page.getByRole('combobox', { name: /Ndrysho gjendjen/ }).selectOption({ label: 'E zgjidhur' });
await page.getByLabel(/Shënimi \(i detyrueshëm/).fill('Vërtetimi u lëshua.');
await page.getByRole('button', { name: 'Ndrysho gjendjen' }).click();
await page.getByText('Vërtetimi u lëshua.').first().waitFor();
await shot('hr-request-resolved');
await page.getByRole('tab', { name: 'Kujtesat' }).click();
// Reminders come from the background worker (every ten minutes); right after a reset the list may still be empty.
await page.locator('li').filter({ hasText: /Mungojnë dokumente|Përmbledhja mujore/ }).first().or(page.getByText('Nuk ka të dhëna')).first().waitFor();
await shot('hr-reminders');
await page.getByRole('link', { name: 'Asistenti' }).click();
await page.getByLabel('Pyetja juaj').fill('Sa ditë leje i kanë mbetur Vesës?');
await page.getByRole('button', { name: /^Pyet$/ }).click();
await page.getByText(/Vesa Bytyqi ka/).waitFor();
await shot('hr-assistant');

// 3. Finance downloads the letter and checks out.
await login('finance@scantech.test');
await page.getByRole('link', { name: 'Puna ime' }).click();
await page.getByText('Vërtetim për bankën').click();
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Shkarko vërtetimin (PDF)' }).click()]);
await dl.saveAs(`${OUT}/employment-letter.pdf`);
await page.getByRole('button', { name: 'Mbaro turnin' }).click();
await page.getByText('Ka dalë', { exact: true }).first().waitFor();
await page.getByRole('cell', { name: 'Ka dalë' }).waitFor();
await shot('finance-letter-checked-out');
await browser.close();
console.log('All HR operations steps passed.');
