import * as THREE from 'three';
import { assetUrl } from '../utils/yield';

export interface TreePlacement {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  kind: 'spruce' | 'birch';
}

/**
 * Photorealistic Ural winter trees rendered via InstancedMesh (~3 draw calls/chunk):
 *  - 3D Branched Frosted Ural Birch: tapered white lenticel-barked 3D trunk splitting
 *    into 6 angled branches + airy multi-cluster hoarfrost crowns (NO flat dark X cards!)
 *  - Volumetric Snow-Laden Siberian Spruce: sturdy barked 3D trunk + 4 intersecting alpha
 *    photo planes (45° steps) for lush 360° silhouette from street level & aerial views.
 */
export class TreeLibrary {
  readonly spruceGeo: THREE.BufferGeometry;
  readonly spruceMat: THREE.MeshStandardMaterial;
  readonly birchTrunkGeo: THREE.BufferGeometry;
  readonly birchTrunkMat: THREE.MeshStandardMaterial;
  readonly birchCrownGeo: THREE.BufferGeometry;
  readonly birchCrownMat: THREE.MeshStandardMaterial;
  /** Alias kept for disposal checks */
  readonly birchGeo: THREE.BufferGeometry;

  private constructor(
    spruceGeo: THREE.BufferGeometry,
    spruceMat: THREE.MeshStandardMaterial,
    birchTrunkGeo: THREE.BufferGeometry,
    birchTrunkMat: THREE.MeshStandardMaterial,
    birchCrownGeo: THREE.BufferGeometry,
    birchCrownMat: THREE.MeshStandardMaterial
  ) {
    this.spruceGeo = spruceGeo;
    this.spruceMat = spruceMat;
    this.birchTrunkGeo = birchTrunkGeo;
    this.birchTrunkMat = birchTrunkMat;
    this.birchCrownGeo = birchCrownGeo;
    this.birchCrownMat = birchCrownMat;
    this.birchGeo = birchCrownGeo;
  }

  static async create(maxAniso = 4): Promise<TreeLibrary> {
    const loader = new THREE.TextureLoader();
    const loadCard = (path: string): Promise<THREE.Texture> =>
      new Promise((resolve, reject) => {
        loader.load(
          assetUrl(path),
          (t) => {
            t.colorSpace = THREE.SRGBColorSpace;
            t.anisotropy = maxAniso;
            t.generateMipmaps = true;
            t.minFilter = THREE.LinearMipmapLinearFilter;
            resolve(t);
          },
          undefined,
          reject
        );
      });

    const [spruceTex, birchTex] = await Promise.all([
      loadCard('textures/winter/spruce_card.webp'),
      loadCard('textures/winter/birch_card.webp'),
    ]);

    const spruceMat = new THREE.MeshStandardMaterial({
      map: spruceTex,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.02,
    });

    const birchBarkTex = TreeLibrary.createBirchBarkTexture(maxAniso);
    const birchTrunkMat = new THREE.MeshStandardMaterial({
      map: birchBarkTex,
      roughness: 0.82,
      metalness: 0.02,
    });

    const birchCrownMat = new THREE.MeshStandardMaterial({
      map: birchTex,
      color: 0xffffff,
      alphaTest: 0.34,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.0,
    });

    // 4-plane lush Siberian spruce for rich 360° volume
    const spruceGeo = TreeLibrary.buildCrossedPlanes(7.6, 9.2, 4, -0.35);
    const birchTrunkGeo = TreeLibrary.buildBirchTrunkSkeleton();
    const birchCrownGeo = TreeLibrary.buildBirchCrownClusters();

    return new TreeLibrary(
      spruceGeo,
      spruceMat,
      birchTrunkGeo,
      birchTrunkMat,
      birchCrownGeo,
      birchCrownMat
    );
  }

