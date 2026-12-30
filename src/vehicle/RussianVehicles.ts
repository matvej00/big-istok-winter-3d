import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

let cachedAoTex: THREE.CanvasTexture | null = null;
function getVehicleAoTexture(): THREE.CanvasTexture {
  if (!cachedAoTex) {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 64, 8, 32, 64, 52);
    g.addColorStop(0.0, 'rgba(8,12,22,0.88)');
    g.addColorStop(0.6, 'rgba(10,16,28,0.44)');
    g.addColorStop(1.0, 'rgba(10,16,28,0.0)');
    ctx.fillStyle = g;
    ctx.save();
    ctx.scale(0.86, 1.24);
    ctx.fillRect(0, -10, 80, 120);
    ctx.restore();
    cachedAoTex = new THREE.CanvasTexture(c);
  }
  return cachedAoTex;
}

function addBox(arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx = 0): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx !== 0) g.rotateX(rx);
  g.translate(x, y, z);
  const ni = g.index ? g.toNonIndexed() : g;
  if (ni !== g) g.dispose();
  arr.push(ni);
}

function addWheel(arr: THREE.BufferGeometry[], radius: number, width: number, x: number, z: number): void {
  const g = new THREE.CylinderGeometry(radius, radius, width, 14);
  g.rotateZ(Math.PI * 0.5);
  g.translate(x, radius, z);
  const ni = g.index ? g.toNonIndexed() : g;
  if (ni !== g) g.dispose();
  arr.push(ni);
}

function addRoundLamp(arr: THREE.BufferGeometry[], radius: number, depth: number, x: number, y: number, z: number): void {
  const g = new THREE.CylinderGeometry(radius, radius, depth, 10);
  g.rotateX(Math.PI * 0.5);
  g.translate(x, y, z);
  const ni = g.index ? g.toNonIndexed() : g;
  if (ni !== g) g.dispose();
  arr.push(ni);
}

function mergeBucket(arr: THREE.BufferGeometry[], mat: THREE.Material, castShadow: boolean, receiveShadow = true): THREE.Mesh | null {
  if (arr.length === 0) return null;
  const merged = mergeGeometries(arr, false);
  arr.forEach((g) => g.dispose());
  if (!merged) return null;
  const m = new THREE.Mesh(merged, mat);
  m.castShadow = castShadow;
  m.receiveShadow = receiveShadow;
  return m;
}

function addAoQuad(group: THREE.Group, w: number, l: number): void {
  const aoGeo = new THREE.PlaneGeometry(w, l);
  aoGeo.rotateX(-Math.PI / 2);
  const aoMesh = new THREE.Mesh(
    aoGeo,
    new THREE.MeshBasicMaterial({
      map: getVehicleAoTexture(),
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -6,
    })
  );
  aoMesh.position.y = 0.03;
  group.add(aoMesh);
}

/**
 * Iconic Ural Soviet UAZ-452 «Буханка» utility van (4.36m × 1.94m × 2.06m).
 * Merged strictly into 3–4 draw calls total (body, dark trim/wheels, glass, optional snow cap)!
 */
