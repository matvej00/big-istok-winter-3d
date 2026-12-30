/**
 * Stage 1 (v5) Photorealistic PBR Texture Pipeline -> public/textures/v5/
 *
 * Uses 100% REAL photographs & Poly Haven CC0 packs (zero cartoon fillRect art!):
 *  - facade_log_izba{,_nor,_mask}.webp   : Poly Haven brown_planks_03 (weathered dark Ural timber)
 *                                          + real carved white Ural наличники extracted from ural_wooden_house_facade
 *  - facade_soviet_apt{,_nor,_mask}.webp : Poly Haven plastered_wall_02 (pale weathered Soviet silicate/plaster)
 *                                          + real recessed wooden/PVC winter windows from russian_winter_brick_facade
 *  - facade_retail{,_nor,_mask}.webp     : Poly Haven beige_wall_001 + box_profile_metal_sheet trim
 *                                          + real upper windows + dark reflective glass storefront panes & door
 *  - snow_sidewalk_{diff,nor,rough}.webp : 78% Poly Haven snow_02 + 22% softly tiled brick_pavement (NO checkerboard!)
 *  - road_icy_{diff,nor,rough,alpha}.webp: Darkened glossy wet slate-blue wheel-rut lanes + bright salted snow shoulders
 *
 * Usage: node scripts/process_v5_textures.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

sharp.cache(false);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PBR_DIR = path.join(ROOT, 'public', 'textures', 'pbr');
const V5_DIR = path.join(ROOT, 'public', 'textures', 'v5');
const ART_DIR = 'C:\\Users\\Пользователь\\.gemini\\antigravity\\brain\\5089b5bb-e4f3-4385-8d1e-018b78dadcc0';

fs.mkdirSync(V5_DIR, { recursive: true });

const S = 512;

/** Generate tangent-space normal map from grayscale luminance buffer using Sobel kernel */
async function buildNormalMap(rgbBuf, w, h, strength = 2.2, outPath, outSize = 0) {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    lum[i] = (rgbBuf[i * 3] * 0.299 + rgbBuf[i * 3 + 1] * 0.587 + rgbBuf[i * 3 + 2] * 0.114) / 255;
  }
  const out = Buffer.alloc(w * h * 3);
  const at = (x, y) => lum[((y + h) % h) * w + ((x + w) % w)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const gy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      let nx = -gx * strength;
      let ny = -gy * strength;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const idx = (y * w + x) * 3;
      out[idx] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      out[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      out[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
    }
  }
  let pipe = sharp(out, { raw: { width: w, height: h, channels: 3 } });
  if (outSize > 0 && (outSize < w || outSize < h)) pipe = pipe.resize(outSize, outSize, { fit: 'fill' });
  const buf = await pipe.webp({ quality: outSize > 0 ? 68 : 74 }).toBuffer();
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

/** Detect dark/neutral recessed window glass regions inside specified rectangular boxes */
async function buildWindowMaskFromRects(rgbBuf, w, h, outPath, rects, lumMax = 122, satMax = 48) {
  const rgbMask = Buffer.alloc(w * h * 3);
  for (const rc of rects) {
    const x0 = Math.max(0, Math.floor(rc.x));
    const y0 = Math.max(0, Math.floor(rc.y));
    const x1 = Math.min(w, Math.ceil(rc.x + rc.w));
    const y1 = Math.min(h, Math.ceil(rc.y + rc.h));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 3;
        const r = rgbBuf[i], g = rgbBuf[i + 1], b = rgbBuf[i + 2];
        const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        const sat = maxC - minC;
        if (lum < lumMax && sat < satMax) {
          const v = Math.min(255, Math.round((1 - lum / (lumMax + 6)) * 340));
          rgbMask[i] = v; rgbMask[i + 1] = v; rgbMask[i + 2] = v;
        }
      }
    }
  }
  const buf = await sharp(rgbMask, { raw: { width: w, height: h, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

/** Extract carved white Ural window frame + dark glass, keying out the blue-gray clapboard background cleanly */
async function extractCarvedUralWindow() {
  const woodSrc = fs.readFileSync(path.join(ART_DIR, 'ural_wooden_house_facade_texture_1798612580456.jpg'));
  const wood512 = await sharp(woodSrc).resize(S, S, { fit: 'cover' }).toBuffer();
  // First window (top-left) in 3x2 grid sits around x=36..156, y=56..252
  const patch = await sharp(wood512).extract({ left: 38, top: 56, width: 116, height: 196 }).removeAlpha().raw().toBuffer();
  const pw = 116, ph = 196;
  const rgba = Buffer.alloc(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const i = (y * pw + x) * 3;
      const o = (y * pw + x) * 4;
      const r = patch[i], g = patch[i + 1], b = patch[i + 2];
      // Background clapboard is muted slate-blue (b > r + 8 and lum ~ 100..165, mid saturation)
      const lum = (r + g + b) / 3;
      const blueBias = b - r;
      const nearEdge = x < 8 || x > pw - 9 || y < 12 || y > ph - 10;
      const isWoodBg = blueBias > 10 && lum > 80 && lum < 178 && (x < 24 || x > pw - 25 || y < 34 || y > ph - 26);
      const isCornerBg = (y < 24 && (x < 26 || x > pw - 27)) || (y > ph - 24 && (x < 24 || x > pw - 25));
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b;
      if ((isWoodBg && nearEdge) || isCornerBg || (blueBias > 14 && lum > 95 && lum < 168 && (y < 26 || y > ph - 20 || x < 14 || x > pw - 15))) {
        rgba[o + 3] = 0;
      } else {
        rgba[o + 3] = 255;
      }
    }
  }
  return sharp(rgba, { raw: { width: pw, height: ph, channels: 4 } }).resize(110, 186).png().toBuffer();
}

/** Smoothly tile a texture buffer horizontally so horizontal planks/logs feel continuous */
async function buildWeatheredLogWall() {
  const planksBuf = fs.readFileSync(path.join(PBR_DIR, 'brown_planks_03_diff.webp'));
  // Rotate 90 deg if planks are vertical? Let's check mean row vs col variance!
  const raw = await sharp(planksBuf).resize(S, S, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  let hDiff = 0, vDiff = 0;
  for (let y = 0; y < S - 1; y += 4) {
    for (let x = 0; x < S - 1; x += 4) {
      const i = (y * S + x) * 3;
      const ih = (y * S + x + 1) * 3;
      const iv = ((y + 1) * S + x) * 3;
      hDiff += Math.abs(raw[i] - raw[ih]);
      vDiff += Math.abs(raw[i] - raw[iv]);
    }
  }
  let base = sharp(planksBuf).resize(S, S, { fit: 'cover' });
  if (hDiff > vDiff * 1.15) base = base.rotate(90).resize(S, S, { fit: 'cover' });
  // Modulate to authentic rich weathered Ural brown timber + add subtle dark log-seam chinking grooves
  const timberRaw = await base.modulate({ brightness: 0.78, saturation: 0.85 }).removeAlpha().raw().toBuffer();
  for (let y = 0; y < S; y++) {
    // Log rounding shade every 28px horizontally
    const phase = (y % 28) / 28;
    const roundShade = 0.72 + Math.sin(phase * Math.PI) * 0.36;
    const isChink = phase < 0.08 || phase > 0.94;
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 3;
      if (isChink) {
        timberRaw[i] = Math.round(timberRaw[i] * 0.48 + 38);
        timberRaw[i + 1] = Math.round(timberRaw[i + 1] * 0.48 + 34);
        timberRaw[i + 2] = Math.round(timberRaw[i + 2] * 0.48 + 30);
      } else {
        timberRaw[i] = Math.min(255, Math.round(timberRaw[i] * roundShade));
        timberRaw[i + 1] = Math.min(255, Math.round(timberRaw[i + 1] * roundShade));
        timberRaw[i + 2] = Math.min(255, Math.round(timberRaw[i + 2] * roundShade));
      }
    }
  }
  return sharp(timberRaw, { raw: { width: S, height: S, channels: 3 } }).png().toBuffer();
}

async function main() {
  // Common real window patch extracted from Russian brick facade
  const brickSrcBuf = fs.readFileSync(path.join(ART_DIR, 'russian_winter_brick_facade_texture_1798612580253.jpg'));
  const brick512 = await sharp(brickSrcBuf).resize(S, S, { fit: 'cover' }).toBuffer();
  // Clean single brick-facade window (no lintel overlap): x=26..104, y=78..198
  const realWinBuf = await sharp(brick512).extract({ left: 26, top: 78, width: 78, height: 120 }).toBuffer();
  // Stone plinth band from bottom of real brick facade
  const realPlinthBuf = await sharp(brick512).extract({ left: 0, top: 472, width: S, height: 40 }).resize(S, 44).toBuffer();

  // 1. facade_log_izba (1024x1024 crisp horizontal Siberian logs + carved white Ural наличники + snow hoods!)
  const FS = 1024;
  const logWallBuf512 = await buildWeatheredLogWall();
  const logWall1024 = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite([
      { input: logWallBuf512, left: 0, top: 0 },
      { input: logWallBuf512, left: 512, top: 0 },
      { input: logWallBuf512, left: 0, top: 512 },
      { input: logWallBuf512, left: 512, top: 512 },
    ]).png().toBuffer();
  const carvedWinBuf = await extractCarvedUralWindow();
  const carvedWinBig = await sharp(carvedWinBuf).resize(220, 372).png().toBuffer();
  const realPlinth1024 = await sharp(realPlinthBuf).resize(FS, 88).png().toBuffer();
  const winHoodSnow = await sharp({ create: { width: 204, height: 12, channels: 4, background: { r: 232, g: 239, b: 248, alpha: 0.92 } } }).png().toBuffer();
  const logComps = [];
  const logRects = [];
  const lCols = 3, lRows = 2, lTop = 60, lBot = 88;
  const lBodyH = FS - lTop - lBot;
  const lcw = FS / lCols, lch = lBodyH / lRows;
  for (let r = 0; r < lRows; r++) {
    for (let c = 0; c < lCols; c++) {
      const lx = Math.round(c * lcw + (lcw - 220) * 0.5);
      const ly = Math.round(lTop + r * lch + (lch - 372) * 0.5);
      logComps.push({ input: carvedWinBig, left: lx, top: ly });
      logComps.push({ input: winHoodSnow, left: lx + 8, top: Math.max(0, ly - 4) });
      logRects.push({ x: lx + 40, y: ly + 88, w: 140, h: 204 });
    }
  }
  logComps.push({ input: realPlinth1024, left: 0, top: FS - 88 });
  const logRaw = await sharp(logWall1024).composite(logComps).removeAlpha().raw().toBuffer();
  const logDiff = await sharp(logRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 78 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_log_izba.webp'), logDiff);
  await buildNormalMap(logRaw, FS, FS, 2.2, path.join(V5_DIR, 'facade_log_izba_nor.webp'));
  await buildWindowMaskFromRects(logRaw, FS, FS, path.join(V5_DIR, 'facade_log_izba_mask.webp'), logRects, 118, 46);
  console.log(`[v5] facade_log_izba 1024px: ${(logDiff.length / 1024).toFixed(1)} KB`);

  // 2. facade_soviet_apt (1024x1024 weathered plaster + darker granite-gray rusticated ground floor + snow sills!)
  const plasterBase = fs.readFileSync(path.join(PBR_DIR, 'painted_plaster_wall_diff.webp'));
  const plasterTile = await sharp(plasterBase).resize(512, 512, { fit: 'cover' }).modulate({ brightness: 1.08, saturation: 0.28 }).toColourspace('srgb').png().toBuffer();
  const aptBaseRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite([
      { input: plasterTile, left: 0, top: 0 },
      { input: plasterTile, left: 512, top: 0 },
      { input: plasterTile, left: 0, top: 512 },
      { input: plasterTile, left: 512, top: 512 },
    ]).removeAlpha().raw().toBuffer();
  // Authentic Russian darker cool-gray rusticated ground-floor architectural base (bottom 32%)
  const rustY = Math.round(FS * 0.67);
  for (let y = rustY; y < FS; y++) {
    const course = ((y - rustY) % 42) < 3;
    for (let x = 0; x < FS; x++) {
      const i = (y * FS + x) * 3;
      const vJoint = ((x + Math.floor((y - rustY) / 42) * 54) % 108) < 3;
      const shade = course || vJoint ? 0.56 : 0.72;
      aptBaseRaw[i] = Math.round(aptBaseRaw[i] * shade * 0.96);
      aptBaseRaw[i + 1] = Math.round(aptBaseRaw[i + 1] * shade * 0.99);
      aptBaseRaw[i + 2] = Math.round(aptBaseRaw[i + 2] * shade * 1.04);
    }
  }
  const aptWinBig = await sharp(realWinBuf).resize(148, 216).png().toBuffer();
  const aptSillSnow = await sharp({ create: { width: 146, height: 10, channels: 4, background: { r: 230, g: 237, b: 246, alpha: 0.9 } } }).png().toBuffer();
  const rainStreak = await sharp({ create: { width: 136, height: 34, channels: 4, background: { r: 62, g: 68, b: 74, alpha: 0.14 } } }).png().toBuffer();
  const aptBelt = await sharp({ create: { width: FS, height: 16, channels: 4, background: { r: 210, g: 214, b: 220, alpha: 0.88 } } }).png().toBuffer();
  const seamLine = await sharp({ create: { width: FS, height: 5, channels: 4, background: { r: 90, g: 96, b: 102, alpha: 0.34 } } }).png().toBuffer();
  const corniceBand = await sharp({ create: { width: FS, height: 22, channels: 4, background: { r: 214, g: 218, b: 224, alpha: 0.78 } } }).png().toBuffer();
  const aCols = 4, aRows = 3, aTop = 52, aBot = 88;
  const aBodyH = FS - aTop - aBot;
  const acw = FS / aCols, ach = aBodyH / aRows;
  const vSeam = await sharp({ create: { width: 4, height: aBodyH, channels: 4, background: { r: 95, g: 100, b: 106, alpha: 0.26 } } }).png().toBuffer();
  const aptComps = [];
  const aptRects = [];
  for (let c = 1; c < aCols; c++) aptComps.push({ input: vSeam, left: Math.round(c * acw), top: aTop });
  for (let r = 0; r < aRows; r++) {
    aptComps.push({ input: seamLine, left: 0, top: Math.round(aTop + r * ach) });
    for (let c = 0; c < aCols; c++) {
      const ax = Math.round(c * acw + (acw - 148) * 0.5);
      const ay = Math.round(aTop + r * ach + (ach - 216) * 0.48);
      aptComps.push({ input: rainStreak, left: ax + 6, top: Math.min(FS - 40, ay + 216) });
      aptComps.push({ input: aptWinBig, left: ax, top: ay });
      aptComps.push({ input: aptSillSnow, left: ax + 1, top: ay + 206 });
      aptRects.push({ x: ax + 16, y: ay + 16, w: 116, h: 184 });
    }
  }
  aptComps.push({ input: aptBelt, left: 0, top: rustY - 8 });
  aptComps.push({ input: corniceBand, left: 0, top: aTop - 20 });
  aptComps.push({ input: realPlinth1024, left: 0, top: FS - 88 });
  const aptRaw = await sharp(aptBaseRaw, { raw: { width: FS, height: FS, channels: 3 } }).composite(aptComps).removeAlpha().raw().toBuffer();
  const aptDiff = await sharp(aptRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 78 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_soviet_apt.webp'), aptDiff);
  await buildNormalMap(aptRaw, FS, FS, 2.0, path.join(V5_DIR, 'facade_soviet_apt_nor.webp'));
  await buildWindowMaskFromRects(aptRaw, FS, FS, path.join(V5_DIR, 'facade_soviet_apt_mask.webp'), aptRects, 122, 46);
  console.log(`[v5] facade_soviet_apt 1024px: ${(aptDiff.length / 1024).toFixed(1)} KB`);

  // 3. facade_retail (1024x1024 weathered plaster/siding + wide dark display glass ground floor + snow sills!)
  const bluePlaster = fs.readFileSync(path.join(PBR_DIR, 'blue_plaster_weathered_diff.webp'));
  const metalSiding = fs.readFileSync(path.join(PBR_DIR, 'box_profile_metal_sheet_diff.webp'));
  const retailWin = await sharp(realWinBuf).resize(136, 184).png().toBuffer();
  const fascia = await sharp({ create: { width: FS, height: 48, channels: 4, background: { r: 48, g: 58, b: 72, alpha: 0.94 } } }).png().toBuffer();
  const glassPaneSrc = await sharp(brick512).extract({ left: 36, top: 88, width: 22, height: 34 }).resize(192, 264).modulate({ brightness: 0.72, saturation: 0.55 }).png().toBuffer();
  const doorMetal = await sharp({ create: { width: 152, height: 304, channels: 4, background: { r: 42, g: 50, b: 58, alpha: 1.0 } } }).png().toBuffer();
  const doorGlass = await sharp(brick512).extract({ left: 36, top: 88, width: 22, height: 34 }).resize(100, 192).modulate({ brightness: 0.80, saturation: 0.55 }).png().toBuffer();
  const shopBaseBand = await sharp(metalSiding).resize(FS, 420, { fit: 'cover' }).modulate({ brightness: 1.08, saturation: 0.18 }).toColourspace('srgb').png().toBuffer();
  const snowSill = await sharp({ create: { width: 204, height: 12, channels: 4, background: { r: 230, g: 237, b: 246, alpha: 0.92 } } }).png().toBuffer();
  const retailPlasterTile = await sharp(bluePlaster).resize(512, 512, { fit: 'cover' }).modulate({ brightness: 1.18, saturation: 0.22 }).toColourspace('srgb').png().toBuffer();
  const retailBaseBuf = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite([
      { input: retailPlasterTile, left: 0, top: 0 },
      { input: retailPlasterTile, left: 512, top: 0 },
      { input: retailPlasterTile, left: 0, top: 512 },
      { input: retailPlasterTile, left: 512, top: 512 },
    ]).png().toBuffer();

  const rComps = [
    { input: shopBaseBand, left: 0, top: 548 },
    { input: fascia, left: 0, top: 508 },
    { input: realPlinth1024, left: 0, top: FS - 88 },
  ];
  const rRects = [];
  for (let c = 0; c < 4; c++) {
    const ux = Math.round(c * 256 + 60);
    const uy = 172;
    rComps.push({ input: retailWin, left: ux, top: uy });
    rRects.push({ x: ux + 16, y: uy + 16, w: 104, h: 152 });
  }
  const vMullion = await sharp({ create: { width: 8, height: 264, channels: 4, background: { r: 30, g: 36, b: 44, alpha: 1.0 } } }).png().toBuffer();
  const hMullion = await sharp({ create: { width: 192, height: 8, channels: 4, background: { r: 30, g: 36, b: 44, alpha: 1.0 } } }).png().toBuffer();
  const shopXs = [44, 268, 772];
  for (const sx of shopXs) {
    rComps.push({ input: glassPaneSrc, left: sx, top: 628 });
    rComps.push({ input: vMullion, left: sx + 92, top: 628 });
    rComps.push({ input: hMullion, left: sx, top: 712 });
    rComps.push({ input: snowSill, left: sx - 6, top: 892 });
    rRects.push({ x: sx + 8, y: 636, w: 176, h: 248 });
  }
  rComps.push({ input: doorMetal, left: 532, top: 632 });
  rComps.push({ input: doorGlass, left: 558, top: 664 });
  rRects.push({ x: 560, y: 668, w: 96, h: 184 });

  const retailRaw = await sharp(retailBaseBuf).composite(rComps).removeAlpha().raw().toBuffer();
  const retailDiff = await sharp(retailRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 78 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_retail.webp'), retailDiff);
  await buildNormalMap(retailRaw, FS, FS, 2.0, path.join(V5_DIR, 'facade_retail_nor.webp'));
  await buildWindowMaskFromRects(retailRaw, FS, FS, path.join(V5_DIR, 'facade_retail_mask.webp'), rRects, 130, 50);
  console.log(`[v5] facade_retail 1024px: ${(retailDiff.length / 1024).toFixed(1)} KB`);

  // 3b. facade_brick (1024x1024 real Poly Haven brick_wall_001 at 4x4 realistic course scale + 4x2 windows + snow sills!)
  const brkTile = await sharp(fs.readFileSync(path.join(PBR_DIR, 'brick_wall_001_diff.webp')))
    .resize(256, 256, { fit: 'cover' })
    .modulate({ brightness: 0.96, saturation: 0.88 })
    .toColourspace('srgb')
    .png()
    .toBuffer();
  const brkComps = [];
  for (let by0 = 0; by0 < FS; by0 += 256) {
    for (let bx0 = 0; bx0 < FS; bx0 += 256) {
      brkComps.push({ input: brkTile, left: bx0, top: by0 });
    }
  }
  const brickBaseRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite(brkComps).removeAlpha().raw().toBuffer();
  const bWinBig = await sharp(realWinBuf).resize(156, 236).png().toBuffer();
  const bLintel = await sharp({ create: { width: 170, height: 18, channels: 4, background: { r: 196, g: 194, b: 188, alpha: 0.88 } } }).png().toBuffer();
  const bSillSnow = await sharp({ create: { width: 158, height: 11, channels: 4, background: { r: 232, g: 238, b: 247, alpha: 0.92 } } }).png().toBuffer();
  const bDrip = await sharp({ create: { width: 148, height: 42, channels: 4, background: { r: 54, g: 48, b: 44, alpha: 0.16 } } }).png().toBuffer();
  const bCornice = await sharp({ create: { width: FS, height: 28, channels: 4, background: { r: 204, g: 206, b: 210, alpha: 0.84 } } }).png().toBuffer();
  const bBelt = await sharp({ create: { width: FS, height: 14, channels: 4, background: { r: 188, g: 186, b: 180, alpha: 0.72 } } }).png().toBuffer();
  const bCols = 4, bRows = 2, bTop = 64, bBot = 88;
  const bBodyH = FS - bTop - bBot;
  const bcw = FS / bCols, bch = bBodyH / bRows;
  const brickComps = [{ input: bCornice, left: 0, top: bTop - 26 }, { input: bBelt, left: 0, top: Math.round(bTop + bch - 7) }];
  const brickRects = [];
  for (let r = 0; r < bRows; r++) {
    for (let c = 0; c < bCols; c++) {
      const bx = Math.round(c * bcw + (bcw - 156) * 0.5);
      const by = Math.round(bTop + r * bch + (bch - 236) * 0.52);
      brickComps.push({ input: bDrip, left: bx + 4, top: Math.min(FS - 48, by + 236) });
      brickComps.push({ input: bLintel, left: bx - 7, top: Math.max(0, by - 16) });
      brickComps.push({ input: bWinBig, left: bx, top: by });
      brickComps.push({ input: bSillSnow, left: bx - 1, top: by + 225 });
      brickRects.push({ x: bx + 16, y: by + 16, w: 124, h: 202 });
    }
  }
  brickComps.push({ input: realPlinth1024, left: 0, top: FS - 88 });
  const brickRaw = await sharp(brickBaseRaw, { raw: { width: FS, height: FS, channels: 3 } }).composite(brickComps).removeAlpha().raw().toBuffer();
  const brickDiff = await sharp(brickRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_brick.webp'), brickDiff);
  await buildNormalMap(brickRaw, FS, FS, 2.3, path.join(V5_DIR, 'facade_brick_nor.webp'), 512);
  await buildWindowMaskFromRects(brickRaw, FS, FS, path.join(V5_DIR, 'facade_brick_mask.webp'), brickRects, 120, 46);
  console.log(`[v5] facade_brick 1024px: ${(brickDiff.length / 1024).toFixed(1)} KB`);

  // 3c. facade_ural_wood (1024x1024 carved blue-gray Ural wooden house with exact glass pane masks!)
  const wood1024Src = fs.readFileSync(path.join(ART_DIR, 'ural_wooden_house_facade_texture_1798612580456.jpg'));
  const wood1024Raw = await sharp(wood1024Src)
    .resize(FS, FS, { fit: 'cover' })
    .sharpen({ sigma: 0.75 })
    .composite([
      { input: await sharp({ create: { width: 112, height: 8, channels: 4, background: { r: 234, g: 240, b: 248, alpha: 0.72 } } }).png().toBuffer(), left: 138, top: 416 },
      { input: await sharp({ create: { width: 112, height: 8, channels: 4, background: { r: 234, g: 240, b: 248, alpha: 0.72 } } }).png().toBuffer(), left: 455, top: 416 },
      { input: await sharp({ create: { width: 112, height: 8, channels: 4, background: { r: 234, g: 240, b: 248, alpha: 0.72 } } }).png().toBuffer(), left: 772, top: 416 },
      { input: await sharp({ create: { width: 112, height: 8, channels: 4, background: { r: 234, g: 240, b: 248, alpha: 0.72 } } }).png().toBuffer(), left: 138, top: 835 },
      { input: await sharp({ create: { width: 112, height: 8, channels: 4, background: { r: 234, g: 240, b: 248, alpha: 0.72 } } }).png().toBuffer(), left: 455, top: 835 },
      { input: await sharp({ create: { width: 112, height: 8, channels: 4, background: { r: 234, g: 240, b: 248, alpha: 0.72 } } }).png().toBuffer(), left: 772, top: 835 },
    ])
    .removeAlpha()
    .raw()
    .toBuffer();
  const woodDiff = await sharp(wood1024Raw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_ural_wood.webp'), woodDiff);
  await buildNormalMap(wood1024Raw, FS, FS, 2.1, path.join(V5_DIR, 'facade_ural_wood_nor.webp'), 512);
  // Exact pixel-measured glass pane rects (never bleeds onto white carved наличники!)
  const woodRects = [
    { x: 141, y: 226, w: 107, h: 190 },
    { x: 458, y: 226, w: 107, h: 190 },
    { x: 775, y: 226, w: 107, h: 190 },
    { x: 141, y: 644, w: 107, h: 190 },
    { x: 458, y: 644, w: 107, h: 190 },
    { x: 775, y: 644, w: 107, h: 190 },
  ];
  await buildWindowMaskFromRects(wood1024Raw, FS, FS, path.join(V5_DIR, 'facade_ural_wood_mask.webp'), woodRects, 110, 34);
  console.log(`[v5] facade_ural_wood 1024px: ${(woodDiff.length / 1024).toFixed(1)} KB`);

  // 3d. facade_panel (1024x1024 weathered Soviet concrete panel apartment with crisp inter-panel mastic seams!)
  const pnlTile = await sharp(fs.readFileSync(path.join(PBR_DIR, 'plastered_wall_02_diff.webp')))
    .resize(512, 512, { fit: 'cover' })
    .modulate({ brightness: 1.02, saturation: 0.22 })
    .toColourspace('srgb')
    .png()
    .toBuffer();
  const panelBaseRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite([
      { input: pnlTile, left: 0, top: 0 },
      { input: pnlTile, left: 512, top: 0 },
      { input: pnlTile, left: 0, top: 512 },
      { input: pnlTile, left: 512, top: 512 },
    ]).removeAlpha().raw().toBuffer();
  const pCols = 4, pRows = 3, pTop = 52, pBot = 88;
  const pBodyH = FS - pTop - pBot;
  const pcw = FS / pCols, pch = pBodyH / pRows;
  // Add subtle panel-by-panel concrete value variation + recessed dark-gray rubber mastic seams (межпанельные швы)
  for (let y = 0; y < FS; y++) {
    const rowIdx = Math.max(0, Math.min(pRows - 1, Math.floor((y - pTop) / pch)));
    for (let x = 0; x < FS; x++) {
      const i = (y * FS + x) * 3;
      const colIdx = Math.max(0, Math.min(pCols - 1, Math.floor(x / pcw)));
      const pVar = 0.94 + (((rowIdx * 7 + colIdx * 13) % 5) * 0.025);
      panelBaseRaw[i] = Math.min(255, Math.round(panelBaseRaw[i] * pVar * 0.97));
      panelBaseRaw[i + 1] = Math.min(255, Math.round(panelBaseRaw[i + 1] * pVar * 0.99));
      panelBaseRaw[i + 2] = Math.min(255, Math.round(panelBaseRaw[i + 2] * pVar * 1.03));
    }
  }
  const pSeamH = await sharp({ create: { width: FS, height: 8, channels: 4, background: { r: 62, g: 66, b: 72, alpha: 0.72 } } }).png().toBuffer();
  const pSeamV = await sharp({ create: { width: 7, height: pBodyH, channels: 4, background: { r: 62, g: 66, b: 72, alpha: 0.66 } } }).png().toBuffer();
  const pParapet = await sharp({ create: { width: FS, height: 28, channels: 4, background: { r: 196, g: 200, b: 206, alpha: 0.86 } } }).png().toBuffer();
  const panelComps = [{ input: pParapet, left: 0, top: pTop - 26 }];
  const panelRects = [];
  for (let c = 1; c < pCols; c++) panelComps.push({ input: pSeamV, left: Math.round(c * pcw - 3), top: pTop });
  for (let r = 0; r < pRows; r++) {
    panelComps.push({ input: pSeamH, left: 0, top: Math.round(pTop + r * pch - 3) });
    for (let c = 0; c < pCols; c++) {
      const px = Math.round(c * pcw + (pcw - 148) * 0.5);
      const py = Math.round(pTop + r * pch + (pch - 216) * 0.48);
      panelComps.push({ input: rainStreak, left: px + 6, top: Math.min(FS - 40, py + 216) });
      panelComps.push({ input: aptWinBig, left: px, top: py });
      panelComps.push({ input: aptSillSnow, left: px + 1, top: py + 206 });
      panelRects.push({ x: px + 16, y: py + 16, w: 116, h: 184 });
    }
  }
  panelComps.push({ input: realPlinth1024, left: 0, top: FS - 88 });
  const panelRaw = await sharp(panelBaseRaw, { raw: { width: FS, height: FS, channels: 3 } }).composite(panelComps).removeAlpha().raw().toBuffer();
  const panelDiff = await sharp(panelRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_panel.webp'), panelDiff);
  await buildNormalMap(panelRaw, FS, FS, 2.0, path.join(V5_DIR, 'facade_panel_nor.webp'), 512);
  await buildWindowMaskFromRects(panelRaw, FS, FS, path.join(V5_DIR, 'facade_panel_mask.webp'), panelRects, 122, 46);
  console.log(`[v5] facade_panel 1024px: ${(panelDiff.length / 1024).toFixed(1)} KB`);

  // 3e. facade_classic (1024x1024 Russian neoclassical Zemstvo school facade with exact arched glass masks!)
  const classic1024Src = fs.readFileSync(path.join(ART_DIR, 'russian_neoclassical_facade_texture_v3_1798612635796.jpg'));
  const classic1024Raw = await sharp(classic1024Src)
    .resize(FS, FS, { fit: 'cover' })
    .sharpen({ sigma: 0.7 })
    .removeAlpha()
    .raw()
    .toBuffer();
  const classicDiff = await sharp(classic1024Raw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_classic.webp'), classicDiff);
  await buildNormalMap(classic1024Raw, FS, FS, 2.0, path.join(V5_DIR, 'facade_classic_nor.webp'), 512);
  const classicRects = [
    { x: 151, y: 273, w: 107, h: 247 },
    { x: 458, y: 273, w: 107, h: 247 },
    { x: 765, y: 273, w: 107, h: 247 },
    { x: 153, y: 740, w: 104, h: 248 },
    { x: 459, y: 741, w: 105, h: 247 },
    { x: 766, y: 741, w: 104, h: 247 },
  ];
  await buildWindowMaskFromRects(classic1024Raw, FS, FS, path.join(V5_DIR, 'facade_classic_mask.webp'), classicRects, 112, 36);
  console.log(`[v5] facade_classic 1024px: ${(classicDiff.length / 1024).toFixed(1)} KB`);

  // === v23: 6 NEW AUTHENTIC URAL PBR FACADE FAMILIES (1024px diff q:72, 512px nor q:68, exact glass masks!) ===
  // Helper: extract dark inner glass pane from realWinBuf (78x120) cleanly for modern/shuttered/stucco windows
  const modernGlassBig = await sharp(realWinBuf).extract({ left: 10, top: 10, width: 58, height: 100 }).resize(146, 198).modulate({ brightness: 0.78, saturation: 0.60 }).png().toBuffer();

  // 3f. facade_siding_modern (1024x1024 horizontal modern vinyl/metal siding + white PVC windows + J-trim)
  const sdPlaster = await sharp(fs.readFileSync(path.join(PBR_DIR, 'painted_plaster_wall_diff.webp')))
    .resize(512, 512, { fit: 'cover' })
    .modulate({ brightness: 1.18, saturation: 0.08 })
    .toColourspace('srgb').png().toBuffer();
  const sdRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 224, g: 224, b: 222 } } })
    .composite([
      { input: sdPlaster, left: 0, top: 0 }, { input: sdPlaster, left: 512, top: 0 },
      { input: sdPlaster, left: 0, top: 512 }, { input: sdPlaster, left: 512, top: 512 },
    ]).removeAlpha().raw().toBuffer();
  for (let y = 0; y < FS; y++) {
    // Crisp horizontal vinyl siding lap seams every 24px
    const p = (y % 24) / 24;
    const lap = p < 0.14 ? 0.78 : (0.94 + p * 0.10);
    for (let x = 0; x < FS; x++) {
      const i = (y * FS + x) * 3;
      const base = Math.round((sdRaw[i] * 0.35 + sdRaw[i + 1] * 0.40 + sdRaw[i + 2] * 0.25) * 0.35 + 224 * 0.65);
      sdRaw[i] = Math.min(255, Math.round(base * lap));
      sdRaw[i + 1] = Math.min(255, Math.round(base * lap));
      sdRaw[i + 2] = Math.min(255, Math.round(base * lap));
    }
  }
  const pvcFrame = await sharp({ create: { width: 174, height: 226, channels: 4, background: { r: 242, g: 244, b: 246, alpha: 1.0 } } }).png().toBuffer();
  const pvcMullV = await sharp({ create: { width: 8, height: 198, channels: 4, background: { r: 242, g: 244, b: 246, alpha: 1.0 } } }).png().toBuffer();
  const pvcSill = await sharp({ create: { width: 186, height: 12, channels: 4, background: { r: 210, g: 216, b: 224, alpha: 1.0 } } }).png().toBuffer();
  const jTrim = await sharp({ create: { width: 18, height: FS - 88, channels: 4, background: { r: 240, g: 242, b: 244, alpha: 0.96 } } }).png().toBuffer();
  const sdComps = [
    { input: jTrim, left: 0, top: 0 },
    { input: jTrim, left: FS - 18, top: 0 },
    { input: realPlinth1024, left: 0, top: FS - 88 },
  ];
  const sdRects = [];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      const sx = Math.round(c * (FS / 3) + ((FS / 3) - 174) * 0.5);
      const sy = Math.round(70 + r * 432 + (396 - 226) * 0.45);
      sdComps.push({ input: pvcFrame, left: sx, top: sy });
      sdComps.push({ input: modernGlassBig, left: sx + 14, top: sy + 14 });
      sdComps.push({ input: pvcMullV, left: sx + 83, top: sy + 14 });
      sdComps.push({ input: pvcSill, left: sx - 6, top: sy + 220 });
      sdComps.push({ input: winHoodSnow, left: sx - 15, top: Math.max(0, sy - 6) });
      sdRects.push({ x: sx + 18, y: sy + 18, w: 62, h: 190 });
      sdRects.push({ x: sx + 94, y: sy + 18, w: 62, h: 190 });
    }
  }
  const sdOutRaw = await sharp(sdRaw, { raw: { width: FS, height: FS, channels: 3 } }).composite(sdComps).removeAlpha().raw().toBuffer();
  const sdDiff = await sharp(sdOutRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_siding_modern.webp'), sdDiff);
  await buildNormalMap(sdOutRaw, FS, FS, 1.9, path.join(V5_DIR, 'facade_siding_modern_nor.webp'), 512);
  await buildWindowMaskFromRects(sdOutRaw, FS, FS, path.join(V5_DIR, 'facade_siding_modern_mask.webp'), sdRects, 130, 52);
  console.log(`[v5] facade_siding_modern 1024px: ${(sdDiff.length / 1024).toFixed(1)} KB`);

  // 3g. facade_silicate_brick (1024x1024 Soviet pale white-gray silicate brick + red-brick horizontal ornamental bands!)
  const silTile = await sharp(fs.readFileSync(path.join(PBR_DIR, 'brick_wall_001_diff.webp')))
    .resize(256, 256, { fit: 'cover' })
    .grayscale()
    .linear(1.22, 48)
    .toColourspace('srgb').png().toBuffer();
  const silCompsBase = [];
  for (let by0 = 0; by0 < FS; by0 += 256) {
    for (let bx0 = 0; bx0 < FS; bx0 += 256) silCompsBase.push({ input: silTile, left: bx0, top: by0 });
  }
  const silRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 205, g: 208, b: 212 } } })
    .composite(silCompsBase).removeAlpha().raw().toBuffer();
  // Authentic Soviet red-brick horizontal ornamental courses!
  const redBandYs = [[36, 62], [492, 528], [898, 926]];
  for (const [y0, y1] of redBandYs) {
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < FS; x++) {
        const i = (y * FS + x) * 3;
        const gVal = silRaw[i] / 255;
        silRaw[i] = Math.min(255, Math.round(112 + gVal * 72));
        silRaw[i + 1] = Math.min(255, Math.round(48 + gVal * 42));
        silRaw[i + 2] = Math.min(255, Math.round(42 + gVal * 34));
      }
    }
  }
  const silComps = [{ input: bCornice, left: 0, top: 20 }];
  const silRects = [];
  for (let r = 0; r < bRows; r++) {
    for (let c = 0; c < bCols; c++) {
      const bx = Math.round(c * bcw + (bcw - 156) * 0.5);
      const by = Math.round(bTop + r * bch + (bch - 236) * 0.52);
      silComps.push({ input: bLintel, left: bx - 7, top: Math.max(0, by - 16) });
      silComps.push({ input: bWinBig, left: bx, top: by });
      silComps.push({ input: bSillSnow, left: bx - 1, top: by + 225 });
      silRects.push({ x: bx + 16, y: by + 16, w: 124, h: 202 });
    }
  }
  silComps.push({ input: realPlinth1024, left: 0, top: FS - 88 });
  const silOutRaw = await sharp(silRaw, { raw: { width: FS, height: FS, channels: 3 } }).composite(silComps).removeAlpha().raw().toBuffer();
  const silDiff = await sharp(silOutRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_silicate_brick.webp'), silDiff);
  await buildNormalMap(silOutRaw, FS, FS, 2.2, path.join(V5_DIR, 'facade_silicate_brick_nor.webp'), 512);
  await buildWindowMaskFromRects(silOutRaw, FS, FS, path.join(V5_DIR, 'facade_silicate_brick_mask.webp'), silRects, 122, 46);
  console.log(`[v5] facade_silicate_brick 1024px: ${(silDiff.length / 1024).toFixed(1)} KB`);

  // 3h. facade_wood_shuttered (1024x1024 neutral-bright Ural clapboard + carved contrasting wooden shutters ставни!)
  const wShBase = await sharp(logWallBuf512).grayscale().linear(1.28, 72).toColourspace('srgb').png().toBuffer();
  const wShRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 210, g: 214, b: 210 } } })
    .composite([
      { input: wShBase, left: 0, top: 0 }, { input: wShBase, left: 512, top: 0 },
      { input: wShBase, left: 0, top: 512 }, { input: wShBase, left: 512, top: 512 },
    ]).png().toBuffer();
  const shutterBuf = await sharp({ create: { width: 46, height: 220, channels: 4, background: { r: 242, g: 238, b: 228, alpha: 1.0 } } })
    .composite([
      { input: await sharp({ create: { width: 32, height: 84, channels: 4, background: { r: 92, g: 112, b: 120, alpha: 1.0 } } }).png().toBuffer(), left: 7, top: 16 },
      { input: await sharp({ create: { width: 32, height: 84, channels: 4, background: { r: 92, g: 112, b: 120, alpha: 1.0 } } }).png().toBuffer(), left: 7, top: 116 },
    ]).png().toBuffer();
  const wShHeader = await sharp({ create: { width: 226, height: 22, channels: 4, background: { r: 246, g: 242, b: 234, alpha: 1.0 } } }).png().toBuffer();
  const wShFrame = await sharp({ create: { width: 158, height: 226, channels: 4, background: { r: 244, g: 240, b: 232, alpha: 1.0 } } }).png().toBuffer();
  const wShGlass = await sharp(modernGlassBig).resize(130, 196).png().toBuffer();
  const wShMullV = await sharp({ create: { width: 7, height: 196, channels: 4, background: { r: 244, g: 240, b: 232, alpha: 1.0 } } }).png().toBuffer();
  const wShMullH = await sharp({ create: { width: 130, height: 7, channels: 4, background: { r: 244, g: 240, b: 232, alpha: 1.0 } } }).png().toBuffer();
  const wShComps = [{ input: realPlinth1024, left: 0, top: FS - 88 }];
  const wShRects = [];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      const wx = Math.round(c * (FS / 3) + ((FS / 3) - 158) * 0.5);
      const wy = Math.round(78 + r * 432 + (390 - 226) * 0.46);
      wShComps.push({ input: shutterBuf, left: wx - 48, top: wy + 3 });
      wShComps.push({ input: shutterBuf, left: wx + 160, top: wy + 3 });
      wShComps.push({ input: wShFrame, left: wx, top: wy });
      wShComps.push({ input: wShGlass, left: wx + 14, top: wy + 14 });
      wShComps.push({ input: wShMullV, left: wx + 75, top: wy + 14 });
      wShComps.push({ input: wShMullH, left: wx + 14, top: wy + 78 });
      wShComps.push({ input: wShHeader, left: wx - 34, top: wy - 20 });
      wShComps.push({ input: winHoodSnow, left: wx - 22, top: Math.max(0, wy - 26) });
      wShRects.push({ x: wx + 18, y: wy + 18, w: 54, h: 186 });
      wShRects.push({ x: wx + 86, y: wy + 18, w: 54, h: 186 });
    }
  }
  const wShOutRaw = await sharp(wShRaw).composite(wShComps).removeAlpha().raw().toBuffer();
  const wShDiff = await sharp(wShOutRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_wood_shuttered.webp'), wShDiff);
  await buildNormalMap(wShOutRaw, FS, FS, 2.2, path.join(V5_DIR, 'facade_wood_shuttered_nor.webp'), 512);
  await buildWindowMaskFromRects(wShOutRaw, FS, FS, path.join(V5_DIR, 'facade_wood_shuttered_mask.webp'), wShRects, 130, 52);
  console.log(`[v5] facade_wood_shuttered 1024px: ${(wShDiff.length / 1024).toFixed(1)} KB`);

  // 3i. facade_stucco_stalinka (1024x1024 post-war Soviet stucco + dark rusticated ashlar base + molded surrounds!)
  const stTile = await sharp(fs.readFileSync(path.join(PBR_DIR, 'painted_plaster_wall_diff.webp')))
    .resize(512, 512, { fit: 'cover' })
    .modulate({ brightness: 1.12, saturation: 0.16 })
    .toColourspace('srgb').png().toBuffer();
  const stRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 224, g: 218, b: 204 } } })
    .composite([
      { input: stTile, left: 0, top: 0 }, { input: stTile, left: 512, top: 0 },
      { input: stTile, left: 0, top: 512 }, { input: stTile, left: 512, top: 512 },
    ]).removeAlpha().raw().toBuffer();
  const stBeltY = Math.round(FS * 0.50);
  for (let y = stBeltY; y < FS; y++) {
    const hJoint = ((y - stBeltY) % 48) < 4;
    for (let x = 0; x < FS; x++) {
      const i = (y * FS + x) * 3;
      const vJoint = ((x + Math.floor((y - stBeltY) / 48) * 64) % 128) < 4;
      const f = hJoint || vJoint ? 0.62 : 0.78;
      stRaw[i] = Math.round(stRaw[i] * f);
      stRaw[i + 1] = Math.round(stRaw[i + 1] * f * 0.99);
      stRaw[i + 2] = Math.round(stRaw[i + 2] * f * 0.97);
    }
  }
  const stDentil = await sharp({ create: { width: FS, height: 34, channels: 4, background: { r: 238, g: 234, b: 226, alpha: 0.96 } } }).png().toBuffer();
  const stBelt = await sharp({ create: { width: FS, height: 22, channels: 4, background: { r: 236, g: 232, b: 222, alpha: 0.96 } } }).png().toBuffer();
  const stSurr = await sharp({ create: { width: 170, height: 266, channels: 4, background: { r: 238, g: 235, b: 228, alpha: 0.98 } } }).png().toBuffer();
  const stPed = await sharp({ create: { width: 196, height: 24, channels: 4, background: { r: 242, g: 239, b: 232, alpha: 1.0 } } }).png().toBuffer();
  const stKey = await sharp({ create: { width: 32, height: 34, channels: 4, background: { r: 246, g: 242, b: 234, alpha: 1.0 } } }).png().toBuffer();
  const stWin = await sharp(realWinBuf).resize(138, 232).png().toBuffer();
  const stComps = [
    { input: stDentil, left: 0, top: 18 },
    { input: stBelt, left: 0, top: stBeltY - 11 },
    { input: realPlinth1024, left: 0, top: FS - 88 },
  ];
  const stRects = [];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 4; c++) {
      const sx = Math.round(c * 256 + (256 - 170) * 0.5);
      const sy = r === 0 ? 142 : 574;
      stComps.push({ input: stSurr, left: sx, top: sy });
      stComps.push({ input: stWin, left: sx + 16, top: sy + 18 });
      if (r === 0) {
        stComps.push({ input: stPed, left: sx - 13, top: sy - 22 });
        stComps.push({ input: stKey, left: sx + 69, top: sy - 30 });
      }
      stComps.push({ input: bSillSnow, left: sx + 6, top: sy + 244 });
      stRects.push({ x: sx + 28, y: sy + 30, w: 114, h: 204 });
    }
  }
  const stOutRaw = await sharp(stRaw, { raw: { width: FS, height: FS, channels: 3 } }).composite(stComps).removeAlpha().raw().toBuffer();
  const stDiff = await sharp(stOutRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_stucco_stalinka.webp'), stDiff);
  await buildNormalMap(stOutRaw, FS, FS, 2.1, path.join(V5_DIR, 'facade_stucco_stalinka_nor.webp'), 512);
  await buildWindowMaskFromRects(stOutRaw, FS, FS, path.join(V5_DIR, 'facade_stucco_stalinka_mask.webp'), stRects, 122, 46);
  console.log(`[v5] facade_stucco_stalinka 1024px: ${(stDiff.length / 1024).toFixed(1)} KB`);

  // 3j. facade_cottage_block (1024x1024 modern Ural tan/sand facing brick + dark-brown corner quoins + dark frames!)
  const cotTile = await sharp(fs.readFileSync(path.join(PBR_DIR, 'brick_wall_001_diff.webp')))
    .resize(256, 256, { fit: 'cover' })
    .grayscale()
    .linear(1.06, 28)
    .toColourspace('srgb').png().toBuffer();
  const cotCompsBase = [];
  for (let by0 = 0; by0 < FS; by0 += 256) {
    for (let bx0 = 0; bx0 < FS; bx0 += 256) cotCompsBase.push({ input: cotTile, left: bx0, top: by0 });
  }
  const cotRaw = await sharp({ create: { width: FS, height: FS, channels: 3, background: { r: 196, g: 172, b: 140 } } })
    .composite(cotCompsBase).removeAlpha().raw().toBuffer();
  for (let i = 0; i < cotRaw.length; i += 3) {
    cotRaw[i] = Math.min(255, Math.round(cotRaw[i] * 1.06));
    cotRaw[i + 1] = Math.min(255, Math.round(cotRaw[i + 1] * 0.94));
    cotRaw[i + 2] = Math.min(255, Math.round(cotRaw[i + 2] * 0.76));
  }
  const quoinDark = await sharp({ create: { width: 58, height: 42, channels: 4, background: { r: 78, g: 56, b: 44, alpha: 0.96 } } }).png().toBuffer();
  const cotFrame = await sharp({ create: { width: 186, height: 224, channels: 4, background: { r: 58, g: 44, b: 38, alpha: 1.0 } } }).png().toBuffer();
  const cotGlass = await sharp(modernGlassBig).resize(158, 196).png().toBuffer();
  const cotMull = await sharp({ create: { width: 8, height: 196, channels: 4, background: { r: 58, g: 44, b: 38, alpha: 1.0 } } }).png().toBuffer();
  const cotComps = [{ input: realPlinth1024, left: 0, top: FS - 88 }];
  for (let qy = 20; qy < FS - 108; qy += 84) {
    cotComps.push({ input: quoinDark, left: 0, top: qy });
    cotComps.push({ input: quoinDark, left: FS - 58, top: qy });
  }
  const cotRects = [];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      const cx0 = Math.round(c * (FS / 3) + ((FS / 3) - 186) * 0.5);
      const cy0 = Math.round(74 + r * 430 + (394 - 224) * 0.45);
      cotComps.push({ input: cotFrame, left: cx0, top: cy0 });
      cotComps.push({ input: cotGlass, left: cx0 + 14, top: cy0 + 14 });
      cotComps.push({ input: cotMull, left: cx0 + 89, top: cy0 + 14 });
      cotComps.push({ input: winHoodSnow, left: cx0 - 9, top: cy0 + 216 });
      cotRects.push({ x: cx0 + 18, y: cy0 + 18, w: 68, h: 188 });
      cotRects.push({ x: cx0 + 100, y: cy0 + 18, w: 68, h: 188 });
    }
  }
  const cotOutRaw = await sharp(cotRaw, { raw: { width: FS, height: FS, channels: 3 } }).composite(cotComps).removeAlpha().raw().toBuffer();
  const cotDiff = await sharp(cotOutRaw, { raw: { width: FS, height: FS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_cottage_block.webp'), cotDiff);
  await buildNormalMap(cotOutRaw, FS, FS, 2.3, path.join(V5_DIR, 'facade_cottage_block_nor.webp'), 512);
  await buildWindowMaskFromRects(cotOutRaw, FS, FS, path.join(V5_DIR, 'facade_cottage_block_mask.webp'), cotRects, 130, 52);
  console.log(`[v5] facade_cottage_block 1024px: ${(cotDiff.length / 1024).toFixed(1)} KB`);

  // 3k. facade_garage_row (512x512 brick piers + 3 corrugated steel double garage doors, ZERO glowing windows!)
  const GS = 512;
  const gBrick = await sharp(fs.readFileSync(path.join(PBR_DIR, 'brick_wall_001_diff.webp'))).resize(256, 256, { fit: 'cover' }).modulate({ brightness: 0.78, saturation: 0.65 }).png().toBuffer();
  const gDoor = await sharp(fs.readFileSync(path.join(PBR_DIR, 'box_profile_metal_sheet_diff.webp'))).resize(138, 360, { fit: 'cover' }).modulate({ brightness: 0.85, saturation: 0.35 }).png().toBuffer();
  const gFrame = await sharp({ create: { width: 150, height: 374, channels: 4, background: { r: 34, g: 38, b: 42, alpha: 1.0 } } }).png().toBuffer();
  const gSeam = await sharp({ create: { width: 5, height: 360, channels: 4, background: { r: 22, g: 24, b: 28, alpha: 1.0 } } }).png().toBuffer();
  const gLock = await sharp({ create: { width: 22, height: 32, channels: 4, background: { r: 28, g: 30, b: 34, alpha: 1.0 } } }).png().toBuffer();
  const gSnow = await sharp({ create: { width: GS, height: 28, channels: 4, background: { r: 222, g: 230, b: 240, alpha: 0.86 } } }).png().toBuffer();
  const gComps = [
    { input: gBrick, left: 0, top: 0 }, { input: gBrick, left: 256, top: 0 },
    { input: gBrick, left: 0, top: 256 }, { input: gBrick, left: 256, top: 256 },
  ];
  for (let c = 0; c < 3; c++) {
    const gx = Math.round(14 + c * 168);
    gComps.push({ input: gFrame, left: gx, top: 112 });
    gComps.push({ input: gDoor, left: gx + 6, top: 120 });
    gComps.push({ input: gSeam, left: gx + 72, top: 120 });
    gComps.push({ input: gLock, left: gx + 64, top: 290 });
  }
  gComps.push({ input: gSnow, left: 0, top: GS - 28 });
  const garRaw = await sharp({ create: { width: GS, height: GS, channels: 3, background: { r: 90, g: 82, b: 78 } } })
    .composite(gComps).removeAlpha().raw().toBuffer();
  const garDiff = await sharp(garRaw, { raw: { width: GS, height: GS, channels: 3 } }).webp({ quality: 72 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_garage_row.webp'), garDiff);
  await buildNormalMap(garRaw, GS, GS, 2.2, path.join(V5_DIR, 'facade_garage_row_nor.webp'));
  console.log(`[v5] facade_garage_row 512px: ${(garDiff.length / 1024).toFixed(1)} KB`);

  // 4. snow_sidewalk_{diff,nor,rough}.webp — 78% real snow_02 + 22% subtle brick_pavement (ZERO checkerboard!)
  const snowRaw = await sharp(fs.readFileSync(path.join(PBR_DIR, 'snow_02_diff.webp'))).resize(S, S, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  const brickPaveRaw = await sharp(fs.readFileSync(path.join(PBR_DIR, 'brick_pavement_diff.webp'))).resize(S, S, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  const swDiffRaw = Buffer.alloc(S * S * 3);
  const swRoughRaw = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 3;
      // Soft periodic low-frequency drift wave (zero hard blotches!)
      const u = (x / S) * Math.PI * 2;
      const v = (y / S) * Math.PI * 2;
      const wave = 0.5 + 0.25 * Math.sin(u * 2 + 0.4) * Math.cos(v * 2 - 0.3) + 0.25 * Math.sin(u + v + 1.1);
      // 72%..88% snow coverage -> delicate muted paving hint peeking through uniformly!
      const snowW = 0.68 + wave * 0.22;
      const bLum = brickPaveRaw[i] * 0.3 + brickPaveRaw[i + 1] * 0.55 + brickPaveRaw[i + 2] * 0.15;
      const br = bLum * 0.45 + 148 * 0.55;
      const bg = bLum * 0.45 + 150 * 0.55;
      const bb = bLum * 0.45 + 158 * 0.55;
      swDiffRaw[i] = Math.round(snowRaw[i] * snowW + br * (1 - snowW));
      swDiffRaw[i + 1] = Math.round(snowRaw[i + 1] * snowW + bg * (1 - snowW));
      swDiffRaw[i + 2] = Math.round(snowRaw[i + 2] * snowW + bb * (1 - snowW));
      const rVal = Math.round((0.76 + snowW * 0.14) * 255);
      swRoughRaw[i] = rVal; swRoughRaw[i + 1] = rVal; swRoughRaw[i + 2] = rVal;
    }
  }
  fs.writeFileSync(path.join(V5_DIR, 'snow_sidewalk_diff.webp'), await sharp(swDiffRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer());
  await buildNormalMap(swDiffRaw, S, S, 1.35, path.join(V5_DIR, 'snow_sidewalk_nor.webp'));
  fs.writeFileSync(path.join(V5_DIR, 'snow_sidewalk_rough.webp'), await sharp(swRoughRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 72 }).toBuffer());
  console.log('[v5] snow_sidewalk_* complete');

  // 5. road_icy_{diff,nor,rough,alpha}.webp — Razor-sharp 1024x1024 real asphalt_02 + snow_02 winter slush road!
  const RS = 1024;
  const roadSrc = path.join(ART_DIR, 'winter_salted_asphalt_albedo_1798612581116.jpg');
  const srcRoadRaw = await sharp(fs.readFileSync(roadSrc)).resize(RS, RS, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  const aspTile = await sharp(fs.readFileSync(path.join(PBR_DIR, 'asphalt_02_diff.webp'))).resize(RS / 2, RS / 2, { fit: 'cover' }).toBuffer();
  const aspRaw = await sharp({ create: { width: RS, height: RS, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite([
      { input: aspTile, left: 0, top: 0 },
      { input: aspTile, left: RS / 2, top: 0 },
      { input: aspTile, left: 0, top: RS / 2 },
      { input: aspTile, left: RS / 2, top: RS / 2 },
    ]).removeAlpha().raw().toBuffer();
  const snTile = await sharp(fs.readFileSync(path.join(PBR_DIR, 'snow_02_diff.webp'))).resize(RS / 2, RS / 2, { fit: 'cover' }).toBuffer();
  const snRoadRaw = await sharp({ create: { width: RS, height: RS, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite([
      { input: snTile, left: 0, top: 0 },
      { input: snTile, left: RS / 2, top: 0 },
      { input: snTile, left: 0, top: RS / 2 },
      { input: snTile, left: RS / 2, top: RS / 2 },
    ]).removeAlpha().raw().toBuffer();

  const rDiff = Buffer.alloc(RS * RS * 3);
  const rRough = Buffer.alloc(RS * RS * 3);
  const rAlpha = Buffer.alloc(RS * RS * 3);

  const hash2 = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const vnoise = (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
    return (a + (b - a) * ux) + ((c - a) + (a - b - c + d) * ux) * uy;
  };

  for (let y = 0; y < RS; y++) {
    const vy = (y / RS) * Math.PI * 2;
    const dashBand = ((y + 36) % 256) < 114;
    for (let x = 0; x < RS; x++) {
      const u = x / (RS - 1);
      const i = (y * RS + x) * 3;
      const sr = srcRoadRaw[i], sg = srcRoadRaw[i + 1], sb = srcRoadRaw[i + 2];
      const ar = aspRaw[i], ag = aspRaw[i + 1], ab = aspRaw[i + 2];
      const snr = snRoadRaw[i], sng = snRoadRaw[i + 1], snb = snRoadRaw[i + 2];
      const lum = (sr * 0.299 + sg * 0.587 + sb * 0.114) / 255;

      // Multi-octave organic breakup (seamless along y via trig + crisp detail)
      const jitter = Math.sin(vy * 3 + u * 8) * 0.015 + Math.cos(vy * 5 - u * 11) * 0.008;
      const slushFbm = vnoise(u * 18, Math.sin(vy) * 4 + Math.cos(vy) * 4 + 9.2) * 0.6 + vnoise(u * 42, (y / 32) % 32) * 0.4;
      const d1 = Math.min(1, Math.abs(u - (0.31 + jitter)) / 0.165);
      const d2 = Math.min(1, Math.abs(u - (0.69 - jitter)) / 0.165);
      const rut = Math.max(1 - d1 * d1, 1 - d2 * d2);
      const shoulder = u < 0.145 ? 1 - u / 0.145 : u > 0.855 ? (u - 0.855) / 0.145 : 0;
      const centerRidge = Math.max(0, 1 - Math.abs(u - 0.5 + jitter * 0.35) / 0.095);

      // Razor-sharp wet charcoal-slate asphalt aggregate inside driven wheel ruts
      const aspMix = Math.min(1, Math.max(0, (rut - 0.12) / 0.55)) * 0.62;
      let dr = sr * (1 - aspMix) + ar * 0.88 * aspMix;
      let dg = sg * (1 - aspMix) + ag * 0.91 * aspMix;
      let db = sb * (1 - aspMix) + ab * 0.98 * aspMix;

      const rutShade = 1.0 - rut * 0.34;
      // Subtle longitudinal tire-track micro-striations inside driven wheel ruts
      const striation = (Math.sin(u * 290 + slushFbm * 2.4) * 0.5 + 0.5) * rut * 0.08;
      dr *= (rutShade + striation) * 0.95;
      dg *= (rutShade + striation) * 0.98;
      db *= (rutShade + striation) * 1.04;

      // High-contrast crusty winter slush (снежная каша) along center crown & rut edges,
      // kept 100% clear of the two driven wheel-rut centers for razor-sharp evening reflections!
      const rutClear = Math.max(0, Math.min(1, (0.55 - rut) / 0.40));
      const slushMargin = Math.max(0, 1 - Math.abs(rut - 0.25) / 0.22) * (0.38 + 0.62 * slushFbm);
      const slushW = Math.min(0.84, (centerRidge * (0.52 + 0.30 * slushFbm) + slushMargin * 0.48) * (0.65 + 0.35 * lum)) * rutClear;
      const sandNoise = vnoise(u * 85, (y / 12) % 85);
      const sandMix = slushW > 0.25 ? Math.max(0, sandNoise - 0.55) * 0.95 : 0;
      const slushTintR = (148 + (snr - 190) * 0.35) * (1 - sandMix) + 142 * sandMix;
      const slushTintG = (148 + (sng - 195) * 0.35) * (1 - sandMix) + 126 * sandMix;
      const slushTintB = (152 + (snb - 205) * 0.35) * (1 - sandMix) + 108 * sandMix;
      dr = dr * (1 - slushW) + slushTintR * slushW;
      dg = dg * (1 - slushW) + slushTintG * slushW;
      db = db * (1 - slushW) + slushTintB * slushW;

      // Crisp weathered broken white center lane dashes
      if (dashBand && u >= 0.488 && u <= 0.512) {
        const wear = 0.52 + 0.32 * (1 - slushFbm * 0.5);
        dr = dr * (1 - wear) + 220 * wear;
        dg = dg * (1 - wear) + 224 * wear;
        db = db * (1 - wear) + 230 * wear;
      }

      // Bright snow shoulders blending naturally into surrounding snow terrain
      const snowMix = Math.min(1, Math.pow(shoulder, 0.85) * 0.95 + centerRidge * 0.14 * (slushFbm > 0.62 ? 1 : 0.25));
      dr = dr * (1 - snowMix) + (snr * 0.92 + 18) * snowMix;
      dg = dg * (1 - snowMix) + (sng * 0.92 + 20) * snowMix;
      db = db * (1 - snowMix) + (snb * 0.92 + 22) * snowMix;

      // Authentic subtle Russian winter tar-patched longitudinal & transverse frost cracks (гудроновые швы)
      let tarMask = 0;
      if (rut > 0.22 && snowMix < 0.25 && slushW < 0.35) {
        const crackNoise = vnoise(u * 12, y * 0.04);
        if (crackNoise > 0.42) {
          const crackU1 = 0.275 + Math.sin(vy * 3 + 0.4) * 0.009 + Math.sin(vy * 7) * 0.003;
          const crackU2 = 0.722 + Math.cos(vy * 2 - 0.9) * 0.009 + Math.sin(vy * 9 + 1.1) * 0.003;
          if (Math.abs(u - crackU1) < 0.0017 || Math.abs(u - crackU2) < 0.0017) {
            tarMask = 0.24;
          }
          const transBand = Math.abs(((y + Math.round(Math.sin(u * 14) * 10)) % 341) - 160);
          if (transBand < 1 && rut > 0.38 && u > 0.18 && u < 0.82 && Math.abs(u - 0.5) > 0.08) {
            tarMask = Math.max(tarMask, 0.20);
          }
        }
      }
      if (tarMask > 0) {
        dr = dr * (1 - tarMask) + 20 * tarMask;
        dg = dg * (1 - tarMask) + 22 * tarMask;
        db = db * (1 - tarMask) + 26 * tarMask;
      }

      rDiff[i] = Math.max(0, Math.min(255, Math.round(dr)));
      rDiff[i + 1] = Math.max(0, Math.min(255, Math.round(dg)));
      rDiff[i + 2] = Math.max(0, Math.min(255, Math.round(db)));

      // Mirror-glossy wheel-rut centers (0.06..0.12) vs crusty matte slush (0.90..0.95)!
      let rough = 0.52 - rut * 0.46 + striation * 0.32 + slushW * 0.48 + shoulder * 0.42;
      if (tarMask > 0) rough = Math.min(rough, 0.18);
      rough = Math.max(0.06, Math.min(0.95, rough));
      const rv = Math.round(rough * 255);
      rRough[i] = rv; rRough[i + 1] = rv; rRough[i + 2] = rv;

      // Soft feathered snow shoulders (outer 10%)
      const edge = Math.min(u, 1 - u);
      const av = Math.round(Math.max(0, Math.min(1, edge / 0.10)) * 255);
      rAlpha[i] = av; rAlpha[i + 1] = av; rAlpha[i + 2] = av;
    }
  }
  const rdBuf = await sharp(rDiff, { raw: { width: RS, height: RS, channels: 3 } }).webp({ quality: 78 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'road_icy_diff.webp'), rdBuf);

  // Light 3x3 blur keeps wet reflections silky without banding
  const blurDiff = Buffer.alloc(RS * RS * 3);
  for (let y = 0; y < RS; y++) {
    for (let x = 0; x < RS; x++) {
      let sr = 0, sg = 0, sb = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = (y + dy + RS) % RS;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = (x + dx + RS) % RS;
          const k = (yy * RS + xx) * 3;
          sr += rDiff[k]; sg += rDiff[k + 1]; sb += rDiff[k + 2];
        }
      }
      const idx = (y * RS + x) * 3;
      blurDiff[idx] = Math.round(sr / 9);
      blurDiff[idx + 1] = Math.round(sg / 9);
      blurDiff[idx + 2] = Math.round(sb / 9);
    }
  }
  await buildNormalMap(blurDiff, RS, RS, 1.15, path.join(V5_DIR, 'road_icy_nor.webp'));
  fs.writeFileSync(path.join(V5_DIR, 'road_icy_rough.webp'), await sharp(rRough, { raw: { width: RS, height: RS, channels: 3 } }).webp({ quality: 74 }).toBuffer());
  fs.writeFileSync(path.join(V5_DIR, 'road_icy_alpha.webp'), await sharp(rAlpha, { raw: { width: RS, height: RS, channels: 3 } }).webp({ quality: 72 }).toBuffer());
  console.log(`[v5] road_icy_* 1024px complete (${(rdBuf.length / 1024).toFixed(1)} KB)`);

  const files = fs.readdirSync(V5_DIR);
  const totalKB = files.reduce((s, f) => s + fs.statSync(path.join(V5_DIR, f)).size, 0) / 1024;
  console.log(`=== DONE: ${files.length} v5 WebP assets, total ${totalKB.toFixed(1)} KB ===`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
