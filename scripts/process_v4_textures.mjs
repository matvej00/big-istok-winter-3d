/**
 * Downloads 2 real Poly Haven CC0 plaster packs (plastered_wall_02, painted_plaster_wall)
 * and processes all 6 generated photorealistic winter textures into compact 512x512 WebP PBR maps
 * (diff, normal, roughness, alpha, window glass mask) in public/textures/v4/.
 *
 * Usage: node scripts/process_v4_textures.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

sharp.cache(false);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PBR_DIR = path.join(ROOT, 'public', 'textures', 'pbr');
const V4_DIR = path.join(ROOT, 'public', 'textures', 'v4');
const ART_DIR = 'C:\\Users\\Пользователь\\.gemini\\antigravity\\brain\\5089b5bb-e4f3-4385-8d1e-018b78dadcc0';

fs.mkdirSync(PBR_DIR, { recursive: true });
fs.mkdirSync(V4_DIR, { recursive: true });

function curlToBuf(url) {
  return execFileSync('curl.exe', ['-4', '-sL', '--max-time', '25', url], { maxBuffer: 25 * 1024 * 1024 });
}

async function fetchPolyHavenPack(slug) {
  const diffPath = path.join(PBR_DIR, `${slug}_diff.webp`);
  const norPath = path.join(PBR_DIR, `${slug}_nor.webp`);
  const roughPath = path.join(PBR_DIR, `${slug}_rough.webp`);
  if (fs.existsSync(diffPath) && fs.existsSync(norPath) && fs.existsSync(roughPath)) {
    console.log(`[skip] ${slug} already cached`);
    return;
  }
  console.log(`[fetch] Poly Haven CC0: ${slug}`);
  const metaJson = curlToBuf(`https://api.polyhaven.com/files/${slug}`).toString('utf8');
  const meta = JSON.parse(metaJson);
  const picks = [
    ['Diffuse', diffPath, true],
    ['nor_gl', norPath, false],
    ['Rough', roughPath, false],
  ];
  for (const [key, outPath, isColor] of picks) {
    const url = meta[key]?.['1k']?.jpg?.url || meta[key]?.['1k']?.png?.url;
    if (!url) continue;
    const raw = curlToBuf(url);
    const out = await sharp(raw)
      .resize(512, 512, { fit: 'cover' })
      .webp({ quality: isColor ? 78 : 74 })
      .toBuffer();
    fs.writeFileSync(outPath, out);
    console.log(`  -> ${path.basename(outPath)} (${(out.length / 1024).toFixed(1)} KB)`);
  }
}

/** Generate tangent-space normal map from grayscale luminance buffer using Sobel kernel */
async function buildNormalMap(rgbBuf, w, h, strength = 2.4, outPath) {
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

/** Detect dark/neutral recessed window glass regions inside a regular facade grid */
async function buildWindowMask(rgbBuf, w, h, outPath, cols, rows, topMargin, botMargin, winRatioW, winRatioH) {
  const mask = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) {
    const ny = y / h;
    const inBody = ny >= topMargin && ny <= (1 - botMargin);
    for (let x = 0; x < w; x++) {
      let isGlass = 0;
      if (inBody) {
        const cw = w / cols;
        const ch = (h * (1 - topMargin - botMargin)) / rows;
        const lx = (x % cw) / cw;
        const ly = ((y - h * topMargin) % ch) / ch;
        const inPane = Math.abs(lx - 0.5) < winRatioW * 0.5 && Math.abs(ly - 0.48) < winRatioH * 0.5;
        if (inPane) {
          const i = (y * w + x) * 3;
          const r = rgbBuf[i], g = rgbBuf[i + 1], b = rgbBuf[i + 2];
          const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
          const lum = r * 0.299 + g * 0.587 + b * 0.114;
          const sat = maxC - minC;
          // Exclude bright white mullions/snow sills; mark dark neutral/cool window glass!
          if (lum < 118 && sat < 42) {
            isGlass = Math.min(255, Math.round((1 - lum / 122) * 360));
          }
        }
      }
      mask[y * w + x] = isGlass;
    }
  }
  const rgbMask = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const m = mask[i];
    rgbMask[i * 3] = m;
    rgbMask[i * 3 + 1] = m;
    rgbMask[i * 3 + 2] = m;
  }
  const buf = await sharp(rgbMask, { raw: { width: w, height: h, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

async function main() {
  // 1. Download real Poly Haven CC0 plaster textures
  await fetchPolyHavenPack('plastered_wall_02');
  await fetchPolyHavenPack('painted_plaster_wall');

  const S = 512;

  // 2. Process salted icy winter road (diff, nor, rough, alpha)
  const roadSrc = path.join(ART_DIR, 'winter_salted_asphalt_albedo_1798612581116.jpg');
  const roadRaw = await sharp(fs.readFileSync(roadSrc)).resize(S, S, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  const roadDiffBuf = await sharp(roadRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  fs.writeFileSync(path.join(V4_DIR, 'road_icy_diff.webp'), roadDiffBuf);
  const roadNorSz = await buildNormalMap(roadRaw, S, S, 2.2, path.join(V4_DIR, 'road_icy_nor.webp'));

  // Auto-derive wet tire track roughness & feathered alpha edge
  const rBuf = Buffer.alloc(S * S * 3);
  const aBuf = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / (S - 1);
      const i = (y * S + x) * 3;
      const lum = (roadRaw[i] * 0.299 + roadRaw[i + 1] * 0.587 + roadRaw[i + 2] * 0.114) / 255;
      // Tire tracks sit around u=0.22..0.38 and u=0.62..0.78 -> glossy wet ice (0.14..0.28)!
      const d1 = Math.min(1, Math.abs(u - 0.27) / 0.16);
      const d2 = Math.min(1, Math.abs(u - 0.73) / 0.16);
      const rutFactor = Math.max(1 - d1 * d1, 1 - d2 * d2);
      const edgeSnow = u < 0.11 ? 1 - u / 0.11 : u > 0.89 ? (u - 0.89) / 0.11 : 0;
      let rough = 0.58 - rutFactor * 0.40 + (lum > 0.74 ? 0.30 : 0) + edgeSnow * 0.35;
      rough = Math.max(0.12, Math.min(0.92, rough));
      const rv = Math.round(rough * 255);
      rBuf[i] = rv; rBuf[i + 1] = rv; rBuf[i + 2] = rv;

      // Soft feathered snow shoulders (outer 9%)
      const edge = Math.min(u, 1 - u);
      const av = Math.round(Math.max(0, Math.min(1, edge / 0.095)) * 255);
      aBuf[i] = av; aBuf[i + 1] = av; aBuf[i + 2] = av;
    }
  }
  fs.writeFileSync(path.join(V4_DIR, 'road_icy_rough.webp'), await sharp(rBuf, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 76 }).toBuffer());
  fs.writeFileSync(path.join(V4_DIR, 'road_icy_alpha.webp'), await sharp(aBuf, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 76 }).toBuffer());
  console.log(`[v4] road_icy_* complete (diff ${(roadDiffBuf.length / 1024).toFixed(1)} KB, nor ${(roadNorSz / 1024).toFixed(1)} KB)`);

  // 3. Process snowy trampled brick paving
  const paveSrc = path.join(ART_DIR, 'russian_winter_square_albedo_1798612579279.jpg');
  const paveRaw = await sharp(fs.readFileSync(paveSrc)).resize(S, S, { fit: 'cover' }).removeAlpha().raw().toBuffer();
  fs.writeFileSync(path.join(V4_DIR, 'snow_paving_diff.webp'), await sharp(paveRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer());
  await buildNormalMap(paveRaw, S, S, 2.8, path.join(V4_DIR, 'snow_paving_nor.webp'));
  const prBuf = Buffer.alloc(S * S * 3);
  for (let i = 0; i < S * S; i++) {
    const r = paveRaw[i * 3], g = paveRaw[i * 3 + 1], b = paveRaw[i * 3 + 2];
    const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
    // White snow = matte (0.88), exposed damp brick = glossy-satin (0.34)
    const rv = Math.round(Math.max(0.32, Math.min(0.92, lum > 0.62 ? 0.88 : 0.36)) * 255);
    prBuf[i * 3] = rv; prBuf[i * 3 + 1] = rv; prBuf[i * 3 + 2] = rv;
  }
  fs.writeFileSync(path.join(V4_DIR, 'snow_paving_rough.webp'), await sharp(prBuf, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 72 }).toBuffer());
  console.log('[v4] snow_paving_* complete');

  // 4. Process 4x4 interior parallax room atlas
  const roomsSrc = path.join(ART_DIR, 'russian_interior_atlas_4x4_1798612589640.jpg');
  const roomsBuf = await sharp(fs.readFileSync(roomsSrc)).resize(S, S, { fit: 'cover' }).webp({ quality: 78 }).toBuffer();
  fs.writeFileSync(path.join(V4_DIR, 'rooms_atlas.webp'), roomsBuf);
  console.log(`[v4] rooms_atlas.webp (${(roomsBuf.length / 1024).toFixed(1)} KB)`);

  // 5. Process 3 orthographic real facades (diff, nor, window glass mask)
  const facades = [
    ['facade_ural_wood', 'ural_wooden_house_facade_texture_1798612580456.jpg', 3, 2, 0.08, 0.09, 0.66, 0.72],
    ['facade_brick', 'russian_winter_brick_facade_texture_1798612580253.jpg', 4, 2, 0.06, 0.10, 0.72, 0.68],
    ['facade_classic', 'russian_neoclassical_facade_texture_v3_1798612635796.jpg', 3, 2, 0.12, 0.06, 0.64, 0.68],
  ];
  for (const [slug, fname, cols, rows, topM, botM, ww, wh] of facades) {
    const raw = await sharp(fs.readFileSync(path.join(ART_DIR, fname))).resize(S, S, { fit: 'cover' }).removeAlpha().raw().toBuffer();
    const diffBuf = await sharp(raw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer();
    fs.writeFileSync(path.join(V4_DIR, `${slug}.webp`), diffBuf);
    const nSz = await buildNormalMap(raw, S, S, 2.3, path.join(V4_DIR, `${slug}_nor.webp`));
    const mSz = await buildWindowMask(raw, S, S, path.join(V4_DIR, `${slug}_mask.webp`), cols, rows, topM, botM, ww, wh);
    console.log(`[v4] ${slug}: diff ${(diffBuf.length / 1024).toFixed(1)} KB | nor ${(nSz / 1024).toFixed(1)} KB | mask ${(mSz / 1024).toFixed(1)} KB`);
  }

  // 6. Photo-composite Soviet plastered apartment facade (`facade_panel`) from REAL Poly Haven plaster
  //    + REAL photographic window cutouts cropped straight from the brick facade (NO cartoon rectangles!)
  const brickSrcBuf = fs.readFileSync(path.join(ART_DIR, 'russian_winter_brick_facade_texture_1798612580253.jpg'));
  const plasterBase = fs.readFileSync(path.join(PBR_DIR, 'plastered_wall_02_diff.webp'));
  // Extract ONE crisp real recessed window unit (resize first -> buffer -> extract!)
  const brick512 = await sharp(brickSrcBuf).resize(S, S, { fit: 'cover' }).toBuffer();
  const winPatch = await sharp(brick512)
    .extract({ left: 26, top: 74, width: 78, height: 120 })
    .resize(74, 108)
    .toBuffer();

  const composites = [];
  const pCols = 4, pRows = 3;
  const pTop = 26, pBot = 46;
  const bodyH = S - pTop - pBot;
  const cw = S / pCols, ch = bodyH / pRows;
  for (let r = 0; r < pRows; r++) {
    for (let c = 0; c < pCols; c++) {
      composites.push({
        input: winPatch,
        left: Math.round(c * cw + (cw - 74) * 0.5),
        top: Math.round(pTop + r * ch + (ch - 108) * 0.48),
      });
    }
  }
  // Subtle dark concrete plinth strip & pale horizontal cornice bands from real plaster tone
  const plinthOverlay = await sharp({ create: { width: S, height: pBot, channels: 4, background: { r: 78, g: 82, b: 86, alpha: 0.72 } } }).png().toBuffer();
  const corniceOverlay = await sharp({ create: { width: S, height: 8, channels: 4, background: { r: 226, g: 230, b: 234, alpha: 0.65 } } }).png().toBuffer();
  composites.push({ input: plinthOverlay, left: 0, top: S - pBot });
  composites.push({ input: corniceOverlay, left: 0, top: pTop - 6 });
  composites.push({ input: corniceOverlay, left: 0, top: Math.round(pTop + ch) - 2 });
  composites.push({ input: corniceOverlay, left: 0, top: Math.round(pTop + ch * 2) - 2 });

  const panelRaw = await sharp(plasterBase)
    .resize(S, S, { fit: 'cover' })
    .modulate({ brightness: 1.12, saturation: 0.45 })
    .composite(composites)
    .removeAlpha()
    .raw()
    .toBuffer();
  const panelDiff = await sharp(panelRaw, { raw: { width: S, height: S, channels: 3 } }).webp({ quality: 80 }).toBuffer();
  fs.writeFileSync(path.join(V4_DIR, 'facade_panel.webp'), panelDiff);
  await buildNormalMap(panelRaw, S, S, 2.0, path.join(V4_DIR, 'facade_panel_nor.webp'));
  await buildWindowMask(panelRaw, S, S, path.join(V4_DIR, 'facade_panel_mask.webp'), pCols, pRows, pTop / S, pBot / S, 0.56, 0.74);
  console.log(`[v4] facade_panel (photo-composited): ${(panelDiff.length / 1024).toFixed(1)} KB`);

  const files = fs.readdirSync(V4_DIR);
  const totalKB = files.reduce((s, f) => s + fs.statSync(path.join(V4_DIR, f)).size, 0) / 1024;
  console.log(`=== DONE: ${files.length} v4 WebP assets, total ${totalKB.toFixed(1)} KB ===`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