export function createUazBukhanka(
  colorHex: number,
  envMap: THREE.Texture | null = null,
  withSnowCap = true,
  isParked = false
): THREE.Group {
  const group = new THREE.Group();
  const bodyGeos: THREE.BufferGeometry[] = [];
  const trimGeos: THREE.BufferGeometry[] = [];
  const glassGeos: THREE.BufferGeometry[] = [];
  const snowGeos: THREE.BufferGeometry[] = [];

  // Rounded-loaf cab-over body (classic loaf silhouette!)
  addBox(bodyGeos, 1.92, 1.38, 4.24, 0, 1.16, 0);
  // Sloped upper cab/roof crown
  addBox(bodyGeos, 1.80, 0.24, 4.02, 0, 1.92, -0.02);
  addBox(bodyGeos, 1.62, 0.12, 3.74, 0, 2.04, -0.04);
  // Protruding rounded front nose bulge
  addBox(bodyGeos, 1.82, 0.68, 0.22, 0, 0.88, 2.12);
  // Subtle wheel-arch fenders
  for (const sx of [-0.95, 0.95]) {
    addBox(bodyGeos, 0.08, 0.24, 0.92, sx, 0.92, 1.24);
    addBox(bodyGeos, 0.08, 0.24, 0.92, sx, 0.92, -1.24);
  }

  // Dark steel bumpers, radiator grille, headlamp housings, mirrors, spare bracket & off-road wheels (y=0 exact!)
  addBox(trimGeos, 1.96, 0.16, 0.14, 0, 0.56, 2.26);
  addBox(trimGeos, 1.96, 0.16, 0.14, 0, 0.56, -2.18);
  addBox(trimGeos, 0.86, 0.34, 0.06, 0, 0.92, 2.22);
  for (const sx of [-0.62, 0.62]) {
    addRoundLamp(trimGeos, 0.13, 0.08, sx, 0.92, 2.22);
    addBox(trimGeos, 0.12, 0.24, 0.10, sx * 1.65, 1.48, 1.92);
    addBox(trimGeos, 0.18, 0.12, 0.06, sx * 1.15, 0.86, -2.14);
  }
  // Undercarriage & 4 off-road wheels (radius 0.40 -> bottom at y=0.00!)
  addBox(trimGeos, 1.56, 0.18, 3.65, 0, 0.48, 0);
  addWheel(trimGeos, 0.40, 0.25, -0.86, 1.24);
  addWheel(trimGeos, 0.40, 0.25, 0.86, 1.24);
  addWheel(trimGeos, 0.40, 0.25, -0.86, -1.24);
  addWheel(trimGeos, 0.40, 0.25, 0.86, -1.24);
  // Subtle wheel hubs
  for (const [hx, hz] of [[-0.99, 1.24], [0.99, 1.24], [-0.99, -1.24], [0.99, -1.24]]) {
    addRoundLamp(trimGeos, 0.14, 0.04, hx, 0.40, hz);
  }

  // Split front windshield, rear twin windows & 3 side passenger windows per side
  for (const sx of [-0.41, 0.41]) {
    addBox(glassGeos, 0.72, 0.50, 0.06, sx, 1.54, 2.11, -0.10);
    addBox(glassGeos, 0.58, 0.46, 0.06, sx, 1.56, -2.12);
  }
  for (const sx of [-0.96, 0.96]) {
    addBox(glassGeos, 0.05, 0.50, 0.78, sx, 1.54, 1.38);
    addBox(glassGeos, 0.05, 0.48, 0.96, sx, 1.54, 0.18);
    addBox(glassGeos, 0.05, 0.48, 0.96, sx, 1.54, -1.04);
  }

  if (withSnowCap) {
    addBox(snowGeos, 1.52, 0.07, 3.55, 0, 2.11, -0.05);
  }

  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: colorHex,
    roughness: 0.42,
    metalness: 0.18,
    clearcoat: 0.55,
    clearcoatRoughness: 0.28,
    envMap,
    envMapIntensity: 1.25,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x1e2329, roughness: 0.85, metalness: 0.12 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x172432,
    roughness: 0.09,
    metalness: 0.30,
    clearcoat: 0.85,
    envMap,
    envMapIntensity: 1.45,
  });
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xebf1f8, roughness: 0.90, metalness: 0.02 });

  const mBody = mergeBucket(bodyGeos, bodyMat, !isParked);
  const mTrim = mergeBucket(trimGeos, trimMat, !isParked);
  const mGlass = mergeBucket(glassGeos, glassMat, false);
  const mSnow = mergeBucket(snowGeos, snowMat, false);
  if (mBody) group.add(mBody);
  if (mTrim) group.add(mTrim);
  if (mGlass) group.add(mGlass);
  if (mSnow) group.add(mSnow);
  if (isParked) addAoQuad(group, 2.32, 4.78);
  return group;
}

/**
 * Iconic Russian GAZ-3221 / «Газель» cargo/minibus van (5.20m × 2.05m × 2.18m).
 * Merged strictly into 3–4 draw calls total!
 */
