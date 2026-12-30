import * as THREE from 'three';
import type { BuildingStyle } from '../types/world';
import { assetUrl } from '../utils/yield';

export interface BuildingSurfaceSet {
  wall: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  porchColor: number;
  balconyColor: number;
  surfaceId: number;
}

interface PhotoSet {
  diff: THREE.Texture;
  nor: THREE.Texture;
  mask: THREE.Texture;
  grid: [number, number];
}

/** Authentic real-world building style overrides for known Bolshoy Istok OSM buildings */
const EXACT_OSM_FACADE: Record<number, 'classic' | 'brick' | 'panel' | 'wood'> = {
  135570045: 'classic', // ул. Ленина, 119 (Main Square civic)
  135308704: 'classic', // ул. Ленина, 119А (ЦКД / Сельская администрация)
  135308756: 'brick',   // ул. Ленина, 117
  135308926: 'brick',   // ул. Ленина, 115 (МАОО СОШ №5)
  135570191: 'panel',   // ул. Ленина, 121А (ТЦ «Исеть»)
  135569923: 'wood',    // ул. Ленина, 88 (Земская школа 1902 г.)
  135569628: 'brick',   // Кооперативная ул., 4 (Магнит/WB/Ozon/Библиотека)
  1230069887: 'panel',  // Декабристов, 16А
};

/**
 * 100% Real-Texture PBR Architectural Surface Library (v4):
 *  - ZERO cartoon fillRect() windows! Every single building in Bolshoy Istok uses
 *    real photographic textures (Ural carved wood, aged Russian brick, provincial neoclassical
 *    stone/yellow stucco, real Poly Haven plastered_wall_02 w/ real window crops,
 *    box_profile_metal_sheet, snow_02) with matched normal maps!
 *  - Injects GLSL 3D Interior Room Parallax Mapping using rooms_atlas.webp (16 real Russian
 *    room interiors!) + window glass mask (glossy reflective glass by day, warm cozy glowing
 *    interiors at evening!).
 *  - Generates 172 diverse material variants via subtle realistic architectural tints.
 */
export class SurfaceLibrary {
  readonly wallMaterials: THREE.MeshStandardMaterial[] = [];
  readonly roofMaterials: THREE.MeshStandardMaterial[] = [];
  readonly houseIndices: number[] = [];
  readonly aptIndices: number[] = [];
  readonly pubIndices: number[] = [];
  readonly indIndices: number[] = [];
  readonly garIndices: number[] = [];
  readonly classicIndices: number[] = [];
  readonly brickIndices: number[] = [];
  readonly panelIndices: number[] = [];
  readonly woodIndices: number[] = [];

  private readonly eveningUniform = { value: 0.0 };
  private readonly roomsTex: THREE.Texture;

  private constructor(roomsTex: THREE.Texture) {
    this.roomsTex = roomsTex;
  }

