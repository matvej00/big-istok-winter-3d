import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LodHorizonData } from '../types/world';
import { Heightmap } from './Heightmap';
import { createRussianCarClone, loadSharedVazPrototype } from '../vehicle/Vaz2107Vehicle';
import { createGazelleVan, createUazBukhanka } from '../vehicle/RussianVehicles';

interface PolySample {
  pts: [number, number][];
  cumDist: number[];
  totalLen: number;
}

interface TrafficAgent {
  obj: THREE.Object3D;
  roadIdx: number;
  dist: number;
  dir: 1 | -1;
  speedMs: number;
  lenHalf: number;
  headMat: THREE.MeshStandardMaterial;
  tailMat: THREE.MeshStandardMaterial;
  headPool: THREE.Mesh;
  cabinGlassMat?: THREE.MeshStandardMaterial;
}

/**
 * Living Russian winter road traffic cruising along real Bolshoy Istok arteries:
 *  - Merged detailed PAZ-3205 red suburban bus («138 Б. Исток») with yellow plates & grounded AO
 *  - 100% authentic Russian VAZ-2107, UAZ-452 «Буханка» & GAZelle minibus
 *  - Sweeping evening road headlight pools, dynamic braking lights & shared -15°C exhaust vapor!
 */
export class TrafficSystem {
  readonly group = new THREE.Group();
  private readonly agents: TrafficAgent[] = [];
  private readonly roads: PolySample[] = [];
  private readonly heightmap: Heightmap;
  private readonly headPoolMeshes: THREE.Object3D[] = [];
  private readonly headPoolMat: THREE.MeshBasicMaterial;
  private readonly exhaustPoints: THREE.Points;
  private readonly exPos: Float32Array;
  private readonly exVel: Float32Array;
  private readonly exLife: Float32Array;
  private readonly exLifeNorm: Float32Array;
  private readonly exMaxLife: Float32Array;
  private exCursor = 0;
  private exTimer = 0;
  private isEvening = false;

