import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingRec, ChunkData, LanduseRec, LodHorizonData, RoadRec, WorldManifest } from '../types/world';
import { TERRAIN_GRID } from './Heightmap';
import { TerrainSystem, ensureCCW2D } from './TerrainSystem';
import { SurfaceLibrary } from './SurfaceLibrary';
import { TreeLibrary, type TreePlacement } from './TreeLibrary';
import { LightingSystem } from '../engine/LightingSystem';
import { LandmarkBuilder } from './LandmarkBuilder';
import { createRussianCarClone, loadSharedVazPrototype } from '../vehicle/Vaz2107Vehicle';
import { createGazelleVan, createUazBukhanka } from '../vehicle/RussianVehicles';
import { assetUrl, isMobileViewport, yieldToMain } from '../utils/yield';
import { fetchWithRetry, loadTextureSyncPlaceholder } from '../utils/net';

interface ActiveChunk {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  roadMeshes: THREE.Object3D[];
  colliders: CANNON.Body[];
  lodIndices: number[];
  chimneys: Array<[number, number, number]>;
}

/** ONLY the 2 real churches replace OSM boxes with custom 3D dome/spire meshes. ALL other 2,577 buildings are 100% exact OSM footprints! */
const SKIP_OSM_IDS = new Set([1465639819, 1465639820]);

/** Explicit hero 3D roof archetypes along ул. Ленина, пл. Бабушкина & Кооперативная 4 */
const EXACT_OSM_ROOF_SHAPE: Record<number, 'gable' | 'hipped' | 'mansard' | 'shed' | 'flat_parapet'> = {
  135569889: 'hipped',   // closest hero left izba at spawn + veranda
  1441647813: 'gable',   // 2nd left ул. Ленина 142 + veranda
  135570213: 'hipped',   // 3rd left + dormer
  135569988: 'mansard',  // 4th left broken-slope Ural cottage
  1577575435: 'gable',   // 5th left + painted gable + dormer
  1441647814: 'mansard', // broken-slope cottage
  135570045: 'hipped',   // ул. Ленина 119
  135308704: 'hipped',   // ЦКД ул. Ленина 119А
  135308756: 'hipped',   // ул. Ленина 117 + dormers
  135569923: 'hipped',   // Земская школа 1902 г. + dormers
};

const SIGN_LANDMARK_IDS = new Set([135308704, 135569628, 135570045, 135308756, 135570191, 135308926]);
const HERO_DORMER_IDS = new Set([135570213, 1577575435, 135308756, 135569923, 1230069886]);
const HERO_VERANDA_IDS = new Set([1441647813, 135569889, 135569898]);

function polyArea2D(pts: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) * 0.5;
}

