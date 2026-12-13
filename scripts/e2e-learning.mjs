/**
 * Browser check for learning and assessment (requirement 07): the teacher adds a lesson,
 * homework with a rubric and a bank question; the student hands in work; the teacher grades
 * it as a draft and publishes; the guardian sees the published grade.
 * Run after scripts/e2e-walkthrough.mjs (which schedules Arben's class), waiting a minute for the login rate limit.
 *
 *   node scripts/e2e-learning.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const API = process.env.API_URL ?? 'http://localhost:4000';
const OUT = process.argv[2] ?? '/tmp/learning';
mkdirSync(OUT, { recursive: true });

// Setup through the API: Elira (who has a student account) joins Python Fillestar A.
const call = async (token, method, path, body) => {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const admin = (await call(null, 'POST', '/v1/auth/login', { email: 'admin@scantech.test', password: 'Demo1234!' })).body.token;
const catalog = (await call(admin, 'GET', '/v1/catalog')).body;
const group = catalog.groups.find((g) => g.name === 'Python Fillestar A');
const elira = (await call(admin, 'GET', '/v1/students?q=Elira')).body[0];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade' }).format(new Date());
const enr = await call(admin, 'POST', `/v1/students/${elira.id}/enrollments`, { groupId: group.id, startDate: today });
if (![201, 409].includes(enr.status)) throw new Error(`enroll: ${JSON.stringify(enr.body)}`);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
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
const tomorrow = new Date(Date.now() + 86400000);
const local = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}T20:00`;

// Teacher: lesson, homework with rubric, bank question.
await login('teacher@scantech.test');
await page.getByRole('link', { name: 'Mësimi dhe notat' }).click();
await page.getByRole('tab', { name: 'Mësimet' }).click();
await page.getByLabel('Titulli').fill('Variablat dhe llojet e të dhënave');
await page.getByLabel('Përmbajtja').fill('int, float, str, bool. Shembuj në Python.');
await page.getByRole('button', { name: 'Shto mësim' }).click();
await page.getByRole('heading', { name: 'Variablat dhe llojet e të dhënave' }).waitFor();

await page.getByRole('tab', { name: 'Vlerësimet' }).click();
await page.getByLabel('Titulli').fill('Kalkulatori');
await page.getByLabel('Udhëzimet').fill('Shkruani një kalkulator me katër veprime.');
await page.getByLabel('Afati i dorëzimit').fill(local);
await page.getByRole('button', { name: 'Shto kriter' }).click();
await page.getByRole('button', { name: 'Shto kriter' }).click();
await page.getByLabel('Kriteri').nth(0).fill('Logjika');
await page.getByLabel('Pikë maks.').nth(0).fill('6');
await page.getByLabel('Kriteri').nth(1).fill('Stili');
await page.getByLabel('Pikë maks.').nth(1).fill('2');
await page.getByRole('button', { name: 'Krijo vlerësimin' }).click();
await page.getByText('0/').first().waitFor();
await shot('teacher-assessments');

await page.getByRole('tab', { name: 'Banka e pyetjeve' }).click();
await page.getByLabel('Pyetja').fill('Çfarë kthen print(2**3)?');
await page.getByLabel('Opsionet (një për rresht)').fill('6\n8\n9');
await page.getByLabel('Përgjigjet e sakta').fill('2');
await page.getByRole('button', { name: 'Shto pyetje' }).click();
await page.getByText('Çfarë kthen print(2**3)?').waitFor();
await shot('question-bank');

// Student: hands in the homework.
await login('student@scantech.test');
await page.waitForURL(/\/app\/student/);
await page.getByText('Kalkulatori').first().waitFor();
await page.getByRole('button', { name: 'Dorëzo' }).click();
await page.getByLabel('Përgjigja juaj').fill('def llogarit(a, b, veprimi): ...');
await page.getByRole('button', { name: 'Dorëzo' }).click();
await page.getByText('E dorëzuar').first().waitFor();
await page.getByText('Variablat dhe llojet e të dhënave').waitFor();
await shot('student-portal');

// Teacher: rubric grading as a draft, then publication.
await login('teacher@scantech.test');
await page.getByRole('link', { name: 'Mësimi dhe notat' }).click();
await page.getByRole('link', { name: 'Regjistri i notave' }).first().click();
await page.getByText('def llogarit').waitFor();
await page.getByLabel('Elira Berisha: Logjika').fill('5');
await page.getByLabel('Elira Berisha: Stili').fill('1');
await page.getByLabel('Elira Berisha: Komenti për studentin').fill('Punë e mirë, shtoni kontrollin e pjesëtimit me zero.');
await page.getByRole('button', { name: 'Ruaj si draft' }).click();
await page.getByRole('status').getByText('U ruajt.').waitFor();
await page.getByRole('button', { name: /Publiko notat draft/ }).click();
await page.getByText('U publikuan 1 nota.').waitFor();
await shot('gradebook-published');

// Guardian: the published grade and feedback.
await login('guardian@scantech.test');
await page.goto(`${WEB}/app/guardian`);
await page.getByRole('tab', { name: 'Elira' }).click();
await page.getByText('Shumë mirë').first().waitFor();
await page.getByText('Punë e mirë, shtoni kontrollin').waitFor();
await shot('guardian-grades');
await browser.close();
