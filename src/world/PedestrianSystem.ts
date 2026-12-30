import * as THREE from 'three';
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
  leftArm: THREE.Object3D;
  rightArm: THREE.Object3D;
  leftLeg: THREE.Object3D;
  rightLeg: THREE.Object3D;
  routeIdx: number;
  t: number;
  dir: 1 | -1;
  speed: number;
  phase: number;
  latShift: number;
}

/**
 * Living Russian winter pedestrians strolling along authentic Bolshoy Istok sidewalks:
 *  - Articulated winter parkas/puffer coats, wool knit beanies, scarves & boots (muted real tones!)
 *  - Soft ground contact shadow disc beneath boots (zero heavy shadow-map overhead on mobile)
 *  - Gentle sinusoidal walk cycle, turning smoothly at route ends, yielding if player VAZ-2107 approaches
 */
export class PedestrianSystem {
  readonly group = new THREE.Group();
  private readonly agents: PedestrianAgent[] = [];
  private readonly routes: SidewalkRoute[] = [];
  private readonly heightmap: Heightmap;
  private readonly aoTex: THREE.CanvasTexture;

  constructor(scene: THREE.Scene, heightmap: Heightmap, isMobile: boolean) {
    this.heightmap = heightmap;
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

    // Authentic sidewalk routes across real Bolshoy Istok landmarks (clear of car lanes!)
    const rawRoutes: Array<[number, number, number, number]> = [
      // ul. Lenina North sidewalk (near ЦКД & Мемориал)
      [-72, -25.2, 42, -21.8],
      [48, -21.5, 132, -19.2],
      // ul. Lenina South sidewalk (private houses)
      [-68, -46.8, 35, -44.2],
      // Main Square / Memorial plaza walk
      [14, -18.5, 42, -18.5],
      // ul. Lenina near TC Iset
      [-128, -37.2, -88, -36.0],
      // Churchyard perimeter path
      [-26, 133.5, 8, 133.5],
      [-34, 138, -34, 166],
      // Kooperativnaya 4 storefront sidewalk
      [675, -278.5, 704, -262.0],
      [678, -275.0, 698, -258.5],
      // Babushkina Square walk
      [1028, 11.2, 1052, 11.2],
      [1032, 26.8, 1048, 26.8],
      // Park культуры и отдыха paths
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

    const count = isMobile ? 8 : 18;
    const aoGeo = new THREE.PlaneGeometry(0.76, 0.76);
    aoGeo.rotateX(-Math.PI / 2);
    const aoMat = new THREE.MeshBasicMaterial({
      map: this.aoTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -5,
    });

    for (let i = 0; i < count; i++) {
      const ri = i % this.routes.length;
      const coatHex = coatPalette[i % coatPalette.length];
      const hatHex = hatPalette[(i * 3) % hatPalette.length];
      const scarfHex = scarfPalette[(i * 5) % scarfPalette.length];
      const heightScale = 0.92 + ((i * 37) % 19) * 0.009;
      const walker = this.createWinterWalker(coatHex, hatHex, scarfHex, aoGeo, aoMat, !isMobile && i < 10);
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
      });
    }

