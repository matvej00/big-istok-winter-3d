import * as THREE from 'three';
import type { BuildingStyle } from '../types/world';
import { loadTextureResilient } from '../utils/net';

export type RoofArchetype = 'gable' | 'hipped' | 'mansard' | 'shed' | 'flat_parapet';

export interface BuildingSurfaceSet {
  wall: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  porchColor: number;
  balconyColor: number;
  surfaceId: number;
  family: string;
  beltFrac: number | null;
  winCols: number;
  winSillFracs: number[];
  winHeadFracs: number[];
}

const FAMILY_WIN_META: Record<string, { winCols: number; winSillFracs: number[]; winHeadFracs: number[] }> = {
  brick: { winCols: 4, winSillFracs: [0.165, 0.595], winHeadFracs: [0.405, 0.835] },
  silicate_brick: { winCols: 4, winSillFracs: [0.165, 0.595], winHeadFracs: [0.405, 0.835] },
  stucco_stalinka: { winCols: 4, winSillFracs: [0.185, 0.605], winHeadFracs: [0.450, 0.870] },
  soviet_apt: { winCols: 4, winSillFracs: [0.155, 0.435, 0.720], winHeadFracs: [] },
  classic: { winCols: 3, winSillFracs: [0.085, 0.535], winHeadFracs: [0.310, 0.760] },
};

interface PhotoSet {
  diff: THREE.Texture;
  nor: THREE.Texture;
  mask: THREE.Texture;
  grid: [number, number];
}

/** Explicit hero roof palette indices (matches roofTints below) so neighboring buildings pop distinctly */
const EXACT_OSM_ROOF_IDX: Record<number, number> = {
  1441647813: 3,  // ул. Ленина 142: chocolate brown
  135570213: 1,   // 2nd left: forest green
  135569988: 0,   // 3rd left: burgundy terracotta
  1577575435: 2,  // 4th left: Ural slate blue
  135569889: 7,   // behind left: galvanized zinc
  1441647814: 4,  // oxide red
  135569898: 5,   // pine green
  135569826: 8,   // rust-brown tin
  135570045: 2,   // ул. Ленина 119: Ural slate blue
  135308704: 1,   // ЦКД 119А: forest green
  135308756: 0,   // ул. Ленина 117: burgundy terracotta
  135308262: 9,   // 3-story east of 117: charcoal blue-gray
  135569628: 9,   // Кооперативная 4: charcoal blue-gray
  135569923: 1,   // Земская школа 1902 г.: forest green
  135569651: 1,   // behind Babushkin: forest green
  135570243: 0,   // Babushkina #1: burgundy terracotta
  1230069886: 2,  // Babushkina #2: Ural slate blue
  1230069887: 6,  // Babushkina 3-story: Soviet slate gray
};

type FacadeFamily =
  | 'log'
  | 'wood'
  | 'wood_shuttered'
  | 'siding_modern'
  | 'cottage_block'
  | 'brick'
  | 'silicate_brick'
  | 'soviet_apt'
  | 'stucco_stalinka'
  | 'panel'
  | 'retail'
  | 'classic';

/** Authentic real-world building style overrides for known Bolshoy Istok OSM buildings */
const EXACT_OSM_FACADE: Record<number, FacadeFamily> = {
  // Left foreground ул. Ленина houses from spawn -> 6 completely different authentic Ural homes!
  135569889: 'log',            // closest hero left izba at spawn (log + carved white наличники + veranda)
  1441647813: 'wood_shuttered',// 2nd left (ул. Ленина, 142: painted mint/teal wood + shutters!)
  135570213: 'siding_modern',  // 3rd left (warm sand modern vinyl siding cottage!)
  135569988: 'cottage_block',  // 4th left (tan facing-brick cottage + dark quoins + burgundy mansard!)
  1577575435: 'wood',          // 5th left (dusty blue Ural clapboard)
  1441647814: 'silicate_brick',// white silicate brick w/ red ornamental courses
  135569898: 'wood_shuttered',
  135569826: 'siding_modern',
  // Main Square & Center landmarks
  135570045: 'stucco_stalinka',// ул. Ленина, 119 (warm cream-ochre stalinka)
  135308704: 'stucco_stalinka',// ул. Ленина, 119А (ЦКД)
  135308756: 'brick',          // ул. Ленина, 117
  135308262: 'silicate_brick', // 3-story east of 117
  135308926: 'silicate_brick', // ул. Ленина, 115 (МАОО СОШ №5)
  135570191: 'retail',         // ул. Ленина, 121А (ТЦ «Исеть»)
  135569923: 'classic',        // ул. Ленина, 88 (Земская школа 1902 г.)
  135569628: 'retail',         // Кооперативная ул., 4 (Магнит/WB/Ozon/Библиотека)
  // Площадь Бабушкина
  135569651: 'brick',          // behind Babushkin monument
  135570243: 'stucco_stalinka',// Babushkina left #1 (warm ochre!)
  1230069886: 'silicate_brick',// Babushkina left #2 (white silicate brick w/ red bands!)
  1230069887: 'soviet_apt',    // Декабристов, 16А (3-story w/ glazed balconies)
};

