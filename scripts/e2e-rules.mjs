/**
 * Browser check for requirements 19 and 23: class rules page (thresholds, verification, room QR codes),
 * teacher start with room code + one-time location, explanations, and the manager's exceptions review.
 * Prereqs: API on :4000 and web on :3000 after `pnpm db:reset`. Run before 21:00 local time.
 *
 *   node scripts/e2e-rules.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = process.argv[2] ?? '/tmp/rules';
mkdirSync(OUT, { recursive: true });
const PASSWORD = 'Demo1234!';
const TZ = 'Europe/Belgrade';

const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' })
  .formatToParts(new Date()).map((p) => [p.type, p.value]));
const today = `${parts.year}-${parts.month}-${parts.day}`;
const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
const hour = Number(parts.hour);
if (hour > 20 || hour < 2) throw new Error('Run between 02:00 and 21:00 local time');
const hh = (h) => `${String(h).padStart(2, '0')}:00`;

// Setup through the API: one class running now and one earlier today that was never started.
const call = async (token, method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j)}`);
  return j;
};
const adminToken = (await call(null, 'POST', '/v1/auth/login', { email: 'admin@scantech.test', password: PASSWORD })).token;
const cat = await call(adminToken, 'GET', '/v1/catalog');
const teacher = cat.teachers.find((t) => t.displayName === 'Arben Krasniqi');
const group = cat.groups.find((g) => g.name === 'Python Fillestar A');
const room = cat.rooms.find((r) => r.name.startsWith('Salla 1'));
for (const [s, e] of [[hour - 2, hour - 1], [hour, Math.min(hour + 3, 23)]]) {
  await call(adminToken, 'POST', '/v1/schedule/series', { groupId: group.id, teacherId: teacher.id, roomId: room.id, weekday, startTime: hh(s), endTime: hh(e), plannedBreakMinutes: 0, effectiveFrom: today, effectiveTo: today });
}

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, geolocation: { latitude: 42.6631, longitude: 21.1653, accuracy: 15 }, permissions: ['geolocation'] });
const page = await context.newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
page.on('dialog', (d) => d.accept());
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

// 1. Administrator: thresholds and verification (flag mode, room code + location, at start and end).
await login('admin@scantech.test');
await page.goto(`${WEB}/app/verification`);
await page.getByText('Pragjet e përjashtimeve').waitFor();
await page.locator('img[alt^="QR"]').first().waitFor();
await page.getByLabel('Mënyra').selectOption('flag');
await page.getByLabel('Kodi QR i sallës').check();
await page.getByLabel('Vendndodhja në fillim/përfundim').check();
await page.getByLabel('Në përfundim').check();
await page.locator('section').filter({ hasText: 'Rregulli i shkollës' }).getByRole('button', { name: 'Ruaj' }).click();
await page.locator('section').filter({ hasText: 'Rregulli i shkollës' }).getByText('U ruajt.').waitFor();
await shot('admin-class-rules');

// 2. Teacher opens the room sticker link: the code is filled in; location is read once at the tap.
await login('teacher@scantech.test');
await page.goto(`${WEB}/app/teacher?room=LABPRS42`);
const nowCard = page.locator('section').filter({ hasText: `${hh(hour)}–` });
await nowCard.getByText('Verifikimi i pranisë').waitFor();
await nowCard.getByRole('button', { name: 'Ndaj vendndodhjen tani' }).click();
await nowCard.getByText('Vendndodhja u mor').waitFor();
await shot('teacher-verification-before-start');
await nowCard.getByRole('button', { name: 'Fillo orën' }).click();
await nowCard.getByText('verifikuar').first().waitFor();
// End right away from far away (location ~2 km off) and without the room code: the end is accepted and flagged.
await nowCard.getByLabel('Kodi i sallës (QR)').fill('');
await context.setGeolocation({ latitude: 42.6449, longitude: 21.1655, accuracy: 15 });
await nowCard.getByRole('button', { name: 'Ndaj vendndodhjen tani' }).click();
await nowCard.getByText('Vendndodhja u mor').waitFor();
await nowCard.getByRole('button', { name: 'Përfundo orën' }).click();
await nowCard.getByText('paverifikuar', { exact: true }).waitFor();
await nowCard.getByLabel('Shpjegim për përjashtimin').fill('Testim i shkurtër; mbarova herët sepse salla duhej për provim.');
await nowCard.getByRole('button', { name: 'Dërgo shpjegimin' }).click();
await nowCard.getByText('U dërgua te menaxheri.').waitFor();
const missedCard = page.locator('section').filter({ hasText: `${hh(hour - 2)}–` });
await missedCard.getByLabel('Shpjegim për përjashtimin').fill('Isha i sëmurë dhe e lajmërova sekretarinë në mëngjes.');
await missedCard.getByRole('button', { name: 'Dërgo shpjegimin' }).click();
await missedCard.getByText('U dërgua te menaxheri.').waitFor();
await shot('teacher-explanations');

// 3. Manager: exceptions list with explanations; decide the class that was never started.
await login('manager@scantech.test');
await page.goto(`${WEB}/app/exceptions`);
const missedRow = page.locator('section').filter({ hasText: 'Nuk u fillua' }).filter({ hasText: 'Isha i sëmurë' });
await missedRow.waitFor();
await page.locator('section').filter({ hasText: 'Prania e paverifikuar' }).waitFor();
await shot('manager-exceptions');
await missedRow.getByLabel('Përfundimi').selectOption('excused');
await missedRow.getByLabel('Shënim për vendimin').fill('Mungesë e lajmëruar; orë kompensuese do caktohet.');
await missedRow.getByRole('button', { name: 'Ruaj vendimin' }).click();
await page.getByLabel('Vetëm ato pa vendim').uncheck();
await page.locator('section').filter({ hasText: 'E arsyetuar' }).waitFor();
await shot('manager-missed-decided');

await browser.close();
console.log('e2e-rules: all steps passed');