  constructor(scene: THREE.Scene, heightmap: Heightmap) {
    this.heightmap = heightmap;
    this.group.name = 'BolshoyIstokTraffic';
    scene.add(this.group);

    // Shared soft warm-amber evening road headlight pool texture
    const pc = document.createElement('canvas');
    pc.width = 64; pc.height = 128;
    const pCtx = pc.getContext('2d')!;
    const pg = pCtx.createRadialGradient(32, 18, 4, 32, 56, 62);
    pg.addColorStop(0.0, 'rgba(255,232,174,0.85)');
    pg.addColorStop(0.45, 'rgba(255,214,142,0.28)');
    pg.addColorStop(1.0, 'rgba(255,200,120,0.0)');
    pCtx.fillStyle = pg;
    pCtx.fillRect(0, 0, 64, 128);
    const poolTex = new THREE.CanvasTexture(pc);
    this.headPoolMat = new THREE.MeshBasicMaterial({
      map: poolTex,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -8,
    });

    // Shared single-draw-call -15°C cold-weather exhaust vapor plume for ALL traffic vehicles!
    const exCount = 84;
    this.exPos = new Float32Array(exCount * 3);
    this.exVel = new Float32Array(exCount * 3);
    this.exLife = new Float32Array(exCount);
    this.exLifeNorm = new Float32Array(exCount);
    this.exMaxLife = new Float32Array(exCount);
    for (let i = 0; i < exCount; i++) {
      this.exPos[i * 3 + 1] = -999;
      this.exMaxLife[i] = 1.0;
    }
    const exGeo = new THREE.BufferGeometry();
    exGeo.setAttribute('position', new THREE.BufferAttribute(this.exPos, 3));
    exGeo.setAttribute('aLifeNorm', new THREE.BufferAttribute(this.exLifeNorm, 1));
    this.exhaustPoints = new THREE.Points(
      exGeo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          attribute float aLifeNorm;
          varying float vLife;
          void main() {
            vLife = aLifeNorm;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(mix(12.0, 42.0, 1.0 - aLifeNorm) * (9.0 / max(1.5, -mv.z)), 4.0, 40.0);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vLife;
          void main() {
            if (vLife <= 0.001) discard;
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c) * 2.0;
            if (d >= 1.0) discard;
            float a = pow(1.0 - d, 2.2) * sin(clamp(vLife, 0.0, 1.0) * 3.1415926) * 0.22;
            gl_FragColor = vec4(0.91, 0.94, 0.98, a);
          }
        `,
      })
    );
    this.exhaustPoints.frustumCulled = false;
    this.group.add(this.exhaustPoints);
  }

  getReflectionHiddenMeshes(): THREE.Object3D[] {
    return [...this.headPoolMeshes, this.exhaustPoints];
  }

  get count(): number {
    return this.agents.length;
  }

  async init(lodData: LodHorizonData | null, envMap: THREE.Texture | null = null): Promise<void> {
    const rawTraffic = lodData?.traffic ?? [];
    for (const r of rawTraffic) {
      if (r.p.length < 2) continue;
      const cum: number[] = [0];
      let total = 0;
      for (let i = 1; i < r.p.length; i++) {
        total += Math.hypot(r.p[i][0] - r.p[i - 1][0], r.p[i][1] - r.p[i - 1][1]);
        cum.push(total);
      }
      if (total > 120) this.roads.push({ pts: r.p, cumDist: cum, totalLen: total });
    }
    if (this.roads.length === 0) return;

    const addAgent = (
      obj: THREE.Object3D,
      roadIdx: number,
      startFrac: number,
      dir: 1 | -1,
      speedMs: number,
      lenHalf: number,
      yOff: number,
      cabinGlassMat?: THREE.MeshStandardMaterial
    ) => {
      const headMat = new THREE.MeshStandardMaterial({
        color: 0xfff4d4,
        emissive: 0xffe49e,
        emissiveIntensity: this.isEvening ? 3.5 : 0.25,
      });
      const tailMat = new THREE.MeshStandardMaterial({
        color: 0x991818,
        emissive: 0xff2211,
        emissiveIntensity: this.isEvening ? 3.1 : 0.15,
      });
      const hGeo = new THREE.BoxGeometry(0.24, 0.14, 0.06);
      for (const sx of [-0.58, 0.58]) {
        const hl = new THREE.Mesh(hGeo, headMat);
        hl.position.set(sx, yOff, lenHalf);
        obj.add(hl);
        const tl = new THREE.Mesh(hGeo, tailMat);
        tl.position.set(sx, yOff, -lenHalf);
        obj.add(tl);
      }
      const poolGeo = new THREE.PlaneGeometry(4.2, 8.5);
      poolGeo.rotateX(-Math.PI / 2);
      const headPool = new THREE.Mesh(poolGeo, this.headPoolMat);
      headPool.position.set(0, 0.06, lenHalf + 4.25);
      headPool.visible = this.isEvening;
      headPool.renderOrder = 3;
      obj.add(headPool);
      this.headPoolMeshes.push(headPool);

      const road = this.roads[roadIdx % this.roads.length];
      this.group.add(obj);
      this.agents.push({
        obj,
        roadIdx: roadIdx % this.roads.length,
        dist: startFrac * road.totalLen,
        dir,
        speedMs,
        lenHalf,
        headMat,
        tailMat,
        headPool,
        cabinGlassMat,
      });
    };

    // 1. Detailed red Russian PAZ-3205 suburban bus («138 Б. Исток») on улица Ленина!
    const { group: bus, cabinGlassMat } = this.createRedBus();
    addAgent(bus, 0, 0.14, 1, 7.6, 4.18, 0.92, cabinGlassMat);

    // 2. Shared authentic Russian VAZ-2107 traffic cars in muted winter paints (ZERO Kenney toys!)
    let vazProto: THREE.Group | null = null;
    try {
      vazProto = await loadSharedVazPrototype();
    } catch { /* skip if offline */ }

    const realisticColors = [0xcfc6b0, 0x2a3b4f, 0x8d959e, 0x284336];
    const configs: Array<[number, number, 1 | -1, number]> = [
      [0, 0.34, -1, 9.2],
      [0, 0.62, 1, 8.8],
      [1, 0.25, 1, 7.5],
      [2, 0.4, -1, 6.8],
    ];
    if (vazProto) {
      for (let idx = 0; idx < configs.length; idx++) {
        const [ri, frac, dir, spd] = configs[idx];
        const car = createRussianCarClone(vazProto, realisticColors[idx % realisticColors.length], envMap, false);
        addAgent(car, ri, frac, dir, spd, 2.02, 0.72);
      }
    }

    // 3. Authentic Ural UAZ-452 «Буханка» utility van & white GAZelle minibus!
    addAgent(createUazBukhanka(0x4e5c46, envMap, true, false), 0, 0.48, -1, 7.4, 2.18, 0.85);
    addAgent(createGazelleVan(0xe4e8ee, envMap, true, false), 1, 0.62, -1, 7.8, 2.6, 0.88);

    // Snap initial transforms immediately so frame 0 looks alive!
    this.update(0, new THREE.Vector3(9999, 0, 9999));
  }

  private createRedBus(): { group: THREE.Group; cabinGlassMat: THREE.MeshStandardMaterial } {
    const g = new THREE.Group();
    const redMat = new THREE.MeshStandardMaterial({ color: 0xac2226, roughness: 0.34, metalness: 0.2 });
    const creamMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.52, metalness: 0.08 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1d2228, roughness: 0.85 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xbac2ca, roughness: 0.25, metalness: 0.82 });
    const snowMat = new THREE.MeshStandardMaterial({ color: 0xebf1f8, roughness: 0.9, metalness: 0.02 });
    const cabinGlassMat = new THREE.MeshStandardMaterial({
      color: 0x1a2836,
      emissive: new THREE.Color('#ffcb7e'),
      emissiveIntensity: this.isEvening ? 1.45 : 0.12,
      roughness: 0.08,
      metalness: 0.42,
    });

    // Lower body skirt + main upper body + rounded roof crown
    const lowerBody = new THREE.Mesh(new THREE.BoxGeometry(2.42, 0.95, 8.2), redMat);
    lowerBody.position.y = 0.92;
    lowerBody.castShadow = true;
    lowerBody.receiveShadow = true;
    g.add(lowerBody);

    const upperBody = new THREE.Mesh(new THREE.BoxGeometry(2.38, 1.55, 8.15), creamMat);
    upperBody.position.y = 2.15;
    upperBody.castShadow = true;
    upperBody.receiveShadow = true;
    g.add(upperBody);

    const redStripe = new THREE.Mesh(new THREE.BoxGeometry(2.44, 0.22, 8.24), redMat);
    redStripe.position.y = 1.42;
    g.add(redStripe);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.18, 7.95), creamMat);
    roof.position.y = 2.98;
    g.add(roof);

    const roofSnow = new THREE.Mesh(new THREE.BoxGeometry(2.12, 0.09, 7.6), snowMat);
    roofSnow.position.y = 3.1;
    g.add(roofSnow);

    // Front radiator grille, chrome bumper, & rear bumper
    const grille = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.46, 0.08), darkMat);
    grille.position.set(0, 0.95, 4.12);
    g.add(grille);
    for (const bz of [4.16, -4.16]) {
      const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.46, 0.18, 0.14), chromeMat);
      bumper.position.set(0, 0.56, bz);
      g.add(bumper);
    }

    // Folding side passenger doors with dark frames
    for (const dz of [2.5, -1.9]) {
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.05, 1.05), darkMat);
      door.position.set(-1.21, 1.5, dz);
      g.add(door);
      const step = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 1.08), chromeMat);
      step.position.set(-1.18, 0.48, dz);
      g.add(step);
    }

    // Divided side passenger windows + windshield + rear window
    const winGeo = new THREE.BoxGeometry(0.06, 0.88, 1.18);
    for (let i = 0; i < 4; i++) {
      const wz = -2.85 + i * 1.65;
      for (const sx of [-1.19, 1.19]) {
        const w = new THREE.Mesh(winGeo, cabinGlassMat);
        w.position.set(sx, 2.1, wz);
        g.add(w);
      }
    }
    const frontWin = new THREE.Mesh(new THREE.BoxGeometry(2.14, 1.06, 0.08), cabinGlassMat);
    frontWin.position.set(0, 2.06, 4.08);
    g.add(frontWin);
    const rearWin = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.88, 0.08), cabinGlassMat);
    rearWin.position.set(0, 2.12, -4.08);
    g.add(rearWin);

    // Subtle side mirrors
    for (const sx of [-1.32, 1.32]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.34, 0.14), darkMat);
      m.position.set(sx, 2.05, 3.65);
      g.add(m);
    }

    // Route number board «138 Б. ИСТОК»
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#11161c';
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#ffcb48';
    ctx.font = 'bold 40px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('138 Б. ИСТОК', 128, 46);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.48, 0.34),
      new THREE.MeshBasicMaterial({ map: tex })
    );
    sign.position.set(0, 2.75, 4.1);
    g.add(sign);

    // Rubber wheel arches & detailed wheels
    const wGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.28, 14);
    wGeo.rotateZ(Math.PI * 0.5);
    const archGeo = new THREE.BoxGeometry(0.12, 0.24, 1.15);
    const hubGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.3, 10);
    hubGeo.rotateZ(Math.PI * 0.5);
    for (const [wx, wz] of [[-1.12, 2.3], [1.12, 2.3], [-1.12, -2.35], [1.12, -2.35]]) {
      const w = new THREE.Mesh(wGeo, darkMat);
      w.position.set(wx, 0.45, wz);
      g.add(w);
      const hub = new THREE.Mesh(hubGeo, chromeMat);
      hub.position.set(wx, 0.45, wz);
      g.add(hub);
      const arch = new THREE.Mesh(archGeo, darkMat);
      arch.position.set(wx > 0 ? 1.18 : -1.18, 0.96, wz);
      g.add(arch);
    }
    // Authentic yellow Russian bus license plates (АЕ 138 96 RUS) front & rear
    const plc = document.createElement('canvas');
    plc.width = 256; plc.height = 56;
    const plCtx = plc.getContext('2d')!;
    plCtx.fillStyle = '#f2c136'; plCtx.fillRect(0, 0, 256, 56);
    plCtx.strokeStyle = '#181c20'; plCtx.lineWidth = 4; plCtx.strokeRect(2, 2, 252, 52);
    plCtx.beginPath(); plCtx.moveTo(190, 2); plCtx.lineTo(190, 54); plCtx.stroke();
    plCtx.fillStyle = '#101418'; plCtx.font = 'bold 34px system-ui, sans-serif'; plCtx.textAlign = 'center';
    plCtx.fillText('АЕ 138', 96, 40); plCtx.font = 'bold 24px system-ui, sans-serif'; plCtx.fillText('96', 222, 30);
    const plTex = new THREE.CanvasTexture(plc); plTex.colorSpace = THREE.SRGBColorSpace;
    const plMat = new THREE.MeshBasicMaterial({ map: plTex });
    for (const [pz, ry] of [[4.24, 0], [-4.24, Math.PI]] as Array<[number, number]>) {
      const pm = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.13), plMat);
      pm.position.set(0, 0.56, pz); pm.rotation.y = ry; g.add(pm);
    }

    // Merge static bus sub-meshes by material (34 draw calls -> ~8 draw calls!)
    g.updateMatrixWorld(true);
    const buckets = new Map<THREE.Material, THREE.Mesh[]>();
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || Array.isArray(m.material)) return;
      let arr = buckets.get(m.material);
      if (!arr) { arr = []; buckets.set(m.material, arr); }
      arr.push(m);
    });
    for (const [mat, list] of buckets.entries()) {
      if (list.length < 2) continue;
      let anyCast = false, anyRecv = false;
      const geos: THREE.BufferGeometry[] = [];
      for (const m of list) {
        if (m.castShadow) anyCast = true;
        if (m.receiveShadow) anyRecv = true;
        const bg = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        bg.applyMatrix4(m.matrixWorld);
        if (!bg.attributes.normal) bg.computeVertexNormals();
        if (!bg.attributes.uv) {
          bg.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(bg.attributes.position.count * 2), 2));
        }
        geos.push(bg);
      }
      const merged = mergeGeometries(geos, false);
      geos.forEach((bg) => bg.dispose());
      if (!merged) continue;
      for (const m of list) m.parent?.remove(m);
      const out = new THREE.Mesh(merged, mat);
      out.castShadow = anyCast; out.receiveShadow = anyRecv;
      g.add(out);
    }

    // Soft dark AO contact shadow plane beneath PAZ-3205 bus!
    const ac = document.createElement('canvas'); ac.width = 64; ac.height = 128;
    const aCtx = ac.getContext('2d')!;
    const ag = aCtx.createRadialGradient(32, 64, 8, 32, 64, 58);
    ag.addColorStop(0.0, 'rgba(8,12,20,0.88)'); ag.addColorStop(0.6, 'rgba(8,12,20,0.45)'); ag.addColorStop(1.0, 'rgba(8,12,20,0.0)');
    aCtx.fillStyle = ag; aCtx.fillRect(0, 0, 64, 128);
    const aoGeo = new THREE.PlaneGeometry(2.85, 8.7);
    aoGeo.rotateX(-Math.PI / 2);
    const aoMesh = new THREE.Mesh(
      aoGeo,
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(ac),
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -6,
      })
    );
    aoMesh.position.y = 0.03;
    g.add(aoMesh);

    return { group: g, cabinGlassMat };
  }

  setEvening(isEvening: boolean): void {
    this.isEvening = isEvening;
    for (const a of this.agents) {
      a.headMat.emissiveIntensity = isEvening ? 3.5 : 0.25;
      a.tailMat.emissiveIntensity = isEvening ? 3.1 : 0.15;
      a.headPool.visible = isEvening;
      if (a.cabinGlassMat) a.cabinGlassMat.emissiveIntensity = isEvening ? 1.45 : 0.12;
    }
  }

  private samplePoly(poly: PolySample, d: number): { x: number; z: number; dx: number; dz: number } {
    const clamped = Math.max(0, Math.min(poly.totalLen, d));
    const cum = poly.cumDist;
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < clamped) i++;
    const segLen = Math.max(0.001, cum[i + 1] - cum[i]);
    const t = (clamped - cum[i]) / segLen;
    const ax = poly.pts[i][0], az = poly.pts[i][1];
    const bx = poly.pts[i + 1][0], bz = poly.pts[i + 1][1];
    const dx = (bx - ax) / segLen;
    const dz = (bz - az) / segLen;
    return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, dx, dz };
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    this.exTimer += dt;
    const emitEx = this.exTimer >= 0.095;
    if (emitEx) this.exTimer = 0;

    for (const a of this.agents) {
      const road = this.roads[a.roadIdx];
      const dPlayer = Math.hypot(a.obj.position.x - playerPos.x, a.obj.position.z - playerPos.z);
      const pace = dPlayer < 14 ? 0.12 : dPlayer < 26 ? 0.55 : 1.0;

      // Dynamic brake lights surge bright ruby when slowing near player!
      a.tailMat.emissiveIntensity = pace < 0.75 ? 4.8 : this.isEvening ? 3.1 : 0.15;

      a.dist += a.dir * a.speedMs * pace * dt;
      if (a.dist >= road.totalLen - 8) { a.dist = road.totalLen - 8; a.dir = -1; }
      if (a.dist <= 8) { a.dist = 8; a.dir = 1; }

      const s = this.samplePoly(road, a.dist);
      const tx = s.dx * a.dir;
      const tz = s.dz * a.dir;
      // Right-hand lane offset (+X right relative to forward (tx, tz) is (-tz, tx))
      const laneOffset = 1.9;
      const px = s.x - tz * laneOffset;
      const pz = s.z + tx * laneOffset;
      const py = this.heightmap.getHeight(px, pz) + 0.08;
      const pyAhead = this.heightmap.getHeight(px + tx * 2.5, pz + tz * 2.5) + 0.08;
      const pitch = Math.atan2(py - pyAhead, 2.5);

      a.obj.position.set(px, py, pz);
      a.obj.rotation.set(pitch, Math.atan2(tx, tz), 0, 'YXZ');

      // Emit soft -15°C exhaust puff from vehicles within 130 m of player
      if (emitEx && dPlayer < 130) {
        const idx = this.exCursor * 3;
        const rx = -tz, rz = tx;
        this.exPos[idx] = px - tx * (a.lenHalf + 0.18) - rx * 0.45;
        this.exPos[idx + 1] = py + 0.34;
        this.exPos[idx + 2] = pz - tz * (a.lenHalf + 0.18) - rz * 0.45;
        this.exVel[idx] = -tx * 1.1 + (Math.random() - 0.5) * 0.28;
        this.exVel[idx + 1] = 0.26 + Math.random() * 0.22;
        this.exVel[idx + 2] = -tz * 1.1 + (Math.random() - 0.5) * 0.28;
        const ml = 0.85 + Math.random() * 0.4;
        this.exLife[this.exCursor] = ml;
        this.exMaxLife[this.exCursor] = ml;
        this.exLifeNorm[this.exCursor] = 1.0;
        this.exCursor = (this.exCursor + 1) % this.exLife.length;
      }
    }

    if (dt > 0) {
      let dirty = false;
      for (let i = 0; i < this.exLife.length; i++) {
        if (this.exLife[i] > 0) {
          dirty = true;
          this.exLife[i] -= dt;
          const idx = i * 3;
          this.exPos[idx] += this.exVel[idx] * dt;
          this.exPos[idx + 1] += this.exVel[idx + 1] * dt;
          this.exPos[idx + 2] += this.exVel[idx + 2] * dt;
          this.exVel[idx + 1] += 0.22 * dt;
          if (this.exLife[i] <= 0) {
            this.exPos[idx + 1] = -999;
            this.exLifeNorm[i] = 0;
          } else {
            this.exLifeNorm[i] = this.exLife[i] / this.exMaxLife[i];
          }
        }
      }
      if (dirty) {
        this.exhaustPoints.geometry.attributes.position.needsUpdate = true;
        this.exhaustPoints.geometry.attributes.aLifeNorm.needsUpdate = true;
      }
    }
  }
}