/**
 * 100% Real-Texture PBR Architectural Surface Library (v5):
 *  - Authentic Ural settlement mix: weathered dark timber log izbas (сруб), carved blue-gray
 *    wooden Ural houses, aged red brick, Soviet silicate-plaster village apartments,
 *    modern village retail storefronts, and ONLY rare muted-cream historic civic facades!
 *  - ZERO cartoon fillRect() windows!
 *  - Upgraded GLSL 3D Interior Room Parallax Mapping with lived-in ~45% evening lights,
 *    3 realistic room color temperatures, and sparkling grazing sky-blue Fresnel glass by day!
 */
export class SurfaceLibrary {
  readonly wallMaterials: THREE.MeshStandardMaterial[] = [];
  readonly wallMeta: Array<{ family: string; beltFrac: number | null }> = [];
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
  readonly woodShutteredIndices: number[] = [];
  readonly sidingModernIndices: number[] = [];
  readonly cottageBlockIndices: number[] = [];
  readonly silicateBrickIndices: number[] = [];
  readonly stuccoStalinkaIndices: number[] = [];
  readonly logIndices: number[] = [];
  readonly sovietAptIndices: number[] = [];
  readonly retailIndices: number[] = [];

  private readonly eveningUniform = { value: 0.0 };
  private readonly roomsTex: THREE.Texture;

  private constructor(roomsTex: THREE.Texture) {
    this.roomsTex = roomsTex;
  }

