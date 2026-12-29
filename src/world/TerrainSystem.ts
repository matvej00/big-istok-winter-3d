import * as THREE from 'three';
import type { BuildingRec, LanduseRec, RoadRec, WaterRec } from '../types/world';
import { Heightmap } from './Heightmap';
import { SurfaceLibrary } from './SurfaceLibrary';
import { assetUrl } from '../utils/yield';

/** Signed area in (x, -z) shape coordinates so rotateX(-PI/2) keeps outward normals */
function ensureCCW2D(pts: [number, number][]): [number, number][] {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area < 0 ? [...pts].reverse() : pts;
}

export interface RoadMaterialSet {
  asphalt: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  snowBank: THREE.MeshStandardMaterial;
  ice: THREE.MeshStandardMaterial;
  plaza: THREE.MeshStandardMaterial;
}

/**
 * Shared terrain, PBR snow/asphalt textures, frozen river Iset, and OSM road/building mesh helpers.
 */
export class TerrainSystem {
  readonly heightmap: Heightmap;
  readonly roadMats: RoadMaterialSet;
  readonly terrainMesh: THREE.Mesh;
  readonly waterMat: THREE.MeshStandardMaterial;

  constructor(heightmap: Heightmap, renderer: THREE.WebGLRenderer) {
    this.heightmap = heightmap;
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const loader = new THREE.TextureLoader();

    const loadTiled = (path: string, rx: number, ry: number, srgb = true): THREE.Texture => {
      const tex = loader.load(assetUrl(path));
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(rx, ry);
      tex.anisotropy = maxAniso;
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      return tex;
    };

    // Snow PBR terrain material (Poly Haven snow_02 CC0)
    const snowDiff = loadTiled('textures/pbr/snow_02_diff.webp', 140, 96, true);
    const snowNor = loadTiled('textures/pbr/snow_02_nor.webp', 140, 96, false);
    const snowRough = loadTiled('textures/pbr/snow_02_rough.webp', 140, 96, false);

    // Asphalt with snow PBR material (Poly Haven asphalt_snow CC0)
    const aspDiff = loadTiled('textures/pbr/asphalt_snow_diff.webp', 1, 1, true);
    const aspNor = loadTiled('textures/pbr/asphalt_snow_nor.webp', 1, 1, false);
    const aspRough = loadTiled('textures/pbr/asphalt_snow_rough.webp', 1, 1, false);

    this.roadMats = {
      asphalt: new THREE.MeshStandardMaterial({
        map: aspDiff,
        normalMap: aspNor,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: aspRough,
        roughness: 0.68,
        metalness: 0.08,
        color: 0x5c6470,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      }),
      sidewalk: new THREE.MeshStandardMaterial({
        color: 0xc8d2dd,
        roughness: 0.88,
        metalness: 0.02,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -3,
      }),
      snowBank: new THREE.MeshStandardMaterial({
        color: 0xeaf2fb,
        roughness: 0.84,
        metalness: 0.02,
      }),
      ice: new THREE.MeshStandardMaterial({
        color: 0xa6c8e0,
        roughness: 0.16,
        metalness: 0.25,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
      plaza: new THREE.MeshStandardMaterial({
        map: this.createPlazaTileTexture(maxAniso),
        roughness: 0.8,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      }),
    };
    this.waterMat = this.roadMats.ice;

    // Build terrain plane across full Bolshoy Istok heightmap bounds
    const m = heightmap.meta;
    const width = m.maxX - m.minX;
    const depth = m.maxZ - m.minZ;
    const segX = 160;
    const segZ = 120;
    const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const cx = (m.minX + m.maxX) * 0.5;
    const cz = (m.minZ + m.maxZ) * 0.5;
    geo.translate(cx, 0, cz);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const col = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i);
      const vy = heightmap.getHeight(vx, vz);
      pos.setY(i, vy);
      // Subtle winter hue shift: cooler low river valley, brighter sun ridges
      const elevT = Math.max(0, Math.min(1, (vy + 4) / 14));
      col.setRGB(0.86 + elevT * 0.09, 0.9 + elevT * 0.07, 0.95 + elevT * 0.04);
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      map: snowDiff,
      normalMap: snowNor,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: snowRough,
      roughness: 0.85,
      metalness: 0.02,
      vertexColors: true,
    });

