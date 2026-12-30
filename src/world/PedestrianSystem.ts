import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Heightmap } from './Heightmap';

interface SidewalkRoute {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  len: number;
  nx: number;
  nz: number;
}

interface PedestrianAgent {
  root: THREE.Group;
  bodyMesh: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  routeIdx: number;
  t: number;
  dir: 1 | -1;
  speed: number;
  phase: number;
  latShift: number;
  hornTimer: number;
  allowShadow: boolean;
}

function paintGeo(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  const c = new THREE.Color(hex);
  const count = g.attributes.position.count;
  const cols = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}

/**
 * Optimized living Russian winter pedestrians strolling along authentic Bolshoy Istok sidewalks:
 *  - Merged vertex-colored body/arm/leg geometries -> 6 draw calls/walker instead of 11 (~90 fewer calls!)
 *  - Soft boot contact AO shadow disc + distance-culled dynamic shadows (< 45 m on desktop only)
 *  - Articulated winter parkas, knit beanies, scarves & boots in muted real winter colors
 */
export class PedestrianSystem {
  readonly group = new THREE.Group();
  private readonly agents: PedestrianAgent[] = [];
  private readonly routes: SidewalkRoute[] = [];
  private readonly heightmap: Heightmap;
  private readonly bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.04 });
  private readonly limbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.04 });
  private readonly aoTex: THREE.CanvasTexture;
  private readonly aoGeo: THREE.PlaneGeometry;
  private readonly aoMat: THREE.MeshBasicMaterial;
  private readonly legGeoCache = new THREE.BufferGeometry();
  private readonly isMobile: boolean;

  constructor(scene: THREE.Scene, heightmap: Heightmap, isMobile: boolean) {
    this.heightmap = heightmap;
    this.isMobile = isMobile;
    this.group.name = 'BolshoyIstokPedestrians';
    scene.add(this.group);

    // Soft boot contact AO shadow texture
    const c = document.createElement('canvas');
    c.width = 32; c.height = 32;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(16, 16, 2, 16, 16, 15);
    g.addColorStop(0.0, 'rgba(10,14,24,0.68)');
    g.addColorStop(1.0, 'rgba(10,14,24,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
    this.aoTex = new THREE.CanvasTexture(c);
    this.aoGeo = new THREE.PlaneGeometry(0.76, 0.76);
    this.aoGeo.rotateX(-Math.PI / 2);
    this.aoMat = new THREE.MeshBasicMaterial({
      map: this.aoTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -5,
    });

    // Shared merged leg + boot geometry (pivoted at hip y = 0.72)
    const pants = new THREE.CylinderGeometry(0.088, 0.072, 0.58, 7);
    pants.translate(0, -0.29, 0);
    const boot = new THREE.BoxGeometry(0.12, 0.12, 0.22);
    boot.translate(0, -0.64, 0.04);
    this.legGeoCache = mergeGeometries([paintGeo(pants, 0x1d2228), paintGeo(boot, 0x14161a)], false)!;

    // Authentic sidewalk routes across real Bolshoy Istok landmarks (clear of car lanes!)
    const rawRoutes: Array<[number, number, number, number]> = [
      [-72, -25.2, 42, -21.8],
      [48, -21.5, 132, -19.2],
      [-68, -46.8, 35, -44.2],
      [14, -18.5, 42, -18.5],
      [-128, -37.2, -88, -36.0],
      [-26, 133.5, 8, 133.5],
      [-34, 138, -34, 166],
      [675, -278.5, 704, -262.0],
      [678, -275.0, 698, -258.5],
      [1028, 11.2, 1052, 11.2],
      [1032, 26.8, 1048, 26.8],
      [-172, -432, -149, -432],
      [-160.5, -451, -160.5, -429],
    ];

    for (const [ax, az, bx, bz] of rawRoutes) {
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 6) continue;
      this.routes.push({
        ax, az, bx, bz, len,
        nx: -(bz - az) / len,
        nz: (bx - ax) / len,
      });
    }

    const coatPalette = [0x262b32, 0x1f2e42, 0x2f3b2e, 0x542228, 0x7a624a, 0x442a3c, 0x3b444e, 0x5c382c];
    const hatPalette = [0x1c2026, 0x6c2428, 0x2e3c4c, 0x5e5850, 0x2b3b30, 0x4a3428];
    const scarfPalette = [0x8c2e32, 0xd4cfc4, 0x365268, 0x6a5c4a, 0x4c2e3c];

    const count = isMobile ? 5 : 18;
    for (let i = 0; i < count; i++) {
      const ri = i % this.routes.length;
      const coatHex = coatPalette[i % coatPalette.length];
      const hatHex = hatPalette[(i * 3) % hatPalette.length];
      const scarfHex = scarfPalette[(i * 5) % scarfPalette.length];
      const heightScale = 0.92 + ((i * 37) % 19) * 0.009;
      const walker = this.createWinterWalker(coatHex, hatHex, scarfHex, !isMobile && i < 10, i);
      walker.root.scale.setScalar(heightScale);
      this.group.add(walker.root);
      this.agents.push({
        ...walker,
        routeIdx: ri,
        t: 0.1 + ((i * 0.37) % 0.8),
        dir: i % 2 === 0 ? 1 : -1,
        speed: 1.05 + ((i * 17) % 11) * 0.045,
        phase: i * 1.4,
        latShift: 0,
        hornTimer: 0,
      });
    }

    this.update(0, new THREE.Vector3(9999, 0, 9999));
  }

  get count(): number {
    return this.agents.length;
  }

  /** Nearby walkers step further aside & glance toward the player's car when honking (H)! */
  onPlayerHorn(playerPos: THREE.Vector3): void {
    for (const a of this.agents) {
      if (Math.hypot(a.root.position.x - playerPos.x, a.root.position.z - playerPos.z) < 16) {
        a.hornTimer = 2.0;
      }
    }
  }

  private createWinterWalker(
    coatHex: number,
    hatHex: number,
    scarfHex: number,
    allowShadow: boolean,
    idx = 0
  ): Omit<PedestrianAgent, 'routeIdx' | 't' | 'dir' | 'speed' | 'phase' | 'latShift' | 'hornTimer'> {
    const root = new THREE.Group();

    const ao = new THREE.Mesh(this.aoGeo, this.aoMat);
    ao.position.y = 0.025;
    root.add(ao);

    // Merged static upper body: parka torso + shoulders + scarf + head + knit beanie + rim (1 draw call!)
    const torso = new THREE.CylinderGeometry(0.19, 0.24, 0.68, 9);
    torso.translate(0, 1.06, 0);
    const shoulders = new THREE.SphereGeometry(0.20, 8, 6);
    shoulders.scale(1.18, 0.52, 0.76);
    shoulders.translate(0, 1.36, 0);
    const scarf = new THREE.CylinderGeometry(0.14, 0.16, 0.11, 8);
    scarf.translate(0, 1.44, 0);
    const head = new THREE.SphereGeometry(0.125, 8, 7);
    head.translate(0, 1.58, 0);
    const beanie = new THREE.SphereGeometry(0.132, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.56);
    beanie.translate(0, 1.60, 0);
    const rim = new THREE.CylinderGeometry(0.134, 0.134, 0.055, 8);
    rim.translate(0, 1.62, 0);

    const hatParts: THREE.BufferGeometry[] = [
      paintGeo(torso, coatHex),
      paintGeo(shoulders, coatHex),
      paintGeo(scarf, scarfHex),
      paintGeo(head, 0xdcb9a0),
      paintGeo(beanie, hatHex),
      paintGeo(rim, hatHex),
    ];
    if (idx % 2 === 0) {
      // Classic Russian winter fur шапка-ушанка (earflaps + fur brim!)
      const flapL = new THREE.BoxGeometry(0.06, 0.16, 0.11); flapL.translate(0.135, 1.56, 0.0);
      const flapR = new THREE.BoxGeometry(0.06, 0.16, 0.11); flapR.translate(-0.135, 1.56, 0.0);
      const brimF = new THREE.BoxGeometry(0.24, 0.07, 0.07); brimF.translate(0, 1.66, 0.12);
      hatParts.push(paintGeo(flapL, 0x5c534a), paintGeo(flapR, 0x5c534a), paintGeo(brimF, 0x6e655a));
    } else {
      // Knit pom-pom cap
      const pom = new THREE.SphereGeometry(0.048, 6, 5); pom.translate(0, 1.74, 0);
      hatParts.push(paintGeo(pom, scarfHex));
    }
    const bodyGeo = mergeGeometries(hatParts, false)!;
    const bodyMesh = new THREE.Mesh(bodyGeo, this.bodyMat);
    bodyMesh.castShadow = allowShadow;
    root.add(bodyMesh);

    // Merged articulated sleeve + mitten arm (1 draw call per arm!)
    const sleeve = new THREE.CylinderGeometry(0.068, 0.058, 0.5, 7);
    sleeve.translate(0, -0.25, 0);
    const mitten = new THREE.SphereGeometry(0.058, 6, 5);
    mitten.translate(0, -0.52, 0);
    const armGeo = mergeGeometries([paintGeo(sleeve, coatHex), paintGeo(mitten, hatHex)], false)!;

    const leftArm = new THREE.Mesh(armGeo, this.limbMat);
    leftArm.position.set(0.245, 1.34, 0);
    leftArm.castShadow = false;
    root.add(leftArm);

    let rightArmGeo: THREE.BufferGeometry = armGeo;
    if (idx % 3 === 0) {
      // Carried Russian grocery shopping bag (пакет) merged right into rightArm (0 extra draw calls!)
      const bagCols = [0x9e2a2e, 0x2a6042, 0xd8dce2];
      const bagCol = bagCols[Math.floor(idx / 3) % bagCols.length];
      const s2 = new THREE.CylinderGeometry(0.068, 0.058, 0.5, 7); s2.translate(0, -0.25, 0);
      const m2 = new THREE.SphereGeometry(0.058, 6, 5); m2.translate(0, -0.52, 0);
      const bag = new THREE.BoxGeometry(0.11, 0.34, 0.28); bag.translate(-0.02, -0.74, 0.02);
      rightArmGeo = mergeGeometries([paintGeo(s2, coatHex), paintGeo(m2, hatHex), paintGeo(bag, bagCol)], false)!;
    }
    const rightArm = new THREE.Mesh(rightArmGeo, this.limbMat);
    rightArm.position.set(-0.245, 1.34, 0);
    rightArm.castShadow = false;
    root.add(rightArm);

    // Shared merged leg + boot (1 draw call per leg!)
    const leftLeg = new THREE.Mesh(this.legGeoCache, this.limbMat);
    leftLeg.position.set(0.1, 0.72, 0);
    leftLeg.castShadow = false;
    root.add(leftLeg);
    const rightLeg = new THREE.Mesh(this.legGeoCache, this.limbMat);
    rightLeg.position.set(-0.1, 0.72, 0);
    rightLeg.castShadow = false;
    root.add(rightLeg);

    return { root, bodyMesh, leftArm, rightArm, leftLeg, rightLeg, allowShadow };
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    for (const a of this.agents) {
      const rt = this.routes[a.routeIdx];
      const dPlayer = Math.hypot(a.root.position.x - playerPos.x, a.root.position.z - playerPos.z);
      const yieldFactor = dPlayer < 5.5 ? 0.0 : dPlayer < 9.0 ? 0.45 : 1.0;

      if (a.hornTimer > 0) a.hornTimer = Math.max(0, a.hornTimer - dt);
      const targetShift = a.hornTimer > 0 ? 1.45 : dPlayer < 7.5 ? 0.9 : 0.0;
      a.latShift += (targetShift - a.latShift) * Math.min(1, dt * 3.5);

      const moveDist = a.speed * yieldFactor * dt;
      a.t += (moveDist / rt.len) * a.dir;
      if (a.t >= 1.0) { a.t = 1.0; a.dir = -1; }
      if (a.t <= 0.0) { a.t = 0.0; a.dir = 1; }

      const px = rt.ax + (rt.bx - rt.ax) * a.t + rt.nx * a.latShift;
      const pz = rt.az + (rt.bz - rt.az) * a.t + rt.nz * a.latShift;
      const gy = this.heightmap.getHeight(px, pz) + 0.04;

      if (yieldFactor > 0.05) a.phase += dt * (4.8 * a.speed * yieldFactor);
      const swing = Math.sin(a.phase) * 0.42 * yieldFactor;
      const bob = Math.abs(Math.cos(a.phase)) * 0.032 * yieldFactor;

      a.root.position.set(px, gy + bob, pz);
      if (a.hornTimer > 0.4) {
        a.root.rotation.y = Math.atan2(playerPos.x - px, playerPos.z - pz);
      } else {
        const dx = (rt.bx - rt.ax) * a.dir;
        const dz = (rt.bz - rt.az) * a.dir;
        a.root.rotation.y = Math.atan2(dx, dz);
      }

      if (!this.isMobile && a.allowShadow) {
        a.bodyMesh.castShadow = dPlayer < 45;
      }

      a.leftLeg.rotation.x = swing;
      a.rightLeg.rotation.x = -swing;
      a.leftArm.rotation.x = -swing * 0.72;
      a.rightArm.rotation.x = swing * 0.72;
    }
  }
}
