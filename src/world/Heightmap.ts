import * as THREE from 'three';
import type { HeightmapMeta } from '../types/world';
import { assetUrl } from '../utils/yield';
import { fetchWithRetry } from '../utils/net';

/**
 * Shared physics & visual terrain grid specification.
 * Using ONE exact grid matrix for BOTH CANNON.Heightfield and the visual PlaneGeometry
 * guarantees 0.000 m height discrepancy between tires, roads, buildings, and ground!
 */
export const TERRAIN_GRID = {
  startX: -3600,
  startZ: 1400,
  elemSize: 28,
  gridN: 220, // covers X[-3600..2532], Z[-4732..1400]
} as const;

export class Heightmap {
  readonly meta: HeightmapMeta;
  private readonly data: Uint16Array;
  private readonly invW: number;
  private readonly invH: number;
  private readonly spanH: number;
  /** Exact elevation matrix [i][j] shared with CANNON.Heightfield & Terrain Mesh */
  readonly gridMatrix: number[][];

  private constructor(meta: HeightmapMeta, data: Uint16Array) {
    this.meta = meta;
    this.data = data;
    this.invW = (meta.width - 1) / (meta.maxX - meta.minX);
    this.invH = (meta.height - 1) / (meta.maxZ - meta.minZ);
    this.spanH = meta.maxH - meta.minH;

    // Bake exact unified grid matrix once
    const { startX, startZ, elemSize, gridN } = TERRAIN_GRID;
    this.gridMatrix = [];
    for (let i = 0; i < gridN; i++) {
      const col: number[] = [];
      const wx = startX + i * elemSize;
      for (let j = 0; j < gridN; j++) {
        const wz = startZ - j * elemSize;
        col.push(this.sampleRaw(wx, wz));
      }
      this.gridMatrix.push(col);
    }
  }

  static async load(meta: HeightmapMeta): Promise<Heightmap> {
    const buf = await fetchWithRetry(assetUrl(`data/world/${meta.file}`), {
      responseType: 'arrayBuffer',
      retries: 4,
      timeoutMs: 20000,
    });
    return new Heightmap(meta, new Uint16Array(buf));
  }

  private sampleGrid(ix: number, iy: number): number {
    const x = Math.max(0, Math.min(this.meta.width - 1, ix));
    const y = Math.max(0, Math.min(this.meta.height - 1, iy));
    const u = this.data[y * this.meta.width + x];
    return this.meta.minH + (u / 65535) * this.spanH;
  }

  private sampleRaw(x: number, z: number): number {
    const gx = (x - this.meta.minX) * this.invW;
    const gz = (z - this.meta.minZ) * this.invH;
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const fx = Math.max(0, Math.min(1, gx - x0));
    const fz = Math.max(0, Math.min(1, gz - z0));

    const h00 = this.sampleGrid(x0, z0);
    const h10 = this.sampleGrid(x0 + 1, z0);
    const h01 = this.sampleGrid(x0, z0 + 1);
    const h11 = this.sampleGrid(x0 + 1, z0 + 1);

    const hx0 = h00 + (h10 - h00) * fx;
    const hx1 = h01 + (h11 - h01) * fx;
    return hx0 + (hx1 - hx0) * fz;
  }

  /**
   * Exact height on the unified physics/visual Heightfield grid (matches CANNON.Heightfield
   * triangle interpolation so roads, shadows, and wheels align to 0.000 m!).
   */
  getHeight(x: number, z: number): number {
    const { startX, startZ, elemSize, gridN } = TERRAIN_GRID;
    const fi = (x - startX) / elemSize;
    const fj = (startZ - z) / elemSize;
    const i0 = Math.max(0, Math.min(gridN - 2, Math.floor(fi)));
    const j0 = Math.max(0, Math.min(gridN - 2, Math.floor(fj)));
    const u = Math.max(0, Math.min(1, fi - i0));
    const v = Math.max(0, Math.min(1, fj - j0));

    const h00 = this.gridMatrix[i0][j0];
    const h10 = this.gridMatrix[i0 + 1][j0];
    const h01 = this.gridMatrix[i0][j0 + 1];
    const h11 = this.gridMatrix[i0 + 1][j0 + 1];

    // Match triangle split (0,0)-(1,0)-(0,1) and (1,0)-(1,1)-(0,1)
    if (u + v <= 1) {
      return h00 + (h10 - h00) * u + (h01 - h00) * v;
    }
    return h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
  }

  getNormal(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    const e = 3.0;
    const hL = this.getHeight(x - e, z);
    const hR = this.getHeight(x + e, z);
    const hD = this.getHeight(x, z - e);
    const hU = this.getHeight(x, z + e);
    return out.set(hL - hR, 2 * e, hD - hU).normalize();
  }
}