    this.terrainMesh = new THREE.Mesh(geo, terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.name = 'BolshoyIstokTerrain';
  }

  private createPlazaTileTexture(aniso: number): THREE.CanvasTexture {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#9aa1aa';
    ctx.fillRect(0, 0, S, S);
    const step = 32;
    for (let y = 0; y < S; y += step) {
      for (let x = 0; x < S; x += step) {
        const hash = ((x * 37 + y * 91) % 19) - 9;
        const base = 152 + hash * 1.4;
        ctx.fillStyle = `rgb(${base + 3},${base},${base - 2})`;
        ctx.fillRect(x + 1, y + 1, step - 2, step - 2);
        // Subtle snow frosting along tile joints
        if ((x * 7 + y * 13) % 4 === 0) {
          ctx.fillStyle = 'rgba(232,240,250,0.32)';
          ctx.fillRect(x + 1, y + 1, step - 2, 4);
        }
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(10, 7);
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /** Builds a road ribbon draped over the real heightmap (+0.07m anti-z-fighting lift) */
  buildRoadRibbonGeometry(road: RoadRec, widthMul = 1.0, yOffset = 0.07): THREE.BufferGeometry | null {
    const pts = road.p;
    if (pts.length < 2) return null;
    const halfW = road.w * 0.5 * widthMul;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    let dist = 0;
    let vIdx = 0;

    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      if (i > 0) {
        dist += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
      }
      let dx = next[0] - prev[0];
      let dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      // Right normal
      const nx = -dz;
      const nz = dx;

      const lx = curr[0] - nx * halfW;
      const lz = curr[1] - nz * halfW;
      const rx = curr[0] + nx * halfW;
      const rz = curr[1] + nz * halfW;
      const ly = this.heightmap.getHeight(lx, lz) + yOffset;
      const ry = this.heightmap.getHeight(rx, rz) + yOffset;

      positions.push(lx, ly, lz, rx, ry, rz);
      uvs.push(0, dist / 9.0, 1, dist / 9.0);
      if (i > 0) {
        indices.push(vIdx - 2, vIdx, vIdx - 1, vIdx - 1, vIdx, vIdx + 1);
      }
      vIdx += 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** Builds a frozen ice water polygon or river ribbon */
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
      const waterY = minH + 0.15;
      for (let i = 0; i < pos.count; i++) pos.setY(i, waterY);
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, this.waterMat);
      m.receiveShadow = true;
      return m;
    } else if (w.p.length >= 2) {
      const fakeRoad: RoadRec = { k: 'water', w: w.w, p: w.p };
      const geo = this.buildRoadRibbonGeometry(fakeRoad, 1.0, 0.25);
      if (!geo) return null;
      const m = new THREE.Mesh(geo, this.waterMat);
      m.receiveShadow = true;
      return m;
    }
    return null;
  }

  /** Builds a single detailed OSM building with foundation skirt (-0.8m), pitched/flat roof, chimney & porch */
  buildBuildingGroup(b: BuildingRec, surfaces: SurfaceLibrary): THREE.Group {
    const group = new THREE.Group();
    const sset = surfaces.pickForBuilding(b.id, b.s);

    // Compute footprint centroid and lowest terrain corner (foundation anchors -0.8m into slope!)
    let cx = 0;
    let cz = 0;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, z] of b.p) {
      cx += x;
      cz += z;
      const hy = this.heightmap.getHeight(x, z);
      if (hy < minY) minY = hy;
      if (hy > maxY) maxY = hy;
    }
    cx /= b.p.length;
    cz /= b.p.length;

    const baseY = minY - 0.8;
    const totalWallH = b.h + (maxY - minY) + 0.8;

    // Shape in (x, -z) local coords centered at (cx, cz)
    const localPts = ensureCCW2D(b.p.map(([x, z]) => [x - cx, -(z - cz)] as [number, number]));
    const shape = new THREE.Shape();
    shape.moveTo(localPts[0][0], localPts[0][1]);
    for (let i = 1; i < localPts.length; i++) shape.lineTo(localPts[i][0], localPts[i][1]);
    shape.closePath();

