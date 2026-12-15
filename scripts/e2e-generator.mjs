/**
 * Browser check for requirement 36: an admin generates a timetable draft for the groups without
 * upcoming classes, reviews the weekly grid, moves one class by hand, and publishes the draft.
 * Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-generator.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/generator';
mkdirSync(OUT, { recursive: true });
const day = (offset) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
// Start on the Monday after next so no existing occurrences overlap the draft period.
const now = new Date();
const toMonday = ((8 - now.getUTCDay()) % 7 || 7) + 7;
const from = day(toMonday);
const to = day(toMonday + 7 * 8 - 1);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('admin@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);
await page.getByRole('link', { name: 'Gjeneruesi i orarit' }).click();
await page.getByRole('heading', { name: 'Gjeneruesi i orarit' }).waitFor();

// Five-step workflow (UI brief v2). Step 2: two sessions a week for Python Fillestar A, saved on its own.
const steps = page.getByRole('navigation', { name: 'Hapat e gjeneruesit' });
await steps.getByRole('button', { name: /Grupet/ }).click();
const groupItem = page.locator('li').filter({ hasText: 'Python Fillestar A' }).first();
await groupItem.getByRole('button', { name: 'Ndrysho', exact: true }).click();
await groupItem.getByLabel('Python Fillestar A Takime në javë').fill('2');
await groupItem.getByRole('button', { name: 'Ruaj' }).click();
await groupItem.getByText('U ruajt').waitFor();

// Step 1: the draft's name and dates; step 5: generate.
await steps.getByRole('button', { name: /Cilësimet/ }).click();
await page.getByLabel('Emri i draftit').fill('Orari i pranverës');
await page.getByLabel('Nga', { exact: true }).fill(from);
await page.getByLabel('Deri', { exact: true }).fill(to);
await steps.getByRole('button', { name: /Gjenerimi/ }).click();
const form = page.getByRole('form', { name: 'Gjenero draftin' });
await form.getByRole('button', { name: 'Gjenero draftin' }).click();
await page.getByRole('status').filter({ hasText: 'Asnjë shkelje rregulli' }).waitFor();
await page.getByText('2 të vendosura').first().waitFor();
await shot('generator-draft');

// Move the first class to 17:00 by hand; the draft is re-validated.
await page.getByRole('button', { name: 'Ndrysho', exact: true }).first().click();
const edit = page.getByRole('form', { name: 'Ndrysho' });
await edit.getByLabel('Fillimi i ditës').fill('17:00');
await edit.getByRole('button', { name: 'Ruaj' }).click();
await page.getByText('17:00–19:00').waitFor();
await page.getByRole('status').filter({ hasText: 'Asnjë shkelje rregulli' }).waitFor();
await shot('generator-edited');

// DEF-13: publication needs a review of the draft as it is now.
await page.getByText('Rishikoni draftin para publikimit.').waitFor();
await page.getByRole('button', { name: 'E rishikova' }).click();
await page.getByText('Drafti u rishikua ashtu siç është tani.').waitFor();
await page.getByRole('button', { name: 'Publiko orarin' }).click(); // opens the confirmation
await page.getByRole('alertdialog').getByRole('button', { name: 'Publiko orarin' }).click();
await page.getByText('Publikuar').first().waitFor();
await shot('generator-published');

await browser.close();
console.log('e2e-generator: all steps passed');
