/**
 * Full Verification Suite for «Большой Исток — Зимний 3D»
 * Measures payload (<= 15 MB), Desktop & Mobile FPS, draw calls, physics (0.00m tire contact +
 * easy sideways slide), streaming across landmarks, and captures screenshots for visual review.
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
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.hdr': 'application/octet-stream',
  '.bin': 'application/octet-stream',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? '/index.html' : urlPath;
      const full = path.join(DIST, decodeURIComponent(rel));
      if (!full.startsWith(DIST) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      res.setHeader('Content-Type', MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}

async function launchChrome() {
  const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  for (const [label, args] of [
    ['d3d11', ['--use-gl=angle', '--use-angle=d3d11']],
    ['swiftshader', ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']],
  ]) {
    try {
      const b = await chromium.launch({ executablePath: exe, headless: true, args: ['--ignore-gpu-blocklist', '--no-sandbox', ...args] });
      const ctx = await b.newContext();
      const pg = await ctx.newPage();
      const ok = await pg.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2')));
      await ctx.close();
      if (ok) return { browser: b, backend: label };
      await b.close();
    } catch { /* next */ }
  }
  throw new Error('WebGL2 unavailable');
}

async function measureFps(page, frames = 50) {
  return page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const ts = [];
        let last = performance.now();
        const step = (now) => {
          ts.push(now - last);
          last = now;
          if (ts.length >= n) {
            ts.sort((a, b) => a - b);
            const med = ts[Math.floor(ts.length * 0.5)];
            const p99 = ts[Math.min(ts.length - 1, Math.floor(ts.length * 0.99))];
            resolve({
              medianMs: Number(med.toFixed(1)),
              medianFps: Number((1000 / Math.max(1, med)).toFixed(1)),
              low1PctFps: Number((1000 / Math.max(1, p99)).toFixed(1)),
              ...(window.__GAME_DEBUG__?.getRenderStats?.() || {}),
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

async function main() {
  const { server, url } = await startServer();
  const { browser, backend } = await launchChrome();
  const consoleErrors = [];
  const pageErrors = [];
  const failedReqs = [];

  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    let totalBytes = 0;
    const big = [];
    page.on('response', async (r) => {
      if (r.url().startsWith('blob:')) return;
      if (r.status() >= 400) failedReqs.push(`${r.status()} ${r.url()}`);
      try {
        const len = r.headers()['content-length'];
        const sz = len ? Number(len) : (await r.body()).length;
        totalBytes += sz;
        if (sz > 100_000) big.push({ p: r.url().replace(url, ''), kb: Math.round(sz / 1024) });
      } catch { /* ignore */ }
    });
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
      if (m.text().includes('auto-grounded')) console.log('[browser]', m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__GAME_DEBUG__?.ready && window.__GAME_DEBUG__?.vazLoaded), { timeout: 35000 });
    await page.waitForTimeout(1100);

    // 1. Live 3D Start Screen
    const initialPayloadMB = Number((totalBytes / 1048576).toFixed(2));
    await page.screenshot({ path: path.join(OUT, 'full_start_screen.png') });

    // 2. Click "Поехали" -> Real ul. Lenina Day View
    await page.evaluate(() => window.__GAME_DEBUG__.enterGame());
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, 'full_day_lenina.png') });
    const desktopFpsDay = await measureFps(page, 50);

    // 3. Low close-up proving 0.00m tire contact + soft contact shadow + exhaust steam + clearcoat!
    await page.evaluate(() => window.__GAME_DEBUG__.setOrbitPose(2.38, 6.2, 0.95));
    await page.waitForTimeout(550);
    await page.screenshot({ path: path.join(OUT, 'full_vaz_tire_contact.png') });

    // 4. Evening mode with cobalt sky, bloom lamp globes, headlights & wet reflections
    await page.evaluate(() => {
      window.__GAME_DEBUG__.setCameraMode('chase');
      window.__GAME_DEBUG__.setTime('evening');
    });
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(OUT, 'full_evening.png') });
    const desktopFpsEve = await measureFps(page, 35);

    // 5. Full dark-navy interactive map dialog
    await page.evaluate(() => {
      window.__GAME_DEBUG__.setTime('day');
      window.__GAME_DEBUG__.openMap();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(OUT, 'full_map_dialog.png') });
    await page.locator('#btn-close-map').click();

    // 6. Visit all other real landmarks of Bolshoy Istok + capture views
    const lms = await page.evaluate(() => window.__GAME_DEBUG__.getLandmarks());
    for (const id of ['church', 'babushkina', 'kooperativnaya', 'park']) {
      const lm = lms.find((l) => l.id === id);
      if (!lm) continue;
      await page.evaluate(([x, z, yaw]) => window.__GAME_DEBUG__.teleport(x, z, yaw), [lm.spawnX, lm.spawnZ, lm.spawnYaw]);
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(OUT, `full_landmark_${id}.png`) });
    }

    // 7. High-angle distant town view (anti-flicker / horizon continuity)
    await page.evaluate(() => {
      window.__GAME_DEBUG__.teleport(-29.1, -36.2, 1.65);
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__GAME_DEBUG__.setOrbitPose(0.55, 165, 58));
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, 'full_distant_check.png') });

    // 8. Physics test (accel, easy sideways slide, brake, tire contact)
    await page.evaluate(() => window.__GAME_DEBUG__.setCameraMode('chase'));
    const physicsTest = await page.evaluate(() => {
      const d = window.__GAME_DEBUG__;
      d.setInputOverride({ forward: 0, brake: 0, steer: 0, handbrake: false });
      d.stepPhysics(0.6);
      const idle = d.getTelemetry();

      d.setInputOverride({ forward: 1, brake: 0, steer: 0, handbrake: false });
      d.stepPhysics(3.0);
      const afterAccel = d.getTelemetry();

      d.setInputOverride({ forward: 0.75, brake: 0, steer: 1, handbrake: true });
      let peakSlip = 0, slipSpd = 0;
      for (let i = 0; i < 10; i++) {
        d.stepPhysics(0.1);
        const t = d.getTelemetry();
        if (t.driftAngleDeg > peakSlip) { peakSlip = t.driftAngleDeg; slipSpd = t.speedKmh; }
      }
      d.setInputOverride({ forward: 0, brake: 1, steer: 0, handbrake: false });
      let minAfterBrake = 999;
      for (let i = 0; i < 18; i++) {
        d.stepPhysics(0.1);
        const s = d.getTelemetry().speedKmh;
        if (s < minAfterBrake) minAfterBrake = s;
        if (s < 3.0) break;
      }
      const afterBrake = d.getTelemetry();
      const upY = d.getUpY();
      d.setInputOverride(null);
      return {
        idleContacts: idle.wheelContacts,
        tireGapCm: idle.tireGapCm,
        accelSpeedKmh: Number(afterAccel.speedKmh.toFixed(1)),
        peakTurnSlipDeg: Number(peakSlip.toFixed(1)),
        speedDuringTurnKmh: Number(slipSpd.toFixed(1)),
        afterBrakeSpeedKmh: Number(Math.min(afterBrake.speedKmh, minAfterBrake).toFixed(1)),
        uprightUpY: Number(upY.toFixed(3)),
      };
    });

    const surfaces = await page.evaluate(() => window.__GAME_DEBUG__.getSurfaceCount());
    const startStreet = await page.evaluate(() => window.__GAME_DEBUG__.getStreetName());
    const trafficCount = await page.evaluate(() => window.__GAME_DEBUG__.getTrafficCount?.() ?? 0);
    const pedestrianCount = await page.evaluate(() => window.__GAME_DEBUG__.getPedestrianCount?.() ?? 0);
    const tireTrackSegments = await page.evaluate(() => window.__GAME_DEBUG__.getTireTrackSegments?.() ?? 0);

    // 9. Credits page check
    await page.goto(`${url}credits.html`, { waitUntil: 'domcontentloaded' });
    const creditsCount = await page.locator('.card').count();
    await ctx.close();

    // 10. Mobile emulation (390x844, touch, DPR 2, 4x CPU throttle)
    const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2, isMobile: true });
    const mPage = await mCtx.newPage();
    mPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[mobile] ${m.text()}`); });
    mPage.on('pageerror', (e) => pageErrors.push(`[mobile] ${String(e)}`));
    const cdp = await mCtx.newCDPSession(mPage);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await mPage.goto(url, { waitUntil: 'domcontentloaded' });
    await mPage.waitForFunction(() => Boolean(window.__GAME_DEBUG__?.ready && window.__GAME_DEBUG__?.vazLoaded), { timeout: 40000 });
    await mPage.evaluate(() => window.__GAME_DEBUG__.enterGame());
    await mPage.waitForTimeout(800);
    await mPage.screenshot({ path: path.join(OUT, 'full_mobile.png') });
    const mobileFps = await measureFps(mPage, 30);
    const mobileOverflow = await mPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await mCtx.close();

    const report = {
      glBackend: backend,
      initialPayloadMB,
      withEveningLazyMB: Number((totalBytes / 1048576).toFixed(2)),
      largeAssets: big.sort((a, b) => b.kb - a.kb),
      proceduralSurfaces: surfaces,
      startStreet,
      trafficCount,
      pedestrianCount,
      tireTrackSegments,
      creditsCount,
      desktopFpsDay,
      desktopFpsEve,
      mobileFps,
      mobileOverflow,
      physicsTest,
      consoleErrors,
      pageErrors,
      failedReqs,
    };
    console.log(JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(OUT, 'full_report.json'), JSON.stringify(report, null, 2));
    if (consoleErrors.length || pageErrors.length || failedReqs.length || initialPayloadMB > 15) {
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