    // Extrude walls
    const wallGeo = new THREE.ExtrudeGeometry(shape, {
      depth: totalWallH,
      bevelEnabled: false,
      curveSegments: 1,
    });
    wallGeo.rotateX(-Math.PI / 2);

    // Fix UVs proportionally to real wall meters (~8m per repeat horizontally, floor height vertically)
    const wPos = wallGeo.attributes.position;
    const wNorm = wallGeo.attributes.normal;
    const wUv = wallGeo.attributes.uv;
    for (let i = 0; i < wPos.count; i++) {
      const nx = Math.abs(wNorm.getX(i));
      const nz = Math.abs(wNorm.getZ(i));
      const px = wPos.getX(i);
      const py = wPos.getY(i);
      const pz = wPos.getZ(i);
      const tileW = b.s === 'apt' ? 12 : b.s === 'pub' ? 10 : b.s === 'gar' ? 6 : 8;
      const tileH = b.s === 'apt' ? Math.max(8, b.h * 0.85) : b.s === 'gar' ? 3.5 : Math.max(3.6, b.h);
      if (nx > nz) {
        wUv.setXY(i, pz / tileW, py / tileH);
      } else {
        wUv.setXY(i, px / tileW, py / tileH);
      }
    }
    wUv.needsUpdate = true;

    const wallMesh = new THREE.Mesh(wallGeo, [sset.roof, sset.wall]);
    wallMesh.position.set(cx, baseY, cz);
    wallMesh.castShadow = true;
    wallMesh.receiveShadow = true;
    group.add(wallMesh);

