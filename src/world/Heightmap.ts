import * as THREE from 'three';
import type { HeightmapMeta } from '../types/world';
import { assetUrl } from '../utils/yield';

export class Heightmap {
  readonly meta: HeightmapMeta;
  private readonly data: Uint16Array;
  private readonly invW: number;
  private readonly invH: number;
  private readonly spanH: number;

  private constructor(meta: HeightmapMeta, data: Uint16Array) {
    this.meta = meta;
    this.data = data;
    this.invW = (meta.width - 1) / (meta.maxX - meta.minX);
    this.invH = (meta.height - 1) / (meta.maxZ - meta.minZ);
    this.spanH = meta.maxH - meta.minH;
  }

  static async load(meta: HeightmapMeta): Promise<Heightmap> {
    const res = await fetch(assetUrl(`data/world/${meta.file}`));
    if (!res.ok) throw new Error(`Failed to load heightmap: HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    return new Heightmap(meta, new Uint16Array(buf));
  }

  private sampleGrid(ix: number, iy: number): number {
    const x = Math.max(0, Math.min(this.meta.width - 1, ix));
    const y = Math.max(0, Math.min(this.meta.height - 1, iy));
    const u = this.data[y * this.meta.width + x];
    return this.meta.minH + (u / 65535) * this.spanH;
  }

  getHeight(x: number, z: number): number {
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

  getNormal(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    const e = 2.0;
    const hL = this.getHeight(x - e, z);
    const hR = this.getHeight(x + e, z);
    const hD = this.getHeight(x, z - e);
    const hU = this.getHeight(x, z + e);
    return out.set(hL - hR, 2 * e, hD - hU).normalize();
  }
}
