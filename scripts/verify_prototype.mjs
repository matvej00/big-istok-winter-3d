/**
 * Automated Prototype Verification using playwright-core + Local Chrome.
 * Checks:
 *  - Initial transferred bytes <= 15 MB
 *  - Zero console errors / page errors / failed HTTP responses
 *  - Desktop (1280x720): FPS, draw calls, day screenshot, close-up VAZ-2107, evening screenshot
 *  - Automated physics & winter drift test (accelerate -> handbrake drift -> service brake stop)
 *  - Mobile (390x844, touch, DPR 2, 4x CPU throttle): FPS, touch controls size/layout, screenshot
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'verify-output');
fs.mkdirSync(OUT, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.hdr': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.svg': 'image/svg+xml',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      let rel = urlPath === '/' ? '/index.html' : urlPath;
      const full = path.join(DIST, decodeURIComponent(rel));
      if (!full.startsWith(DIST) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function measureFps(page, frames = 90) {
  return await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const times = [];
        let last = performance.now();
        let count = 0;
        const step = (now) => {
          times.push(now - last);
          last = now;
          count++;
          if (count >= n) {
            times.sort((a, b) => a - b);
            const med = times[Math.floor(times.length * 0.5)];
            const p99 = times[Math.min(times.length - 1, Math.floor(times.length * 0.99))];
            const stats = window.__GAME_DEBUG__?.getRenderStats?.() || {};
            resolve({
              medianMs: Number(med.toFixed(1)),
              medianFps: Number((1000 / Math.max(1, med)).toFixed(1)),
              p99Ms: Number(p99.toFixed(1)),
              low1PctFps: Number((1000 / Math.max(1, p99)).toFixed(1)),
              ...stats,
            });
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    frames
  );
}

async function launchChrome() {
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const baseArgs = ['--ignore-gpu-blocklist', '--no-sandbox'];
  // Prefer hardware D3D11 ANGLE for realistic desktop/mobile FPS; fall back to SwiftShader if unavailable
  for (const [label, extra] of [
    ['d3d11', ['--use-gl=angle', '--use-angle=d3d11']],
    ['swiftshader', ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']],
  ]) {
    try {
      const b = await chromium.launch({
        executablePath: chromePath,
        headless: true,
        args: [...baseArgs, ...extra],
      });
      const testCtx = await b.newContext();
      const testPage = await testCtx.newPage();
      const hasGl = await testPage.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2')));
      await testCtx.close();
      if (hasGl) {
        return { browser: b, backend: label };
      }
      await b.close();
    } catch {
      // try fallback
    }
  }
  throw new Error('Could not launch Chrome with WebGL2');
}

async function main() {
  const { server, url } = await startServer();
  const { browser, backend } = await launchChrome();

  const consoleErrors = [];
  const pageErrors = [];
  const failedReqs = [];

  try {
    // --- DESKTOP TEST (1280x720) ---
    const dCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const dPage = await dCtx.newPage();

    let totalBytes = 0;
    const reqDetails = [];
    dPage.on('response', async (resp) => {
      if (resp.status() >= 400) failedReqs.push(`${resp.status()} ${resp.url()}`);
      try {
        const lenHeader = resp.headers()['content-length'];
        const buf = lenHeader ? null : await resp.body();
        const sz = lenHeader ? Number(lenHeader) : buf.length;
        totalBytes += sz;
        if (sz > 100_000) reqDetails.push({ path: resp.url().replace(url, ''), kb: Math.round(sz / 1024) });
      } catch { /* ignore aborted */ }
    });
    dPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    dPage.on('pageerror', (e) => pageErrors.push(String(e)));

    await dPage.goto(url, { waitUntil: 'domcontentloaded' });
    await dPage.waitForFunction(() => Boolean(window.__GAME_DEBUG__?.ready), { timeout: 30000 });
    // Wait up to 8s for GLB model to load & stabilize
    await dPage.waitForFunction(() => Boolean(window.__GAME_DEBUG__?.vazLoaded), { timeout: 10000 }).catch(() => {});
    await dPage.waitForTimeout(1600);

    const vazLoaded = await dPage.evaluate(() => window.__GAME_DEBUG__.vazLoaded);
    const surfaces = await dPage.evaluate(() => window.__GAME_DEBUG__.getSurfaceCount());
    const landmarks = await dPage.evaluate(() => window.__GAME_DEBUG__.getLandmarks().map((l) => `${l.id}: ${l.name}`));

    await dPage.screenshot({ path: path.join(OUT, 'proto_desktop_day.png') });
    const initialLoadMB = Number((totalBytes / 1048576).toFixed(2));
    const desktopFpsDay = await measureFps(dPage, 30);

    // Close-up shot of VAZ-2107
    await dPage.evaluate(() => window.__GAME_DEBUG__.setOrbitPose(2.35, 6.4, 2.0));
    await dPage.waitForTimeout(500);
    await dPage.screenshot({ path: path.join(OUT, 'proto_vaz_closeup.png') });

    // Evening mode shot
    await dPage.evaluate(() => {
      window.__GAME_DEBUG__.setCameraMode('chase');
      window.__GAME_DEBUG__.setTime('evening');
    });
    await dPage.waitForTimeout(1200);
    await dPage.screenshot({ path: path.join(OUT, 'proto_desktop_evening.png') });

    // Physics & Drift test (in Day mode) — deterministic 60Hz substeps independent of SwiftShader FPS!
    const physicsTest = await dPage.evaluate(() => {
      window.__GAME_DEBUG__.setTime('day');
      window.__GAME_DEBUG__.resetCar();
      // Settle suspension on tarmac
      window.__GAME_DEBUG__.setInputOverride({ forward: 0, brake: 0, steer: 0, handbrake: false });
      window.__GAME_DEBUG__.stepPhysics(0.8);

      // 1. Full throttle for 3.0s
      window.__GAME_DEBUG__.setInputOverride({ forward: 1, brake: 0, steer: 0, handbrake: false });
      window.__GAME_DEBUG__.stepPhysics(3.0);
      const afterAccel = window.__GAME_DEBUG__.getTelemetry();

      // 2. Smooth turn + light handbrake for 1.0s (confirm natural turn & retained speed)
      window.__GAME_DEBUG__.setInputOverride({ forward: 0.7, brake: 0, steer: 1, handbrake: true });
      let peakTurnSlip = 0;
      let speedDuringTurn = 0;
      for (let i = 0; i < 10; i++) {
        window.__GAME_DEBUG__.stepPhysics(0.1);
        const t = window.__GAME_DEBUG__.getTelemetry();
        if (t.driftAngleDeg > peakTurnSlip) {
          peakTurnSlip = t.driftAngleDeg;
          speedDuringTurn = t.speedKmh;
        }
      }

      // 3. Service brake stop for 1.2s (decelerate cleanly without holding into reverse)
      window.__GAME_DEBUG__.setInputOverride({ forward: 0, brake: 1, steer: 0, handbrake: false });
      window.__GAME_DEBUG__.stepPhysics(1.2);
      const afterBrake = window.__GAME_DEBUG__.getTelemetry();
      const upY = window.__GAME_DEBUG__.getUpY();
      window.__GAME_DEBUG__.setInputOverride(null);
      window.__GAME_DEBUG__.resetCar();

      return {
        accelSpeedKmh: Number(afterAccel.speedKmh.toFixed(1)),
        posAfterAccel: { x: Number(afterAccel.position.x.toFixed(1)), y: Number(afterAccel.position.y.toFixed(1)), z: Number(afterAccel.position.z.toFixed(1)) },
        peakTurnSlipDeg: Number(peakTurnSlip.toFixed(1)),
        speedDuringTurnKmh: Number(speedDuringTurn.toFixed(1)),
        afterBrakeSpeedKmh: Number(afterBrake.speedKmh.toFixed(1)),
        uprightUpY: Number(upY.toFixed(3)),
      };
    });

    // Check credits.html loads cleanly
    await dPage.goto(`${url}credits.html`, { waitUntil: 'domcontentloaded' });
    const creditsCards = await dPage.locator('.card').count();
    await dCtx.close();

    // --- MOBILE TEST (390x844, touch, DPR 2, 4x CPU throttle) ---
    const mCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      deviceScaleFactor: 2,
      isMobile: true,
    });
    const mPage = await mCtx.newPage();
    mPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[mobile] ${m.text()}`); });
    mPage.on('pageerror', (e) => pageErrors.push(`[mobile] ${String(e)}`));
    const cdp = await mCtx.newCDPSession(mPage);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    await mPage.goto(url, { waitUntil: 'domcontentloaded' });
    await mPage.waitForFunction(() => Boolean(window.__GAME_DEBUG__?.ready), { timeout: 30000 });
    await mPage.waitForTimeout(1600);
    const mobileTouchVisible = await mPage.locator('#touch-controls').isVisible();
    const mobileOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    const minTouchSize = await mPage.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('#touch-controls button'));
      return Math.min(...btns.map((b) => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height)));
    });
    await mPage.screenshot({ path: path.join(OUT, 'proto_mobile_day.png') });
    const mobileFps = await measureFps(mPage, 25);
    await mCtx.close();

    const report = {
      glBackend: backend,
      initialPayloadMB: initialLoadMB,
      withEveningLazyMB: Number((totalBytes / 1048576).toFixed(2)),
      largeAssets: reqDetails.sort((a, b) => b.kb - a.kb),
      vazLoaded,
      proceduralSurfaces: surfaces,
      landmarks,
      creditsEntries: creditsCards,
      desktopFpsDay,
      mobileFps,
      mobileUI: { mobileTouchVisible, mobileOverflow, minTouchSizePx: Math.round(minTouchSize) },
      physicsTest,
      consoleErrors,
      pageErrors,
      failedReqs,
    };
    console.log(JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(OUT, 'prototype_report.json'), JSON.stringify(report, null, 2));

    if (consoleErrors.length || pageErrors.length || failedReqs.length) {
      process.exitCode = 1;
    }
    if (report.initialPayloadMB > 15) {
      console.error('FAIL: initial payload exceeded 15 MB!');
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
