/**
 * Browser check for requirement 35: a parent applies online for a minor, stops after choosing the course,
 * resumes on another device with email and code, uploads the ID, signs the contract, pays the first installment
 * in the sandbox and sees the timetable; staff then see the completed application. Run after `pnpm db:reset`.
 *
 *   node scripts/e2e-enroll.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/enroll';
const KEY = 'scantech-demo-inquiry-form-2026';
mkdirSync(OUT, { recursive: true });
const png = `${OUT}/leternjoftimi.png`;
writeFileSync(png, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(256, 7)]));

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
let page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/enroll?k=${KEY}`);
const start = page.getByRole('form', { name: 'Fillo aplikimin' });
await start.getByLabel('Email-i juaj').fill('shpresa.gashi@example.test');
await start.getByLabel('Telefoni').fill('044 321 654');
await start.getByLabel(/Pajtohem/).check();
await start.getByRole('button', { name: 'Fillo aplikimin' }).click();
const code = (await page.getByTestId('resume-code').textContent()).trim();

const st = page.getByRole('form', { name: 'Studenti' });
await st.getByLabel('Emri', { exact: true }).fill('Arbër');
await st.getByLabel('Mbiemri').fill('Gashi');
await st.getByLabel('Data e lindjes').fill('2011-06-15');
await page.getByText('Studenti është nën 18 vjeç').first().waitFor();
await shot('student-step-with-code');
await st.getByRole('button', { name: 'Vazhdo' }).click();

const gd = page.getByRole('form', { name: 'Prindi' });
await gd.getByLabel('Emri dhe mbiemri').fill('Shpresa Gashi');
await gd.getByLabel('Telefoni').fill('044 321 654');
await gd.getByRole('button', { name: 'Vazhdo' }).click();

const course = page.getByRole('form', { name: 'Kursi dhe orari' });
await course.getByLabel('Programi').selectOption({ label: 'Zhvillim Web' });
await course.getByRole('button', { name: 'Shto kohë' }).click();
await course.getByLabel('Kur mund të vijë studenti? 1').selectOption('6');
await course.getByLabel('from').fill('09:00');
await course.getByLabel('to').fill('13:00');
const item = course.getByRole('listitem').filter({ hasText: 'Web Frontend B' });
await item.getByText('Përputhet me kohën tuaj').waitFor();
await item.getByRole('button', { name: 'Zgjidh' }).click();
await course.getByLabel('Numri i kësteve').selectOption('3');
await shot('course-and-schedule');
await course.getByRole('button', { name: 'Vazhdo' }).click();
await page.getByRole('form', { name: 'Ngarko' }).waitFor();

// Interrupted: continue on another device with email and code.
await page.close();
page = await browser.newContext({ viewport: { width: 1280, height: 900 } }).then((c) => c.newPage());
await page.goto(`${WEB}/enroll?k=${KEY}`);
const resume = page.getByRole('form', { name: 'Keni filluar më parë? Vazhdoni' });
await resume.getByLabel('Email-i juaj').fill('shpresa.gashi@example.test');
await resume.getByLabel('Kodi i vazhdimit').fill(code);
await resume.getByRole('button', { name: 'Vazhdo' }).click();
const up = page.getByRole('form', { name: 'Ngarko' });
await up.locator('input[type=file]').setInputFiles(png);
await up.locator('button[type=submit]').click();
await page.getByText('leternjoftimi.png').waitFor();
await shot('resumed-documents');
await page.getByRole('button', { name: 'Vazhdo' }).click();

await page.getByText('Arbër Gashi, i lindur më 2011-06-15').waitFor();
const sign = page.getByRole('form', { name: 'Nënshkruaj' });
await sign.getByLabel('Nënshkruani duke shkruar emrin e plotë').fill('Shpresa Gashi');
await sign.getByLabel(/E kam lexuar kontratën/).check();
await sign.getByRole('button', { name: 'Nënshkruaj' }).click();
await page.getByRole('status').filter({ hasText: 'Nënshkruar nga Shpresa Gashi' }).waitFor();
await shot('contract-signed');
await page.getByRole('button', { name: 'Vazhdo' }).click();

await page.getByRole('form', { name: 'Si do të paguani?' }).getByRole('button', { name: 'Dërgo aplikimin' }).click();
await page.getByText('Regjistrimi u krye!').waitFor();
await page.getByTestId('outstanding').getByText('450,00').waitFor();
await page.getByRole('button', { name: 'Paguaj këstin e radhës (provë)' }).click();
await page.getByTestId('outstanding').getByText('300,00').waitFor();
await shot('enrollment-complete');

// Staff view.
await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('admin@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.goto(`${WEB}/app/admissions`);
await page.getByRole('tab', { name: 'Aplikimet online' }).click();
await page.locator('tr').filter({ hasText: 'Arbër Gashi' }).filter({ hasText: 'I regjistruar' }).click();
await page.getByText('Nënshkruar nga Shpresa Gashi').waitFor();
await shot('staff-application');
await browser.close();
console.log('e2e-enroll: all steps passed');