  /** Realistic white Ural birch bark with horizontal dark lenticels & dark gnarled base */
  private static createBirchBarkTexture(aniso: number): THREE.CanvasTexture {
    const W = 128;
    const H = 256;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#e7eaee';
    ctx.fillRect(0, 0, W, H);

    // Subtle dark furrowed bark near base of trunk
    const bg = ctx.createLinearGradient(0, H * 0.72, 0, H);
    bg.addColorStop(0, 'rgba(38,36,34,0)');
    bg.addColorStop(1, 'rgba(38,36,34,0.82)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, H * 0.72, W, H * 0.28);

    // Classic horizontal dark birch lenticel stripes
    let s = 4242;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 85; i++) {
      const y = rnd() * H;
      const x = rnd() * W;
      const w = 10 + rnd() * 34;
      const h = 1.5 + rnd() * 3.5;
      ctx.fillStyle = `rgba(34,32,30,${0.48 + rnd() * 0.42})`;
      ctx.fillRect(x, y, w, h);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /** Appends a tapered cylindrical limb between two 3D points into raw arrays */
  private static pushLimb(
    pos: number[],
    norm: number[],
    uv: number[],
    idx: number[],
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    r0: number,
    r1: number,
    segs: number
  ): void {
    const dir = new THREE.Vector3().subVectors(p1, p0);
    const len = dir.length();
    if (len < 0.01) return;
    dir.normalize();
    const upRef = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3().crossVectors(dir, upRef).normalize();
    const fwd = new THREE.Vector3().crossVectors(side, dir).normalize();
    const baseVi = pos.length / 3;

    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const nx = side.x * ca + fwd.x * sa;
      const ny = side.y * ca + fwd.y * sa;
      const nz = side.z * ca + fwd.z * sa;

      pos.push(p0.x + nx * r0, p0.y + ny * r0, p0.z + nz * r0);
      norm.push(nx, ny, nz);
      uv.push(i / segs, 0);

      pos.push(p1.x + nx * r1, p1.y + ny * r1, p1.z + nz * r1);
      norm.push(nx, ny, nz);
      uv.push(i / segs, 1);
    }

    for (let i = 0; i < segs; i++) {
      const a = baseVi + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
  }

  /** Builds a single realistic 3D birch skeleton (tapered trunk + 6 angled primary branches + 6 twigs) */
  private static buildBirchTrunkSkeleton(): THREE.BufferGeometry {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    // Graceful slender white Ural birch trunk
    const t0 = new THREE.Vector3(0, -0.35, 0);
    const t1 = new THREE.Vector3(0.06, 3.0, 0.04);
    const t2 = new THREE.Vector3(-0.05, 6.0, 0.10);
    const t3 = new THREE.Vector3(0.04, 8.6, 0.0);
    TreeLibrary.pushLimb(pos, norm, uv, idx, t0, t1, 0.14, 0.10, 7);
    TreeLibrary.pushLimb(pos, norm, uv, idx, t1, t2, 0.10, 0.06, 6);
    TreeLibrary.pushLimb(pos, norm, uv, idx, t2, t3, 0.06, 0.025, 5);

    // 6 slender upward-reaching branches
    const branches = [
      { start: t1, end: new THREE.Vector3(1.35, 5.8, 0.78), r0: 0.06, r1: 0.018 },
      { start: t1, end: new THREE.Vector3(-1.25, 5.6, -0.75), r0: 0.06, r1: 0.018 },
      { start: t1, end: new THREE.Vector3(0.38, 6.1, -1.42), r0: 0.055, r1: 0.016 },
      { start: t2, end: new THREE.Vector3(-1.42, 8.2, 0.92), r0: 0.048, r1: 0.015 },
      { start: t2, end: new THREE.Vector3(1.18, 8.4, -0.58), r0: 0.048, r1: 0.015 },
      { start: t2, end: new THREE.Vector3(0.22, 9.0, 1.18), r0: 0.042, r1: 0.014 },
    ];
    for (const b of branches) {
      TreeLibrary.pushLimb(pos, norm, uv, idx, b.start, b.end, b.r0, b.r1, 5);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return geo;
  }

  /** Airy frosted twig crown cards distributed at branch tips (no boxy X silhouette!) */
  private static buildBirchCrownClusters(): THREE.BufferGeometry {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let vi = 0;

    const addCard = (cx: number, cy: number, cz: number, w: number, h: number, rotY: number, tiltX: number) => {
      const m = new THREE.Matrix4()
        .makeTranslation(cx, cy, cz)
        .multiply(new THREE.Matrix4().makeRotationY(rotY))
        .multiply(new THREE.Matrix4().makeRotationX(tiltX));
      const v = new THREE.Vector3();
      const hw = w * 0.5;
      const hh = h * 0.5;
      const corners = [
        [-hw, -hh, 0, 0.0, 0.25],
        [hw, -hh, 0, 1.0, 0.25],
        [-hw, hh, 0, 0.0, 1.0],
        [hw, hh, 0, 1.0, 1.0],
      ];
      for (const [lx, ly, lz, u, vuv] of corners) {
        v.set(lx, ly, lz).applyMatrix4(m);
        pos.push(v.x, v.y, v.z);
        norm.push(0, 1, 0);
        uv.push(u, vuv);
      }
      idx.push(vi, vi + 1, vi + 2, vi + 2, vi + 1, vi + 3);
      vi += 4;
    };

    const tips = [
      [0.0, 7.6, 0.0, 4.4, 4.4],
      [1.2, 6.2, 0.65, 3.3, 3.2],
      [-1.15, 6.1, -0.6, 3.3, 3.2],
      [0.35, 6.4, -1.25, 3.2, 3.0],
      [-1.15, 7.9, 0.8, 3.0, 2.9],
      [1.0, 8.1, -0.45, 3.0, 2.9],
    ];
    for (let i = 0; i < tips.length; i++) {
      const [x, y, z, w, h] = tips[i];
      addCard(x, y, z, w, h, i * 1.15, 0.14);
      addCard(x, y, z, w * 0.92, h * 0.92, i * 1.15 + Math.PI * 0.52, -0.1);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return geo;
  }

  private static buildCrossedPlanes(width: number, height: number, count: number, yBase: number): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    let vi = 0;

    for (let k = 0; k < count; k++) {
      const ang = (k / count) * Math.PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const hw = width * 0.5;
      const corners = [
        [-hw, yBase, 0, 0],
        [hw, yBase, 1, 0],
        [-hw, yBase + height, 0, 1],
        [hw, yBase + height, 1, 1],
      ];
      for (const [lx, ly, u, v] of corners) {
        positions.push(lx * ca, ly, lx * sa);
        normals.push(0, 1, 0);
        uvs.push(u, v);
      }
      indices.push(vi, vi + 1, vi + 2, vi + 2, vi + 1, vi + 3);
      vi += 4;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  buildInstancedBatch(placements: TreePlacement[]): THREE.Group {
    const g = new THREE.Group();
    const spruces = placements.filter((p) => p.kind === 'spruce');
    const birches = placements.filter((p) => p.kind === 'birch');
    const dummy = new THREE.Object3D();

    if (spruces.length > 0) {
      const im = new THREE.InstancedMesh(this.spruceGeo, this.spruceMat, spruces.length);
      im.castShadow = true;
      im.receiveShadow = true;
      for (let i = 0; i < spruces.length; i++) {
        const p = spruces[i];
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
      }
      im.instanceMatrix.needsUpdate = true;
      g.add(im);
    }

    if (birches.length > 0) {
      const tr = new THREE.InstancedMesh(this.birchTrunkGeo, this.birchTrunkMat, birches.length);
      const cr = new THREE.InstancedMesh(this.birchCrownGeo, this.birchCrownMat, birches.length);
      tr.castShadow = true;
      tr.receiveShadow = true;
      cr.castShadow = false;
      cr.receiveShadow = true;
      for (let i = 0; i < birches.length; i++) {
        const p = birches[i];
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        tr.setMatrixAt(i, dummy.matrix);
        cr.setMatrixAt(i, dummy.matrix);
      }
      tr.instanceMatrix.needsUpdate = true;
      cr.instanceMatrix.needsUpdate = true;
      g.add(tr, cr);
    }

    return g;
  }
}
