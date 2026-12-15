/**
 * Browser check for the notification center (requirements 09, 18) and guardian preferences.
 * Run after scripts/e2e-walkthrough.mjs so there are deliveries to look at.
 *
 *   node scripts/e2e-notifications.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }

const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/notifications';
mkdirSync(OUT, { recursive: true });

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

await login('admin@scantech.test');
await page.getByRole('link', { name: 'Qendra e njoftimeve' }).click();
await page.getByRole('cell', { name: /Mungesë/ }).first().waitFor();
// Turn SMS on for absences.
const sms = page.getByLabel('attendance_absent sms');
await sms.check();
await page.waitForTimeout(500);
await page.reload();
await page.getByLabel('attendance_absent sms').waitFor();
if (!(await page.getByLabel('attendance_absent sms').isChecked())) throw new Error('rule change was not saved');
await shot('rules');

await page.getByRole('tab', { name: 'Shabllonet' }).click();
await page.getByLabel('Titulli').fill('Mungesë sot: {child}');
await page.getByRole('button', { name: 'Ruaj' }).click();
await page.getByRole('status').getByText('U ruajt.').waitFor();
await page.getByText('Mungesë sot: Elira').waitFor();
await page.getByLabel('Titulli').fill('Mungesë {fatura}');
await page.getByRole('button', { name: 'Ruaj' }).click();
// DEF-11: errors are shown in the interface language with their stable code.
await page.getByRole('alert').getByText(/fusha të panjohura.*\(unknown_placeholders\)/).waitFor();
await shot('templates');

await page.getByRole('tab', { name: 'Regjistri i dërgesave' }).click();
await page.getByText('Mësimi filloi: Python Fillestar A').first().waitFor();
await shot('delivery-log');
await page.getByRole('tab', { name: 'Dërgesat e dështuara' }).click();
await page.getByText('Nuk ka dërgesa të dështuara.').waitFor();

await login('guardian@scantech.test');
await page.goto(`${WEB}/app/inbox`);
await page.getByText('Si dëshironi t’i merrni njoftimet').waitFor();
await page.getByLabel('WhatsApp', { exact: true }).uncheck();
await page.waitForTimeout(400);
await page.reload();
await page.getByText('Si dëshironi t’i merrni njoftimet').waitFor();
if (await page.getByLabel('WhatsApp', { exact: true }).isChecked()) throw new Error('preference was not saved');
const unread = await page.getByRole('button', { name: 'Shëno si të lexuar' }).count();
await page.getByRole('button', { name: 'Shëno si të lexuar' }).first().click();
await page.waitForTimeout(500);
if ((await page.getByRole('button', { name: 'Shëno si të lexuar' }).count()) !== unread - 1) throw new Error('mark read failed');
await shot('guardian-inbox');
await browser.close();
