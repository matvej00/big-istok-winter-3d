import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingRec, ChunkData, LodHorizonData, RoadRec, WorldManifest } from '../types/world';
import { TERRAIN_GRID } from './Heightmap';
import { TerrainSystem, ensureCCW2D } from './TerrainSystem';
import { SurfaceLibrary } from './SurfaceLibrary';
import { TreeLibrary, type TreePlacement } from './TreeLibrary';
import { LightingSystem } from '../engine/LightingSystem';
import { LandmarkBuilder } from './LandmarkBuilder';
import { assetUrl, yieldToMain } from '../utils/yield';

interface ActiveChunk {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  colliders: CANNON.Body[];
  lodIndices: number[];
}

const SKIP_OSM_IDS = new Set([1465639819, 1465639820, 135308704]);

function hash2d(x: number, z: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Full 1:1 Streaming World Manager for Bolshoy Istok (260 chunks, 2,579 real OSM buildings!):
 *  - Dynamically streams 3x3 LOD0 chunks around the VAZ-2107 with scheduler.yield() slicing
 *  - Merges building walls/roofs by material bucket inside each chunk (~12-18 draw calls/chunk!)
 *  - Hides LOD2 distant silhouette instances for loaded chunks (zero z-fighting / double draw!)
 *  - Fills empty land with realistic Russian fences, frosted birches, snow-laden spruces,
 *    streetlamps with evening radial glow halos, bus stop pavilions, railway tracks & parked cars!
 */
export class WorldManager {
  readonly root = new THREE.Group();
  readonly landmarks: LandmarkBuilder;

  private readonly terrain: TerrainSystem;
  private readonly surfaces: SurfaceLibrary;
  private readonly trees: TreeLibrary;
  private readonly lighting: LightingSystem;
  private readonly world: CANNON.World;
  private readonly manifest: WorldManifest;
  private readonly validChunks = new Set<string>();
  private readonly activeChunks = new Map<string, ActiveChunk>();
  private readonly loadingKeys = new Set<string>();
  private readonly chunkSize: number;

  private lodData: LodHorizonData | null = null;
  private lodInst: THREE.InstancedMesh | null = null;
  private readonly lodBaseMatrices: THREE.Matrix4[] = [];
  private readonly chunkToLodIndices = new Map<string, number[]>();
  private readonly parkedCarProtos: THREE.Object3D[] = [];
  private readonly gltfLoader = new GLTFLoader();

  private readonly fenceMat: THREE.MeshStandardMaterial;
  private readonly poleMat = new THREE.MeshStandardMaterial({ color: 0x3b424c, roughness: 0.65, metalness: 0.45 });
  private readonly railSteelMat = new THREE.MeshStandardMaterial({ color: 0x565c64, roughness: 0.4, metalness: 0.85 });
  private readonly woodMat = new THREE.MeshStandardMaterial({ color: 0x5c3e28, roughness: 0.9 });
  private readonly busStopMat = new THREE.MeshStandardMaterial({ color: 0x2f4d70, roughness: 0.55, metalness: 0.35 });

  private lastCenterCx = 99999;
  private lastCenterCz = 99999;
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(
    scene: THREE.Scene,
    world: CANNON.World,
    manifest: WorldManifest,
    terrain: TerrainSystem,
    surfaces: SurfaceLibrary,
    trees: TreeLibrary,
    lighting: LightingSystem
  ) {
    this.world = world;
    this.manifest = manifest;
    this.terrain = terrain;
    this.surfaces = surfaces;
    this.trees = trees;
    this.lighting = lighting;
    this.chunkSize = manifest.chunkSize;
    for (const c of manifest.chunks) this.validChunks.add(`${c.cx}_${c.cz}`);

    this.fenceMat = new THREE.MeshStandardMaterial({
      color: 0x4b5c50,
      roughness: 0.72,
      metalness: 0.32,
    });

    this.root.name = 'BolshoyIstokWorld';
    scene.add(this.root);
    scene.add(terrain.terrainMesh);
    this.landmarks = new LandmarkBuilder(scene, world, terrain, lighting);
  }

  /** Builds EXACT shared CANNON.Heightfield matching TERRAIN_GRID vertex-for-vertex (0.000 m mismatch!) */
  buildTerrainPhysics(): void {
    const { startX, startZ, elemSize } = TERRAIN_GRID;
    const hf = new CANNON.Heightfield(this.terrain.heightmap.gridMatrix, { elementSize: elemSize });
    const body = new CANNON.Body({
      mass: 0,
      material: new CANNON.Material('ground'),
    });
    body.addShape(hf);
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    body.position.set(startX, 0, startZ);
    this.world.addBody(body);
  }

  async init(): Promise<LodHorizonData | null> {
    // Load parked winter vehicle models (CC0) + distant town silhouette in parallel
    const [, lod] = await Promise.all([
      this.loadParkedCarProtos(),
      this.loadDistantHorizon(),
      this.landmarks.buildAll(this.manifest),
    ]);
    return lod;
  }

  private async loadParkedCarProtos(): Promise<void> {
    const files = [
      'models/props/luxury-suv.glb',
      'models/props/spoiler-sport-sedan.glb',
      'models/props/flatbed-delivery-van.glb',
    ];
    const res = await Promise.allSettled(files.map((f) => this.gltfLoader.loadAsync(assetUrl(f))));
    for (const r of res) {
      if (r.status === 'fulfilled') {
        const obj = r.value.scene;
        obj.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
          }
        });
        this.parkedCarProtos.push(obj);
      }
    }
  }

  private async loadDistantHorizon(): Promise<LodHorizonData | null> {
    try {
      const res = await fetch(assetUrl('data/world/lod_horizon.json'));
      if (!res.ok) return null;
      const data = (await res.json()) as LodHorizonData;
      this.lodData = data;

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const boxMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.9,
        metalness: 0.04,
      });

      const inst = new THREE.InstancedMesh(boxGeo, boxMat, data.b.length);
      const dummy = new THREE.Object3D();
      const palette = [0x82654c, 0xb0b3b8, 0xaa9680, 0x69747e, 0x5c666e, 0x927c68];
      const col = new THREE.Color();

      for (let i = 0; i < data.b.length; i++) {
        const [cx, cz, w, d, h, ang, sIdx, cIdx] = data.b[i];
        const gy = this.terrain.heightmap.getHeight(cx, cz);
        dummy.position.set(cx, gy + h * 0.5 - 0.8, cz);
        dummy.rotation.set(0, -ang, 0);
        dummy.scale.set(w, h + 1.4, d);
        dummy.updateMatrix();
        const m = dummy.matrix.clone();
        this.lodBaseMatrices.push(m);
        inst.setMatrixAt(i, m);

        col.setHex(palette[sIdx % palette.length]);
        col.offsetHSL(0, 0, ((cIdx % 5) - 2) * 0.025);
        inst.setColorAt(i, col);

        const chKey = `${Math.floor(cx / this.chunkSize)}_${Math.floor(cz / this.chunkSize)}`;
        let arr = this.chunkToLodIndices.get(chKey);
        if (!arr) {
          arr = [];
          this.chunkToLodIndices.set(chKey, arr);
        }
        arr.push(i);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.frustumCulled = false;
      inst.name = 'LOD2_TownHorizon';
      this.lodInst = inst;
      this.root.add(inst);
      return data;
    } catch {
      return null;
    }
  }

  /** Returns nearest named OSM street among all 66 streets using point-to-segment distance */
  getStreetNameAt(x: number, z: number): string {
    if (!this.lodData) return 'Большой Исток';
    let bestName = '';
    let bestD2 = 75 * 75;
    for (const r of this.lodData.r) {
      if (!r.n) continue;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i];
        const [bx, bz] = r.p[i + 1];
        const dx = bx - ax;
        const dz = bz - az;
        const l2 = dx * dx + dz * dz;
        const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
        const d2 = (x - (ax + t * dx)) ** 2 + (z - (az + t * dz)) ** 2;
        // Slightly prefer main avenue улица Ленина when tied at an intersection
        const score = r.n === 'улица Ленина' ? d2 * 0.85 : d2;
        if (score < bestD2) {
          bestD2 = score;
          bestName = r.n;
        }
      }
    }
    return bestName || 'Большой Исток';
  }

  setEvening(isEvening: boolean): void {
    this.landmarks.setEvening(isEvening);
  }

  update(timeSec: number, px: number, pz: number): void {
    this.landmarks.update(timeSec);
    const cx = Math.floor(px / this.chunkSize);
    const cz = Math.floor(pz / this.chunkSize);
    if (cx !== this.lastCenterCx || cz !== this.lastCenterCz) {
      this.lastCenterCx = cx;
      this.lastCenterCz = cz;
      void this.updateChunksAround(cx, cz);
    }
  }

  /** Synchronously waits for initial 3x3 chunks around spawn before hiding loading overlay */
  async ensureAreaLoaded(px: number, pz: number): Promise<void> {
    const cx = Math.floor(px / this.chunkSize);
    const cz = Math.floor(pz / this.chunkSize);
    this.lastCenterCx = cx;
    this.lastCenterCz = cz;
    const tasks: Promise<void>[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const key = `${cx + dx}_${cz + dz}`;
        if (this.validChunks.has(key) && !this.activeChunks.has(key)) {
          tasks.push(this.loadChunk(cx + dx, cz + dz));
        }
      }
    }
    await Promise.all(tasks);
  }

  private async updateChunksAround(centerCx: number, centerCz: number): Promise<void> {
    // Unload chunks further than radius 2
    for (const [key, ch] of this.activeChunks.entries()) {
      if (Math.abs(ch.cx - centerCx) > 2 || Math.abs(ch.cz - centerCz) > 2) {
        this.unloadChunk(key, ch);
      }
    }
    // Load missing chunks in 3x3 radius
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const nx = centerCx + dx;
        const nz = centerCz + dz;
        const key = `${nx}_${nz}`;
        if (this.validChunks.has(key) && !this.activeChunks.has(key) && !this.loadingKeys.has(key)) {
          await this.loadChunk(nx, nz);
          await yieldToMain();
        }
      }
    }
  }

  private unloadChunk(key: string, ch: ActiveChunk): void {
    this.root.remove(ch.group);
    ch.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const m = o as THREE.Mesh;
        if (m.geometry && m.geometry !== this.trees.spruceGeo && m.geometry !== this.trees.birchGeo) {
          m.geometry.dispose();
        }
      }
    });
    for (const b of ch.colliders) this.world.removeBody(b);
    if (this.lodInst) {
      for (const idx of ch.lodIndices) {
        this.lodInst.setMatrixAt(idx, this.lodBaseMatrices[idx]);
      }
      this.lodInst.instanceMatrix.needsUpdate = true;
    }
    this.activeChunks.delete(key);
  }

  private async loadChunk(cx: number, cz: number): Promise<void> {
    const key = `${cx}_${cz}`;
    if (this.activeChunks.has(key) || this.loadingKeys.has(key)) return;
    this.loadingKeys.add(key);

    try {
      const res = await fetch(assetUrl(`data/world/chunks/c_${cx}_${cz}.json`));
      if (!res.ok) return;
      const data = (await res.json()) as ChunkData;
      const cg = new THREE.Group();
      cg.name = `chunk_${key}`;
      const colliders: CANNON.Body[] = [];

      // 1. Roads merged cleanly into 2 draw calls (wet glossy asphalt vs residential snow track!)
      const mainRoadGeos: THREE.BufferGeometry[] = [];
      const trackRoadGeos: THREE.BufferGeometry[] = [];
      for (const r of data.r) {
        if (['footway', 'path'].includes(r.k)) continue;
        const isMain = ['primary', 'secondary', 'tertiary', 'unclassified', 'residential'].includes(r.k);
        const geo = this.terrain.buildRoadRibbonGeometry(r, isMain ? 1.2 : 1.05, isMain ? 0.07 : 0.055);
        if (geo) {
          if (isMain) mainRoadGeos.push(geo);
          else trackRoadGeos.push(geo);
        }
      }
      if (mainRoadGeos.length > 0) {
        const merged = mergeGeometries(mainRoadGeos, false);
        mainRoadGeos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, this.terrain.roadMats.asphaltRoad);
          m.receiveShadow = true;
          m.renderOrder = 1;
          cg.add(m);
        }
      }
      if (trackRoadGeos.length > 0) {
        const merged = mergeGeometries(trackRoadGeos, false);
        trackRoadGeos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, this.terrain.roadMats.snowTrack);
          m.receiveShadow = true;
          m.renderOrder = 1;
          cg.add(m);
        }
      }

      // 2. Water / River Iset
      for (const w of data.w) {
        const wm = this.terrain.buildWaterMesh(w);
        if (wm) cg.add(wm);
      }

      // 3. Parks / pitches
      for (const l of data.l) {
        const lm = this.terrain.buildLanduseMesh(l);
        if (lm) cg.add(lm);
      }

      // 4. Railway tracks (ballast + wooden sleepers + twin steel rails!)
      for (const rw of data.rw) {
        this.buildRailwayTrack(rw.p, cg);
      }

      // 5. Buildings MERGED BY MATERIAL BUCKET (~8-14 draw calls per chunk instead of 150!)
      const wallBuckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
      const roofBuckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
      const fenceMatrices: THREE.Matrix4[] = [];
      const dummy = new THREE.Object3D();

      for (const b of data.b) {
        if (SKIP_OSM_IDS.has(b.id)) continue;
        this.appendBuildingToBuckets(b, wallBuckets, roofBuckets, colliders, fenceMatrices, dummy);
      }

      for (const [mat, geos] of wallBuckets.entries()) {
        const merged = mergeGeometries(geos, false);
        geos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, mat);
          m.castShadow = true;
          m.receiveShadow = true;
          cg.add(m);
        }
      }
      for (const [mat, geos] of roofBuckets.entries()) {
        const merged = mergeGeometries(geos, false);
        geos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, mat);
          m.castShadow = true;
          m.receiveShadow = true;
          cg.add(m);
        }
      }

      // 6. Private-sector fences around houses (InstancedMesh -> 1 draw call!)
      if (fenceMatrices.length > 0) {
        const fGeo = new THREE.BoxGeometry(1, 1.45, 0.14);
        const fInst = new THREE.InstancedMesh(fGeo, this.fenceMat, fenceMatrices.length);
        for (let i = 0; i < fenceMatrices.length; i++) fInst.setMatrixAt(i, fenceMatrices[i]);
        fInst.instanceMatrix.needsUpdate = true;
        fInst.receiveShadow = true;
        cg.add(fInst);
      }

      // 7. Streetlamps along major roads (only inside 3x3 near origin/car!)
      this.addChunkStreetLamps(data.r, cg);

      // 8. Real OSM bus stop pavilions
      for (const p of data.p) {
        if (p.k === 'bus_stop') {
          this.addBusStop(p.x, p.z, cg);
        }
      }

      // 9. Zero Empty Ground: Realistic spruces & frosted birches via InstancedMesh (~2 draw calls!)
      const placements = this.generateTreesForChunk(cx, cz, data);
      if (placements.length > 0) {
        cg.add(this.trees.buildInstancedBatch(placements));
      }

      // 10. Parked winter cars along streets (1-2 per busy chunk)
      this.addChunkParkedCars(cx, cz, data.r, cg);

      // Hide LOD2 boxes for this chunk so there's ZERO double-rendering or z-fighting!
      const lodIndices = this.chunkToLodIndices.get(key) ?? [];
      if (this.lodInst && lodIndices.length > 0) {
        for (const idx of lodIndices) {
          this.lodInst.setMatrixAt(idx, this.zeroMatrix);
        }
        this.lodInst.instanceMatrix.needsUpdate = true;
      }

      this.root.add(cg);
      this.activeChunks.set(key, { key, cx, cz, group: cg, colliders, lodIndices });
    } finally {
      this.loadingKeys.delete(key);
    }
  }

  private appendBuildingToBuckets(
    b: BuildingRec,
    wallBuckets: Map<THREE.Material, THREE.BufferGeometry[]>,
    roofBuckets: Map<THREE.Material, THREE.BufferGeometry[]>,
    colliders: CANNON.Body[],
    fenceMatrices: THREE.Matrix4[],
    dummy: THREE.Object3D
  ): void {
    const sset = this.surfaces.pickForBuilding(b.id, b.s);
    let cx = 0, cz = 0, minY = Infinity, maxY = -Infinity;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of b.p) {
      cx += x;
      cz += z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      const hy = this.terrain.heightmap.getHeight(x, z);
      if (hy < minY) minY = hy;
      if (hy > maxY) maxY = hy;
    }
    cx /= b.p.length;
    cz /= b.p.length;
    const baseY = minY - 1.0;
    const wallH = b.h + (maxY - minY) + 1.0;

    // Build clean non-indexed wall quads with exact meter-scaled UVs for mergeGeometries!
    const ring = ensureCCW2D(b.p.map(([x, z]) => [x, -z] as [number, number])).map(([x, nz]) => [x, -nz] as [number, number]);
    const wPos: number[] = [];
    const wNorm: number[] = [];
    const wUv: number[] = [];
    const tileW = b.s === 'apt' ? 12 : b.s === 'pub' ? 10 : b.s === 'gar' ? 6 : 8;
    const tileH = b.s === 'apt' ? Math.max(8, b.h * 0.85) : b.s === 'gar' ? 3.5 : Math.max(3.6, b.h);

    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const c = ring[(i + 1) % ring.length];
      const dx = c[0] - a[0];
      const dz = c[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.2) continue;
      // Outward normal
      let nx = dz / len;
      let nz = -dx / len;
      const mx = (a[0] + c[0]) * 0.5;
      const mz = (a[1] + c[1]) * 0.5;
      if ((mx + nx - cx) ** 2 + (mz + nz - cz) ** 2 < (mx - cx) ** 2 + (mz - cz) ** 2) {
        nx = -nx;
        nz = -nz;
      }
      const u1 = Math.max(1, Math.round(len / tileW));
      const v1 = Math.max(1, Math.round(wallH / tileH));
      const y0 = baseY;
      const y1 = baseY + wallH;
      // Two triangles (a0, c0, c1) & (a0, c1, a1)
      wPos.push(
        a[0], y0, a[1], c[0], y0, c[1], c[0], y1, c[1],
        a[0], y0, a[1], c[0], y1, c[1], a[0], y1, a[1]
      );
      for (let k = 0; k < 6; k++) wNorm.push(nx, 0, nz);
      wUv.push(0, 0, u1, 0, u1, v1, 0, 0, u1, v1, 0, v1);
    }

    if (wPos.length > 0) {
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
      wg.setAttribute('normal', new THREE.Float32BufferAttribute(wNorm, 3));
      wg.setAttribute('uv', new THREE.Float32BufferAttribute(wUv, 2));
      let arr = wallBuckets.get(sset.wall);
      if (!arr) { arr = []; wallBuckets.set(sset.wall, arr); }
      arr.push(wg);
    }

    // Roof geometry (non-indexed so mergeGeometries works identically!)
    const roofY = baseY + wallH;
    let roofGeo: THREE.BufferGeometry;
    if (b.s === 'house' || b.s === 'gar' || b.rs === 'gabled' || b.rs === 'hipped') {
      let bestAng = 0;
      let bestLen = 0;
      for (let i = 0; i < b.p.length; i++) {
        const a = b.p[i];
        const c = b.p[(i + 1) % b.p.length];
        const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (l > bestLen) { bestLen = l; bestAng = Math.atan2(c[1] - a[1], c[0] - a[0]); }
      }
      const ca = Math.cos(-bestAng);
      const sa = Math.sin(-bestAng);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const [x, z] of b.p) {
        const rx = x - cx, rz = z - cz;
        const u = rx * ca - rz * sa;
        const v = rx * sa + rz * ca;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const rw = (maxU - minU) + 0.7;
      const rd = (maxV - minV) + 0.7;
      const ridgeH = b.s === 'gar' ? 0.55 : Math.min(3.1, Math.max(1.25, rd * 0.28));
      const rShape = new THREE.Shape();
      rShape.moveTo(-rd * 0.5, 0);
      rShape.lineTo(0, ridgeH);
      rShape.lineTo(rd * 0.5, 0);
      rShape.closePath();
      const rawR = new THREE.ExtrudeGeometry(rShape, { depth: rw, bevelEnabled: false });
      rawR.translate(0, 0, -rw * 0.5);
      rawR.rotateY(Math.PI * 0.5);
      rawR.rotateY(-bestAng);
      rawR.translate(
        cx + ((minU + maxU) * 0.5) * Math.cos(bestAng) - ((minV + maxV) * 0.5) * Math.sin(bestAng),
        roofY - 0.06,
        cz + ((minU + maxU) * 0.5) * Math.sin(bestAng) + ((minV + maxV) * 0.5) * Math.cos(bestAng)
      );
      roofGeo = rawR.index ? rawR.toNonIndexed() : rawR;
      if (roofGeo !== rawR) rawR.dispose();
    } else {
      const local = ensureCCW2D(b.p.map(([x, z]) => [x - cx, -(z - cz)] as [number, number]));
      const sh = new THREE.Shape();
      sh.moveTo(local[0][0], local[0][1]);
      for (let i = 1; i < local.length; i++) sh.lineTo(local[i][0], local[i][1]);
      sh.closePath();
      const rawF = new THREE.ShapeGeometry(sh);
      rawF.rotateX(-Math.PI / 2);
      rawF.translate(cx, roofY + 0.02, cz);
      roofGeo = rawF.index ? rawF.toNonIndexed() : rawF;
      if (roofGeo !== rawF) rawF.dispose();
    }

    let rArr = roofBuckets.get(sset.roof);
    if (!rArr) { rArr = []; roofBuckets.set(sset.roof, rArr); }
    rArr.push(roofGeo);

    // Add realistic box collider for buildings
    const bw = Math.max(1.8, (maxX - minX) * 0.46);
    const bd = Math.max(1.8, (maxZ - minZ) * 0.46);
    const by = this.terrain.heightmap.getHeight(cx, cz);
    const body = new CANNON.Body({ mass: 0 });
    body.addShape(new CANNON.Box(new CANNON.Vec3(bw, b.h * 0.5 + 1.0, bd)));
    body.position.set(cx, by + b.h * 0.5, cz);
    this.world.addBody(body);
    colliders.push(body);

    // Add private-sector metal/timber yard fence along one side of wooden houses
    if (b.s === 'house' && b.id % 2 === 0) {
      const fx = cx;
      const fz = minZ - 3.2;
      const fy = this.terrain.heightmap.getHeight(fx, fz);
      dummy.position.set(fx, fy + 0.65, fz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(Math.min(18, (maxX - minX) + 5.0), 1, 1);
      dummy.updateMatrix();
      fenceMatrices.push(dummy.matrix.clone());
    }
  }

  private buildRailwayTrack(pts: [number, number][], parent: THREE.Group): void {
    const bedGeo = this.terrain.buildRoadRibbonGeometry({ k: 'rail', w: 3.4, p: pts }, 1.0, 0.06);
    if (bedGeo) {
      const m = new THREE.Mesh(bedGeo, this.terrain.roadMats.railBed);
      m.receiveShadow = true;
      parent.add(m);
    }
    const sleeperGeo = new THREE.BoxGeometry(2.4, 0.14, 0.24);
    const railGeo = new THREE.BoxGeometry(0.1, 0.18, 1.0);
    const sleeperMats: THREE.Matrix4[] = [];
    const railMats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1) continue;
      const yaw = Math.atan2(bx - ax, bz - az);
      const nx = Math.cos(yaw);
      const nz = -Math.sin(yaw);
      const steps = Math.min(60, Math.max(1, Math.floor(len / 1.4)));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        dummy.position.set(x, this.terrain.heightmap.getHeight(x, z) + 0.11, z);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        sleeperMats.push(dummy.matrix.clone());
      }
      for (const side of [-0.76, 0.76]) {
        const mx = (ax + bx) * 0.5 + nx * side;
        const mz = (az + bz) * 0.5 + nz * side;
        dummy.position.set(mx, this.terrain.heightmap.getHeight(mx, mz) + 0.22, mz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, len);
        dummy.updateMatrix();
        railMats.push(dummy.matrix.clone());
      }
    }
    if (sleeperMats.length > 0) {
      const sm = new THREE.InstancedMesh(sleeperGeo, this.woodMat, sleeperMats.length);
      for (let i = 0; i < sleeperMats.length; i++) sm.setMatrixAt(i, sleeperMats[i]);
      sm.instanceMatrix.needsUpdate = true;
      parent.add(sm);
    }
    if (railMats.length > 0) {
      const rm = new THREE.InstancedMesh(railGeo, this.railSteelMat, railMats.length);
      for (let i = 0; i < railMats.length; i++) rm.setMatrixAt(i, railMats[i]);
      rm.instanceMatrix.needsUpdate = true;
      parent.add(rm);
    }
  }

  private addChunkStreetLamps(roads: RoadRec[], parent: THREE.Group): void {
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.12, 6.2, 6);
    const armGeo = new THREE.BoxGeometry(0.09, 0.09, 1.3);
    const globeGeo = new THREE.BoxGeometry(0.28, 0.14, 0.44);
    const pMats: THREE.Matrix4[] = [];
    const aMats: THREE.Matrix4[] = [];
    const gMats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    for (const r of roads) {
      if (!['primary', 'secondary', 'tertiary'].includes(r.k)) continue;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i];
        const [bx, bz] = r.p[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 18) continue;
        const nx = -(bz - az) / len;
        const nz = (bx - ax) / len;
        const count = Math.max(1, Math.floor(len / 42));
        const yaw = Math.atan2(-nx, -nz);
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          const lx = ax + (bx - ax) * t + nx * (r.w * 0.5 + 1.8);
          const lz = az + (bz - az) * t + nz * (r.w * 0.5 + 1.8);
          const gy = this.terrain.heightmap.getHeight(lx, lz);
          dummy.position.set(lx, gy + 3.1, lz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          pMats.push(dummy.matrix.clone());

          const gx = lx + Math.sin(yaw) * 0.65;
          const gz = lz + Math.cos(yaw) * 0.65;
          dummy.position.set(gx, gy + 6.08, gz);
          dummy.updateMatrix();
          aMats.push(dummy.matrix.clone());

          const hx = lx + Math.sin(yaw) * 1.15;
          const hz = lz + Math.cos(yaw) * 1.15;
          dummy.position.set(hx, gy + 5.95, hz);
          dummy.updateMatrix();
          gMats.push(dummy.matrix.clone());

          const halo = new THREE.Sprite(this.lighting.getLampHaloMaterial());
          halo.scale.set(3.8, 3.8, 1);
          halo.position.set(hx, gy + 5.9, hz);
          parent.add(halo);
          this.lighting.registerLampHalo(new THREE.Vector3(hx, gy + 5.9, hz), halo);
        }
      }
    }
    if (pMats.length > 0) {
      const pi = new THREE.InstancedMesh(poleGeo, this.poleMat, pMats.length);
      const ai = new THREE.InstancedMesh(armGeo, this.poleMat, aMats.length);
      const gi = new THREE.InstancedMesh(globeGeo, this.lighting.getLampGlobeMaterial(), gMats.length);
      for (let i = 0; i < pMats.length; i++) {
        pi.setMatrixAt(i, pMats[i]);
        ai.setMatrixAt(i, aMats[i]);
        gi.setMatrixAt(i, gMats[i]);
      }
      pi.instanceMatrix.needsUpdate = true;
      ai.instanceMatrix.needsUpdate = true;
      gi.instanceMatrix.needsUpdate = true;
      parent.add(pi, ai, gi);
    }
  }

  private addBusStop(x: number, z: number, parent: THREE.Group): void {
    const gy = this.terrain.heightmap.getHeight(x, z);
    const g = new THREE.Group();
    g.position.set(x, gy, z);
    const frameMat = this.poleMat;
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xaec8de,
      transparent: true,
      opacity: 0.36,
      roughness: 0.1,
      metalness: 0.25,
    });
    // Slim steel posts
    for (const [px, pz] of [[-1.85, -0.82], [0, -0.82], [1.85, -0.82], [-1.85, 0.82], [1.85, 0.82]]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.35, 0.08), frameMat);
      post.position.set(px, 1.175, pz);
      g.add(post);
    }
    // Translucent glass back & side windshields
    const back = new THREE.Mesh(new THREE.BoxGeometry(3.62, 1.95, 0.04), glassMat);
    back.position.set(0, 1.15, -0.82);
    g.add(back);
    for (const sx of [-1.85, 1.85]) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.95, 1.56), glassMat);
      side.position.set(sx, 1.15, 0);
      g.add(side);
    }
    // Steel roof with snow cap
    const roof = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.12, 2.05), this.busStopMat);
    roof.position.set(0, 2.38, 0);
    roof.castShadow = true;
    g.add(roof);
    const snow = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.08, 1.95), this.terrain.roadMats.snowBank);
    snow.position.set(0, 2.47, 0);
    g.add(snow);
    // Wooden bench inside pavilion
    const bench = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.1, 0.44), this.woodMat);
    bench.position.set(0, 0.5, -0.34);
    g.add(bench);
    for (const bx of [-1.1, 1.1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.48, 0.36), frameMat);
      leg.position.set(bx, 0.24, -0.34);
      g.add(leg);
    }
    parent.add(g);
  }

  private addChunkParkedCars(cx: number, cz: number, roads: RoadRec[], parent: THREE.Group): void {
    if (this.parkedCarProtos.length === 0) return;
    let placed = 0;
    for (const r of roads) {
      if (placed >= 2 || !['primary', 'secondary', 'tertiary', 'residential'].includes(r.k)) continue;
      if (r.p.length < 2) continue;
      const seed = hash2d(cx * 31 + placed, cz * 17 + r.p[0][0]);
      if (seed < 0.35) continue;
      const [ax, az] = r.p[0];
      const [bx, bz] = r.p[1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 12) continue;
      const nx = -(bz - az) / len;
      const nz = (bx - ax) / len;
      const px = (ax + bx) * 0.5 + nx * (r.w * 0.5 + 2.4);
      const pz = (az + bz) * 0.5 + nz * (r.w * 0.5 + 2.4);
      const proto = this.parkedCarProtos[Math.floor(seed * this.parkedCarProtos.length)];
      const car = proto.clone();
      car.scale.setScalar(1.38);
      car.position.set(px, this.terrain.heightmap.getHeight(px, pz) + 0.05, pz);
      car.rotation.y = Math.atan2(bx - ax, bz - az);
      parent.add(car);
      placed++;
    }
  }

  private generateTreesForChunk(cx: number, cz: number, data: ChunkData): TreePlacement[] {
    const out: TreePlacement[] = [];
    const x0 = cx * this.chunkSize;
    const z0 = cz * this.chunkSize;
    const targetCount = data.b.length > 20 ? 34 : 52;

    const nearRoadOrBld = (tx: number, tz: number): boolean => {
      for (const r of data.r) {
        for (let i = 0; i < r.p.length - 1; i++) {
          const [ax, az] = r.p[i];
          const [bx, bz] = r.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.1 ? Math.max(0, Math.min(1, ((tx - ax) * dx + (tz - az) * dz) / l2)) : 0;
          if (Math.hypot(tx - (ax + t * dx), tz - (az + t * dz)) < r.w * 0.5 + 3.2) return true;
        }
      }
      for (const b of data.b) {
        const bx = b.p[0][0], bz = b.p[0][1];
        if (Math.hypot(tx - bx, tz - bz) < 9.5) return true;
      }
      return false;
    };

    for (let i = 0; i < targetCount; i++) {
      const h1 = hash2d(cx * 97 + i * 13, cz * 53 + i * 7);
      const h2 = hash2d(cx * 41 + i * 19, cz * 83 + i * 11);
      const tx = x0 + h1 * this.chunkSize;
      const tz = z0 + h2 * this.chunkSize;
      if (nearRoadOrBld(tx, tz)) continue;
      out.push({
        x: tx,
        y: this.terrain.heightmap.getHeight(tx, tz),
        z: tz,
        scale: 0.9 + hash2d(tx, tz) * 0.72,
        rotY: h1 * Math.PI * 2,
        kind: hash2d(tz * 3, tx * 5) > 0.44 ? 'birch' : 'spruce',
      });
    }
    return out;
  }
}
