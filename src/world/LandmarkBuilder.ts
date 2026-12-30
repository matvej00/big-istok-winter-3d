import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { WorldManifest } from '../types/world';
import { TerrainSystem } from './TerrainSystem';
import { LightingSystem } from '../engine/LightingSystem';
import { assetUrl } from '../utils/yield';
import { fetchWithRetry, loadTextureResilient, loadTextureSyncPlaceholder } from '../utils/net';

/**
 * 100% Authentic Bolshoy Istok Landmark Layer (ZERO invented buildings!):
 *  - Every regular & civic building (ЦКД 119А, ТЦ «Исеть» 121А, Школа №5,
 *    Земская школа 1902 г., Кооперативная 4) renders from its EXACT real OSM
 *    polygon footprint inside WorldManager using real photographic PBR facades!
 *  - This builder adds ONLY:
 *    1. The 2 real churches on their exact OSM footprints (with real Poly Haven plaster/wood textures)
 *    2. Real monuments (Мемориал Воинам-землякам, памятник И. И. Бабушкину)
 *    3. Authentic Russian signboards & entrance canopies mounted on real OSM walls
 *    4. Park arch/fountain/benches, Старинный мост stone railings, and ЗЭТ railway crossing
 */
export class LandmarkBuilder {
  readonly group = new THREE.Group();
  readonly colliders: CANNON.Body[] = [];
  private readonly emissiveSignMats: THREE.MeshStandardMaterial[] = [];
  private readonly eveningOnlyMats: THREE.MeshStandardMaterial[] = [];
  private readonly festiveLightMats: THREE.MeshBasicMaterial[] = [];
  private readonly uplightMats: THREE.MeshBasicMaterial[] = [];
  private readonly festiveUniforms = { uEvening: { value: 0.0 }, uTime: { value: 0.0 } };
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
    this.festiveUniforms.uEvening.value = isEvening ? 1.0 : 0.0;
    for (const m of this.emissiveSignMats) {
      m.emissiveIntensity = isEvening ? 1.85 : 0.16;
    }
    for (const m of this.eveningOnlyMats) {
      m.emissiveIntensity = isEvening ? 2.2 : 0.0;
    }
    for (const m of this.festiveLightMats) {
      m.opacity = isEvening ? 0.96 : 0.25;
    }
    for (const m of this.uplightMats) {
      m.visible = isEvening;
      m.opacity = isEvening ? 0.34 : 0.0;
    }
  }

  update(timeSec: number): void {
    this.festiveUniforms.uTime.value = timeSec;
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
      emissiveIntensity: 0.16,
      roughness: 0.35,
    });
    this.emissiveSignMats.push(mat);
    return mat;
  }

  private addParkBench(parent: THREE.Group, x: number, y: number, z: number, rotY = 0): void {
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b4528, roughness: 0.88 });
    const iron = new THREE.MeshStandardMaterial({ color: 0x24282e, roughness: 0.5, metalness: 0.65 });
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

  private mergeGroupMeshesByMaterial(grp: THREE.Group): void {
    grp.updateMatrixWorld(true);
    const invRoot = grp.matrixWorld.clone().invert();
    const skipMats = new Set<THREE.Material>([
      ...this.beacons,
      ...this.festiveLightMats,
    ]);
    const buckets = new Map<THREE.Material, THREE.Mesh[]>();
    grp.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (
        !m.isMesh ||
        (obj as THREE.InstancedMesh).isInstancedMesh ||
        m.userData.noMerge ||
        Array.isArray(m.material) ||
        skipMats.has(m.material)
      ) {
        return;
      }
      let arr = buckets.get(m.material);
      if (!arr) { arr = []; buckets.set(m.material, arr); }
      arr.push(m);
    });

    const relMat = new THREE.Matrix4();
    for (const [mat, meshes] of buckets.entries()) {
      if (meshes.length < 2) continue;
      let anyCast = false;
      let anyRecv = false;
      const geos: THREE.BufferGeometry[] = [];
      for (const m of meshes) {
        if (m.castShadow) anyCast = true;
        if (m.receiveShadow) anyRecv = true;
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        relMat.multiplyMatrices(invRoot, m.matrixWorld);
        g.applyMatrix4(relMat);
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) {
          g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        }
        // Normalize attribute set so mergeGeometries never returns null
        for (const attr of Object.keys(g.attributes)) {
          if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
            g.deleteAttribute(attr);
          }
        }
        geos.push(g);
      }
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      for (const m of meshes) m.parent?.remove(m);
      const outMesh = new THREE.Mesh(merged, mat);
      outMesh.castShadow = anyCast;
      outMesh.receiveShadow = anyRecv;
      grp.add(outMesh);
    }
  }

  async buildAll(manifest: WorldManifest): Promise<void> {
    this.buildMainSquareMonumentsAndSigns(manifest);
    await this.buildChurchComplex(manifest);
    this.buildBabushkinaAndZemSign(manifest);
    this.buildKooperativnayaSigns(manifest);
    await this.buildParkBridgeAndZet(manifest);
  }

  /** 1. Real monuments & signboards mounted cleanly on EXACT OSM center buildings */
  private buildMainSquareMonumentsAndSigns(manifest: WorldManifest): void {
    const sq = manifest.landmarks.find((l) => l.id === 'square');
    const ckd = sq?.detail?.ckd ?? { x: -65.3, z: 7.1, ang: 0.049 };
    const mem = sq?.detail?.memorial ?? { x: 29.4, z: -21.7 };
    const tc = sq?.detail?.tcIset ?? { x: -121.4, z: -27.5, ang: 0.49 };
    const sch5 = sq?.detail?.school5 ?? { x: 140.6, z: -4.8 };

    // A) ЦКД signboard & entrance canopy mounted directly on real OSM building 135308704
    const cy = this.terrain.heightmap.getHeight(ckd.x, ckd.z);
    const cSignG = new THREE.Group();
    cSignG.position.set(ckd.x, cy, ckd.z);
    cSignG.rotation.y = -(ckd.ang ?? 0.049);
    const signCkd = new THREE.Mesh(
      new THREE.BoxGeometry(8.6, 1.25, 0.22),
      this.makeSignMat(['ЦЕНТР КУЛЬТУРЫ И ДОСУГА', 'УЛИЦА ЛЕНИНА, 119А'])
    );
    signCkd.position.set(0, 4.35, -6.7);
    signCkd.rotation.y = Math.PI;
    cSignG.add(signCkd);
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(7.5, 0.28, 2.2), new THREE.MeshStandardMaterial({ color: 0x3b444f, roughness: 0.72, metalness: 0.25 }));
    canopy.position.set(0, 3.35, -7.6);
    cSignG.add(canopy);
    // Grounded ЦКД concrete entrance steps, 4-column white neoclassical portico, entablature & triangular pediment!
    const ckdStepMat = new THREE.MeshStandardMaterial({ color: 0x6e747c, roughness: 0.90 });
    const ckdColMat = new THREE.MeshStandardMaterial({ color: 0x454d58, roughness: 0.56, metalness: 0.35 });
    const ckdWhiteMat = new THREE.MeshStandardMaterial({ color: 0xebe8e0, roughness: 0.72, metalness: 0.04 });
    const ckdSnowMat = this.terrain.roadMats.snowBank;
    const ckdSteps = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.34, 2.5), ckdStepMat);
    ckdSteps.position.set(0, 0.17, -7.75); ckdSteps.receiveShadow = true; cSignG.add(ckdSteps);
    for (const cxOff of [-3.9, -1.35, 1.35, 3.9]) {
      const pBase = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.32, 0.56), ckdWhiteMat);
      pBase.position.set(cxOff, 0.50, -8.55); cSignG.add(pBase);
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.23, 3.15, 12), ckdWhiteMat);
      col.position.set(cxOff, 2.22, -8.55); col.castShadow = true; cSignG.add(col);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.22, 0.58), ckdWhiteMat);
      cap.position.set(cxOff, 3.88, -8.55); cSignG.add(cap);
    }
    // White classical frieze entablature beam spanning portico (sits cleanly behind sign at y=4.35)
    const entab = new THREE.Mesh(new THREE.BoxGeometry(9.0, 0.56, 0.72), ckdWhiteMat);
    entab.position.set(0, 4.28, -8.55); entab.castShadow = true; cSignG.add(entab);
    // 3D triangular neoclassical pediment (фронтон) rising cleanly above ЦКД sign!
    const pedShape = new THREE.Shape();
    pedShape.moveTo(-4.65, 0);
    pedShape.lineTo(4.65, 0);
    pedShape.lineTo(0, 1.65);
    pedShape.closePath();
    const pedGeo = new THREE.ExtrudeGeometry(pedShape, { depth: 0.45, bevelEnabled: false });
    const pedMesh = new THREE.Mesh(pedGeo, ckdWhiteMat);
    pedMesh.position.set(0, 4.56, -8.78); pedMesh.castShadow = true; cSignG.add(pedMesh);
    // Raking cornice & crisp snow cap along both pediment slopes
    const rLen = Math.hypot(4.85, 1.72);
    const rAng = Math.atan2(1.72, 4.85);
    for (const s of [-1, 1]) {
      const rBeam = new THREE.Mesh(new THREE.BoxGeometry(rLen, 0.20, 0.72), ckdWhiteMat);
      rBeam.position.set(s * 2.38, 5.42, -8.55);
      rBeam.rotation.z = -s * rAng;
      cSignG.add(rBeam);
      const rSnow = new THREE.Mesh(new THREE.BoxGeometry(rLen, 0.12, 0.66), ckdSnowMat);
      rSnow.position.set(s * 2.38, 5.56, -8.55);
      rSnow.rotation.z = -s * rAng;
      cSignG.add(rSnow);
    }
    // Dark-iron handrails flanking steps
    for (const cxOff of [-4.15, 4.15]) {
      const rPost1 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.95, 6), ckdColMat);
      rPost1.position.set(cxOff, 0.80, -6.75); cSignG.add(rPost1);
      const rPost2 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.95, 6), ckdColMat);
      rPost2.position.set(cxOff, 0.72, -8.55); cSignG.add(rPost2);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 1.88), ckdColMat);
      rail.position.set(cxOff, 1.24, -7.65); rail.rotation.x = 0.05; cSignG.add(rail);
    }
    // Warm porch lanterns beneath ЦКД entrance canopy
    for (const lx of [-2.8, 2.8]) {
      const pLamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), this.lighting.getLampGlobeMaterial());
      pLamp.position.set(lx, 3.16, -7.85);
      cSignG.add(pLamp);
    }
    this.mergeGroupMeshesByMaterial(cSignG);
    this.group.add(cSignG);

    // B) Мемориал Воинам-землякам (exact OSM node/13442495388)
    const my = this.terrain.heightmap.getHeight(mem.x, mem.z);
    const mg = new THREE.Group();
    mg.position.set(mem.x, my, mem.z);
    const pad = new THREE.Mesh(new THREE.BoxGeometry(18, 0.06, 16), this.terrain.roadMats.plaza);
    pad.position.y = 0.015;
    pad.receiveShadow = true;
    mg.add(pad);

    const granite = new THREE.MeshStandardMaterial({ color: 0x4b4f56, roughness: 0.62, metalness: 0.18 });
    for (const [cx, cz, cw, cd] of [[0, -8.0, 18.2, 0.24], [0, 8.0, 18.2, 0.24], [-9.0, 0, 0.24, 16.0], [9.0, 0, 0.24, 16.0]]) {
      const curbY = this.terrain.heightmap.getHeight(mem.x + cx, mem.z + cz) - my - 0.09;
      const curb = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.26, cd), granite);
      curb.position.set(cx, curbY + 0.13, cz); curb.receiveShadow = true; mg.add(curb);
    }
    const obTex = loadTextureSyncPlaceholder('textures/pbr/plastered_wall_02_diff.webp', { srgb: true, repeat: [2, 5], fallbackHex: '#b8c0c8' });
    const stone = new THREE.MeshStandardMaterial({ color: 0xc2c8d0, map: obTex, roughness: 0.76 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xdfad46, roughness: 0.28, metalness: 0.88 });
    const s1 = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.5, 7.2), granite);
    s1.position.y = 0.28; s1.castShadow = true; s1.receiveShadow = true; mg.add(s1);
    const s1Mold = new THREE.Mesh(new THREE.BoxGeometry(4.85, 0.14, 4.85), granite);
    s1Mold.position.y = 0.56; mg.add(s1Mold);
    const s2 = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.74, 4.4), stone);
    s2.position.y = 0.88; s2.castShadow = true; mg.add(s2);
    const ob = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.98, 7.8, 4), stone);
    ob.rotation.y = Math.PI * 0.25; ob.position.y = 5.1; ob.castShadow = true; mg.add(ob);
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), gold);
    star.position.y = 9.45; mg.add(star);
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.85, 0.34, 6), granite);
    bowl.position.set(0, 0.6, 2.35); mg.add(bowl);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.62, 8), new THREE.MeshBasicMaterial({ color: 0xff8c2a }));
    flame.position.set(0, 1.02, 2.35); mg.add(flame);
    // Warm additive glow halo above eternal flame
    const flC = document.createElement('canvas'); flC.width = 64; flC.height = 64;
    const flCtx = flC.getContext('2d')!;
    const flG = flCtx.createRadialGradient(32, 32, 2, 32, 32, 30);
    flG.addColorStop(0.0, 'rgba(255,180,72,0.85)');
    flG.addColorStop(0.45, 'rgba(255,112,24,0.34)');
    flG.addColorStop(1.0, 'rgba(255,80,10,0.0)');
    flCtx.fillStyle = flG; flCtx.fillRect(0, 0, 64, 64);
    const flSprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(flC),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    flSprite.position.set(0, 1.18, 2.35);
    flSprite.scale.set(1.8, 1.8, 1.0);
    mg.add(flSprite);
    const plaque = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 1.0, 0.14),
      this.makeSignMat(['ВОИНАМ-ЗЕМЛЯКАМ', '1941 — 1945'], '#272b32', '#f2d9a0', '#c89b44', 256, 128)
    );
    plaque.position.set(0, 2.25, 1.08);
    mg.add(plaque);
    this.addParkBench(mg, -6.4, 0.12, 0, 0);
    this.addParkBench(mg, 6.4, 0.12, 0, Math.PI);
    this.mergeGroupMeshesByMaterial(mg);
    this.group.add(mg);
    this.addBoxCollider(mem.x, my, mem.z, 3.2, 2.0, 3.2);

    // Iconic Russian Main Square festive winter spruce (Новогодняя ёлка) using photorealistic snow-laden spruce cards!
    const treeX = 11.5;
    const treeZ = -19.5;
    const treeY = this.terrain.heightmap.getHeight(treeX, treeZ);
    const tg = new THREE.Group();
    tg.position.set(treeX, treeY, treeZ);
    const spruceCardTex = loadTextureSyncPlaceholder('textures/winter/spruce_card.webp', {
      srgb: true,
      fallbackHex: '#3c5244',
    });
    const photoSpruceMat = new THREE.MeshStandardMaterial({
      map: spruceCardTex,
      alphaTest: 0.3,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.02,
    });
    const sprucePlaneGeo = new THREE.PlaneGeometry(9.6, 12.2);
    sprucePlaneGeo.translate(0, 5.8, 0);
    for (let k = 0; k < 4; k++) {
      const plane = new THREE.Mesh(sprucePlaneGeo, photoSpruceMat);
      plane.rotation.y = (k / 4) * Math.PI;
      plane.castShadow = true;
      tg.add(plane);
    }
    const topper = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.45, 0),
      new THREE.MeshStandardMaterial({ color: 0xffd24c, emissive: 0xffaa22, emissiveIntensity: 1.8, metalness: 0.8 })
    );
    topper.position.y = 11.5; tg.add(topper);

    // Sparkling spiral fairy lights wrapping the Main Square tree!
    const bulbPos: number[] = [];
    const bulbPhase: number[] = [];
    for (let i = 0; i < 110; i++) {
      const t = i / 109;
      const ang = t * Math.PI * 16;
      const y = 1.4 + t * 9.0;
      const rad = (1.0 - t * 0.86) * 4.2 + 0.14;
      bulbPos.push(Math.cos(ang) * rad, y, Math.sin(ang) * rad);
      bulbPhase.push(i * 0.91);
    }
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute('position', new THREE.Float32BufferAttribute(bulbPos, 3));
    bGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(bulbPhase, 1));
    tg.add(new THREE.Points(
      bGeo,
      new THREE.ShaderMaterial({
        uniforms: this.festiveUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          attribute float aPhase;
          uniform float uEvening;
          uniform float uTime;
          varying float vP;
          varying float vTw;
          void main() {
            vP = aPhase;
            vTw = 0.72 + 0.28 * sin(uTime * 3.1 + aPhase);
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(mix(3.0, 18.0, uEvening) * (20.0 / max(2.0, -mv.z)), 2.0, 22.0);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          uniform float uEvening;
          varying float vP;
          varying float vTw;
          void main() {
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c) * 2.0;
            if (d >= 1.0) discard;
            float g = pow(1.0 - d, 2.0) * vTw;
            vec3 col = fract(vP * 0.43) < 0.62 ? vec3(1.0, 0.82, 0.36) : (fract(vP * 0.43) < 0.84 ? vec3(0.55, 0.82, 1.0) : vec3(1.0, 0.35, 0.25));
            float a = g * mix(0.28, 0.98, uEvening);
            gl_FragColor = vec4(col * 1.4, a);
          }
        `,
      })
    ));
    this.group.add(tg);
    this.addBoxCollider(treeX, treeY, treeZ, 1.6, 4.0, 1.6);

    // C) ТЦ «Исеть» signboard + modern cantilevered entrance canopy & glazed vestibule frame on OSM building 135570191
    const ty = this.terrain.heightmap.getHeight(tc.x, tc.z);
    const tSignG = new THREE.Group();
    tSignG.position.set(tc.x, ty, tc.z);
    tSignG.rotation.y = -(tc.ang ?? 0.49);
    const isetSign = new THREE.Mesh(
      new THREE.BoxGeometry(9.6, 1.25, 0.22),
      this.makeSignMat(['ТЦ «ИСЕТЬ»', 'ПРОДУКТЫ · OZON · ПИВ&КО'], '#153a5a', '#ffffff', '#63c2f5', 512, 128)
    );
    isetSign.position.set(0, 3.25, -6.6);
    isetSign.rotation.y = Math.PI;
    tSignG.add(isetSign);
    const tcFrameMat = new THREE.MeshStandardMaterial({ color: 0x2a3440, roughness: 0.48, metalness: 0.55 });
    const tcGlassMat = new THREE.MeshStandardMaterial({ color: 0x162434, roughness: 0.14, metalness: 0.50 });
    const tcCanopy = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.20, 1.95), tcFrameMat);
    tcCanopy.position.set(0, 2.58, -7.50); tcCanopy.castShadow = true; tSignG.add(tcCanopy);
    const tcSnow = new THREE.Mesh(new THREE.BoxGeometry(8.7, 0.10, 1.82), this.terrain.roadMats.snowBank);
    tcSnow.position.set(0, 2.72, -7.48); tSignG.add(tcSnow);
    const tcStep = new THREE.Mesh(new THREE.BoxGeometry(8.4, 0.26, 1.80), new THREE.MeshStandardMaterial({ color: 0x6a7078, roughness: 0.9 }));
    tcStep.position.set(0, 0.13, -7.42); tcStep.receiveShadow = true; tSignG.add(tcStep);
    const tcVest = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.28, 0.90), tcGlassMat);
    tcVest.position.set(0, 1.38, -6.95); tSignG.add(tcVest);
    for (const vx of [-2.22, -0.74, 0.74, 2.22]) {
      const mBar = new THREE.Mesh(new THREE.BoxGeometry(0.10, 2.34, 0.96), tcFrameMat);
      mBar.position.set(vx, 1.38, -6.95); tSignG.add(mBar);
    }
    this.mergeGroupMeshesByMaterial(tSignG);
    this.group.add(tSignG);

    // D) Школа №5 banner mounted on real OSM building 135308926
    const sy5 = this.terrain.heightmap.getHeight(sch5.x, sch5.z);
    const sSign = new THREE.Mesh(
      new THREE.BoxGeometry(8.5, 1.35, 0.22),
      this.makeSignMat(['МАОО СОШ №5', 'УЛИЦА ЛЕНИНА, 115'], '#1b3e58', '#ffffff', '#f0bf52', 512, 128)
    );
    sSign.position.set(sch5.x, sy5 + 4.4, sch5.z - 19.8);
    sSign.rotation.y = Math.PI;
    this.group.add(sSign);

    // E) Authentic Russian blue-and-white enameled street/house-number plaques flush on hero OSM center buildings!
    const addAddressPlaque = (text: string, x: number, yOff: number, z: number, rotY: number) => {
      const py = this.terrain.heightmap.getHeight(x, z);
      const pm = new THREE.Mesh(
        new THREE.BoxGeometry(1.18, 0.42, 0.08),
        this.makeSignMat([text], '#10488c', '#ffffff', '#ffffff', 256, 96)
      );
      pm.position.set(x, py + yOff, z);
      pm.rotation.y = rotY;
      this.group.add(pm);
    };
    addAddressPlaque('ул. Ленина, 142', -29.5, 2.35, -56.45, 0);
    addAddressPlaque('ул. Ленина, 119', -0.3, 3.4, -7.75, Math.PI);
    addAddressPlaque('ул. Ленина, 117', 54.3, 3.85, -12.95, Math.PI);

    // F) Central Main Square streetscape life: paired wooden benches + cast-iron trash bins + backlit notice kiosk!
    const binMat = new THREE.MeshStandardMaterial({ color: 0x262d34, roughness: 0.62, metalness: 0.55 });
    const binGeo = new THREE.CylinderGeometry(0.18, 0.15, 0.56, 8);
    for (const [bx, bz, rot] of [[-12, -28.5, Math.PI * 0.5], [18, -28.5, Math.PI * 0.5], [38, -28.5, Math.PI * 0.5]] as Array<[number, number, number]>) {
      const by = this.terrain.heightmap.getHeight(bx, bz);
      this.addParkBench(this.group, bx, by, bz, rot);
      const bin = new THREE.Mesh(binGeo, binMat);
      bin.position.set(bx + 1.55, by + 0.28, bz);
      this.group.add(bin);
    }

    // Authentic Russian glass/steel village notice board / afisha kiosk (double-sided facing driver & street!)
    const kx = -8.5, kz = -24.5;
    const ky = this.terrain.heightmap.getHeight(kx, kz);
    const kg = new THREE.Group();
    kg.position.set(kx, ky, kz);
    kg.rotation.y = -Math.PI * 0.36;
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x2d353e, roughness: 0.52, metalness: 0.58 });
    for (const px of [-1.2, 1.2]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.35, 0.12), frameMat);
      post.position.set(px, 1.18, 0); post.castShadow = true; kg.add(post);
    }
    const boardFrame = new THREE.Mesh(new THREE.BoxGeometry(2.34, 1.40, 0.14), frameMat);
    boardFrame.position.set(0, 1.48, 0); boardFrame.castShadow = true; kg.add(boardFrame);
    // Crisp 512x256 Russian bulletin board with 3 miniature winter posters!
    const afC = document.createElement('canvas'); afC.width = 512; afC.height = 256;
    const afCtx = afC.getContext('2d')!;
    afCtx.fillStyle = '#e8edf2'; afCtx.fillRect(0, 0, 512, 256);
    afCtx.fillStyle = '#1b3f66'; afCtx.fillRect(0, 0, 512, 46);
    afCtx.fillStyle = '#f5d47a'; afCtx.font = 'bold 26px system-ui, sans-serif';
    afCtx.textAlign = 'center'; afCtx.fillText('БОЛЬШОЙ ИСТОК · АФИША', 256, 32);
    // Poster 1: New Year concert at ЦКД
    afCtx.fillStyle = '#8b1e24'; afCtx.fillRect(18, 62, 146, 174);
    afCtx.strokeStyle = '#f2cc6a'; afCtx.lineWidth = 4; afCtx.strokeRect(24, 68, 134, 162);
    afCtx.fillStyle = '#ffe59c'; afCtx.font = 'bold 20px system-ui, sans-serif';
    afCtx.fillText('ЁЛКА В ЦКД', 91, 108); afCtx.font = 'bold 16px system-ui, sans-serif';
    afCtx.fillStyle = '#fff'; afCtx.fillText('КОНЦЕРТ', 91, 142); afCtx.fillText('31 ДЕКАБРЯ', 91, 172); afCtx.fillText('18:00', 91, 202);
    // Poster 2: Winter skating rink
    afCtx.fillStyle = '#235c8f'; afCtx.fillRect(183, 62, 146, 174);
    afCtx.strokeStyle = '#b4dcf7'; afCtx.lineWidth = 3; afCtx.strokeRect(189, 68, 134, 162);
    afCtx.fillStyle = '#ffffff'; afCtx.font = 'bold 20px system-ui, sans-serif';
    afCtx.fillText('КАТОК', 256, 112); afCtx.font = '15px system-ui, sans-serif';
    afCtx.fillStyle = '#d9efff'; afCtx.fillText('ЕЖЕДНЕВНО', 256, 148); afCtx.fillText('10:00 – 21:00', 256, 176); afCtx.fillText('ВХОД СВОБОДНЫЙ', 256, 206);
    // Poster 3: Municipal notice
    afCtx.fillStyle = '#2d5a42'; afCtx.fillRect(348, 62, 146, 174);
    afCtx.fillStyle = '#f7f8f5'; afCtx.fillRect(356, 74, 130, 150);
    afCtx.fillStyle = '#1f4431'; afCtx.font = 'bold 15px system-ui, sans-serif';
    afCtx.fillText('ОБЪЯВЛЕНИЕ', 421, 104);
    afCtx.fillStyle = '#40484e';
    for (let ly = 124; ly <= 196; ly += 16) afCtx.fillRect(370, ly, 102 - ((ly * 7) % 24), 6);
    // Subtle corner pins & diagonal glass reflection sheen
    for (const [pxp, pyp] of [[24, 68], [156, 68], [189, 68], [321, 68], [360, 78], [482, 78]]) {
      afCtx.fillStyle = '#d93829'; afCtx.beginPath(); afCtx.arc(pxp, pyp, 4, 0, Math.PI * 2); afCtx.fill();
    }
    const afGl = afCtx.createLinearGradient(0, 0, 512, 256);
    afGl.addColorStop(0.0, 'rgba(255,255,255,0.16)'); afGl.addColorStop(0.45, 'rgba(255,255,255,0.0)'); afGl.addColorStop(1.0, 'rgba(255,255,255,0.08)');
    afCtx.fillStyle = afGl; afCtx.fillRect(0, 46, 512, 210);
    const afTex = new THREE.CanvasTexture(afC); afTex.colorSpace = THREE.SRGBColorSpace;
    const afishaMat = new THREE.MeshStandardMaterial({ map: afTex, roughness: 0.35, metalness: 0.1 });
    const posterF = new THREE.Mesh(new THREE.PlaneGeometry(2.22, 1.28), afishaMat);
    posterF.position.set(0, 1.48, 0.08); kg.add(posterF);
    const posterB = new THREE.Mesh(new THREE.PlaneGeometry(2.22, 1.28), afishaMat);
    posterB.position.set(0, 1.48, -0.08); posterB.rotation.y = Math.PI; kg.add(posterB);
    const kRoof = new THREE.Mesh(new THREE.BoxGeometry(2.75, 0.12, 0.65), frameMat);
    kRoof.position.set(0, 2.38, 0); kg.add(kRoof);
    const kSnow = new THREE.Mesh(new THREE.BoxGeometry(2.68, 0.08, 0.58), this.terrain.roadMats.snowBank);
    kSnow.position.set(0, 2.47, 0); kg.add(kSnow);
    this.mergeGroupMeshesByMaterial(kg);
    this.group.add(kg);

    // Hero 3D entrance doorway on ул. Ленина, 119 (135570045) facing Main Square!
    const y119 = this.terrain.heightmap.getHeight(-0.3, -8.2);
    const doorG = new THREE.Group();
    doorG.position.set(-0.3, y119, -8.2);
    const dStep = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.28, 1.1), new THREE.MeshStandardMaterial({ color: 0x6c7278, roughness: 0.9 }));
    dStep.position.set(0, 0.14, -0.5); doorG.add(dStep);
    const dFrame = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.45, 0.18), frameMat);
    dFrame.position.set(0, 1.45, -0.04); doorG.add(dFrame);
    const dTransom = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.45, 0.10), this.lighting.getLampGlobeMaterial());
    dTransom.position.set(0, 2.4, -0.10); doorG.add(dTransom);
    const dCanopy = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.14, 1.25), frameMat);
    dCanopy.position.set(0, 2.86, -0.6); doorG.add(dCanopy);
    this.mergeGroupMeshesByMaterial(doorG);
    this.group.add(doorG);

    // Soft vertical warm-gold architectural evening facade uplight washes («Зимний Курск» signature glow!)
    const upC = document.createElement('canvas');
    upC.width = 64; upC.height = 128;
    const upCtx = upC.getContext('2d')!;
    const upG = upCtx.createLinearGradient(0, 128, 0, 0);
    upG.addColorStop(0.0, 'rgba(255,190,96,0.92)');
    upG.addColorStop(0.42, 'rgba(255,176,84,0.34)');
    upG.addColorStop(1.0, 'rgba(255,160,64,0.0)');
    upCtx.fillStyle = upG;
    upCtx.fillRect(0, 0, 64, 128);
    const upTex = new THREE.CanvasTexture(upC);
    const upMat = new THREE.MeshBasicMaterial({
      map: upTex,
      transparent: true,
      opacity: 0.0,
      visible: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.uplightMats.push(upMat);
    const addUplight = (x: number, y: number, z: number, w: number, h: number, rotY: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), upMat);
      m.position.set(x, y, z);
      m.rotation.y = rotY;
      this.group.add(m);
    };
    const y117u = this.terrain.heightmap.getHeight(54.3, -13.05);
    addUplight(54.3, y117u + 3.0, -13.05, 16, 5.6, Math.PI);
    addUplight(-0.3, y119 + 3.0, -8.28, 18, 5.6, Math.PI);
    addUplight(ckd.x, cy + 3.1, ckd.z - 6.85, 22, 5.8, Math.PI - (ckd.ang ?? 0.049));
    addUplight(mem.x, my + 3.8, mem.z - 1.15, 3.6, 6.8, Math.PI);

    // 3 frosted sidewalk birch accents with dark-iron tree guards framing open right-side plaza!
    const birchTex = loadTextureSyncPlaceholder('textures/winter/birch_card.webp', { srgb: true, fallbackHex: '#dfe7f0' });
    const bCrownMat = new THREE.MeshStandardMaterial({ map: birchTex, alphaTest: 0.34, side: THREE.DoubleSide, roughness: 0.9 });
    const bTrunkMat = new THREE.MeshStandardMaterial({ color: 0xe6e8ec, roughness: 0.85 });
    const guardMat = new THREE.MeshStandardMaterial({ color: 0x262c32, roughness: 0.6, metalness: 0.6 });
    const bCrownGeo = new THREE.PlaneGeometry(4.2, 5.2);
    bCrownGeo.translate(0, 4.9, 0);
    for (const [tx, tz, sc] of [[-18, -20, 0.92], [-10, -14, 1.05], [-34, -18, 0.86]] as Array<[number, number, number]>) {
      const ty = this.terrain.heightmap.getHeight(tx, tz);
      const btg = new THREE.Group();
      btg.position.set(tx, ty, tz);
      btg.scale.setScalar(sc);
      const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 4.0, 6), bTrunkMat);
      tr.position.y = 2.0; tr.castShadow = true; btg.add(tr);
      for (let k = 0; k < 3; k++) {
        const cr = new THREE.Mesh(bCrownGeo, bCrownMat);
        cr.rotation.y = (k / 3) * Math.PI;
        btg.add(cr);
      }
      const guard = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.56, 0.88), guardMat);
      guard.position.y = 0.28; btg.add(guard);
      this.group.add(btg);
    }

    // Lived-in Ural winter foreground details (desktop): natural low snow-laden rowan bushes with crimson berries,
    // municipal street-lighting cabinet, sculpted plowed snowdrifts & trampled izba footpath!
    if (window.innerWidth >= 768) {
      const twigMat = new THREE.MeshStandardMaterial({ color: 0x3b302a, roughness: 0.94 });
      const berryMat = new THREE.MeshStandardMaterial({ color: 0xa82026, roughness: 0.52, metalness: 0.04 });
      const capSnowMat = this.terrain.roadMats.snowBank;
      const berryGeo = new THREE.DodecahedronGeometry(0.055, 0);
      const twigGeo = new THREE.CylinderGeometry(0.012, 0.024, 0.95, 5);
      const puffGeo = new THREE.DodecahedronGeometry(0.26, 1);
      for (const [rx, rz, sc] of [[-12.2, -23.5, 0.95], [-4.8, -22.2, 0.85], [3.5, -24.0, 0.90]] as Array<[number, number, number]>) {
        const ry = this.terrain.heightmap.getHeight(rx, rz);
        const rg = new THREE.Group();
        rg.position.set(rx, ry, rz);
        rg.scale.setScalar(sc);
        // Compact low mounded base hugging the snowdrift (never stark floating V-sticks!)
        const core = new THREE.Mesh(puffGeo, capSnowMat);
        core.scale.set(2.4, 0.95, 2.2);
        core.position.set(0, 0.20, 0);
        rg.add(core);
        for (let b = 0; b < 9; b++) {
          const ang = (b / 9) * Math.PI * 2 + (b % 2) * 0.22;
          const rOff = 0.14 + (b % 3) * 0.14;
          const tilt = 0.28 + (b % 3) * 0.18;
          const st = new THREE.Mesh(twigGeo, twigMat);
          st.position.set(Math.cos(ang) * rOff, 0.42 + (b % 2) * 0.08, Math.sin(ang) * rOff);
          st.rotation.set(Math.sin(ang) * tilt, ang, -Math.cos(ang) * tilt);
          rg.add(st);
          if (b % 2 === 0) {
            const pf = new THREE.Mesh(puffGeo, capSnowMat);
            pf.scale.set(0.95 + (b % 3) * 0.18, 0.52, 0.88);
            pf.position.set(Math.cos(ang) * (rOff + 0.16), 0.72 + (b % 3) * 0.12, Math.sin(ang) * (rOff + 0.16));
            rg.add(pf);
          }
          // Subtle natural crimson rowan berry clusters tucked amid dark twigs
          if (b % 2 === 1) {
            const br = new THREE.Mesh(berryGeo, berryMat);
            br.position.set(Math.cos(ang) * (rOff + 0.18), 0.68 + (b % 3) * 0.10, Math.sin(ang) * (rOff + 0.18));
            rg.add(br);
          }
        }
        this.group.add(rg);
      }

      // Authentic Russian municipal street-lighting electrical cabinet (Щит освещения)
      const ex = 5.5, ez = -26.5;
      const ey = this.terrain.heightmap.getHeight(ex, ez);
      const cabG = new THREE.Group();
      cabG.position.set(ex, ey, ez);
      cabG.rotation.y = Math.PI * 0.08;
      const cabBody = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.38, 0.48), new THREE.MeshStandardMaterial({ color: 0x626b74, roughness: 0.65, metalness: 0.38 }));
      cabBody.position.y = 0.69; cabBody.castShadow = true; cabG.add(cabBody);
      const cabPlinth = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.22, 0.54), new THREE.MeshStandardMaterial({ color: 0x454a50, roughness: 0.9 }));
      cabPlinth.position.y = 0.11; cabG.add(cabPlinth);
      const hazard = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), this.makeSignMat(['⚡'], '#f2c12e', '#1c1c1c', '#1c1c1c', 64, 64));
      hazard.position.set(0, 0.96, -0.245); hazard.rotation.y = Math.PI; cabG.add(hazard);
      const cabSnow = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.09, 0.50), capSnowMat);
      cabSnow.position.y = 1.42; cabG.add(cabSnow);
      this.group.add(cabG);

      // Subtle sculpted plowed snowdrifts near kiosk, Memorial flank & left wooden izba yard
      const driftGeo = new THREE.SphereGeometry(1.0, 10, 7);
      for (const [dx, dz, sx, sy, sz, rot] of [
        [-10.6, -24.8, 2.2, 0.46, 1.4, 0.3],
        [4.2, -16.5, 2.8, 0.52, 1.6, -0.2],
        [-28.2, -49.5, 3.1, 0.58, 1.8, 0.15],
      ] as Array<[number, number, number, number, number, number]>) {
        const dy = this.terrain.heightmap.getHeight(dx, dz);
        const dr = new THREE.Mesh(driftGeo, capSnowMat);
        dr.position.set(dx, dy + sy * 0.18, dz);
        dr.scale.set(sx, sy, sz);
        dr.rotation.y = rot;
        dr.receiveShadow = true;
        this.group.add(dr);
      }

      // Soft trampled snow footpath connecting foreground wooden izba (ул. Ленина, 142) to street sidewalk
      const fpMat = new THREE.MeshStandardMaterial({ color: 0xbac6d4, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
      for (let s = 0; s < 5; s++) {
        const fx = -29.5 + s * 0.35;
        const fz = -55.2 + s * 2.15;
        const fy = this.terrain.heightmap.getHeight(fx, fz);
        const fp = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.04, 2.35), fpMat);
        fp.position.set(fx, fy + 0.025, fz);
        fp.rotation.y = 0.16;
        fp.receiveShadow = true;
        this.group.add(fp);
      }
    }

    // Authentic village shop sign + sloped dark-green metal awning & posts on real OSM wall of ул. Ленина, 117 (135308756)
    const y117 = this.terrain.heightmap.getHeight(54.3, -12.98);
    const shop117G = new THREE.Group();
    shop117G.position.set(54.3, y117, -12.98);
    const shop117 = new THREE.Mesh(
      new THREE.BoxGeometry(5.6, 0.85, 0.16),
      this.makeSignMat(['ПРОДУКТЫ · ХОЗТОВАРЫ'], '#214a3c', '#f8f2e2', '#e0ba68', 512, 96)
    );
    shop117.position.set(0, 3.05, 0);
    shop117.rotation.y = Math.PI;
    shop117G.add(shop117);
    const awn117Mat = new THREE.MeshStandardMaterial({ color: 0x204736, roughness: 0.56, metalness: 0.32 });
    const post117Mat = new THREE.MeshStandardMaterial({ color: 0x242a30, roughness: 0.54, metalness: 0.62 });
    const awn117 = new THREE.Mesh(new THREE.BoxGeometry(5.9, 0.12, 1.45), awn117Mat);
    awn117.position.set(0, 2.46, -0.72); awn117.rotation.x = 0.22; awn117.castShadow = true; shop117G.add(awn117);
    const awn117Snow = new THREE.Mesh(new THREE.BoxGeometry(5.82, 0.08, 1.36), this.terrain.roadMats.snowBank);
    awn117Snow.position.set(0, 2.55, -0.72); awn117Snow.rotation.x = 0.22; shop117G.add(awn117Snow);
    const step117 = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.26, 1.30), new THREE.MeshStandardMaterial({ color: 0x6e747c, roughness: 0.9 }));
    step117.position.set(0, 0.13, -0.66); step117.receiveShadow = true; shop117G.add(step117);
    for (const px of [-2.68, 2.68]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 2.12, 8), post117Mat);
      p.position.set(px, 1.30, -1.22); shop117G.add(p);
    }
    for (const sx of [-2.5, 2.5]) {
      const sLamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), this.lighting.getLampGlobeMaterial());
      sLamp.position.set(sx, 2.30, -0.45);
      shop117G.add(sLamp);
    }
    this.mergeGroupMeshesByMaterial(shop117G);
    this.group.add(shop117G);

    // Festive golden evening roof-eave curtain fairy lights (световая бахрома) on ЦКД & ул. Ленина, 117!
    const eavePos: number[] = [];
    const eavePhase: number[] = [];
    let eIdx = 0;
    const addEaveStrand = (x0: number, z0: number, x1: number, z1: number, yTop: number, n: number) => {
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const px = x0 + (x1 - x0) * t;
        const pz = z0 + (z1 - z0) * t;
        const drop = (i % 3 === 0 ? 0.55 : i % 3 === 1 ? 0.25 : 0.90);
        eavePos.push(px, yTop - drop, pz);
        eavePhase.push(eIdx * 0.71);
        eIdx++;
      }
    };
    const ckdTopY = cy + 6.45;
    addEaveStrand(ckd.x - 13.5, ckd.z - 7.05, ckd.x + 13.5, ckd.z - 7.05, ckdTopY, 30);
    addEaveStrand(44.4, -13.45, 64.6, -12.55, y117 + 6.35, 22);
    const eGeo = new THREE.BufferGeometry();
    eGeo.setAttribute('position', new THREE.Float32BufferAttribute(eavePos, 3));
    eGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(eavePhase, 1));
    this.group.add(new THREE.Points(
      eGeo,
      new THREE.ShaderMaterial({
        uniforms: this.festiveUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          attribute float aPhase;
          uniform float uEvening;
          uniform float uTime;
          varying float vTw;
          void main() {
            vTw = 0.78 + 0.22 * sin(uTime * 2.4 + aPhase * 2.3);
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(mix(0.0, 10.5, uEvening) * (24.0 / max(3.0, -mv.z)), 0.0, 12.0);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          uniform float uEvening;
          varying float vTw;
          void main() {
            if (uEvening < 0.02) discard;
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c) * 2.0;
            if (d >= 1.0) discard;
            float g = pow(1.0 - d, 2.2) * vTw;
            gl_FragColor = vec4(vec3(1.0, 0.84, 0.48) * 1.4, g * uEvening * 0.92);
          }
        `,
      })
    ));
  }

  /** 2. The 2 REAL churches on their exact OSM footprints using real Poly Haven plaster & wood PBR textures! */
  private async buildChurchComplex(manifest: WorldManifest): Promise<void> {
    const ch = manifest.landmarks.find((l) => l.id === 'church');
    if (!ch) return;
    const main = ch.detail?.main ?? { x: 6.2, z: 152.2 };
    const gy = this.terrain.heightmap.getHeight(main.x, main.z);

    const loadPbr = (path: string, srgb: boolean): Promise<THREE.Texture> =>
      loadTextureResilient(path, {
        srgb,
        repeat: [2, 2],
        fallbackHex: srgb ? '#e8e2d8' : '#8080ff',
      });

    const [plasterDiff, plasterNor, woodDiff, woodNor] = await Promise.all([
      loadPbr('textures/pbr/plastered_wall_02_diff.webp', true),
      loadPbr('textures/pbr/plastered_wall_02_nor.webp', false),
      loadPbr('textures/pbr/brown_planks_03_diff.webp', true),
      loadPbr('textures/pbr/brown_planks_03_nor.webp', false),
    ]);

    const g = new THREE.Group();
    g.position.set(main.x, gy - 0.5, main.z);

    const whiteSolid = new THREE.MeshStandardMaterial({
      color: 0xf4f1ea,
      map: plasterDiff,
      normalMap: plasterNor,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.84,
    });
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x6b6f75, roughness: 0.88 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x2a5444, roughness: 0.52, metalness: 0.28 });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xf4c44e,
      roughness: 0.16,
      metalness: 0.95,
      envMap: this.lighting.cubeRT.texture,
      envMapIntensity: 2.2,
    });
    const fenceMat = new THREE.MeshStandardMaterial({ color: 0x262e2c, roughness: 0.55, metalness: 0.72 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x162636,
      emissive: new THREE.Color('#ffbe5c'),
      emissiveIntensity: 0.0,
      roughness: 0.08,
      metalness: 0.48,
    });
    this.eveningOnlyMats.push(glassMat);

    const apron = new THREE.Mesh(new THREE.BoxGeometry(66, 0.14, 30), this.terrain.roadMats.plaza);
    apron.position.set(-18, 0.52, 0);
    apron.receiveShadow = true;
    g.add(apron);

    // Wrought-iron churchyard fence & arched entrance gate
    const postGeo = new THREE.BoxGeometry(0.55, 2.1, 0.55);
    for (let x = -50; x <= 14; x += 8) {
      for (const z of [-14.5, 14.5]) {
        if (Math.abs(x + 18) < 3.5 && z < 0) continue;
        const p = new THREE.Mesh(postGeo, whiteSolid);
        p.position.set(x, 1.45, z);
        g.add(p);
      }
    }
    const rTop = new THREE.Mesh(new THREE.BoxGeometry(64, 0.12, 0.12), fenceMat);
    rTop.position.set(-18, 2.05, 14.5); g.add(rTop);
    const rLeft = new THREE.Mesh(new THREE.BoxGeometry(28, 0.12, 0.12), fenceMat);
    rLeft.position.set(-36, 2.05, -14.5); g.add(rLeft);
    const rRight = new THREE.Mesh(new THREE.BoxGeometry(28, 0.12, 0.12), fenceMat);
    rRight.position.set(0, 2.05, -14.5); g.add(rRight);
    for (const gx of [-21.5, -14.5]) {
      const gp = new THREE.Mesh(new THREE.BoxGeometry(1.1, 3.8, 1.1), whiteSolid);
      gp.position.set(gx, 2.3, -14.5); g.add(gp);
    }
    const gArch = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.9, 1.2), roofMat);
    gArch.position.set(-18, 4.35, -14.5); g.add(gArch);

    const bronzeBellMat = new THREE.MeshStandardMaterial({ color: 0x9b7438, roughness: 0.34, metalness: 0.85 });
    const walkway = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.08, 13.5), this.terrain.roadMats.sidewalk);
    walkway.position.set(-18, 0.56, -7.8);
    walkway.receiveShadow = true;
    g.add(walkway);

    // Main stone church (четверик) + 3D horizontal cornices & recessed arched windows with mullions!
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(17.2, 3.6, 13.8), plinthMat);
    plinth.position.y = -0.3; g.add(plinth);
    const nave = new THREE.Mesh(new THREE.BoxGeometry(16.2, 9.2, 13.0), whiteSolid);
    nave.position.y = 6.1; nave.castShadow = true; nave.receiveShadow = true; g.add(nave);

    const naveMidCornice = new THREE.Mesh(new THREE.BoxGeometry(16.8, 0.32, 13.6), whiteSolid);
    naveMidCornice.position.y = 6.0; g.add(naveMidCornice);
    const naveTopCornice = new THREE.Mesh(new THREE.BoxGeometry(17.0, 0.42, 13.8), whiteSolid);
    naveTopCornice.position.y = 10.6; g.add(naveTopCornice);

    const addArchedWindow = (wx: number, wy: number, wz: number, rotY = 0) => {
      const wgGroup = new THREE.Group();
      wgGroup.position.set(wx, wy, wz);
      wgGroup.rotation.y = rotY;
      const framePil = new THREE.BoxGeometry(0.18, 2.0, 0.24);
      for (const sx of [-0.74, 0.74]) {
        const pil = new THREE.Mesh(framePil, whiteSolid);
        pil.position.set(sx, -0.05, 0.06);
        wgGroup.add(pil);
      }
      const sill = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.16, 0.34), whiteSolid);
      sill.position.set(0, -1.08, 0.12);
      wgGroup.add(sill);
      const archHdr = new THREE.Mesh(new THREE.CylinderGeometry(0.83, 0.83, 0.26, 12, 1, false, 0, Math.PI), whiteSolid);
      archHdr.rotation.z = Math.PI * 0.5;
      archHdr.rotation.x = Math.PI * 0.5;
      archHdr.position.set(0, 0.92, 0.06);
      wgGroup.add(archHdr);
      const pane = new THREE.Mesh(new THREE.BoxGeometry(1.32, 1.98, 0.08), glassMat);
      pane.position.set(0, -0.05, 0.0);
      wgGroup.add(pane);
      const archPane = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.66, 0.08, 10, 1, false, 0, Math.PI), glassMat);
      archPane.rotation.z = Math.PI * 0.5;
      archPane.rotation.x = Math.PI * 0.5;
      archPane.position.set(0, 0.92, 0.0);
      wgGroup.add(archPane);
      const mullV = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.52, 0.12), whiteSolid);
      mullV.position.set(0, 0.18, 0.04);
      wgGroup.add(mullV);
      const mullH = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.08, 0.12), whiteSolid);
      mullH.position.set(0, 0.15, 0.04);
      wgGroup.add(mullH);
      g.add(wgGroup);
    };

    for (const sz of [-6.54, 6.54]) {
      for (const ox of [-4.6, 0, 4.6]) {
        const zak = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.3, 0.35, 12, 1, false, 0, Math.PI), whiteSolid);
        zak.rotation.x = Math.PI * 0.5; zak.rotation.y = Math.PI * 0.5; zak.position.set(ox, 10.6, sz); g.add(zak);
        for (const wy of [4.1, 8.1]) {
          addArchedWindow(ox, wy, sz, sz < 0 ? Math.PI : 0);
        }
      }
    }

    const apse = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 7.6, 14, 1, false, 0, Math.PI), whiteSolid);
    apse.position.set(8.1, 4.8, 0); apse.castShadow = true; g.add(apse);
    const apseRoof = new THREE.Mesh(new THREE.ConeGeometry(4.9, 2.4, 14), roofMat);
    apseRoof.position.set(8.1, 9.8, 0); g.add(apseRoof);

    const mainRoof = new THREE.Mesh(new THREE.ConeGeometry(10.8, 3.8, 4), roofMat);
    mainRoof.rotation.y = Math.PI * 0.25; mainRoof.position.y = 12.6; mainRoof.castShadow = true; g.add(mainRoof);
    const roofSnowCap = new THREE.Mesh(new THREE.ConeGeometry(8.6, 1.35, 4), this.terrain.roadMats.snowBank);
    roofSnowCap.rotation.y = Math.PI * 0.25; roofSnowCap.position.y = 13.7; g.add(roofSnowCap);
    const gArchSnow = new THREE.Mesh(new THREE.BoxGeometry(8.1, 0.18, 1.1), this.terrain.roadMats.snowBank);
    gArchSnow.position.set(-18, 4.86, -14.5); g.add(gArchSnow);

    const addOnion = (x: number, y: number, z: number, r: number, h: number) => {
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.85, r * 0.92, h, 10), whiteSolid);
      drum.position.set(x, y + h * 0.5, z); drum.castShadow = true; g.add(drum);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 12), goldMat);
      dome.scale.set(1, 1.38, 1); dome.position.set(x, y + h + r * 0.72, z); g.add(dome);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(r * 0.55, r * 1.15, 10), goldMat);
      cone.position.set(x, y + h + r * 1.9, z); g.add(cone);
      const mast = new THREE.Mesh(new THREE.BoxGeometry(0.14, r * 1.4, 0.14), goldMat);
      mast.position.set(x, y + h + r * 2.9, z); g.add(mast);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(r * 0.85, 0.14, 0.14), goldMat);
      bar.position.set(x, y + h + r * 3.1, z); g.add(bar);
    };

    addOnion(0, 12.8, 0, 2.35, 5.2);
    for (const [cx, cz] of [[-4.8, -4.2], [4.8, -4.2], [-4.8, 4.2], [4.8, 4.2]]) addOnion(cx, 11.4, cz, 0.95, 2.8);

    const apseCornice = new THREE.Mesh(new THREE.CylinderGeometry(4.9, 4.9, 0.36, 14, 1, false, 0, Math.PI), whiteSolid);
    apseCornice.position.set(8.1, 8.5, 0); g.add(apseCornice);
    const apseSnowTrim = new THREE.Mesh(new THREE.CylinderGeometry(4.96, 4.96, 0.12, 14, 1, false, 0, Math.PI), this.terrain.roadMats.snowBank);
    apseSnowTrim.position.set(8.1, 8.74, 0); g.add(apseSnowTrim);
    for (const sz of [-6.58, 6.58]) {
      const naveSnowTrim = new THREE.Mesh(new THREE.BoxGeometry(16.2, 0.14, 0.42), this.terrain.roadMats.snowBank);
      naveSnowTrim.position.set(0, 10.65, sz); g.add(naveSnowTrim);
    }

    const refectory = new THREE.Mesh(new THREE.BoxGeometry(7.2, 6.8, 8.6), whiteSolid);
    refectory.position.set(-10.5, 4.4, 0); refectory.castShadow = true; g.add(refectory);
    const refCornice = new THREE.Mesh(new THREE.BoxGeometry(7.5, 0.3, 9.0), whiteSolid);
    refCornice.position.set(-10.5, 7.75, 0); g.add(refCornice);
    const towerBase = new THREE.Mesh(new THREE.BoxGeometry(5.6, 16.0, 5.6), whiteSolid);
    towerBase.position.set(-15.5, 6.0, 0); towerBase.castShadow = true; g.add(towerBase);
    for (const cy of [8.2, 13.9, 18.45]) {
      const tc = new THREE.Mesh(new THREE.BoxGeometry(6.15, 0.32, 6.15), whiteSolid);
      tc.position.set(-15.5, cy, 0); g.add(tc);
    }

    // Open 4-pillar belfry housing 3 hanging metallic bronze bells!
    for (const [bx, bz] of [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]]) {
      const pil = new THREE.Mesh(new THREE.BoxGeometry(0.95, 4.6, 0.95), whiteSolid);
      pil.position.set(-15.5 + bx, 16.1, bz);
      pil.castShadow = true;
      g.add(pil);
    }
    const bellBeam = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.22, 0.22), bronzeBellMat);
    bellBeam.position.set(-15.5, 17.6, 0); g.add(bellBeam);
    for (const [bx, br, bh] of [[-0.95, 0.42, 0.72], [0, 0.62, 0.96], [0.95, 0.36, 0.62]]) {
      const bell = new THREE.Mesh(new THREE.CylinderGeometry(br * 0.42, br, bh, 12), bronzeBellMat);
      bell.position.set(-15.5 + bx, 17.2 - bh * 0.4, 0); g.add(bell);
      const clapper = new THREE.Mesh(new THREE.SphereGeometry(br * 0.18, 8, 6), bronzeBellMat);
      clapper.position.set(-15.5 + bx, 17.2 - bh * 0.95, 0); g.add(clapper);
    }

    // Helper: golden 8-pointed Russian Orthodox cross atop domes!
    const addOrthodoxCross = (parent: THREE.Group, x: number, y: number, z: number, scale = 1.0) => {
      const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.11 * scale, 2.2 * scale, 0.11 * scale), goldMat);
      vBar.position.set(x, y + 1.05 * scale, z); parent.add(vBar);
      const midBar = new THREE.Mesh(new THREE.BoxGeometry(1.05 * scale, 0.11 * scale, 0.11 * scale), goldMat);
      midBar.position.set(x, y + 1.48 * scale, z); parent.add(midBar);
      const topBar = new THREE.Mesh(new THREE.BoxGeometry(0.46 * scale, 0.09 * scale, 0.09 * scale), goldMat);
      topBar.position.set(x, y + 1.92 * scale, z); parent.add(topBar);
      const lowBar = new THREE.Mesh(new THREE.BoxGeometry(0.56 * scale, 0.09 * scale, 0.09 * scale), goldMat);
      lowBar.position.set(x, y + 0.62 * scale, z); lowBar.rotation.z = 0.36; parent.add(lowBar);
    };

    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.3, 8.5, 8), roofMat);
    spire.position.set(-15.5, 22.6, 0); spire.castShadow = true; g.add(spire);
    addOnion(-15.5, 26.2, 0, 0.82, 0.8);
    addOrthodoxCross(g, 0, 20.6, 0, 1.15);
    addOrthodoxCross(g, -15.5, 28.0, 0, 0.85);

    // Evening warm-gold architectural uplight wash on front white church plaster wall
    if (this.uplightMats.length > 0) {
      const chUp = new THREE.Mesh(new THREE.PlaneGeometry(18, 8.5), this.uplightMats[0]);
      chUp.position.set(-2, 4.8, -7.8);
      chUp.rotation.y = Math.PI;
      chUp.userData.noMerge = true;
      g.add(chUp);
    }

    this.mergeGroupMeshesByMaterial(g);
    this.group.add(g);
    this.addBoxCollider(main.x, gy, main.z, 13.0, 5.5, 7.0);

    // Wooden St. Catherine tent-roof church using real Poly Haven brown planks texture
    const cath = ch.detail?.catherine;
    if (cath) {
      const cy = this.terrain.heightmap.getHeight(cath.x, cath.z);
      const cg = new THREE.Group();
      cg.position.set(cath.x, cy - 0.4, cath.z);
      const logMat = new THREE.MeshStandardMaterial({
        color: 0xc29264,
        map: woodDiff,
        normalMap: woodNor,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.9,
      });
      const darkWood = new THREE.MeshStandardMaterial({ color: 0x4f321c, roughness: 0.88 });
      const cBase = new THREE.Mesh(new THREE.BoxGeometry(8.4, 5.6, 11.4), logMat);
      cBase.position.y = 2.8; cBase.castShadow = true; cg.add(cBase);
      const porch = new THREE.Mesh(new THREE.BoxGeometry(4.4, 3.6, 2.8), darkWood);
      porch.position.set(0, 1.8, -6.6); cg.add(porch);
      const oct = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.9, 3.2, 8), logMat);
      oct.position.y = 6.9; cg.add(oct);
      const tent = new THREE.Mesh(new THREE.ConeGeometry(4.3, 8.8, 8), darkWood);
      tent.position.y = 12.6; tent.castShadow = true; cg.add(tent);
      const cdome = new THREE.Mesh(new THREE.SphereGeometry(0.92, 12, 10), goldMat);
      cdome.scale.set(1, 1.38, 1); cdome.position.y = 17.5; cg.add(cdome);
      addOrthodoxCross(cg, 0, 18.7, 0, 0.82);
      this.mergeGroupMeshesByMaterial(cg);
      this.group.add(cg);
      this.addBoxCollider(cath.x, cy, cath.z, 4.4, 3.5, 5.8);
    }
  }

  /** 3. Площадь Бабушкина monument + plaque on REAL OSM Земская школа (1902 г., ул. Ленина, 88) */
  private buildBabushkinaAndZemSign(manifest: WorldManifest): void {
    const b = manifest.landmarks.find((l) => l.id === 'babushkina');
    if (!b) return;
    const mon = b.detail?.monument ?? { x: b.x, z: b.z };
    const gy = this.terrain.heightmap.getHeight(mon.x, mon.z);

    const g = new THREE.Group();
    g.position.set(mon.x, gy, mon.z);
    const pad = new THREE.Mesh(new THREE.BoxGeometry(19, 0.06, 15), this.terrain.roadMats.plaza);
    pad.position.y = 0.015; pad.receiveShadow = true; g.add(pad);

    const granite = new THREE.MeshStandardMaterial({ color: 0x3b3f46, roughness: 0.5, metalness: 0.2 });
    for (const [cx, cz, cw, cd] of [[0, -7.5, 19.2, 0.24], [0, 7.5, 19.2, 0.24], [-9.5, 0, 0.24, 15.0], [9.5, 0, 0.24, 15.0]]) {
      const curbY = this.terrain.heightmap.getHeight(mon.x + cx, mon.z + cz) - gy - 0.09;
      const curb = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.26, cd), granite);
      curb.position.set(cx, curbY + 0.13, cz); curb.receiveShadow = true; g.add(curb);
    }
    const darkRedGranite = new THREE.MeshStandardMaterial({ color: 0x4b2a2e, roughness: 0.45, metalness: 0.22 });
    const bronze = new THREE.MeshStandardMaterial({ color: 0x2a2520, roughness: 0.38, metalness: 0.78 });
    // Snow-lined stone flowerbed curb framing monument base
    for (const [cx, cz, cw, cd] of [[0, -2.55, 5.4, 0.36], [0, 2.55, 5.4, 0.36], [-2.55, 0, 0.36, 4.8], [2.55, 0, 0.36, 4.8]]) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(cw, 0.36, cd), granite);
      curb.position.set(cx, 0.22, cz); g.add(curb);
    }
    const bedSnow = new THREE.Mesh(new THREE.BoxGeometry(4.7, 0.14, 4.7), this.terrain.roadMats.snowBank);
    bedSnow.position.y = 0.22; g.add(bedSnow);

    // 3-tier polished dark granite pedestal with beveled trim cap
    const ped0 = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.36, 3.1), granite);
    ped0.position.y = 0.24; g.add(ped0);
    const ped1 = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.42, 2.15), darkRedGranite);
    ped1.position.y = 0.62; g.add(ped1);
    const ped2 = new THREE.Mesh(new THREE.BoxGeometry(1.18, 2.25, 1.18), darkRedGranite);
    ped2.position.y = 1.92; ped2.castShadow = true; g.add(ped2);
    const pedCap = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.18, 1.38), granite);
    pedCap.position.y = 3.08; g.add(pedCap);

    // Multi-part sculpted bronze bust (overcoat shoulders, raised collar, draped chest, head)
    const shoulders = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.38, 0.48), bronze);
    shoulders.position.y = 3.36; g.add(shoulders);
    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.44, 0.46, 12), bronze);
    chest.position.y = 3.45; g.add(chest);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.18, 12), bronze);
    collar.position.y = 3.72; g.add(collar);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.25, 14, 12), bronze);
    head.scale.set(0.92, 1.12, 0.98);
    head.position.y = 4.02; g.add(head);
    const plaque = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 0.52, 0.08),
      this.makeSignMat(['И. И. БАБУШКИН', '1888 — 1918'], '#252930', '#edd49a', '#b98f3f', 256, 128)
    );
    plaque.position.set(0, 2.05, 0.63); g.add(plaque);
    this.addParkBench(g, -6.5, 0.12, -2, 0);
    this.addParkBench(g, 6.5, 0.12, -2, Math.PI);
    this.mergeGroupMeshesByMaterial(g);
    this.group.add(g);
    this.addBoxCollider(mon.x, gy, mon.z, 1.6, 1.8, 1.6);

    // Real memorial plaque + classic heritage triangular entrance pediment on exact OSM building 135569923 (ул. Ленина, 88)
    const sch = b.detail?.zemSchool;
    if (sch) {
      const sy = this.terrain.heightmap.getHeight(sch.x, sch.z);
      const zG = new THREE.Group();
      zG.position.set(sch.x, sy, sch.z - 5.4);
      const plaque2 = new THREE.Mesh(
        new THREE.BoxGeometry(4.8, 0.9, 0.18),
        this.makeSignMat(['ЗЕМСКАЯ ШКОЛА · 1902 Г.', 'УЛИЦА ЛЕНИНА, 88'], '#4c321c', '#f5e8cc', '#d4b468', 512, 96)
      );
      plaque2.position.set(0, 2.8, 0);
      plaque2.rotation.y = Math.PI;
      zG.add(plaque2);
      const zCream = new THREE.MeshStandardMaterial({ color: 0xe8dfd0, roughness: 0.78 });
      const zGreen = new THREE.MeshStandardMaterial({ color: 0x264e3a, roughness: 0.56, metalness: 0.25 });
      const zpShape = new THREE.Shape();
      zpShape.moveTo(-2.85, 0); zpShape.lineTo(2.85, 0); zpShape.lineTo(0, 1.25); zpShape.closePath();
      const zPed = new THREE.Mesh(new THREE.ExtrudeGeometry(zpShape, { depth: 0.95, bevelEnabled: false }), zCream);
      zPed.position.set(0, 3.38, -0.95); zG.add(zPed);
      const zrL = Math.hypot(2.98, 1.32);
      const zrA = Math.atan2(1.32, 2.98);
      for (const s of [-1, 1]) {
        const cap = new THREE.Mesh(new THREE.BoxGeometry(zrL, 0.14, 1.22), zGreen);
        cap.position.set(s * 1.46, 4.02, -0.52); cap.rotation.z = -s * zrA; zG.add(cap);
        const capSnow = new THREE.Mesh(new THREE.BoxGeometry(zrL, 0.08, 1.12), this.terrain.roadMats.snowBank);
        capSnow.position.set(s * 1.46, 4.13, -0.52); capSnow.rotation.z = -s * zrA; zG.add(capSnow);
      }
      const zStep = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.30, 1.45), new THREE.MeshStandardMaterial({ color: 0x6c7278, roughness: 0.9 }));
      zStep.position.set(0, 0.15, -0.72); zG.add(zStep);
      this.mergeGroupMeshesByMaterial(zG);
      this.group.add(zG);
    }
  }

  /** 4. Real shop signs mounted flush on EXACT OSM building Кооперативная, 4 */
  private buildKooperativnayaSigns(manifest: WorldManifest): void {
    const k = manifest.landmarks.find((l) => l.id === 'kooperativnaya');
    if (!k) return;
    const ret = k.detail?.retail ?? { x: k.x, z: k.z, ang: -2.14 };
    const gy = this.terrain.heightmap.getHeight(ret.x, ret.z);
    const g = new THREE.Group();
    g.position.set(ret.x, gy, ret.z);
    g.rotation.y = -(ret.ang ?? -2.14);

    const metalDark = new THREE.MeshStandardMaterial({ color: 0x262c32, roughness: 0.54, metalness: 0.62 });
    const stepConc = new THREE.MeshStandardMaterial({ color: 0x6e747c, roughness: 0.90 });
    const binGreen = new THREE.MeshStandardMaterial({ color: 0x253b2f, roughness: 0.62, metalness: 0.45 });
    const bollardMat = new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.5, metalness: 0.6 });
    const bollardStripe = new THREE.MeshStandardMaterial({ color: 0xdcb428, roughness: 0.55 });
    const globeMat = this.lighting.getLampGlobeMaterial();

    const addS = (lines: string[], x: number, w: number, bg: string, border: string, cw = 512) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 1.15, 0.22), this.makeSignMat(lines, bg, '#ffffff', border, cw, 112));
      m.position.set(x, 4.35, -12.0);
      m.rotation.y = Math.PI;
      g.add(m);
      // Overhang dark-iron light-bar bracket + warm downlight bulbs illuminating each signboard!
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w * 0.88, 0.06, 0.06), metalDark);
      bar.position.set(x, 5.10, -12.48); g.add(bar);
      for (const bxOff of [-w * 0.34, w * 0.34]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.52), metalDark);
        arm.position.set(x + bxOff, 5.10, -12.22); g.add(arm);
      }
      const nBulbs = Math.max(2, Math.round(w / 1.9));
      for (let bi = 0; bi < nBulbs; bi++) {
        const lx = x + ((bi + 0.5) / nBulbs - 0.5) * w * 0.78;
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.075, 7, 5), globeMat);
        lamp.position.set(lx, 5.04, -12.48); g.add(lamp);
      }
    };
    addS(['МАГНИТ', 'У ДОМА · КОСМЕТИК'], -9.6, 6.2, '#c81d25', '#ffffff');
    addS(['WILDBERRIES'], -3.0, 4.4, '#7f1a96', '#ec72e8', 384);
    addS(['OZON'], 2.0, 3.6, '#005bff', '#f91155', 320);
    addS(['БИБЛИОТЕКА', 'КООПЕРАТИВНАЯ, 4'], 7.6, 5.2, '#1b4768', '#d8b460', 384);

    // Full-width sloped dark-gray corrugated metal retail awning canopy above all 4 storefronts (BELOW signs at y=4.35!)
    const koopAwningMat = new THREE.MeshStandardMaterial({ color: 0x323a44, roughness: 0.56, metalness: 0.42 });
    const koopAwning = new THREE.Mesh(new THREE.BoxGeometry(26.4, 0.12, 1.38), koopAwningMat);
    koopAwning.position.set(-0.9, 3.44, -12.66); koopAwning.rotation.x = 0.22; koopAwning.castShadow = true; g.add(koopAwning);
    const koopAwningSnow = new THREE.Mesh(new THREE.BoxGeometry(26.3, 0.08, 1.24), this.terrain.roadMats.snowBank);
    koopAwningSnow.position.set(-0.9, 3.53, -12.65); koopAwningSnow.rotation.x = 0.22; g.add(koopAwningSnow);
    for (const bx of [-12.6, -7.2, -1.8, 3.6, 9.0, 11.4]) {
      const br = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 1.32), metalDark);
      br.position.set(bx, 3.24, -12.56); br.rotation.x = -0.34; g.add(br);
    }

    // 3D grounded entrance steps & handrails at the 3 storefront doorways + trash bins & safety bollards!
    for (const dx of [-8.4, -0.4, 7.6]) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.24, 1.15), stepConc);
      step.position.set(dx, 0.12, -12.55); step.receiveShadow = true; g.add(step);
      for (const side of [-1.14, 1.14]) {
        const p1 = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.92, 6), metalDark);
        p1.position.set(dx + side, 0.62, -12.1); g.add(p1);
        const p2 = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.92, 6), metalDark);
        p2.position.set(dx + side, 0.54, -13.02); g.add(p2);
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.98), metalDark);
        rail.position.set(dx + side, 1.04, -12.56); rail.rotation.x = 0.08; g.add(rail);
      }
    }
    for (const bx of [-5.2, 4.2]) {
      const bin = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.16, 0.62, 8), binGreen);
      bin.position.set(bx, 0.31, -12.65); g.add(bin);
    }
    for (const bx of [-11.8, -5.8, 3.0, 9.8]) {
      const bol = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.72, 8), bollardMat);
      bol.position.set(bx, 0.36, -13.35); g.add(bol);
      const st = new THREE.Mesh(new THREE.CylinderGeometry(0.070, 0.070, 0.12, 8), bollardStripe);
      st.position.set(bx, 0.56, -13.35); g.add(st);
    }
    this.mergeGroupMeshesByMaterial(g);
    this.group.add(g);
  }

  /** 5. Парк культуры и отдыха, Старинный мост & переезд «ЗЭТ» */
  private async buildParkBridgeAndZet(manifest: WorldManifest): Promise<void> {
    const park = manifest.landmarks.find((l) => l.id === 'park');
    if (!park) return;

    const py = this.terrain.heightmap.getHeight(park.x, park.z);
    const pg = new THREE.Group();
    pg.position.set(park.x, py, park.z);

    const fRim = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.6, 0.55, 20), new THREE.MeshStandardMaterial({ color: 0x7b828c, roughness: 0.8 }));
    fRim.position.y = 0.28; pg.add(fRim);
    const fSnow = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.8, 0.42, 20), this.terrain.roadMats.snowBank);
    fSnow.position.y = 0.28; pg.add(fSnow);

    // Classic octagonal wooden Russian park winter rotunda/gazebo (ротонда)
    const whiteColMat = new THREE.MeshStandardMaterial({ color: 0xedf1f5, roughness: 0.65 });
    const pavWoodMat = new THREE.MeshStandardMaterial({ color: 0x62442c, roughness: 0.88 });
    const pavBase = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.4, 0.42, 8), new THREE.MeshStandardMaterial({ color: 0x686e76, roughness: 0.86 }));
    pavBase.position.y = 0.62; pg.add(pavBase);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 3.1, 8), whiteColMat);
      col.position.set(Math.cos(a) * 2.75, 2.35, Math.sin(a) * 2.75);
      col.castShadow = true;
      pg.add(col);
      if (i !== 0) {
        const aMid = ((i + 0.5) / 8) * Math.PI * 2;
        const rail = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.55, 0.12), pavWoodMat);
        rail.position.set(Math.cos(aMid) * 2.55, 1.15, Math.sin(aMid) * 2.55);
        rail.rotation.y = -aMid + Math.PI * 0.5;
        pg.add(rail);
      }
    }
    const pavRoof = new THREE.Mesh(new THREE.ConeGeometry(3.75, 1.65, 8), new THREE.MeshStandardMaterial({ color: 0x2a4e3e, roughness: 0.68 }));
    pavRoof.position.y = 4.65; pavRoof.castShadow = true; pg.add(pavRoof);
    const pavSnow = new THREE.Mesh(new THREE.ConeGeometry(3.4, 0.72, 8), this.terrain.roadMats.snowBank);
    pavSnow.position.y = 5.2; pg.add(pavSnow);
    const pavLamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lighting.getLampGlobeMaterial());
    pavLamp.position.y = 3.55; pg.add(pavLamp);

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
      col.position.set(ax, 2.1, 0); col.castShadow = true; archGroup.add(col);
    }
    const archSign = new THREE.Mesh(
      new THREE.BoxGeometry(7.2, 1.05, 0.2),
      this.makeSignMat(['ПАРК КУЛЬТУРЫ И ОТДЫХА'], '#1f3b2e', '#f5ebd1', '#c7a454', 512, 96)
    );
    archSign.position.set(0, 4.35, 0); archGroup.add(archSign);
    // Warm-gold fairy light string along the park arch eaves!
    const archBulbMat = new THREE.MeshBasicMaterial({ color: 0xffd274, transparent: true, opacity: 0.25 });
    this.festiveLightMats.push(archBulbMat);
    const archBulbGeo = new THREE.SphereGeometry(0.08, 6, 6);
    for (let bx = -3.2; bx <= 3.2; bx += 0.64) {
      const b = new THREE.Mesh(archBulbGeo, archBulbMat);
      b.position.set(bx, 3.74, 0.14);
      archGroup.add(b);
    }
    pg.add(archGroup);

    const whitePole = new THREE.MeshStandardMaterial({ color: 0x6f7a85, roughness: 0.54, metalness: 0.44 });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const lx = Math.cos(a) * 12, lz = Math.sin(a) * 12;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 4.2, 7), whitePole);
      pole.position.set(lx, 2.1, lz); pg.add(pole);
      const globe = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), this.lighting.getLampGlobeMaterial());
      globe.position.set(lx, 4.3, lz); pg.add(globe);
      const halo = new THREE.Sprite(this.lighting.getLampHaloMaterial());
      halo.scale.set(5.2, 5.2, 1); halo.position.set(lx, 4.3, lz); pg.add(halo);
      this.lighting.registerLampHalo(new THREE.Vector3(park.x + lx, py + 4.3, park.z + lz), halo);
    }
    this.mergeGroupMeshesByMaterial(pg);
    this.group.add(pg);

    // Real Старинный мост (way/49153586): snow-capped copings, 4 vintage iron lamps & hazard posts (знак 8.22)!
    const br = park.detail?.bridge ?? { x: -242.5, z: -124.5 };
    const by = this.terrain.heightmap.getHeight(br.x, br.z);
    const brg = new THREE.Group();
    brg.position.set(br.x, by, br.z); brg.rotation.y = 0.28;
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x767a80, roughness: 0.88 });
    const brIronMat = new THREE.MeshStandardMaterial({ color: 0x262d34, roughness: 0.52, metalness: 0.62 });
    const hazC = document.createElement('canvas'); hazC.width = 64; hazC.height = 192;
    const hazCtx = hazC.getContext('2d')!;
    hazCtx.fillStyle = '#f0f2f5'; hazCtx.fillRect(0, 0, 64, 192);
    hazCtx.fillStyle = '#1b1f24';
    for (let y = -64; y < 220; y += 56) {
      hazCtx.beginPath(); hazCtx.moveTo(0, y); hazCtx.lineTo(64, y + 36); hazCtx.lineTo(64, y + 60); hazCtx.lineTo(0, y + 24); hazCtx.closePath(); hazCtx.fill();
    }
    const hazTex = new THREE.CanvasTexture(hazC); hazTex.colorSpace = THREE.SRGBColorSpace;
    const hazMat = new THREE.MeshStandardMaterial({ map: hazTex, roughness: 0.48 });

    for (const sx of [-4.6, 4.6]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.15, 26), stoneMat);
      rail.position.set(sx, 0.58, 0); rail.castShadow = true; brg.add(rail);
      const railSnow = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 26.1), this.terrain.roadMats.snowBank);
      railSnow.position.set(sx, 1.20, 0); brg.add(railSnow);
      for (const pz of [-12, 0, 12]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.72, 1.65, 0.72), stoneMat);
        post.position.set(sx, 0.82, pz); brg.add(post);
      }
      // Vintage dark-iron bridge lampposts
      for (const lz of [-7, 7]) {
        const lp = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.10, 3.6, 6), brIronMat);
        lp.position.set(sx, 2.95, lz); brg.add(lp);
        const lg = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), this.lighting.getLampGlobeMaterial());
        lg.position.set(sx, 4.82, lz); brg.add(lg);
      }
      // Black-and-white diagonal Russian bridge-end hazard marker posts (знак 8.22)
      for (const hz of [-13.4, 13.4]) {
        const hp = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.25, 0.08), hazMat);
        hp.position.set(sx, 0.85, hz); brg.add(hp);
      }
    }
    this.mergeGroupMeshesByMaterial(brg);
    this.group.add(brg);

    // Real ZET railway crossing: diagonal striped barrier arms, St. Andrew's X-cross signs & timber crossing deck!
    const zet = park.detail?.zetCrossing ?? { x: -1314.8, z: -1300.2 };
    const zy = this.terrain.heightmap.getHeight(zet.x, zet.z);
    const zg = new THREE.Group();
    zg.position.set(zet.x, zy, zet.z);
    const barC = document.createElement('canvas'); barC.width = 256; barC.height = 32;
    const barCtx = barC.getContext('2d')!;
    barCtx.fillStyle = '#f2f4f7'; barCtx.fillRect(0, 0, 256, 32);
    barCtx.fillStyle = '#d4261c';
    for (let x = -32; x < 288; x += 48) {
      barCtx.beginPath(); barCtx.moveTo(x, 0); barCtx.lineTo(x + 24, 0); barCtx.lineTo(x + 12, 32); barCtx.lineTo(x - 12, 32); barCtx.closePath(); barCtx.fill();
    }
    const barTex = new THREE.CanvasTexture(barC); barTex.colorSpace = THREE.SRGBColorSpace;
    const stripeMat = new THREE.MeshStandardMaterial({ map: barTex, roughness: 0.42 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf0f2f5, roughness: 0.45 });
    const crossRed = new THREE.MeshStandardMaterial({ color: 0xcc2218, roughness: 0.45 });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x4f3c2c, roughness: 0.92 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.08, 4.4), deckMat);
    deck.position.set(0, 0.06, 2.2); deck.receiveShadow = true; zg.add(deck);
    for (let bi = 0; bi < 2; bi++) {
      const bx = bi === 0 ? -6.5 : 6.5;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 3.2, 0.28), whiteMat);
      post.position.set(bx, 1.6, 5.5); zg.add(post);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.16, 0.12), stripeMat);
      bar.position.set(bx + (bi === 0 ? 2.4 : -2.4), 1.45, 5.5); zg.add(bar);
      // St. Andrew's X-cross railway warning sign (Однопутная железная дорога)
      for (const rz of [0.72, -0.72]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.18, 0.06), whiteMat);
        arm.position.set(bx, 2.62, 5.72); arm.rotation.z = rz; zg.add(arm);
        const rim = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.06, 0.07), crossRed);
        rim.position.set(bx, 2.62, 5.73); rim.rotation.z = rz; zg.add(rim);
      }
      const bMat = new THREE.MeshBasicMaterial({ color: 0xff2211 });
      this.beacons.push(bMat);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), bMat);
      lamp.position.set(bx, 3.2, 5.5); zg.add(lamp);
    }
    this.mergeGroupMeshesByMaterial(zg);
    this.group.add(zg);
    // Load distant ZET railcars (1.8 km away) strictly in background so slow VPNs never block startup!
    void (async () => {
      try {
        const [gBuf, tBuf] = await Promise.all([
          fetchWithRetry(assetUrl('models/props/gondola-rail-car.glb'), { responseType: 'arrayBuffer', retries: 3, timeoutMs: 25000 }),
          fetchWithRetry(assetUrl('models/props/rail-tank-car.glb'), { responseType: 'arrayBuffer', retries: 3, timeoutMs: 25000 }),
        ]);
        const [gondola, tank] = await Promise.all([
          this.gltfLoader.parseAsync(gBuf, ''),
          this.gltfLoader.parseAsync(tBuf, ''),
        ]);
        const gCar = gondola.scene; gCar.scale.setScalar(2.6); gCar.position.set(-14, 0.35, -12); gCar.rotation.y = 0.72; zg.add(gCar);
        const tCar = tank.scene; tCar.scale.setScalar(2.6); tCar.position.set(-3, 0.35, -22); tCar.rotation.y = 0.72; zg.add(tCar);
      } catch { /* skip cleanly */ }
    })();
  }
}