  static async create(renderer: THREE.WebGLRenderer, isMobile: boolean): Promise<SurfaceLibrary> {
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const loader = new THREE.TextureLoader();

    const loadTex = (path: string, srgb = true): Promise<THREE.Texture> =>
      new Promise((resolve, reject) => {
        loader.load(
          assetUrl(path),
          (t) => {
            t.wrapS = THREE.RepeatWrapping;
            t.wrapT = THREE.RepeatWrapping;
            t.anisotropy = maxAniso;
            t.generateMipmaps = true;
            t.minFilter = THREE.LinearMipmapLinearFilter;
            t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            resolve(t);
          },
          undefined,
          reject
        );
      });

    const [
      roomsTex,
      woodDiff, woodNor, woodMask,
      brickDiff, brickNor, brickMask,
      panelDiff, panelNor, panelMask,
      classicDiff, classicNor, classicMask,
      metalDiff, metalNor,
      plasterDiff, plasterNor,
      snowDiff,
    ] = await Promise.all([
      loadTex('textures/v4/rooms_atlas.webp', true),
      loadTex('textures/v4/facade_ural_wood.webp', true),
      loadTex('textures/v4/facade_ural_wood_nor.webp', false),
      loadTex('textures/v4/facade_ural_wood_mask.webp', false),
      loadTex('textures/v4/facade_brick.webp', true),
      loadTex('textures/v4/facade_brick_nor.webp', false),
      loadTex('textures/v4/facade_brick_mask.webp', false),
      loadTex('textures/v4/facade_panel.webp', true),
      loadTex('textures/v4/facade_panel_nor.webp', false),
      loadTex('textures/v4/facade_panel_mask.webp', false),
      loadTex('textures/v4/facade_classic.webp', true),
      loadTex('textures/v4/facade_classic_nor.webp', false),
      loadTex('textures/v4/facade_classic_mask.webp', false),
      loadTex('textures/pbr/box_profile_metal_sheet_diff.webp', true),
      loadTex('textures/pbr/box_profile_metal_sheet_nor.webp', false),
      loadTex('textures/pbr/plastered_wall_02_diff.webp', true),
      loadTex('textures/pbr/plastered_wall_02_nor.webp', false),
      loadTex('textures/pbr/snow_02_diff.webp', true),
    ]);

    const lib = new SurfaceLibrary(roomsTex);
    const woodSet: PhotoSet = { diff: woodDiff, nor: woodNor, mask: woodMask, grid: [3, 2] };
    const brickSet: PhotoSet = { diff: brickDiff, nor: brickNor, mask: brickMask, grid: [4, 2] };
    const panelSet: PhotoSet = { diff: panelDiff, nor: panelNor, mask: panelMask, grid: [4, 3] };
    const classicSet: PhotoSet = { diff: classicDiff, nor: classicNor, mask: classicMask, grid: [3, 2] };

    // 1. Private Ural Houses (56 real photo variants: carved wood + weathered brick)
    const woodTints = [
      0xffffff, 0xe8ded2, 0xd8d2ca, 0xcab8a6, 0xc4d0d8, 0xbec9c2, 0xdac8b8, 0xe6e0d6,
      0xc2b2a4, 0xc8d2da, 0xddd4c4, 0xd2c4b4,
    ];
    for (let i = 0; i < 36; i++) {
      const idx = lib.wallMaterials.length;
      const mat = lib.makeParallaxFacade(woodSet, woodTints[i % woodTints.length], isMobile, 0.86, 0.04, 100 + i);
      lib.wallMaterials.push(mat);
      lib.houseIndices.push(idx);
      lib.woodIndices.push(idx);
    }
    const brickTints = [
      0xffffff, 0xf2e8e0, 0xe6d6c8, 0xdcd2c6, 0xe8dcd2, 0xd6c4b8, 0xf0e4d8, 0xcfc4bc,
    ];
    for (let i = 0; i < 20; i++) {
      const idx = lib.wallMaterials.length;
      const mat = lib.makeParallaxFacade(brickSet, brickTints[i % brickTints.length], isMobile, 0.88, 0.04, 200 + i);
      lib.wallMaterials.push(mat);
      lib.houseIndices.push(idx);
      lib.brickIndices.push(idx);
    }

    // 2. Soviet & Modern Apartment Blocks (36 real photo variants: plaster w/ real windows + brick)
    const panelTints = [
      0xffffff, 0xf0eee8, 0xe4e8ec, 0xebe4d8, 0xdce2e6, 0xe6ded2, 0xd8dce0, 0xf2ece2, 0xd6dfe4,
    ];
    for (let i = 0; i < 28; i++) {
      const idx = lib.wallMaterials.length;
      const mat = lib.makeParallaxFacade(panelSet, panelTints[i % panelTints.length], isMobile, 0.88, 0.05, 300 + i);
      lib.wallMaterials.push(mat);
      lib.aptIndices.push(idx);
      lib.panelIndices.push(idx);
    }
    for (let i = 0; i < 8; i++) {
      const idx = lib.wallMaterials.length;
      const mat = lib.makeParallaxFacade(brickSet, brickTints[i % brickTints.length], isMobile, 0.88, 0.04, 360 + i);
      lib.wallMaterials.push(mat);
      lib.aptIndices.push(idx);
      lib.brickIndices.push(idx);
    }

    // 3. Public / Civic / School / Retail (24 real photo variants: neoclassical + brick + plaster)
    const classicTints = [0xffffff, 0xf6f0e6, 0xeaeef2, 0xf2e4d4, 0xe6e4dc, 0xf8f4ec];
    for (let i = 0; i < 12; i++) {
      const idx = lib.wallMaterials.length;
      const mat = lib.makeParallaxFacade(classicSet, classicTints[i % classicTints.length], isMobile, 0.84, 0.06, 400 + i);
      lib.wallMaterials.push(mat);
      lib.pubIndices.push(idx);
      lib.classicIndices.push(idx);
    }
    for (let i = 0; i < 12; i++) {
      const idx = lib.wallMaterials.length;
      const mat = lib.makeParallaxFacade(brickSet, brickTints[i % brickTints.length], isMobile, 0.86, 0.05, 440 + i);
      lib.wallMaterials.push(mat);
      lib.pubIndices.push(idx);
      lib.brickIndices.push(idx);
    }

    // 4. Industrial / Warehouse (14 real corrugated metal + weathered plaster variants)
    const indTints = [0x8e9aa6, 0x7e8a96, 0x9aa09a, 0x76828e, 0xa2a6a0, 0x8a7c72, 0x6e7e8a];
    for (let i = 0; i < 14; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(
        new THREE.MeshStandardMaterial({
          color: indTints[i % indTints.length],
          map: i % 3 === 0 ? plasterDiff : metalDiff,
          normalMap: i % 3 === 0 ? plasterNor : metalNor,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughness: i % 3 === 0 ? 0.88 : 0.62,
          metalness: i % 3 === 0 ? 0.04 : 0.34,
        })
      );
      lib.indIndices.push(idx);
    }

    // 5. Garages (14 real corrugated metal sheet variants)
    const garTints = [0x687884, 0x5c7264, 0x7a6254, 0x7c848a, 0x526474, 0x84584c, 0x6c747c];
    for (let i = 0; i < 14; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(
        new THREE.MeshStandardMaterial({
          color: garTints[i % garTints.length],
          map: metalDiff,
          normalMap: metalNor,
          normalScale: new THREE.Vector2(0.85, 0.85),
          roughness: 0.66,
          metalness: 0.35,
        })
      );
      lib.garIndices.push(idx);
    }

    // 6. Roofs (28 real corrugated metal + snow-dusted roof variants)
    const roofTints = [0x8d726c, 0x6c7f76, 0x7a8490, 0x687888, 0x8a7a6c, 0x989ca2, 0xb8c2cc, 0xd8e0e8];
    for (let i = 0; i < 28; i++) {
      const snowy = i % 3 !== 0;
      lib.roofMaterials.push(
        new THREE.MeshStandardMaterial({
          color: snowy ? 0xe6edf4 : roofTints[i % roofTints.length],
          map: snowy ? snowDiff : metalDiff,
          normalMap: metalNor,
          normalScale: new THREE.Vector2(snowy ? 0.3 : 0.85, snowy ? 0.3 : 0.85),
          roughness: snowy ? 0.86 : 0.68,
          metalness: snowy ? 0.02 : 0.24,
        })
      );
    }

    return lib;
  }

