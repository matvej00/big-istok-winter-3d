import * as THREE from 'three';
import type { LanduseRec, RoadRec, WaterRec } from '../types/world';
import { Heightmap, TERRAIN_GRID } from './Heightmap';
import type { PlanarRoadReflector } from '../engine/PlanarRoadReflector';
import { assetUrl } from '../utils/yield';
import { loadImageResilient, loadTextureResilient, loadTextureSyncPlaceholder } from '../utils/net';

export function ensureCCW2D(pts: [number, number][]): [number, number][] {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area < 0 ? [...pts].reverse() : pts;
}

export interface RoadMaterialSet {
  asphaltRoad: THREE.MeshStandardMaterial;
  snowTrack: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  parking: THREE.MeshStandardMaterial;
  curbSnow: THREE.MeshStandardMaterial;
  curbConcrete: THREE.MeshStandardMaterial;
  snowBank: THREE.MeshStandardMaterial;
  ice: THREE.MeshStandardMaterial;
  plaza: THREE.MeshStandardMaterial;
  railBed: THREE.MeshStandardMaterial;
}

/**
 * Photorealistic Russian winter terrain & road system built on the EXACT shared TERRAIN_GRID
 * (0.000 m height mismatch between CANNON.Heightfield and rendered ground/roads!).
 */
export class TerrainSystem {
  readonly heightmap: Heightmap;
  readonly roadMats: RoadMaterialSet;
  readonly terrainMesh: THREE.Mesh;
  readonly waterMat: THREE.MeshStandardMaterial;
  private readonly maxAniso: number;
  private readonly isMobile: boolean;
  private readonly reflUniforms = {
    uReflTex: { value: null as THREE.Texture | null },
    uReflMatrix: { value: new THREE.Matrix4() },
    uReflStrength: { value: 0.0 },
    uIsEvening: { value: 0.0 },
  };
  private baseDayReflStrength = 0.68;
  private isEveningMode = false;

  private constructor(
    heightmap: Heightmap,
    roadMats: RoadMaterialSet,
    terrainMesh: THREE.Mesh,
    maxAniso: number,
    isMobile: boolean
  ) {
    this.heightmap = heightmap;
    this.roadMats = roadMats;
    this.terrainMesh = terrainMesh;
    this.waterMat = roadMats.ice;
    this.maxAniso = maxAniso;
    this.isMobile = isMobile;
  }

