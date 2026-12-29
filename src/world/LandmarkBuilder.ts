import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { WorldManifest } from '../types/world';
import { TerrainSystem } from './TerrainSystem';
import { LightingSystem } from '../engine/LightingSystem';
import { assetUrl } from '../utils/yield';

/**
 * Builds the 5 100% authentic, photo-referenced landmarks of Bolshoy Istok (Sverdlovsk Oblast):
 *   1. Центр посёлка: ЦКД / Администрация (ул. Ленина, 119А) & Мемориал Воинам-землякам
 *   2. Храмовый комплекс (ул. Радонежская, 4): Храм Сергия Радонежского + Церковь Екатерины
 *   3. Площадь Бабушкина: бюст И. И. Бабушкина + историческая Земская школа (1902 г.)
 *   4. ТЦ «Зэ 1» (ул. Металлистов, 1)
 *   5. Парк культуры и отдыха (way/147549581) + реальная ж/д ветка и переезд завода «ЗЭТ»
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
    // Alternate red railway crossing warning beacons realistically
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
      const fSize = lines[0].length > 16 ? 30 : 42;
      ctx.font = `bold ${fSize}px system-ui, sans-serif`;
      ctx.fillText(lines[0], w / 2, h / 2 + Math.round(fSize * 0.34));
    } else {
      ctx.font = 'bold 34px system-ui, sans-serif';
      ctx.fillText(lines[0], w / 2, 54);
      ctx.font = '24px system-ui, sans-serif';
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
          ctx.fillStyle = ((x * 7 + y * 13) % 5 === 0) ? 'rgba(0,0,0,0.08)' : 'rgba(255,245,235,0.05)';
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
        // Arch trim
        ctx.fillStyle = archColor;
        ctx.beginPath();
        ctx.arc(wx + ww * 0.5, wy + ww * 0.48, ww * 0.56, Math.PI, 0);
        ctx.lineTo(wx + ww + 5, wy + wh + 5);
        ctx.lineTo(wx - 5, wy + wh + 5);
        ctx.closePath();
        ctx.fill();

        // Dark reflective glass arch
        const gg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        gg.addColorStop(0, '#182434');
        gg.addColorStop(1, '#0e1620');
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(wx + ww * 0.5, wy + ww * 0.48, ww * 0.46, Math.PI, 0);
        ctx.lineTo(wx + ww, wy + wh);
        ctx.lineTo(wx, wy + wh);
        ctx.closePath();
        ctx.fill();

        // Warm lit church/school window in evening
        ectx.fillStyle = '#ffcb74';
        ectx.beginPath();
        ectx.arc(wx + ww * 0.5, wy + ww * 0.48, ww * 0.42, Math.PI, 0);
        ectx.lineTo(wx + ww - 2, wy + wh - 2);
        ectx.lineTo(wx + 2, wy + wh - 2);
        ectx.closePath();
        ectx.fill();

        // Mullion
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
      roughness: 0.82,
    });
    this.eveningOnlyMats.push(mat);
    return mat;
  }

  /** Sleek modern composite panel cladding with horizontal seams & upper dark rectangular clerestory windows */
  private makeMallCladdingMat(): THREE.MeshStandardMaterial {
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

    // Base slate-gray metallic composite cladding
    ctx.fillStyle = '#48505a';
    ctx.fillRect(0, 0, S, S);

    // Horizontal & vertical sandwich-panel seam grid
    ctx.strokeStyle = 'rgba(20,24,30,0.45)';
    ctx.lineWidth = 2;
    for (let y = 0; y < S; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(S, y);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      ctx.fillRect(0, y + 2, S, 18);
    }
    for (let x = 0; x < S; x += 128) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, S);
      ctx.stroke();
    }

    // Modern rectangular upper clerestory window strip
    const cols = 4;
    const cw = S / cols;
    for (let i = 0; i < cols; i++) {
      const wx = i * cw + 18;
      const wy = 112;
      const ww = cw - 36;
      const wh = 86;
      ctx.fillStyle = '#9aa4b0';
      ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
      const gg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
      gg.addColorStop(0, '#122030');
      gg.addColorStop(0.5, '#1e344c');
      gg.addColorStop(1, '#0c1520');
      ctx.fillStyle = gg;
      ctx.fillRect(wx, wy, ww, wh);
      ctx.fillStyle = '#323a44';
      ctx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);

      ectx.fillStyle = '#ffd18c';
      ectx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
      ectx.fillStyle = '#000';
      ectx.fillRect(wx + ww * 0.5 - 2, wy, 4, wh);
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
      roughness: 0.48,
      metalness: 0.42,
    });
    this.eveningOnlyMats.push(mat);
    return mat;
  }

  async buildAll(manifest: WorldManifest): Promise<void> {
    this.buildCkdAndMemorial(manifest);
    this.buildChurchComplex(manifest);
    this.buildBabushkinaAndZemSchool(manifest);
    this.buildMallZe1(manifest);
    await this.buildParkAndZetRailway(manifest);
  }

  /** 1. ЦКД / Администрация (ул. Ленина, 119А) & Мемориал Воинам-землякам */
  private buildCkdAndMemorial(manifest: WorldManifest): void {
    const sq = manifest.landmarks.find((l) => l.id === 'square');
    const ckd = sq?.detail?.ckd ?? { x: -62.4, z: 5.6 };
    const mem = sq?.detail?.memorial ?? { x: 29.4, z: -21.1 };

    // Realistic red-brick 2-story ЦКД (ул. Ленина, 119А)
    const cy = this.terrain.heightmap.getHeight(ckd.x, ckd.z);
    const cg = new THREE.Group();
    cg.position.set(ckd.x, cy - 0.5, ckd.z);
    const wallMat = this.makeArchedWindowWallMat('#8e4838', '#e6e0d6', 4, 2, true);
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xded9cf, roughness: 0.85 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x3b444f, roughness: 0.72, metalness: 0.25 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(28.5, 8.6, 14.2), wallMat);
    body.position.y = 4.3;
    body.castShadow = true;
    body.receiveShadow = true;
    cg.add(body);

    const plinth = new THREE.Mesh(new THREE.BoxGeometry(29.0, 1.3, 14.7), new THREE.MeshStandardMaterial({ color: 0x52565c, roughness: 0.9 }));
    plinth.position.y = 0.65;
    cg.add(plinth);

    const cornice = new THREE.Mesh(new THREE.BoxGeometry(29.3, 0.55, 15.0), trimMat);
    cornice.position.y = 8.6;
    cg.add(cornice);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(28.8, 0.35, 14.5), this.terrain.roadMats.snowBank);
    roof.position.y = 9.0;
    cg.add(roof);

    // Portico entrance facing North toward ul. Lenina
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(9.0, 0.42, 4.0), roofMat);
    canopy.position.set(0, 4.1, -8.8);
    canopy.castShadow = true;
    cg.add(canopy);
    for (const px of [-3.8, -1.2, 1.2, 3.8]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 4.1, 10), trimMat);
      col.position.set(px, 2.05, -10.3);
      col.castShadow = true;
      cg.add(col);
    }
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.5, 2.4), new THREE.MeshStandardMaterial({ color: 0x8b9096, roughness: 0.88 }));
    ramp.position.set(0, 0.25, -8.4);
    cg.add(ramp);

    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(8.4, 1.4, 0.22),
      this.makeSignMat(['ЦЕНТР КУЛЬТУРЫ И ДОСУГА', 'БОЛЬШОЙ ИСТОК · ЛЕНИНА, 119А'])
    );
    sign.position.set(0, 5.15, -10.35);
    sign.rotation.y = Math.PI;
    cg.add(sign);

    this.group.add(cg);
    this.addBoxCollider(ckd.x, cy, ckd.z, 14.2, 4.3, 7.1);

    // Мемориал Воинам-землякам with snow-over-brick walkway pad (NOT giant gray square!)
    const my = this.terrain.heightmap.getHeight(mem.x, mem.z);
    const mg = new THREE.Group();
    mg.position.set(mem.x, my, mem.z);

    const pad = new THREE.Mesh(new THREE.BoxGeometry(16, 0.16, 14), this.terrain.roadMats.plaza);
    pad.position.y = 0.04;
    pad.receiveShadow = true;
    mg.add(pad);

    const granite = new THREE.MeshStandardMaterial({ color: 0x4b4f56, roughness: 0.65, metalness: 0.15 });
    const stone = new THREE.MeshStandardMaterial({ color: 0xc2c7cd, roughness: 0.72 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xdfad46, roughness: 0.28, metalness: 0.88 });

    const s1 = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.48, 6.8), granite);
    s1.position.y = 0.28;
    s1.castShadow = true;
    s1.receiveShadow = true;
    mg.add(s1);

    const s2 = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.72, 4.2), stone);
    s2.position.y = 0.86;
    s2.castShadow = true;
    mg.add(s2);

    const ob = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.98, 7.6, 4), stone);
    ob.rotation.y = Math.PI * 0.25;
    ob.position.y = 5.0;
    ob.castShadow = true;
    mg.add(ob);

    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), gold);
    star.position.y = 9.25;
    mg.add(star);

    // Subtle Eternal Flame bowl
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.85, 0.34, 6), granite);
    bowl.position.set(0, 0.6, 2.25);
    mg.add(bowl);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.6, 8), new THREE.MeshBasicMaterial({ color: 0xff8c2a }));
    flame.position.set(0, 1.0, 2.25);
    mg.add(flame);

    const plaque = new THREE.Mesh(
      new THREE.BoxGeometry(2.0, 1.0, 0.14),
      this.makeSignMat(['ВОИНАМ-ЗЕМЛЯКАМ', '1941 — 1945'], '#272b32', '#f2d9a0', '#c89b44', 256, 128)
    );
    plaque.position.set(0, 2.2, 1.05);
    mg.add(plaque);

    this.group.add(mg);
    this.addBoxCollider(mem.x, my, mem.z, 3.2, 2.0, 3.2);
  }

  /** 2. Храмовый комплекс (ул. Радонежская, 4): каменный Храм Сергия Радонежского + деревянная Екатерининская церковь */
  private buildChurchComplex(manifest: WorldManifest): void {
    const ch = manifest.landmarks.find((l) => l.id === 'church');
    if (!ch) return;
    const main = ch.detail?.main ?? { x: ch.x, z: ch.z };
    const gy = this.terrain.heightmap.getHeight(main.x, main.z);

    const g = new THREE.Group();
    g.position.set(main.x, gy - 0.5, main.z);

    const whiteWall = this.makeArchedWindowWallMat('#f0ece3', '#d9d3c7', 3, 2, false);
    const whiteSolid = new THREE.MeshStandardMaterial({ color: 0xf1eee6, roughness: 0.8 });
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x6b6f75, roughness: 0.88 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x2a5444, roughness: 0.52, metalness: 0.28 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xf0be4a, roughness: 0.2, metalness: 0.92 });

    // Paved churchyard apron
    const apron = new THREE.Mesh(new THREE.BoxGeometry(58, 0.14, 28), this.terrain.roadMats.plaza);
    apron.position.set(-14, 0.52, 0);
    apron.receiveShadow = true;
    g.add(apron);

    // Stone plinth + main nave (четверик)
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(17.2, 3.6, 13.8), plinthMat);
    plinth.position.y = -0.3;
    g.add(plinth);
    const nave = new THREE.Mesh(new THREE.BoxGeometry(16.2, 9.2, 13.0), whiteWall);
    nave.position.y = 6.1;
    nave.castShadow = true;
    nave.receiveShadow = true;
    g.add(nave);

    // Zakomary arches along roofline
    for (const sz of [-6.55, 6.55]) {
      for (const ox of [-4.6, 0, 4.6]) {
        const zak = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.3, 0.35, 12, 1, false, 0, Math.PI), whiteSolid);
        zak.rotation.x = Math.PI * 0.5;
        zak.rotation.y = Math.PI * 0.5;
        zak.position.set(ox, 10.6, sz);
        g.add(zak);
      }
    }

    // Semicircular eastern altar apse
    const apse = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 7.6, 14, 1, false, 0, Math.PI), whiteSolid);
    apse.position.set(8.1, 4.8, 0);
    apse.castShadow = true;
    g.add(apse);
    const apseRoof = new THREE.Mesh(new THREE.ConeGeometry(4.9, 2.4, 14), roofMat);
    apseRoof.position.set(8.1, 9.8, 0);
    g.add(apseRoof);

    // Green pitched roof with central octagonal drum + 4 corner cupolas (пятиглавие!)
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

    // Multi-tiered Bell Tower (колокольня)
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

    // Wooden St. Catherine tent-roof church (Церковь Екатерины Великомученицы)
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

  /** 3. Площадь Бабушкина + памятник И. И. Бабушкину + Земская школа 1902 г. */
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
    // Cast-iron bust of I. I. Babushkin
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

    this.group.add(g);
    this.addBoxCollider(mon.x, gy, mon.z, 1.6, 1.8, 1.6);

    // Historic 1902 red-brick Здание земской школы
    const sch = b.detail?.zemSchool;
    if (sch) {
      const sy = this.terrain.heightmap.getHeight(sch.x, sch.z);
      const sg = new THREE.Group();
      sg.position.set(sch.x, sy - 0.5, sch.z);
      const brickWall = this.makeArchedWindowWallMat('#8c3e32', '#ece4d8', 5, 2, true);
      const sBody = new THREE.Mesh(new THREE.BoxGeometry(22.0, 6.8, 11.5), brickWall);
      sBody.position.y = 3.4;
      sBody.castShadow = true;
      sg.add(sBody);
      const sRoof = new THREE.Mesh(
        new THREE.ConeGeometry(13.2, 3.6, 4),
        new THREE.MeshStandardMaterial({ color: 0x3b4840, roughness: 0.72 })
      );
      sRoof.scale.set(1.22, 1, 0.65);
      sRoof.rotation.y = Math.PI * 0.25;
      sRoof.position.y = 8.4;
      sg.add(sRoof);
      this.group.add(sg);
    }
  }

  /** 4. ТЦ «Зэ 1» (ул. Металлистов, 1) — upgraded realistic storefront facade */
  private buildMallZe1(manifest: WorldManifest): void {
    const mall = manifest.landmarks.find((l) => l.id === 'mall');
    if (!mall) return;
    const gy = this.terrain.heightmap.getHeight(mall.x, mall.z);

    const g = new THREE.Group();
    g.position.set(mall.x, gy - 0.5, mall.z);

    // Parking apron
    const park = new THREE.Mesh(new THREE.BoxGeometry(36, 0.14, 26), this.terrain.roadMats.plaza);
    park.position.set(0, 0.52, 16);
    park.receiveShadow = true;
    g.add(park);

    // Textured cladding walls (modern slate composite panels + upper clerestory strip + storefront glass!)
    const panelWall = this.makeMallCladdingMat();
    const panelMat = new THREE.MeshStandardMaterial({ color: 0x454e58, roughness: 0.46, metalness: 0.45 });
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x32373d, roughness: 0.88 });
    const accent = new THREE.MeshStandardMaterial({ color: 0x9b2e2a, roughness: 0.38, metalness: 0.28 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xd0d6dc, roughness: 0.5, metalness: 0.4 });
    const glass = new THREE.MeshStandardMaterial({
      color: 0x16283c,
      emissive: new THREE.Color('#ffd086'),
      emissiveIntensity: 0.0,
      roughness: 0.07,
      metalness: 0.55,
    });
    this.eveningOnlyMats.push(glass);

    const main = new THREE.Mesh(new THREE.BoxGeometry(28, 8.8, 18), [
      panelWall,
      panelWall,
      panelMat,
      panelMat,
      panelMat,
      panelWall,
    ]);
    main.position.y = 4.4;
    main.castShadow = true;
    main.receiveShadow = true;
    g.add(main);

    // Dark plinth band
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(28.25, 1.3, 18.25), plinthMat);
    plinth.position.y = 0.65;
    g.add(plinth);

    // Red corporate fascia band + crisp white aluminum trim
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(28.5, 1.45, 18.5), accent);
    fascia.position.y = 8.15;
    g.add(fascia);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(28.7, 0.22, 18.7), this.terrain.roadMats.snowBank);
    cap.position.y = 8.95;
    g.add(cap);

    // Front panoramic glazed entrance atrium + steel mullions + canopy awning
    const atriumFrame = new THREE.Mesh(new THREE.BoxGeometry(11.6, 5.2, 1.8), trimMat);
    atriumFrame.position.set(0, 2.6, 9.7);
    g.add(atriumFrame);
    const atriumGlass = new THREE.Mesh(new THREE.BoxGeometry(10.8, 4.4, 1.9), glass);
    atriumGlass.position.set(0, 2.55, 9.72);
    g.add(atriumGlass);
    for (const mx of [-3.6, -1.2, 1.2, 3.6]) {
      const mull = new THREE.Mesh(new THREE.BoxGeometry(0.14, 4.6, 2.0), plinthMat);
      mull.position.set(mx, 2.55, 9.72);
      g.add(mull);
    }
    const awning = new THREE.Mesh(new THREE.BoxGeometry(12.8, 0.28, 3.4), accent);
    awning.position.set(0, 5.35, 10.6);
    awning.castShadow = true;
    g.add(awning);

    // Flanking storefront display windows on front wall
    for (const sx of [-9.4, 9.4]) {
      const wf = new THREE.Mesh(new THREE.BoxGeometry(5.6, 3.1, 0.28), trimMat);
      wf.position.set(sx, 2.65, 9.05);
      g.add(wf);
      const wg = new THREE.Mesh(new THREE.BoxGeometry(5.1, 2.65, 0.32), glass);
      wg.position.set(sx, 2.65, 9.07);
      g.add(wg);
    }

    // Steel bollards in front of entrance
    for (const bx of [-4.8, -2.4, 2.4, 4.8]) {
      const boll = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 0.85, 8), trimMat);
      boll.position.set(bx, 0.9, 12.6);
      g.add(boll);
    }

    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(10.4, 1.65, 0.28),
      this.makeSignMat(['ТЦ «ЗЭ-1»', 'ПРОДУКТЫ · ХОЗТОВАРЫ · АПТЕКА'], '#181e27', '#ffffff', '#ef5350', 512, 128)
    );
    sign.position.set(0, 8.2, 9.42);
    g.add(sign);

    // Rooftop HVAC units
    for (const hx of [-7, 6]) {
      const hvac = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.1, 1.8), new THREE.MeshStandardMaterial({ color: 0x8c929a, roughness: 0.6, metalness: 0.5 }));
      hvac.position.set(hx, 9.5, -2);
      g.add(hvac);
    }

    this.group.add(g);
    this.addBoxCollider(mall.x, gy, mall.z, 14.2, 4.0, 9.2);
  }

  /** 5. Парк культуры и отдыха + реальная ж/д ветка и переезд завода «ЗЭТ» */
  private async buildParkAndZetRailway(manifest: WorldManifest): Promise<void> {
    const park = manifest.landmarks.find((l) => l.id === 'park');
    if (!park) return;

    // A) Park walkways + winter pedestrian fountain basin + lanterns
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

    // Park benches & snow-capped entrance arch facing the road
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2f353d, roughness: 0.5, metalness: 0.6 });
    const benchWood = new THREE.MeshStandardMaterial({ color: 0x6b4528, roughness: 0.88 });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const bg = new THREE.Group();
      bg.position.set(Math.cos(a) * 8.2, 0, Math.sin(a) * 8.2);
      bg.rotation.y = -a;
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.08, 2.1), benchWood);
      seat.position.y = 0.48;
      bg.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.45, 2.1), benchWood);
      back.position.set(0.22, 0.78, 0);
      bg.add(back);
      for (const lz of [-0.85, 0.85]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.48, 0.08), poleMat);
        leg.position.set(0, 0.24, lz);
        bg.add(leg);
      }
      pg.add(bg);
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

    // Park lanterns with evening radial halos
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

    // B) Real ZET railway crossing barriers + parked CC0 freight railcars
    const zet = park.detail?.zetCrossing ?? { x: -1314.8, z: -1300.2 };
    const zy = this.terrain.heightmap.getHeight(zet.x, zet.z);
    const zg = new THREE.Group();
    zg.position.set(zet.x, zy, zet.z);

    // Crossing barrier posts + flashing beacons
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

    // Load real CC0 freight railcars on the siding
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
      // graceful skip if model unavailable
    }

    this.group.add(zg);
  }
}