  get totalSurfaces(): number {
    return this.wallMaterials.length + this.roofMaterials.length;
  }

  setEvening(isEvening: boolean): void {
    this.eveningUniform.value = isEvening ? 1.0 : 0.0;
  }

  /** Creates a real-texture facade enhanced with GLSL 3D Interior Room Parallax Mapping! */
  private makeParallaxFacade(
    set: PhotoSet,
    tintHex: number,
    isMobile: boolean,
    roughness: number,
    metalness: number,
    seed: number
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: tintHex,
      map: set.diff,
      normalMap: set.nor,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughness,
      metalness,
      envMapIntensity: 1.15,
    });

    const uEvening = this.eveningUniform;
    const uRoomsTex = this.roomsTex;
    const uWinMaskTex = set.mask;
    const uGrid = new THREE.Vector2(set.grid[0], set.grid[1]);
    const uSeed = (seed * 1.37) % 17.0;

    mat.customProgramCacheKey = () => `interior-parallax-v4-${set.grid[0]}x${set.grid[1]}-${isMobile ? 'm' : 'd'}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uEvening = uEvening;
      shader.uniforms.uRoomsTex = { value: uRoomsTex };
      shader.uniforms.uWinMaskTex = { value: uWinMaskTex };
      shader.uniforms.uRoomGrid = { value: uGrid };
      shader.uniforms.uSeed = { value: uSeed };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec2 vFacUv;
           varying vec3 vFacWorldPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vFacUv = uv;
           vFacWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uEvening;
           uniform sampler2D uRoomsTex;
           uniform sampler2D uWinMaskTex;
           uniform vec2 uRoomGrid;
           uniform float uSeed;
           varying vec2 vFacUv;
           varying vec3 vFacWorldPos;`
        )
        .replace(
          '#include <opaque_fragment>',
          `float winMask = texture2D(uWinMaskTex, fract(vFacUv)).r;
           if (winMask > 0.28) {
             vec2 cellCoord = floor(vFacUv * uRoomGrid);
             vec2 cellUv = fract(vFacUv * uRoomGrid);
             float h = fract(sin(dot(cellCoord + uSeed, vec2(127.1, 311.7))) * 43758.5453);
             float tileIdx = floor(h * 16.0);
             vec2 tileBase = vec2(mod(tileIdx, 4.0), floor(tileIdx * 0.25)) * 0.25;
             // Subtle view-dependent parallax offset giving real 3D room depth behind glass!
             vec3 vDir = normalize(cameraPosition - vFacWorldPos);
             vec2 pOff = clamp(vec2(vDir.x + vDir.z * 0.4, vDir.y) * 0.045, vec2(-0.08), vec2(0.08));
             vec2 roomUv = tileBase + clamp(cellUv + pOff, 0.06, 0.94) * 0.25;
             vec3 roomCol = texture2D(uRoomsTex, roomUv).rgb;
             float lit = step(0.32, fract(h * 7.31));
             vec3 dayGlass = mix(outgoingLight * 0.85, roomCol * 0.48 + vec3(0.14, 0.20, 0.28), 0.55);
             vec3 eveGlass = mix(outgoingLight * 0.6, roomCol * vec3(1.28, 1.04, 0.72) * 1.45, lit);
             outgoingLight = mix(outgoingLight, mix(dayGlass, eveGlass, uEvening), smoothstep(0.28, 0.72, winMask));
           }
           #include <opaque_fragment>`
        );
    };

    return mat;
  }

  pickForBuilding(id: number, style: BuildingStyle): BuildingSurfaceSet {
    const exact = EXACT_OSM_FACADE[id];
    let pool: number[];
    if (exact === 'classic') pool = this.classicIndices;
    else if (exact === 'brick') pool = this.brickIndices;
    else if (exact === 'panel') pool = this.panelIndices;
    else if (exact === 'wood') pool = this.woodIndices;
    else if (style === 'apt') pool = this.aptIndices;
    else if (style === 'pub') pool = this.pubIndices;
    else if (style === 'ind') pool = this.indIndices;
    else if (style === 'gar') pool = this.garIndices;
    else pool = this.houseIndices;

    const wi = pool[Math.abs(id) % pool.length];
    const ri = Math.abs(id * 7 + 3) % this.roofMaterials.length;
    return {
      wall: this.wallMaterials[wi],
      roof: this.roofMaterials[ri],
      porchColor: 0x4e4236,
      balconyColor: 0xaeb6c0,
      surfaceId: wi * 31 + ri,
    };
  }
}
