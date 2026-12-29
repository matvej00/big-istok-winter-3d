import * as THREE from 'three';
import type { BuildingStyle } from '../types/world';

/** Deterministic PRNG for procedural Ural facade generation */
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

/**
 * Generates >= 180 distinct Ural building surfaces client-side (zero network bytes!)
 * using tiled CanvasTexture atlases with mipmaps, bump, roughness, and evening emissive windows.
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
  private maxAniso: number;
  private surfaceCount = 0;

  // Shared materials for evening emissive toggles
  private readonly emissiveMats: THREE.MeshStandardMaterial[] = [];

  constructor(renderer: THREE.WebGLRenderer) {
    this.maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.buildWalls();
    this.buildRoofs();
    this.surfaceCount = this.wallMaterials.length + this.roofMaterials.length;
  }

  get totalSurfaces(): number {
    return this.surfaceCount;
  }

  setEvening(isEvening: boolean): void {
    const intensity = isEvening ? 1.55 : 0.0;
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

  private configureTex(canvas: HTMLCanvasElement, isColor: boolean, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = this.maxAniso;
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private makeFacade(opts: {
    seed: number;
    base: string;
    accent: string;
    trim: string;
    kind: 'log' | 'clapboard' | 'brick' | 'panel' | 'stucco' | 'corrugated' | 'garage';
    cols: number;
    rows: number;
    nalichnik: boolean;
    roughness: number;
  }): THREE.MeshStandardMaterial {
    const S = 256;
    const cDiff = document.createElement('canvas');
    cDiff.width = S;
    cDiff.height = S;
    const ctx = cDiff.getContext('2d')!;

    const cEm = document.createElement('canvas');
    cEm.width = S;
    cEm.height = S;
    const ectx = cEm.getContext('2d')!;
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, S, S);

    const rand = mulberry32(opts.seed);

    // Base fill
    ctx.fillStyle = opts.base;
    ctx.fillRect(0, 0, S, S);

    // Structural texture pattern
    if (opts.kind === 'log') {
      const logH = 16;
      for (let y = 0; y < S; y += logH) {
        const g = ctx.createLinearGradient(0, y, 0, y + logH);
        g.addColorStop(0, 'rgba(0,0,0,0.28)');
        g.addColorStop(0.28, 'rgba(255,255,255,0.1)');
        g.addColorStop(0.75, 'rgba(0,0,0,0.06)');
        g.addColorStop(1, 'rgba(0,0,0,0.34)');
        ctx.fillStyle = g;
        ctx.fillRect(0, y, S, logH);
        // Subtle knot/grain
        ctx.fillStyle = 'rgba(40,20,8,0.1)';
        ctx.fillRect(rand() * S, y + 4, 28 + rand() * 30, 2);
      }
    } else if (opts.kind === 'clapboard') {
      for (let y = 0; y < S; y += 10) {
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(0, y, S, 2);
        ctx.fillStyle = 'rgba(0,0,0,0.18)';
        ctx.fillRect(0, y + 8, S, 2);
      }
    } else if (opts.kind === 'brick') {
      const bh = 8;
      const bw = 18;
      for (let y = 0; y < S; y += bh) {
        const off = ((y / bh) % 2) * (bw / 2);
        for (let x = -bw; x < S + bw; x += bw) {
          const tint = (rand() - 0.5) * 28;
          ctx.fillStyle = tint > 0 ? `rgba(255,245,235,${tint / 255})` : `rgba(20,10,5,${-tint / 255})`;
          ctx.fillRect(x + off + 1, y + 1, bw - 2, bh - 2);
        }
        ctx.fillStyle = 'rgba(210,204,196,0.28)';
        ctx.fillRect(0, y, S, 1);
      }
    } else if (opts.kind === 'panel') {
      const pw = S / Math.max(1, opts.cols);
      const ph = S / Math.max(1, opts.rows);
      ctx.strokeStyle = 'rgba(0,0,0,0.24)';
      ctx.lineWidth = 2;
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
      // Subtle Ural winter weathering noise
      for (let i = 0; i < 420; i++) {
        ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
        ctx.fillRect(rand() * S, rand() * S, 4 + rand() * 8, 4 + rand() * 8);
      }
    } else if (opts.kind === 'corrugated' || opts.kind === 'garage') {
      for (let x = 0; x < S; x += 8) {
        ctx.fillStyle = 'rgba(255,255,255,0.09)';
        ctx.fillRect(x, 0, 3, S);
        ctx.fillStyle = 'rgba(0,0,0,0.2)';
        ctx.fillRect(x + 4, 0, 3, S);
      }
      if (opts.kind === 'garage') {
        // Steel double doors
        ctx.fillStyle = opts.accent;
        ctx.fillRect(36, 54, S - 72, S - 58);
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.lineWidth = 3;
        ctx.strokeRect(36, 54, S - 72, S - 58);
        ctx.beginPath();
        ctx.moveTo(S / 2, 54);
        ctx.lineTo(S / 2, S - 4);
        ctx.stroke();
        // Snow drift line at bottom
        ctx.fillStyle = '#dde7f2';
        ctx.fillRect(0, S - 10, S, 10);
      }
    } else {
      // Stucco
      for (let i = 0; i < 650; i++) {
        ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)';
        ctx.fillRect(rand() * S, rand() * S, 3, 3);
      }
    }

    // Plinth & frost band along bottom
    if (opts.kind !== 'garage') {
      ctx.fillStyle = 'rgba(40,46,56,0.34)';
      ctx.fillRect(0, S - 18, S, 18);
      ctx.fillStyle = 'rgba(220,234,248,0.42)';
      ctx.fillRect(0, S - 6, S, 6);
    }

    // Windows
    if (opts.cols > 0 && opts.rows > 0) {
      const cellW = S / opts.cols;
      const cellH = S / opts.rows;
      const winW = cellW * (opts.kind === 'corrugated' ? 0.62 : 0.44);
      const winH = cellH * (opts.kind === 'corrugated' ? 0.42 : 0.5);

      for (let r = 0; r < opts.rows; r++) {
        for (let c = 0; c < opts.cols; c++) {
          const wx = c * cellW + (cellW - winW) / 2;
          const wy = r * cellH + (cellH - winH) / 2 - 2;

          // Carved Ural nalichnik frame for wooden/historic homes
          if (opts.nalichnik) {
            ctx.fillStyle = opts.trim;
            ctx.fillRect(wx - 5, wy - 6, winW + 10, winH + 12);
            // Decorative triangular crown
            ctx.beginPath();
            ctx.moveTo(wx - 7, wy - 6);
            ctx.lineTo(wx + winW / 2, wy - 15);
            ctx.lineTo(wx + winW + 7, wy - 6);
            ctx.closePath();
            ctx.fill();
            // Lower apron
            ctx.fillRect(wx - 3, wy + winH + 6, winW + 6, 4);
          } else {
            // Simple sill & recess shadow
            ctx.fillStyle = 'rgba(0,0,0,0.28)';
            ctx.fillRect(wx - 2, wy - 2, winW + 4, winH + 4);
            ctx.fillStyle = opts.trim;
            ctx.fillRect(wx - 3, wy + winH, winW + 6, 4);
          }

          // Glass reflection gradient (cool winter sky)
          const gg = ctx.createLinearGradient(wx, wy, wx, wy + winH);
          gg.addColorStop(0, '#2c4664');
          gg.addColorStop(0.5, '#4c6d8e');
          gg.addColorStop(1, '#1d2d40');
          ctx.fillStyle = gg;
          ctx.fillRect(wx, wy, winW, winH);

          // Mullion cross
          ctx.fillStyle = opts.trim;
          ctx.fillRect(wx + winW / 2 - 1.5, wy, 3, winH);
          ctx.fillRect(wx, wy + winH * 0.4, winW, 2.5);

          // Subtle snow on sill
          ctx.fillStyle = '#e8f1fb';
          ctx.fillRect(wx - 2, wy + winH - 2, winW + 4, 3);

          // Evening warm lit window (probability ~58%)
          if (rand() < 0.62) {
            const warm = rand() > 0.35 ? '#ffd48b' : '#ffbf66';
            ectx.fillStyle = warm;
            ectx.fillRect(wx + 2, wy + 2, winW - 4, winH - 4);
            ectx.fillStyle = '#000000';
            ectx.fillRect(wx + winW / 2 - 1.5, wy, 3, winH);
            ectx.fillRect(wx, wy + winH * 0.4, winW, 2.5);
          }
        }
      }
    }

    const map = this.configureTex(cDiff, true, 1, 1);
    const emMap = this.configureTex(cEm, true, 1, 1);

    const mat = new THREE.MeshStandardMaterial({
      map,
      emissive: new THREE.Color('#ffcf86'),
      emissiveMap: emMap,
      emissiveIntensity: 0.0,
      roughness: opts.roughness,
      metalness: opts.kind === 'corrugated' || opts.kind === 'garage' ? 0.35 : 0.04,
    });
    this.emissiveMats.push(mat);
    return mat;
  }

  private buildWalls(): void {
    // 1. Private Ural wooden & brick houses (66 variations)
    const logColors = [
      '#7f5838', '#8d643f', '#6b472b', '#9a714a', '#755336', '#a47e54', '#634329', '#8a5d3b', '#926b46', '#5c3e26',
    ];
    const clapColors = [
      '#4f7086', '#5d8170', '#8f7254', '#b8ad94', '#6d7a89', '#7d5748', '#c3b8a0', '#5a6e59', '#948369', '#a58c73',
      '#637f92', '#827564', '#b3a38d', '#4f6457',
    ];
    const trimColors = ['#eef3f7', '#d9e7f0', '#5ea1b8', '#f0e2c6', '#c6d8e3', '#e6b87a'];
    const houseBrick = ['#9b5342', '#a85f4b', '#87483a', '#c9baa2', '#b9a68b', '#dfd5c2', '#a66e54', '#8e5a49', '#cfc2ab', '#9c6252'];
    const houseStucco = ['#dfd7c8', '#d2ccc0', '#cad4da', '#ded2bc', '#d4c3b4', '#e3dcd0', '#c7cfd1', '#d8cbb5'];

    let seed = 1001;
    // 20 log variations
    for (let i = 0; i < 20; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: logColors[i % logColors.length],
          accent: '#513722',
          trim: trimColors[i % trimColors.length],
          kind: 'log',
          cols: 2 + (i % 2),
          rows: 1,
          nalichnik: true,
          roughness: 0.9,
        })
      );
    }
    // 22 clapboard variations
    for (let i = 0; i < 22; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: clapColors[i % clapColors.length],
          accent: '#3e4a52',
          trim: trimColors[(i + 1) % trimColors.length],
          kind: 'clapboard',
          cols: 2 + (i % 2),
          rows: 1 + (i % 3 === 0 ? 1 : 0),
          nalichnik: i % 2 === 0,
          roughness: 0.85,
        })
      );
    }
    // 14 brick houses
    for (let i = 0; i < 14; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: houseBrick[i % houseBrick.length],
          accent: '#63372d',
          trim: '#eceff2',
          kind: 'brick',
          cols: 2 + (i % 2),
          rows: 1 + (i % 2),
          nalichnik: i % 3 === 0,
          roughness: 0.88,
        })
      );
    }
    // 10 stucco cottages
    for (let i = 0; i < 10; i++) {
      this.houseIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: houseStucco[i % houseStucco.length],
          accent: '#7a7268',
          trim: '#f0f3f7',
          kind: 'stucco',
          cols: 2,
          rows: 1 + (i % 2),
          nalichnik: false,
          roughness: 0.84,
        })
      );
    }

    // 2. Soviet & modern apartment blocks (36 variations)
    const aptPalettes = [
      '#c5c3bc', '#b6bbc2', '#d2c2ab', '#ad8f7c', '#b9c1ba', '#d7d1c4',
      '#a8b3bd', '#c7b29c', '#9ea4aa', '#d1c8b8', '#b89f8d', '#b4bcc2',
    ];
    for (let i = 0; i < 36; i++) {
      this.aptIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: aptPalettes[i % aptPalettes.length],
          accent: '#595f66',
          trim: i % 2 === 0 ? '#eef2f5' : '#cfd5db',
          kind: i % 3 === 0 ? 'brick' : 'panel',
          cols: 3 + (i % 3),
          rows: 2 + (i % 3),
          nalichnik: false,
          roughness: 0.87,
        })
      );
    }

    // 3. Public / school / retail / office (24 variations)
    const pubColors = ['#b76c55', '#d9cbb3', '#c8c0b4', '#b8c3cc', '#d4d8da', '#a65d48', '#d6b88e', '#c1b5a1'];
    for (let i = 0; i < 24; i++) {
      this.pubIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: pubColors[i % pubColors.length],
          accent: '#4a5562',
          trim: '#f4f6f8',
          kind: i % 2 === 0 ? 'brick' : 'stucco',
          cols: 3 + (i % 2),
          rows: 2,
          nalichnik: false,
          roughness: 0.8,
        })
      );
    }

    // 4. Industrial / warehouse (16 variations)
    const indColors = ['#7c868e', '#6f7b83', '#8b8e88', '#68747d', '#989a95', '#7e6f67', '#5f6f7d', '#869098'];
    for (let i = 0; i < 16; i++) {
      this.indIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: indColors[i % indColors.length],
          accent: '#3e474e',
          trim: '#bcc4cc',
          kind: i % 2 === 0 ? 'corrugated' : 'panel',
          cols: 3,
          rows: 1,
          nalichnik: false,
          roughness: 0.62,
        })
      );
    }

    // 5. Garages (18 variations)
    const garColors = ['#697882', '#5f7368', '#7c6556', '#858a8e', '#4f6270', '#8d5b4e'];
    const doorColors = ['#3b5060', '#485a4d', '#5c3c31', '#4d5258', '#2f4556', '#6b4135'];
    for (let i = 0; i < 18; i++) {
      this.garIndices.push(this.wallMaterials.length);
      this.wallMaterials.push(
        this.makeFacade({
          seed: seed++,
          base: garColors[i % garColors.length],
          accent: doorColors[i % doorColors.length],
          trim: '#cfd5dc',
          kind: 'garage',
          cols: 0,
          rows: 0,
          nalichnik: false,
          roughness: 0.68,
        })
      );
    }

    // Porch & balcony palette accents (adds extra visual diversity)
    this.porchColors.push(
      0x5c422c, 0x705338, 0x4b5963, 0x6b6d70, 0x7d4c3e, 0x4d6055,
      0x8b6a48, 0x57524e, 0x43515f, 0x917a5e, 0x604c3f, 0x526468
    );
    this.balconyColors.push(
      0xc7d0d9, 0x8ea0b0, 0xd1c5b3, 0x7a8a96, 0x9f8b77, 0x6d7d74,
      0xbbb5ab, 0x5a6e7c, 0xa8927c, 0x8b959e
    );
  }

  private buildRoofs(): void {
    // 32 snow-dusted Ural roofs (metal tile, slate, galvanized tin, tar flat roof)
    const roofDefs: { base: string; snow: number; kind: 'rib' | 'slate' | 'flat'; seed: number }[] = [];
    const baseColors = [
      '#583230', '#3d5247', '#4b5563', '#36495c', '#5e4c3f', '#6b6f75', '#42474d', '#6e3d35',
    ];
    for (let i = 0; i < 32; i++) {
      roofDefs.push({
        base: baseColors[i % baseColors.length],
        snow: 0.48 + ((i * 7) % 10) * 0.042,
        kind: i % 3 === 0 ? 'rib' : i % 3 === 1 ? 'slate' : 'flat',
        seed: 5000 + i,
      });
    }

    for (const def of roofDefs) {
      const S = 128;
      const c = document.createElement('canvas');
      c.width = S;
      c.height = S;
      const ctx = c.getContext('2d')!;
      const rand = mulberry32(def.seed);

      ctx.fillStyle = def.base;
      ctx.fillRect(0, 0, S, S);

      if (def.kind === 'rib') {
        for (let x = 0; x < S; x += 8) {
          ctx.fillStyle = 'rgba(0,0,0,0.22)';
          ctx.fillRect(x, 0, 2, S);
        }
      } else if (def.kind === 'slate') {
        for (let y = 0; y < S; y += 12) {
          ctx.fillStyle = 'rgba(0,0,0,0.18)';
          ctx.fillRect(0, y, S, 2);
          for (let x = 0; x < S; x += 16) {
            ctx.fillStyle = 'rgba(255,255,255,0.06)';
            ctx.fillRect(x + ((y / 12) % 2) * 8, y + 2, 14, 4);
          }
        }
      }

      // Snow cover patches
      for (let i = 0; i < 240; i++) {
        if (rand() < def.snow) {
          const r = 6 + rand() * 20;
          ctx.fillStyle = `rgba(228,238,249,${0.55 + rand() * 0.35})`;
          ctx.beginPath();
          ctx.arc(rand() * S, rand() * S, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Overall crisp winter dusting
      ctx.fillStyle = `rgba(232,240,250,${0.48 + def.snow * 0.25})`;
      ctx.fillRect(0, 0, S, S);

      const map = this.configureTex(c, true, 1, 1);
      this.roofMaterials.push(
        new THREE.MeshStandardMaterial({
          map,
          roughness: 0.78,
          metalness: def.kind === 'rib' ? 0.14 : 0.04,
        })
      );
    }
  }
}