  static async create(heightmap: Heightmap, renderer: THREE.WebGLRenderer, isMobile = false): Promise<TerrainSystem> {
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    void assetUrl;

    // Load core terrain, snow & icy road PBR textures through VPN-resilient concurrency-limited queue!
    const [
      aspImg,
      snowImg,
      brickPaveImg,
      snowDiff,
      snowNor,
      snowRough,
      roadDiff,
      roadNor,
      roadRough,
      roadAlpha,
      plazaDiff,
      plazaNor,
      plazaRough,
    ] = await Promise.all([
      loadImageResilient('textures/pbr/asphalt_02_diff.webp'),
      loadImageResilient('textures/pbr/snow_02_diff.webp'),
      loadImageResilient('textures/pbr/brick_pavement_diff.webp'),
      loadTextureResilient('textures/pbr/snow_02_diff.webp', { srgb: true, repeat: [220, 220], aniso: maxAniso, fallbackHex: '#e6eef6' }),
      loadTextureResilient('textures/pbr/snow_02_nor.webp', { srgb: false, repeat: [220, 220], aniso: maxAniso, fallbackHex: '#8080ff' }),
      loadTextureResilient('textures/pbr/snow_02_rough.webp', { srgb: false, repeat: [220, 220], aniso: maxAniso, fallbackHex: '#e0e0e0' }),
      loadTextureResilient('textures/v5/road_icy_diff.webp', { srgb: true, clampS: true, aniso: maxAniso, fallbackHex: '#626c78' }),
      loadTextureResilient('textures/v5/road_icy_nor.webp', { srgb: false, clampS: true, aniso: maxAniso, fallbackHex: '#8080ff' }),
      loadTextureResilient('textures/v5/road_icy_rough.webp', { srgb: false, clampS: true, aniso: maxAniso, fallbackHex: '#606060' }),
      loadTextureResilient('textures/v5/road_icy_alpha.webp', { srgb: false, clampS: true, aniso: maxAniso, fallbackHex: '#ffffff' }),
      loadTextureResilient('textures/v5/snow_sidewalk_diff.webp', { srgb: true, repeat: [1, 1], aniso: maxAniso, fallbackHex: '#dce4ee' }),
      loadTextureResilient('textures/v5/snow_sidewalk_nor.webp', { srgb: false, repeat: [1, 1], aniso: maxAniso, fallbackHex: '#8080ff' }),
      loadTextureResilient('textures/v5/snow_sidewalk_rough.webp', { srgb: false, repeat: [1, 1], aniso: maxAniso, fallbackHex: '#d8d8d8' }),
    ]);

    const loadTiled = (path: string, rx: number, ry: number, srgb = true): THREE.Texture =>
      loadTextureSyncPlaceholder(path, { srgb, repeat: [rx, ry], aniso: maxAniso, fallbackHex: srgb ? '#9aa4ae' : '#8080ff' });
    const trackMaps = TerrainSystem.buildWinterRoadMaps(aspImg, snowImg, maxAniso, false);

    const roadMats: RoadMaterialSet = {
      asphaltRoad: new THREE.MeshStandardMaterial({
        color: 0xeef3f8, // sleek wet slate-blue wheel ruts + crisp salted snow shoulders
        map: roadDiff,
        normalMap: roadNor,
        normalScale: new THREE.Vector2(0.22, 0.22),
        roughnessMap: roadRough,
        alphaMap: roadAlpha,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        roughness: 1.0,
        metalness: 0.10,
        envMapIntensity: 0.65,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
      }),
      snowTrack: new THREE.MeshStandardMaterial({
        color: 0xe8eff6,
        map: trackMaps.diff,
        roughnessMap: trackMaps.rough,
        alphaMap: trackMaps.alpha,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        roughness: 1.0,
        metalness: 0.06,
        envMapIntensity: 1.05,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -6,
      }),
      sidewalk: new THREE.MeshStandardMaterial({
        map: plazaDiff,
        normalMap: plazaNor,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: plazaRough,
        roughness: 1.0,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      }),
      parking: new THREE.MeshStandardMaterial({
        color: 0xc2ccd6,
        map: loadTiled('textures/pbr/asphalt_snow_diff.webp', 1, 1, true),
        roughness: 0.56,
        metalness: 0.12,
        envMapIntensity: 1.25,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      }),
      curbSnow: new THREE.MeshStandardMaterial({
        color: 0xeef3f8,
        map: snowDiff,
        roughness: 0.86,
        metalness: 0.02,
      }),
      curbConcrete: new THREE.MeshStandardMaterial({
        color: 0x8c939b,
        map: loadTiled('textures/pbr/plastered_wall_02_diff.webp', 4, 1, true),
        roughness: 0.90,
        metalness: 0.04,
      }),
      snowBank: new THREE.MeshStandardMaterial({
        color: 0xe9f1fa,
        roughness: 0.85,
        metalness: 0.02,
      }),
      ice: new THREE.MeshStandardMaterial({
        color: 0x7b96b0,
        map: snowDiff,
        roughness: 0.18,
        metalness: 0.22,
        transparent: true,
        envMapIntensity: 1.85,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      }),
      plaza: new THREE.MeshStandardMaterial({
        map: plazaDiff,
        normalMap: plazaNor,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: plazaRough,
        roughness: 1.0,
        metalness: 0.04,
        envMapIntensity: 1.05,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      }),
      railBed: new THREE.MeshStandardMaterial({
        color: 0x5c5349,
        roughness: 0.95,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -3,
      }),
    };
    void brickPaveImg;
    void TerrainSystem.buildSnowBrickPaving;

    // 4. Build visual terrain mesh EXACTLY matching CANNON.Heightfield vertices AND triangle split!
    // CANNON.Heightfield splits each cell (i,j) along diagonal (i+1,j) -- (i,j+1) (u+v <= 1),
    // whereas THREE.PlaneGeometry rotated -PI/2 splits along the OPPOSITE diagonal (causing 0.3-0.8m
    // snow bumps cutting through roads & sinking wheels!). Building indexed geometry directly
    // guarantees 0.000 m mathematical identity across physics, ground, roads, and shadows!
    const { startX, startZ, elemSize, gridN } = TERRAIN_GRID;
    const vertCount = gridN * gridN;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Float32Array(vertCount * 3);
    const col = new THREE.Color();

    for (let i = 0; i < gridN; i++) {
      const vx = startX + i * elemSize;
      for (let j = 0; j < gridN; j++) {
        const vz = startZ - j * elemSize;
        const vy = heightmap.gridMatrix[i][j];
        const vi = i * gridN + j;
        positions[vi * 3] = vx;
        positions[vi * 3 + 1] = vy;
        positions[vi * 3 + 2] = vz;
        uvs[vi * 2] = i / (gridN - 1);
        uvs[vi * 2 + 1] = j / (gridN - 1);
        const elevT = Math.max(0, Math.min(1, (vy + 6) / 20));
        col.setRGB(0.9 + elevT * 0.07, 0.93 + elevT * 0.05, 0.97 + elevT * 0.02);
        colors[vi * 3] = col.r;
        colors[vi * 3 + 1] = col.g;
        colors[vi * 3 + 2] = col.b;
      }
    }

    const triCount = (gridN - 1) * (gridN - 1) * 2;
    const indices = new Uint32Array(triCount * 3);
    let ptr = 0;
    for (let i = 0; i < gridN - 1; i++) {
      for (let j = 0; j < gridN - 1; j++) {
        const i00 = i * gridN + j;
        const i10 = (i + 1) * gridN + j;
        const i01 = i * gridN + (j + 1);
        const i11 = (i + 1) * gridN + (j + 1);
        // CCW upward (+Y) AND exact u+v<=1 split matching CANNON.Heightfield!
        indices[ptr++] = i00;
        indices[ptr++] = i10;
        indices[ptr++] = i01;
        indices[ptr++] = i10;
        indices[ptr++] = i11;
        indices[ptr++] = i01;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      map: snowDiff,
      normalMap: snowNor,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: snowRough,
      roughness: 0.86,
      metalness: 0.02,
      vertexColors: true,
    });

    const terrainMesh = new THREE.Mesh(geo, terrainMat);
    terrainMesh.receiveShadow = true;
    terrainMesh.name = 'BolshoyIstokTerrain';

    const ts = new TerrainSystem(heightmap, roadMats, terrainMesh, maxAniso, isMobile);
    ts.patchWetRoadShader();
    ts.patchSnowTerrainShader(terrainMat);
    ts.patchSnowPavingShader(roadMats.sidewalk, 'sw');
    ts.patchSnowPavingShader(roadMats.plaza, 'plz');
    ts.patchFrozenRiverShader(roadMats.ice);
    return ts;
  }

