import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ChunkData, LodHorizonData, WorldManifest } from '../types/world';
import { TerrainSystem } from './TerrainSystem';
import { SurfaceLibrary } from './SurfaceLibrary';
import { LightingSystem } from '../engine/LightingSystem';
import { assetUrl, yieldToMain } from '../utils/yield';

/**
 * Loads real OSM chunks around Main Square (origin 0,0) plus distant town silhouette (LOD2)
 * and builds detailed landmark models for the Prototype:
 *   - ЦКД / Администрация (ул. Ленина, 119А)
 *   - Мемориал Воинам-землякам
 *   - Новогодняя ель, фонари, скамейки, снеговики, сугробы, деревья
 */
export class MainSquareBuilder {
  readonly root = new THREE.Group();
  readonly staticColliders: CANNON.Body[] = [];
  private readonly loadedChunks = new Set<string>();
  private readonly terrain: TerrainSystem;
  private readonly surfaces: SurfaceLibrary;
  private readonly lighting: LightingSystem;
  private readonly world: CANNON.World;
  private readonly gltfLoader = new GLTFLoader();
  private treeProtos: THREE.Object3D[] = [];
  private snowmanProto: THREE.Object3D | null = null;
  private christmasTreeProto: THREE.Object3D | null = null;
  private lampProtoGeo = new THREE.CylinderGeometry(0.08, 0.12, 6.2, 7);
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x3a434d, roughness: 0.55, metalness: 0.6 });
  private emissiveSignMats: THREE.MeshStandardMaterial[] = [];

  constructor(
    scene: THREE.Scene,
    world: CANNON.World,
    terrain: TerrainSystem,
    surfaces: SurfaceLibrary,
    lighting: LightingSystem
  ) {
    this.terrain = terrain;
    this.surfaces = surfaces;
    this.lighting = lighting;
    this.world = world;
    this.root.name = 'MainSquareWorld';
    scene.add(this.root);
    scene.add(terrain.terrainMesh);
  }

  setEvening(isEvening: boolean): void {
    for (const m of this.emissiveSignMats) {
      m.emissiveIntensity = isEvening ? 1.8 : 0.25;
    }
  }

  /** Builds native raycastable cannon-es Heightfield matching real Bolshoy Istok elevation */
  buildTerrainPhysics(_manifest: WorldManifest): void {
    // cannon-es RaycastVehicle raycasts natively against Heightfield (NOT Trimesh!).
    // Mapping with quaternion(-PI/2, 0, 0) at (startX, 0, startZ):
    //   worldX = startX + i * elemSize
    //   worldZ = startZ - j * elemSize
    const startX = -3600;
    const startZ = 1600;
    const elemSize = 24;
    const gridN = 256; // covers X[-3600..2520], Z[-4520..1600] — exact match with visual road height!
    const matrix: number[][] = [];
    for (let i = 0; i < gridN; i++) {
      const col: number[] = [];
      const wx = startX + i * elemSize;
      for (let j = 0; j < gridN; j++) {
        const wz = startZ - j * elemSize;
        col.push(this.terrain.heightmap.getHeight(wx, wz));
      }
      matrix.push(col);
    }
    const hfShape = new CANNON.Heightfield(matrix, { elementSize: elemSize });
    const groundBody = new CANNON.Body({
      mass: 0,
      material: new CANNON.Material('ground'),
    });
    groundBody.addShape(hfShape);
    groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    groundBody.position.set(startX, 0, startZ);
    this.world.addBody(groundBody);
    this.staticColliders.push(groundBody);
  }

  /** Loads CC0 tree & prop GLBs (non-blocking graceful fallback) */
  async preloadProps(): Promise<void> {
    const treeFiles = [
      'models/props/low-poly-conifer-cone-tree.glb',
      'models/props/low-poly-game-pine-tree.glb',
      'models/props/low-poly-round-pine-tree.glb',
      'models/props/low-poly-tall-pine-tree.glb',
    ];
    const results = await Promise.allSettled([
      ...treeFiles.map((f) => this.gltfLoader.loadAsync(assetUrl(f))),
      this.gltfLoader.loadAsync(assetUrl('models/props/snowman-with-top-hat.glb')),
      this.gltfLoader.loadAsync(assetUrl('models/props/snowy-decorated-christmas-tree.glb')),
    ]);
    for (let i = 0; i < treeFiles.length; i++) {
      const r = results[i];
      if (r.status === 'fulfilled') {
        const obj = r.value.scene;
        this.applySnowFrostTint(obj);
        this.treeProtos.push(obj);
      }
    }
    const smRes = results[treeFiles.length];
    if (smRes.status === 'fulfilled') this.snowmanProto = smRes.value.scene;
    const ctRes = results[treeFiles.length + 1];
    if (ctRes.status === 'fulfilled') this.christmasTreeProto = ctRes.value.scene;
  }

  private applySnowFrostTint(root: THREE.Object3D): void {
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const m = o as THREE.Mesh;
        m.castShadow = true;
        m.receiveShadow = true;
        if (m.material && (m.material as THREE.MeshStandardMaterial).color) {
          const mat = (m.material as THREE.MeshStandardMaterial).clone();
          const hsl = { h: 0, s: 0, l: 0 };
          mat.color.getHSL(hsl);
          // Lighten dark greens slightly with Ural winter frost
          if (hsl.h > 0.18 && hsl.h < 0.5) {
            mat.color.setHSL(hsl.h + 0.02, hsl.s * 0.55, Math.min(0.68, hsl.l + 0.16));
          }
          mat.roughness = 0.85;
          m.material = mat;
        }
      }
    });
  }

  /** Renders distant silhouette of ALL ~2,581 buildings + major roads as 2 lightweight draw calls */
  async loadDistantHorizon(): Promise<LodHorizonData | null> {
    try {
      const res = await fetch(assetUrl('data/world/lod_horizon.json'));
      if (!res.ok) return null;
      const data = (await res.json()) as LodHorizonData;

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const boxMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.9,
        metalness: 0.04,
      });

      // Exclude center 3x3 prototype area (we draw real detailed buildings there)
      const far = data.b.filter(([cx, cz]) => Math.hypot(cx, cz) > 290);
      const inst = new THREE.InstancedMesh(boxGeo, boxMat, far.length);
      const dummy = new THREE.Object3D();
      const palette = [0x9e7d62, 0xc3c6ca, 0xbfa892, 0x7c8791, 0x6f7c85, 0xa8927c];
      const col = new THREE.Color();

      for (let i = 0; i < far.length; i++) {
        const [cx, cz, w, d, h, ang, sIdx, cIdx] = far[i];
        const gy = this.terrain.heightmap.getHeight(cx, cz);
        dummy.position.set(cx, gy + h * 0.5 - 0.6, cz);
        dummy.rotation.set(0, -ang, 0);
        dummy.scale.set(w, h + 1.2, d);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);

        col.setHex(palette[sIdx % palette.length]);
        col.offsetHSL(0, 0, ((cIdx % 5) - 2) * 0.025);
        inst.setColorAt(i, col);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.frustumCulled = false;
      inst.name = 'LOD2_TownHorizon';
      this.root.add(inst);
      return data;
    } catch (e) {
      console.warn('Could not load lod_horizon.json:', e);
      return null;
    }
  }

  /** Builds the Main Square prototype chunks (3×3 around origin) */
  async buildPrototypeSquare(manifest: WorldManifest): Promise<void> {
    const valid = new Set(manifest.chunks.map((c) => `${c.cx}_${c.cz}`));
    const targetChunks: [number, number][] = [];
    for (let cx = -1; cx <= 1; cx++) {
      for (let cz = -1; cz <= 1; cz++) {
        if (valid.has(`${cx}_${cz}`)) targetChunks.push([cx, cz]);
      }
    }

    // Load & construct real OSM chunks with main-thread yields
    for (const [cx, cz] of targetChunks) {
      await this.loadChunk(cx, cz);
      await yieldToMain();
    }

    // Add hero crafted landmark geometry for Main Square Prototype
    this.buildCentralPlazaSurface();
    this.buildCkdBuildingSignageAndDetail(manifest);
    this.buildMemorialToSoldiers(manifest);
    this.buildChurchSilhouetteHint(manifest);
    this.populateSquarePropsAndTrees();
  }

  private async loadChunk(cx: number, cz: number): Promise<void> {
    const key = `${cx}_${cz}`;
    if (this.loadedChunks.has(key)) return;
    this.loadedChunks.add(key);

    const res = await fetch(assetUrl(`data/world/chunks/c_${cx}_${cz}.json`));
    if (!res.ok) return;
    const data = (await res.json()) as ChunkData;
    const cg = new THREE.Group();
    cg.name = `chunk_${key}`;

    // Roads (lifted +0.07m with polygonOffset — crisp & flush with physics Heightfield!)
    for (const r of data.r) {
      if (['footway', 'path'].includes(r.k)) continue;
      const geo = this.terrain.buildRoadRibbonGeometry(r, 1.0, 0.07);
      if (geo) {
        const mesh = new THREE.Mesh(geo, this.terrain.roadMats.asphalt);
        mesh.receiveShadow = true;
        cg.add(mesh);
      }
    }

    // Water / River Iset
    for (const w of data.w) {
      const m = this.terrain.buildWaterMesh(w);
      if (m) cg.add(m);
    }

    // Parks / pitches
    for (const l of data.l) {
      const m = this.terrain.buildLanduseMesh(l);
      if (m) cg.add(m);
    }

    // Buildings (skip raw box for CKD 119A & church complex only when hero overlays cover details)
    for (const b of data.b) {
      // Skip duplicating raw church footprint; we craft it separately below
      if (b.id === 1465639819 || b.id === 1465639820) continue;

      const bg = this.terrain.buildBuildingGroup(b, this.surfaces);
      cg.add(bg);

      // Add box collider for buildings close to the square so VAZ-2107 collides properly
      let bCx = 0, bCz = 0;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of b.p) {
        bCx += x;
        bCz += z;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      bCx /= b.p.length;
      bCz /= b.p.length;
      if (Math.hypot(bCx, bCz) < 185) {
        const bw = Math.max(2, (maxX - minX) * 0.46);
        const bd = Math.max(2, (maxZ - minZ) * 0.46);
        const by = this.terrain.heightmap.getHeight(bCx, bCz);
        const body = new CANNON.Body({ mass: 0 });
        body.addShape(new CANNON.Box(new CANNON.Vec3(bw, b.h * 0.5 + 1.0, bd)));
        body.position.set(bCx, by + b.h * 0.5, bCz);
        this.world.addBody(body);
        this.staticColliders.push(body);
      }
    }

    // Street lamps along major roads in center
    for (const r of data.r) {
      if (!['primary', 'secondary', 'tertiary', 'unclassified'].includes(r.k)) continue;
      if (Math.abs(cx) > 0 || Math.abs(cz) > 0) continue;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i];
        const [bx, bz] = r.p[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        const count = Math.max(1, Math.floor(len / 34));
        const nx = -(bz - az) / (len || 1);
        const nz = (bx - ax) / (len || 1);
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          const lx = ax + (bx - ax) * t + nx * (r.w * 0.5 + 1.8);
          const lz = az + (bz - az) * t + nz * (r.w * 0.5 + 1.8);
          // Keep main driving avenue & plaza centerline completely free of lamp poles
          if (Math.abs(lz + 35.5) < 6.8 && Math.abs(lx) < 130) continue;
          if (Math.hypot(lx, lz) < 160) {
            this.addStreetLamp(lx, lz, Math.atan2(-nx, -nz), cg);
          }
        }
      }
    }

    this.root.add(cg);
  }

  private addStreetLamp(x: number, z: number, yaw: number, parent: THREE.Group): void {
    const gy = this.terrain.heightmap.getHeight(x, z);
    const g = new THREE.Group();
    g.position.set(x, gy, z);
    g.rotation.y = yaw;

    const pole = new THREE.Mesh(this.lampProtoGeo, this.poleMat);
    pole.position.y = 3.1;
    pole.castShadow = true;
    g.add(pole);

    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 1.35), this.poleMat);
    arm.position.set(0, 6.05, 0.62);
    g.add(arm);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.52), this.lighting.getLampHeadMaterial());
    head.position.set(0, 5.95, 1.18);
    g.add(head);

    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(4.2, 6.1, 10, 1, true),
      this.lighting.getLampConeMaterial()
    );
    cone.position.set(0, 2.9, 1.18);
    g.add(cone);

    parent.add(g);
    const wp = new THREE.Vector3(x + Math.sin(yaw) * 1.18, gy + 5.7, z + Math.cos(yaw) * 1.18);
    this.lighting.registerStreetLamp(wp, head, cone);
  }

  private buildCentralPlazaSurface(): void {
    // Main paved plaza square between CKD (ul. Lenina 119A) and Memorial
    const plaza = new THREE.Mesh(new THREE.BoxGeometry(74, 0.28, 48), this.terrain.roadMats.plaza);
    const py = this.terrain.heightmap.getHeight(0, 0);
    plaza.position.set(0, py - 0.03, -6);
    plaza.receiveShadow = true;
    this.root.add(plaza);

    // Granite curb framing the plaza
    const curbMat = new THREE.MeshStandardMaterial({ color: 0x7d8590, roughness: 0.8 });
    for (const [bx, bz, bw, bd] of [
      [0, -30, 74.6, 0.5],
      [0, 18, 74.6, 0.5],
      [-37, -6, 0.5, 48.6],
      [37, -6, 0.5, 48.6],
    ]) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(bw, 0.28, bd), curbMat);
      curb.position.set(bx, py + 0.04, bz);
      curb.receiveShadow = true;
      this.root.add(curb);
    }

    // Clean low plowed snowbanks outside plaza border (never blocking car or memorial!)
    const snowMat = this.terrain.roadMats.snowBank;
    const driftSpots: [number, number, number, number, number][] = [
      [-40.5, -18, 1.2, 0.34, 4.5],
      [-40.5, 4, 1.2, 0.32, 4.2],
      [40.5, -18, 1.2, 0.34, 4.5],
      [40.5, 4, 1.2, 0.32, 4.2],
      [-22, 20.5, 4.8, 0.3, 1.2],
      [20, 20.5, 4.8, 0.3, 1.2],
    ];
    for (const [sx, sz, scx, scy, scz] of driftSpots) {
      const drift = new THREE.Mesh(new THREE.SphereGeometry(1.0, 10, 7), snowMat);
      drift.scale.set(scx, scy, scz);
      drift.position.set(sx, this.terrain.heightmap.getHeight(sx, sz) + 0.05, sz);
      drift.receiveShadow = true;
      this.root.add(drift);
    }

    // Use a finer uniform elementSize=48 Heightfield, AND verify main avenue sits right at ground height
    const aveGeo = new THREE.PlaneGeometry(240, 10.5, 24, 1);
    aveGeo.rotateX(-Math.PI * 0.5);
    const ap = aveGeo.attributes.position;
    const auv = aveGeo.attributes.uv;
    for (let i = 0; i < ap.count; i++) {
      const wx = ap.getX(i);
      const wz = ap.getZ(i) - 35.5;
      // Offset Y is relative to aveMesh.position.y (0)
      ap.setY(i, this.terrain.heightmap.getHeight(wx, wz) + 0.06);
      auv.setXY(i, wx / 8.0, ap.getZ(i) / 8.0);
    }
    auv.needsUpdate = true;
    aveGeo.computeVertexNormals();
    const aveMesh = new THREE.Mesh(aveGeo, this.terrain.roadMats.asphalt);
    aveMesh.position.set(0, 0, -35.5);
    aveMesh.receiveShadow = true;
    this.root.add(aveMesh);

    // Subtle white dashed center markings along main avenue
    const dashGeo = new THREE.PlaneGeometry(3.2, 0.22);
    dashGeo.rotateX(-Math.PI * 0.5);
    const dashMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.72,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -5,
    });
    const dashInst = new THREE.InstancedMesh(dashGeo, dashMat, 28);
    const dDummy = new THREE.Object3D();
    for (let i = 0; i < 28; i++) {
      const dx = -108 + i * 8;
      dDummy.position.set(dx, this.terrain.heightmap.getHeight(dx, -35.5) + 0.08, -35.5);
      dDummy.updateMatrix();
      dashInst.setMatrixAt(i, dDummy.matrix);
    }
    dashInst.instanceMatrix.needsUpdate = true;
    this.root.add(dashInst);
  }

  private buildCkdBuildingSignageAndDetail(manifest: WorldManifest): void {
    const sq = manifest.landmarks.find((l) => l.id === 'square');
    const ckd = sq?.detail?.ckd ?? { x: -62.4, z: 5.6 };
    const gy = this.terrain.heightmap.getHeight(ckd.x, ckd.z);

    // Entrance canopy + ramp + illuminated signboard on ул. Ленина, 119А (ЦКД / Администрация)
    const g = new THREE.Group();
    g.position.set(ckd.x + 15.0, gy, ckd.z - 2.0);
    g.rotation.y = Math.PI * 0.5;

    const canopy = new THREE.Mesh(
      new THREE.BoxGeometry(8.5, 0.35, 3.8),
      new THREE.MeshStandardMaterial({ color: 0x3f4c59, roughness: 0.5, metalness: 0.45 })
    );
    canopy.position.set(0, 3.6, 1.8);
    canopy.castShadow = true;
    g.add(canopy);

    for (const px of [-3.6, 3.6]) {
      const col = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, 0.14, 3.6, 10),
        new THREE.MeshStandardMaterial({ color: 0xd0d6dc, roughness: 0.4, metalness: 0.5 })
      );
      col.position.set(px, 1.8, 3.3);
      col.castShadow = true;
      g.add(col);
    }

    // Illuminated Russian sign texture
    const sc = document.createElement('canvas');
    sc.width = 512;
    sc.height = 128;
    const sctx = sc.getContext('2d')!;
    sctx.fillStyle = '#1d3658';
    sctx.fillRect(0, 0, 512, 128);
    sctx.strokeStyle = '#f2bf66';
    sctx.lineWidth = 6;
    sctx.strokeRect(6, 6, 500, 116);
    sctx.fillStyle = '#fff5e0';
    sctx.font = 'bold 34px system-ui, sans-serif';
    sctx.textAlign = 'center';
    sctx.fillText('ЦЕНТР КУЛЬТУРЫ И ДОСУГА', 256, 56);
    sctx.font = '24px system-ui, sans-serif';
    sctx.fillStyle = '#f2bf66';
    sctx.fillText('БОЛЬШОЙ ИСТОК • УЛ. ЛЕНИНА, 119А', 256, 98);

    const signMat = new THREE.MeshStandardMaterial({
      map: new THREE.CanvasTexture(sc),
      emissive: new THREE.Color('#ffdca0'),
      emissiveMap: new THREE.CanvasTexture(sc),
      emissiveIntensity: 0.25,
      roughness: 0.35,
    });
    this.emissiveSignMats.push(signMat);
    const sign = new THREE.Mesh(new THREE.BoxGeometry(7.8, 1.5, 0.22), signMat);
    sign.position.set(0, 4.55, 2.9);
    g.add(sign);

    // Ramp + steps
    const ramp = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 0.45, 2.6),
      new THREE.MeshStandardMaterial({ color: 0x8f969e, roughness: 0.85 })
    );
    ramp.position.set(0, 0.22, 1.4);
    g.add(ramp);

    this.root.add(g);
  }

  private buildMemorialToSoldiers(manifest: WorldManifest): void {
    const sq = manifest.landmarks.find((l) => l.id === 'square');
    const mem = sq?.detail?.memorial ?? { x: 24.0, z: -14.0 };
    // Place prominently right inside our plaza vista so Main Square reads unmistakably
    const mx = Math.abs(mem.x) < 40 ? mem.x : 19.0;
    const mz = Math.abs(mem.z) < 40 ? mem.z : -10.0;
    const gy = this.terrain.heightmap.getHeight(mx, mz);

    const g = new THREE.Group();
    g.position.set(mx, gy, mz);

    const granite = new THREE.MeshStandardMaterial({ color: 0x5c6068, roughness: 0.62, metalness: 0.12 });
    const lightStone = new THREE.MeshStandardMaterial({ color: 0xc8ccd2, roughness: 0.7 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xe6b550, roughness: 0.3, metalness: 0.85 });

    // Stepped plinth
    const s1 = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.45, 7.2), granite);
    s1.position.y = 0.22;
    s1.castShadow = true;
    s1.receiveShadow = true;
    g.add(s1);

    const s2 = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.7, 4.6), lightStone);
    s2.position.y = 0.8;
    s2.castShadow = true;
    s2.receiveShadow = true;
    g.add(s2);

    // Tapered obelisk
    const ob = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 1.05, 8.2, 4), lightStone);
    ob.rotation.y = Math.PI * 0.25;
    ob.position.y = 5.25;
    ob.castShadow = true;
    ob.receiveShadow = true;
    g.add(ob);

    // Golden star apex
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), goldMat);
    star.position.y = 9.75;
    g.add(star);

    // Warm Eternal Flame pedestal
    const flameBase = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.9, 0.32, 5), granite);
    flameBase.position.set(0, 0.6, 2.35);
    g.add(flameBase);

    const flameMat = new THREE.MeshBasicMaterial({ color: 0xff8c2a });
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.65, 8), flameMat);
    flame.position.set(0, 1.05, 2.35);
    g.add(flame);

    // Monument plaque
    const pc = document.createElement('canvas');
    pc.width = 256;
    pc.height = 128;
    const pctx = pc.getContext('2d')!;
    pctx.fillStyle = '#2d3138';
    pctx.fillRect(0, 0, 256, 128);
    pctx.strokeStyle = '#d4a64a';
    pctx.lineWidth = 4;
    pctx.strokeRect(6, 6, 244, 116);
    pctx.fillStyle = '#f2d9a0';
    pctx.font = 'bold 24px system-ui, sans-serif';
    pctx.textAlign = 'center';
    pctx.fillText('ВОИНАМ-', 128, 52);
    pctx.fillText('ЗЕМЛЯКАМ', 128, 86);
    pctx.font = '18px system-ui, sans-serif';
    pctx.fillText('1941 — 1945', 128, 112);

    const plaque = new THREE.Mesh(
      new THREE.BoxGeometry(2.1, 1.05, 0.14),
      new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(pc), roughness: 0.4 })
    );
    plaque.position.set(0, 2.2, 1.1);
    g.add(plaque);

    this.root.add(g);

    // Physics collider around memorial base
    const body = new CANNON.Body({ mass: 0 });
    body.addShape(new CANNON.Box(new CANNON.Vec3(3.2, 1.5, 3.2)));
    body.position.set(mx, gy + 1.5, mz);
    this.world.addBody(body);
    this.staticColliders.push(body);
  }

  /** Renders visible white-and-gold church complex silhouette from Main Square looking South */
  private buildChurchSilhouetteHint(manifest: WorldManifest): void {
    const ch = manifest.landmarks.find((l) => l.id === 'church');
    if (!ch) return;
    const cx = ch.detail?.main?.x ?? ch.x;
    const cz = ch.detail?.main?.z ?? ch.z;
    const gy = this.terrain.heightmap.getHeight(cx, cz);

    const g = new THREE.Group();
    g.position.set(cx, gy, cz);
    const white = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.78 });
    const greenRoof = new THREE.MeshStandardMaterial({ color: 0x2f5e4b, roughness: 0.55, metalness: 0.2 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xf0be4a, roughness: 0.22, metalness: 0.9 });

    // Nave + drum + golden onion dome
    const nave = new THREE.Mesh(new THREE.BoxGeometry(16, 9.5, 13), white);
    nave.position.y = 4.75;
    nave.castShadow = true;
    g.add(nave);

    const roof = new THREE.Mesh(new THREE.ConeGeometry(10.8, 3.6, 4), greenRoof);
    roof.rotation.y = Math.PI * 0.25;
    roof.position.y = 11.2;
    g.add(roof);

    const drum = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.5, 5.2, 10), white);
    drum.position.y = 14.0;
    g.add(drum);

    const dome = new THREE.Mesh(new THREE.SphereGeometry(2.6, 14, 10), gold);
    dome.scale.set(1, 1.32, 1);
    dome.position.y = 17.5;
    g.add(dome);

    const cross = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.8, 0.18), gold);
    cross.position.y = 21.8;
    g.add(cross);

    // Bell tower
    const tower = new THREE.Mesh(new THREE.BoxGeometry(5.6, 17, 5.6), white);
    tower.position.set(-10.5, 8.5, 0);
    tower.castShadow = true;
    g.add(tower);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.4, 7.5, 8), greenRoof);
    spire.position.set(-10.5, 20.5, 0);
    g.add(spire);

    const bDome = new THREE.Mesh(new THREE.SphereGeometry(1.1, 10, 8), gold);
    bDome.scale.set(1, 1.3, 1);
    bDome.position.set(-10.5, 24.8, 0);
    g.add(bDome);

    this.root.add(g);

    // Wooden St. Catherine tent-roof church nearby
    const cath = ch.detail?.catherine;
    if (cath) {
      const cy = this.terrain.heightmap.getHeight(cath.x, cath.z);
      const cg = new THREE.Group();
      cg.position.set(cath.x, cy, cath.z);
      const wood = new THREE.MeshStandardMaterial({ color: 0xa26b38, roughness: 0.88 });
      const base = new THREE.Mesh(new THREE.BoxGeometry(8.5, 5.4, 11.2), wood);
      base.position.y = 2.7;
      cg.add(base);
      const tent = new THREE.Mesh(new THREE.ConeGeometry(5.2, 8.2, 8), wood);
      tent.position.y = 9.4;
      cg.add(tent);
      const cdome = new THREE.Mesh(new THREE.SphereGeometry(1.0, 10, 8), gold);
      cdome.scale.set(1, 1.3, 1);
      cdome.position.y = 14.0;
      cg.add(cdome);
      this.root.add(cg);
    }
  }

  private populateSquarePropsAndTrees(): void {
    // Festive New Year spruce at center-west of plaza
    const tx = -9;
    const tz = -8;
    const ty = this.terrain.heightmap.getHeight(tx, tz);
    if (this.christmasTreeProto) {
      const tree = this.christmasTreeProto.clone();
      tree.scale.setScalar(6.2);
      tree.position.set(tx, ty, tz);
      tree.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      this.root.add(tree);
    } else {
      const fallback = new THREE.Mesh(
        new THREE.ConeGeometry(2.8, 9.5, 8),
        new THREE.MeshStandardMaterial({ color: 0x265239, roughness: 0.9 })
      );
      fallback.position.set(tx, ty + 4.75, tz);
      fallback.castShadow = true;
      this.root.add(fallback);
    }

    // Ring of glowing warm holiday garland spheres around the tree
    const garMat = new THREE.MeshBasicMaterial({ color: 0xffd27a });
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const lvl = (i % 4) * 1.4 + 2.0;
      const r = 2.6 - (lvl / 9.5) * 2.1;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 6, 6), garMat);
      bulb.position.set(tx + Math.cos(ang) * r, ty + lvl, tz + Math.sin(ang) * r);
      this.root.add(bulb);
    }

    // Tree collider
    const tb = new CANNON.Body({ mass: 0 });
    tb.addShape(new CANNON.Cylinder(1.2, 1.4, 5, 8));
    tb.position.set(tx, ty + 2.5, tz);
    this.world.addBody(tb);

    // Snowman beside plaza path
    if (this.snowmanProto) {
      const sm = this.snowmanProto.clone();
      const sx = -2.5;
      const sz = -16.5;
      sm.scale.setScalar(1.65);
      sm.position.set(sx, this.terrain.heightmap.getHeight(sx, sz), sz);
      sm.rotation.y = 0.7;
      this.root.add(sm);
    }

    // Benches around the plaza
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b472b, roughness: 0.85 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.5, metalness: 0.7 });
    for (const [bx, bz, ry] of [
      [-18, -18, 0],
      [-18, 6, Math.PI],
      [6, -18, 0],
      [6, 6, Math.PI],
      [28, 6, -Math.PI * 0.5],
    ]) {
      const bg = new THREE.Group();
      const by = this.terrain.heightmap.getHeight(bx, bz);
      bg.position.set(bx, by + 0.1, bz);
      bg.rotation.y = ry;
      const seat = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.12, 0.55), woodMat);
      seat.position.y = 0.48;
      seat.castShadow = true;
      bg.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.45, 0.08), woodMat);
      back.position.set(0, 0.82, -0.24);
      bg.add(back);
      for (const lx of [-0.9, 0.9]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.48, 0.48), metalMat);
        leg.position.set(lx, 0.24, 0);
        bg.add(leg);
      }
      this.root.add(bg);
    }

    // Perimeter square lamps (always nicely lit in evening mode!)
    for (const [lx, lz] of [
      [-32, -24], [-10, -26], [12, -26], [32, -24],
      [-32, 14], [-10, 14], [12, 14], [32, 14],
    ]) {
      this.addStreetLamp(lx, lz, lz < 0 ? 0 : Math.PI, this.root);
    }

    // Batch 95 winter conifers & pines via InstancedMesh (cuts ~180 draw calls down to ~8!)
    let seed = 421;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const spots: { x: number; y: number; z: number; s: number; ry: number }[] = [];
    for (let i = 0; i < 95; i++) {
      const ang = rnd() * Math.PI * 2;
      const rad = 44 + rnd() * 190;
      const px = Math.cos(ang) * rad;
      const pz = Math.sin(ang) * rad;
      // Keep central driving avenue & plaza completely clear
      if (Math.abs(pz + 35.5) < 9.5 && Math.abs(px) < 130) continue;
      if (Math.abs(px) < 44 && pz > -38 && pz < 24) continue;
      spots.push({
        x: px,
        y: this.terrain.heightmap.getHeight(px, pz) - 0.15,
        z: pz,
        s: 3.4 + rnd() * 3.8,
        ry: rnd() * Math.PI * 2,
      });
    }

    if (this.treeProtos.length > 0 && spots.length > 0) {
      // Extract clean geometry + material per tree proto for ultra-fast instanced rendering
      const dummy = new THREE.Object3D();
      const bucketCount = Math.min(2, this.treeProtos.length);
      for (let bi = 0; bi < bucketCount; bi++) {
        const subSpots = spots.filter((_, idx) => idx % bucketCount === bi);
        const meshes: THREE.Mesh[] = [];
        this.treeProtos[bi].traverse((o) => {
          if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
        });
        for (const src of meshes) {
          const inst = new THREE.InstancedMesh(src.geometry, src.material, subSpots.length);
          inst.castShadow = true;
          inst.receiveShadow = true;
          for (let i = 0; i < subSpots.length; i++) {
            const p = subSpots[i];
            dummy.position.set(p.x, p.y, p.z);
            dummy.rotation.set(0, p.ry, 0);
            dummy.scale.setScalar(p.s);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
          }
          inst.instanceMatrix.needsUpdate = true;
          this.root.add(inst);
        }
      }
    }
  }
}