    // Roof cap: pitched hipped/gabled prism for houses & cottages; parapet cap for apartments/industrial
    const roofY = baseY + totalWallH;
    if (b.s === 'house' || b.s === 'gar' || b.rs === 'gabled' || b.rs === 'hipped') {
      // Compute oriented bbox for clean pitched roof
      let bestAng = 0;
      let bestLen = 0;
      for (let i = 0; i < b.p.length; i++) {
        const a = b.p[i];
        const c = b.p[(i + 1) % b.p.length];
        const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (l > bestLen) {
          bestLen = l;
          bestAng = Math.atan2(c[1] - a[1], c[0] - a[0]);
        }
      }
      const ca = Math.cos(-bestAng);
      const sa = Math.sin(-bestAng);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const [x, z] of b.p) {
        const rx = x - cx;
        const rz = z - cz;
        const u = rx * ca - rz * sa;
        const v = rx * sa + rz * ca;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const rw = (maxU - minU) + 0.65;
      const rd = (maxV - minV) + 0.65;
      const ridgeH = b.s === 'gar' ? 0.55 : Math.min(3.4, Math.max(1.3, rd * 0.28));

      const rShape = new THREE.Shape();
      rShape.moveTo(-rd * 0.5, 0);
      rShape.lineTo(0, ridgeH);
      rShape.lineTo(rd * 0.5, 0);
      rShape.closePath();

      const rGeo = new THREE.ExtrudeGeometry(rShape, { depth: rw, bevelEnabled: false });
      rGeo.translate(0, 0, -rw * 0.5);
      rGeo.rotateY(Math.PI * 0.5);
      const rMesh = new THREE.Mesh(rGeo, sset.roof);
      rMesh.position.set(
        cx + ((minU + maxU) * 0.5) * Math.cos(bestAng) - ((minV + maxV) * 0.5) * Math.sin(bestAng),
        roofY - 0.05,
        cz + ((minU + maxU) * 0.5) * Math.sin(bestAng) + ((minV + maxV) * 0.5) * Math.cos(bestAng)
      );
      rMesh.rotation.y = -bestAng;
      rMesh.castShadow = true;
      rMesh.receiveShadow = true;
      group.add(rMesh);

      // Brick chimney on wooden Ural houses
      if (b.s === 'house' && b.id % 2 === 0) {
        const ch = new THREE.Mesh(
          new THREE.BoxGeometry(0.55, 1.4, 0.55),
          new THREE.MeshStandardMaterial({ color: 0x7a4236, roughness: 0.9 })
        );
        ch.position.set(cx + (b.id % 3 - 1) * 1.1, roofY + ridgeH * 0.72, cz);
        ch.castShadow = true;
        group.add(ch);
      }
    } else {
      // Parapet / snow cap slab for flat-roofed apartment blocks & public/industrial buildings
      const capGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.35, bevelEnabled: false });
      capGeo.rotateX(-Math.PI / 2);
      const cap = new THREE.Mesh(capGeo, this.roadMats.snowBank);
      cap.position.set(cx, roofY + 0.02, cz);
      cap.receiveShadow = true;
      group.add(cap);
    }

    // Add small porch canopy on entry side for houses & apartments
    if ((b.s === 'house' || b.s === 'apt') && b.p.length >= 4) {
      const p0 = b.p[0];
      const p1 = b.p[1];
      const mx = (p0[0] + p1[0]) * 0.5;
      const mz = (p0[1] + p1[1]) * 0.5;
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen > 5.0) {
        // Outward normal
        let nx = dz / edgeLen;
        let nz = -dx / edgeLen;
        if ((mx + nx - cx) ** 2 + (mz + nz - cz) ** 2 < (mx - cx) ** 2 + (mz - cz) ** 2) {
          nx = -nx;
          nz = -nz;
        }
        const canopy = new THREE.Mesh(
          new THREE.BoxGeometry(2.6, 0.22, 1.4),
          new THREE.MeshStandardMaterial({ color: sset.porchColor, roughness: 0.85 })
        );
        const py = this.heightmap.getHeight(mx + nx * 0.7, mz + nz * 0.7) + 2.45;
        canopy.position.set(mx + nx * 0.7, py, mz + nz * 0.7);
        canopy.rotation.y = Math.atan2(nx, nz);
        canopy.castShadow = true;
        group.add(canopy);
      }
    }

    // Balconies on Soviet apartment buildings
    if (b.s === 'apt' && b.l >= 2 && b.p.length >= 4) {
      const balMat = new THREE.MeshStandardMaterial({ color: sset.balconyColor, roughness: 0.8 });
      const p0 = b.p[0];
      const p1 = b.p[1];
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen > 12) {
        let nx = dz / edgeLen;
        let nz = -dx / edgeLen;
        const midx = (p0[0] + p1[0]) * 0.5;
        const midz = (p0[1] + p1[1]) * 0.5;
        if ((midx + nx - cx) ** 2 + (midz + nz - cz) ** 2 < (midx - cx) ** 2 + (midz - cz) ** 2) {
          nx = -nx;
          nz = -nz;
        }
        const balCount = Math.min(4, Math.floor(edgeLen / 7));
        const yaw = Math.atan2(nx, nz);
        for (let bi = 0; bi < balCount; bi++) {
          const t = (bi + 0.5) / balCount;
          const bx = p0[0] + dx * t + nx * 0.55;
          const bz = p0[1] + dz * t + nz * 0.55;
          for (let lv = 1; lv < Math.min(b.l, 5); lv++) {
            const bal = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.05, 1.1), balMat);
            bal.position.set(bx, maxY + lv * 2.9 + 0.7, bz);
            bal.rotation.y = yaw;
            bal.castShadow = true;
            group.add(bal);
          }
        }
      }
    }

    return group;
  }

  /** Build simple flat landuse patch (park snow tint, pitch) */
  buildLanduseMesh(l: LanduseRec): THREE.Mesh | null {
    if (l.p.length < 3) return null;
    if (!['park', 'pitch', 'playground', 'recreation_ground', 'village_green'].includes(l.k)) return null;
    const ring = ensureCCW2D(l.p.map(([x, z]) => [x, -z] as [number, number]));
    const shape = new THREE.Shape();
    shape.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) shape.lineTo(ring[i][0], ring[i][1]);
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, this.heightmap.getHeight(pos.getX(i), pos.getZ(i)) + 0.04);
    }
    geo.computeVertexNormals();
    const col = l.k === 'pitch' ? 0xdbe8f0 : l.k === 'park' ? 0xedf4fa : 0xe4edf6;
    const m = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: col,
        roughness: 0.9,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    );
    m.receiveShadow = true;
    return m;
  }
}
