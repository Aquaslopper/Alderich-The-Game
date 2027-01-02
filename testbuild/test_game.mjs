import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const server = spawn('python3', ['-m', 'http.server', '4173', '--directory', 'dist'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1000));

fs.mkdirSync('shots', { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--disable-gpu-sandbox'],
});
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();

const errors = [];
page.on('pageerror', (e) => { errors.push('PAGEERROR: ' + e.message); console.log('PAGEERROR:', e.message); });
page.on('console', (m) => {
  if (m.type() === 'error') { errors.push('CONSOLE: ' + m.text()); console.log('CONSOLE ERR:', m.text()); }
});

await page.goto('http://localhost:4173/', { waitUntil: 'domcontentloaded' });
console.log('Loaded page. Waiting for boot & title...');
await page.waitForTimeout(4500);
await page.screenshot({ path: 'shots/01_landing.png' });
await page.locator('#play').screenshot({ path: 'shots/02_title.png' });

// New Chronicle button in toolbar (under screen)
const newBtn = page.locator('button', { hasText: 'New Chronicle' }).first();
await newBtn.click();
await page.waitForTimeout(1800);
await page.locator('#play').screenshot({ path: 'shots/03_alderhelm_start.png' });

// Milestone demos
const milestones = [
  ['Stand at Hearthcross Gate', '04_m23_overworld.png'],
  ['Walk Alderhelm Streets', '05_m31_town.png'],
  ['Talk at the Far Lantern', '06_m32_dialogue.png'],
  ['Descend Embervein Cave', '07_m41_cave.png'],
  ['Loot Sunblade in Barrowgate', '08_m42_loot.png'],
  ['Fight The Crowned Lich Now', '09_m43_boss.png'],
];
for (const [btnText, shot] of milestones) {
  console.log('Testing milestone button:', btnText);
  const btn = page.locator('button', { hasText: btnText }).first();
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  await page.waitForTimeout(1700);
  await page.evaluate(() => document.getElementById('play').scrollIntoView({ behavior: 'instant', block: 'start' }));
  await page.waitForTimeout(800);
  await page.locator('#play').screenshot({ path: 'shots/' + shot });
}

// Test downloads in source section
await page.evaluate(() => document.getElementById('source').scrollIntoView({ behavior: 'instant' }));
await page.waitForTimeout(600);

try {
  const dlPromise1 = page.waitForEvent('download', { timeout: 20000 });
  await page.locator('button', { hasText: 'Download src (.txt)' }).first().click();
  const dl1 = await dlPromise1;
  await dl1.saveAs('/tmp/alderich-src.txt');
  console.log('Downloaded .txt:', dl1.suggestedFilename(), fs.statSync('/tmp/alderich-src.txt').size);
} catch (e) {
  console.error('TXT download failed:', e.message);
}

try {
  const dlPromise2 = page.waitForEvent('download', { timeout: 90000 });
  await page.locator('button', { hasText: 'Download Full Source (.zip)' }).first().click();
  const dl2 = await dlPromise2;
  await dl2.saveAs('/tmp/alderich-full.zip');
  console.log('Downloaded .zip:', dl2.suggestedFilename(), fs.statSync('/tmp/alderich-full.zip').size);
} catch (e) {
  console.error('ZIP download failed:', e.message);
}

try {
  const dlPromise3 = page.waitForEvent('download', { timeout: 30000 });
  await page.locator('button', { hasText: 'Download PSX C src' }).first().click();
  const dl3 = await dlPromise3;
  await dl3.saveAs('/tmp/alderich-psx-c.zip');
  console.log('Downloaded C zip:', dl3.suggestedFilename(), fs.statSync('/tmp/alderich-psx-c.zip').size);
} catch (e) {
  console.error('PSX C zip download failed:', e.message);
}

console.log('TOTAL ERRORS:', errors.length);
await browser.close();
server.kill();
