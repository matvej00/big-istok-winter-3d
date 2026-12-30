import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { Heightmap } from '../world/Heightmap';

interface WheelTrailState {
  hasPrev: boolean;
  px: number;
  py: number;
  pz: number;
  rx: number;
  rz: number;
  cursor: number;
}

/**
 * Pooled single-draw-call dynamic tire-track ribbon system behind all 4 VAZ-2107 wheels.
 * Uses a fixed ring buffer (4 wheels × 140 quad segments = 560 quads) laid flush on the road/snow
 * with soft dark-icy alpha tapering smoothly during drifting, braking, and straight driving.
 */
export class TireTrackSystem {
  readonly mesh: THREE.Mesh;

  private readonly maxPerWheel = 140;
  private readonly numWheels = 4;
  private readonly totalQuads: number;
  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;
  private readonly colors: Float32Array;
  private readonly trails: WheelTrailState[] = [];
  private readonly wheelAges: Float32Array;
  private readonly halfWidth = 0.135;
  private activeSegments = 0;

  constructor(scene: THREE.Scene) {
    this.totalQuads = this.numWheels * this.maxPerWheel;
    const vertCount = this.totalQuads * 4;
    const triCount = this.totalQuads * 2;

    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);
    this.colors = new Float32Array(vertCount * 3);
    this.wheelAges = new Float32Array(this.totalQuads);

    for (let i = 0; i < vertCount; i++) {
      this.positions[i * 3 + 1] = -999;
      this.colors[i * 3] = 0.18;
      this.colors[i * 3 + 1] = 0.22;
      this.colors[i * 3 + 2] = 0.28;
    }

    const indices = new Uint32Array(triCount * 3);
    for (let q = 0; q < this.totalQuads; q++) {
      const v = q * 4;
      const idx = q * 6;
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const tex = this.createTrackTexture();
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.42,
      vertexColors: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -10,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.name = 'VazTireTracks';
    scene.add(this.mesh);

    for (let w = 0; w < this.numWheels; w++) {
      this.trails.push({
        hasPrev: false,
        px: 0,
        py: 0,
        pz: 0,
        rx: 1,
        rz: 0,
        cursor: 0,
      });
    }
  }

  private createTrackTexture(): THREE.CanvasTexture {
    const W = 64;
    const H = 64;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    // Two dark icy tire-tread ribs fading softly at lateral edges
    ctx.clearRect(0, 0, W, H);
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0.0, 'rgba(18,24,34,0.0)');
    g.addColorStop(0.18, 'rgba(18,24,34,0.85)');
    g.addColorStop(0.42, 'rgba(18,24,34,0.35)');
    g.addColorStop(0.58, 'rgba(18,24,34,0.35)');
    g.addColorStop(0.82, 'rgba(18,24,34,0.85)');
    g.addColorStop(1.0, 'rgba(18,24,34,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // Subtle chevron tread grooves
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    for (let y = 0; y < H; y += 10) {
      ctx.fillRect(6, y, W - 12, 2);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  get segmentCount(): number {
    return this.activeSegments;
  }

  clear(): void {
    for (let i = 0; i < this.totalQuads * 4; i++) {
      this.positions[i * 3 + 1] = -999;
    }
    this.wheelAges.fill(0);
    for (const t of this.trails) {
      t.hasPrev = false;
      t.cursor = 0;
    }
    this.activeSegments = 0;
    this.mesh.geometry.attributes.position.needsUpdate = true;
  }

  update(
    vehicle: CANNON.RaycastVehicle,
    heightmap: Heightmap,
    driftAngleDeg: number,
    isBraking: boolean,
    contactsOverride?: Array<{ hit: boolean; x: number; y: number; z: number }>
  ): void {
    let dirty = false;
    const intensity = Math.min(1.0, 0.35 + (driftAngleDeg / 35) * 0.5 + (isBraking ? 0.3 : 0));
    const shade = 0.38 - intensity * 0.22; // darker slush rut during drift/brake!

    for (let w = 0; w < this.numWheels; w++) {
      const tr = this.trails[w];
      const ov = contactsOverride?.[w];
      const wi = vehicle.wheelInfos[w];
      const hit = ov ? ov.hit : wi.isInContact;
      if (!hit) {
        tr.hasPrev = false;
        continue;
      }

      const cx = ov ? ov.x : wi.raycastResult.hitPointWorld.x;
      const cz = ov ? ov.z : wi.raycastResult.hitPointWorld.z;
      const cy = heightmap.getHeight(cx, cz) + 0.088;

      if (!tr.hasPrev) {
        tr.hasPrev = true;
        tr.px = cx;
        tr.py = cy;
        tr.pz = cz;
        continue;
      }

      const dx = cx - tr.px;
      const dz = cz - tr.pz;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.52) continue;
      if (dist > 6.5) {
        // Jump/teleport — break ribbon cleanly
        tr.px = cx;
        tr.py = cy;
        tr.pz = cz;
        continue;
      }

      const rx = -dz / dist;
      const rz = dx / dist;
      const qIdx = w * this.maxPerWheel + tr.cursor;
      const vBase = qIdx * 4;

      const plx = tr.px - tr.rx * this.halfWidth;
      const plz = tr.pz - tr.rz * this.halfWidth;
      const prx = tr.px + tr.rx * this.halfWidth;
      const prz = tr.pz + tr.rz * this.halfWidth;

      const clx = cx - rx * this.halfWidth;
      const clz = cz - rz * this.halfWidth;
      const crx = cx + rx * this.halfWidth;
      const crz = cz + rz * this.halfWidth;

      const p = this.positions;
      p[vBase * 3] = plx; p[vBase * 3 + 1] = tr.py; p[vBase * 3 + 2] = plz;
      p[(vBase + 1) * 3] = prx; p[(vBase + 1) * 3 + 1] = tr.py; p[(vBase + 1) * 3 + 2] = prz;
      p[(vBase + 2) * 3] = clx; p[(vBase + 2) * 3 + 1] = cy; p[(vBase + 2) * 3 + 2] = clz;
      p[(vBase + 3) * 3] = crx; p[(vBase + 3) * 3 + 1] = cy; p[(vBase + 3) * 3 + 2] = crz;

      const uv = this.uvs;
      uv[vBase * 2] = 0; uv[vBase * 2 + 1] = 0;
      uv[(vBase + 1) * 2] = 1; uv[(vBase + 1) * 2 + 1] = 0;
      uv[(vBase + 2) * 2] = 0; uv[(vBase + 2) * 2 + 1] = 1;
      uv[(vBase + 3) * 2] = 1; uv[(vBase + 3) * 2 + 1] = 1;

      const col = this.colors;
      for (let k = 0; k < 4; k++) {
        col[(vBase + k) * 3] = shade;
        col[(vBase + k) * 3 + 1] = shade + 0.04;
        col[(vBase + k) * 3 + 2] = shade + 0.1;
      }

      if (this.wheelAges[qIdx] === 0) this.activeSegments++;
      this.wheelAges[qIdx] = 1;

      tr.px = cx;
      tr.py = cy;
      tr.pz = cz;
      tr.rx = rx;
      tr.rz = rz;
      tr.cursor = (tr.cursor + 1) % this.maxPerWheel;
      dirty = true;
    }

    if (dirty) {
      this.mesh.geometry.attributes.position.needsUpdate = true;
      this.mesh.geometry.attributes.uv.needsUpdate = true;
      this.mesh.geometry.attributes.color.needsUpdate = true;
    }
  }
}
