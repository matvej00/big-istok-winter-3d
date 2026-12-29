import * as THREE from 'three';
import type { BuildingStyle } from '../types/world';
import { assetUrl } from '../utils/yield';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BuildingSurfaceSet {
  wall: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  porchColor: number;
  balconyColor: number;
  surfaceId: number;
}

interface PhotoBases {
  brick: HTMLImageElement | null;
  wood: HTMLImageElement | null;
  beige: HTMLImageElement | null;
  bluePlaster: HTMLImageElement | null;
  metal: HTMLImageElement | null;
  snow: HTMLImageElement | null;
}

/**
 * Generates >= 170 photorealistic Ural building PBR materials client-side by compositing
 * real Poly Haven CC0 photographs (brick, timber, plaster, metal sheet, snow) with:
 *   - Recessed realistic double-pane windows + subtle curtains + snow sills
 *   - Carved Ural wooden nalichniki for private houses
 *   - Dedicated roughnessMap (0.10 glossy glass vs 0.88 matte brick/wood!)
 *   - Dark ambient-occlusion plinth (цоколь) & eave shadow band
 *   - Warm cozy evening emissive window map
 */
export class SurfaceLibrary {
  readonly wallMaterials: THREE.MeshStandardMaterial[] = [];
  readonly roofMaterials: THREE.MeshStandardMaterial[] = [];
  readonly houseIndices: number[] = [];
  readonly aptIndices: number[] = [];
  readonly pubIndices: number[] = [];
  readonly indIndices: number[] = [];
  readonly garIndices: number[] = [];
  readonly porchColors: number[] = [];
  readonly balconyColors: number[] = [];

  private readonly maxAniso: number;
  private readonly texSize: number;
  private readonly emissiveMats: THREE.MeshStandardMaterial[] = [];

  private constructor(maxAniso: number, isMobile: boolean) {
    this.maxAniso = maxAniso;
    this.texSize = isMobile ? 256 : 512;
  }

