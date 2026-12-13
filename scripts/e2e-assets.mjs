/**
 * Browser check for requirement 42: a manager opens an asset from its QR link, records the return of the overdue
 * laptop (damaged -> in repair), logs the repair, adds a projector, prints labels and records stock use.
 * Run right after `pnpm db:reset`.
 *
 *   node scripts/e2e-assets.mjs [screenshotDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(`${execSync('npm root -g').toString().trim()}/playwright`); }
const WEB = process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.argv[2] ?? '/tmp/assets';
mkdirSync(OUT, { recursive: true });
const today = new Date().toISOString().slice(0, 10);

const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })).newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
let n = 0;
const shot = async (name) => { n++; await page.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: true }); console.log('✓', name); };

await page.goto(`${WEB}/login`);
await page.getByLabel('Email').fill('manager@scantech.test');
await page.getByLabel('Fjalëkalimi').fill('Demo1234!');
await page.getByRole('button', { name: 'Hyr', exact: true }).click();
await page.waitForURL(/\/app\//);

// Alerts: the overdue laptop and the markers below the reorder level.
await page.goto(`${WEB}/app/assets`);
await page.getByRole('tab', { name: /Sinjalizimet/ }).click();
await page.getByText('Huazim me vonesë').waitFor();
await page.getByText('Stok i ulët').waitFor();

// A scanned label opens the laptop directly.
await page.goto(`${WEB}/app/assets?tag=A-000002`);
const card = page.locator('section, div').filter({ has: page.getByRole('heading', { name: /A-000002/ }) }).last();
await page.getByText('E huazuar te Elira').waitFor();
await page.getByRole('button', { name: 'Regjistro kthimin' }).click();
const ret = page.getByRole('form', { name: 'Regjistro kthimin' });
await ret.getByLabel('Gjendja').fill('Ekrani i krisur');
await ret.getByLabel('E dëmtuar').check();
await ret.getByRole('button', { name: 'Regjistro kthimin' }).click();
await page.getByText('Ekrani i krisur').first().waitFor();
await page.getByRole('button', { name: 'Shëno mirëmbajtje' }).click();
const ev = page.getByRole('form', { name: 'Shëno mirëmbajtje' });
await ev.getByLabel('Lloji').selectOption('repair');
await ev.getByLabel('Shënim', { exact: true }).fill('U ndërrua ekrani');
await ev.getByLabel('Kosto (EUR)').fill('120,00');
await ev.getByLabel('Furnitori').fill('Servisi Tech');
await ev.getByRole('button', { name: 'Ruaj' }).click();
await page.getByText('U ndërrua ekrani').waitFor();
void card;
await shot('asset-history');

// Add a projector and print its QR label.
await page.getByRole('button', { name: 'Shto pajisje' }).click();
const add = page.getByRole('form', { name: 'Shto pajisje' });
await add.getByLabel('Emri').fill('Projektor BenQ MW560');
await add.getByLabel('Kategoria').selectOption('projector');
await add.getByLabel('Nr. serik').fill('BQ-560-7781');
await add.getByLabel('Çmimi i blerjes (EUR)').fill('459,00');
await add.getByLabel('Garancia deri më').fill(`${Number(today.slice(0, 4)) + 2}${today.slice(4)}`);
await add.getByLabel('Mirëmbajtje çdo (muaj)').fill('6');
await add.getByRole('button', { name: 'Ruaj' }).click();
await page.getByRole('heading', { name: /A-000006 · Projektor BenQ MW560/ }).waitFor();
await page.getByLabel('Zgjidh A-000006').check();
await page.getByLabel('Zgjidh A-000001').check();
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Printo etiketat QR (2)' }).click()]);
await dl.saveAs(`${OUT}/labels.pdf`);
execSync(`pdftoppm -png -r 70 -f 1 -l 1 -singlefile "${OUT}/labels.pdf" "${OUT}/${String(++n).padStart(2, '0')}-labels"`);
console.log('✓ labels');

// Consumables: use paper for exams.
await page.getByRole('tab', { name: 'Materialet harxhuese' }).click();
const paper = page.locator('tr').filter({ hasText: 'Letër A4' });
await paper.getByRole('button', { name: 'Lëvizje' }).click();
const mv = page.getByRole('form', { name: 'Lëvizje Letër A4' });
await mv.getByLabel('Sasia').fill('15');
await mv.getByLabel('Arsyeja').fill('Provimet e dhjetorit');
await mv.getByRole('button', { name: 'Ruaj' }).click();
await paper.getByText('3 pako').waitFor();
await paper.getByText('stok i ulët').waitFor();
await shot('stock');
await browser.close();
console.log('e2e-assets: all steps passed');
