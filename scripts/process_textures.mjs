/**
 * Converts our photorealistic generated winter assets into compact WebP PBR & alpha-cutout cards:
 *   public/textures/winter/winter_road_diff.webp
 *   public/textures/winter/winter_road_rough.webp
 *   public/textures/winter/winter_road_alpha.webp
 *   public/textures/winter/spruce_card.webp (RGBA alpha-cutout!)
 *   public/textures/winter/birch_card.webp (RGBA alpha-cutout!)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'textures', 'winter');
await fs.mkdir(OUT, { recursive: true });

const ARTIFACT_DIR = 'C:\\Users\\Пользователь\\.gemini\\antigravity\\brain\\5089b5bb-e4f3-4385-8d1e-018b78dadcc0';
const ROAD_SRC = path.join(ARTIFACT_DIR, 'russian_winter_road_texture_v2_1798577603927.jpg');
const SPRUCE_SRC = path.join(ARTIFACT_DIR, 'winter_siberian_spruce_isolated_1798577721675.jpg');
const BIRCH_SRC = path.join(ARTIFACT_DIR, 'winter_birch_crown_hoarfrost_1798577720515.jpg');

async function makeAlphaCutout(srcPath, destPath, size, blackThresh, softRange) {
  const { data, info } = await sharp(srcPath)
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0 } })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const lum = Math.max(r, g, b);
    let a = 0;
    if (lum > blackThresh + softRange) {
      a = 255;
    } else if (lum > blackThresh) {
      a = Math.round(((lum - blackThresh) / softRange) * 255);
    }
    out[i + 3] = a;
    // Slight brightness lift so winter frost looks crisp against sky
    if (a > 0 && lum < 220) {
      out[i] = Math.min(255, Math.round(r * 1.08));
      out[i + 1] = Math.min(255, Math.round(g * 1.08));
      out[i + 2] = Math.min(255, Math.round(b * 1.08));
    }
  }
  await sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } })
    .webp({ quality: 82, alphaQuality: 85 })
    .toFile(destPath);
  const st = await fs.stat(destPath);
  console.log(`  Cutout ${path.basename(destPath)}: ${(st.size / 1024).toFixed(0)} KB`);
}

async function processRoad() {
  const S = 512;
  const { data, info } = await sharp(ROAD_SRC)
    .resize(S, S, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // 1. Diffuse WebP
  const diffOut = path.join(OUT, 'winter_road_diff.webp');
  await sharp(data, { raw: { width: S, height: S, channels: 3 } })
    .webp({ quality: 82 })
    .toFile(diffOut);

  // 2. Derived Roughness map: dark wet tire tracks = low roughness (0.12 -> 32), snow/slush = matte (0.90 -> 230)
  const roughBuf = Buffer.alloc(S * S);
  const alphaBuf = Buffer.alloc(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const idx = (y * S + x) * 3;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
      // Dark asphalt wheel tracks -> glossy wet reflection!
      const isWet = Math.max(0, Math.min(1, (0.42 - lum) / 0.22));
      roughBuf[y * S + x] = Math.round(230 * (1 - isWet) + 32 * isWet);

      // Soft feathered edge alpha along outer 9% of snow shoulders
      const u = x / (S - 1);
      let a = 255;
      if (u < 0.09) a = Math.round((u / 0.09) * 255);
      else if (u > 0.91) a = Math.round(((1 - u) / 0.09) * 255);
      alphaBuf[y * S + x] = a;
    }
  }

  const roughOut = path.join(OUT, 'winter_road_rough.webp');
  await sharp(roughBuf, { raw: { width: S, height: S, channels: 1 } })
    .webp({ quality: 78 })
    .toFile(roughOut);

  const alphaOut = path.join(OUT, 'winter_road_alpha.webp');
  await sharp(alphaBuf, { raw: { width: S, height: S, channels: 1 } })
    .webp({ quality: 78 })
    .toFile(alphaOut);

  for (const p of [diffOut, roughOut, alphaOut]) {
    console.log(`  Road ${path.basename(p)}: ${((await fs.stat(p)).size / 1024).toFixed(0)} KB`);
  }
  console.log(`  info: ${info.width}x${info.height}`);
}

async function main() {
  await processRoad();
  await makeAlphaCutout(SPRUCE_SRC, path.join(OUT, 'spruce_card.webp'), 512, 18, 28);
  await makeAlphaCutout(BIRCH_SRC, path.join(OUT, 'birch_card.webp'), 512, 22, 34);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