  static async create(renderer: THREE.WebGLRenderer, isMobile: boolean): Promise<SurfaceLibrary> {
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const loadTex = (path: string, srgb = true): Promise<THREE.Texture> =>
      loadTextureResilient(path, {
        srgb,
        aniso: maxAniso,
        fallbackHex: srgb ? '#b8bcc2' : '#8080ff',
      });

    const [
      roomsTex,
      logDiff, logNor, logMask,
      woodDiff, woodNor, woodMask,
      brickDiff, brickNor, brickMask,
      sovietDiff, sovietNor, sovietMask,
      panelDiff, panelNor, panelMask,
      retailDiff, retailNor, retailMask,
      classicDiff, classicNor, classicMask,
      sidingDiff, sidingNor, sidingMask,
      silicateDiff, silicateNor, silicateMask,
      shutterDiff, shutterNor, shutterMask,
      stalinkaDiff, stalinkaNor, stalinkaMask,
      cottageDiff, cottageNor, cottageMask,
      garageDiff, garageNor,
      metalDiff, metalNor,
      plasterDiff, plasterNor,
      snowDiff,
    ] = await Promise.all([
      loadTex('textures/v4/rooms_atlas.webp', true),
      loadTex('textures/v5/facade_log_izba.webp', true),
      loadTex('textures/v5/facade_log_izba_nor.webp', false),
      loadTex('textures/v5/facade_log_izba_mask.webp', false),
      loadTex('textures/v5/facade_ural_wood.webp', true),
      loadTex('textures/v5/facade_ural_wood_nor.webp', false),
      loadTex('textures/v5/facade_ural_wood_mask.webp', false),
      loadTex('textures/v5/facade_brick.webp', true),
      loadTex('textures/v5/facade_brick_nor.webp', false),
      loadTex('textures/v5/facade_brick_mask.webp', false),
      loadTex('textures/v5/facade_soviet_apt.webp', true),
      loadTex('textures/v5/facade_soviet_apt_nor.webp', false),
      loadTex('textures/v5/facade_soviet_apt_mask.webp', false),
      loadTex('textures/v5/facade_panel.webp', true),
      loadTex('textures/v5/facade_panel_nor.webp', false),
      loadTex('textures/v5/facade_panel_mask.webp', false),
      loadTex('textures/v5/facade_retail.webp', true),
      loadTex('textures/v5/facade_retail_nor.webp', false),
      loadTex('textures/v5/facade_retail_mask.webp', false),
      loadTex('textures/v5/facade_classic.webp', true),
      loadTex('textures/v5/facade_classic_nor.webp', false),
      loadTex('textures/v5/facade_classic_mask.webp', false),
      loadTex('textures/v5/facade_siding_modern.webp', true),
      loadTex('textures/v5/facade_siding_modern_nor.webp', false),
      loadTex('textures/v5/facade_siding_modern_mask.webp', false),
      loadTex('textures/v5/facade_silicate_brick.webp', true),
      loadTex('textures/v5/facade_silicate_brick_nor.webp', false),
      loadTex('textures/v5/facade_silicate_brick_mask.webp', false),
      loadTex('textures/v5/facade_wood_shuttered.webp', true),
      loadTex('textures/v5/facade_wood_shuttered_nor.webp', false),
      loadTex('textures/v5/facade_wood_shuttered_mask.webp', false),
      loadTex('textures/v5/facade_stucco_stalinka.webp', true),
      loadTex('textures/v5/facade_stucco_stalinka_nor.webp', false),
      loadTex('textures/v5/facade_stucco_stalinka_mask.webp', false),
      loadTex('textures/v5/facade_cottage_block.webp', true),
      loadTex('textures/v5/facade_cottage_block_nor.webp', false),
      loadTex('textures/v5/facade_cottage_block_mask.webp', false),
      loadTex('textures/v5/facade_garage_row.webp', true),
      loadTex('textures/v5/facade_garage_row_nor.webp', false),
      loadTex('textures/pbr/box_profile_metal_sheet_diff.webp', true),
      loadTex('textures/pbr/box_profile_metal_sheet_nor.webp', false),
      loadTex('textures/pbr/plastered_wall_02_diff.webp', true),
      loadTex('textures/pbr/plastered_wall_02_nor.webp', false),
      loadTex('textures/pbr/snow_02_diff.webp', true),
    ]);

    const lib = new SurfaceLibrary(roomsTex);
    const logSet: PhotoSet = { diff: logDiff, nor: logNor, mask: logMask, grid: [3, 2] };
    const woodSet: PhotoSet = { diff: woodDiff, nor: woodNor, mask: woodMask, grid: [3, 2] };
    const shutterSet: PhotoSet = { diff: shutterDiff, nor: shutterNor, mask: shutterMask, grid: [3, 2] };
    const sidingSet: PhotoSet = { diff: sidingDiff, nor: sidingNor, mask: sidingMask, grid: [3, 2] };
    const cottageSet: PhotoSet = { diff: cottageDiff, nor: cottageNor, mask: cottageMask, grid: [3, 2] };
    const brickSet: PhotoSet = { diff: brickDiff, nor: brickNor, mask: brickMask, grid: [4, 2] };
    const silicateSet: PhotoSet = { diff: silicateDiff, nor: silicateNor, mask: silicateMask, grid: [4, 2] };
    const stalinkaSet: PhotoSet = { diff: stalinkaDiff, nor: stalinkaNor, mask: stalinkaMask, grid: [4, 2] };
    const sovietSet: PhotoSet = { diff: sovietDiff, nor: sovietNor, mask: sovietMask, grid: [4, 3] };
    const panelSet: PhotoSet = { diff: panelDiff, nor: panelNor, mask: panelMask, grid: [4, 3] };
    const retailSet: PhotoSet = { diff: retailDiff, nor: retailNor, mask: retailMask, grid: [4, 2] };
    const classicSet: PhotoSet = { diff: classicDiff, nor: classicNor, mask: classicMask, grid: [3, 2] };

    // 1. Private Ural Houses (66 variants across 7 genuinely distinct Russian house materials!)
    const logTints = [0xffffff, 0xf2e6da, 0xe4d4c4, 0xd8c8b6, 0xeadcd0, 0xcebeb0];
    for (let i = 0; i < 12; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(logSet, logTints[i % logTints.length], isMobile, 0.9, 0.03, 50 + i));
      lib.wallMeta.push({ family: 'log', beltFrac: null });
      lib.houseIndices.push(idx);
      lib.logIndices.push(idx);
    }
    const woodTints = [0xd4e0e8, 0xc8d8d0, 0xe8e0d4, 0xd6d4d0, 0xc2cfd8];
    for (let i = 0; i < 10; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(woodSet, woodTints[i % woodTints.length], isMobile, 0.86, 0.04, 100 + i));
      lib.wallMeta.push({ family: 'wood', beltFrac: null });
      lib.houseIndices.push(idx);
      lib.woodIndices.push(idx);
    }
    const shutterTints = [0xbcd8c4, 0xb4d2dc, 0xe8d0a4, 0xc6d4be, 0xc0d8e4, 0xdfccb8];
    for (let i = 0; i < 12; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(shutterSet, shutterTints[i % shutterTints.length], isMobile, 0.86, 0.04, 130 + i));
      lib.wallMeta.push({ family: 'wood_shuttered', beltFrac: null });
      lib.houseIndices.push(idx);
      lib.woodShutteredIndices.push(idx);
    }
    const sidingTints = [0xc8d8c8, 0xc4d6e6, 0xe8dcc8, 0xf0ebe0, 0xe6d2c0, 0xd4dce2];
    for (let i = 0; i < 12; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(sidingSet, sidingTints[i % sidingTints.length], isMobile, 0.72, 0.08, 160 + i));
      lib.wallMeta.push({ family: 'siding_modern', beltFrac: null });
      lib.houseIndices.push(idx);
      lib.sidingModernIndices.push(idx);
    }
    const cottageTints = [0xffffff, 0xf2e2cc, 0xe6d4be, 0xdcc8b2, 0xf0e8dc];
    for (let i = 0; i < 10; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(cottageSet, cottageTints[i % cottageTints.length], isMobile, 0.86, 0.04, 190 + i));
      lib.wallMeta.push({ family: 'cottage_block', beltFrac: null });
      lib.houseIndices.push(idx);
      lib.cottageBlockIndices.push(idx);
    }
    const brickTints = [0xffffff, 0xf2e8e0, 0xe6d6c8, 0xdcd2c6, 0xe8dcd2];
    for (let i = 0; i < 5; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(brickSet, brickTints[i % brickTints.length], isMobile, 0.88, 0.04, 210 + i));
      lib.wallMeta.push({ family: 'brick', beltFrac: 0.50 });
      lib.houseIndices.push(idx);
      lib.brickIndices.push(idx);
    }
    const silicateTints = [0xffffff, 0xf2f0ec, 0xe6eaee, 0xeee8e0, 0xe2e4e6];
    for (let i = 0; i < 5; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(silicateSet, silicateTints[i % silicateTints.length], isMobile, 0.88, 0.04, 230 + i));
      lib.wallMeta.push({ family: 'silicate_brick', beltFrac: 0.50 });
      lib.houseIndices.push(idx);
      lib.silicateBrickIndices.push(idx);
    }

    // 2. Soviet & Modern Apartment Blocks (40 variants: 12 soviet_apt + 10 panel + 8 silicate + 5 brick + 5 stalinka)
    const sovietTints = [0xffffff, 0xf0eeea, 0xe6eaee, 0xede6da, 0xdde3e7, 0xe8dfd4];
    const stalinkaTints = [0xe2c89e, 0xdcb4a2, 0xc6d4c4, 0xebe2d2, 0xdcd2be];
    for (let i = 0; i < 12; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(sovietSet, sovietTints[i % sovietTints.length], isMobile, 0.88, 0.05, 250 + i));
      lib.wallMeta.push({ family: 'soviet_apt', beltFrac: 0.33 });
      lib.aptIndices.push(idx);
      lib.sovietAptIndices.push(idx);
    }
    for (let i = 0; i < 10; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(panelSet, sovietTints[i % sovietTints.length], isMobile, 0.88, 0.05, 300 + i));
      lib.wallMeta.push({ family: 'panel', beltFrac: null });
      lib.aptIndices.push(idx);
      lib.panelIndices.push(idx);
    }
    for (let i = 0; i < 8; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(silicateSet, silicateTints[i % silicateTints.length], isMobile, 0.88, 0.04, 330 + i));
      lib.wallMeta.push({ family: 'silicate_brick', beltFrac: 0.50 });
      lib.aptIndices.push(idx);
      lib.silicateBrickIndices.push(idx);
    }
    for (let i = 0; i < 5; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(brickSet, brickTints[i % brickTints.length], isMobile, 0.88, 0.04, 360 + i));
      lib.wallMeta.push({ family: 'brick', beltFrac: 0.50 });
      lib.aptIndices.push(idx);
      lib.brickIndices.push(idx);
    }
    for (let i = 0; i < 5; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(stalinkaSet, stalinkaTints[i % stalinkaTints.length], isMobile, 0.86, 0.04, 380 + i));
      lib.wallMeta.push({ family: 'stucco_stalinka', beltFrac: 0.48 });
      lib.aptIndices.push(idx);
      lib.stuccoStalinkaIndices.push(idx);
    }

    // 3. Public / Civic / School / Retail (36 variants: 8 stalinka + 8 silicate + 6 brick + 6 soviet_apt + 6 retail + 2 classic)
    for (let i = 0; i < 8; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(stalinkaSet, stalinkaTints[i % stalinkaTints.length], isMobile, 0.86, 0.05, 400 + i));
      lib.wallMeta.push({ family: 'stucco_stalinka', beltFrac: 0.48 });
      lib.pubIndices.push(idx);
      lib.stuccoStalinkaIndices.push(idx);
    }
    for (let i = 0; i < 8; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(silicateSet, silicateTints[i % silicateTints.length], isMobile, 0.86, 0.04, 420 + i));
      lib.wallMeta.push({ family: 'silicate_brick', beltFrac: 0.50 });
      lib.pubIndices.push(idx);
      lib.silicateBrickIndices.push(idx);
    }
    for (let i = 0; i < 6; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(brickSet, brickTints[i % brickTints.length], isMobile, 0.86, 0.05, 440 + i));
      lib.wallMeta.push({ family: 'brick', beltFrac: 0.50 });
      lib.pubIndices.push(idx);
      lib.brickIndices.push(idx);
    }
    for (let i = 0; i < 6; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(sovietSet, sovietTints[(i + 2) % sovietTints.length], isMobile, 0.86, 0.05, 460 + i));
      lib.wallMeta.push({ family: 'soviet_apt', beltFrac: 0.33 });
      lib.pubIndices.push(idx);
      lib.sovietAptIndices.push(idx);
    }
    const retailTints = [0xffffff, 0xeae6de, 0xe2e8ee, 0xeee4d8, 0xdce2e6, 0xf0ece4];
    for (let i = 0; i < 6; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(retailSet, retailTints[i % retailTints.length], isMobile, 0.82, 0.08, 480 + i, true));
      lib.wallMeta.push({ family: 'retail', beltFrac: null });
      lib.pubIndices.push(idx);
      lib.retailIndices.push(idx);
    }
    const classicTints = [0xeadfd0, 0xe2e0dc];
    for (let i = 0; i < 2; i++) {
      const idx = lib.wallMaterials.length;
      lib.wallMaterials.push(lib.makeParallaxFacade(classicSet, classicTints[i], isMobile, 0.86, 0.05, 510 + i));
      lib.wallMeta.push({ family: 'classic', beltFrac: 0.46 });
      lib.pubIndices.push(idx);
      lib.classicIndices.push(idx);
    }

    // 4. Industrial / Warehouse (12 real corrugated metal + weathered plaster variants)
    const indTints = [0x8e9aa6, 0x7e8a96, 0x9aa09a, 0x76828e, 0xa2a6a0, 0x8a7c72];
    for (let i = 0; i < 12; i++) {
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
      lib.wallMeta.push({ family: 'ind', beltFrac: null });
      lib.indIndices.push(idx);
    }

    // 5. Garages (12 authentic Russian brick-and-steel double garage door rows + corrugated metal!)
    const garTints = [0xffffff, 0xe6e0d8, 0xd8dfe6, 0xdae2d8, 0xe8d8d0, 0xd4d8de];
    for (let i = 0; i < 12; i++) {
      const idx = lib.wallMaterials.length;
      const isRow = i % 3 !== 0;
      lib.wallMaterials.push(
        new THREE.MeshStandardMaterial({
          color: garTints[i % garTints.length],
          map: isRow ? garageDiff : metalDiff,
          normalMap: isRow ? garageNor : metalNor,
          normalScale: new THREE.Vector2(0.85, 0.85),
          roughness: 0.68,
          metalness: isRow ? 0.28 : 0.35,
        })
      );
      lib.wallMeta.push({ family: 'gar', beltFrac: null });
      lib.garIndices.push(idx);
    }

    // 6. Roofs (18 distinct realistic Ural metal/slate roof colors with snow shedding so color ACTUALLY SHOWS!)
    void snowDiff;
    const roofTints = [
      0x7e2f28, // 0: burgundy terracotta
      0x22523a, // 1: forest green
      0x2c4b6e, // 2: Ural slate blue
      0x4d3326, // 3: chocolate brown
      0x6b2c2c, // 4: oxide red
      0x355c48, // 5: pine green
      0x5c646d, // 6: Soviet corrugated slate gray
      0x7a8590, // 7: galvanized zinc
      0x6e4730, // 8: rust-brown tin
      0x3c4a58, // 9: charcoal blue-gray
      0x583c2e, // 10: dark bronze
      0x4a555e, // 11: weathered slate
    ];
    for (let i = 0; i < 18; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: roofTints[i % roofTints.length],
        map: metalDiff,
        normalMap: metalNor,
        normalScale: new THREE.Vector2(0.82, 0.82),
        roughness: 0.56,
        metalness: 0.30,
      });
      lib.patchWinterRoofShader(mat, 0.08 + ((i * 5) % 9) * 0.032);
      lib.roofMaterials.push(mat);
    }

    return lib;
  }

  /** Organic world-space wind-drifted snow & standing-seam metal shading across Ural roofs (1 shared program!) */
  private patchWinterRoofShader(mat: THREE.MeshStandardMaterial, baseSnowBias: number): void {
    mat.customProgramCacheKey = () => 'winter-roof-v14';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowBias = { value: baseSnowBias };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vRoofWPos;
           varying vec3 vRoofWNorm;
           varying vec2 vRoofUv;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vRoofWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vRoofWNorm = normalize(mat3(modelMatrix) * objectNormal);
           vRoofUv = uv;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uSnowBias;
           varying vec3 vRoofWPos;
           varying vec3 vRoofWNorm;
           varying vec2 vRoofUv;
           float roofHash(vec2 p) {
             return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
           }
           float roofNoise(vec2 p) {
             vec2 i = floor(p);
             vec2 f = fract(p);
             f = f * f * (3.0 - 2.0 * f);
             return mix(
               mix(roofHash(i), roofHash(i + vec2(1.0, 0.0)), f.x),
               mix(roofHash(i + vec2(0.0, 1.0)), roofHash(i + vec2(1.0, 1.0)), f.x),
               f.y
             );
           }`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float rDrift = roofNoise(vRoofWPos.xz * 0.17) * 0.60 + roofNoise(vRoofWPos.xz * 0.52) * 0.40;
           float flatBoost = smoothstep(0.955, 0.992, vRoofWNorm.y);
           float eaveBand = (1.0 - flatBoost) * smoothstep(0.45, 0.04, fract(vRoofUv.y * 0.55)) * 0.42;
           float slopeRaw = smoothstep(0.48, 0.90, rDrift * 0.72 + eaveBand + uSnowBias - 0.16);
           float flatRaw = smoothstep(0.28, 0.72, rDrift * 0.65 + 0.36 + uSnowBias);
           float snowCov = mix(clamp(slopeRaw, 0.06, 0.44), clamp(flatRaw, 0.72, 0.90), flatBoost);
           float seam = 0.86 + 0.18 * sin(vRoofUv.x * 52.0);
           vec3 snowCol = mix(vec3(0.80, 0.86, 0.93), vec3(0.92, 0.95, 0.98), smoothstep(0.30, 0.70, rDrift));
           diffuseColor.rgb = mix(diffuseColor.rgb * seam, snowCol, snowCov);`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           float rDriftR = roofNoise(vRoofWPos.xz * 0.17) * 0.60 + roofNoise(vRoofWPos.xz * 0.52) * 0.40;
           float flatBoostR = smoothstep(0.955, 0.992, vRoofWNorm.y);
           float eaveBandR = (1.0 - flatBoostR) * smoothstep(0.45, 0.04, fract(vRoofUv.y * 0.55)) * 0.42;
           float slopeRawR = smoothstep(0.48, 0.90, rDriftR * 0.72 + eaveBandR + uSnowBias - 0.16);
           float flatRawR = smoothstep(0.28, 0.72, rDriftR * 0.65 + 0.36 + uSnowBias);
           float snowCovR = mix(clamp(slopeRawR, 0.06, 0.44), clamp(flatRawR, 0.72, 0.90), flatBoostR);
           roughnessFactor = mix(roughnessFactor, 0.88, snowCovR);`
        );
    };
  }

  get totalSurfaces(): number {
    return this.wallMaterials.length + this.roofMaterials.length;
  }

  setEvening(isEvening: boolean): void {
    this.eveningUniform.value = isEvening ? 1.0 : 0.0;
  }

  /** Creates a real-texture facade enhanced with architectural AO/patina & GLSL 3D Interior Room Parallax Mapping! */
  private makeParallaxFacade(
    set: PhotoSet,
    tintHex: number,
    isMobile: boolean,
    roughness: number,
    metalness: number,
    seed: number,
    isRetail = false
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

    mat.customProgramCacheKey = () => `interior-parallax-v14-${set.grid[0]}x${set.grid[1]}-${isRetail ? 'r' : 'n'}-${isMobile ? 'm' : 'd'}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uEvening = uEvening;
      shader.uniforms.uRoomsTex = { value: uRoomsTex };
      shader.uniforms.uWinMaskTex = { value: uWinMaskTex };
      shader.uniforms.uRoomGrid = { value: uGrid };
      shader.uniforms.uSeed = { value: uSeed };
      shader.uniforms.uIsRetail = { value: isRetail ? 1.0 : 0.0 };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute float aWallFrac;
           varying vec2 vFacUv;
           varying vec3 vFacWorldPos;
           varying float vWallFrac;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vFacUv = uv;
           vFacWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vWallFrac = aWallFrac;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uEvening;
           uniform float uIsRetail;
           uniform sampler2D uRoomsTex;
           uniform sampler2D uWinMaskTex;
           uniform vec2 uRoomGrid;
           uniform float uSeed;
           varying vec2 vFacUv;
           varying vec3 vFacWorldPos;
           varying float vWallFrac;
           float facHash(vec2 p) {
             return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
           }
           float facNoise(vec2 p) {
             vec2 i = floor(p);
             vec2 f = fract(p);
             f = f * f * (3.0 - 2.0 * f);
             return mix(
               mix(facHash(i), facHash(i + vec2(1.0, 0.0)), f.x),
               mix(facHash(i + vec2(0.0, 1.0)), facHash(i + vec2(1.0, 1.0)), f.x),
               f.y
             );
           }`
        )
        .replace(
          '#include <opaque_fragment>',
          `// Architectural vertical eave/snowline AO + macro plaster/brick weathering patina
           float eaveAo = mix(1.0, 0.66, smoothstep(0.86, 1.0, vWallFrac));
           float baseAo = mix(0.76, 1.0, smoothstep(0.0, 0.14, vWallFrac));
           float patina = 0.90 + 0.18 * facNoise(vFacWorldPos.xz * 0.22 + vec2(vFacWorldPos.y * 0.35));
           outgoingLight *= eaveAo * baseAo * patina;
           // Warm evening streetlamp ground bounce hugging lower building walls!
           outgoingLight += vec3(0.09, 0.06, 0.025) * uEvening * (1.0 - smoothstep(0.0, 0.55, vWallFrac));
           // Wind-blown foundation snow-splash frost dusting along bottom 5% of walls!
           float frostSplash = smoothstep(0.06, 0.0, vWallFrac) * smoothstep(0.32, 0.78, facNoise(vFacWorldPos.xz * 1.35)) * 0.36;
           outgoingLight = mix(outgoingLight, vec3(0.76, 0.81, 0.88) * mix(0.28, 1.0, 1.0 - uEvening * 0.72), frostSplash);

           float winMask = texture2D(uWinMaskTex, fract(vFacUv)).r;
           // Warm amber window-frame light-spill halo onto surrounding brickwork, carved wood & snow sills!
           if (uEvening > 0.01 && winMask <= 0.45) {
             vec2 fuv = fract(vFacUv);
             float sL = texture2D(uWinMaskTex, fract(fuv + vec2(-0.011, 0.0))).r;
             float sR = texture2D(uWinMaskTex, fract(fuv + vec2( 0.011, 0.0))).r;
             float sU = texture2D(uWinMaskTex, fract(fuv + vec2(0.0,  0.014))).r;
             float sD = texture2D(uWinMaskTex, fract(fuv + vec2(0.0, -0.014))).r;
             float nearWin = max(max(sL, sR), max(sU, sD));
             if (nearWin > 0.32) {
               vec2 sCell = floor(vFacUv * uRoomGrid);
               float sH = fract(sin(dot(sCell + uSeed, vec2(127.1, 311.7))) * 43758.5453);
               float sLit = max(step(0.54, fract(sH * 7.31)), uIsRetail * step(vWallFrac, 0.46) * step(0.16, fract(sH * 5.19)));
               outgoingLight += vec3(0.42, 0.26, 0.10) * uEvening * smoothstep(0.32, 0.75, nearWin) * (1.0 - smoothstep(0.28, 0.55, winMask)) * sLit;
             }
           }
           if (winMask > 0.28) {
             vec2 cellCoord = floor(vFacUv * uRoomGrid);
             vec2 cellUv = fract(vFacUv * uRoomGrid);
             float h = fract(sin(dot(cellCoord + uSeed, vec2(127.1, 311.7))) * 43758.5453);
             float h2 = fract(h * 19.73);
             float tileIdx = floor(h * 16.0);
             vec2 tileBase = vec2(mod(tileIdx, 4.0), floor(tileIdx * 0.25)) * 0.25;
             vec3 vDir = normalize(cameraPosition - vFacWorldPos);
             vec2 pOff = clamp(vec2(vDir.x + vDir.z * 0.4, vDir.y) * 0.048, vec2(-0.085), vec2(0.085));
             vec2 roomUv = tileBase + clamp(cellUv + pOff, 0.06, 0.94) * 0.25;
             vec3 roomCol = texture2D(uRoomsTex, roomUv).rgb;
             float recessEdge = smoothstep(0.28, 0.56, winMask);
             float fres = pow(1.0 - max(dot(normalize(vNormal), normalize(vViewPosition)), 0.0), 3.0);
             // Deep dark reflective winter glass by day + grazing winter-sun specular glint!
             vec3 skyRefl = mix(vec3(0.26, 0.38, 0.56), vec3(0.58, 0.72, 0.88), fres);
             vec3 dayGlass = mix(vec3(0.04, 0.06, 0.10) + roomCol * 0.24, skyRefl, 0.26 + 0.58 * fres) * (0.72 + 0.28 * recessEdge);
             vec3 sunD = normalize(vec3(65.0, 42.0, -55.0));
             float sunGlint = pow(max(dot(reflect(-vDir, normalize(vNormal)), sunD), 0.0), 24.0) * (1.0 - uEvening);
             dayGlass += vec3(0.95, 0.90, 0.80) * sunGlint * 0.42;
             // Realistic lived-in evening rhythm + bright warm retail ground-floor shopfronts!
             float retailGround = uIsRetail * step(vWallFrac, 0.46);
             float lit = max(step(0.54, fract(h * 7.31)), retailGround * step(0.16, fract(h * 5.19)));
             vec3 tempCol = h2 < 0.56 ? vec3(1.34, 0.96, 0.56) : (h2 < 0.88 ? vec3(1.25, 1.16, 0.95) : vec3(0.85, 1.02, 1.28));
             tempCol = mix(tempCol, vec3(1.44, 1.04, 0.54), retailGround * 0.85);
             float winBr = mix(0.65 + 0.95 * fract(h * 31.17), 1.28, retailGround);
             vec3 eveGlass = mix(vec3(0.03, 0.05, 0.10) + outgoingLight * 0.25, roomCol * tempCol * winBr, lit);
             vec3 glassCol = mix(dayGlass, eveGlass, uEvening);
             // Crisp T-shaped Russian window mullions (форточка / frame crossbars)
             float vBar = 1.0 - smoothstep(0.025, 0.055, abs(cellUv.x - 0.50));
             float hBar = 1.0 - smoothstep(0.025, 0.055, abs(cellUv.y - 0.68));
             float sash = clamp(max(vBar, hBar) * smoothstep(0.42, 0.65, winMask), 0.0, 1.0);
             glassCol = mix(glassCol, vec3(0.14, 0.16, 0.19) * mix(1.0, 0.35, uEvening), sash * 0.82);
             outgoingLight = mix(outgoingLight, glassCol, smoothstep(0.28, 0.70, winMask));
           }
           #include <opaque_fragment>`
        );
    };

    return mat;
  }

  pickForBuilding(id: number, style: BuildingStyle): BuildingSurfaceSet {
    const exact = EXACT_OSM_FACADE[id];
    let pool: number[];
    if (exact === 'log') pool = this.logIndices;
    else if (exact === 'classic') pool = this.classicIndices;
    else if (exact === 'brick') pool = this.brickIndices;
    else if (exact === 'silicate_brick') pool = this.silicateBrickIndices;
    else if (exact === 'stucco_stalinka') pool = this.stuccoStalinkaIndices;
    else if (exact === 'soviet_apt') pool = this.sovietAptIndices;
    else if (exact === 'panel') pool = this.panelIndices;
    else if (exact === 'retail') pool = this.retailIndices;
    else if (exact === 'wood') pool = this.woodIndices;
    else if (exact === 'wood_shuttered') pool = this.woodShutteredIndices;
    else if (exact === 'siding_modern') pool = this.sidingModernIndices;
    else if (exact === 'cottage_block') pool = this.cottageBlockIndices;
    else if (style === 'apt') pool = this.aptIndices;
    else if (style === 'pub') pool = this.pubIndices;
    else if (style === 'ind') pool = this.indIndices;
    else if (style === 'gar') pool = this.garIndices;
    else pool = this.houseIndices;

    const wi = pool[Math.abs(id) % pool.length];
    const exactRoof = EXACT_OSM_ROOF_IDX[id];
    const ri = exactRoof !== undefined
      ? exactRoof % this.roofMaterials.length
      : Math.abs(id * 7 + 3) % this.roofMaterials.length;
    const meta = this.wallMeta[wi] ?? { family: style, beltFrac: null };
    const wm = FAMILY_WIN_META[meta.family] ?? { winCols: 0, winSillFracs: [], winHeadFracs: [] };
    return {
      wall: this.wallMaterials[wi],
      roof: this.roofMaterials[ri],
      porchColor: 0x4e4236,
      balconyColor: 0xaeb6c0,
      surfaceId: wi * 31 + ri,
      family: meta.family,
      beltFrac: meta.beltFrac,
      winCols: wm.winCols,
      winSillFracs: wm.winSillFracs,
      winHeadFracs: wm.winHeadFracs,
    };
  }
}