function hash2d(x: number, z: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function pointInPoly(px: number, pz: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    const intersect = (zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-6) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Full 1:1 Streaming World Manager for Bolshoy Istok (260 chunks, 2,579 real OSM buildings!):
 *  - Dynamically streams 3x3 LOD0 chunks around the VAZ-2107 with scheduler.yield() slicing
 *  - 3D Architectural Trim on every building (stone plinth, roof cornice, brick chimneys,
 *    apartment balconies & entrance canopies) merged cleanly per chunk!
 *  - Continuous 3D plowed snowbanks along main roads, real footway sidewalks, real parking lots!
 *  - Real OSM forest groves (wood/scrub) populated with 3D branched birches & lush spruces
 *  - Full-town horizon: ALL 2,570 LOD2 buildings + horizon roads + River Iset + rail + treeline!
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
  private horizonRoadMesh: THREE.Mesh | null = null;
  private fairyGarlandPoints: THREE.Points | null = null;
  private centralLampPools: THREE.InstancedMesh | null = null;
  private centralLampCones: THREE.InstancedMesh | null = null;
  private sidewalkBenchGeo: THREE.BufferGeometry | null = null;
  private readonly lodBaseMatrices: THREE.Matrix4[] = [];
  private readonly chunkToLodIndices = new Map<string, number[]>();
  private readonly parkedCarProtos: THREE.Object3D[] = [];

  private readonly fenceWoodMat: THREE.MeshStandardMaterial;
  private readonly fenceMetalMat: THREE.MeshStandardMaterial;
  private readonly fenceSnowMat = new THREE.MeshStandardMaterial({ color: 0xecf2f8, roughness: 0.9, metalness: 0.02 });
  private readonly poleMat = new THREE.MeshStandardMaterial({ color: 0x6f7a85, roughness: 0.54, metalness: 0.44 });
  private readonly gasPipeMat = new THREE.MeshStandardMaterial({ color: 0xd4a428, roughness: 0.56, metalness: 0.28 });
  private readonly utilityPoleMat = new THREE.MeshStandardMaterial({ color: 0x7a7e82, roughness: 0.88, metalness: 0.06 });
  private readonly wireMat = new THREE.LineBasicMaterial({ color: 0x262c34, transparent: true, opacity: 0.58 });
  private readonly darkIronMat = new THREE.MeshStandardMaterial({ color: 0x24282e, roughness: 0.55, metalness: 0.65 });
  private readonly railSteelMat = new THREE.MeshStandardMaterial({ color: 0x565c64, roughness: 0.4, metalness: 0.85 });
  private readonly woodMat = new THREE.MeshStandardMaterial({ color: 0x5c3e28, roughness: 0.9 });
  private readonly busStopMat = new THREE.MeshStandardMaterial({ color: 0x2c3e52, roughness: 0.6, metalness: 0.3 });
  private readonly plinthMat: THREE.MeshStandardMaterial;
  private readonly corniceMat = new THREE.MeshStandardMaterial({ color: 0x8c949d, roughness: 0.86, metalness: 0.05 });
  private readonly balconyMat = new THREE.MeshStandardMaterial({ color: 0xaab4be, roughness: 0.68, metalness: 0.15 });
  private readonly chimneyMat = new THREE.MeshStandardMaterial({ color: 0x7a4236, roughness: 0.9 });
  private readonly porchMat = new THREE.MeshStandardMaterial({ color: 0x5a5048, roughness: 0.88, metalness: 0.05 });
  private readonly sidingTrimMat: THREE.MeshStandardMaterial;
  private readonly glassTrimMat = new THREE.MeshStandardMaterial({
    color: 0x162432,
    roughness: 0.14,
    metalness: 0.45,
    envMapIntensity: 1.4,
  });
  private readonly icicleMat = new THREE.MeshStandardMaterial({
    color: 0xdff0ff,
    transparent: true,
    opacity: 0.72,
    roughness: 0.14,
    metalness: 0.18,
  });
  private readonly dishMat = new THREE.MeshStandardMaterial({ color: 0xeaf0f5, roughness: 0.42, metalness: 0.25 });
  private readonly garlandUniforms = {
    uEvening: { value: 0.0 },
    uTime: { value: 0.0 },
  };
  private readonly crosswalkSignMat: THREE.MeshBasicMaterial;
  private readonly busStopSignMat: THREE.MeshBasicMaterial;
  private readonly busScheduleMat: THREE.MeshStandardMaterial;
  private readonly buildingAoMat: THREE.MeshBasicMaterial;
  private readonly lampPoolMat: THREE.MeshBasicMaterial;
  private readonly poleOrnamentMat: THREE.MeshBasicMaterial;
  private readonly ironRailingMat: THREE.MeshBasicMaterial;
  private readonly zebraMat = new THREE.MeshBasicMaterial({
    color: 0xd4dce6,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -10,
  });

  // Global single-draw-call rising wood-stove chimney smoke system
  private readonly smokeCount = 180;
  private readonly smokePos: Float32Array;
  private readonly smokeVel: Float32Array;
  private readonly smokeLife: Float32Array;
  private readonly smokeMaxLife: Float32Array;
  private readonly smokeLifeNorm: Float32Array;
  private readonly smokePoints: THREE.Points;
  private smokeCursor = 0;
  private smokeTimer = 0;
  private lastSmokeSec = 0;

  private lastCenterCx = 99999;
  private lastCenterCz = 99999;
  private mainSquareCarsAdded = false;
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

    const loadRep = (p: string, rx: number, ry: number) =>
      loadTextureSyncPlaceholder(p, {
        srgb: true,
        repeat: [rx, ry],
        fallbackHex: '#7e766e',
      });
    this.plinthMat = new THREE.MeshStandardMaterial({
      color: 0x6c737c,
      map: loadRep('textures/pbr/plastered_wall_02_diff.webp', 2, 1),
      roughness: 0.9,
      metalness: 0.04,
    });
    this.fenceWoodMat = new THREE.MeshStandardMaterial({
      color: 0x8c7b6c,
      map: loadRep('textures/pbr/brown_planks_03_diff.webp', 3, 1),
      roughness: 0.88,
      metalness: 0.04,
    });
    this.fenceMetalMat = new THREE.MeshStandardMaterial({
      color: 0x68727c,
      map: loadRep('textures/pbr/box_profile_metal_sheet_diff.webp', 4, 1),
      roughness: 0.62,
      metalness: 0.38,
    });
    this.sidingTrimMat = new THREE.MeshStandardMaterial({
      color: 0xe6e4de,
      map: loadRep('textures/pbr/painted_plaster_wall_diff.webp', 2, 2),
      roughness: 0.84,
      metalness: 0.03,
    });

    // Cached blue Russian 5.19.1 pedestrian crossing sign texture
    const cwC = document.createElement('canvas');
    cwC.width = 128; cwC.height = 128;
    const cwCtx = cwC.getContext('2d')!;
    cwCtx.fillStyle = '#0e58a8';
    cwCtx.fillRect(0, 0, 128, 128);
    cwCtx.strokeStyle = '#ffffff';
    cwCtx.lineWidth = 6;
    cwCtx.strokeRect(5, 5, 118, 118);
    cwCtx.fillStyle = '#ffffff';
    cwCtx.beginPath();
    cwCtx.moveTo(64, 18); cwCtx.lineTo(110, 108); cwCtx.lineTo(18, 108);
    cwCtx.closePath();
    cwCtx.fill();
    cwCtx.fillStyle = '#182028';
    for (let s = 0; s < 5; s++) cwCtx.fillRect(36 + s * 12, 96, 8, 8);
    cwCtx.beginPath(); cwCtx.arc(64, 48, 6, 0, Math.PI * 2); cwCtx.fill();
    cwCtx.lineWidth = 5; cwCtx.strokeStyle = '#182028';
    cwCtx.beginPath();
    cwCtx.moveTo(64, 54); cwCtx.lineTo(62, 74); cwCtx.lineTo(52, 92);
    cwCtx.moveTo(62, 74); cwCtx.lineTo(74, 92);
    cwCtx.moveTo(52, 66); cwCtx.lineTo(64, 58); cwCtx.lineTo(76, 68);
    cwCtx.stroke();
    const cwTex = new THREE.CanvasTexture(cwC);
    cwTex.colorSpace = THREE.SRGBColorSpace;
    this.crosswalkSignMat = new THREE.MeshBasicMaterial({ map: cwTex, side: THREE.DoubleSide });

    // Cached bus stop header & schedule board textures
    const bsC = document.createElement('canvas');
    bsC.width = 256; bsC.height = 48;
    const bsCtx = bsC.getContext('2d')!;
    bsCtx.fillStyle = '#124a84'; bsCtx.fillRect(0, 0, 256, 48);
    bsCtx.strokeStyle = '#ffffff'; bsCtx.lineWidth = 3; bsCtx.strokeRect(3, 3, 250, 42);
    bsCtx.fillStyle = '#ffffff'; bsCtx.font = 'bold 22px system-ui, sans-serif'; bsCtx.textAlign = 'center';
    bsCtx.fillText('ОСТАНОВКА · 138', 128, 32);
    const bsTex = new THREE.CanvasTexture(bsC); bsTex.colorSpace = THREE.SRGBColorSpace;
    this.busStopSignMat = new THREE.MeshBasicMaterial({ map: bsTex });

    const scC = document.createElement('canvas');
    scC.width = 128; scC.height = 96;
    const scCtx = scC.getContext('2d')!;
    scCtx.fillStyle = '#f2c84b'; scCtx.fillRect(0, 0, 128, 96);
    scCtx.strokeStyle = '#222830'; scCtx.lineWidth = 4; scCtx.strokeRect(2, 2, 124, 92);
    scCtx.fillStyle = '#1a2028'; scCtx.font = 'bold 18px system-ui, sans-serif'; scCtx.textAlign = 'center';
    scCtx.fillText('АВТОБУС 138', 64, 28);
    scCtx.font = '13px system-ui, sans-serif';
    scCtx.fillText('06:30  07:45', 64, 52);
    scCtx.fillText('09:15  12:00', 64, 70);
    scCtx.fillText('17:20  20:10', 64, 86);
    const scTex = new THREE.CanvasTexture(scC); scTex.colorSpace = THREE.SRGBColorSpace;
    this.busScheduleMat = new THREE.MeshStandardMaterial({
      map: scTex,
      emissiveMap: scTex,
      emissive: new THREE.Color(0xffe4a8),
      emissiveIntensity: 0.08,
      roughness: 0.6,
    });

    // Warm golden radial snow-light pool texture under evening streetlamps (hidden by day!)
    const lpC = document.createElement('canvas');
    lpC.width = 128; lpC.height = 128;
    const lpCtx = lpC.getContext('2d')!;
    const lpG = lpCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
    lpG.addColorStop(0.0, 'rgba(255,204,118,0.92)');
    lpG.addColorStop(0.35, 'rgba(255,176,82,0.44)');
    lpG.addColorStop(0.75, 'rgba(255,152,58,0.10)');
    lpG.addColorStop(1.0, 'rgba(255,140,48,0.0)');
    lpCtx.fillStyle = lpG;
    lpCtx.fillRect(0, 0, 128, 128);
    const lpTex = new THREE.CanvasTexture(lpC);
    this.lampPoolMat = new THREE.MeshBasicMaterial({
      map: lpTex,
      transparent: true,
      opacity: 0.0,
      visible: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -5,
    });

    // Delicate 8-point golden New Year star/snowflake filigree bracket texture for central lampposts!
    const stC = document.createElement('canvas');
    stC.width = 128; stC.height = 128;
    const stCtx = stC.getContext('2d')!;
    stCtx.clearRect(0, 0, 128, 128);
    stCtx.strokeStyle = '#ffdc80';
    stCtx.fillStyle = '#ffeab0';
    stCtx.translate(64, 58);
    stCtx.lineWidth = 4;
    for (let i = 0; i < 8; i++) {
      stCtx.save();
      stCtx.rotate((i * Math.PI) / 4);
      const len = i % 2 === 0 ? 44 : 28;
      stCtx.beginPath();
      stCtx.moveTo(0, 0);
      stCtx.lineTo(0, -len);
      stCtx.stroke();
      if (i % 2 === 0) {
        stCtx.beginPath();
        stCtx.moveTo(-10, -28); stCtx.lineTo(0, -38); stCtx.lineTo(10, -28);
        stCtx.stroke();
      }
      stCtx.restore();
    }
    stCtx.beginPath(); stCtx.arc(0, 0, 8, 0, Math.PI * 2); stCtx.fill();
    stCtx.lineWidth = 3;
    stCtx.beginPath(); stCtx.arc(0, 0, 20, 0, Math.PI * 2); stCtx.stroke();
    // Decorative scroll stem attaching to pole
    stCtx.beginPath(); stCtx.moveTo(-36, 56); stCtx.lineTo(0, 22); stCtx.lineTo(0, 62); stCtx.stroke();
    const stTex = new THREE.CanvasTexture(stC);
    stTex.colorSpace = THREE.SRGBColorSpace;
    this.poleOrnamentMat = new THREE.MeshBasicMaterial({
      map: stTex,
      transparent: true,
      alphaTest: 0.05,
      side: THREE.DoubleSide,
      depthWrite: false,
      opacity: 0.22,
    });

    // Classic Russian dark-iron municipal pedestrian safety railing (пешеходное ограждение)
    const rlC = document.createElement('canvas');
    rlC.width = 128; rlC.height = 64;
    const rlCtx = rlC.getContext('2d')!;
    rlCtx.clearRect(0, 0, 128, 64);
    rlCtx.fillStyle = '#252a30';
    rlCtx.fillRect(0, 4, 128, 6);
    rlCtx.fillRect(0, 50, 128, 5);
    rlCtx.fillRect(0, 0, 6, 64);
    rlCtx.fillRect(122, 0, 6, 64);
    rlCtx.strokeStyle = '#2b3138';
    rlCtx.lineWidth = 4;
    for (let x = 6; x < 122; x += 38) {
      rlCtx.beginPath();
      rlCtx.moveTo(x, 8); rlCtx.lineTo(x + 38, 52);
      rlCtx.moveTo(x + 38, 8); rlCtx.lineTo(x, 52);
      rlCtx.stroke();
    }
    const rlTex = new THREE.CanvasTexture(rlC);
    rlTex.colorSpace = THREE.SRGBColorSpace;
    this.ironRailingMat = new THREE.MeshBasicMaterial({
      map: rlTex,
      transparent: true,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
    });

    // Soft horizontal gradient contact AO skirt texture anchoring every building into snow!
    const aoCanvas = document.createElement('canvas');
    aoCanvas.width = 64;
    aoCanvas.height = 4;
    const aoCtx = aoCanvas.getContext('2d')!;
    const aoGrad = aoCtx.createLinearGradient(0, 0, 64, 0);
    aoGrad.addColorStop(0.0, 'rgba(12,18,30,0.44)');
    aoGrad.addColorStop(0.45, 'rgba(12,18,30,0.16)');
    aoGrad.addColorStop(1.0, 'rgba(12,18,30,0.0)');
    aoCtx.fillStyle = aoGrad;
    aoCtx.fillRect(0, 0, 64, 4);
    const aoTex = new THREE.CanvasTexture(aoCanvas);
    aoTex.wrapS = THREE.ClampToEdgeWrapping;
    aoTex.wrapT = THREE.RepeatWrapping;
    this.buildingAoMat = new THREE.MeshBasicMaterial({
      map: aoTex,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -5,
    });

    // Global gentle rising wood-stove chimney smoke wisps (1 draw call total!)
    this.smokePos = new Float32Array(this.smokeCount * 3);
    this.smokeVel = new Float32Array(this.smokeCount * 3);
    this.smokeLife = new Float32Array(this.smokeCount);
    this.smokeMaxLife = new Float32Array(this.smokeCount);
    this.smokeLifeNorm = new Float32Array(this.smokeCount);
    for (let i = 0; i < this.smokeCount; i++) {
      this.smokePos[i * 3 + 1] = -999;
      this.smokeMaxLife[i] = 1;
    }
    const smGeo = new THREE.BufferGeometry();
    smGeo.setAttribute('position', new THREE.BufferAttribute(this.smokePos, 3));
    smGeo.setAttribute('aLifeNorm', new THREE.BufferAttribute(this.smokeLifeNorm, 1));
    this.smokePoints = new THREE.Points(
      smGeo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          attribute float aLifeNorm;
          varying float vLife;
          void main() {
            vLife = aLifeNorm;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(mix(10.0, 56.0, 1.0 - aLifeNorm) * (24.0 / max(2.0, -mv.z)), 2.0, 68.0);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vLife;
          void main() {
            if (vLife <= 0.001) discard;
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c) * 2.0;
            if (d >= 1.0) discard;
            float a = pow(1.0 - d, 2.0) * sin(clamp(vLife, 0.0, 1.0) * 3.1415926) * 0.24;
            gl_FragColor = vec4(0.86, 0.89, 0.94, a);
          }
        `,
      })
    );
    this.smokePoints.frustumCulled = false;
    scene.add(this.smokePoints);

    this.root.name = 'BolshoyIstokWorld';
    scene.add(this.root);
    scene.add(terrain.terrainMesh);
    this.landmarks = new LandmarkBuilder(scene, world, terrain, lighting);
  }

  /** Returns terrain, road receiver, point-garland & additive lamp-pool meshes hidden during planar reflection pass */
  getReflectionHiddenMeshes(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [this.terrain.terrainMesh];
    if (this.horizonRoadMesh) out.push(this.horizonRoadMesh);
    if (this.fairyGarlandPoints) out.push(this.fairyGarlandPoints);
    if (this.centralLampPools) out.push(this.centralLampPools);
    if (this.centralLampCones) out.push(this.centralLampCones);
    for (const ch of this.activeChunks.values()) {
      for (const m of ch.roadMeshes) out.push(m);
    }
    return out;
  }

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
    // Load parked car prototypes in background so slow VPNs never block "Поехали"!
    void this.loadParkedCarProtos().then(() => this.addMainSquareParkedCars());
    const [lod] = await Promise.all([
      this.loadDistantHorizon(),
      this.landmarks.buildAll(this.manifest),
    ]);
    this.lighting.setMainSquareLightPos(16, this.terrain.heightmap.getHeight(16, -18) + 3.6, -18);
    this.addCentralFestiveGarlands();
    this.addCentralSidewalkRailings();
    this.addCentralRoadSigns();
    return lod;
  }

  /** Authentic lived-in winter parked Russian fleet staggered cleanly on Main Square apron near spruce & ЦКД */
  private addMainSquareParkedCars(): void {
    if (this.mainSquareCarsAdded || this.parkedCarProtos.length === 0) return;
    this.mainSquareCarsAdded = true;
    const spots: Array<[number, number, number, number]> = [
      // Herringbone staggered: white VAZ-2107, classic olive UAZ-452 «Буханка», dark-navy VAZ-2107
      [0.8, -26.4, 0.92, 0],
      [4.6, -24.2, 1.02, 6],
      [8.2, -27.2, 0.88, 2],
    ];
    for (const [px, pz, yaw, pIdx] of spots) {
      const car = this.parkedCarProtos[pIdx % this.parkedCarProtos.length].clone();
      car.position.set(px, this.terrain.heightmap.getHeight(px, pz) + 0.05, pz);
      car.rotation.y = yaw;
      this.root.add(car);
    }
  }

  /** Classic Russian dark-iron municipal pedestrian safety railings hugging the EXACT OSM polyline of ul. Lenina! */
  private addCentralSidewalkRailings(): void {
    const segMats: THREE.Matrix4[] = [];
    const snowMats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const spine: Array<[number, number]> = [
      [-90.4, -42.6],
      [-71.4, -40.0],
      [-29.1, -36.2],
      [73.2, -44.5],
      [99.0, -45.9],
    ];
    const lat = 4.65;
    for (let s = 0; s < spine.length - 1; s++) {
      const [ax, az] = spine[s];
      const [bx, bz] = spine[s + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      const tx = (bx - ax) / segLen;
      const tz = (bz - az) / segLen;
      const nx = -tz;
      const nz = tx;
      const segYaw = Math.atan2(tx, tz);
      for (let d = 2.0; d < segLen - 2.0; d += 2.05) {
        const cx = ax + tx * d;
        const cz = az + tz * d;
        // Skip Красноармейская junction (-42..-17)
        if (cx > -42 && cx < -17) continue;
        for (const side of [-1, 1]) {
          // On north/+Z side keep Main Square parking apron (x -4..38) cleanly open!
          if (side === 1 && cx > -4 && cx < 38) continue;
          const rx = cx + nx * side * lat;
          const rz = cz + nz * side * lat;
          const gy = this.terrain.heightmap.getHeight(rx, rz);
          dummy.position.set(rx, gy + 0.48, rz);
          dummy.rotation.set(0, segYaw + Math.PI * 0.5, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          segMats.push(dummy.matrix.clone());

          dummy.position.set(rx, gy + 0.90, rz);
          dummy.updateMatrix();
          snowMats.push(dummy.matrix.clone());
        }
      }
    }
    if (segMats.length > 0) {
      const rGeo = new THREE.PlaneGeometry(2.0, 0.84);
      const ri = new THREE.InstancedMesh(rGeo, this.ironRailingMat, segMats.length);
      const si = new THREE.InstancedMesh(new THREE.BoxGeometry(2.0, 0.06, 0.09), this.fenceSnowMat, snowMats.length);
      for (let i = 0; i < segMats.length; i++) {
        ri.setMatrixAt(i, segMats[i]);
        si.setMatrixAt(i, snowMats[i]);
      }
      ri.instanceMatrix.needsUpdate = true;
      si.instanceMatrix.needsUpdate = true;
      this.root.add(ri, si);
    }
  }

  /** Authentic Russian traffic signs (Главная дорога 2.1, Ограничение 40) at central ul. Lenina corners */
  private addCentralRoadSigns(): void {
    const mkPriorityTex = () => {
      const c = document.createElement('canvas'); c.width = 96; c.height = 96;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 96, 96);
      ctx.fillStyle = '#f2bf24'; ctx.fillRect(14, 14, 68, 68);
      ctx.strokeStyle = '#181d22'; ctx.lineWidth = 4; ctx.strokeRect(4, 4, 88, 88);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      return new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide });
    };
    const mk40Tex = () => {
      const c = document.createElement('canvas'); c.width = 96; c.height = 96;
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, 96, 96);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(48, 48, 44, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#d42228'; ctx.lineWidth = 10; ctx.stroke();
      ctx.fillStyle = '#14181e'; ctx.font = 'bold 40px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('40', 48, 50);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      return new THREE.MeshBasicMaterial({ map: t, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide });
    };
    const priMat = mkPriorityTex();
    const s40Mat = mk40Tex();
    const placements: Array<[number, number, number, 'pri' | '40']> = [
      [-15.5, -31.8, Math.PI * 0.5, 'pri'],
      [-43.5, -42.5, -Math.PI * 0.5, 'pri'],
      [18.5, -33.2, Math.PI * 0.5, '40'],
      [-58.0, -40.8, -Math.PI * 0.5, '40'],
    ];
    const poleGeo = new THREE.CylinderGeometry(0.035, 0.04, 2.85, 6);
    const priGeo = new THREE.PlaneGeometry(0.52, 0.52);
    const s40Geo = new THREE.PlaneGeometry(0.64, 0.64);
    for (const [sx, sz, yaw, kind] of placements) {
      const sy = this.terrain.heightmap.getHeight(sx, sz);
      const pole = new THREE.Mesh(poleGeo, this.darkIronMat);
      pole.position.set(sx, sy + 1.42, sz);
      this.root.add(pole);
      const panel = new THREE.Mesh(kind === 'pri' ? priGeo : s40Geo, kind === 'pri' ? priMat : s40Mat);
      panel.position.set(sx, sy + 2.75, sz);
      panel.rotation.set(0, yaw, kind === 'pri' ? Math.PI * 0.25 : 0);
      this.root.add(panel);
    }
  }

  /** Signature «Зимний Курск» ornate twin 3-globe streetlamps + silky starlight fairy garlands across ul. Lenina! */
  private addCentralFestiveGarlands(): void {
    const wireVerts: number[] = [];
    const bulbPos: number[] = [];
    const bulbPhase: number[] = [];
    const poleMats: THREE.Matrix4[] = [];
    const baseMats: THREE.Matrix4[] = [];
    const armMats: THREE.Matrix4[] = [];
    const globeMats: THREE.Matrix4[] = [];
    const poolMats: THREE.Matrix4[] = [];
    const ornamentMats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    const pts: Array<[number, number, number, number]> = [];
    for (let x = -120; x <= 140; x += 26) {
      const z = -36.2 - (x + 29.1) * 0.08;
      pts.push([x, z, 0.08, 1.0]);
    }
    const halfSpan = 8.8;
    let seed = 0;
    for (const [cx, cz, nx, nz] of pts) {
      const len = Math.hypot(nx, nz) || 1;
      const dx = nx / len, dz = nz / len;
      const gy = this.terrain.heightmap.getHeight(cx, cz);
      const ax = cx - dx * halfSpan, az = cz - dz * halfSpan;
      const bx = cx + dx * halfSpan, bz = cz + dz * halfSpan;
      const streetYaw = Math.atan2(dz, -dx);

      // Ornate tapered white 3-globe Russian winter lampposts on BOTH curbs!
      for (const [px, pz, sideSign] of [[ax, az, 1], [bx, bz, -1]] as Array<[number, number, number]>) {
        const py = this.terrain.heightmap.getHeight(px, pz);
        dummy.position.set(px, py + 3.2, pz);
        dummy.rotation.set(0, streetYaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poleMats.push(dummy.matrix.clone());

        dummy.position.set(px, py + 0.45, pz);
        dummy.updateMatrix();
        baseMats.push(dummy.matrix.clone());

        dummy.position.set(px, py + 5.85, pz);
        dummy.updateMatrix();
        armMats.push(dummy.matrix.clone());

        for (const [ox, oy] of [[0, 6.45], [-0.58, 6.1], [0.58, 6.1]]) {
          dummy.position.set(px + Math.cos(streetYaw) * ox, py + oy, pz - Math.sin(streetYaw) * ox);
          dummy.updateMatrix();
          globeMats.push(dummy.matrix.clone());
        }

        // Warm golden evening snow-light pool beneath each lamppost!
        dummy.position.set(px, py + 0.12, pz);
        dummy.rotation.set(-Math.PI * 0.5, 0, 0);
        dummy.scale.set(13.5, 13.5, 1);
        dummy.updateMatrix();
        poolMats.push(dummy.matrix.clone());

        // Golden New Year star/snowflake filigree bracket facing inward over street!
        dummy.position.set(px + dx * sideSign * 0.48, py + 4.45, pz + dz * sideSign * 0.48);
        dummy.rotation.set(0, streetYaw + (sideSign < 0 ? Math.PI : 0) + Math.PI * 0.5, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        ornamentMats.push(dummy.matrix.clone());

        const halo = new THREE.Sprite(this.lighting.getLampHaloMaterial());
        halo.scale.set(5.2, 5.2, 1);
        halo.position.set(px, py + 6.25, pz);
        this.root.add(halo);
        this.lighting.registerLampHalo(new THREE.Vector3(px, py + 6.25, pz), halo);
      }

      const segs = 14;
      for (let s = 0; s < segs; s++) {
        const t0 = s / segs, t1 = (s + 1) / segs;
        const y0 = gy + 6.2 - 4 * t0 * (1 - t0) * 0.72;
        const y1 = gy + 6.2 - 4 * t1 * (1 - t1) * 0.72;
        wireVerts.push(
          ax + (bx - ax) * t0, y0, az + (bz - az) * t0,
          ax + (bx - ax) * t1, y1, az + (bz - az) * t1
        );
      }
      // Delicate twinkling starlight pinpoints (silky shimmer in wet ice, no chunky barcode!)
      const bulbs = 32;
      for (let b = 0; b <= bulbs; b++) {
        const t = b / bulbs;
        const by = gy + 6.16 - 4 * t * (1 - t) * 0.72;
        bulbPos.push(ax + (bx - ax) * t, by, az + (bz - az) * t);
        bulbPhase.push(seed * 0.67);
        seed++;
      }
    }

    if (poleMats.length > 0) {
      const pi = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.08, 0.16, 6.4, 7), this.poleMat, poleMats.length);
      const bi = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.22, 0.28, 0.9, 8), this.poleMat, baseMats.length);
      const ai = new THREE.InstancedMesh(new THREE.BoxGeometry(1.22, 0.08, 0.08), this.poleMat, armMats.length);
      const gi = new THREE.InstancedMesh(new THREE.SphereGeometry(0.24, 10, 8), this.lighting.getLampGlobeMaterial(), globeMats.length);
      for (let i = 0; i < poleMats.length; i++) {
        pi.setMatrixAt(i, poleMats[i]);
        bi.setMatrixAt(i, baseMats[i]);
        ai.setMatrixAt(i, armMats[i]);
      }
      for (let i = 0; i < globeMats.length; i++) gi.setMatrixAt(i, globeMats[i]);
      pi.instanceMatrix.needsUpdate = true;
      bi.instanceMatrix.needsUpdate = true;
      ai.instanceMatrix.needsUpdate = true;
      gi.instanceMatrix.needsUpdate = true;
      this.root.add(pi, bi, ai, gi);
    }
    if (poolMats.length > 0) {
      const lpGeo = new THREE.PlaneGeometry(1, 1);
      const lpi = new THREE.InstancedMesh(lpGeo, this.lampPoolMat, poolMats.length);
      for (let i = 0; i < poolMats.length; i++) lpi.setMatrixAt(i, poolMats[i]);
      lpi.instanceMatrix.needsUpdate = true;
      lpi.renderOrder = 2;
      this.centralLampPools = lpi;
      this.root.add(lpi);

      // Soft additive volumetric evening streetlamp light cones (1 draw call, hidden by day & planar reflector!)
      const coneGeo = new THREE.CylinderGeometry(0.32, 3.9, 5.4, 12, 1, true);
      coneGeo.translate(0, -2.7, 0);
      const coneMat = new THREE.ShaderMaterial({
        uniforms: { uEvening: this.garlandUniforms.uEvening },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNrm;
          varying vec3 vView;
          void main() {
            vUv = uv;
            vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            vNrm = normalize(mat3(modelViewMatrix * instanceMatrix) * normal);
            vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uEvening;
          varying vec2 vUv;
          varying vec3 vNrm;
          varying vec3 vView;
          void main() {
            if (uEvening < 0.02) discard;
            float topFade = smoothstep(1.0, 0.66, vUv.y);
            float botFade = smoothstep(0.0, 0.62, vUv.y);
            float fres = pow(abs(dot(normalize(vNrm), normalize(vView))), 2.15);
            float a = topFade * botFade * fres * 0.068 * uEvening;
            gl_FragColor = vec4(1.0, 0.80, 0.46, a);
          }
        `,
      });
      const coneInst = new THREE.InstancedMesh(coneGeo, coneMat, poolMats.length);
      const cdm = new THREE.Matrix4();
      const cPos = new THREE.Vector3();
      const cQuat = new THREE.Quaternion();
      const cScale = new THREE.Vector3();
      for (let i = 0; i < poolMats.length; i++) {
        poolMats[i].decompose(cPos, cQuat, cScale);
        cdm.makeTranslation(cPos.x, cPos.y + 5.93, cPos.z);
        coneInst.setMatrixAt(i, cdm);
      }
      coneInst.instanceMatrix.needsUpdate = true;
      coneInst.visible = false;
      this.centralLampCones = coneInst;
      this.root.add(coneInst);
    }
    if (ornamentMats.length > 0) {
      const oi = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.95, 1.35), this.poleOrnamentMat, ornamentMats.length);
      for (let i = 0; i < ornamentMats.length; i++) oi.setMatrixAt(i, ornamentMats[i]);
      oi.instanceMatrix.needsUpdate = true;
      this.root.add(oi);
    }

    const uEve = this.garlandUniforms.uEvening;
    const uTime = this.garlandUniforms.uTime;
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', new THREE.Float32BufferAttribute(wireVerts, 3));
    const wireLineMat = new THREE.LineBasicMaterial({ color: 0x363e4a, transparent: true, opacity: 0.28 });
    this.root.add(new THREE.LineSegments(wGeo, wireLineMat));

    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute('position', new THREE.Float32BufferAttribute(bulbPos, 3));
    bGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(bulbPhase, 1));
    const bPts = new THREE.Points(
      bGeo,
      new THREE.ShaderMaterial({
        uniforms: { uEvening: uEve, uTime: uTime },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          attribute float aPhase;
          uniform float uEvening;
          uniform float uTime;
          varying float vPhase;
          varying float vTwinkle;
          void main() {
            vPhase = aPhase;
            vTwinkle = 0.80 + 0.20 * sin(uTime * 2.8 + aPhase * 3.1);
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(mix(1.5, 8.5, uEvening) * (18.0 / max(2.0, -mv.z)), 1.0, 9.5);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uEvening;
          varying float vPhase;
          varying float vTwinkle;
          void main() {
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c) * 2.0;
            if (d >= 1.0) discard;
            float glow = pow(1.0 - d, 2.5) * vTwinkle;
            vec3 warm = vec3(1.0, 0.86, 0.55);
            vec3 icy = vec3(0.90, 0.95, 1.0);
            vec3 col = mix(warm, icy, step(0.76, fract(vPhase * 1.73)));
            float alpha = glow * mix(0.0, 0.78, uEvening);
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(col * 1.25, alpha);
          }
        `,
      })
    );
    bPts.frustumCulled = false;
    bPts.name = 'MainSquareFairyGarlands';
    this.fairyGarlandPoints = bPts;
    this.root.add(bPts);
  }

  private async loadParkedCarProtos(): Promise<void> {
    // Authentic Russian winter fleet: 6 VAZ-2107 + 2 UAZ-452 «Буханка» vans + 1 white GAZelle van (0 MB extra download!)
    try {
      const proto = await loadSharedVazPrototype();
      const colors = [0xdfe4ea, 0xcfc6b0, 0x223248, 0x244236, 0x9ca4ae, 0x6e1c26];
      this.parkedCarProtos.length = 0;
      for (const hex of colors) {
        this.parkedCarProtos.push(createRussianCarClone(proto, hex, this.lighting.cubeRT.texture, true, true));
      }
      this.parkedCarProtos.push(createUazBukhanka(0x4c5c46, this.lighting.cubeRT.texture, true, true));
      this.parkedCarProtos.push(createUazBukhanka(0x6e8294, this.lighting.cubeRT.texture, true, true));
      this.parkedCarProtos.push(createGazelleVan(0xe6eaef, this.lighting.cubeRT.texture, true, true));
    } catch {
      this.parkedCarProtos.length = 0;
    }
  }

  private async loadDistantHorizon(): Promise<LodHorizonData | null> {
    try {
      const data = (await fetchWithRetry(assetUrl('data/world/lod_horizon.json'), {
        responseType: 'json',
        retries: 4,
        timeoutMs: 18000,
      })) as LodHorizonData;
      this.lodData = data;

      // 1. ALL 2,570 LOD2 distant building silhouettes with pitched roof caps!
      const wallBoxRaw = new THREE.BoxGeometry(1.0, 0.78, 1.0);
      wallBoxRaw.translate(0, -0.11, 0);
      const wallBox = wallBoxRaw.index ? wallBoxRaw.toNonIndexed() : wallBoxRaw;
      if (wallBox !== wallBoxRaw) wallBoxRaw.dispose();
      const wColArr = new Float32Array(wallBox.attributes.position.count * 3);
      wColArr.fill(1.0);
      wallBox.setAttribute('color', new THREE.BufferAttribute(wColArr, 3));

      const roofPyrRaw = new THREE.ConeGeometry(0.76, 0.34, 4);
      roofPyrRaw.rotateY(Math.PI * 0.25);
      roofPyrRaw.translate(0, 0.44, 0);
      const roofPyr = roofPyrRaw.index ? roofPyrRaw.toNonIndexed() : roofPyrRaw;
      if (roofPyr !== roofPyrRaw) roofPyrRaw.dispose();
      const rCnt = roofPyr.attributes.position.count;
      const rColArr = new Float32Array(rCnt * 3);
      for (let vi = 0; vi < rCnt; vi++) {
        rColArr[vi * 3] = 0.58;
        rColArr[vi * 3 + 1] = 0.62;
        rColArr[vi * 3 + 2] = 0.68;
      }
      roofPyr.setAttribute('color', new THREE.BufferAttribute(rColArr, 3));

      const lodComposite = mergeGeometries([wallBox, roofPyr], false);
      wallBox.dispose();
      roofPyr.dispose();
      const boxGeo = lodComposite ?? new THREE.BoxGeometry(1, 1, 1);
      const boxMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: Boolean(lodComposite),
        roughness: 0.88,
        metalness: 0.05,
      });
      const inst = new THREE.InstancedMesh(boxGeo, boxMat, data.b.length);
      const dummy = new THREE.Object3D();
      const palette = [0x7d614a, 0xc2b8a8, 0xb8806a, 0x9aaeb2, 0xc8b48e, 0xa8b4a4, 0x8e9aa4, 0xc6c8cc];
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
        if (!arr) { arr = []; this.chunkToLodIndices.set(chKey, arr); }
        arr.push(i);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.frustumCulled = false;
      inst.name = 'LOD2_TownHorizon';
      this.lodInst = inst;
      this.root.add(inst);

      // 2. Full-town horizon road continuity (1 single merged mesh!)
      const hRoadGeos: THREE.BufferGeometry[] = [];
      for (const r of data.r) {
        if (!['primary', 'secondary', 'tertiary'].includes(r.k)) continue;
        const g = this.terrain.buildRoadRibbonGeometry(r, 1.15, 0.045);
        if (g) hRoadGeos.push(g);
      }
      if (hRoadGeos.length > 0) {
        const merged = mergeGeometries(hRoadGeos, false);
        hRoadGeos.forEach((g) => g.dispose());
        if (merged) {
          const hm = new THREE.Mesh(
            merged,
            new THREE.MeshStandardMaterial({
              color: 0x565e68,
              roughness: 0.82,
              polygonOffset: true,
              polygonOffsetFactor: -1,
              polygonOffsetUnits: -2,
            })
          );
          hm.name = 'LOD2_HorizonRoads';
          this.horizonRoadMesh = hm;
          this.root.add(hm);
        }
      }

      // 3. Distant River Iset ice ribbon across entire town
      const hWaterGeos: THREE.BufferGeometry[] = [];
      for (const w of data.w) {
        if (!w.poly && w.p.length >= 2) {
          const g = this.terrain.buildRoadRibbonGeometry({ k: 'water', w: 10.0, p: w.p }, 1.0, 0.025);
          if (g) hWaterGeos.push(g);
        }
      }
      if (hWaterGeos.length > 0) {
        const merged = mergeGeometries(hWaterGeos, false);
        hWaterGeos.forEach((g) => g.dispose());
        if (merged) {
          this.root.add(new THREE.Mesh(merged, this.terrain.roadMats.ice));
        }
      }

      // 4. Distant forest treeline silhouettes inside real OSM wood polygons + 360° Ural taiga ring!
      const farSpruces: THREE.Matrix4[] = [];
      if (data.woods && data.woods.length > 0) {
        for (const wd of data.woods) {
          if (wd.p.length < 3) continue;
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (const [x, z] of wd.p) {
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          }
          const samples = Math.min(8, Math.max(2, Math.floor(((maxX - minX) * (maxZ - minZ)) / 2400)));
          for (let i = 0; i < samples; i++) {
            const tx = minX + hash2d(minX + i * 17, minZ + i * 31) * (maxX - minX);
            const tz = minZ + hash2d(maxX + i * 13, maxZ + i * 29) * (maxZ - minZ);
            if (!pointInPoly(tx, tz, wd.p)) continue;
            dummy.position.set(tx, this.terrain.heightmap.getHeight(tx, tz), tz);
            dummy.rotation.set(0, hash2d(tx, tz) * Math.PI * 2, 0);
            dummy.scale.setScalar(1.25 + hash2d(tz, tx) * 0.6);
            dummy.updateMatrix();
            farSpruces.push(dummy.matrix.clone());
          }
        }
      }
      if (farSpruces.length > 0) {
        const im = new THREE.InstancedMesh(this.trees.spruceGeo, this.trees.spruceMat, farSpruces.length);
        for (let i = 0; i < farSpruces.length; i++) im.setMatrixAt(i, farSpruces[i]);
        im.instanceMatrix.needsUpdate = true;
        this.root.add(im);
      }

      // 5. Photorealistic 3-layer panoramic boreal Ural taiga treeline ridge cylinder (2048x192, fine spruce spires!)
      const TW = 2048;
      const TH = 192;
      const trC = document.createElement('canvas');
      trC.width = TW; trC.height = TH;
      const trCtx = trC.getContext('2d')!;
      trCtx.clearRect(0, 0, TW, TH);
      const layers: Array<{ color: string; frost: string; baseY: number; amp: number; spireH: number; step: number }> = [
        { color: '#9db0c2', frost: 'rgba(222,232,242,0.38)', baseY: 64, amp: 24, spireH: 18, step: 7 },
        { color: '#607580', frost: 'rgba(216,228,238,0.32)', baseY: 88, amp: 20, spireH: 26, step: 5 },
        { color: '#34464b', frost: 'rgba(210,224,236,0.28)', baseY: 112, amp: 14, spireH: 30, step: 3 },
      ];
      for (let li = 0; li < layers.length; li++) {
        const L = layers[li];
        trCtx.fillStyle = L.color;
        trCtx.beginPath();
        trCtx.moveTo(0, TH);
        const pts: Array<[number, number]> = [];
        for (let x = 0; x <= TW; x += L.step) {
          const ridgeH =
            Math.sin((x / TW) * Math.PI * 2 * (3 + li)) * L.amp * 0.6 +
            Math.sin((x / TW) * Math.PI * 2 * (9 + li * 3) + li * 1.9) * L.amp * 0.4;
          const spire = (hash2d(x * 0.73, li * 47.3) ** 1.35) * L.spireH;
          const y = Math.max(12, Math.min(TH - 10, L.baseY + ridgeH - spire));
          pts.push([x, y]);
          trCtx.lineTo(x, y);
        }
        trCtx.lineTo(TW, TH);
        trCtx.closePath();
        trCtx.fill();

        // Delicate frosty snow dusting clinging to upper pine crown tips
        trCtx.strokeStyle = L.frost;
        trCtx.lineWidth = li === 0 ? 2.5 : 1.5;
        trCtx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          if (i === 0) trCtx.moveTo(pts[i][0], pts[i][1]);
          else trCtx.lineTo(pts[i][0], pts[i][1]);
        }
        trCtx.stroke();
      }
      const trTex = new THREE.CanvasTexture(trC);
      trTex.wrapS = THREE.RepeatWrapping;
      trTex.repeat.set(5, 1);
      trTex.colorSpace = THREE.SRGBColorSpace;
      const ridge = new THREE.Mesh(
        new THREE.CylinderGeometry(1680, 1680, 68, 96, 1, true),
        new THREE.MeshBasicMaterial({ map: trTex, transparent: true, side: THREE.BackSide, fog: true, depthWrite: false })
      );
      ridge.position.set(0, 16, 0);
      ridge.name = 'UralTaigaHorizonRidge';
      this.root.add(ridge);

      return data;
    } catch {
      return null;
    }
  }

  getStreetNameAt(x: number, z: number): string {
    if (!this.lodData) return 'Большой Исток';
    let bestName = '';
    let bestD2 = 75 * 75;
    for (const r of this.lodData.r) {
      if (!r.n) continue;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i];
        const [bx, bz] = r.p[i + 1];
        const dx = bx - ax, dz = bz - az;
        const l2 = dx * dx + dz * dz;
        const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
        const d2 = (x - (ax + t * dx)) ** 2 + (z - (az + t * dz)) ** 2;
        const roadPriority = ['primary', 'secondary', 'tertiary'].includes(r.k) ? 0.85 : 1.0;
        const leninaBias = r.n === 'улица Ленина' && d2 < 22 * 22 ? -0.5 : 0;
        const score = d2 * roadPriority + leninaBias;
        if (score < bestD2) { bestD2 = score; bestName = r.n; }
      }
    }
    return bestName || 'Большой Исток';
  }

  setEvening(isEvening: boolean): void {
    this.landmarks.setEvening(isEvening);
    this.garlandUniforms.uEvening.value = isEvening ? 1.0 : 0.0;
    this.lampPoolMat.visible = isEvening;
    this.lampPoolMat.opacity = isEvening ? 0.34 : 0.0;
    if (this.centralLampCones) this.centralLampCones.visible = isEvening;
    this.poleOrnamentMat.opacity = isEvening ? 0.96 : 0.22;
    this.busScheduleMat.emissiveIntensity = isEvening ? 1.35 : 0.08;
  }

  update(timeSec: number, px: number, pz: number): void {
    this.landmarks.update(timeSec);
    this.garlandUniforms.uTime.value = timeSec;
    const dt = this.lastSmokeSec > 0 ? Math.min(0.05, Math.max(0.001, timeSec - this.lastSmokeSec)) : 0.016;
    this.lastSmokeSec = timeSec;
    this.updateChimneySmoke(dt, px, pz);

    const cx = Math.floor(px / this.chunkSize);
    const cz = Math.floor(pz / this.chunkSize);
    if (cx !== this.lastCenterCx || cz !== this.lastCenterCz) {
      this.lastCenterCx = cx;
      this.lastCenterCz = cz;
      void this.updateChunksAround(cx, cz);
    }
  }

  private updateChimneySmoke(dt: number, px: number, pz: number): void {
    this.smokeTimer += dt;
    if (this.smokeTimer >= 0.085) {
      this.smokeTimer = 0;
      const near: Array<[number, number, number]> = [];
      for (const ch of this.activeChunks.values()) {
        for (const c of ch.chimneys) {
          if ((c[0] - px) ** 2 + (c[2] - pz) ** 2 < 220 * 220) near.push(c);
        }
      }
      if (near.length > 0) {
        const spawns = Math.min(2, near.length);
        for (let s = 0; s < spawns; s++) {
          const ch = near[Math.floor(Math.random() * near.length)];
          const i = this.smokeCursor;
          const idx = i * 3;
          this.smokePos[idx] = ch[0] + (Math.random() - 0.5) * 0.25;
          this.smokePos[idx + 1] = ch[1];
          this.smokePos[idx + 2] = ch[2] + (Math.random() - 0.5) * 0.25;
          this.smokeVel[idx] = 0.55 + Math.random() * 0.35;
          this.smokeVel[idx + 1] = 0.78 + Math.random() * 0.32;
          this.smokeVel[idx + 2] = (Math.random() - 0.5) * 0.28;
          const ml = 4.2 + Math.random() * 2.2;
          this.smokeLife[i] = ml;
          this.smokeMaxLife[i] = ml;
          this.smokeLifeNorm[i] = 1.0;
          this.smokeCursor = (this.smokeCursor + 1) % this.smokeCount;
        }
      }
    }
    let dirty = false;
    for (let i = 0; i < this.smokeCount; i++) {
      if (this.smokeLife[i] > 0) {
        this.smokeLife[i] -= dt;
        const idx = i * 3;
        this.smokePos[idx] += this.smokeVel[idx] * dt;
        this.smokePos[idx + 1] += this.smokeVel[idx + 1] * dt;
        this.smokePos[idx + 2] += this.smokeVel[idx + 2] * dt;
        if (this.smokeLife[i] <= 0) {
          this.smokePos[idx + 1] = -999;
          this.smokeLifeNorm[i] = 0;
        } else {
          this.smokeLifeNorm[i] = this.smokeLife[i] / this.smokeMaxLife[i];
        }
        dirty = true;
      }
    }
    if (dirty) {
      this.smokePoints.geometry.attributes.position.needsUpdate = true;
      this.smokePoints.geometry.attributes.aLifeNorm.needsUpdate = true;
    }
  }

  async ensureAreaLoaded(px: number, pz: number): Promise<void> {
    const cx = Math.floor(px / this.chunkSize);
    const cz = Math.floor(pz / this.chunkSize);
    this.lastCenterCx = cx;
    this.lastCenterCz = cz;
    const mobile = isMobileViewport();
    const tasks: Promise<void>[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (mobile && Math.abs(dx) + Math.abs(dz) > 1) continue;
        const key = `${cx + dx}_${cz + dz}`;
        if (this.validChunks.has(key) && !this.activeChunks.has(key)) {
          tasks.push(this.loadChunk(cx + dx, cz + dz));
        }
      }
    }
    await Promise.all(tasks);
  }

  private async updateChunksAround(centerCx: number, centerCz: number): Promise<void> {
    const mobile = isMobileViewport();
    for (const [key, ch] of this.activeChunks.entries()) {
      const far = mobile
        ? Math.abs(ch.cx - centerCx) + Math.abs(ch.cz - centerCz) > 2
        : Math.abs(ch.cx - centerCx) > 2 || Math.abs(ch.cz - centerCz) > 2;
      if (far) {
        this.unloadChunk(key, ch);
      }
    }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (mobile && Math.abs(dx) + Math.abs(dz) > 1) continue;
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
        if (
          m.geometry &&
          m.geometry !== this.trees.spruceGeo &&
          m.geometry !== this.trees.birchTrunkGeo &&
          m.geometry !== this.trees.birchCrownGeo
        ) {
          m.geometry.dispose();
        }
      }
    });
    for (const b of ch.colliders) this.world.removeBody(b);
    if (this.lodInst) {
      for (const idx of ch.lodIndices) this.lodInst.setMatrixAt(idx, this.lodBaseMatrices[idx]);
      this.lodInst.instanceMatrix.needsUpdate = true;
    }
    this.activeChunks.delete(key);
  }

  private async loadChunk(cx: number, cz: number): Promise<void> {
    const key = `${cx}_${cz}`;
    if (this.activeChunks.has(key) || this.loadingKeys.has(key)) return;
    this.loadingKeys.add(key);

    try {
      const data = (await fetchWithRetry(assetUrl(`data/world/chunks/c_${cx}_${cz}.json`), {
        responseType: 'json',
        retries: 4,
        timeoutMs: 15000,
      })) as ChunkData;
      const cg = new THREE.Group();
      cg.name = `chunk_${key}`;
      const roadMeshes: THREE.Object3D[] = [];
      const colliders: CANNON.Body[] = [];

      // 1. Roads (strict hierarchy elevation layering: arterial > tertiary > local > tracks -> ZERO seam overlaps!)
      const arterialRoadGeos: THREE.BufferGeometry[] = [];
      const localRoadGeos: THREE.BufferGeometry[] = [];
      const trackRoadGeos: THREE.BufferGeometry[] = [];
      const footwayGeos: THREE.BufferGeometry[] = [];
      const curbGeos: THREE.BufferGeometry[] = [];
      const snowbankGeos: THREE.BufferGeometry[] = [];

      // Build chunk clip bounds & global road list (deduplicates overlapping chunk-border sidewalks/curbs/snowbanks!)
      const clipBounds = {
        x0: cx * this.chunkSize,
        x1: (cx + 1) * this.chunkSize,
        z0: cz * this.chunkSize,
        z1: (cz + 1) * this.chunkSize,
      };
      const allCheckRoads: Array<{ k: string; w: number; p: [number, number][] }> = [...data.r];
      if (this.lodData?.r) {
        const pad = 35;
        for (const lr of this.lodData.r) {
          if (lr.p.some(([px, pz]) => px >= clipBounds.x0 - pad && px <= clipBounds.x1 + pad && pz >= clipBounds.z0 - pad && pz <= clipBounds.z1 + pad)) {
            allCheckRoads.push({ k: lr.k, w: lr.k === 'primary' ? 9.0 : lr.k === 'secondary' ? 7.8 : lr.k === 'tertiary' ? 6.8 : 5.2, p: lr.p });
          }
        }
      }

      for (const r of data.r) {
        if (r.k === 'footway' || r.k === 'path') {
          if (r.k === 'footway') {
            const fg = this.terrain.buildRoadRibbonGeometry(r, 1.0, 0.055);
            if (fg) {
              fg.deleteAttribute('aEndFade');
              const ones = new Float32Array(fg.attributes.position.count).fill(1.0);
              fg.setAttribute('aSideFade', new THREE.Float32BufferAttribute(ones, 1));
              footwayGeos.push(fg);
            }
          }
          continue;
        }
        const isArterial = r.k === 'primary' || r.k === 'secondary';
        const isTertiary = r.k === 'tertiary';
        const isLocal = r.k === 'unclassified' || r.k === 'residential';
        const isMain = isArterial || isTertiary || isLocal;
        const wm = isMain ? 1.2 : 1.05;
        const yOff = isArterial ? 0.084 : isTertiary ? 0.076 : isLocal ? 0.070 : 0.055;
        const featherEnds = isLocal;
        const geo = this.terrain.buildRoadRibbonGeometry(r, wm, yOff, featherEnds);
        if (geo) {
          if (isArterial) arterialRoadGeos.push(geo);
          else if (isTertiary || isLocal) localRoadGeos.push(geo);
          else trackRoadGeos.push(geo);
        }
        if (['primary', 'secondary', 'tertiary'].includes(r.k)) {
          const swg = this.terrain.buildSidewalkStripsGeometry(r, wm, allCheckRoads, clipBounds);
          if (swg) footwayGeos.push(swg);
          if (window.innerWidth >= 768) {
            const cgCurb = this.terrain.buildRoadCurbsGeometry(r, wm, allCheckRoads, clipBounds);
            if (cgCurb) curbGeos.push(cgCurb);
          }
          const sb = this.terrain.buildRoadSnowbanksGeometry(r, wm + 0.58, allCheckRoads, clipBounds);
          if (sb) snowbankGeos.push(sb);
        }
      }

      if (arterialRoadGeos.length > 0) {
        const merged = mergeGeometries(arterialRoadGeos, false);
        arterialRoadGeos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, this.terrain.roadMats.asphaltRoad);
          m.receiveShadow = true;
          m.renderOrder = 2;
          cg.add(m);
          roadMeshes.push(m);
        }
      }
      if (localRoadGeos.length > 0) {
        const merged = mergeGeometries(localRoadGeos, false);
        localRoadGeos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, this.terrain.roadMats.asphaltRoad);
          m.receiveShadow = true;
          m.renderOrder = 1;
          cg.add(m);
          roadMeshes.push(m);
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
          roadMeshes.push(m);
        }
      }
      if (footwayGeos.length > 0) {
        const merged = mergeGeometries(footwayGeos, false);
        footwayGeos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, this.terrain.roadMats.sidewalk);
          m.receiveShadow = true;
          cg.add(m);
          roadMeshes.push(m);
        }
      }
      if (curbGeos.length > 0) {
        const merged = mergeGeometries(curbGeos, false);
        curbGeos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, this.terrain.roadMats.curbConcrete);
          m.receiveShadow = true;
          m.castShadow = false;
          cg.add(m);
          roadMeshes.push(m);
        }
      }
      if (snowbankGeos.length > 0) {
        const merged = mergeGeometries(snowbankGeos, false);
        snowbankGeos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, this.terrain.roadMats.curbSnow);
          m.receiveShadow = true;
          m.castShadow = false;
          cg.add(m);
          roadMeshes.push(m);
        }
      }
      const apronGeo = this.terrain.buildIntersectionApronsGeometry(data.r, allCheckRoads, clipBounds);
      if (apronGeo) {
        const am = new THREE.Mesh(apronGeo, this.terrain.roadMats.asphaltRoad);
        am.receiveShadow = true;
        am.renderOrder = 3;
        cg.add(am);
        roadMeshes.push(am);
      }

      // 2. Water / River Iset
      for (const w of data.w) {
        const wm = this.terrain.buildWaterMesh(w);
        if (wm) { cg.add(wm); roadMeshes.push(wm); }
      }

      // 3. Real OSM Parking lots, parks, pitches
      for (const l of data.l) {
        const lm = this.terrain.buildLanduseMesh(l);
        if (lm) { cg.add(lm); roadMeshes.push(lm); }
      }

      // 4. Railway tracks
      for (const rw of data.rw) this.buildRailwayTrack(rw.p, cg);

      // 5. Buildings + 3D Architectural Trim (stone plinth, cornice, chimneys, balconies!)
      const wallBuckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
      const roofBuckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
      const plinthGeos: THREE.BufferGeometry[] = [];
      const corniceGeos: THREE.BufferGeometry[] = [];
      const balconyGeos: THREE.BufferGeometry[] = [];
      const chimneyGeos: THREE.BufferGeometry[] = [];
      const porchGeos: THREE.BufferGeometry[] = [];
      const darkTrimGeos: THREE.BufferGeometry[] = [];
      const gableWoodGeos: THREE.BufferGeometry[] = [];
      const sidingTrimGeos: THREE.BufferGeometry[] = [];
      const glassTrimGeos: THREE.BufferGeometry[] = [];
      const icicleMats: THREE.Matrix4[] = [];
      const dishMats: THREE.Matrix4[] = [];
      const chimneys: Array<[number, number, number]> = [];
      const aoPos: number[] = [];
      const aoUv: number[] = [];
      const fenceWoodMatrices: THREE.Matrix4[] = [];
      const fenceMetalMatrices: THREE.Matrix4[] = [];
      const fenceSnowMatrices: THREE.Matrix4[] = [];
      const gasPipeMatrices: THREE.Matrix4[] = [];
      const dummy = new THREE.Object3D();

      for (const b of data.b) {
        if (SKIP_OSM_IDS.has(b.id)) continue;
        this.appendBuildingToBuckets(
          b,
          wallBuckets,
          roofBuckets,
          plinthGeos,
          corniceGeos,
          balconyGeos,
          chimneyGeos,
          porchGeos,
          darkTrimGeos,
          gableWoodGeos,
          sidingTrimGeos,
          glassTrimGeos,
          icicleMats,
          dishMats,
          chimneys,
          aoPos,
          aoUv,
          colliders,
          fenceWoodMatrices,
          fenceMetalMatrices,
          fenceSnowMatrices,
          gasPipeMatrices,
          dummy
        );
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
      const isLowChunk = window.innerWidth < 768;
      for (const [mat, geos] of roofBuckets.entries()) {
        const merged = mergeGeometries(geos, false);
        geos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, mat);
          m.castShadow = !isLowChunk;
          m.receiveShadow = true;
          cg.add(m);
        }
      }
      const addTrimBucket = (geos: THREE.BufferGeometry[], mat: THREE.Material) => {
        if (geos.length === 0) return;
        const merged = mergeGeometries(geos, false);
        geos.forEach((g) => g.dispose());
        if (merged) {
          const m = new THREE.Mesh(merged, mat);
          m.receiveShadow = true;
          m.castShadow = false;
          cg.add(m);
        }
      };
      if (!isLowChunk) {
        addTrimBucket(plinthGeos, this.plinthMat);
        addTrimBucket(balconyGeos, this.balconyMat);
      } else {
        plinthGeos.forEach((g) => g.dispose());
        balconyGeos.forEach((g) => g.dispose());
      }
      addTrimBucket(corniceGeos, this.corniceMat);
      addTrimBucket(chimneyGeos, this.chimneyMat);
      addTrimBucket(porchGeos, this.porchMat);
      addTrimBucket(gableWoodGeos, this.fenceWoodMat);
      if (!isLowChunk) {
        addTrimBucket(sidingTrimGeos, this.sidingTrimMat);
        addTrimBucket(darkTrimGeos, this.darkIronMat);
        addTrimBucket(glassTrimGeos, this.glassTrimMat);
      } else {
        addTrimBucket(sidingTrimGeos, this.corniceMat);
        darkTrimGeos.forEach((g) => g.dispose());
        glassTrimGeos.forEach((g) => g.dispose());
      }

      if (aoPos.length > 0) {
        const aoGeo = new THREE.BufferGeometry();
        aoGeo.setAttribute('position', new THREE.Float32BufferAttribute(aoPos, 3));
        aoGeo.setAttribute('uv', new THREE.Float32BufferAttribute(aoUv, 2));
        aoGeo.computeVertexNormals();
        const aoMesh = new THREE.Mesh(aoGeo, this.buildingAoMat);
        aoMesh.renderOrder = 1;
        cg.add(aoMesh);
      }

      // 6. Authentic varied village fences (weathered plank wood + slate metal + snow top rail!)
      const fGeo = new THREE.BoxGeometry(1, 1.45, 0.14);
      if (fenceWoodMatrices.length > 0) {
        const fw = new THREE.InstancedMesh(fGeo, this.fenceWoodMat, fenceWoodMatrices.length);
        for (let i = 0; i < fenceWoodMatrices.length; i++) fw.setMatrixAt(i, fenceWoodMatrices[i]);
        fw.instanceMatrix.needsUpdate = true;
        fw.receiveShadow = true;
        cg.add(fw);
      }
      if (fenceMetalMatrices.length > 0) {
        const fm = new THREE.InstancedMesh(fGeo, this.fenceMetalMat, fenceMetalMatrices.length);
        for (let i = 0; i < fenceMetalMatrices.length; i++) fm.setMatrixAt(i, fenceMetalMatrices[i]);
        fm.instanceMatrix.needsUpdate = true;
        fm.receiveShadow = true;
        cg.add(fm);
      }
      if (fenceSnowMatrices.length > 0) {
        const fs = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.12, 0.2), this.fenceSnowMat, fenceSnowMatrices.length);
        for (let i = 0; i < fenceSnowMatrices.length; i++) fs.setMatrixAt(i, fenceSnowMatrices[i]);
        fs.instanceMatrix.needsUpdate = true;
        cg.add(fs);
      }
      // Desktop micro-details: translucent icicles along roof eaves & Russian satellite dishes (Триколор)
      if (window.innerWidth >= 768) {
        if (icicleMats.length > 0) {
          const icGeo = new THREE.ConeGeometry(0.06, 0.48, 5);
          icGeo.rotateX(Math.PI);
          const ic = new THREE.InstancedMesh(icGeo, this.icicleMat, icicleMats.length);
          for (let i = 0; i < icicleMats.length; i++) ic.setMatrixAt(i, icicleMats[i]);
          ic.instanceMatrix.needsUpdate = true;
          cg.add(ic);
        }
        if (dishMats.length > 0) {
          const dsGeo = new THREE.CylinderGeometry(0.32, 0.08, 0.14, 10);
          dsGeo.rotateX(Math.PI * 0.5);
          const ds = new THREE.InstancedMesh(dsGeo, this.dishMat, dishMats.length);
          for (let i = 0; i < dishMats.length; i++) ds.setMatrixAt(i, dishMats[i]);
          ds.instanceMatrix.needsUpdate = true;
          cg.add(ds);
        }
        if (gasPipeMatrices.length > 0) {
          const gpGeo = new THREE.CylinderGeometry(0.045, 0.045, 1.0, 6);
          gpGeo.rotateZ(Math.PI * 0.5);
          const gp = new THREE.InstancedMesh(gpGeo, this.gasPipeMat, gasPipeMatrices.length);
          for (let i = 0; i < gasPipeMatrices.length; i++) gp.setMatrixAt(i, gasPipeMatrices[i]);
          gp.instanceMatrix.needsUpdate = true;
          cg.add(gp);
        }
      }

      // 7. Alternating glowing Russian streetlamps, overhead utility poles/wires (deduplicated per chunk!), benches, bins & crosswalks
      this.addChunkStreetLamps(data.r, cg, cx, cz, roadMeshes);
      this.addChunkPowerLines(data.r, cg, cx, cz);
      this.addChunkSidewalkFurniture(data.r, cg);
      this.addChunkCrosswalks(data.r, cg, allCheckRoads, clipBounds);

      // 8. Real OSM bus stop pavilions
      for (const p of data.p) {
        if (p.k === 'bus_stop') this.addBusStop(p.x, p.z, cg);
      }

      // 9. Dense trees in real OSM wood/scrub groves + yard/street greenery + desktop shrubs/snowdrifts!
      const placements = this.generateTreesForChunk(cx, cz, data);
      if (placements.length > 0) cg.add(this.trees.buildInstancedBatch(placements));
      if (!isLowChunk) this.addChunkShrubsAndDrifts(cx, cz, data, cg);

      // 10. Parked winter cars inside real parking lots & along streets
      this.addChunkParkedCars(cx, cz, data.r, data.l, cg);

      // Hide LOD2 boxes for loaded chunk
      const lodIndices = this.chunkToLodIndices.get(key) ?? [];
      if (this.lodInst && lodIndices.length > 0) {
        for (const idx of lodIndices) this.lodInst.setMatrixAt(idx, this.zeroMatrix);
        this.lodInst.instanceMatrix.needsUpdate = true;
      }

      this.root.add(cg);
      this.activeChunks.set(key, { key, cx, cz, group: cg, roadMeshes, colliders, lodIndices, chimneys });
    } finally {
      this.loadingKeys.delete(key);
    }
  }

  private pushBox(arr: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, rotY = 0): void {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    if (rotY !== 0) g.rotateY(rotY);
    g.translate(x, y, z);
    arr.push(g.index ? g.toNonIndexed() : g);
    if (g.index) g.dispose();
  }

  /** True polygon-conforming 3D sloped mansard perimeter roof (zero overhang on L/C/bent buildings!) */
  private buildPolygonMansardRoof(
    ring: [number, number][],
    cx: number,
    cz: number,
    roofY: number,
    mansardH: number
  ): THREE.BufferGeometry | null {
    const n = ring.length;
    if (n < 3) return null;
    // Ensure consistent outward normals relative to signed area
    const signedArea = (() => {
      let s = 0;
      for (let i = 0; i < n; i++) {
        const a = ring[i], b = ring[(i + 1) % n];
        s += a[0] * b[1] - b[0] * a[1];
      }
      return s;
    })();
    const sign = signedArea >= 0 ? 1 : -1;
    const edgeDirs: Array<[number, number, number]> = [];
    const edgeNorms: Array<[number, number]> = [];
    let minEdgeLen = Infinity;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.25) return null;
      if (len < minEdgeLen) minEdgeLen = len;
      edgeDirs.push([dx / len, dz / len, len]);
      // Outward unit normal in (x, z)
      edgeNorms.push([(dz / len) * sign, (-dx / len) * sign]);
    }
    const insetDist = Math.min(1.9, minEdgeLen * 0.26);
    if (insetDist < 0.55) return null;

    const outerRing: [number, number][] = [];
    const innerRing: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const nPrev = edgeNorms[(i - 1 + n) % n];
      const nNext = edgeNorms[i];
      let mx = nPrev[0] + nNext[0];
      let mz = nPrev[1] + nNext[1];
      const mLen = Math.hypot(mx, mz);
      if (mLen < 0.05) {
        mx = nNext[0]; mz = nNext[1];
      } else {
        mx /= mLen; mz /= mLen;
      }
      const dot = Math.max(0.45, nPrev[0] * mx + nPrev[1] * mz);
      const scale = Math.min(1.65, 1.0 / dot);
      outerRing.push([ring[i][0] + mx * 0.26 * scale, ring[i][1] + mz * 0.26 * scale]);
      innerRing.push([ring[i][0] - mx * insetDist * scale, ring[i][1] - mz * insetDist * scale]);
    }

    // Validate innerRing is strictly non-self-intersecting and preserves edge orientations
    for (let i = 0; i < n; i++) {
      const a = innerRing[i], b = innerRing[(i + 1) % n];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const l = Math.hypot(dx, dz);
      if (l < 0.15) return null;
      const dirDot = (dx / l) * edgeDirs[i][0] + (dz / l) * edgeDirs[i][1];
      if (dirDot <= 0.25) return null;
    }
    const outerArea = polyArea2D(ring);
    const innerArea = polyArea2D(innerRing);
    if (innerArea <= outerArea * 0.18 || innerArea >= outerArea * 0.96) return null;

    const rP: number[] = [];
    const rU: number[] = [];
    const upDir: [number, number, number] = [0, 1, 0];
    const yOuter = roofY - 0.08;
    const yInner = roofY + mansardH;
    const slopeLenUv = Math.hypot(insetDist + 0.26, mansardH + 0.08) / 2.6;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const eUv = edgeDirs[i][2] / 3.0;
      const o0: [number, number, number] = [outerRing[i][0], yOuter, outerRing[i][1]];
      const o1: [number, number, number] = [outerRing[j][0], yOuter, outerRing[j][1]];
      const i1: [number, number, number] = [innerRing[j][0], yInner, innerRing[j][1]];
      const i0: [number, number, number] = [innerRing[i][0], yInner, innerRing[i][1]];
      this.pushRoofTri(rP, rU, o0, o1, i1, [0, 0], [eUv, 0], [eUv, slopeLenUv], upDir);
      this.pushRoofTri(rP, rU, o0, i1, i0, [0, 0], [eUv, slopeLenUv], [0, slopeLenUv], upDir);
    }
    const slopeGeo = new THREE.BufferGeometry();
    slopeGeo.setAttribute('position', new THREE.Float32BufferAttribute(rP, 3));
    slopeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rU, 2));
    slopeGeo.computeVertexNormals();

    // Snow-blanketed inner flat cap at y = roofY + mansardH
    const localIn = ensureCCW2D(innerRing.map(([x, z]) => [x - cx, -(z - cz)] as [number, number]));
    const sh = new THREE.Shape();
    sh.moveTo(localIn[0][0], localIn[0][1]);
    for (let i = 1; i < localIn.length; i++) sh.lineTo(localIn[i][0], localIn[i][1]);
    sh.closePath();
    const rawCap = new THREE.ShapeGeometry(sh);
    rawCap.rotateX(-Math.PI / 2);
    rawCap.translate(cx, yInner, cz);
    const capGeo = rawCap.index ? rawCap.toNonIndexed() : rawCap;
    if (capGeo !== rawCap) rawCap.dispose();
    capGeo.computeVertexNormals();

    const merged = mergeGeometries([slopeGeo, capGeo], false);
    slopeGeo.dispose();
    capGeo.dispose();
    return merged;
  }

  private pushRoofTri(
    arrP: number[],
    arrU: number[],
    a: [number, number, number],
    bPt: [number, number, number],
    cPt: [number, number, number],
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    outDir: [number, number, number]
  ): void {
    const e1x = bPt[0] - a[0], e1y = bPt[1] - a[1], e1z = bPt[2] - a[2];
    const e2x = cPt[0] - a[0], e2y = cPt[1] - a[1], e2z = cPt[2] - a[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * outDir[0] + ny * outDir[1] + nz * outDir[2] >= 0) {
      arrP.push(...a, ...bPt, ...cPt);
      arrU.push(...ua, ...ub, ...uc);
    } else {
      arrP.push(...a, ...cPt, ...bPt);
      arrU.push(...ua, ...uc, ...ub);
    }
  }

  private appendBuildingToBuckets(
    b: BuildingRec,
    wallBuckets: Map<THREE.Material, THREE.BufferGeometry[]>,
    roofBuckets: Map<THREE.Material, THREE.BufferGeometry[]>,
    plinthGeos: THREE.BufferGeometry[],
    corniceGeos: THREE.BufferGeometry[],
    balconyGeos: THREE.BufferGeometry[],
    chimneyGeos: THREE.BufferGeometry[],
    porchGeos: THREE.BufferGeometry[],
    darkTrimGeos: THREE.BufferGeometry[],
    gableWoodGeos: THREE.BufferGeometry[],
    sidingTrimGeos: THREE.BufferGeometry[],
    glassTrimGeos: THREE.BufferGeometry[],
    icicleMats: THREE.Matrix4[],
    dishMats: THREE.Matrix4[],
    chimneys: Array<[number, number, number]>,
    aoPos: number[],
    aoUv: number[],
    colliders: CANNON.Body[],
    fenceWoodMatrices: THREE.Matrix4[],
    fenceMetalMatrices: THREE.Matrix4[],
    fenceSnowMatrices: THREE.Matrix4[],
    gasPipeMatrices: THREE.Matrix4[],
    dummy: THREE.Object3D
  ): void {
    const sset = this.surfaces.pickForBuilding(b.id, b.s);
    const isLowChunk = window.innerWidth < 768;
    let cx = 0, cz = 0, minY = Infinity, maxY = -Infinity;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of b.p) {
      cx += x; cz += z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      const hy = this.terrain.heightmap.getHeight(x, z);
      if (hy < minY) minY = hy; if (hy > maxY) maxY = hy;
    }
    cx /= b.p.length;
    cz /= b.p.length;
    const baseY = minY - 1.0;
    const wallH = b.h + (maxY - minY) + 1.0;
    const roofY = baseY + wallH;
    const plinthTopY = maxY + 0.44;
    const aboveH = Math.max(2.6, roofY - plinthTopY);

    const ring = ensureCCW2D(b.p.map(([x, z]) => [x, -z] as [number, number])).map(([x, nz]) => [x, -nz] as [number, number]);
    const wPos: number[] = [];
    const wNorm: number[] = [];
    const wUv: number[] = [];
    const wFrac: number[] = [];
    const tileW = b.s === 'house' ? 7.6 : b.s === 'gar' ? 6.0 : 10.6;
    const tileH = b.s === 'apt' ? Math.max(8, b.h * 0.92) : b.s === 'gar' ? 3.5 : Math.max(4.8, aboveH);
    const isOneStoryHouse = b.s === 'house' && b.h < 4.4;
    const vTop = isOneStoryHouse ? 1.0 : Math.max(1, Math.round(aboveH / tileH));
    const vPlinth = isOneStoryHouse ? 0.50 : 0.0;
    const vBot = vPlinth - ((plinthTopY - baseY) / aboveH) * (vTop - vPlinth);
    const fBot = -((plinthTopY - baseY) / aboveH);
    const fTop = 1.0;
    const plinthH = Math.max(0.75, (maxY - minY) + 0.52);
    const plinthCenterY = plinthTopY - plinthH * 0.5;
    let bestPorchLen = 0;
    let bestPorch: { x: number; z: number; nx: number; nz: number; yaw: number; len: number } | null = null;
    const balcMode = Math.abs(b.id * 13 + 7) % 3; // 0: open iron, 1: enclosed glazed Soviet, 2: solid parapet
    const isWoodWall = sset.family === 'log' || sset.family === 'wood' || sset.family === 'wood_shuttered';
    const isBrickWall = sset.family === 'brick' || sset.family === 'silicate_brick' || sset.family === 'cottage_block';
    const gableBucket = isWoodWall ? gableWoodGeos : isBrickWall ? chimneyGeos : sidingTrimGeos;
    const addRoofBucket = (g: THREE.BufferGeometry) => {
      let rArr = roofBuckets.get(sset.roof);
      if (!rArr) { rArr = []; roofBuckets.set(sset.roof, rArr); }
      rArr.push(g);
    };

    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const c = ring[(i + 1) % ring.length];
      const dx = c[0] - a[0];
      const dz = c[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.2) continue;
      let nx = dz / len;
      let nz = -dx / len;
      const mx = (a[0] + c[0]) * 0.5;
      const mz = (a[1] + c[1]) * 0.5;
      if ((mx + nx - cx) ** 2 + (mz + nz - cz) ** 2 < (mx - cx) ** 2 + (mz - cz) ** 2) {
        nx = -nx; nz = -nz;
      }
      const u1 = Math.max(1, Math.round(len / tileW));
      const y0 = baseY;
      const y1 = roofY;
      wPos.push(
        a[0], y0, a[1], c[0], y0, c[1], c[0], y1, c[1],
        a[0], y0, a[1], c[0], y1, c[1], a[0], y1, a[1]
      );
      for (let k = 0; k < 6; k++) wNorm.push(nx, 0, nz);
      wUv.push(0, vBot, u1, vBot, u1, vTop, 0, vBot, u1, vTop, 0, vTop);
      wFrac.push(fBot, fBot, fTop, fBot, fTop, fTop);

      // 3D Stone plinth & weathered roof eaves (skip house eaves on mobile for +FPS!)
      const edgeYaw = Math.atan2(dx, dz);
      if (len >= 3.0) {
        this.pushBox(plinthGeos, mx + nx * 0.08, plinthCenterY, mz + nz * 0.08, 0.22, plinthH, len + 0.14, edgeYaw);
        if (b.s !== 'gar' && !(isLowChunk && b.s === 'house')) {
          this.pushBox(corniceGeos, mx + nx * 0.16, roofY - 0.12, mz + nz * 0.16, 0.38, 0.24, len + 0.24, edgeYaw);
        }
      }
      // Real 3D projecting window sills & lintels (merged into corniceGeos -> 0 extra draw calls!)
      if (!isLowChunk && (b.s === 'pub' || b.s === 'apt') && sset.winCols > 0 && vTop === 1 && len >= 6.0) {
        const totalCols = u1 * sset.winCols;
        const cellW = len / totalCols;
        const sillW = Math.min(1.65, cellW * 0.56);
        for (const sf of sset.winSillFracs) {
          const wy = plinthTopY + aboveH * sf;
          if (b.id === 135308704 && wy < 4.5) continue;
          for (let ci = 0; ci < totalCols; ci++) {
            const t = (ci + 0.5) / totalCols;
            this.pushBox(corniceGeos, a[0] + dx * t + nx * 0.09, wy, a[1] + dz * t + nz * 0.09, 0.18, 0.09, sillW, edgeYaw);
          }
        }
        for (const hf of sset.winHeadFracs) {
          const wy = plinthTopY + aboveH * hf;
          if (b.id === 135308704 && wy < 4.5) continue;
          for (let ci = 0; ci < totalCols; ci++) {
            const t = (ci + 0.5) / totalCols;
            this.pushBox(corniceGeos, a[0] + dx * t + nx * 0.07, wy, a[1] + dz * t + nz * 0.07, 0.14, 0.11, sillW + 0.14, edgeYaw);
          }
        }
      }
      // 3D Stringcourse belt strictly honoring exact facade beltFrac (NEVER crosses windows or shopfronts!)
      if ((b.s === 'pub' || b.s === 'apt') && b.h >= 5.5 && len >= 4.0) {
        const pilH = Math.max(2.0, roofY - plinthTopY);
        if (sset.beltFrac !== null && (b.l >= 2 || b.s === 'pub')) {
          const beltY = plinthTopY + aboveH * sset.beltFrac;
          this.pushBox(corniceGeos, mx + nx * 0.08, beltY, mz + nz * 0.08, 0.15, 0.16, len + 0.12, edgeYaw);
        }
        if (!isLowChunk && len >= 6.0 && sset.family !== 'retail' && !SIGN_LANDMARK_IDS.has(b.id)) {
          // Corner & intermediate bay pilasters for crisp 3D raking sunlight relief (skipped on retail sign walls!)
          this.pushBox(sidingTrimGeos, c[0] + nx * 0.04, plinthTopY + pilH * 0.5, c[1] + nz * 0.04, 0.10, pilH, 0.22, edgeYaw);
          if (len >= 16.0) {
            const bayCount = Math.min(3, Math.floor(len / 9.5));
            for (let pi = 1; pi <= bayCount; pi++) {
              const t = pi / (bayCount + 1);
              this.pushBox(
                sidingTrimGeos,
                a[0] + dx * t + nx * 0.04,
                plinthTopY + pilH * 0.5,
                a[1] + dz * t + nz * 0.04,
                0.09,
                pilH,
                0.20,
                edgeYaw
              );
            }
          }
        }
      }

      // Soft horizontal ground-contact AO skirt (1m wide)
      const aoW = 1.15;
      const axOut = a[0] + nx * aoW, azOut = a[1] + nz * aoW;
      const cxOut = c[0] + nx * aoW, czOut = c[1] + nz * aoW;
      const ya = this.terrain.heightmap.getHeight(a[0], a[1]) + 0.048;
      const yc = this.terrain.heightmap.getHeight(c[0], c[1]) + 0.048;
      const yao = this.terrain.heightmap.getHeight(axOut, azOut) + 0.045;
      const yco = this.terrain.heightmap.getHeight(cxOut, czOut) + 0.045;
      aoPos.push(
        a[0], ya, a[1], c[0], yc, c[1], cxOut, yco, czOut,
        a[0], ya, a[1], cxOut, yco, czOut, axOut, yao, azOut
      );
      aoUv.push(0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0);

      // Track longest front-facing wall for 3D entrance porch / veranda (крыльцо / веранда)
      if ((b.s === 'house' || b.s === 'apt') && len >= 6.0 && len > bestPorchLen) {
        bestPorchLen = len;
        bestPorch = { x: mx, z: mz, nx, nz, yaw: edgeYaw, len };
      }

      // 3 Varied 3D Balcony Styles on multi-story apartment & 3+ story public buildings!
      if ((b.s === 'apt' || (b.s === 'pub' && b.l >= 3)) && b.l >= 2 && len >= 8.5 && (!isLowChunk || i % 2 === 0)) {
        const bCount = Math.min(4, Math.floor(len / 5.4));
        const sinE = Math.sin(edgeYaw), cosE = Math.cos(edgeYaw);
        for (let bi = 0; bi < bCount; bi++) {
          const t = (bi + 0.5) / bCount;
          const bx = a[0] + dx * t + nx * 0.58;
          const bz = a[1] + dz * t + nz * 0.58;
          for (let fl = 1; fl < Math.min(b.l, 5); fl++) {
            const by = maxY + fl * 2.95 + 0.2;
            if (by >= roofY - 1.0) continue;
            if (balcMode === 1 && !isLowChunk) {
              // Variant B: Iconic Russian enclosed white/gray glazed balcony (остеклённый балкон)
              this.pushBox(balconyGeos, bx, by - 0.08, bz, 1.12, 0.92, 2.85, edgeYaw);
              this.pushBox(glassTrimGeos, bx + nx * 0.04, by + 0.88, bz + nz * 0.04, 0.98, 1.04, 2.72, edgeYaw);
              this.pushBox(corniceGeos, bx + nx * 0.06, by + 1.44, bz + nz * 0.06, 1.22, 0.14, 2.96, edgeYaw);
              for (const ms of [-0.9, 0, 0.9]) {
                this.pushBox(corniceGeos, bx + nx * 0.50 + sinE * ms, by + 0.88, bz + nz * 0.50 + cosE * ms, 0.08, 1.04, 0.09, edgeYaw);
              }
            } else if (balcMode === 2) {
              // Variant C: Solid brick/plaster parapet balcony with thick coping
              this.pushBox(balconyGeos, bx, by - 0.04, bz, 1.16, 1.02, 2.95, edgeYaw);
              this.pushBox(corniceGeos, bx + nx * 0.04, by + 0.51, bz + nz * 0.04, 1.24, 0.12, 3.04, edgeYaw);
            } else {
              // Variant A: Open wrought-iron railing balcony + snow cap
              this.pushBox(balconyGeos, bx, by - 0.08, bz, 1.08, 0.88, 2.85, edgeYaw);
              this.pushBox(darkTrimGeos, bx, by + 0.44, bz, 1.02, 0.14, 2.85, edgeYaw);
              for (const endS of [-1.34, 1.34]) {
                this.pushBox(
                  darkTrimGeos,
                  bx + nx * 0.48 + sinE * endS,
                  by + 0.02,
                  bz + nz * 0.48 + cosE * endS,
                  0.08,
                  0.95,
                  0.08,
                  edgeYaw
                );
              }
              this.pushBox(corniceGeos, bx + nx * 0.42, by + 0.53, bz + nz * 0.42, 0.24, 0.08, 2.88, edgeYaw);
            }
          }
        }
      }
    }

    // 3D Entrance Porch: Enclosed Ural Veranda (веранда / сени) OR Pitched Gable Awning OR Flat Canopy!
    if (bestPorch) {
      const pyBase = this.terrain.heightmap.getHeight(bestPorch.x + bestPorch.nx * 0.9, bestPorch.z + bestPorch.nz * 0.9);
      const wantVeranda = b.s === 'house' && !isLowChunk && bestPorch.len >= 6.5 && (HERO_VERANDA_IDS.has(b.id) || (Math.abs(b.id * 11) % 100 < 44));
      const sinE = Math.sin(bestPorch.yaw), cosE = Math.cos(bestPorch.yaw);
      if (wantVeranda) {
        const vw = Math.min(bestPorch.len * 0.50, 3.2 + (Math.abs(b.id) % 3) * 0.45);
        const vd = 1.85 + (Math.abs(b.id) % 2) * 0.40;
        const vh = 2.62;
        const vx = bestPorch.x + bestPorch.nx * (vd * 0.5 - 0.05);
        const vz = bestPorch.z + bestPorch.nz * (vd * 0.5 - 0.05);
        // Grounded base plinth + enclosed veranda body + panoramic glazed window band + step + shed roof!
        this.pushBox(plinthGeos, vx, pyBase + 0.16, vz, vd + 0.1, 0.42, vw + 0.1, bestPorch.yaw);
        this.pushBox(isWoodWall ? gableWoodGeos : sidingTrimGeos, vx, pyBase + 0.34 + vh * 0.5, vz, vd, vh, vw, bestPorch.yaw);
        // Front panoramic glass window + crisp cross mullions
        const wx = vx + bestPorch.nx * (vd * 0.5 + 0.02);
        const wz = vz + bestPorch.nz * (vd * 0.5 + 0.02);
        this.pushBox(corniceGeos, wx, pyBase + 1.62, wz, 0.08, 1.18, vw * 0.66, bestPorch.yaw);
        this.pushBox(glassTrimGeos, wx + bestPorch.nx * 0.03, pyBase + 1.62, wz + bestPorch.nz * 0.03, 0.06, 1.02, vw * 0.60, bestPorch.yaw);
        for (const ms of [-vw * 0.10, vw * 0.10]) {
          this.pushBox(corniceGeos, wx + bestPorch.nx * 0.06 + sinE * ms, pyBase + 1.62, wz + bestPorch.nz * 0.06 + cosE * ms, 0.04, 1.06, 0.07, bestPorch.yaw);
        }
        // Entry step on side edge
        this.pushBox(porchGeos, vx + bestPorch.nx * (vd * 0.5 + 0.42), pyBase + 0.15, vz + bestPorch.nz * (vd * 0.5 + 0.42), 0.78, 0.30, 1.35, bestPorch.yaw);
        // Sloped shed roof over veranda merged into building's roof material bucket!
        const vrP: number[] = [], vrU: number[] = [];
        const vOff = (sN: number, sE: number, y: number): [number, number, number] => [
          bestPorch!.x + bestPorch!.nx * sN + sinE * sE,
          pyBase + y,
          bestPorch!.z + bestPorch!.nz * sN + cosE * sE,
        ];
        const hwV = vw * 0.5 + 0.24;
        const rA = vOff(-0.08, -hwV, vh + 0.48), rB = vOff(-0.08, hwV, vh + 0.48);
        const rC = vOff(vd + 0.28, hwV, vh - 0.02), rD = vOff(vd + 0.28, -hwV, vh - 0.02);
        this.pushRoofTri(vrP, vrU, rA, rB, rC, [0, 0], [vw / 2.2, 0], [vw / 2.2, 1], [0, 1, 0]);
        this.pushRoofTri(vrP, vrU, rA, rC, rD, [0, 0], [vw / 2.2, 1], [0, 1], [0, 1, 0]);
        const vrg = new THREE.BufferGeometry();
        vrg.setAttribute('position', new THREE.Float32BufferAttribute(vrP, 3));
        vrg.setAttribute('uv', new THREE.Float32BufferAttribute(vrU, 2));
        vrg.computeVertexNormals();
        addRoofBucket(vrg);
      } else {
        const pw = b.s === 'apt' ? 3.0 : 2.15;
        const pd = b.s === 'apt' ? 1.55 : 1.32;
        const px = bestPorch.x + bestPorch.nx * (pd * 0.5 + 0.05);
        const pz = bestPorch.z + bestPorch.nz * (pd * 0.5 + 0.05);
        this.pushBox(porchGeos, px, pyBase + 0.22, pz, pd, 0.44, pw, bestPorch.yaw);
        if (b.s === 'house' && Math.abs(b.id) % 2 === 0) {
          // Pitched wooden gable porch awning + 2 dark support posts!
          for (const side of [-pw * 0.42, pw * 0.42]) {
            this.pushBox(
              darkTrimGeos,
              bestPorch.x + bestPorch.nx * (pd - 0.08) + sinE * side,
              pyBase + 1.40,
              bestPorch.z + bestPorch.nz * (pd - 0.08) + cosE * side,
              0.10,
              2.20,
              0.10,
              bestPorch.yaw
            );
          }
          const prP: number[] = [], prU: number[] = [];
          const pOff = (sN: number, sE: number, y: number): [number, number, number] => [
            bestPorch!.x + bestPorch!.nx * sN + sinE * sE,
            pyBase + y,
            bestPorch!.z + bestPorch!.nz * sN + cosE * sE,
          ];
          const pR0 = pOff(-0.08, 0, 3.05), pR1 = pOff(pd + 0.30, 0, 3.05);
          const pL0 = pOff(-0.08, -pw * 0.60, 2.42), pL1 = pOff(pd + 0.30, -pw * 0.60, 2.42);
          const pRt0 = pOff(-0.08, pw * 0.60, 2.42), pRt1 = pOff(pd + 0.30, pw * 0.60, 2.42);
          this.pushRoofTri(prP, prU, pL0, pL1, pR1, [0, 0], [1, 0], [1, 1], [0, 1, 0]);
          this.pushRoofTri(prP, prU, pL0, pR1, pR0, [0, 0], [1, 1], [0, 1], [0, 1, 0]);
          this.pushRoofTri(prP, prU, pR0, pR1, pRt1, [0, 0], [1, 0], [1, 1], [0, 1, 0]);
          this.pushRoofTri(prP, prU, pR0, pRt1, pRt0, [0, 0], [1, 1], [0, 1], [0, 1, 0]);
          const prg = new THREE.BufferGeometry();
          prg.setAttribute('position', new THREE.Float32BufferAttribute(prP, 3));
          prg.setAttribute('uv', new THREE.Float32BufferAttribute(prU, 2));
          prg.computeVertexNormals();
          addRoofBucket(prg);
        } else {
          this.pushBox(porchGeos, px, pyBase + 2.55, pz, pd + 0.25, 0.14, pw + 0.35, bestPorch.yaw);
          this.pushBox(corniceGeos, px, pyBase + 2.66, pz, pd + 0.2, 0.09, pw + 0.3, bestPorch.yaw);
        }
      }

      // Subtle translucent icicle row under roof eaves (desktop micro-detail)
      if ((b.s === 'house' || b.s === 'pub') && b.id % 2 === 0) {
        for (let k = -2; k <= 2; k++) {
          const along = k * 0.95;
          const ix = bestPorch.x + bestPorch.nx * 0.28 + sinE * along;
          const iz = bestPorch.z + bestPorch.nz * 0.28 + cosE * along;
          dummy.position.set(ix, roofY - 0.28, iz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0.8 + hash2d(ix, iz) * 0.6, 0.65 + hash2d(iz, ix) * 0.9, 0.8);
          dummy.updateMatrix();
          icicleMats.push(dummy.matrix.clone());
        }
      }
      // Authentic Russian satellite dish (Триколор) on ~35% of private houses & apartments
      if ((b.s === 'house' || b.s === 'apt') && Math.abs(b.id) % 3 === 1) {
        const dxw = bestPorch.x + bestPorch.nx * 0.18 + sinE * 1.9;
        const dzw = bestPorch.z + bestPorch.nz * 0.18 + cosE * 1.9;
        dummy.position.set(dxw, roofY - 1.35, dzw);
        dummy.rotation.set(-0.28, Math.atan2(bestPorch.nx, bestPorch.nz), 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        dishMats.push(dummy.matrix.clone());
      }
    }

    if (wPos.length > 0) {
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
      wg.setAttribute('normal', new THREE.Float32BufferAttribute(wNorm, 3));
      wg.setAttribute('uv', new THREE.Float32BufferAttribute(wUv, 2));
      wg.setAttribute('aWallFrac', new THREE.Float32BufferAttribute(wFrac, 1));
      let arr = wallBuckets.get(sset.wall);
      if (!arr) { arr = []; wallBuckets.set(sset.wall, arr); }
      arr.push(wg);
    }

    // 5 Real 3D Roof Shapes (gable / hipped / mansard / shed / flat_parapet) + strict min-area OBB & fill-ratio guard!
    let bestAng = 0, bestObbArea = Infinity;
    let minU = 0, maxU = 0, minV = 0, maxV = 0;
    for (let i = 0; i < b.p.length; i++) {
      const a = b.p[i], c = b.p[(i + 1) % b.p.length];
      if (Math.hypot(c[0] - a[0], c[1] - a[1]) < 0.8) continue;
      const ang = Math.atan2(c[1] - a[1], c[0] - a[0]);
      const ca = Math.cos(-ang), sa = Math.sin(-ang);
      let lMinU = Infinity, lMaxU = -Infinity, lMinV = Infinity, lMaxV = -Infinity;
      for (const [x, z] of b.p) {
        const rx = x - cx, rz = z - cz;
        const u = rx * ca - rz * sa, v = rx * sa + rz * ca;
        if (u < lMinU) lMinU = u; if (u > lMaxU) lMaxU = u;
        if (v < lMinV) lMinV = v; if (v > lMaxV) lMaxV = v;
      }
      const oa = (lMaxU - lMinU) * (lMaxV - lMinV);
      if (oa < bestObbArea) {
        bestObbArea = oa;
        bestAng = ang;
        minU = lMinU; maxU = lMaxU; minV = lMinV; maxV = lMaxV;
      }
    }
    // Always orient ridge along the LONG axis of the min-area OBB!
    if ((maxV - minV) > (maxU - minU)) {
      bestAng += Math.PI * 0.5;
      const ca = Math.cos(-bestAng), sa = Math.sin(-bestAng);
      minU = Infinity; maxU = -Infinity; minV = Infinity; maxV = -Infinity;
      for (const [x, z] of b.p) {
        const rx = x - cx, rz = z - cz;
        const u = rx * ca - rz * sa, v = rx * sa + rz * ca;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
    }
    const halfW = (maxU - minU) * 0.5;
    const halfD = (maxV - minV) * 0.5;
    const obbArea = Math.max(0.1, (maxU - minU) * (maxV - minV));
    const fillRatio = polyArea2D(b.p) / obbArea;

    const rHash = Math.abs(Math.imul(b.id | 0, 2654435761)) % 100;
    let archetype: 'gable' | 'hipped' | 'mansard' | 'shed' | 'flat_parapet' = 'flat_parapet';
    const exactArch = EXACT_OSM_ROOF_SHAPE[b.id];
    if (exactArch) {
      archetype = exactArch;
    } else if (b.s === 'gar') {
      archetype = rHash < 65 ? 'shed' : 'gable';
    } else if (b.s === 'house') {
      if (rHash < 38) archetype = 'gable';
      else if (rHash < 74) archetype = 'hipped';
      else if (rHash < 94 && halfW >= 3.4 && halfD >= 2.8) archetype = 'mansard';
      else archetype = 'gable';
    } else if ((b.s === 'pub' || b.s === 'apt') && b.l <= 2 && b.h <= 7.2 && Math.min(halfW, halfD) <= 13) {
      archetype = rHash < 68 ? 'hipped' : 'flat_parapet';
    } else if (b.rs === 'gabled') {
      archetype = 'gable';
    } else if (b.rs === 'hipped') {
      archetype = 'hipped';
    }

    // NEVER float an OBB pitched/hipped roof over ANY bent, L-shaped, or U-shaped non-house building!
    if (archetype !== 'flat_parapet' && b.s !== 'house' && (b.p.length > 4 || fillRatio < 0.94)) {
      archetype = 'flat_parapet';
    } else if (archetype !== 'flat_parapet' && b.s === 'house' && fillRatio < 0.80) {
      archetype = 'flat_parapet';
    }

    let roofGeo: THREE.BufferGeometry;
    const upDir: [number, number, number] = [0, 1, 0];

    if (archetype !== 'flat_parapet') {
      const rw = (maxU - minU) + 0.72;
      const rd = (maxV - minV) + 0.84;
      const pitchFactor = 0.24 + (Math.abs(b.id) % 5) * 0.03;
      const ridgeH = b.s === 'gar'
        ? 0.58
        : Math.min(3.4, Math.max(1.25, rd * pitchFactor));
      const rMidX = cx + ((minU + maxU) * 0.5) * Math.cos(bestAng) - ((minV + maxV) * 0.5) * Math.sin(bestAng);
      const rMidZ = cz + ((minU + maxU) * 0.5) * Math.sin(bestAng) + ((minV + maxV) * 0.5) * Math.cos(bestAng);
      const baseRoofY = roofY - 0.04;
      const overEave = 0.44;
      const overGable = 0.36;
      const eu = halfW + overGable;
      const ev = halfD + overEave;
      const eaveDrop = -0.14;
      const cosA = Math.cos(bestAng), sinA = Math.sin(bestAng);
      const toW = (u: number, y: number, v: number): [number, number, number] => [
        rMidX + u * cosA - v * sinA,
        baseRoofY + y,
        rMidZ + u * sinA + v * cosA,
      ];
      const rP: number[] = [];
      const rU: number[] = [];
      const uvW = rw / 3.0;

      if (archetype === 'hipped') {
        const hipInset = Math.min(halfW * 0.72, halfD * 0.85);
        const ridgeU = Math.max(0.25, eu - hipInset);
        const R0 = toW(-ridgeU, ridgeH, 0), R1 = toW(ridgeU, ridgeH, 0);
        const C00 = toW(-eu, eaveDrop, -ev), C10 = toW(eu, eaveDrop, -ev);
        const C11 = toW(eu, eaveDrop, ev), C01 = toW(-eu, eaveDrop, ev);
        const slopeLen = Math.hypot(ev, ridgeH - eaveDrop);
        const uvS = slopeLen / 2.6;
        // +V trapezoid
        this.pushRoofTri(rP, rU, C01, C11, R1, [0, 0], [uvW, 0], [uvW * (0.5 + ridgeU / (2 * eu)), uvS], upDir);
        this.pushRoofTri(rP, rU, C01, R1, R0, [0, 0], [uvW * (0.5 + ridgeU / (2 * eu)), uvS], [uvW * (0.5 - ridgeU / (2 * eu)), uvS], upDir);
        // -V trapezoid
        this.pushRoofTri(rP, rU, C00, R0, R1, [0, 0], [uvW * (0.5 - ridgeU / (2 * eu)), uvS], [uvW * (0.5 + ridgeU / (2 * eu)), uvS], upDir);
        this.pushRoofTri(rP, rU, C00, R1, C10, [0, 0], [uvW * (0.5 + ridgeU / (2 * eu)), uvS], [uvW, 0], upDir);
        // -U and +U hip triangles
        const hipUvW = (2 * ev) / 3.0;
        const hipUvS = Math.hypot(eu - ridgeU, ridgeH - eaveDrop) / 2.6;
        this.pushRoofTri(rP, rU, C00, C01, R0, [0, 0], [hipUvW, 0], [hipUvW * 0.5, hipUvS], upDir);
        this.pushRoofTri(rP, rU, C11, C10, R1, [0, 0], [hipUvW, 0], [hipUvW * 0.5, hipUvS], upDir);
        // Ridge cap beam
        this.pushBox(darkTrimGeos, rMidX, baseRoofY + ridgeH + 0.04, rMidZ, ridgeU * 2 + 0.16, 0.12, 0.24, -bestAng);
      } else if (archetype === 'mansard') {
        const kneeV = ev * 0.56;
        const kneeY = ridgeH * 0.64;
        const topY = ridgeH * 1.18;
        const lowLen = Math.hypot(ev - kneeV, kneeY - eaveDrop) / 2.6;
        const upLen = Math.hypot(kneeV, topY - kneeY) / 2.6;
        // +V lower & upper slopes
        const a0 = toW(-eu, eaveDrop, ev), a1 = toW(eu, eaveDrop, ev);
        const k1 = toW(eu, kneeY, kneeV), k0 = toW(-eu, kneeY, kneeV);
        const t1 = toW(eu, topY, 0), t0 = toW(-eu, topY, 0);
        this.pushRoofTri(rP, rU, a0, a1, k1, [0, 0], [uvW, 0], [uvW, lowLen], upDir);
        this.pushRoofTri(rP, rU, a0, k1, k0, [0, 0], [uvW, lowLen], [0, lowLen], upDir);
        this.pushRoofTri(rP, rU, k0, k1, t1, [0, 0], [uvW, 0], [uvW, upLen], upDir);
        this.pushRoofTri(rP, rU, k0, t1, t0, [0, 0], [uvW, upLen], [0, upLen], upDir);
        // -V lower & upper slopes
        const b0 = toW(-eu, eaveDrop, -ev), b1 = toW(eu, eaveDrop, -ev);
        const m1 = toW(eu, kneeY, -kneeV), m0 = toW(-eu, kneeY, -kneeV);
        this.pushRoofTri(rP, rU, b0, m0, m1, [0, 0], [0, lowLen], [uvW, lowLen], upDir);
        this.pushRoofTri(rP, rU, b0, m1, b1, [0, 0], [uvW, lowLen], [uvW, 0], upDir);
        this.pushRoofTri(rP, rU, m0, t0, t1, [0, 0], [0, upLen], [uvW, upLen], upDir);
        this.pushRoofTri(rP, rU, m0, t1, m1, [0, 0], [uvW, upLen], [uvW, 0], upDir);
        // Pentagonal gable end walls + larger 2nd-story mansard double window!
        const gP: number[] = [], gU: number[] = [];
        for (const sideU of [-1, 1]) {
          const uPos = sideU * halfW;
          const out: [number, number, number] = [sideU * cosA, 0, sideU * sinA];
          const w0 = toW(uPos, -0.02, -halfD), w1 = toW(uPos, -0.02, halfD);
          const wk0 = toW(uPos, kneeY, -Math.min(halfD, kneeV)), wk1 = toW(uPos, kneeY, Math.min(halfD, kneeV));
          const wt = toW(uPos, topY, 0);
          this.pushRoofTri(gP, gU, w0, w1, wk1, [0, 0], [1, 0], [0.85, 0.6], out);
          this.pushRoofTri(gP, gU, w0, wk1, wk0, [0, 0], [0.85, 0.6], [0.15, 0.6], out);
          this.pushRoofTri(gP, gU, wk0, wk1, wt, [0.15, 0.6], [0.85, 0.6], [0.5, 1.0], out);
          // Larger mansard double window
          const [gX, gY, gZ] = toW(sideU * (halfW + 0.05), topY * 0.44, 0);
          this.pushBox(corniceGeos, gX, gY, gZ, 0.14, 1.18, 1.56, -bestAng);
          this.pushBox(glassTrimGeos, gX + cosA * sideU * 0.05, gY, gZ + sinA * sideU * 0.05, 0.10, 1.00, 1.38, -bestAng);
          this.pushBox(corniceGeos, gX + cosA * sideU * 0.09, gY, gZ + sinA * sideU * 0.09, 0.05, 1.02, 0.07, -bestAng);
        }
        const mgGeo = new THREE.BufferGeometry();
        mgGeo.setAttribute('position', new THREE.Float32BufferAttribute(gP, 3));
        mgGeo.setAttribute('uv', new THREE.Float32BufferAttribute(gU, 2));
        mgGeo.computeVertexNormals();
        gableBucket.push(mgGeo);
        this.pushBox(darkTrimGeos, rMidX, baseRoofY + topY + 0.04, rMidZ, rw + 0.14, 0.12, 0.24, -bestAng);
      } else if (archetype === 'shed') {
        const highY = ridgeH * 0.95;
        const s0 = toW(-eu, eaveDrop, ev), s1 = toW(eu, eaveDrop, ev);
        const s2 = toW(eu, highY, -ev), s3 = toW(-eu, highY, -ev);
        const sLen = Math.hypot(2 * ev, highY - eaveDrop) / 2.6;
        this.pushRoofTri(rP, rU, s0, s1, s2, [0, 0], [uvW, 0], [uvW, sLen], upDir);
        this.pushRoofTri(rP, rU, s0, s2, s3, [0, 0], [uvW, sLen], [0, sLen], upDir);
        // Back fascia & triangular side wedges
        const gP: number[] = [], gU: number[] = [];
        for (const sideU of [-1, 1]) {
          const out: [number, number, number] = [sideU * cosA, 0, sideU * sinA];
          const w0 = toW(sideU * halfW, -0.02, -halfD), w1 = toW(sideU * halfW, -0.02, halfD), wt = toW(sideU * halfW, highY, -halfD);
          this.pushRoofTri(gP, gU, w0, w1, wt, [0, 0], [1, 0], [0, 0.8], out);
        }
        const bk0 = toW(-halfW, -0.02, -halfD), bk1 = toW(halfW, -0.02, -halfD);
        const bk2 = toW(halfW, highY, -halfD), bk3 = toW(-halfW, highY, -halfD);
        this.pushRoofTri(gP, gU, bk0, bk1, bk2, [0, 0], [1, 0], [1, 0.8], [-sinA, 0, -cosA]);
        this.pushRoofTri(gP, gU, bk0, bk2, bk3, [0, 0], [1, 0.8], [0, 0.8], [-sinA, 0, -cosA]);
        const sgGeo = new THREE.BufferGeometry();
        sgGeo.setAttribute('position', new THREE.Float32BufferAttribute(gP, 3));
        sgGeo.setAttribute('uv', new THREE.Float32BufferAttribute(gU, 2));
        sgGeo.computeVertexNormals();
        gableBucket.push(sgGeo);
      } else {
        // Classic 2-plane overhanging gable roof
        const slopeLen = Math.hypot(ev, ridgeH - eaveDrop);
        const uvS = slopeLen / 2.6;
        const p0 = toW(-eu, eaveDrop, ev), p1 = toW(eu, eaveDrop, ev), p2 = toW(eu, ridgeH, 0), p3 = toW(-eu, ridgeH, 0);
        this.pushRoofTri(rP, rU, p0, p1, p2, [0, 0], [uvW, 0], [uvW, uvS], upDir);
        this.pushRoofTri(rP, rU, p0, p2, p3, [0, 0], [uvW, uvS], [0, uvS], upDir);
        const q0 = toW(-eu, eaveDrop, -ev), q1 = toW(eu, eaveDrop, -ev);
        this.pushRoofTri(rP, rU, q0, p2, q1, [0, 0], [uvW, uvS], [uvW, 0], upDir);
        this.pushRoofTri(rP, rU, q0, p3, p2, [0, 0], [0, uvS], [uvW, uvS], upDir);

        // Triangular Gable End Walls (matched to wood/brick/painted siding!)
        const gP: number[] = [], gU: number[] = [];
        const gpL0 = toW(-halfW, -0.02, -halfD), gpL1 = toW(-halfW, -0.02, halfD), gpL2 = toW(-halfW, ridgeH, 0);
        this.pushRoofTri(gP, gU, gpL0, gpL1, gpL2, [0, 0], [halfD / 1.5, 0], [0.5, ridgeH / 2.2], [-cosA, 0, -sinA]);
        const gpR0 = toW(halfW, -0.02, -halfD), gpR1 = toW(halfW, -0.02, halfD), gpR2 = toW(halfW, ridgeH, 0);
        this.pushRoofTri(gP, gU, gpR0, gpR2, gpR1, [0, 0], [0.5, ridgeH / 2.2], [halfD / 1.5, 0], [cosA, 0, sinA]);
        const gGeo = new THREE.BufferGeometry();
        gGeo.setAttribute('position', new THREE.Float32BufferAttribute(gP, 3));
        gGeo.setAttribute('uv', new THREE.Float32BufferAttribute(gU, 2));
        gGeo.computeVertexNormals();
        gableBucket.push(gGeo);

        if (b.s === 'house') {
          this.pushBox(darkTrimGeos, rMidX, baseRoofY + ridgeH + 0.04, rMidZ, rw + 0.14, 0.12, 0.24, -bestAng);
          const slopeAngle = Math.atan2(ridgeH - eaveDrop, ev);
          const winVariant = Math.abs(b.id) % 3;
          for (const sideU of [-1, 1]) {
            // Varied attic window style on gable ends
            const [gX, gY, gZ] = toW(sideU * (halfW + 0.04), ridgeH * 0.44, 0);
            if (winVariant === 0) {
              this.pushBox(corniceGeos, gX, gY, gZ, 0.14, 1.02, 0.94, -bestAng);
              this.pushBox(glassTrimGeos, gX + cosA * sideU * 0.04, gY, gZ + sinA * sideU * 0.04, 0.10, 0.86, 0.78, -bestAng);
              this.pushBox(corniceGeos, gX + cosA * sideU * 0.09, gY, gZ + sinA * sideU * 0.09, 0.04, 0.88, 0.06, -bestAng);
              this.pushBox(corniceGeos, gX + cosA * sideU * 0.09, gY + 0.08, gZ + sinA * sideU * 0.09, 0.04, 0.06, 0.80, -bestAng);
            } else if (winVariant === 1) {
              // Tall narrow arched-style attic window
              this.pushBox(corniceGeos, gX, gY + 0.06, gZ, 0.14, 1.24, 0.68, -bestAng);
              this.pushBox(glassTrimGeos, gX + cosA * sideU * 0.04, gY + 0.06, gZ + sinA * sideU * 0.04, 0.10, 1.06, 0.54, -bestAng);
              this.pushBox(corniceGeos, gX + cosA * sideU * 0.09, gY + 0.06, gZ + sinA * sideU * 0.09, 0.04, 0.06, 0.56, -bestAng);
            } else {
              // Twin horizontal attic vent/louvers
              this.pushBox(corniceGeos, gX, gY, gZ, 0.14, 0.64, 1.32, -bestAng);
              this.pushBox(darkTrimGeos, gX + cosA * sideU * 0.04, gY, gZ + sinA * sideU * 0.04, 0.10, 0.48, 1.14, -bestAng);
              this.pushBox(corniceGeos, gX + cosA * sideU * 0.08, gY, gZ + sinA * sideU * 0.08, 0.05, 0.50, 0.10, -bestAng);
            }

            // Diagonal white/gray bargeboards framing both gable roof edges cleanly
            for (const sideV of [-1, 1]) {
              const [bx, by, bz] = toW(sideU * (eu - 0.03), (ridgeH + eaveDrop) * 0.5 - 0.04, sideV * ev * 0.5);
              const bb = new THREE.BoxGeometry(0.10, 0.18, slopeLen + 0.12);
              bb.rotateX(sideV * slopeAngle);
              bb.rotateY(-bestAng);
              bb.translate(bx, by, bz);
              const nbb = bb.index ? bb.toNonIndexed() : bb;
              if (nbb !== bb) bb.dispose();
              corniceGeos.push(nbb);
            }
          }
        }
      }

      // 3D Roof Dormers (кукушки / мансардные окна) on desktop for gable/hipped houses & hero civic buildings!
      const wantDormer =
        !isLowChunk &&
        (archetype === 'gable' || archetype === 'hipped') &&
        halfW >= 4.2 &&
        halfD >= 3.2 &&
        b.s !== 'gar' &&
        (HERO_DORMER_IDS.has(b.id) || (Math.abs(b.id * 31) % 100 < 34));
      if (wantDormer) {
        const dCount = halfW >= 8.0 ? Math.min(3, Math.floor(halfW / 5.2)) : 1;
        const dBodyW = 1.56;
        const dBodyH = Math.min(1.25, ridgeH * 0.62);
        const dBodyD = 1.65;
        const dOffV = halfD * 0.50;
        const dBaseY = ridgeH * 0.34;
        for (const sideV of [-1, 1]) {
          for (let di = 0; di < dCount; di++) {
            const du = dCount === 1 ? 0 : ((di / (dCount - 1)) - 0.5) * (halfW * 1.15);
            const [dx, dy, dz] = toW(du, dBaseY + dBodyH * 0.35, sideV * dOffV);
            this.pushBox(isWoodWall ? gableWoodGeos : sidingTrimGeos, dx, dy, dz, dBodyW, dBodyH, dBodyD, -bestAng);
            // Front window frame & dark glass pane emerging toward slope edge
            const [wx, wy, wz] = toW(du, dBaseY + dBodyH * 0.42, sideV * (dOffV + dBodyD * 0.5 + 0.02));
            this.pushBox(corniceGeos, wx, wy, wz, 1.06, 0.86, 0.10, -bestAng);
            this.pushBox(glassTrimGeos, wx - sinA * sideV * 0.04, wy, wz + cosA * sideV * 0.04, 0.88, 0.70, 0.08, -bestAng);
            // Mini 2-plane pitched dormer roof cap merged straight into roof geometry!
            const drH = 0.52;
            const dTopY = dBaseY + dBodyH * 0.86;
            const dHalfW = dBodyW * 0.60;
            const dInV = sideV * (dOffV - dBodyD * 0.62);
            const dOutV = sideV * (dOffV + dBodyD * 0.62);
            const drR0 = toW(du, dTopY + drH, dInV), drR1 = toW(du, dTopY + drH, dOutV);
            const drL0 = toW(du - dHalfW, dTopY, dInV), drL1 = toW(du - dHalfW, dTopY, dOutV);
            const drRt0 = toW(du + dHalfW, dTopY, dInV), drRt1 = toW(du + dHalfW, dTopY, dOutV);
            this.pushRoofTri(rP, rU, drL0, drL1, drR1, [0, 0], [0.8, 0], [0.8, 0.8], upDir);
            this.pushRoofTri(rP, rU, drL0, drR1, drR0, [0, 0], [0.8, 0.8], [0, 0.8], upDir);
            this.pushRoofTri(rP, rU, drR0, drR1, drRt1, [0, 0], [0.8, 0], [0.8, 0.8], upDir);
            this.pushRoofTri(rP, rU, drR0, drRt1, drRt0, [0, 0], [0.8, 0.8], [0, 0.8], upDir);
          }
        }
      }

      roofGeo = new THREE.BufferGeometry();
      roofGeo.setAttribute('position', new THREE.Float32BufferAttribute(rP, 3));
      roofGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rU, 2));
      roofGeo.computeVertexNormals();

      // Classic Ural brick chimney peeking through snowy roof + live smoke emitter point!
      if (b.s === 'house' && (b.id % 3 !== 0 || Math.hypot(cx + 30, cz + 56) < 45)) {
        const chx = cx + (hash2d(cx, cz) - 0.5) * 2.2;
        const chz = cz + (hash2d(cz, cx) - 0.5) * 2.2;
        const chy = roofY + ridgeH * 0.85;
        this.pushBox(chimneyGeos, chx, chy, chz, 0.58, 1.35, 0.58, -bestAng);
        chimneys.push([chx, chy + 0.85, chz]);
      }
    } else {
      const wantPolyMansard =
        (b.s === 'pub' || b.s === 'apt') &&
        ((b.l <= 2 && b.h <= 7.2) || b.id === 135569651 || b.id === 135570243 || b.id === 135569628);
      const polyMansard = wantPolyMansard
        ? this.buildPolygonMansardRoof(ring, cx, cz, roofY, 1.35 + (Math.abs(b.id) % 3) * 0.18)
        : null;
      if (polyMansard) {
        roofGeo = polyMansard;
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

        // Flat Soviet roof parapet rim + rooftop elevator/vent housings + steel TV mast!
        if (b.h >= (isLowChunk ? 7.0 : 5.5)) {
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i], c = ring[(i + 1) % ring.length];
            const dx = c[0] - a[0], dz = c[1] - a[1];
            const len = Math.hypot(dx, dz);
            if (len < 1.5) continue;
            this.pushBox(corniceGeos, (a[0] + c[0]) * 0.5, roofY + 0.21, (a[1] + c[1]) * 0.5, 0.34, 0.42, len + 0.2, Math.atan2(dx, dz));
          }
          if ((maxX - minX) > 14 && (maxZ - minZ) > 9) {
            this.pushBox(chimneyGeos, cx, roofY + 0.68, cz, 2.4, 1.35, 2.0, 0);
            if (b.l >= 3 && !isLowChunk) {
              this.pushBox(darkTrimGeos, cx + 1.8, roofY + 2.25, cz - 0.6, 0.08, 3.6, 0.08, 0);
              this.pushBox(darkTrimGeos, cx + 1.8, roofY + 3.6, cz - 0.6, 1.25, 0.06, 0.06, 0.4);
            }
          }
        }
      }
    }

    addRoofBucket(roofGeo);

    // Building collider
    const bw = Math.max(1.8, (maxX - minX) * 0.46);
    const bd = Math.max(1.8, (maxZ - minZ) * 0.46);
    const by = this.terrain.heightmap.getHeight(cx, cz);
    const body = new CANNON.Body({ mass: 0 });
    body.addShape(new CANNON.Box(new CANNON.Vec3(bw, b.h * 0.5 + 1.0, bd)));
    body.position.set(cx, by + b.h * 0.5, cz);
    this.world.addBody(body);
    colliders.push(body);

    // Private-sector enclosed yard fences + snow-capped firewood stacks (поленницы, desktop only!)
    if (b.s === 'house') {
      const fx = cx;
      const fz = minZ - 3.0;
      const fy = this.terrain.heightmap.getHeight(fx, fz);
      const flen = Math.min(18, (maxX - minX) + 4.8);
      dummy.position.set(fx, fy + 0.65, fz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(flen, 1, 1);
      dummy.updateMatrix();
      if (Math.abs(b.id) % 2 === 0) fenceWoodMatrices.push(dummy.matrix.clone());
      else fenceMetalMatrices.push(dummy.matrix.clone());
      dummy.position.set(fx, fy + 1.4, fz);
      dummy.updateMatrix();
      fenceSnowMatrices.push(dummy.matrix.clone());

      if (window.innerWidth >= 768) {
        // Side-yard return fence enclosing private lot
        const sfx = minX - 2.2;
        const sfz = cz - 0.8;
        const sfy = this.terrain.heightmap.getHeight(sfx, sfz);
        const sflen = Math.min(12, (maxZ - minZ) + 4.2);
        dummy.position.set(sfx, sfy + 0.65, sfz);
        dummy.rotation.set(0, Math.PI * 0.5, 0);
        dummy.scale.set(sflen, 1, 1);
        dummy.updateMatrix();
        fenceWoodMatrices.push(dummy.matrix.clone());
        dummy.position.set(sfx, sfy + 1.4, sfz);
        dummy.updateMatrix();
        fenceSnowMatrices.push(dummy.matrix.clone());

        // Iconic Sverdlovsk Oblast yellow village gas pipes (жёлтые газовые трубы) on street-facing fence side!
        if (Math.abs(b.id) % 2 === 0) {
          const glen = Math.min(14, (maxX - minX) + 3.5);
          dummy.position.set(fx, fy + 1.55, fz + 0.16);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(glen, 1, 1);
          dummy.updateMatrix();
          gasPipeMatrices.push(dummy.matrix.clone());
          for (const endSide of [-glen * 0.46, glen * 0.46]) {
            dummy.position.set(fx + endSide, fy + 0.78, fz + 0.16);
            dummy.rotation.set(0, 0, Math.PI * 0.5);
            dummy.scale.set(1.56, 1, 1);
            dummy.updateMatrix();
            gasPipeMatrices.push(dummy.matrix.clone());
          }
        }

        // Snow-capped firewood stack (поленница дров) on every 3rd Ural house!
        if (Math.abs(b.id) % 3 === 0) {
          const wx = maxX + 1.25;
          const wz = cz;
          const wy = this.terrain.heightmap.getHeight(wx, wz);
          dummy.position.set(wx, wy + 0.55, wz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0.75, 0.76, 12.8);
          dummy.updateMatrix();
          fenceWoodMatrices.push(dummy.matrix.clone());
          dummy.position.set(wx, wy + 1.14, wz);
          dummy.scale.set(0.82, 1.0, 9.2);
          dummy.updateMatrix();
          fenceSnowMatrices.push(dummy.matrix.clone());
        }
      }
    }
  }

  private addChunkCrosswalks(
    roads: RoadRec[],
    parent: THREE.Group,
    allCheckRoads: Array<{ k: string; w: number; p: [number, number][] }>,
    clipBounds: { x0: number; x1: number; z0: number; z1: number }
  ): void {
    const hitsAnyRoadSign = (px: number, pz: number): boolean => {
      for (const or of allCheckRoads) {
        if (or.k === 'footway' || or.k === 'path') continue;
        const hw = or.w * 0.5 * 1.2 + 0.55;
        for (let i = 0; i < or.p.length - 1; i++) {
          const [ax, az] = or.p[i], [bx, bz] = or.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if (Math.hypot(px - (ax + t * dx), pz - (az + t * dz)) < hw) return true;
        }
      }
      return false;
    };
    const stripes: THREE.Matrix4[] = [];
    const signPoles: THREE.Matrix4[] = [];
    const signPanels: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    for (const r of roads) {
      if (!['secondary', 'tertiary'].includes(r.k) || r.p.length < 3) continue;
      const [ax, az] = r.p[0];
      const [bx, bz] = r.p[1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 12) continue;
      const yaw = Math.atan2(bx - ax, bz - az);
      const nx = Math.cos(yaw), nz = -Math.sin(yaw);
      const cx = ax + ((bx - ax) / len) * 6.0;
      const cz = az + ((bz - az) / len) * 6.0;
      // Deduplicate crosswalks strictly by owning chunk bounds
      if (cx < clipBounds.x0 || cx >= clipBounds.x1 || cz < clipBounds.z0 || cz >= clipBounds.z1) continue;
      // Skip crosswalks landing directly inside another intersecting road (fixes Kooperativnaya sliver!)
      let overlapsOther = false;
      for (const or of allCheckRoads) {
        if (
          or === r ||
          or.k === 'footway' ||
          or.k === 'path' ||
          (or.p.length === r.p.length &&
            Math.hypot(or.p[0][0] - r.p[0][0], or.p[0][1] - r.p[0][1]) < 0.5)
        ) continue;
        const hw = or.w * 0.5 * 1.2 + 2.8;
        for (let i = 0; i < or.p.length - 1; i++) {
          const [ox, oz] = or.p[i], [ox2, oz2] = or.p[i + 1];
          const dx = ox2 - ox, dz = oz2 - oz;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((cx - ox) * dx + (cz - oz) * dz) / l2)) : 0;
          if (Math.hypot(cx - (ox + t * dx), cz - (oz + t * dz)) < hw) { overlapsOther = true; break; }
        }
        if (overlapsOther) break;
      }
      if (overlapsOther) continue;
      const gy = this.terrain.heightmap.getHeight(cx, cz) + 0.088;
      for (let s = -2; s <= 2; s++) {
        dummy.position.set(cx + nx * s * 1.15, gy, cz + nz * s * 1.15);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(0.55, 1, 3.0);
        dummy.updateMatrix();
        stripes.push(dummy.matrix.clone());
      }
      // Authentic blue Russian 5.19.1 pedestrian crossing sign flanking the crosswalk!
      for (const side of [-1, 1]) {
        const sx = cx + nx * side * (r.w * 0.5 * 1.2 + 1.55);
        const sz = cz + nz * side * (r.w * 0.5 * 1.2 + 1.55);
        if (hitsAnyRoadSign(sx, sz)) continue;
        const sy = this.terrain.heightmap.getHeight(sx, sz);
        dummy.position.set(sx, sy + 1.42, sz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        signPoles.push(dummy.matrix.clone());

        dummy.position.set(sx, sy + 2.75, sz);
        dummy.updateMatrix();
        signPanels.push(dummy.matrix.clone());
      }
    }
    if (stripes.length > 0) {
      const geo = new THREE.PlaneGeometry(1, 1);
      geo.rotateX(-Math.PI / 2);
      const im = new THREE.InstancedMesh(geo, this.zebraMat, stripes.length);
      for (let i = 0; i < stripes.length; i++) im.setMatrixAt(i, stripes[i]);
      im.instanceMatrix.needsUpdate = true;
      im.renderOrder = 2;
      parent.add(im);
    }
    if (signPoles.length > 0) {
      const pm = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.04, 0.045, 2.85, 6), this.darkIronMat, signPoles.length);
      const sm = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.62, 0.62), this.crosswalkSignMat, signPanels.length);
      for (let i = 0; i < signPoles.length; i++) {
        pm.setMatrixAt(i, signPoles[i]);
        sm.setMatrixAt(i, signPanels[i]);
      }
      pm.instanceMatrix.needsUpdate = true;
      sm.instanceMatrix.needsUpdate = true;
      parent.add(pm, sm);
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
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1) continue;
      const yaw = Math.atan2(bx - ax, bz - az);
      const nx = Math.cos(yaw), nz = -Math.sin(yaw);
      const steps = Math.min(60, Math.max(1, Math.floor(len / 1.4)));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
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

  /** Alternating two-sided glowing Russian winter lamppost avenues (NEVER placed on any road surface!) */
  private addChunkStreetLamps(
    roads: RoadRec[],
    parent: THREE.Group,
    chunkX: number,
    chunkZ: number,
    roadMeshes: THREE.Object3D[]
  ): void {
    const cx0 = chunkX * this.chunkSize;
    const cz0 = chunkZ * this.chunkSize;
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.16, 6.2, 7);
    const armGeo = new THREE.BoxGeometry(1.15, 0.08, 0.08);
    const globeGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const pMats: THREE.Matrix4[] = [], aMats: THREE.Matrix4[] = [], gMats: THREE.Matrix4[] = [];
    const poolMats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    const hitsAnyRoad = (px: number, pz: number, pad: number): boolean => {
      for (const or of roads) {
        if (or.k === 'footway' || or.k === 'path') continue;
        const hw = or.w * 0.5 * 1.2 + pad;
        for (let i = 0; i < or.p.length - 1; i++) {
          const [ax, az] = or.p[i], [bx, bz] = or.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if (Math.hypot(px - (ax + t * dx), pz - (az + t * dz)) < hw) return true;
        }
      }
      return false;
    };

    const placeLamp = (lx: number, lz: number, yaw: number) => {
      // Strictly deduplicate across overlapping chunk exports!
      if (lx < cx0 || lx >= cx0 + this.chunkSize || lz < cz0 || lz >= cz0 + this.chunkSize) return;
      // Avoid double-stacking with the hero twin ornate garland avenue along central ул. Ленина!
      if (lx >= -126 && lx <= 146 && lz >= -56 && lz <= -16) return;
      if (hitsAnyRoad(lx, lz, 0.9)) return;
      // Keep church landmark camera & Кооперативная 4 (Магнит/WB/Ozon) sign sightlines clear!
      if (Math.hypot(lx - 58.9, lz - 88.5) < 22 || Math.hypot(lx - 63.0, lz - 83.0) < 18) return;
      if (Math.hypot(lx - 686.9, lz + 267.6) < 22) return;
      const gy = this.terrain.heightmap.getHeight(lx, lz);
      dummy.position.set(lx, gy + 3.1, lz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pMats.push(dummy.matrix.clone());

      dummy.position.set(lx, gy + 5.7, lz);
      dummy.updateMatrix();
      aMats.push(dummy.matrix.clone());

      for (const [ox, oy] of [[0, 6.28], [-0.55, 5.95], [0.55, 5.95]]) {
        const gx = lx + Math.cos(yaw) * ox;
        const gz = lz - Math.sin(yaw) * ox;
        dummy.position.set(gx, gy + oy, gz);
        dummy.updateMatrix();
        gMats.push(dummy.matrix.clone());
      }

      dummy.position.set(lx, gy + 0.12, lz);
      dummy.rotation.set(-Math.PI * 0.5, 0, 0);
      dummy.scale.set(13.0, 13.0, 1);
      dummy.updateMatrix();
      poolMats.push(dummy.matrix.clone());

      const halo = new THREE.Sprite(this.lighting.getLampHaloMaterial());
      halo.scale.set(4.6, 4.6, 1);
      halo.position.set(lx, gy + 6.1, lz);
      parent.add(halo);
      this.lighting.registerLampHalo(new THREE.Vector3(lx, gy + 6.1, lz), halo);
    };

    for (const r of roads) {
      if (!['primary', 'secondary', 'tertiary'].includes(r.k)) continue;
      const isAvenue = r.k === 'primary' || r.k === 'secondary';
      const spacing = isAvenue ? 26 : 36;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 16) continue;
        const nx = -(bz - az) / len, nz = (bx - ax) / len;
        const count = Math.max(1, Math.floor(len / spacing));
        const yaw = Math.atan2(bx - ax, bz - az);
        const lat = r.w * 0.5 * 1.2 + 2.3;
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          const side = isAvenue ? ((i + k) % 2 === 0 ? 1 : -1) : 1;
          const lx = ax + (bx - ax) * t + nx * side * lat;
          const lz = az + (bz - az) * t + nz * side * lat;
          placeLamp(lx, lz, yaw);
          // Symmetrical twin-side avenues across main streets (>= 22m segments) for rich evening reflections!
          if (isAvenue && len >= 22) {
            placeLamp(ax + (bx - ax) * t - nx * side * lat, az + (bz - az) * t - nz * side * lat, yaw);
          }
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
      }
      for (let i = 0; i < gMats.length; i++) gi.setMatrixAt(i, gMats[i]);
      pi.instanceMatrix.needsUpdate = true;
      ai.instanceMatrix.needsUpdate = true;
      gi.instanceMatrix.needsUpdate = true;
      parent.add(pi, ai, gi);
    }
    if (poolMats.length > 0) {
      const lpi = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.lampPoolMat, poolMats.length);
      for (let i = 0; i < poolMats.length; i++) lpi.setMatrixAt(i, poolMats[i]);
      lpi.instanceMatrix.needsUpdate = true;
      lpi.renderOrder = 2;
      parent.add(lpi);
      roadMeshes.push(lpi);
    }
  }

  /** Russian village utility poles with sagging catenary overhead powerlines (NEVER placed on any road & deduplicated per chunk!) */
  private addChunkPowerLines(roads: RoadRec[], parent: THREE.Group, chunkX: number, chunkZ: number): void {
    const cx0 = chunkX * this.chunkSize;
    const cz0 = chunkZ * this.chunkSize;
    const poleMats: THREE.Matrix4[] = [];
    const armMats: THREE.Matrix4[] = [];
    const wireVerts: number[] = [];
    const dummy = new THREE.Object3D();

    const hitsAnyRoad = (px: number, pz: number, pad: number): boolean => {
      for (const or of roads) {
        if (or.k === 'footway' || or.k === 'path') continue;
        const hw = or.w * 0.5 * 1.2 + pad;
        for (let i = 0; i < or.p.length - 1; i++) {
          const [ax, az] = or.p[i], [bx, bz] = or.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if (Math.hypot(px - (ax + t * dx), pz - (az + t * dz)) < hw) return true;
        }
      }
      return false;
    };

    const hitsAllChurch = (px: number, pz: number) => Math.hypot(px - 58.9, pz - 88.5) < 22 || Math.hypot(px - 63.0, pz - 83.0) < 18;

    for (const r of roads) {
      if (r.k !== 'residential' && r.k !== 'unclassified') continue;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 28) continue;
        // Deduplicate segment across overlapping chunk exports by owning chunk of midpoint!
        const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
        if (mx < cx0 || mx >= cx0 + this.chunkSize || mz < cz0 || mz >= cz0 + this.chunkSize) continue;
        const nx = -(bz - az) / len, nz = (bx - ax) / len;
        const yaw = Math.atan2(bx - ax, bz - az);
        const off = r.w * 0.5 * 1.2 + 2.4;
        const spans = Math.max(1, Math.min(5, Math.floor(len / 40)));
        const pts: Array<THREE.Vector3 | null> = [];
        for (let k = 0; k <= spans; k++) {
          const t = k / spans;
          const px = ax + (bx - ax) * t + nx * off;
          const pz = az + (bz - az) * t + nz * off;
          if (hitsAnyRoad(px, pz, 1.35) || hitsAllChurch(px, pz)) {
            pts.push(null);
            continue;
          }
          const gy = this.terrain.heightmap.getHeight(px, pz);
          pts.push(new THREE.Vector3(px, gy + 6.95, pz));
          dummy.position.set(px, gy + 3.6, pz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          poleMats.push(dummy.matrix.clone());
          dummy.position.set(px, gy + 6.9, pz);
          dummy.updateMatrix();
          armMats.push(dummy.matrix.clone());
        }
        // Connect ONLY adjacent valid poles with 2 sagging catenary wires
        const wireOffs = [-0.52, 0.52];
        for (let k = 0; k < pts.length - 1; k++) {
          const p0 = pts[k], p1 = pts[k + 1];
          if (!p0 || !p1) continue;
          for (const wo of wireOffs) {
            const ox = Math.cos(yaw) * wo;
            const oz = -Math.sin(yaw) * wo;
            const segs = 4;
            for (let s = 0; s < segs; s++) {
              const t0 = s / segs, t1 = (s + 1) / segs;
              const sag0 = 4 * t0 * (1 - t0) * 0.42;
              const sag1 = 4 * t1 * (1 - t1) * 0.42;
              wireVerts.push(
                p0.x + (p1.x - p0.x) * t0 + ox, p0.y + (p1.y - p0.y) * t0 - sag0, p0.z + (p1.z - p0.z) * t0 + oz,
                p0.x + (p1.x - p0.x) * t1 + ox, p0.y + (p1.y - p0.y) * t1 - sag1, p0.z + (p1.z - p0.z) * t1 + oz
              );
            }
          }
        }
      }
    }
    if (poleMats.length > 0) {
      const pi = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.08, 0.14, 7.2, 6), this.utilityPoleMat, poleMats.length);
      const ai = new THREE.InstancedMesh(new THREE.BoxGeometry(1.3, 0.08, 0.08), this.darkIronMat, armMats.length);
      for (let i = 0; i < poleMats.length; i++) {
        pi.setMatrixAt(i, poleMats[i]);
        ai.setMatrixAt(i, armMats[i]);
      }
      pi.instanceMatrix.needsUpdate = true;
      ai.instanceMatrix.needsUpdate = true;
      parent.add(pi, ai);
    }
    if (wireVerts.length > 0) {
      const wGeo = new THREE.BufferGeometry();
      wGeo.setAttribute('position', new THREE.Float32BufferAttribute(wireVerts, 3));
      parent.add(new THREE.LineSegments(wGeo, this.wireMat));
    }
  }

  /** Wooden benches & black ribbed trash bins along central street sidewalks (matching «Зимний Курск»!) */
  private addChunkSidewalkFurniture(roads: RoadRec[], parent: THREE.Group): void {
    const bMats: THREE.Matrix4[] = [];
    const tMats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    for (const r of roads) {
      if (!['primary', 'secondary', 'tertiary'].includes(r.k)) continue;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 34) continue;
        const nx = -(bz - az) / len, nz = (bx - ax) / len;
        const yaw = Math.atan2(bx - ax, bz - az);
        const count = Math.floor(len / 44);
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / Math.max(1, count);
          const side = k % 2 === 0 ? 1 : -1;
          const off = r.w * 0.5 * 1.2 + 1.85;
          const fx = ax + (bx - ax) * t + nx * side * off;
          const fz = az + (bz - az) * t + nz * side * off;
          const gy = this.terrain.heightmap.getHeight(fx, fz) + 0.12;
          dummy.position.set(fx, gy + 0.42, fz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          bMats.push(dummy.matrix.clone());

          const tx = fx + ((bx - ax) / len) * 1.45;
          const tz = fz + ((bz - az) / len) * 1.45;
          dummy.position.set(tx, gy + 0.36, tz);
          dummy.updateMatrix();
          tMats.push(dummy.matrix.clone());
        }
      }
    }
    if (bMats.length > 0) {
      if (!this.sidewalkBenchGeo) {
        // Real multi-part slatted wooden bench merged into 1 shared geometry (0 extra draw calls!)
        const parts: THREE.BufferGeometry[] = [];
        const addP = (g: THREE.BufferGeometry, tx: number, ty: number, tz: number, rz = 0) => {
          if (rz) g.rotateZ(rz);
          g.translate(tx, ty, tz);
          const n = g.index ? g.toNonIndexed() : g;
          if (n !== g) g.dispose();
          parts.push(n);
        };
        // Slatted seat
        addP(new THREE.BoxGeometry(0.18, 0.06, 1.85), -0.14, 0.02, 0);
        addP(new THREE.BoxGeometry(0.18, 0.06, 1.85), 0.10, 0.02, 0);
        // Angled slatted backrest
        addP(new THREE.BoxGeometry(0.06, 0.18, 1.85), 0.24, 0.28, 0, -0.16);
        addP(new THREE.BoxGeometry(0.06, 0.18, 1.85), 0.27, 0.48, 0, -0.16);
        // Side leg supports
        addP(new THREE.BoxGeometry(0.46, 0.42, 0.08), 0.0, -0.20, -0.78);
        addP(new THREE.BoxGeometry(0.46, 0.42, 0.08), 0.0, -0.20, 0.78);
        this.sidewalkBenchGeo = mergeGeometries(parts, false);
        parts.forEach((p) => p.dispose());
      }
      const bi = new THREE.InstancedMesh(this.sidewalkBenchGeo!, this.woodMat, bMats.length);
      for (let i = 0; i < bMats.length; i++) bi.setMatrixAt(i, bMats[i]);
      bi.instanceMatrix.needsUpdate = true;
      bi.castShadow = true;
      parent.add(bi);
    }
    if (tMats.length > 0) {
      const ti = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.2, 0.17, 0.68, 8), this.darkIronMat, tMats.length);
      for (let i = 0; i < tMats.length; i++) ti.setMatrixAt(i, tMats[i]);
      ti.instanceMatrix.needsUpdate = true;
      parent.add(ti);
    }
  }

  /** Upgraded authentic Russian village bus stop pavilion (slate steel, frosted glass, thick snow roof, 138 sign & schedule!) */
  private addBusStop(x: number, z: number, parent: THREE.Group): void {
    const gy = this.terrain.heightmap.getHeight(x, z);
    const g = new THREE.Group();
    g.position.set(x, gy, z);
    const frameMat = this.darkIronMat;
    const frostedMat = new THREE.MeshStandardMaterial({
      color: 0xc2d0dc,
      transparent: true,
      opacity: 0.56,
      roughness: 0.42,
      metalness: 0.12,
    });
    const frameGeos: THREE.BufferGeometry[] = [];
    for (const [px, pz] of [[-1.95, -0.86], [0, -0.86], [1.95, -0.86], [-1.95, 0.86], [1.95, 0.86]]) {
      const p = new THREE.BoxGeometry(0.1, 2.42, 0.1);
      p.translate(px, 1.21, pz);
      frameGeos.push(p.index ? p.toNonIndexed() : p);
    }
    for (const bx of [-1.25, 0.85]) {
      const leg = new THREE.BoxGeometry(0.08, 0.48, 0.36);
      leg.translate(bx, 0.24, -0.36);
      frameGeos.push(leg.index ? leg.toNonIndexed() : leg);
    }
    const mergedFrame = mergeGeometries(frameGeos, false);
    frameGeos.forEach((fg) => fg.dispose());
    if (mergedFrame) g.add(new THREE.Mesh(mergedFrame, frameMat));

    const bodyBack = new THREE.BoxGeometry(3.85, 1.98, 0.08);
    bodyBack.translate(0, 1.18, -0.86);
    const bodyRoof = new THREE.BoxGeometry(4.3, 0.14, 2.15);
    bodyRoof.translate(0, 2.44, 0);
    const nBack = bodyBack.index ? bodyBack.toNonIndexed() : bodyBack;
    const nRoof = bodyRoof.index ? bodyRoof.toNonIndexed() : bodyRoof;
    const mergedShell = mergeGeometries([nBack, nRoof], false);
    nBack.dispose(); nRoof.dispose();
    if (mergedShell) {
      const shell = new THREE.Mesh(mergedShell, this.busStopMat);
      shell.castShadow = true;
      g.add(shell);
    }
    for (const sx of [-1.95, 1.95]) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.9, 1.6), frostedMat);
      side.position.set(sx, 1.15, 0);
      g.add(side);
    }
    // Warm overhead evening shelter lamp globe inside bus stop canopy!
    const shelterLamp = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), this.lighting.getLampGlobeMaterial());
    shelterLamp.position.set(0, 2.32, 0);
    g.add(shelterLamp);
    const snow = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.14, 2.05), this.fenceSnowMat);
    snow.position.set(0, 2.57, 0);
    g.add(snow);
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.38, 0.06), this.busStopSignMat);
    signBoard.position.set(0, 2.44, 1.09);
    g.add(signBoard);
    const schedBoard = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 0.58), this.busScheduleMat);
    schedBoard.position.set(1.05, 1.48, -0.8);
    g.add(schedBoard);
    const bench = new THREE.Mesh(new THREE.BoxGeometry(2.85, 0.1, 0.44), this.woodMat);
    bench.position.set(-0.2, 0.5, -0.36);
    g.add(bench);
    parent.add(g);
  }

  private addChunkParkedCars(cx: number, cz: number, roads: RoadRec[], landuses: LanduseRec[], parent: THREE.Group): void {
    if (this.parkedCarProtos.length === 0) return;
    const isLow = window.innerWidth < 768;
    const maxPerLot = isLow ? 1 : 2;
    const maxCurb = isLow ? 0 : 3;
    // 1. Place authentic snow-dusted VAZ-2107 cars neatly inside real OSM parking lots
    for (const l of landuses) {
      if (l.k !== 'parking' || l.p.length < 3) continue;
      let px = 0, pz = 0;
      for (const [x, z] of l.p) { px += x; pz += z; }
      px /= l.p.length; pz /= l.p.length;
      const baseYaw = hash2d(pz, px) * Math.PI * 2;
      for (let k = 0; k < maxPerLot; k++) {
        const ox = Math.cos(baseYaw) * (k * 3.1 - 1.5);
        const oz = Math.sin(baseYaw) * (k * 3.1 - 1.5);
        const cxp = px + ox, czp = pz + oz;
        if (
          Math.hypot(cxp + 29.1, czp + 36.2) < 24 ||
          Math.hypot(cxp - 1039.8, czp - 18.9) < 22 ||
          Math.hypot(cxp - 6.1, czp - 152.4) < 34 ||
          Math.hypot(cxp - 686.9, czp + 267.6) < 22
        ) continue;
        const proto = this.parkedCarProtos[Math.floor(hash2d(cxp, czp) * this.parkedCarProtos.length)];
        const car = proto.clone();
        car.position.set(cxp, this.terrain.heightmap.getHeight(cxp, czp) + 0.05, czp);
        car.rotation.y = baseYaw + Math.PI * 0.5;
        parent.add(car);
      }
    }
    // 2. Curbside Russian cars cleanly off intersections, crosswalks, spawn & monuments
    let placed = 0;
    for (const r of roads) {
      if (placed >= maxCurb || !['primary', 'secondary', 'tertiary', 'residential'].includes(r.k)) continue;
      if (r.p.length < 2) continue;
      const seed = hash2d(cx * 31 + placed, cz * 17 + r.p[0][0]);
      if (seed < 0.28) continue;
      const [ax, az] = r.p[0], [bx, bz] = r.p[1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 28) continue;
      const nx = -(bz - az) / len, nz = (bx - ax) / len;
      const side = placed % 2 === 0 ? 1 : -1;
      const px = ax + (bx - ax) * 0.5 + nx * side * (r.w * 0.5 * 1.2 + 1.15);
      const pz = az + (bz - az) * 0.5 + nz * side * (r.w * 0.5 * 1.2 + 1.15);
      if (Math.hypot(px + 29.1, pz + 36.2) < 24 || Math.hypot(px - 1039.8, pz - 18.9) < 22) continue;
      const proto = this.parkedCarProtos[Math.floor(seed * this.parkedCarProtos.length)];
      const car = proto.clone();
      car.position.set(px, this.terrain.heightmap.getHeight(px, pz) + 0.06, pz);
      car.rotation.y = Math.atan2(bx - ax, bz - az) + (seed - 0.5) * 0.14;
      parent.add(car);
      placed++;
    }
  }

  /** Low snow-dusted winter shrubs & sculpted snowdrift mounds filling empty yards & roadside aprons (2 draw calls/chunk!) */
  private addChunkShrubsAndDrifts(cx: number, cz: number, data: ChunkData, parent: THREE.Group): void {
    const isLow = window.innerWidth < 768;
    const shrubCount = isLow ? 6 : 22;
    const driftCount = isLow ? 0 : 12;
    const x0 = cx * this.chunkSize;
    const z0 = cz * this.chunkSize;

    const bBoxes = data.b.map((b) => {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of b.p) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      return { minX, maxX, minZ, maxZ };
    });

    const isBlocked = (px: number, pz: number, roadPad: number): boolean => {
      // Keep central Main Square memorial & festive spruce plaza clean (no random round white bush domes!)
      if (px >= -2 && px <= 38 && pz >= -36 && pz <= 0) return true;
      for (const r of data.r) {
        for (let i = 0; i < r.p.length - 1; i++) {
          const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.1 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if (Math.hypot(px - (ax + t * dx), pz - (az + t * dz)) < r.w * 0.5 + roadPad) return true;
        }
      }
      for (const bb of bBoxes) {
        if (px >= bb.minX - 1.4 && px <= bb.maxX + 1.4 && pz >= bb.minZ - 1.4 && pz <= bb.maxZ + 1.4) return true;
      }
      return false;
    };

    const dummy = new THREE.Object3D();
    const sMats: THREE.Matrix4[] = [];
    for (let i = 0; i < shrubCount; i++) {
      const h1 = hash2d(cx * 131 + i * 29, cz * 71 + i * 13);
      const h2 = hash2d(cx * 61 + i * 17, cz * 107 + i * 31);
      const px = x0 + h1 * this.chunkSize;
      const pz = z0 + h2 * this.chunkSize;
      if (isBlocked(px, pz, 2.8)) continue;
      const gy = this.terrain.heightmap.getHeight(px, pz);
      dummy.position.set(px, gy + 0.22, pz);
      dummy.rotation.set(0, h1 * Math.PI * 2, 0);
      const sc = 0.65 + hash2d(px, pz) * 0.55;
      dummy.scale.set(sc * 1.1, sc * 0.58, sc * 1.1);
      dummy.updateMatrix();
      sMats.push(dummy.matrix.clone());
    }
    if (sMats.length > 0) {
      const shGeo = new THREE.DodecahedronGeometry(0.68, 1);
      const pos = shGeo.attributes.position;
      const cols = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const t = Math.max(0, Math.min(1, (pos.getY(i) + 0.28) / 0.92));
        // Rich dark winter shrub twigs -> subtle frost-dusted upper tips (no bright white egg blobs!)
        cols[i * 3] = 0.16 + t * 0.54;
        cols[i * 3 + 1] = 0.17 + t * 0.57;
        cols[i * 3 + 2] = 0.15 + t * 0.62;
      }
      shGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      const si = new THREE.InstancedMesh(
        shGeo,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.02 }),
        sMats.length
      );
      for (let i = 0; i < sMats.length; i++) si.setMatrixAt(i, sMats[i]);
      si.instanceMatrix.needsUpdate = true;
      si.receiveShadow = true;
      parent.add(si);
    }

    const dMats: THREE.Matrix4[] = [];
    for (let i = 0; i < driftCount; i++) {
      const h1 = hash2d(cx * 47 + i * 37, cz * 89 + i * 19);
      const h2 = hash2d(cx * 73 + i * 23, cz * 59 + i * 41);
      const px = x0 + h1 * this.chunkSize;
      const pz = z0 + h2 * this.chunkSize;
      if (isBlocked(px, pz, 3.4)) continue;
      const gy = this.terrain.heightmap.getHeight(px, pz);
      dummy.position.set(px, gy - 0.04, pz);
      dummy.rotation.set(0, h2 * Math.PI * 2, 0);
      const sc = 0.85 + hash2d(pz, px) * 0.65;
      dummy.scale.set(3.6 * sc, 0.14 * sc, 2.1 * sc);
      dummy.updateMatrix();
      dMats.push(dummy.matrix.clone());
    }
    if (dMats.length > 0) {
      const drGeo = new THREE.SphereGeometry(1, 8, 6);
      const di = new THREE.InstancedMesh(drGeo, this.terrain.roadMats.curbSnow, dMats.length);
      for (let i = 0; i < dMats.length; i++) di.setMatrixAt(i, dMats[i]);
      di.instanceMatrix.needsUpdate = true;
      di.receiveShadow = true;
      parent.add(di);
    }
  }

  private generateTreesForChunk(cx: number, cz: number, data: ChunkData): TreePlacement[] {
    const out: TreePlacement[] = [];
    const x0 = cx * this.chunkSize;
    const z0 = cz * this.chunkSize;
    const targetCount = data.b.length > 20 ? 38 : 56;

    // Precompute exact bounding boxes for all buildings so zero trees ever spawn inside roofs!
    const bBoxes = data.b.map((b) => {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of b.p) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      return { minX, maxX, minZ, maxZ, p: b.p };
    });

    const nearRoadOrBld = (tx: number, tz: number): boolean => {
      for (const r of data.r) {
        for (let i = 0; i < r.p.length - 1; i++) {
          const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.1 ? Math.max(0, Math.min(1, ((tx - ax) * dx + (tz - az) * dz) / l2)) : 0;
          if (Math.hypot(tx - (ax + t * dx), tz - (az + t * dz)) < r.w * 0.5 + 3.6) return true;
        }
      }
      for (const bb of bBoxes) {
        if (tx >= bb.minX - 4.2 && tx <= bb.maxX + 4.2 && tz >= bb.minZ - 4.2 && tz <= bb.maxZ + 4.2) return true;
        if (pointInPoly(tx, tz, bb.p)) return true;
      }
      return false;
    };

    // Extra dense trees inside actual OSM wood/scrub groves!
    for (const l of data.l) {
      if (l.k !== 'wood' && l.k !== 'scrub' && l.k !== 'forest') continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of l.p) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      for (let i = 0; i < 18; i++) {
        const tx = minX + hash2d(minX + i * 23, minZ + i * 11) * (maxX - minX);
        const tz = minZ + hash2d(maxX + i * 7, maxZ + i * 19) * (maxZ - minZ);
        if (!pointInPoly(tx, tz, l.p) || nearRoadOrBld(tx, tz)) continue;
        out.push({
          x: tx,
          y: this.terrain.heightmap.getHeight(tx, tz),
          z: tz,
          scale: 0.95 + hash2d(tx, tz) * 0.65,
          rotY: hash2d(tz, tx) * Math.PI * 2,
          kind: hash2d(tx * 2, tz * 3) > 0.42 ? 'birch' : 'spruce',
        });
      }
    }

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
