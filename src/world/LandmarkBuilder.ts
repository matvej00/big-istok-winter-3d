import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { WorldManifest } from '../types/world';
import { TerrainSystem } from './TerrainSystem';
import { LightingSystem } from '../engine/LightingSystem';
import { assetUrl } from '../utils/yield';

/**
 * Builds 100% authentic, OSM-aligned landmarks of Bolshoy Istok (Sverdlovsk Oblast):
 *   1. Центр (ул. Ленина): ЦКД / Администрация (119А), ТЦ «Исеть» (121А), Школа №5 (115), Мемориал
 *   2. Храмовый комплекс (ул. Радонежская, 4): Храм Сергия Радонежского + Екатерининская церковь + кованая ограда
 *   3. Площадь Бабушкина: бюст И. И. Бабушкина + Магнит/Fix Price/СДЭК + деревянная Земская школа (1902 г.)
 *   4. ТЦ на Кооперативной (Магнит, Wildberries, Ozon, Аптека, Библиотека)
 *   5. Парк культуры и отдыха, Старинный мост через р. Исеть и переезд завода «ЗЭТ»
 */
export class LandmarkBuilder {
  readonly group = new THREE.Group();
  readonly colliders: CANNON.Body[] = [];
  private readonly emissiveSignMats: THREE.MeshStandardMaterial[] = [];
  private readonly eveningOnlyMats: THREE.MeshStandardMaterial[] = [];
  private readonly gltfLoader = new GLTFLoader();
  private readonly beacons: THREE.MeshBasicMaterial[] = [];

  constructor(
    scene: THREE.Scene,
    private readonly world: CANNON.World,
    private readonly terrain: TerrainSystem,
    private readonly lighting: LightingSystem
  ) {
    this.group.name = 'BolshoyIstokLandmarks';
    scene.add(this.group);
  }

  setEvening(isEvening: boolean): void {
    for (const m of this.emissiveSignMats) {
      m.emissiveIntensity = isEvening ? 1.9 : 0.18;
    }
    for (const m of this.eveningOnlyMats) {
      m.emissiveIntensity = isEvening ? 1.45 : 0.0;
    }
  }

  update(timeSec: number): void {
    const blink = Math.floor(timeSec * 2.0) % 2 === 0;
    if (this.beacons[0]) this.beacons[0].color.setHex(blink ? 0xff2211 : 0x440808);
    if (this.beacons[1]) this.beacons[1].color.setHex(blink ? 0x440808 : 0xff2211);
  }

  private addBoxCollider(x: number, y: number, z: number, hx: number, hy: number, hz: number, rotY = 0): void {
    const b = new CANNON.Body({ mass: 0 });
    b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
    b.position.set(x, y + hy, z);
    b.quaternion.setFromEuler(0, rotY, 0);
    this.world.addBody(b);
    this.colliders.push(b);
  }

