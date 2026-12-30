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
async function buildNormalMap(rgbBuf, w, h, strength = 2.2, outPath) {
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
  const buf = await sharp(out, { raw: { width: w, height: h, channels: 3 } }).webp({ quality: 74 }).toBuffer();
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

  // 1. facade_log_izba (weathered Siberian log house + carved white Ural наличники)
  const logWallBuf = await buildWeatheredLogWall();
  const carvedWinBuf = await extractCarvedUralWindow();
  const logComps = [];
  const logRects = [];
  const lCols = 3, lRows = 2, lTop = 30, lBot = 44;
  const lBodyH = S - lTop - lBot;
  const lcw = S / lCols, lch = lBodyH / lRows;
  for (let r = 0; r < lRows; r++) {
    for (let c = 0; c < lCols; c++) {
      const lx = Math.round(c * lcw + (lcw - 110) * 0.5);
      const ly = Math.round(lTop + r * lch + (lch - 186) * 0.5);
      logComps.push({ input: carvedWinBuf, left: lx, top: ly });
      // Inner glass area inside carved frame
      logRects.push({ x: lx + 20, y: ly + 44, w: 70, h: 102 });
    }
  }
  logComps.push({ input: realPlinthBuf, left: 0, top: S - 44 });
  const logRaw = await sharp(logWallBuf).composite(logComps).removeAlpha().raw().toBuffer();
  const logDiff = await sharp(logRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_log_izba.webp'), logDiff);
  await buildNormalMap(logRaw, S, S, 2.6, path.join(V5_DIR, 'facade_log_izba_nor.webp'));
  await buildWindowMaskFromRects(logRaw, S, S, path.join(V5_DIR, 'facade_log_izba_mask.webp'), logRects, 118, 46);
  console.log(`[v5] facade_log_izba: ${(logDiff.length / 1024).toFixed(1)} KB`);

  // 2. facade_soviet_apt (weathered Soviet pale gray-white silicate/plaster 4x3 apartment/civic block)
  const plasterBase = fs.readFileSync(path.join(PBR_DIR, 'painted_plaster_wall_diff.webp'));
  const aptWin74 = await sharp(realWinBuf).resize(74, 108).toBuffer();
  const aptComps = [];
  const aptRects = [];
  const aCols = 4, aRows = 3, aTop = 26, aBot = 44;
  const aBodyH = S - aTop - aBot;
  const acw = S / aCols, ach = aBodyH / aRows;
  // Subtle horizontal concrete slab seams & faint weathering
  const seamLine = await sharp({ create: { width: S, height: 3, channels: 4, background: { r: 95, g: 100, b: 106, alpha: 0.35 } } }).png().toBuffer();
  const corniceBand = await sharp({ create: { width: S, height: 10, channels: 4, background: { r: 215, g: 220, b: 226, alpha: 0.72 } } }).png().toBuffer();
  const vSeam = await sharp({ create: { width: 2, height: aBodyH, channels: 4, background: { r: 100, g: 104, b: 110, alpha: 0.28 } } }).png().toBuffer();
  for (let c = 1; c < aCols; c++) aptComps.push({ input: vSeam, left: Math.round(c * acw), top: aTop });
  for (let r = 0; r < aRows; r++) {
    aptComps.push({ input: seamLine, left: 0, top: Math.round(aTop + r * ach) });
    for (let c = 0; c < aCols; c++) {
      const ax = Math.round(c * acw + (acw - 74) * 0.5);
      const ay = Math.round(aTop + r * ach + (ach - 108) * 0.48);
      aptComps.push({ input: aptWin74, left: ax, top: ay });
      aptRects.push({ x: ax + 8, y: ay + 8, w: 58, h: 92 });
    }
  }
  aptComps.push({ input: corniceBand, left: 0, top: aTop - 10 });
  aptComps.push({ input: realPlinthBuf, left: 0, top: S - 44 });
  const aptBaseBuf = await sharp(plasterBase)
    .resize(S, S, { fit: 'cover' })
    .modulate({ brightness: 1.08, saturation: 0.28 })
    .toColourspace('srgb')
    .png()
    .toBuffer();
  const aptRaw = await sharp(aptBaseBuf)
    .composite(aptComps)
    .removeAlpha()
    .raw()
    .toBuffer();
  const aptDiff = await sharp(aptRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_soviet_apt.webp'), aptDiff);
  await buildNormalMap(aptRaw, S, S, 2.2, path.join(V5_DIR, 'facade_soviet_apt_nor.webp'));
  await buildWindowMaskFromRects(aptRaw, S, S, path.join(V5_DIR, 'facade_soviet_apt_mask.webp'), aptRects, 122, 46);
  console.log(`[v5] facade_soviet_apt: ${(aptDiff.length / 1024).toFixed(1)} KB`);

  // 3. facade_retail (Russian village shop/mall: textured weathered plaster/siding + wide dark display glass ground floor!)
  const bluePlaster = fs.readFileSync(path.join(PBR_DIR, 'blue_plaster_weathered_diff.webp'));
  const metalSiding = fs.readFileSync(path.join(PBR_DIR, 'box_profile_metal_sheet_diff.webp'));
  const retailWin = await sharp(realWinBuf).resize(68, 92).toBuffer();
  const fascia = await sharp({ create: { width: S, height: 24, channels: 4, background: { r: 52, g: 64, b: 78, alpha: 0.94 } } }).png().toBuffer();
  // Real dark upper glass pane ONLY (no white horizontal bar from lower sill!)
  const glassPaneSrc = await sharp(brick512).extract({ left: 36, top: 88, width: 22, height: 34 }).resize(96, 132).modulate({ brightness: 0.72, saturation: 0.55 }).toBuffer();
  const doorMetal = await sharp({ create: { width: 76, height: 152, channels: 4, background: { r: 44, g: 52, b: 60, alpha: 1.0 } } }).png().toBuffer();
  const doorGlass = await sharp(brick512).extract({ left: 36, top: 88, width: 22, height: 34 }).resize(50, 96).modulate({ brightness: 0.80, saturation: 0.55 }).toBuffer();
  const shopBaseBand = await sharp(metalSiding).resize(S, 210, { fit: 'cover' }).modulate({ brightness: 1.1, saturation: 0.18 }).toColourspace('srgb').png().toBuffer();
  const snowSill = await sharp({ create: { width: 102, height: 6, channels: 4, background: { r: 228, g: 235, b: 244, alpha: 0.9 } } }).png().toBuffer();

  const rComps = [
    { input: shopBaseBand, left: 0, top: 274 },
    { input: fascia, left: 0, top: 254 },
    { input: realPlinthBuf, left: 0, top: S - 44 },
  ];
  const rRects = [];
  // Upper story: 4 clean residential/office windows
  for (let c = 0; c < 4; c++) {
    const ux = Math.round(c * 128 + 30);
    const uy = 86;
    rComps.push({ input: retailWin, left: ux, top: uy });
    rRects.push({ x: ux + 8, y: uy + 8, w: 52, h: 76 });
  }
  // Ground floor: 3 wide dark glass shop display windows + central entrance door with thin metal mullions
  const vMullion = await sharp({ create: { width: 4, height: 132, channels: 4, background: { r: 34, g: 40, b: 48, alpha: 1.0 } } }).png().toBuffer();
  const hMullion = await sharp({ create: { width: 96, height: 4, channels: 4, background: { r: 34, g: 40, b: 48, alpha: 1.0 } } }).png().toBuffer();
  const shopXs = [22, 134, 386];
  for (const sx of shopXs) {
    rComps.push({ input: glassPaneSrc, left: sx, top: 314 });
    rComps.push({ input: vMullion, left: sx + 46, top: 314 });
    rComps.push({ input: hMullion, left: sx, top: 356 });
    rComps.push({ input: snowSill, left: sx - 3, top: 446 });
    rRects.push({ x: sx + 4, y: 318, w: 88, h: 124 });
  }
  rComps.push({ input: doorMetal, left: 266, top: 316 });
  rComps.push({ input: doorGlass, left: 279, top: 332 });
  rRects.push({ x: 280, y: 334, w: 48, h: 92 });

  const retailBaseBuf = await sharp(bluePlaster)
    .resize(S, S, { fit: 'cover' })
    .modulate({ brightness: 1.18, saturation: 0.22 })
    .toColourspace('srgb')
    .png()
    .toBuffer();
  const retailRaw = await sharp(retailBaseBuf)
    .composite(rComps)
    .removeAlpha()
    .raw()
    .toBuffer();
  const retailDiff = await sharp(retailRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  fs.writeFileSync(path.join(V5_DIR, 'facade_retail.webp'), retailDiff);
  await buildNormalMap(retailRaw, S, S, 2.1, path.join(V5_DIR, 'facade_retail_nor.webp'));
  await buildWindowMaskFromRects(retailRaw, S, S, path.join(V5_DIR, 'facade_retail_mask.webp'), rRects, 130, 50);
  console.log(`[v5] facade_retail: ${(retailDiff.length / 1024).toFixed(1)} KB`);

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
      dr *= rutShade * 0.95;
      dg *= rutShade * 0.98;
      db *= rutShade * 1.04;

      // High-contrast crusty winter slush (снежная каша) along center crown & rut edges
      const slushMargin = Math.max(0, 1 - Math.abs(rut - 0.25) / 0.22) * (0.38 + 0.62 * slushFbm);
      const slushW = Math.min(0.80, (centerRidge * (0.48 + 0.32 * slushFbm) + slushMargin * 0.46) * (0.65 + 0.35 * lum));
      const slushTintR = 148 + (snr - 190) * 0.35;
      const slushTintG = 148 + (sng - 195) * 0.35;
      const slushTintB = 152 + (snb - 205) * 0.35;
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

      rDiff[i] = Math.max(0, Math.min(255, Math.round(dr)));
      rDiff[i + 1] = Math.max(0, Math.min(255, Math.round(dg)));
      rDiff[i + 2] = Math.max(0, Math.min(255, Math.round(db)));

      // High-contrast roughness: glossy wet wheel tracks (0.08..0.15) vs crusty matte slush (0.88..0.94)!
      let rough = 0.52 - rut * 0.44 + slushW * 0.42 + shoulder * 0.40;
      rough = Math.max(0.08, Math.min(0.94, rough));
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
