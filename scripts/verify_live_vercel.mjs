import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '..', 'verify-output');
fs.mkdirSync(OUT, { recursive: true });

const TARGET = process.env.VERCEL_URL || 'https://big-istok-winter-3d.vercel.app/';

async function main() {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
    args: ['--use-gl=angle', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--no-sandbox'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedReqs = [];
  let bytes = 0;

  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('response', async (r) => {
    const u = r.url();
    if (u.startsWith('blob:') || u.startsWith('data:')) return;
    if (r.status() >= 400) failedReqs.push({ url: u, status: r.status() });
    try {
      const len = Number(r.headers()['content-length'] || 0);
      if (len > 0) bytes += len;
    } catch { /* ignore */ }
  });

  const t0 = Date.now();
  const resp = await page.goto(TARGET, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const status = resp?.status() ?? 0;
  await page.waitForFunction(() => Boolean(window.__GAME_DEBUG__?.ready && window.__GAME_DEBUG__?.vazLoaded), { timeout: 60000 });
  const loadMs = Date.now() - t0;
  await page.evaluate(() => window.__GAME_DEBUG__.enterGame());
  await page.waitForTimeout(1200);
  const startStreet = await page.evaluate(() => window.__GAME_DEBUG__.getStreetName?.() ?? '');
  await page.screenshot({ path: path.join(OUT, 'live_vercel_vpn.png') });

  const creditsUrl = TARGET.endsWith('/') ? `${TARGET}credits.html` : `${TARGET}/credits.html`;
  await page.goto(creditsUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const creditsCount = await page.locator('.card').count();

  await browser.close();
  console.log(JSON.stringify({
    url: TARGET,
    status,
    loadMs,
    transferMBHeader: Number((bytes / 1048576).toFixed(2)),
    startStreet,
    creditsCount,
    consoleErrors,
    pageErrors,
    failedReqs,
  }, null, 2));
  if (status !== 200 || consoleErrors.length || pageErrors.length || failedReqs.length || creditsCount < 8) {
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