export function createGazelleVan(
  colorHex: number,
  envMap: THREE.Texture | null = null,
  withSnowCap = true,
  isParked = false
): THREE.Group {
  const group = new THREE.Group();
  const bodyGeos: THREE.BufferGeometry[] = [];
  const trimGeos: THREE.BufferGeometry[] = [];
  const glassGeos: THREE.BufferGeometry[] = [];
  const snowGeos: THREE.BufferGeometry[] = [];

  // Short sloped hood + front cab + tall boxy cargo/minibus body
  addBox(bodyGeos, 1.98, 0.72, 1.05, 0, 0.82, 2.06);
  addBox(bodyGeos, 1.96, 1.62, 3.85, 0, 1.30, -0.58);
  addBox(bodyGeos, 1.88, 0.16, 3.74, 0, 2.14, -0.58);
  // Sloped cab windshield transition
  addBox(bodyGeos, 1.96, 0.90, 0.72, 0, 1.62, 1.36, -0.34);

  // Dark bumpers, grille, sliding door track groove, mirrors & 4 wheels (radius 0.38 -> y=0 exact!)
  addBox(trimGeos, 2.04, 0.24, 0.20, 0, 0.50, 2.54);
  addBox(trimGeos, 2.04, 0.20, 0.16, 0, 0.50, -2.52);
  addBox(trimGeos, 1.18, 0.34, 0.08, 0, 0.86, 2.58);
  addBox(trimGeos, 0.05, 0.06, 1.45, 0.99, 1.24, -0.25); // sliding door rail
  for (const sx of [-1.06, 1.06]) {
    addBox(trimGeos, 0.14, 0.30, 0.12, sx, 1.42, 1.56);
  }
  addBox(trimGeos, 1.64, 0.18, 4.45, 0, 0.44, -0.05);
  addWheel(trimGeos, 0.38, 0.24, -0.92, 1.58);
  addWheel(trimGeos, 0.38, 0.24, 0.92, 1.58);
  addWheel(trimGeos, 0.38, 0.24, -0.92, -1.48);
  addWheel(trimGeos, 0.38, 0.24, 0.92, -1.48);

  // Front windshield, cab side windows & side passenger/van windows
  addBox(glassGeos, 1.74, 0.66, 0.06, 0, 1.60, 1.74, -0.34);
  for (const sx of [-0.99, 0.99]) {
    addBox(glassGeos, 0.05, 0.60, 0.86, sx, 1.56, 1.22);
    addBox(glassGeos, 0.05, 0.58, 1.18, sx, 1.58, -0.04);
    addBox(glassGeos, 0.05, 0.58, 1.12, sx, 1.58, -1.42);
  }
  for (const sx of [-0.46, 0.46]) {
    addBox(glassGeos, 0.66, 0.56, 0.06, sx, 1.58, -2.51);
  }

  if (withSnowCap) {
    addBox(snowGeos, 1.78, 0.07, 3.62, 0, 2.23, -0.58);
    addBox(snowGeos, 1.72, 0.04, 0.82, 0, 1.19, 2.12, 0.14);
  }

  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: colorHex,
    roughness: 0.36,
    metalness: 0.16,
    clearcoat: 0.68,
    clearcoatRoughness: 0.22,
    envMap,
    envMapIntensity: 1.3,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x1d2228, roughness: 0.85, metalness: 0.1 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x172432,
    roughness: 0.08,
    metalness: 0.32,
    clearcoat: 0.85,
    envMap,
    envMapIntensity: 1.45,
  });
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xebf1f8, roughness: 0.90, metalness: 0.02 });

  const mBody = mergeBucket(bodyGeos, bodyMat, !isParked);
  const mTrim = mergeBucket(trimGeos, trimMat, !isParked);
  const mGlass = mergeBucket(glassGeos, glassMat, false);
  const mSnow = mergeBucket(snowGeos, snowMat, false);
  if (mBody) group.add(mBody);
  if (mTrim) group.add(mTrim);
  if (mGlass) group.add(mGlass);
  if (mSnow) group.add(mSnow);
  if (isParked) addAoQuad(group, 2.45, 5.55);
  return group;
}