  /** Multi-scale sculptural wind-carved winter snow (заструги) & crisp sun sparkle glints! */
  private patchSnowTerrainShader(mat: THREE.MeshStandardMaterial): void {
    const isMobile = this.isMobile;
    mat.customProgramCacheKey = () => (isMobile ? 'winter-snow-macro-v12-m' : 'winter-snow-macro-v12-d');
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vSnowWPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vSnowWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vSnowWPos;
           float snHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
           float snNoise(vec2 p) {
             vec2 i = floor(p), f = fract(p);
             f = f * f * (3.0 - 2.0 * f);
             return mix(mix(snHash(i), snHash(i + vec2(1.0, 0.0)), f.x),
                        mix(snHash(i + vec2(0.0, 1.0)), snHash(i + vec2(1.0, 1.0)), f.x), f.y);
           }`
        )
        .replace(
          '#include <map_fragment>',
          isMobile
            ? `#include <map_fragment>
               float drift = snNoise(vSnowWPos.xz * 0.055) * 0.6 + snNoise(vSnowWPos.xz * 0.015 + vec2(7.3, -4.1)) * 0.4;
               diffuseColor.rgb *= mix(vec3(0.86, 0.91, 0.97), vec3(1.03, 1.01, 1.00), smoothstep(0.22, 0.78, drift));`
            : `#include <map_fragment>
               float drift1 = snNoise(vSnowWPos.xz * 0.055);
               float drift2 = snNoise(vSnowWPos.xz * 0.015 + vec2(7.3, -4.1));
               float zastrugi = snNoise(vec2(vSnowWPos.x * 0.22 + vSnowWPos.z * 0.07, vSnowWPos.z * 0.55 - vSnowWPos.x * 0.14));
               float drift = drift1 * 0.42 + drift2 * 0.30 + zastrugi * 0.28;
               vec3 coolSnow = vec3(0.84, 0.90, 0.97);
               vec3 warmSnow = vec3(1.04, 1.02, 1.00);
               diffuseColor.rgb *= mix(coolSnow, warmSnow, smoothstep(0.22, 0.78, drift));
               // Fine subtle sun glints (tiny high-freq crystals, zero blocky squares!)
               float sp = snHash(floor(vSnowWPos.xz * 18.0));
               diffuseColor.rgb += vec3(pow(sp, 42.0) * 0.22);`
        );
    };
  }

  /** Organic world-space wind-blown snow & tactile granite paver joints breaking up sidewalk/plaza tiling */
  private patchSnowPavingShader(mat: THREE.MeshStandardMaterial, tag: string): void {
    const isSidewalk = tag === 'sw';
    mat.customProgramCacheKey = () => `snow-pave-macro-v15-${tag}`;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           ${isSidewalk ? 'attribute float aSideFade;\n varying float vSideFade;' : ''}
           varying vec3 vPaveWPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           ${isSidewalk ? 'vSideFade = aSideFade;' : ''}
           vPaveWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           ${isSidewalk ? 'varying float vSideFade;' : ''}
           varying vec3 vPaveWPos;
           float pvHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
           float pvNoise(vec2 p) {
             vec2 i = floor(p), f = fract(p);
             f = f * f * (3.0 - 2.0 * f);
             return mix(mix(pvHash(i), pvHash(i + vec2(1.0, 0.0)), f.x),
                        mix(pvHash(i + vec2(0.0, 1.0)), pvHash(i + vec2(1.0, 1.0)), f.x), f.y);
           }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           vec2 tileUv = fract(vPaveWPos.xz * 1.15);
           float joint = smoothstep(0.0, 0.06, tileUv.x) * smoothstep(0.0, 0.06, tileUv.y);
           float pTileVar = pvHash(floor(vPaveWPos.xz * 1.15));
           vec3 paverTint = mix(vec3(0.68, 0.72, 0.77), vec3(0.84, 0.87, 0.91), pTileVar);
           vec3 granitePave = mix(vec3(0.46, 0.49, 0.54), paverTint, joint);
           float pDrift = pvNoise(vPaveWPos.xz * 0.14) * 0.65 + pvNoise(vPaveWPos.xz * 0.04 + vec2(3.1, -2.7)) * 0.35;
           float snowCov = smoothstep(0.28, 0.76, pDrift);
           diffuseColor.rgb = mix(diffuseColor.rgb * mix(0.84, 1.0, joint) * 0.78 + granitePave * 0.22, vec3(0.88, 0.92, 0.97), snowCov * 0.54);
           ${isSidewalk ? 'diffuseColor.rgb = mix(vec3(0.89, 0.93, 0.98), diffuseColor.rgb, smoothstep(0.0, 1.0, vSideFade));' : ''}`
        );
    };
  }

  /** Dark glossy frozen blue-slate River Iset ice with windblown snow streaks & feathered banks */
  private patchFrozenRiverShader(mat: THREE.MeshStandardMaterial): void {
    mat.customProgramCacheKey = () => 'frozen-river-iset-v5';
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vIceWPos;
           varying vec2 vIceUv;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vIceWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vIceUv = uv;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vIceWPos;
           varying vec2 vIceUv;
           float icHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
           float icNoise(vec2 p) {
             vec2 i = floor(p), f = fract(p);
             f = f * f * (3.0 - 2.0 * f);
             return mix(mix(icHash(i), icHash(i + vec2(1.0, 0.0)), f.x),
                        mix(icHash(i + vec2(0.0, 1.0)), icHash(i + vec2(1.0, 1.0)), f.x), f.y);
           }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           float snowDrift = smoothstep(0.45, 0.78, icNoise(vIceWPos.xz * vec2(0.055, 0.025)) * 0.7 + icNoise(vIceWPos.xz * 0.14) * 0.3);
           float crack = smoothstep(0.485, 0.50, abs(icNoise(vIceWPos.xz * 0.22) - 0.5));
           vec3 darkIce = vec3(0.24, 0.34, 0.44);
           vec3 snowStreak = vec3(0.86, 0.90, 0.95);
           diffuseColor.rgb = mix(darkIce, snowStreak, clamp(snowDrift * 0.72 + crack * 0.22, 0.0, 0.9));
           // Soft snow-bank edge feathering along ribbon width
           float edgeFade = smoothstep(0.0, 0.15, min(vIceUv.x, 1.0 - vIceUv.x));
           diffuseColor.a *= clamp(edgeFade, 0.0, 1.0);`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           float rDrift = smoothstep(0.45, 0.78, icNoise(vIceWPos.xz * vec2(0.055, 0.025)) * 0.7 + icNoise(vIceWPos.xz * 0.14) * 0.3);
           roughnessFactor = mix(0.12, 0.82, rDrift);`
        );
    };
  }

  /** Injects real-time 7-tap vertically elongated mirror reflections + world-space macro wetness + end feathering! */
  private patchWetRoadShader(): void {
    const uniforms = this.reflUniforms;
    const mat = this.roadMats.asphaltRoad;
    const isMobile = this.isMobile;
    mat.customProgramCacheKey = () => (isMobile ? 'wet-winter-road-v14-m' : 'wet-winter-road-v14-d');
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uReflTex = uniforms.uReflTex;
      shader.uniforms.uReflMatrix = uniforms.uReflMatrix;
      shader.uniforms.uReflStrength = uniforms.uReflStrength;
      shader.uniforms.uIsEvening = uniforms.uIsEvening;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute float aEndFade;
           uniform mat4 uReflMatrix;
           varying vec4 vReflCoord;
           varying vec3 vWorldPosW;
           varying vec2 vRoadUv;
           varying float vEndFade;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vec4 wpRefl = modelMatrix * vec4(transformed, 1.0);
           vWorldPosW = wpRefl.xyz;
           vReflCoord = uReflMatrix * wpRefl;
           vRoadUv = uv;
           vEndFade = aEndFade;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uReflTex;
           uniform float uReflStrength;
           uniform float uIsEvening;
           varying vec4 vReflCoord;
           varying vec3 vWorldPosW;
           varying vec2 vRoadUv;
           varying float vEndFade;
           float roadHash(vec2 p) {
             return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
           }
           float roadMacroNoise(vec2 p) {
             vec2 i = floor(p);
             vec2 f = fract(p);
             f = f * f * (3.0 - 2.0 * f);
             float a = roadHash(i);
             float b = roadHash(i + vec2(1.0, 0.0));
             float c = roadHash(i + vec2(0.0, 1.0));
             float d = roadHash(i + vec2(1.0, 1.0));
             return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
           }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           float edgeNoise = roadMacroNoise(vWorldPosW.xz * 0.075) * 0.65 + roadMacroNoise(vWorldPosW.xz * 0.21 + vec2(4.2, -3.1)) * 0.35;
           float edgeDist = abs(vRoadUv.x - 0.5);
           float encro = smoothstep(0.30, 0.46, edgeDist + (edgeNoise - 0.5) * 0.14);
           diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.80, 0.86), encro * 0.42);`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           roughnessFactor = mix(roughnessFactor, 0.92, encro * 0.55);`
        )
        .replace(
          '#include <alphamap_fragment>',
          `#include <alphamap_fragment>
           diffuseColor.a *= vEndFade;`
        )
        .replace(
          '#include <opaque_fragment>',
          `float macroWet = roadMacroNoise(vWorldPosW.xz * 0.14);
           float microGrit = ${isMobile ? '0.5' : 'roadMacroNoise(vWorldPosW.xz * 2.6)'};
           if (uReflStrength > 0.01 && vReflCoord.w > 0.05) {
             vec2 ruv = vReflCoord.xy / max(0.0001, vReflCoord.w);
             float ripple = sin(vWorldPosW.x * 1.4 + vWorldPosW.z * 1.1) * 0.0008;
             // Tight razor-crisp frosted-ice 7-tap vertical reflection blur (liquid-wet reflections!)
             vec3 rc = texture2D(uReflTex, clamp(ruv + vec2(ripple,  0.0000), 0.002, 0.998)).rgb * 0.24;
             rc += texture2D(uReflTex, clamp(ruv + vec2(ripple,  0.0038), 0.002, 0.998)).rgb * 0.16;
             rc += texture2D(uReflTex, clamp(ruv + vec2(ripple, -0.0038), 0.002, 0.998)).rgb * 0.16;
             rc += texture2D(uReflTex, clamp(ruv + vec2(ripple,  0.0088), 0.002, 0.998)).rgb * 0.12;
             rc += texture2D(uReflTex, clamp(ruv + vec2(ripple, -0.0088), 0.002, 0.998)).rgb * 0.12;
             rc += texture2D(uReflTex, clamp(ruv + vec2(ripple,  0.0155), 0.002, 0.998)).rgb * 0.10;
             rc += texture2D(uReflTex, clamp(ruv + vec2(ripple, -0.0155), 0.002, 0.998)).rgb * 0.10;
             float roughMod = clamp(roughnessFactor + (microGrit - 0.5) * 0.10, 0.06, 0.96);
             float wetMask = smoothstep(0.74, 0.08, roughMod) * mix(0.72, 1.18, macroWet);
             float fres = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 2.0);
             float maxMix = mix(0.17, 0.84, uIsEvening);
             float boost = mix(1.06, 1.72, uIsEvening);
             float mixAmt = clamp(wetMask * (0.28 + 0.50 * fres) * uReflStrength, 0.0, maxMix);
             outgoingLight = mix(outgoingLight, rc * boost, mixAmt);
             // Deep cobalt twilight Fresnel sheen on dark wet ice between streetlamps
             outgoingLight += vec3(0.06, 0.09, 0.16) * fres * uIsEvening * wetMask * 0.48;
           }
           // Subtle macro asphalt tone breakup + crusty salt-slush edge sparkle on desktop!
           outgoingLight *= mix(0.91, 1.09, macroWet) * mix(0.95, 1.05, microGrit);
           ${isMobile ? '' : 'float edgeCrust = smoothstep(0.18, 0.45, roughnessFactor) * (1.0 - smoothstep(0.55, 0.85, roughnessFactor)); outgoingLight += vec3(0.055, 0.052, 0.048) * edgeCrust * smoothstep(0.52, 0.86, microGrit);'}
           float rutLuma = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
           outgoingLight = mix(outgoingLight, outgoingLight * 1.24 + vec3(0.03, 0.04, 0.055), (1.0 - uIsEvening) * smoothstep(0.26, 0.04, rutLuma) * 0.36);
           #include <opaque_fragment>`
        );
    };
  }

  /** Binds live PlanarRoadReflector render target to the wet road shader */
  bindPlanarReflector(reflector: PlanarRoadReflector, strength = 0.88): void {
    this.reflUniforms.uReflTex.value = reflector.texture;
    this.reflUniforms.uReflMatrix.value = reflector.matrix;
    this.baseDayReflStrength = strength;
    this.reflUniforms.uReflStrength.value = this.isEveningMode
      ? Math.min(1.16, this.baseDayReflStrength * 1.30)
      : this.baseDayReflStrength * 0.44;
  }

  setEvening(isEvening: boolean): void {
    this.isEveningMode = isEvening;
    this.reflUniforms.uIsEvening.value = isEvening ? 1.0 : 0.0;
    this.reflUniforms.uReflStrength.value = isEvening
      ? Math.min(1.16, this.baseDayReflStrength * 1.30)
      : this.baseDayReflStrength * 0.44;
    this.roadMats.asphaltRoad.envMapIntensity = isEvening ? 1.55 : 0.65;
  }

  /** Set dynamic CubeCamera envMap on glossy wet winter roads so buildings & lights reflect on wheel tracks! */
  setEnvironmentMap(envMap: THREE.Texture | null): void {
    this.roadMats.asphaltRoad.envMap = envMap;
    this.roadMats.asphaltRoad.needsUpdate = true;
    this.roadMats.parking.envMap = envMap;
    this.roadMats.parking.needsUpdate = true;
    this.roadMats.ice.envMap = envMap;
    this.roadMats.ice.needsUpdate = true;
  }

  /** Composites Poly Haven asphalt_02 + snow_02 into realistic Russian winter slushy reflective road! */
  private static buildWinterRoadMaps(
    aspImg: HTMLImageElement | null,
    snowImg: HTMLImageElement | null,
    aniso: number,
    isMainAsphalt: boolean
  ): { diff: THREE.CanvasTexture; rough: THREE.CanvasTexture; alpha: THREE.CanvasTexture } {
    const W = 512;
    const H = 512;

    const cDiff = document.createElement('canvas');
    cDiff.width = W;
    cDiff.height = H;
    const dCtx = cDiff.getContext('2d')!;

    const cRough = document.createElement('canvas');
    cRough.width = W;
    cRough.height = H;
    const rCtx = cRough.getContext('2d')!;

    const cAlpha = document.createElement('canvas');
    cAlpha.width = W;
    cAlpha.height = H;
    const aCtx = cAlpha.getContext('2d')!;

    // Base fill: real asphalt photo or dark winter slate
    if (aspImg) {
      dCtx.drawImage(aspImg, 0, 0, W, H);
      dCtx.fillStyle = isMainAsphalt ? 'rgba(28,34,42,0.45)' : 'rgba(130,136,144,0.45)';
      dCtx.fillRect(0, 0, W, H);
    } else {
      dCtx.fillStyle = isMainAsphalt ? '#383e47' : '#858d97';
      dCtx.fillRect(0, 0, W, H);
    }

    // Roughness base: matte slush (0.86)
    rCtx.fillStyle = 'rgb(218,218,218)';
    rCtx.fillRect(0, 0, W, H);

    // Alpha base: solid road center, softly feather outer 13% into surrounding snowbanks
    const ag = aCtx.createLinearGradient(0, 0, W, 0);
    ag.addColorStop(0.0, '#000000');
    ag.addColorStop(0.11, '#a8a8a8');
    ag.addColorStop(0.18, '#ffffff');
    ag.addColorStop(0.82, '#ffffff');
    ag.addColorStop(0.89, '#a8a8a8');
    ag.addColorStop(1.0, '#000000');
    aCtx.fillStyle = ag;
    aCtx.fillRect(0, 0, W, H);

    // Two glossy wet/icy tire-track lanes (match «Зимний Курск» reflections!)
    const lanes = isMainAsphalt ? [0.27, 0.43, 0.57, 0.73] : [0.34, 0.66];
    for (const lx of lanes) {
      const px = lx * W;
      const rw = isMainAsphalt ? 48 : 54;
      const dg = dCtx.createLinearGradient(px - rw, 0, px + rw, 0);
      dg.addColorStop(0, 'rgba(30,36,44,0)');
      dg.addColorStop(0.5, isMainAsphalt ? 'rgba(22,28,38,0.62)' : 'rgba(60,64,72,0.52)');
      dg.addColorStop(1, 'rgba(30,36,44,0)');
      dCtx.fillStyle = dg;
      dCtx.fillRect(px - rw, 0, rw * 2, H);

      // Glossy low-roughness reflection rut (roughness ~0.13-0.22!)
      const rg = rCtx.createLinearGradient(px - rw, 0, px + rw, 0);
      rg.addColorStop(0, 'rgba(218,218,218,0)');
      rg.addColorStop(0.5, isMainAsphalt ? 'rgba(32,32,32,0.95)' : 'rgba(85,85,85,0.85)');
      rg.addColorStop(1, 'rgba(218,218,218,0)');
      rCtx.fillStyle = rg;
      rCtx.fillRect(px - rw, 0, rw * 2, H);
    }

    // Packed brownish-gray winter slush & white snow along shoulders & center crown
    let seed = isMainAsphalt ? 101 : 202;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    if (snowImg) {
      dCtx.save();
      dCtx.globalAlpha = isMainAsphalt ? 0.42 : 0.72;
      dCtx.drawImage(snowImg, 0, 0, 95, H, 0, 0, 95, H);
      dCtx.drawImage(snowImg, 0, 0, 95, H, W - 95, 0, 95, H);
      dCtx.restore();
    }

    // Center & gutter slush streaks
    for (let i = 0; i < 420; i++) {
      const band = rnd();
      const x =
        band < 0.36
          ? rnd() * W * 0.22
          : band < 0.72
            ? W - rnd() * W * 0.22
            : W * 0.47 + (rnd() - 0.5) * 44;
      const y = rnd() * H;
      const rx = 5 + rnd() * 14;
      const ry = 18 + rnd() * 52;
      const snowTint = rnd() > 0.38;
      dCtx.fillStyle = snowTint
        ? `rgba(222,232,244,${0.25 + rnd() * 0.42})`
        : `rgba(110,104,96,${0.18 + rnd() * 0.25})`;
      dCtx.beginPath();
      dCtx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      dCtx.fill();
    }

    // Subtle weathered broken white lane markings ONLY on main roads
    if (isMainAsphalt) {
      dCtx.fillStyle = 'rgba(218,224,230,0.46)';
      for (let y = 24; y < H; y += 128) {
        dCtx.fillRect(W * 0.5 - 4, y, 8, 56);
      }
      // Subtle edge lines peeking through snow
      dCtx.fillStyle = 'rgba(205,212,220,0.28)';
      dCtx.fillRect(W * 0.16, 0, 4, H);
      dCtx.fillRect(W * 0.84 - 4, 0, 4, H);
    }

    const mk = (canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = aniso;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      return tex;
    };

    return {
      diff: mk(cDiff, true),
      rough: mk(cRough, false),
      alpha: mk(cAlpha, false),
    };
  }

  /** Realistic fine red-brick paving softly dusted with winter snow (no chunky blotches!) */
  private static buildSnowBrickPaving(
    brickImg: HTMLImageElement | null,
    snowImg: HTMLImageElement | null,
    aniso: number
  ): THREE.CanvasTexture {
    const S = 512;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d')!;
    if (brickImg) {
      ctx.drawImage(brickImg, 0, 0, S, S);
      ctx.fillStyle = 'rgba(130,115,108,0.18)';
      ctx.fillRect(0, 0, S, S);
    } else {
      ctx.fillStyle = '#7e6a60';
      ctx.fillRect(0, 0, S, S);
    }
    // Fine natural winter frost dusting along seams and edges (no cow-spots!)
    let seed = 777;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    if (snowImg) {
      ctx.save();
      ctx.globalAlpha = 0.42;
      ctx.drawImage(snowImg, 0, 0, S, S);
      ctx.restore();
    }
    for (let i = 0; i < 65; i++) {
      const cx = rnd() * S;
      const cy = rnd() * S;
      const rx = 20 + rnd() * 58;
      const ry = 14 + rnd() * 40;
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, Math.max(rx, ry));
      g.addColorStop(0, `rgba(226,235,246,${0.18 + rnd() * 0.25})`);
      g.addColorStop(1, 'rgba(226,235,246,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(4, 4);
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  getAnisotropy(): number {
    return this.maxAniso;
  }

  /** Subdivides road segments every ~5m so ribbons hug the exact unified Heightfield cleanly! */
  buildRoadRibbonGeometry(road: RoadRec, widthMul = 1.0, yOffset = 0.07, featherEnds = false): THREE.BufferGeometry | null {
    const rawPts = road.p;
    if (rawPts.length < 2) return null;

    // Fine 5m subdivision guarantees roads stay smoothly above cell creases!
    const pts: [number, number][] = [rawPts[0]];
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i];
      const b = rawPts[i + 1];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(d / 5));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }

    let totalLen = 0;
    const cumD: number[] = [0];
    for (let i = 1; i < pts.length; i++) {
      totalLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      cumD.push(totalLen);
    }

    const halfW = road.w * 0.5 * widthMul;
    const positions: number[] = [];
    const uvs: number[] = [];
    const endFades: number[] = [];
    const indices: number[] = [];
    let vIdx = 0;

    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const dist = cumD[i];
      const fade = featherEnds
        ? Math.min(1.0, dist / 3.6, Math.max(0, totalLen - dist) / 3.6)
        : 1.0;

      let dx = next[0] - prev[0];
      let dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const nx = -dz;
      const nz = dx;

      const lx = curr[0] - nx * halfW;
      const lz = curr[1] - nz * halfW;
      const rx = curr[0] + nx * halfW;
      const rz = curr[1] + nz * halfW;
      const cy = this.heightmap.getHeight(curr[0], curr[1]);
      const ly = Math.max(cy - 0.08, this.heightmap.getHeight(lx, lz)) + yOffset;
      const ry = Math.max(cy - 0.08, this.heightmap.getHeight(rx, rz)) + yOffset;

      positions.push(lx, ly, lz, rx, ry, rz);
      uvs.push(0, dist / 14.0, 1, dist / 14.0);
      endFades.push(fade, fade);
      if (i > 0) {
        // CCW upward-facing (+Y) winding so roads are NEVER backface-culled!
        indices.push(vIdx - 2, vIdx - 1, vIdx, vIdx - 1, vIdx + 1, vIdx);
      }
      vIdx += 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aEndFade', new THREE.Float32BufferAttribute(endFades, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** Builds wide 2.7m snow-dusted cobblestone sidewalks flanking BOTH sides of central roads! */
  buildSidewalkStripsGeometry(
    road: RoadRec,
    widthMul = 1.2,
    otherRoads: Array<{ k: string; w: number; p: [number, number][] }> = [],
    clipBounds?: { x0: number; x1: number; z0: number; z1: number }
  ): THREE.BufferGeometry | null {
    const rawPts = road.p;
    if (rawPts.length < 2) return null;
    const pts: [number, number][] = [rawPts[0]];
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i], b = rawPts[i + 1];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(d / 6));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }

    const isSameRoad = (or: { p: [number, number][] }) =>
      or === road ||
      (or.p.length === road.p.length &&
        Math.hypot(or.p[0][0] - road.p[0][0], or.p[0][1] - road.p[0][1]) < 0.5 &&
        Math.hypot(or.p[or.p.length - 1][0] - road.p[road.p.length - 1][0], or.p[or.p.length - 1][1] - road.p[road.p.length - 1][1]) < 0.5);

    const nearIntersection = (px: number, pz: number): boolean => {
      for (const or of otherRoads) {
        if (isSameRoad(or) || or.k === 'footway' || or.k === 'path') continue;
        for (let i = 0; i < or.p.length - 1; i++) {
          const [ax, az] = or.p[i], [bx, bz] = or.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if (Math.hypot(px - (ax + t * dx), pz - (az + t * dz)) < or.w * 0.5 * 1.24 + 2.6) return true;
        }
      }
      return false;
    };

    const inClip = (px: number, pz: number) =>
      !clipBounds || (px >= clipBounds.x0 && px < clipBounds.x1 && pz >= clipBounds.z0 && pz < clipBounds.z1);

    const halfW = road.w * 0.5 * widthMul;
    const positions: number[] = [];
    const uvs: number[] = [];
    const sideFades: number[] = [];
    const indices: number[] = [];
    let vi = 0;

    for (const side of [-1, 1]) {
      const blocked: boolean[] = [];
      const rowPos: number[][] = [];
      const rowUv: number[][] = [];
      let dist = 0;
      for (let i = 0; i < pts.length; i++) {
        const curr = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        if (i > 0) dist += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
        let dx = next[0] - prev[0], dz = next[1] - prev[1];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len; dz /= len;
        const nx = -dz, nz = dx;

        const dIn = halfW + 0.18;
        const dOut = halfW + 2.85;
        const x0 = curr[0] + nx * side * dIn, z0 = curr[1] + nz * side * dIn;
        const x1 = curr[0] + nx * side * dOut, z1 = curr[1] + nz * side * dOut;
        const midX = (x0 + x1) * 0.5, midZ = (z0 + z1) * 0.5;
        blocked.push(nearIntersection(x0, z0) || nearIntersection(midX, midZ) || nearIntersection(x1, z1) || !inClip(midX, midZ));
        const y0 = this.heightmap.getHeight(x0, z0) + 0.048;
        const y1 = this.heightmap.getHeight(x1, z1) + 0.044;
        rowPos.push([x0, y0, z0, x1, y1, z1]);
        rowUv.push([0, dist / 12.0, 0.42, dist / 12.0]);
      }
      // Prune isolated <12m sidewalk stubs (prevents floating white slab behind Kooperativnaya 4!)
      this.pruneShortRuns(blocked, 3);
      for (let i = 0; i < pts.length; i++) {
        const isEnd = !blocked[i] && (i === 0 || blocked[i - 1] || i === pts.length - 1 || blocked[i + 1]);
        positions.push(...rowPos[i]);
        uvs.push(...rowUv[i]);
        sideFades.push(isEnd ? 0.0 : 1.0, isEnd ? 0.0 : 0.15);
        if (i > 0 && !blocked[i] && !blocked[i - 1]) {
          const p = vi - 2;
          if (side === 1) {
            indices.push(p, p + 1, vi, p + 1, vi + 1, vi);
          } else {
            indices.push(p, vi, p + 1, p + 1, vi, vi + 1);
          }
        }
        vi += 2;
      }
    }

    if (indices.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aSideFade', new THREE.Float32BufferAttribute(sideFades, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** Feathered plowed wet-asphalt aprons at T-junctions & crossroads (dissolves white shoulder cut-ins!) */
  buildIntersectionApronsGeometry(
    chunkRoads: RoadRec[],
    allCheckRoads: Array<{ k: string; w: number; p: [number, number][] }>,
    clipBounds: { x0: number; x1: number; z0: number; z1: number }
  ): THREE.BufferGeometry | null {
    const positions: number[] = [];
    const uvs: number[] = [];
    const endFades: number[] = [];
    const indices: number[] = [];
    const placed: Array<[number, number]> = [];
    const segs = 12;
    let baseIdx = 0;

    for (const r of chunkRoads) {
      if (!['secondary', 'tertiary', 'unclassified', 'residential'].includes(r.k) || r.p.length < 2) continue;
      for (const endPt of [r.p[0], r.p[r.p.length - 1]]) {
        const [ex, ez] = endPt;
        if (ex < clipBounds.x0 || ex >= clipBounds.x1 || ez < clipBounds.z0 || ez >= clipBounds.z1) continue;
        let hitMain: { w: number; px: number; pz: number } | null = null;
        for (const mr of allCheckRoads) {
          if (mr === r || !['primary', 'secondary', 'tertiary'].includes(mr.k)) continue;
          const mhw = mr.w * 0.5 * 1.2;
          for (let i = 0; i < mr.p.length - 1; i++) {
            const [ax, az] = mr.p[i], [bx, bz] = mr.p[i + 1];
            const dx = bx - ax, dz = bz - az;
            const l2 = dx * dx + dz * dz;
            const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((ex - ax) * dx + (ez - az) * dz) / l2)) : 0;
            const px = ax + t * dx, pz = az + t * dz;
            if (Math.hypot(ex - px, ez - pz) < mhw + 3.2) {
              hitMain = { w: mr.w, px, pz };
              break;
            }
          }
          if (hitMain) break;
        }
        if (!hitMain) continue;
        if (placed.some(([px, pz]) => Math.hypot(px - ex, pz - ez) < 9.0)) continue;
        placed.push([ex, ez]);

        const cx = (ex + hitMain.px) * 0.5;
        const cz = (ez + hitMain.pz) * 0.5;
        const rad = Math.max(4.6, hitMain.w * 0.6 * 1.18);
        const cy = this.heightmap.getHeight(cx, cz) + 0.087;
        positions.push(cx, cy, cz);
        uvs.push(0.31, 0.5);
        endFades.push(1.0);
        for (let s = 0; s <= segs; s++) {
          const ang = (s / segs) * Math.PI * 2;
          const vx = cx + Math.cos(ang) * rad;
          const vz = cz + Math.sin(ang) * rad;
          const vy = this.heightmap.getHeight(vx, vz) + 0.087;
          positions.push(vx, vy, vz);
          uvs.push(0.31 + Math.cos(ang) * 0.09, 0.5 + Math.sin(ang) * 0.09);
          endFades.push(0.0);
        }
        for (let s = 1; s <= segs; s++) {
          indices.push(baseIdx, baseIdx + s + 1, baseIdx + s);
        }
        baseIdx += segs + 2;
      }
    }

    if (indices.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aEndFade', new THREE.Float32BufferAttribute(endFades, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** Raised 3D concrete curbstones (бордюры) framing central road edges, cleanly skipping intersections! */
  buildRoadCurbsGeometry(
    road: RoadRec,
    widthMul = 1.2,
    otherRoads: Array<{ k: string; w: number; p: [number, number][] }> = [],
    clipBounds?: { x0: number; x1: number; z0: number; z1: number }
  ): THREE.BufferGeometry | null {
    const rawPts = road.p;
    if (rawPts.length < 2) return null;
    const pts: [number, number][] = [rawPts[0]];
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i], b = rawPts[i + 1];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(d / 6));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }

    const isSameRoad = (or: { p: [number, number][] }) =>
      or === road ||
      (or.p.length === road.p.length &&
        Math.hypot(or.p[0][0] - road.p[0][0], or.p[0][1] - road.p[0][1]) < 0.5 &&
        Math.hypot(or.p[or.p.length - 1][0] - road.p[road.p.length - 1][0], or.p[or.p.length - 1][1] - road.p[road.p.length - 1][1]) < 0.5);

    const nearIntersection = (px: number, pz: number): boolean => {
      for (const or of otherRoads) {
        if (isSameRoad(or) || or.k === 'footway' || or.k === 'path') continue;
        for (let i = 0; i < or.p.length - 1; i++) {
          const [ax, az] = or.p[i], [bx, bz] = or.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if (Math.hypot(px - (ax + t * dx), pz - (az + t * dz)) < or.w * 0.5 * 1.24 + 2.6) return true;
        }
      }
      return false;
    };

    const inClip = (px: number, pz: number) =>
      !clipBounds || (px >= clipBounds.x0 && px < clipBounds.x1 && pz >= clipBounds.z0 && pz < clipBounds.z1);

    const halfW = road.w * 0.5 * widthMul;
    const dIn = halfW + 0.02;
    const dOut = halfW + 0.20;
    const curbH = 0.16;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    let vi = 0;

    for (const side of [-1, 1]) {
      const blocked: boolean[] = [];
      const rowPos: number[][] = [];
      const rowUv: number[][] = [];
      let dist = 0;
      for (let i = 0; i < pts.length; i++) {
        const curr = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        if (i > 0) dist += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
        let dx = next[0] - prev[0], dz = next[1] - prev[1];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len; dz /= len;
        const nx = -dz, nz = dx;

        const x0 = curr[0] + nx * side * dIn, z0 = curr[1] + nz * side * dIn;
        const x1 = curr[0] + nx * side * dOut, z1 = curr[1] + nz * side * dOut;
        blocked.push(nearIntersection(x0, z0) || nearIntersection(x1, z1) || !inClip((x0 + x1) * 0.5, (z0 + z1) * 0.5));
        const g0 = this.heightmap.getHeight(x0, z0);
        const g1 = this.heightmap.getHeight(x1, z1);
        const baseY = Math.min(g0, g1) + 0.01;
        const topY = Math.max(g0, g1) + curbH;
        rowPos.push([x0, baseY, z0, x0, topY, z0, x1, topY, z1, x1, baseY, z1]);
        const uvV = dist / 4.0;
        rowUv.push([0, uvV, 0.35, uvV, 0.65, uvV, 1, uvV]);
      }
      this.pruneShortRuns(blocked, 3);
      for (let i = 0; i < pts.length; i++) {
        positions.push(...rowPos[i]);
        uvs.push(...rowUv[i]);
        if (i > 0 && !blocked[i] && !blocked[i - 1]) {
          const p = vi - 4;
          const q = vi;
          if (side === 1) {
            indices.push(p + 0, q + 0, p + 1, p + 1, q + 0, q + 1);
            indices.push(p + 1, q + 1, p + 2, p + 2, q + 1, q + 2);
            indices.push(p + 2, q + 2, p + 3, p + 3, q + 2, q + 3);
          } else {
            indices.push(p + 0, p + 1, q + 0, p + 1, q + 1, q + 0);
            indices.push(p + 1, p + 2, q + 1, p + 2, q + 2, q + 1);
            indices.push(p + 2, p + 3, q + 2, p + 3, q + 3, q + 2);
          }
        }
        vi += 4;
      }
    }

    if (indices.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** Builds low soft 3D plowed snowbanks hugging main road shoulders, skipping intersections! */
  buildRoadSnowbanksGeometry(
    road: RoadRec,
    widthMul = 1.2,
    otherRoads: Array<{ k: string; w: number; p: [number, number][] }> = [],
    clipBounds?: { x0: number; x1: number; z0: number; z1: number }
  ): THREE.BufferGeometry | null {
    const rawPts = road.p;
    if (rawPts.length < 2) return null;
    const pts: [number, number][] = [rawPts[0]];
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i], b = rawPts[i + 1];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(d / 6));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }

    const isSameRoad = (or: { p: [number, number][] }) =>
      or === road ||
      (or.p.length === road.p.length &&
        Math.hypot(or.p[0][0] - road.p[0][0], or.p[0][1] - road.p[0][1]) < 0.5 &&
        Math.hypot(or.p[or.p.length - 1][0] - road.p[road.p.length - 1][0], or.p[or.p.length - 1][1] - road.p[road.p.length - 1][1]) < 0.5);

    const nearIntersection = (px: number, pz: number): boolean => {
      for (const or of otherRoads) {
        if (isSameRoad(or) || or.k === 'footway' || or.k === 'path') continue;
        for (let i = 0; i < or.p.length - 1; i++) {
          const [ax, az] = or.p[i], [bx, bz] = or.p[i + 1];
          const dx = bx - ax, dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 > 0.01 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
          if (Math.hypot(px - (ax + t * dx), pz - (az + t * dz)) < or.w * 0.5 * 1.28 + 4.8) return true;
        }
      }
      return false;
    };

    const inClip = (px: number, pz: number) =>
      !clipBounds || (px >= clipBounds.x0 && px < clipBounds.x1 && pz >= clipBounds.z0 && pz < clipBounds.z1);

    const halfW = road.w * 0.5 * widthMul;
    const bankW = 0.85;
    const bankH = 0.19;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    let vi = 0;

    for (const side of [-1, 1]) {
      const blocked: boolean[] = [];
      const rowPos: number[][] = [];
      const rowUv: number[][] = [];
      for (let i = 0; i < pts.length; i++) {
        const curr = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        let dx = next[0] - prev[0], dz = next[1] - prev[1];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len; dz /= len;
        const nx = -dz, nz = dx;

        const dIn = halfW - 0.1;
        const dMid = halfW + bankW * 0.45;
        const dOut = halfW + bankW;
        const x0 = curr[0] + nx * side * dIn, z0 = curr[1] + nz * side * dIn;
        const x1 = curr[0] + nx * side * dMid, z1 = curr[1] + nz * side * dMid;
        const x2 = curr[0] + nx * side * dOut, z2 = curr[1] + nz * side * dOut;
        blocked.push(nearIntersection(x0, z0) || nearIntersection(x1, z1) || nearIntersection(x2, z2) || !inClip(x1, z1));
        const y0 = this.heightmap.getHeight(x0, z0) + 0.02;
        const y1 = this.heightmap.getHeight(x1, z1) + bankH;
        const y2 = this.heightmap.getHeight(x2, z2) - 0.03;
        rowPos.push([x0, y0, z0, x1, y1, z1, x2, y2, z2]);
        rowUv.push([0, i * 0.4, 0.5, i * 0.4, 1, i * 0.4]);
      }
      this.pruneShortRuns(blocked, 3);
      for (let i = 0; i < pts.length; i++) {
        positions.push(...rowPos[i]);
        uvs.push(...rowUv[i]);
        if (i > 0 && !blocked[i] && !blocked[i - 1]) {
          const p = vi - 3;
          if (side === 1) {
            indices.push(p, p + 1, vi, p + 1, vi + 1, vi);
            indices.push(p + 1, p + 2, vi + 1, p + 2, vi + 2, vi + 1);
          } else {
            indices.push(p, vi, p + 1, p + 1, vi, vi + 1);
            indices.push(p + 1, vi + 1, p + 2, p + 2, vi + 1, vi + 2);
          }
        }
        vi += 3;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** Marks isolated contiguous unblocked runs shorter than minLen as blocked to eliminate stray stubs */
  private pruneShortRuns(blocked: boolean[], minLen: number): void {
    let i = 0;
    while (i < blocked.length) {
      if (blocked[i]) { i++; continue; }
      let j = i;
      while (j < blocked.length && !blocked[j]) j++;
      if (j - i < minLen) {
        for (let k = i; k < j; k++) blocked[k] = true;
      }
      i = j;
    }
  }

  buildWaterMesh(w: WaterRec): THREE.Mesh | null {
    if (w.poly && w.p.length >= 3) {
      const ring = ensureCCW2D(w.p.map(([x, z]) => [x, -z] as [number, number]));
      const shape = new THREE.Shape();
      shape.moveTo(ring[0][0], ring[0][1]);
      for (let i = 1; i < ring.length; i++) shape.lineTo(ring[i][0], ring[i][1]);
      shape.closePath();
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      let minH = Infinity;
      for (let i = 0; i < pos.count; i++) {
        minH = Math.min(minH, this.heightmap.getHeight(pos.getX(i), pos.getZ(i)));
      }
      const waterY = minH + 0.12;
      for (let i = 0; i < pos.count; i++) pos.setY(i, waterY);
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, this.waterMat);
      m.receiveShadow = true;
      return m;
    } else if (w.p.length >= 2) {
      const geo = this.buildRoadRibbonGeometry({ k: 'water', w: w.w, p: w.p }, 1.0, 0.22);
      if (!geo) return null;
      const m = new THREE.Mesh(geo, this.waterMat);
      m.receiveShadow = true;
      return m;
    }
    return null;
  }

  buildLanduseMesh(l: LanduseRec): THREE.Mesh | null {
    if (l.p.length < 3) return null;
    if (!['parking', 'park', 'pitch', 'playground', 'recreation_ground', 'village_green'].includes(l.k)) return null;
    const ring = ensureCCW2D(l.p.map(([x, z]) => [x, -z] as [number, number]));
    const shape = new THREE.Shape();
    shape.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) shape.lineTo(ring[i][0], ring[i][1]);
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const uvAttr = geo.attributes.uv;
    const lift = l.k === 'parking' ? 0.05 : 0.035;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const pz = pos.getZ(i);
      pos.setY(i, this.heightmap.getHeight(px, pz) + lift);
      if (uvAttr) uvAttr.setXY(i, px / 10.0, pz / 10.0);
    }
    if (uvAttr) uvAttr.needsUpdate = true;
    geo.computeVertexNormals();
    const mat =
      l.k === 'parking'
        ? this.roadMats.parking
        : l.k === 'park'
          ? this.roadMats.plaza
          : this.roadMats.snowBank;
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = true;
    return m;
  }
}