    this.update(0, new THREE.Vector3(9999, 0, 9999));
  }

  get count(): number {
    return this.agents.length;
  }

  private createWinterWalker(
    coatHex: number,
    hatHex: number,
    scarfHex: number,
    aoGeo: THREE.PlaneGeometry,
    aoMat: THREE.MeshBasicMaterial,
    castShadow: boolean
  ): Omit<PedestrianAgent, 'routeIdx' | 't' | 'dir' | 'speed' | 'phase' | 'latShift'> {
    const root = new THREE.Group();
    const coatMat = new THREE.MeshStandardMaterial({ color: coatHex, roughness: 0.82, metalness: 0.04 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1d2228, roughness: 0.9 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.72 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xdcb9a0, roughness: 0.78 });
    const hatMat = new THREE.MeshStandardMaterial({ color: hatHex, roughness: 0.92 });
    const scarfMat = new THREE.MeshStandardMaterial({ color: scarfHex, roughness: 0.94 });

    // Soft boot contact AO shadow
    const ao = new THREE.Mesh(aoGeo, aoMat);
    ao.position.y = 0.025;
    root.add(ao);

    // Tapered winter parka torso + rounded shoulders + collar
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.24, 0.68, 10), coatMat);
    torso.position.y = 1.06;
    torso.castShadow = castShadow;
    root.add(torso);

    const shoulders = new THREE.Mesh(new THREE.SphereGeometry(0.20, 10, 8), coatMat);
    shoulders.scale.set(1.18, 0.52, 0.76);
    shoulders.position.y = 1.36;
    root.add(shoulders);

    const scarf = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 0.11, 10), scarfMat);
    scarf.position.y = 1.44;
    root.add(scarf);

    // Head + knit winter beanie / pompom
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 10, 8), skinMat);
    head.position.y = 1.58;
    head.castShadow = castShadow;
    root.add(head);

    const beanie = new THREE.Mesh(new THREE.SphereGeometry(0.132, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.56), hatMat);
    beanie.position.y = 1.60;
    root.add(beanie);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.134, 0.134, 0.055, 10), hatMat);
    rim.position.y = 1.62;
    root.add(rim);

    // Articulated arms (pivoted at shoulder)
    const makeArm = (sx: number) => {
      const piv = new THREE.Group();
      piv.position.set(sx, 1.34, 0);
      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.058, 0.5, 8), coatMat);
      sleeve.position.y = -0.25;
      sleeve.castShadow = castShadow;
      piv.add(sleeve);
      const mitten = new THREE.Mesh(new THREE.SphereGeometry(0.058, 7, 6), hatMat);
      mitten.position.y = -0.52;
      piv.add(mitten);
      root.add(piv);
      return piv;
    };
    const leftArm = makeArm(0.245);
    const rightArm = makeArm(-0.245);

    // Articulated legs + winter boots (pivoted at hip)
    const makeLeg = (sx: number) => {
      const piv = new THREE.Group();
      piv.position.set(sx, 0.72, 0);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.072, 0.58, 8), pantsMat);
      leg.position.y = -0.29;
      leg.castShadow = castShadow;
      piv.add(leg);
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.22), bootMat);
      boot.position.set(0, -0.64, 0.04);
      piv.add(boot);
      root.add(piv);
      return piv;
    };
    const leftLeg = makeLeg(0.1);
    const rightLeg = makeLeg(-0.1);

    return { root, leftArm, rightArm, leftLeg, rightLeg };
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    for (const a of this.agents) {
      const rt = this.routes[a.routeIdx];
      const dPlayer = Math.hypot(a.root.position.x - playerPos.x, a.root.position.z - playerPos.z);
      const yieldFactor = dPlayer < 5.5 ? 0.0 : dPlayer < 9.0 ? 0.45 : 1.0;

      // Gently sidestep slightly when car passes closely
      const targetShift = dPlayer < 7.5 ? 0.9 : 0.0;
      a.latShift += (targetShift - a.latShift) * Math.min(1, dt * 3.5);

      const moveDist = a.speed * yieldFactor * dt;
      a.t += (moveDist / rt.len) * a.dir;
      if (a.t >= 1.0) { a.t = 1.0; a.dir = -1; }
      if (a.t <= 0.0) { a.t = 0.0; a.dir = 1; }

      const px = rt.ax + (rt.bx - rt.ax) * a.t + rt.nx * a.latShift;
      const pz = rt.az + (rt.bz - rt.az) * a.t + rt.nz * a.latShift;
      const gy = this.heightmap.getHeight(px, pz) + 0.04;

      if (yieldFactor > 0.05) {
        a.phase += dt * (4.8 * a.speed * yieldFactor);
      }
      const swing = Math.sin(a.phase) * 0.42 * yieldFactor;
      const bob = Math.abs(Math.cos(a.phase)) * 0.032 * yieldFactor;

      a.root.position.set(px, gy + bob, pz);
      const dx = (rt.bx - rt.ax) * a.dir;
      const dz = (rt.bz - rt.az) * a.dir;
      a.root.rotation.y = Math.atan2(dx, dz);

      a.leftLeg.rotation.x = swing;
      a.rightLeg.rotation.x = -swing;
      a.leftArm.rotation.x = -swing * 0.72;
      a.rightArm.rotation.x = swing * 0.72;
    }
  }
}
