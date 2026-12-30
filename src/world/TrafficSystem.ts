import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { LodHorizonData } from '../types/world';
import { Heightmap } from './Heightmap';
import { assetUrl } from '../utils/yield';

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
  headMat: THREE.MeshStandardMaterial;
  tailMat: THREE.MeshStandardMaterial;
}

/**
 * Living Russian winter road traffic cruising along real Bolshoy Istok arteries
 * (улица Ленина, улица Декабристов, Кооперативная, Советская, Свердлова):
 *  - Includes a realistic red suburban bus («138 Б. Исток — Екатеринбург»)
 *  - Cloned CC0 sedans/SUVs/vans driving in the right-hand lane
 *  - Gently slows down when close to the player's VAZ-2107
 *  - Headlights & taillights automatically glow in evening mode!
 */
export class TrafficSystem {
  readonly group = new THREE.Group();
  private readonly agents: TrafficAgent[] = [];
  private readonly roads: PolySample[] = [];
  private readonly heightmap: Heightmap;
  private isEvening = false;

  constructor(scene: THREE.Scene, heightmap: Heightmap) {
    this.heightmap = heightmap;
    this.group.name = 'BolshoyIstokTraffic';
    scene.add(this.group);
  }

  get count(): number {
    return this.agents.length;
  }

  async init(lodData: LodHorizonData | null): Promise<void> {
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

    const loader = new GLTFLoader();
    const files = [
      'models/props/luxury-suv.glb',
      'models/props/spoiler-sport-sedan.glb',
      'models/props/flatbed-delivery-van.glb',
    ];
    const settled = await Promise.allSettled(files.map((f) => loader.loadAsync(assetUrl(f))));
    const protos: THREE.Object3D[] = [];
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        const o = s.value.scene;
        o.traverse((m) => {
          if ((m as THREE.Mesh).isMesh) {
            m.castShadow = true;
            m.receiveShadow = true;
          }
        });
        protos.push(o);
      }
    }

    const addAgent = (obj: THREE.Object3D, roadIdx: number, startFrac: number, dir: 1 | -1, speedMs: number, lenHalf: number, yOff: number) => {
      const headMat = new THREE.MeshStandardMaterial({
        color: 0xfff4d4,
        emissive: 0xffe49e,
        emissiveIntensity: this.isEvening ? 3.2 : 0.25,
      });
      const tailMat = new THREE.MeshStandardMaterial({
        color: 0x991818,
        emissive: 0xff2211,
        emissiveIntensity: this.isEvening ? 2.8 : 0.15,
      });
      const hGeo = new THREE.BoxGeometry(0.24, 0.14, 0.06);
      for (const sx of [-0.62, 0.62]) {
        const hl = new THREE.Mesh(hGeo, headMat);
        hl.position.set(sx, yOff, lenHalf);
        obj.add(hl);
        const tl = new THREE.Mesh(hGeo, tailMat);
        tl.position.set(sx, yOff, -lenHalf);
        obj.add(tl);
      }
      const road = this.roads[roadIdx % this.roads.length];
      this.group.add(obj);
      this.agents.push({
        obj,
        roadIdx: roadIdx % this.roads.length,
        dist: startFrac * road.totalLen,
        dir,
        speedMs,
        headMat,
        tailMat,
      });
    };

    // 1. Hero red Russian suburban bus («138 Большой Исток — Екатеринбург») on улица Ленина!
    const bus = this.createRedBus();
    addAgent(bus, 0, 0.14, 1, 7.6, 4.35, 1.0);

    // Recolor cloned traffic vehicles into muted realistic Russian winter metallic paints
    const realisticColors = [0x2d3a48, 0x6c747c, 0x9aa2aa, 0x5c1f26, 0x2c3e35];
    const configs: Array<[number, number, 1 | -1, number, number]> = [
      [0, 0.34, -1, 9.2, 0],
      [0, 0.62, 1, 8.8, 1],
      [1, 0.25, 1, 7.5, 2],
      [2, 0.4, -1, 6.8, 1],
      [3, 0.3, 1, 9.0, 0],
    ];
    for (let idx = 0; idx < configs.length; idx++) {
      const [ri, frac, dir, spd, pIdx] = configs[idx];
      if (protos.length === 0) break;
      const car = protos[pIdx % protos.length].clone();
      const bodyHex = realisticColors[idx % realisticColors.length];
      car.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const m = o as THREE.Mesh;
          const old = m.material as THREE.MeshStandardMaterial;
          if (old && old.color && old.color.r > 0.55 && old.color.g > 0.25 && old.color.b < 0.35) {
            m.material = new THREE.MeshStandardMaterial({ color: bodyHex, roughness: 0.34, metalness: 0.3 });
          }
        }
      });
      car.scale.setScalar(1.38);
      addAgent(car, ri, frac, dir, spd, 2.05, 0.68);
    }

    // Snap initial transforms immediately so frame 0 looks alive!
    this.update(0, new THREE.Vector3(9999, 0, 9999));
  }

  private createRedBus(): THREE.Group {
    const g = new THREE.Group();
    const redMat = new THREE.MeshStandardMaterial({ color: 0xb82428, roughness: 0.36, metalness: 0.18 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1d2228, roughness: 0.85 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x182838,
      emissive: new THREE.Color('#ffd38e'),
      emissiveIntensity: 0.35,
      roughness: 0.08,
      metalness: 0.45,
    });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xeaf0f5, roughness: 0.55 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(2.42, 2.55, 8.6), redMat);
    body.position.y = 1.68;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(2.34, 0.16, 8.4), whiteMat);
    roof.position.y = 3.0;
    g.add(roof);

    // Panoramic dark tinted passenger windows
    const sideWin = new THREE.Mesh(new THREE.BoxGeometry(2.46, 0.96, 7.6), glassMat);
    sideWin.position.y = 2.05;
    g.add(sideWin);
    const frontWin = new THREE.Mesh(new THREE.BoxGeometry(2.16, 1.15, 0.08), glassMat);
    frontWin.position.set(0, 2.05, 4.3);
    g.add(frontWin);

    // Route number board «138»
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#11161c';
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#ffcb48';
    ctx.font = 'bold 42px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('138 Б. ИСТОК', 128, 46);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 0.36),
      new THREE.MeshBasicMaterial({ map: tex })
    );
    sign.position.set(0, 2.75, 4.33);
    g.add(sign);

    // Wheels
    const wGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.28, 12);
    wGeo.rotateZ(Math.PI * 0.5);
    for (const [wx, wz] of [[-1.15, 2.6], [1.15, 2.6], [-1.15, -2.5], [1.15, -2.5]]) {
      const w = new THREE.Mesh(wGeo, darkMat);
      w.position.set(wx, 0.46, wz);
      g.add(w);
    }
    return g;
  }

  setEvening(isEvening: boolean): void {
    this.isEvening = isEvening;
    for (const a of this.agents) {
      a.headMat.emissiveIntensity = isEvening ? 3.2 : 0.25;
      a.tailMat.emissiveIntensity = isEvening ? 2.8 : 0.15;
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
    for (const a of this.agents) {
      const road = this.roads[a.roadIdx];
      const dPlayer = Math.hypot(a.obj.position.x - playerPos.x, a.obj.position.z - playerPos.z);
      const pace = dPlayer < 14 ? 0.12 : dPlayer < 26 ? 0.55 : 1.0;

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
    }
  }
}