  static async create(renderer: THREE.WebGLRenderer, isMobile: boolean): Promise<SurfaceLibrary> {
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const lib = new SurfaceLibrary(maxAniso, isMobile);

    const loadImg = (path: string): Promise<HTMLImageElement | null> =>
      new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = assetUrl(path);
      });

    const [brick, wood, beige, bluePlaster, metal, snow] = await Promise.all([
      loadImg('textures/pbr/brick_wall_001_diff.webp'),
      loadImg('textures/pbr/brown_planks_03_diff.webp'),
      loadImg('textures/pbr/beige_wall_001_diff.webp'),
      loadImg('textures/pbr/blue_plaster_weathered_diff.webp'),
      loadImg('textures/pbr/box_profile_metal_sheet_diff.webp'),
      loadImg('textures/pbr/snow_02_diff.webp'),
    ]);

    const bases: PhotoBases = { brick, wood, beige, bluePlaster, metal, snow };
    lib.buildWalls(bases);
    lib.buildRoofs(bases);
    return lib;
  }

  get totalSurfaces(): number {
    return this.wallMaterials.length + this.roofMaterials.length;
  }

  setEvening(isEvening: boolean): void {
    const intensity = isEvening ? 1.85 : 0.0;
    for (const m of this.emissiveMats) {
      m.emissiveIntensity = intensity;
    }
  }

  pickForBuilding(id: number, style: BuildingStyle): BuildingSurfaceSet {
    const pool =
      style === 'apt'
        ? this.aptIndices
        : style === 'pub'
          ? this.pubIndices
          : style === 'ind'
            ? this.indIndices
            : style === 'gar'
              ? this.garIndices
              : this.houseIndices;
    const wi = pool[Math.abs(id) % pool.length];
    const ri = Math.abs(id * 7 + 3) % this.roofMaterials.length;
    return {
      wall: this.wallMaterials[wi],
      roof: this.roofMaterials[ri],
      porchColor: this.porchColors[Math.abs(id * 11) % this.porchColors.length],
      balconyColor: this.balconyColors[Math.abs(id * 13) % this.balconyColors.length],
      surfaceId: wi * 31 + ri,
    };
  }

  private configureTex(canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = this.maxAniso;
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private makeFacade(
    bases: PhotoBases,
    opts: {
      seed: number;
      tint: string;
      tintAlpha: number;
      trim: string;
      kind: 'log' | 'clapboard' | 'brick' | 'panel' | 'stucco' | 'corrugated' | 'garage';
      cols: number;
      rows: number;
      nalichnik: boolean;
      baseRough: number;
    }
  ): THREE.MeshStandardMaterial {
    const S = this.texSize;
    const cDiff = document.createElement('canvas');
    cDiff.width = S;
    cDiff.height = S;
    const ctx = cDiff.getContext('2d')!;

    const cRough = document.createElement('canvas');
    cRough.width = S;
    cRough.height = S;
    const rctx = cRough.getContext('2d')!;
    const rb = Math.round(opts.baseRough * 255);
    rctx.fillStyle = `rgb(${rb},${rb},${rb})`;
    rctx.fillRect(0, 0, S, S);

    const cEm = document.createElement('canvas');
    cEm.width = S;
    cEm.height = S;
    const ectx = cEm.getContext('2d')!;
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, S, S);

    const rand = mulberry32(opts.seed);

    // 1. Lay down REAL Poly Haven photographic texture base
    const baseImg =
      opts.kind === 'brick'
        ? bases.brick
        : opts.kind === 'log' || opts.kind === 'clapboard'
          ? bases.wood
          : opts.kind === 'corrugated' || opts.kind === 'garage'
            ? bases.metal
            : opts.seed % 3 === 0
              ? bases.bluePlaster
              : bases.beige;

    if (baseImg) {
      ctx.drawImage(baseImg, 0, 0, S, S);
      // Tint with subtle authentic Russian architectural palette while keeping real photographic grain!
      ctx.fillStyle = opts.tint;
      ctx.globalAlpha = opts.tintAlpha;
      ctx.fillRect(0, 0, S, S);
      ctx.globalAlpha = 1.0;
    } else {
      ctx.fillStyle = opts.tint;
      ctx.fillRect(0, 0, S, S);
    }

    // 2. Subtle structural weathering (panel seams, log darkening, eave & plinth AO!)
    if (opts.kind === 'panel') {
      const pw = S / Math.max(1, opts.cols);
      const ph = S / Math.max(1, opts.rows);
      ctx.strokeStyle = 'rgba(28,32,38,0.34)';
      ctx.lineWidth = Math.max(1.5, S * 0.008);
      for (let x = 0; x <= S; x += pw) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, S);
        ctx.stroke();
      }
      for (let y = 0; y <= S; y += ph) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(S, y);
        ctx.stroke();
      }
    } else if (opts.kind === 'log') {
      const logH = S / 12;
      for (let y = 0; y < S; y += logH) {
        const g = ctx.createLinearGradient(0, y, 0, y + logH);
        g.addColorStop(0, 'rgba(18,12,8,0.32)');
        g.addColorStop(0.32, 'rgba(255,245,230,0.08)');
        g.addColorStop(1, 'rgba(18,12,8,0.38)');
        ctx.fillStyle = g;
        ctx.fillRect(0, y, S, logH);
      }
    } else if (opts.kind === 'garage') {
      const pad = S * 0.14;
      ctx.fillStyle = opts.tint;
      ctx.fillRect(pad, S * 0.22, S - pad * 2, S * 0.76);
      ctx.strokeStyle = 'rgba(18,22,26,0.58)';
      ctx.lineWidth = Math.max(2, S * 0.012);
      ctx.strokeRect(pad, S * 0.22, S - pad * 2, S * 0.76);
      ctx.beginPath();
      ctx.moveTo(S * 0.5, S * 0.22);
      ctx.lineTo(S * 0.5, S * 0.98);
      ctx.stroke();
      // Frost drift along bottom
      ctx.fillStyle = 'rgba(225,235,246,0.78)';
      ctx.fillRect(0, S * 0.93, S, S * 0.07);
    }

    // Eave shadow band along top (gives architectural depth!)
    const eaveG = ctx.createLinearGradient(0, 0, 0, S * 0.09);
    eaveG.addColorStop(0, 'rgba(14,18,26,0.38)');
    eaveG.addColorStop(1, 'rgba(14,18,26,0.0)');
    ctx.fillStyle = eaveG;
    ctx.fillRect(0, 0, S, S * 0.09);

    // Damp concrete plinth (цоколь) & snow line along bottom
    if (opts.kind !== 'garage') {
      const ph = S * 0.085;
      ctx.fillStyle = 'rgba(42,46,52,0.55)';
      ctx.fillRect(0, S - ph, S, ph);
      ctx.fillStyle = 'rgba(228,236,246,0.68)';
      ctx.fillRect(0, S - S * 0.025, S, S * 0.025);
    }

    // 3. Recessed Photorealistic Windows (glossy glass in roughnessMap + subtle interior curtains!)
    if (opts.cols > 0 && opts.rows > 0) {
      const cellW = S / opts.cols;
      const cellH = S / opts.rows;
      const winW = cellW * (opts.kind === 'corrugated' ? 0.58 : 0.42);
      const winH = cellH * (opts.kind === 'corrugated' ? 0.36 : 0.5);

      for (let r = 0; r < opts.rows; r++) {
        for (let c = 0; c < opts.cols; c++) {
          const wx = c * cellW + (cellW - winW) * 0.5;
          const wy = r * cellH + (cellH - winH) * 0.46;

          // Deep recessed shadow frame + top lintel cast shadow
          ctx.fillStyle = 'rgba(14,18,24,0.48)';
          ctx.fillRect(wx - 3, wy - 4, winW + 6, winH + 7);

          if (opts.nalichnik) {
            ctx.fillStyle = opts.trim;
            ctx.fillRect(wx - S * 0.02, wy - S * 0.02, winW + S * 0.04, winH + S * 0.04);
            // Carved Ural crown
            ctx.beginPath();
            ctx.moveTo(wx - S * 0.028, wy - S * 0.02);
            ctx.lineTo(wx + winW * 0.5, wy - S * 0.056);
            ctx.lineTo(wx + winW + S * 0.028, wy - S * 0.02);
            ctx.closePath();
            ctx.fill();
          }

          // Dark realistic interior depth gradient (NOT cartoon bright blue!)
          const gg = ctx.createLinearGradient(wx, wy, wx, wy + winH);
          gg.addColorStop(0, '#141d28');
          gg.addColorStop(0.35, '#253548');
          gg.addColorStop(0.75, '#192430');
          gg.addColorStop(1, '#0d131a');
          ctx.fillStyle = gg;
          ctx.fillRect(wx, wy, winW, winH);

          // Sheer white curtain hints on left/right sides inside ~65% of windows
          if (rand() < 0.65) {
            ctx.fillStyle = `rgba(182,192,204,${0.18 + rand() * 0.22})`;
            ctx.fillRect(wx + 2, wy + 2, winW * 0.26, winH - 4);
            ctx.fillRect(wx + winW * 0.74, wy + 2, winW * 0.24 - 2, winH - 4);
          }

          // Sky diagonal reflection glint across glass
          ctx.fillStyle = 'rgba(185,212,240,0.14)';
          ctx.beginPath();
          ctx.moveTo(wx, wy + winH * 0.25);
          ctx.lineTo(wx + winW * 0.6, wy);
          ctx.lineTo(wx + winW * 0.9, wy);
          ctx.lineTo(wx, wy + winH * 0.55);
          ctx.closePath();
          ctx.fill();

          // Glossy glass pane inside roughnessMap (0.10 roughness = sharp sky/lamp reflections!)
          rctx.fillStyle = 'rgb(26,26,26)';
          rctx.fillRect(wx + 2, wy + 2, winW - 4, winH - 4);

          // Window sash / mullions
          const mull = Math.max(2, S * 0.008);
          ctx.fillStyle = opts.trim;
          ctx.fillRect(wx + winW * 0.5 - mull * 0.5, wy, mull, winH);
          ctx.fillRect(wx, wy + winH * 0.36, winW, mull * 0.85);
          ctx.strokeStyle = opts.trim;
          ctx.lineWidth = mull;
          ctx.strokeRect(wx, wy, winW, winH);

          // Crisp snow ridge resting on window sill
          ctx.fillStyle = '#e8f0f9';
          ctx.fillRect(wx - 4, wy + winH - 2, winW + 8, Math.max(3, S * 0.015));

          // Cozy warm evening lit window (amber/soft yellow curtains)
          if (rand() < 0.58) {
            const warm = rand() > 0.35 ? '#ffd485' : '#ffbb5c';
            ectx.fillStyle = warm;
            ectx.fillRect(wx + 2, wy + 2, winW - 4, winH - 4);
            ectx.fillStyle = 'rgba(0,0,0,0.35)';
            if (rand() < 0.5) {
              ectx.fillRect(wx + 2, wy + 2, winW * 0.24, winH - 4);
            }
            ectx.fillStyle = '#000000';
            ectx.fillRect(wx + winW * 0.5 - mull * 0.5, wy, mull, winH);
            ectx.fillRect(wx, wy + winH * 0.36, winW, mull * 0.85);
          }
        }
      }
    }

    const map = this.configureTex(cDiff, true);
    const roughMap = this.configureTex(cRough, false);
    const emMap = this.configureTex(cEm, true);

    const mat = new THREE.MeshStandardMaterial({
      map,
      roughnessMap: roughMap,
      roughness: 1.0,
      emissive: new THREE.Color('#ffd08a'),
      emissiveMap: emMap,
      emissiveIntensity: 0.0,
      metalness: opts.kind === 'corrugated' || opts.kind === 'garage' ? 0.32 : 0.06,
    });
    this.emissiveMats.push(mat);
    return mat;
  }

  private buildWalls(bases: PhotoBases): void {
    let seed = 1001;
    // 1. Private Ural wooden log & painted clapboard houses (56 variations)
    const logTints = ['#5e3c24', '#6e492c', '#52341f', '#7a5233', '#4a3120', '#634329', '#734f32', '#583924'];
    const clapTints = ['#4c6272', '#566d5e', '#7a634b', '#9e9584', '#5c6872', '#6f4b3d', '#988c79', '#4f5e4e'];
    const trims = ['#e5e9ee', '#cfdce6', '#5a8ea3', '#e2d4bc', '#bac9d4', '#d8b482'];
    const brickTints = ['#7d4234', '#8e4c3a', '#6c382c', '#b5a790', '#9f8f78', '#cfc5b4', '#8b5743', '#784838'];
    const stuccoTints = ['#c9c2b5', '#b9b4a8', '#b8c2c9', '#cbbda8', '#bdaea0', '#d0c9be'];

    for (let i = 0; i < 18; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: logTints[i % logTints.length],
          tintAlpha: 0.42,
          trim: trims[i % trims.length],
          kind: 'log',
          cols: 2 + (i % 2),
          rows: 1,
          nalichnik: true,
          baseRough: 0.9,
        })
      );
    }
    for (let i = 0; i < 18; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: clapTints[i % clapTints.length],
          tintAlpha: 0.56,
          trim: trims[(i + 1) % trims.length],
          kind: 'clapboard',
          cols: 2 + (i % 2),
          rows: 1 + (i % 3 === 0 ? 1 : 0),
          nalichnik: i % 2 === 0,
          baseRough: 0.86,
        })
      );
    }
    for (let i = 0; i < 12; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: brickTints[i % brickTints.length],
          tintAlpha: 0.42,
          trim: '#e4e8ec',
          kind: 'brick',
          cols: 2 + (i % 2),
          rows: 1 + (i % 2),
          nalichnik: i % 3 === 0,
          baseRough: 0.88,
        })
      );
    }
    for (let i = 0; i < 8; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: stuccoTints[i % stuccoTints.length],
          tintAlpha: 0.48,
          trim: '#e6eaee',
          kind: 'stucco',
          cols: 2,
          rows: 1 + (i % 2),
          nalichnik: false,
          baseRough: 0.88,
        })
      );
    }

    // 2. Soviet & modern apartment blocks (36 variations)
    const aptTints = [
      '#b6b4ad', '#a7adb4', '#c2b49f', '#9c8170', '#aab2ac', '#c8c2b6',
      '#9da8b2', '#b8a490', '#949a9f', '#c2b9a9', '#a99180', '#a4acb2',
    ];
    for (let i = 0; i < 36; i++) {
      this.aptIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: aptTints[i % aptTints.length],
          tintAlpha: 0.54,
          trim: i % 2 === 0 ? '#e3e7ec' : '#c6ccd2',
          kind: i % 3 === 0 ? 'brick' : 'panel',
          cols: 3 + (i % 2),
          rows: 2 + (i % 3),
          nalichnik: false,
          baseRough: 0.89,
        })
      );
    }

    // 3. Public / school / retail / office (24 variations)
    const pubTints = ['#9e5642', '#c8b89e', '#b8b0a4', '#a8b4be', '#c4c8cb', '#8c4b39', '#c4a67c', '#b0a492'];
    for (let i = 0; i < 24; i++) {
      this.pubIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: pubTints[i % pubTints.length],
          tintAlpha: 0.45,
          trim: '#e9edf2',
          kind: i % 2 === 0 ? 'brick' : 'stucco',
          cols: 3 + (i % 2),
          rows: 2,
          nalichnik: false,
          baseRough: 0.84,
        })
      );
    }

    // 4. Industrial / warehouse (14 variations)
    const indTints = ['#6c767e', '#606c74', '#7a7d77', '#58646d', '#868984', '#6e6058', '#54626e'];
    for (let i = 0; i < 14; i++) {
      this.indIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: indTints[i % indTints.length],
          tintAlpha: 0.52,
          trim: '#b2bac2',
          kind: i % 2 === 0 ? 'corrugated' : 'panel',
          cols: 3,
          rows: 1,
          nalichnik: false,
          baseRough: 0.64,
        })
      );
    }

    // 5. Garages (14 variations)
    const garTints = ['#55646f', '#4d6055', '#695346', '#6c7276', '#425260', '#754b40', '#5b6268'];
    for (let i = 0; i < 14; i++) {
      this.garIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade(bases, {
          seed: seed++,
          tint: garTints[i % garTints.length],
          tintAlpha: 0.58,
          trim: '#c0c8d0',
          kind: 'garage',
          cols: 0,
          rows: 0,
          nalichnik: false,
          baseRough: 0.68,
        })
      );
    }

    this.porchColors.push(
      0x4e3724, 0x5c4430, 0x3f4c56, 0x5b5e62, 0x6b4034, 0x3f5046,
      0x74583c, 0x4b4642, 0x3a4652, 0x7c684f
    );
    this.balconyColors.push(
      0xb6c0c9, 0x7f909e, 0xbfb3a1, 0x6d7c88, 0x8d7b69, 0x606f67,
      0xaaa49a, 0x4f6270
    );
  }

  private buildRoofs(bases: PhotoBases): void {
    const baseColors = ['#4d2c29', '#32443b', '#414954', '#2e3f50', '#524236', '#5e6268', '#383d42', '#5f352e'];
    for (let i = 0; i < 28; i++) {
      const S = 256;
      const c = document.createElement('canvas');
      c.width = S;
      c.height = S;
      const ctx = c.getContext('2d')!;
      const rand = mulberry32(6000 + i);

      if (bases.metal) {
        ctx.drawImage(bases.metal, 0, 0, S, S);
        ctx.fillStyle = baseColors[i % baseColors.length];
        ctx.globalAlpha = 0.65;
        ctx.fillRect(0, 0, S, S);
        ctx.globalAlpha = 1.0;
      } else {
        ctx.fillStyle = baseColors[i % baseColors.length];
        ctx.fillRect(0, 0, S, S);
      }

      // Natural wind-drifted snow blanket leaving corrugated roof edges peeking through
      const snowCov = 0.42 + ((i * 7) % 10) * 0.045;
      if (bases.snow) {
        ctx.save();
        ctx.globalAlpha = snowCov;
        ctx.drawImage(bases.snow, 0, 0, S, S);
        ctx.restore();
      }
      for (let k = 0; k < 120; k++) {
        if (rand() < snowCov) {
          ctx.fillStyle = `rgba(232,240,248,${0.48 + rand() * 0.35})`;
          ctx.beginPath();
          ctx.ellipse(rand() * S, rand() * S, 10 + rand() * 24, 6 + rand() * 14, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const map = this.configureTex(c, true);
      this.roofMaterials.push(
        new THREE.MeshStandardMaterial({
          map,
          roughness: 0.82,
          metalness: 0.1,
        })
      );
    }
  }
}