  private makeSignMat(lines: string[], bg = '#162d4f', fg = '#fff4da', border = '#e5b557', w = 512, h = 128): THREE.MeshStandardMaterial {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = border;
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, w - 12, h - 12);
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    if (lines.length === 1) {
      const fSize = lines[0].length > 16 ? 28 : 40;
      ctx.font = `bold ${fSize}px system-ui, sans-serif`;
      ctx.fillText(lines[0], w / 2, h / 2 + Math.round(fSize * 0.34));
    } else {
      const f1 = lines[0].length > 20 ? 28 : 34;
      ctx.font = `bold ${f1}px system-ui, sans-serif`;
      ctx.fillText(lines[0], w / 2, 54);
      ctx.font = '22px system-ui, sans-serif';
      ctx.fillStyle = border;
      ctx.fillText(lines[1], w / 2, 96);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissive: new THREE.Color('#ffdea0'),
      emissiveMap: tex,
      emissiveIntensity: 0.18,
      roughness: 0.35,
    });
    this.emissiveSignMats.push(mat);
    return mat;
  }

  private makeArchedWindowWallMat(baseColor: string, archColor: string, cols: number, rows: number, brick = false): THREE.MeshStandardMaterial {
    const S = 512;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d')!;
    const ec = document.createElement('canvas');
    ec.width = S;
    ec.height = S;
    const ectx = ec.getContext('2d')!;
    ectx.fillStyle = '#000';
    ectx.fillRect(0, 0, S, S);

    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, S, S);
    if (brick) {
      for (let y = 0; y < S; y += 12) {
        const off = ((y / 12) % 2) * 14;
        for (let x = -28; x < S + 28; x += 28) {
          ctx.fillStyle = (x * 7 + y * 13) % 5 === 0 ? 'rgba(0,0,0,0.09)' : 'rgba(255,245,235,0.05)';
          ctx.fillRect(x + off + 1, y + 1, 26, 10);
        }
      }
    }
    const cw = S / cols;
    const ch = S / rows;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const wx = col * cw + cw * 0.25;
        const wy = r * ch + ch * 0.22;
        const ww = cw * 0.5;
        const wh = ch * 0.56;
        ctx.fillStyle = archColor;
        ctx.beginPath();
        ctx.arc(wx + ww * 0.5, wy + ww * 0.48, ww * 0.56, Math.PI, 0);
        ctx.lineTo(wx + ww + 5, wy + wh + 5);
        ctx.lineTo(wx - 5, wy + wh + 5);
        ctx.closePath();
        ctx.fill();

        const gg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        gg.addColorStop(0, '#122030');
        gg.addColorStop(0.5, '#1e3248');
        gg.addColorStop(1, '#0c1520');
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(wx + ww * 0.5, wy + ww * 0.48, ww * 0.46, Math.PI, 0);
        ctx.lineTo(wx + ww, wy + wh);
        ctx.lineTo(wx, wy + wh);
        ctx.closePath();
        ctx.fill();

        ectx.fillStyle = '#ffcb74';
        ectx.beginPath();
        ectx.arc(wx + ww * 0.5, wy + ww * 0.48, ww * 0.42, Math.PI, 0);
        ectx.lineTo(wx + ww - 2, wy + wh - 2);
        ectx.lineTo(wx + 2, wy + wh - 2);
        ectx.closePath();
        ectx.fill();

        ctx.fillStyle = archColor;
        ctx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);
        ctx.fillRect(wx, wy + wh * 0.48, ww, 3);
      }
    }
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    const emMap = new THREE.CanvasTexture(ec);
    emMap.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({
      map,
      emissive: new THREE.Color('#ffd08a'),
      emissiveMap: emMap,
      emissiveIntensity: 0.0,
      roughness: 0.8,
    });
    this.eveningOnlyMats.push(mat);
    return mat;
  }

  private addParkBench(parent: THREE.Group, x: number, y: number, z: number, rotY = 0): void {
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b4528, roughness: 0.88 });
    const iron = new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.5, metalness: 0.6 });
    const bg = new THREE.Group();
    bg.position.set(x, y, z);
    bg.rotation.y = rotY;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.08, 2.0), wood);
    seat.position.y = 0.48;
    bg.add(seat);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.44, 2.0), wood);
    back.position.set(0.22, 0.78, 0);
    bg.add(back);
    for (const lz of [-0.82, 0.82]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.48, 0.08), iron);
      leg.position.set(0, 0.24, lz);
      bg.add(leg);
    }
    parent.add(bg);
  }

  async buildAll(manifest: WorldManifest): Promise<void> {
    this.buildMainSquareAndCenter(manifest);
    this.buildChurchComplex(manifest);
    this.buildBabushkinaAndZemSchool(manifest);
    this.buildKooperativnayaRetail(manifest);
    await this.buildParkBridgeAndZet(manifest);
  }

  /** 1. Центр посёлка (ул. Ленина): ЦКД (119А), Мемориал, ТЦ «Исеть» (121А), Школа №5 (115) */
  private buildMainSquareAndCenter(manifest: WorldManifest): void {
    const sq = manifest.landmarks.find((l) => l.id === 'square');
    const ckd = sq?.detail?.ckd ?? { x: -65.3, z: 7.1, ang: 0.049 };
    const mem = sq?.detail?.memorial ?? { x: 29.4, z: -21.7 };
    const tc = sq?.detail?.tcIset ?? { x: -121.4, z: -27.5, ang: 0.49 };
    const sch5 = sq?.detail?.school5 ?? { x: 140.6, z: -4.8 };

    // A) ЦКД / Сельская администрация (exact OSM footprint 28.6×13.0m, +2.8°!)
    const cy = this.terrain.heightmap.getHeight(ckd.x, ckd.z);
    const cg = new THREE.Group();
    cg.position.set(ckd.x, cy - 0.5, ckd.z);
    cg.rotation.y = -(ckd.ang ?? 0.049);
    const wallMat = this.makeArchedWindowWallMat('#96523e', '#ede7dc', 4, 2, true);
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d6, roughness: 0.84 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x3b444f, roughness: 0.72, metalness: 0.25 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(28.6, 8.6, 13.0), wallMat);
    body.position.y = 4.3;
    body.castShadow = true;
    body.receiveShadow = true;
    cg.add(body);

    const plinth = new THREE.Mesh(new THREE.BoxGeometry(29.2, 1.3, 13.6), new THREE.MeshStandardMaterial({ color: 0x52565c, roughness: 0.9 }));
    plinth.position.y = 0.65;
    cg.add(plinth);
    const cornice = new THREE.Mesh(new THREE.BoxGeometry(29.4, 0.55, 13.8), trimMat);
    cornice.position.y = 8.6;
    cg.add(cornice);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(28.8, 0.35, 13.2), this.terrain.roadMats.snowBank);
    roof.position.y = 9.0;
    cg.add(roof);

    // Classical Ural pediment portico facing North toward ул. Ленина
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(10.0, 0.45, 4.0), trimMat);
    canopy.position.set(0, 4.2, -8.3);
    canopy.castShadow = true;
    cg.add(canopy);
    const pediment = new THREE.Mesh(new THREE.ConeGeometry(5.8, 2.2, 3), trimMat);
    pediment.scale.set(1, 1, 0.35);
    pediment.position.set(0, 5.5, -8.6);
    cg.add(pediment);
    for (const px of [-4.2, -1.4, 1.4, 4.2]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 4.2, 10), trimMat);
      col.position.set(px, 2.1, -9.8);
      col.castShadow = true;
      cg.add(col);
    }
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(8.8, 1.35, 0.22),
      this.makeSignMat(['ЦЕНТР КУЛЬТУРЫ И ДОСУГА', 'БОЛЬШОЙ ИСТОК · ЛЕНИНА, 119А'])
    );
    sign.position.set(0, 5.05, -10.35);
    sign.rotation.y = Math.PI;
    cg.add(sign);

    this.group.add(cg);
    this.addBoxCollider(ckd.x, cy, ckd.z, 14.3, 4.3, 6.5, -(ckd.ang ?? 0.049));

    // B) Мемориал Воинам-землякам (exact node/13442495388) + benches + lanterns
    const my = this.terrain.heightmap.getHeight(mem.x, mem.z);
    const mg = new THREE.Group();
    mg.position.set(mem.x, my, mem.z);

    const pad = new THREE.Mesh(new THREE.BoxGeometry(18, 0.14, 16), this.terrain.roadMats.plaza);
    pad.position.y = 0.05;
    pad.receiveShadow = true;
    mg.add(pad);

    const granite = new THREE.MeshStandardMaterial({ color: 0x4b4f56, roughness: 0.65, metalness: 0.15 });
    const stone = new THREE.MeshStandardMaterial({ color: 0xd0d5dc, roughness: 0.72 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xdfad46, roughness: 0.28, metalness: 0.88 });

    const s1 = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.5, 7.2), granite);
    s1.position.y = 0.28;
    s1.castShadow = true;
    s1.receiveShadow = true;
    mg.add(s1);
    const s2 = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.74, 4.4), stone);
    s2.position.y = 0.88;
    s2.castShadow = true;
    mg.add(s2);
    const ob = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.98, 7.8, 4), stone);
    ob.rotation.y = Math.PI * 0.25;
    ob.position.y = 5.1;
    ob.castShadow = true;
    mg.add(ob);
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), gold);
    star.position.y = 9.45;
    mg.add(star);

    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.85, 0.34, 6), granite);
    bowl.position.set(0, 0.6, 2.35);
    mg.add(bowl);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.62, 8), new THREE.MeshBasicMaterial({ color: 0xff8c2a }));
    flame.position.set(0, 1.02, 2.35);
    mg.add(flame);

    const plaque = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 1.0, 0.14),
      this.makeSignMat(['ВОИНАМ-ЗЕМЛЯКАМ', '1941 — 1945'], '#272b32', '#f2d9a0', '#c89b44', 256, 128)
    );
    plaque.position.set(0, 2.25, 1.08);
    mg.add(plaque);

    this.addParkBench(mg, -6.4, 0.12, 0, 0);
    this.addParkBench(mg, 6.4, 0.12, 0, Math.PI);

    this.group.add(mg);
    this.addBoxCollider(mem.x, my, mem.z, 3.2, 2.0, 3.2);

    // C) ТЦ «Исеть» (exact OSM way/135570191, ул. Ленина 121А: 32.9×12.6m, +28.1°!)
    const ty = this.terrain.heightmap.getHeight(tc.x, tc.z);
    const tg = new THREE.Group();
    tg.position.set(tc.x, ty - 0.5, tc.z);
    tg.rotation.y = -(tc.ang ?? 0.49);
    const retailWall = new THREE.MeshStandardMaterial({ color: 0xc2b8a8, roughness: 0.78 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x16283c,
      emissive: new THREE.Color('#ffd086'),
      emissiveIntensity: 0.0,
      roughness: 0.08,
      metalness: 0.5,
    });
    this.eveningOnlyMats.push(glassMat);

    const tb = new THREE.Mesh(new THREE.BoxGeometry(32.5, 5.2, 12.2), retailWall);
    tb.position.y = 2.6;
    tb.castShadow = true;
    tb.receiveShadow = true;
    tg.add(tb);
    const tf = new THREE.Mesh(new THREE.BoxGeometry(33.0, 1.25, 12.8), new THREE.MeshStandardMaterial({ color: 0x1c4b6e, roughness: 0.42 }));
    tf.position.y = 5.0;
    tg.add(tf);
    const tCap = new THREE.Mesh(new THREE.BoxGeometry(33.2, 0.25, 13.0), this.terrain.roadMats.snowBank);
    tCap.position.y = 5.7;
    tg.add(tCap);
    for (const sx of [-9.5, 0, 9.5]) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(7.2, 3.0, 0.25), glassMat);
      win.position.set(sx, 2.2, -6.15);
      tg.add(win);
    }
    const isetSign = new THREE.Mesh(
      new THREE.BoxGeometry(10.0, 1.25, 0.25),
      this.makeSignMat(['ТЦ «ИСЕТЬ»', 'ПРОДУКТЫ · OZON · ПИВ&КО'], '#153a5a', '#ffffff', '#63c2f5', 512, 128)
    );
    isetSign.position.set(0, 5.0, -6.5);
    isetSign.rotation.y = Math.PI;
    tg.add(isetSign);
    this.group.add(tg);
    this.addBoxCollider(tc.x, ty, tc.z, 16.2, 2.6, 6.1, -(tc.ang ?? 0.49));

    // D) Школа №5 front entrance sign & portico (building itself rendered from exact OSM way/135308926)
    const sy5 = this.terrain.heightmap.getHeight(sch5.x, sch5.z);
    const sg5 = new THREE.Group();
    sg5.position.set(sch5.x, sy5, sch5.z - 20.5);
    const sSign = new THREE.Mesh(
      new THREE.BoxGeometry(8.5, 1.4, 0.25),
      this.makeSignMat(['МАОО СОШ №5', 'БОЛЬШОЙ ИСТОК · ЛЕНИНА, 115'], '#1b3e58', '#ffffff', '#f0bf52', 512, 128)
    );
    sSign.position.set(0, 4.8, 0);
    sSign.rotation.y = Math.PI;
    sg5.add(sSign);
    const sCan = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.35, 3.2), roofMat);
    sCan.position.set(0, 3.9, -1.2);
    sg5.add(sCan);
    this.group.add(sg5);
  }

  /** 2. Храмовый комплекс (ул. Радонежская, 4): Храм Сергия Радонежского + Екатерининская церковь + кованая ограда */
  private buildChurchComplex(manifest: WorldManifest): void {
    const ch = manifest.landmarks.find((l) => l.id === 'church');
    if (!ch) return;
    const main = ch.detail?.main ?? { x: 6.2, z: 152.2 };
    const gy = this.terrain.heightmap.getHeight(main.x, main.z);

    const g = new THREE.Group();
    g.position.set(main.x, gy - 0.5, main.z);

    const whiteWall = this.makeArchedWindowWallMat('#f0ece3', '#d9d3c7', 3, 2, false);
    const whiteSolid = new THREE.MeshStandardMaterial({ color: 0xf1eee6, roughness: 0.8 });
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x6b6f75, roughness: 0.88 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x2a5444, roughness: 0.52, metalness: 0.28 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xf0be4a, roughness: 0.2, metalness: 0.92 });
    const fenceMat = new THREE.MeshStandardMaterial({ color: 0x2a3230, roughness: 0.55, metalness: 0.72 });

    const apron = new THREE.Mesh(new THREE.BoxGeometry(66, 0.14, 30), this.terrain.roadMats.plaza);
    apron.position.set(-18, 0.52, 0);
    apron.receiveShadow = true;
    g.add(apron);

    // Wrought-iron churchyard perimeter fence + arched brick entrance gate
    const postGeo = new THREE.BoxGeometry(0.55, 2.1, 0.55);
    for (let x = -50; x <= 14; x += 8) {
      for (const z of [-14.5, 14.5]) {
        if (Math.abs(x + 18) < 3.5 && z < 0) continue; // entrance gap
        const p = new THREE.Mesh(postGeo, whiteSolid);
        p.position.set(x, 1.45, z);
        g.add(p);
      }
    }
    const railTop = new THREE.Mesh(new THREE.BoxGeometry(64, 0.12, 0.12), fenceMat);
    railTop.position.set(-18, 2.05, 14.5);
    g.add(railTop);
    const railLeft = new THREE.Mesh(new THREE.BoxGeometry(28, 0.12, 0.12), fenceMat);
    railLeft.position.set(-36, 2.05, -14.5);
    g.add(railLeft);
    const railRight = new THREE.Mesh(new THREE.BoxGeometry(28, 0.12, 0.12), fenceMat);
    railRight.position.set(0, 2.05, -14.5);
    g.add(railRight);

    // Entrance gate arch
    for (const gx of [-21.5, -14.5]) {
      const gp = new THREE.Mesh(new THREE.BoxGeometry(1.1, 3.8, 1.1), whiteSolid);
      gp.position.set(gx, 2.3, -14.5);
      g.add(gp);
    }
    const gArch = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.9, 1.2), roofMat);
    gArch.position.set(-18, 4.35, -14.5);
    g.add(gArch);

    // Stone plinth + main nave (четверик)
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(17.2, 3.6, 13.8), plinthMat);
    plinth.position.y = -0.3;
    g.add(plinth);
    const nave = new THREE.Mesh(new THREE.BoxGeometry(16.2, 9.2, 13.0), whiteWall);
    nave.position.y = 6.1;
    nave.castShadow = true;
    nave.receiveShadow = true;
    g.add(nave);

    for (const sz of [-6.55, 6.55]) {
      for (const ox of [-4.6, 0, 4.6]) {
        const zak = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.3, 0.35, 12, 1, false, 0, Math.PI), whiteSolid);
        zak.rotation.x = Math.PI * 0.5;
        zak.rotation.y = Math.PI * 0.5;
        zak.position.set(ox, 10.6, sz);
        g.add(zak);
      }
    }

    const apse = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 7.6, 14, 1, false, 0, Math.PI), whiteSolid);
    apse.position.set(8.1, 4.8, 0);
    apse.castShadow = true;
    g.add(apse);
    const apseRoof = new THREE.Mesh(new THREE.ConeGeometry(4.9, 2.4, 14), roofMat);
    apseRoof.position.set(8.1, 9.8, 0);
    g.add(apseRoof);

    const mainRoof = new THREE.Mesh(new THREE.ConeGeometry(10.8, 3.8, 4), roofMat);
    mainRoof.rotation.y = Math.PI * 0.25;
    mainRoof.position.y = 12.6;
    mainRoof.castShadow = true;
    g.add(mainRoof);

    const addOnion = (x: number, y: number, z: number, r: number, h: number) => {
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.85, r * 0.92, h, 10), whiteSolid);
      drum.position.set(x, y + h * 0.5, z);
      drum.castShadow = true;
      g.add(drum);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 12), goldMat);
      dome.scale.set(1, 1.38, 1);
      dome.position.set(x, y + h + r * 0.72, z);
      g.add(dome);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(r * 0.55, r * 1.15, 10), goldMat);
      cone.position.set(x, y + h + r * 1.9, z);
      g.add(cone);
      const mast = new THREE.Mesh(new THREE.BoxGeometry(0.14, r * 1.4, 0.14), goldMat);
      mast.position.set(x, y + h + r * 2.9, z);
      g.add(mast);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(r * 0.85, 0.14, 0.14), goldMat);
      bar.position.set(x, y + h + r * 3.1, z);
      g.add(bar);
    };

    addOnion(0, 12.8, 0, 2.35, 5.2);
    for (const [cx, cz] of [[-4.8, -4.2], [4.8, -4.2], [-4.8, 4.2], [4.8, 4.2]]) {
      addOnion(cx, 11.4, cz, 0.95, 2.8);
    }

    const refectory = new THREE.Mesh(new THREE.BoxGeometry(7.2, 6.8, 8.6), whiteWall);
    refectory.position.set(-10.5, 4.4, 0);
    refectory.castShadow = true;
    g.add(refectory);
    const towerBase = new THREE.Mesh(new THREE.BoxGeometry(5.6, 16.0, 5.6), whiteSolid);
    towerBase.position.set(-15.5, 6.0, 0);
    towerBase.castShadow = true;
    g.add(towerBase);
    const belfry = new THREE.Mesh(new THREE.BoxGeometry(4.4, 4.8, 4.4), whiteWall);
    belfry.position.set(-15.5, 16.0, 0);
    g.add(belfry);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.3, 8.5, 8), roofMat);
    spire.position.set(-15.5, 22.6, 0);
    spire.castShadow = true;
    g.add(spire);
    addOnion(-15.5, 26.2, 0, 0.82, 0.8);

    this.group.add(g);
    this.addBoxCollider(main.x, gy, main.z, 13.0, 5.5, 7.0);

    // Wooden St. Catherine tent-roof church
    const cath = ch.detail?.catherine;
    if (cath) {
      const cy = this.terrain.heightmap.getHeight(cath.x, cath.z);
      const cg = new THREE.Group();
      cg.position.set(cath.x, cy - 0.4, cath.z);
      const logMat = new THREE.MeshStandardMaterial({ color: 0x8f5b2e, roughness: 0.9 });
      const darkWood = new THREE.MeshStandardMaterial({ color: 0x4f321c, roughness: 0.88 });
      const cBase = new THREE.Mesh(new THREE.BoxGeometry(8.4, 5.6, 11.4), logMat);
      cBase.position.y = 2.8;
      cBase.castShadow = true;
      cg.add(cBase);
      const porch = new THREE.Mesh(new THREE.BoxGeometry(4.4, 3.6, 2.8), darkWood);
      porch.position.set(0, 1.8, -6.6);
      cg.add(porch);
      const oct = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.9, 3.2, 8), logMat);
      oct.position.y = 6.9;
      cg.add(oct);
      const tent = new THREE.Mesh(new THREE.ConeGeometry(4.3, 8.8, 8), darkWood);
      tent.position.y = 12.6;
      tent.castShadow = true;
      cg.add(tent);
      const cdome = new THREE.Mesh(new THREE.SphereGeometry(0.92, 12, 10), goldMat);
      cdome.scale.set(1, 1.38, 1);
      cdome.position.y = 17.5;
      cg.add(cdome);
      this.group.add(cg);
      this.addBoxCollider(cath.x, cy, cath.z, 4.4, 3.5, 5.8);
    }
  }

  /** 3. Площадь Бабушкина + Магнит/Fix Price + Земская школа 1902 г. */
  private buildBabushkinaAndZemSchool(manifest: WorldManifest): void {
    const b = manifest.landmarks.find((l) => l.id === 'babushkina');
    if (!b) return;
    const mon = b.detail?.monument ?? { x: b.x, z: b.z };
    const gy = this.terrain.heightmap.getHeight(mon.x, mon.z);

    const g = new THREE.Group();
    g.position.set(mon.x, gy, mon.z);
    const pad = new THREE.Mesh(new THREE.BoxGeometry(20, 0.14, 16), this.terrain.roadMats.plaza);
    pad.position.y = 0.04;
    pad.receiveShadow = true;
    g.add(pad);

    const granite = new THREE.MeshStandardMaterial({ color: 0x3b3f46, roughness: 0.55, metalness: 0.18 });
    const bronze = new THREE.MeshStandardMaterial({ color: 0x262422, roughness: 0.42, metalness: 0.72 });
    const ped1 = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.45, 2.6), granite);
    ped1.position.y = 0.28;
    g.add(ped1);
    const ped2 = new THREE.Mesh(new THREE.BoxGeometry(1.15, 2.4, 1.15), granite);
    ped2.position.y = 1.65;
    ped2.castShadow = true;
    g.add(ped2);
    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.65, 10), bronze);
    chest.position.y = 3.18;
    g.add(chest);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 10), bronze);
    head.position.y = 3.72;
    g.add(head);
    const plaque = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 0.52, 0.08),
      this.makeSignMat(['И. И. БАБУШКИН', '1888 — 1918'], '#252930', '#edd49a', '#b98f3f', 256, 128)
    );
    plaque.position.set(0, 1.85, 0.62);
    g.add(plaque);
    this.addParkBench(g, -6.5, 0.12, -2, 0);
    this.addParkBench(g, 6.5, 0.12, -2, Math.PI);
    this.group.add(g);
    this.addBoxCollider(mon.x, gy, mon.z, 1.6, 1.8, 1.6);

    // Authentic 1902 historic 1-story WOODEN Ural Zemstvo schoolhouse at ul. Lenina, 88!
    const sch = b.detail?.zemSchool;
    if (sch) {
      const sy = this.terrain.heightmap.getHeight(sch.x, sch.z);
      const sg = new THREE.Group();
      sg.position.set(sch.x, sy - 0.3, sch.z);
      const logWall = this.makeArchedWindowWallMat('#7d5232', '#f0e9de', 5, 1, false);
      const sBody = new THREE.Mesh(new THREE.BoxGeometry(19.0, 4.2, 10.2), logWall);
      sBody.position.y = 2.1;
      sBody.castShadow = true;
      sg.add(sBody);
      const sRoof = new THREE.Mesh(
        new THREE.ConeGeometry(12.2, 3.0, 4),
        new THREE.MeshStandardMaterial({ color: 0x3b4840, roughness: 0.72 })
      );
      sRoof.scale.set(1.22, 1, 0.65);
      sRoof.rotation.y = Math.PI * 0.25;
      sRoof.position.y = 5.65;
      sg.add(sRoof);
      const plaque2 = new THREE.Mesh(
        new THREE.BoxGeometry(5.6, 0.9, 0.16),
        this.makeSignMat(['ЗЕМСКАЯ ШКОЛА · 1902 Г.', 'УЛИЦА ЛЕНИНА, 88'], '#4c321c', '#f5e8cc', '#d4b468', 512, 96)
      );
      plaque2.position.set(0, 3.4, -5.2);
      plaque2.rotation.y = Math.PI;
      sg.add(plaque2);
      this.group.add(sg);
    }
  }

  /** 4. Торговый узел на ул. Кооперативная (Магнит, Wildberries, Ozon, Аптека, Библиотека) */
  private buildKooperativnayaRetail(manifest: WorldManifest): void {
    const k = manifest.landmarks.find((l) => l.id === 'kooperativnaya');
    if (!k) return;
    const ret = k.detail?.retail ?? { x: k.x, z: k.z, ang: -2.14 };
    const gy = this.terrain.heightmap.getHeight(ret.x, ret.z);
    const g = new THREE.Group();
    g.position.set(ret.x, gy, ret.z);
    g.rotation.y = -(ret.ang ?? -2.14);

    // Real Russian retail signage mounted flush along the street-facing wall of Кооперативная, 4!
    const magSign = new THREE.Mesh(
      new THREE.BoxGeometry(6.4, 1.25, 0.22),
      this.makeSignMat(['МАГНИТ', 'У ДОМА · КОСМЕТИК'], '#c81d25', '#ffffff', '#ffffff', 512, 128)
    );
    magSign.position.set(-9.6, 4.4, -12.0);
    magSign.rotation.y = Math.PI;
    g.add(magSign);

    const wbSign = new THREE.Mesh(
      new THREE.BoxGeometry(4.4, 1.1, 0.22),
      this.makeSignMat(['WILDBERRIES'], '#7f1a96', '#ffffff', '#ec72e8', 384, 96)
    );
    wbSign.position.set(-3.0, 4.3, -12.0);
    wbSign.rotation.y = Math.PI;
    g.add(wbSign);

    const ozonSign = new THREE.Mesh(
      new THREE.BoxGeometry(3.6, 1.1, 0.22),
      this.makeSignMat(['OZON'], '#005bff', '#ffffff', '#f91155', 320, 96)
    );
    ozonSign.position.set(2.0, 4.3, -12.0);
    ozonSign.rotation.y = Math.PI;
    g.add(ozonSign);

    const libSign = new THREE.Mesh(
      new THREE.BoxGeometry(5.2, 1.1, 0.22),
      this.makeSignMat(['БИБЛИОТЕКА', 'КООПЕРАТИВНАЯ, 4'], '#1b4768', '#f5ebd1', '#d8b460', 384, 96)
    );
    libSign.position.set(7.6, 4.3, -12.0);
    libSign.rotation.y = Math.PI;
    g.add(libSign);

    this.group.add(g);
  }

  /** 5. Парк культуры и отдыха, Старинный мост через р. Исеть и переезд «ЗЭТ» */
  private async buildParkBridgeAndZet(manifest: WorldManifest): Promise<void> {
    const park = manifest.landmarks.find((l) => l.id === 'park');
    if (!park) return;

    const py = this.terrain.heightmap.getHeight(park.x, park.z);
    const pg = new THREE.Group();
    pg.position.set(park.x, py, park.z);

    const fRim = new THREE.Mesh(
      new THREE.CylinderGeometry(4.4, 4.6, 0.55, 20),
      new THREE.MeshStandardMaterial({ color: 0x7b828c, roughness: 0.8 })
    );
    fRim.position.y = 0.28;
    pg.add(fRim);
    const fSnow = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 0.42, 20), this.terrain.roadMats.snowBank);
    fSnow.position.y = 0.28;
    pg.add(fSnow);

    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2f353d, roughness: 0.5, metalness: 0.6 });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      this.addParkBench(pg, Math.cos(a) * 8.2, 0, Math.sin(a) * 8.2, -a);
    }

    const archGroup = new THREE.Group();
    archGroup.position.set(0, 0, 11.5);
    archGroup.rotation.y = Math.PI;
    for (const ax of [-3.4, 3.4]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 4.2, 8), poleMat);
      col.position.set(ax, 2.1, 0);
      col.castShadow = true;
      archGroup.add(col);
    }
    const archSign = new THREE.Mesh(
      new THREE.BoxGeometry(7.2, 1.05, 0.2),
      this.makeSignMat(['ПАРК КУЛЬТУРЫ И ОТДЫХА'], '#1f3b2e', '#f5ebd1', '#c7a454', 512, 96)
    );
    archSign.position.set(0, 4.35, 0);
    archGroup.add(archSign);
    pg.add(archGroup);

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const lx = Math.cos(a) * 12;
      const lz = Math.sin(a) * 12;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 4.2, 7), poleMat);
      pole.position.set(lx, 2.1, lz);
      pg.add(pole);
      const globe = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), this.lighting.getLampGlobeMaterial());
      globe.position.set(lx, 4.3, lz);
      pg.add(globe);
      const halo = new THREE.Sprite(this.lighting.getLampHaloMaterial());
      halo.scale.set(5.2, 5.2, 1);
      halo.position.set(lx, 4.3, lz);
      pg.add(halo);
      this.lighting.registerLampHalo(new THREE.Vector3(park.x + lx, py + 4.3, park.z + lz), halo);
    }
    this.group.add(pg);

    // Real Старинный мост (way/49153586) stone railings over the frozen River Iset
    const br = park.detail?.bridge ?? { x: -242.5, z: -124.5 };
    const by = this.terrain.heightmap.getHeight(br.x, br.z);
    const brg = new THREE.Group();
    brg.position.set(br.x, by, br.z);
    brg.rotation.y = 0.28;
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x767a80, roughness: 0.88 });
    for (const sx of [-4.6, 4.6]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.15, 26), stoneMat);
      rail.position.set(sx, 0.58, 0);
      rail.castShadow = true;
      brg.add(rail);
      for (const pz of [-12, 0, 12]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.72, 1.65, 0.72), stoneMat);
        post.position.set(sx, 0.82, pz);
        brg.add(post);
      }
    }
    this.group.add(brg);

    // Real ZET railway crossing barriers + CC0 freight railcars
    const zet = park.detail?.zetCrossing ?? { x: -1314.8, z: -1300.2 };
    const zy = this.terrain.heightmap.getHeight(zet.x, zet.z);
    const zg = new THREE.Group();
    zg.position.set(zet.x, zy, zet.z);

    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xdd3322, roughness: 0.45 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf0f2f5, roughness: 0.45 });
    for (let bi = 0; bi < 2; bi++) {
      const bx = bi === 0 ? -6.5 : 6.5;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 3.2, 0.28), whiteMat);
      post.position.set(bx, 1.6, 5.5);
      zg.add(post);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.16, 0.12), stripeMat);
      bar.position.set(bx + (bi === 0 ? 2.4 : -2.4), 1.45, 5.5);
      zg.add(bar);
      const bMat = new THREE.MeshBasicMaterial({ color: 0xff2211 });
      this.beacons.push(bMat);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), bMat);
      lamp.position.set(bx, 3.2, 5.5);
      zg.add(lamp);
    }

    try {
      const [gondola, tank] = await Promise.all([
        this.gltfLoader.loadAsync(assetUrl('models/props/gondola-rail-car.glb')),
        this.gltfLoader.loadAsync(assetUrl('models/props/rail-tank-car.glb')),
      ]);
      const gCar = gondola.scene;
      gCar.scale.setScalar(2.6);
      gCar.position.set(-14, 0.35, -12);
      gCar.rotation.y = 0.72;
      zg.add(gCar);

      const tCar = tank.scene;
      tCar.scale.setScalar(2.6);
      tCar.position.set(-3, 0.35, -22);
      tCar.rotation.y = 0.72;
      zg.add(tCar);
    } catch {
      // graceful skip
    }
    this.group.add(zg);
  }
}
