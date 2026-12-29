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
 * Photorealistic Ural winter trees rendered from real alpha-cutout WebP photo cards:
 *  - Snow-laden Siberian spruce (spruce_card.webp)
 *  - Frosted Ural winter birch (birch_card.webp)
 * Uses 3 intersecting planes per tree inside InstancedMesh (~2 draw calls per chunk total!).
 */
export class TreeLibrary {
  readonly spruceGeo: THREE.BufferGeometry;
  readonly spruceMat: THREE.MeshStandardMaterial;
  readonly birchGeo: THREE.BufferGeometry;
  readonly birchMat: THREE.MeshStandardMaterial;

  private constructor(
    spruceGeo: THREE.BufferGeometry,
    spruceMat: THREE.MeshStandardMaterial,
    birchGeo: THREE.BufferGeometry,
    birchMat: THREE.MeshStandardMaterial
  ) {
    this.spruceGeo = spruceGeo;
    this.spruceMat = spruceMat;
    this.birchGeo = birchGeo;
    this.birchMat = birchMat;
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
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.02,
    });

    const birchMat = new THREE.MeshStandardMaterial({
      map: birchTex,
      color: 0xffffff,
      alphaTest: 0.28,
      side: THREE.DoubleSide,
      roughness: 0.82,
      metalness: 0.0,
    });

    const spruceGeo = TreeLibrary.buildCrossedPlanes(7.2, 8.6, 3, -0.35);
    const birchGeo = TreeLibrary.buildCrossedPlanes(8.4, 8.6, 3, -0.2);

    return new TreeLibrary(spruceGeo, spruceMat, birchGeo, birchMat);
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
      const im = new THREE.InstancedMesh(this.birchGeo, this.birchMat, birches.length);
      im.castShadow = false;
      im.receiveShadow = true;
      for (let i = 0; i < birches.length; i++) {
        const p = birches[i];
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
      }
      im.instanceMatrix.needsUpdate = true;
      g.add(im);
    }

    return g;
  }
}
