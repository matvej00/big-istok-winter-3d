/**
 * Downloads and optimizes verified CC-BY 4.0 / CC0 1.0 3D models, HDRIs, and PBR textures.
 * Outputs:
 *   public/models/vaz2107.glb
 *   public/models/props/*.glb
 *   public/models/characters/*.glb (lazy loaded in Snowball mode)
 *   public/textures/pbr/*.webp
 *   public/textures/env/*.hdr
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RAW = path.join(ROOT, 'data', 'raw');
const PUB_MODELS = path.join(ROOT, 'public', 'models');
const PUB_PROPS = path.join(PUB_MODELS, 'props');
const PUB_PBR = path.join(ROOT, 'public', 'textures', 'pbr');
const PUB_ENV = path.join(ROOT, 'public', 'textures', 'env');

for (const d of [RAW, PUB_MODELS, PUB_PROPS, PUB_PBR, PUB_ENV]) {
  await fs.mkdir(d, { recursive: true });
}

async function downloadFile(url, dest) {
  try {
    const st = await fs.stat(dest);
    if (st.size > 1000) {
      return st.size;
    }
  } catch {
    // download needed
  }
  console.log(`Downloading ${url} ...`);
  await execFileAsync('curl.exe', [
    '-4', '-sSL', '--fail', '--retry', '3', '--retry-delay', '2',
    '--connect-timeout', '20', '--max-time', '180',
    '-A', 'BigIstokWinter3D/1.0',
    '-o', dest, url,
  ], { maxBuffer: 64 * 1024 * 1024 });
  const st = await fs.stat(dest);
  return st.size;
}

async function fetchJson(url) {
  const { stdout } = await execFileAsync('curl.exe', [
    '-4', '-sSL', '--fail', '--retry', '3',
    '--connect-timeout', '20', '--max-time', '40',
    '-A', 'BigIstokWinter3D/1.0',
    url,
  ], { maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function optimizeGlb(srcPath, destPath, { maxTex = 1024, quality = 80, compressMesh = true } = {}) {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.encoder': MeshoptEncoder,
      'meshopt.decoder': MeshoptDecoder,
    });
  const doc = await io.read(srcPath);
  // Compress embedded textures directly with top-level sharp@0.33.5 (avoids nested ndarray-pixels sharp binary mismatch)
  let convertedAny = false;
  for (const tex of doc.getRoot().listTextures()) {
    const rawImg = tex.getImage();
    if (!rawImg || rawImg.byteLength < 1024) continue;
    try {
      const buf = Buffer.from(rawImg.buffer, rawImg.byteOffset, rawImg.byteLength);
      const outBuf = await sharp(buf)
        .resize(maxTex, maxTex, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toBuffer();
      if (outBuf.byteLength < buf.byteLength) {
        tex.setImage(new Uint8Array(outBuf));
        tex.setMimeType('image/webp');
        convertedAny = true;
      }
    } catch (e) {
      console.warn(`  Skipping texture ${tex.getName()}: ${e.message}`);
    }
  }
  if (convertedAny) {
    const ext = doc.createExtension(EXTTextureWebP);
    ext.setRequired(false);
  }
  await io.write(destPath, doc);
  const st = await fs.stat(destPath);
  const rawSt = await fs.stat(srcPath);
  const hash = crypto.createHash('sha256').update(await fs.readFile(destPath)).digest('hex').slice(0, 12);
  console.log(`  Optimized ${path.basename(destPath)}: ${(rawSt.size / 1024).toFixed(0)} KB -> ${(st.size / 1024).toFixed(0)} KB (sha ${hash})`);
  return { size: st.size, sha: hash, doc };
}

async function main() {
  // 1. VAZ-2107 (CC-BY 4.0, Arkady Gribachev)
  const vazUrl = 'https://raw.githubusercontent.com/TUIlmenauAMS/multimedia_programming_seminars/main/old_car_-_vaz_2107.glb';
  const vazRaw = path.join(RAW, 'vaz2107_raw.glb');
  await downloadFile(vazUrl, vazRaw);
  const vazOut = path.join(PUB_MODELS, 'vaz2107.glb');
  try {
    const res = await optimizeGlb(vazRaw, vazOut, { maxTex: 512, quality: 78, compressMesh: true });
    console.log('VAZ-2107 nodes:', res.doc.getRoot().listNodes().map(n => n.getName()).slice(0, 40));
    console.log('VAZ-2107 meshes:', res.doc.getRoot().listMeshes().map(m => m.getName()).slice(0, 40));
  } catch (e) {
    console.warn('VAZ optimize with meshopt failed, retrying without weld/meshopt:', e.message);
    await optimizeGlb(vazRaw, vazOut, { maxTex: 512, quality: 74, compressMesh: false });
  }

  // 2. CC0 Realistic Props, Railcars, NPC Cars (Kenney & Quaternius via mintdotgg/free-low-poly-models)
  const propBase = 'https://raw.githubusercontent.com/mintdotgg/free-low-poly-models/main/glb/';
  const props = [
    'gondola-rail-car.glb',
    'rail-tank-car.glb',
    'street-name-sign.glb',
    'street-traffic-light.glb',
    'luxury-suv.glb',
    'spoiler-sport-sedan.glb',
    'flatbed-delivery-van.glb',
  ];
  for (const name of props) {
    const rawP = path.join(RAW, `prop_${name}`);
    const outP = path.join(PUB_PROPS, name);
    await downloadFile(propBase + name, rawP);
    await optimizeGlb(rawP, outP, { maxTex: 256, quality: 78, compressMesh: false });
  }

  // 3. Poly Haven CC0 HDRIs (1k) — winter day & winter evening
  for (const [id, outName] of [
    ['horn-koppe_snow', 'winter_day_1k.hdr'],
    ['blaubeuren_night', 'winter_evening_1k.hdr'],
  ]) {
    const outH = path.join(PUB_ENV, outName);
    try {
      const st = await fs.stat(outH);
      if (st.size > 10000) {
        console.log(`  Cached ${outName} (${(st.size / 1024).toFixed(0)} KB)`);
        continue;
      }
    } catch { /* fetch */ }
    const meta = await fetchJson(`https://api.polyhaven.com/files/${id}`);
    const url = meta?.hdri?.['1k']?.hdr?.url;
    if (!url) throw new Error(`Missing 1k HDR URL for ${id}`);
    const sz = await downloadFile(url, outH);
    console.log(`  Downloaded ${outName}: ${(sz / 1024).toFixed(0)} KB`);
  }

  // 4. Poly Haven CC0 PBR textures -> 512x512 WebP (photorealistic snow, asphalt, brick, wood, plaster, metal, paving)
  for (const texId of [
    'snow_02',
    'asphalt_snow',
    'asphalt_02',
    'brick_wall_001',
    'brown_planks_03',
    'beige_wall_001',
    'blue_plaster_weathered',
    'box_profile_metal_sheet',
    'brick_pavement',
  ]) {
    const meta = await fetchJson(`https://api.polyhaven.com/files/${texId}`);
    for (const [key, suffix] of [
      ['Diffuse', 'diff'],
      ['nor_gl', 'nor'],
      ['Rough', 'rough'],
    ]) {
      const info = meta?.[key]?.['1k'];
      const srcUrl = info?.jpg?.url || info?.png?.url;
      if (!srcUrl) continue;
      const ext = info?.jpg?.url ? 'jpg' : 'png';
      const rawT = path.join(RAW, `${texId}_${suffix}.${ext}`);
      const outT = path.join(PUB_PBR, `${texId}_${suffix}.webp`);
      try {
        const st = await fs.stat(outT);
        if (st.size > 500) {
          console.log(`  Cached ${path.basename(outT)} (${(st.size / 1024).toFixed(0)} KB)`);
          continue;
        }
      } catch { /* generate */ }
      await downloadFile(srcUrl, rawT);
      await sharp(rawT)
        .resize(512, 512, { fit: 'cover' })
        .webp({ quality: suffix === 'nor' ? 82 : 76 })
        .toFile(outT);
      const st = await fs.stat(outT);
      console.log(`  Texture ${path.basename(outT)}: ${(st.size / 1024).toFixed(0)} KB`);
    }
  }

  // Print total sizes summary
  async function dirSize(dir) {
    let total = 0;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) total += await dirSize(full);
      else total += (await fs.stat(full)).size;
    }
    return total;
  }
  const vazSz = (await fs.stat(vazOut)).size;
  const propsSz = await dirSize(PUB_PROPS);
  const pbrSz = await dirSize(PUB_PBR);
  const envSz = await dirSize(PUB_ENV);
  console.log('\n=== ASSET BUDGET SUMMARY ===');
  console.log(`  vaz2107.glb: ${(vazSz / 1048576).toFixed(2)} MB`);
  console.log(`  props/*.glb: ${(propsSz / 1048576).toFixed(2)} MB`);
  console.log(`  pbr/*.webp:  ${(pbrSz / 1048576).toFixed(2)} MB`);
  console.log(`  env (day):   ${((await fs.stat(path.join(PUB_ENV, 'winter_day_1k.hdr'))).size / 1048576).toFixed(2)} MB`);
  console.log(`  env (total): ${(envSz / 1048576).toFixed(2)} MB (evening lazy-loaded)`);
}

main().catch(err => {
  console.error('Asset fetch failed:', err);
  process.exit(1);
});
