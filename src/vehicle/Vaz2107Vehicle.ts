import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Heightmap } from '../world/Heightmap';
import { assetUrl } from '../utils/yield';
import { fetchWithRetry } from '../utils/net';

export interface VehicleInput {
  forward: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (right) .. +1 (left)
  handbrake: boolean;
}

export interface VehicleTelemetry {
  speedKmh: number;
  rpm: number;
  gear: string;
  driftAngleDeg: number;
  isBraking: boolean;
  isHandbraking: boolean;
  headlightsOn: boolean;
  position: THREE.Vector3;
  yaw: number;
  wheelContacts: number;
  tireGapCm: number;
}

/**
 * Photorealistic burgundy VAZ-2107 («Семёрка») using proven cannon-es RaycastVehicle physics.
 * Highlights:
 *  - One-shot auto-ground calibration against raycast hitPointWorld (0.000 m floating!)
 *  - Clearcoat metallic cherry paint & translucent tinted glass (reflects live CubeCamera!)
 *  - Sverdlovsk Oblast Russian license plates (К 707 УР | 96 RUS)
 *  - Soft ground contact AO shadow directly under the chassis
 *  - Cold-weather exhaust steam puffs from the left rear tailpipe
 *  - Effortless RWD winter sideways slide ("бочком" with W+A/D or light Space tap)
 */
let sharedVazPromise: Promise<THREE.Group> | null = null;

/** Cached single-fetch resilient loader for public/models/vaz2107.glb (resets on error so retries work!) */
export function loadSharedVazPrototype(): Promise<THREE.Group> {
  if (!sharedVazPromise) {
    sharedVazPromise = (async () => {
      await MeshoptDecoder.ready;
      const buf = await fetchWithRetry(assetUrl('models/vaz2107.glb'), {
        responseType: 'arrayBuffer',
        retries: 4,
        timeoutMs: 28000,
      });
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.parseAsync(buf, '');
      return gltf.scene;
    })().catch((err) => {
      sharedVazPromise = null;
      throw err;
    });
  }
  return sharedVazPromise;
}

let sharedParkedAoTex: THREE.CanvasTexture | null = null;
function getParkedAoTexture(): THREE.CanvasTexture {
  if (!sharedParkedAoTex) {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 64, 8, 32, 64, 48);
    g.addColorStop(0.0, 'rgba(8,12,22,0.86)');
    g.addColorStop(0.6, 'rgba(10,16,28,0.45)');
    g.addColorStop(1.0, 'rgba(10,16,28,0.0)');
    ctx.fillStyle = g;
    ctx.save();
    ctx.scale(0.85, 1.25);
    ctx.fillRect(0, -10, 80, 120);
    ctx.restore();
    sharedParkedAoTex = new THREE.CanvasTexture(c);
  }
  return sharedParkedAoTex;
}

/** Creates an authentic Russian winter parked/traffic VAZ-2107 clone with muted paint & snow roof dusting */
export function createRussianCarClone(
  proto: THREE.Group,
  colorHex: number,
  envMap: THREE.Texture | null = null,
  withSnowCap = true,
  isParked = false
): THREE.Group {
  const wrapper = new THREE.Group();
  const model = proto.clone(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3();
  box.getSize(size);
  const horizLen = Math.max(size.x, size.z);
  const yawFix = size.x > size.z ? Math.PI * 0.5 : 0;
  model.scale.setScalar(4.145 / Math.max(0.01, horizLen));
  model.rotation.y = yawFix;
  model.updateMatrixWorld(true);
  const box2 = new THREE.Box3().setFromObject(model);
  const c2 = new THREE.Vector3();
  box2.getCenter(c2);
  model.position.set(-c2.x, -box2.min.y, -c2.z);

  model.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      const nm = (m.name || '').toLowerCase();
      if (isParked && (nm.includes('interior') || nm.includes('details_transparent'))) {
        m.visible = false;
        return;
      }
      m.castShadow = !isParked;
      m.receiveShadow = true;
      const oldMat = m.material as THREE.MeshStandardMaterial;
      if (nm.includes('carbody')) {
        m.material = new THREE.MeshPhysicalMaterial({
          map: oldMat?.map ?? null,
          color: new THREE.Color(colorHex),
          roughness: 0.32,
          metalness: 0.24,
          clearcoat: 0.85,
          clearcoatRoughness: 0.16,
          envMap,
          envMapIntensity: 1.45,
        });
      } else if (nm.includes('window')) {
        m.material = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#192533'),
          roughness: 0.08,
          metalness: 0.28,
          clearcoat: 0.9,
          transparent: true,
          opacity: isParked ? 0.88 : 0.72,
          envMap,
          envMapIntensity: 1.5,
        });
      }
    }
  });
  wrapper.add(model);

  if (isParked) {
    const aoGeo = new THREE.PlaneGeometry(2.15, 4.65);
    aoGeo.rotateX(-Math.PI / 2);
    const aoMesh = new THREE.Mesh(
      aoGeo,
      new THREE.MeshBasicMaterial({
        map: getParkedAoTexture(),
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -6,
      })
    );
    aoMesh.position.y = 0.03;
    wrapper.add(aoMesh);
  }

  if (withSnowCap) {
    const snowMat = new THREE.MeshStandardMaterial({ color: 0xeaf1f8, roughness: 0.9, metalness: 0.02 });
    const g1 = new THREE.BoxGeometry(1.18, 0.055, 1.38);
    g1.translate(0, 1.48, -0.05);
    const g2 = new THREE.BoxGeometry(1.28, 0.04, 0.92);
    g2.rotateX(0.08);
    g2.translate(0, 0.9, 1.38);
    const n1 = g1.index ? g1.toNonIndexed() : g1;
    const n2 = g2.index ? g2.toNonIndexed() : g2;
    const mergedSnow = mergeGeometries([n1, n2], false);
    g1.dispose(); g2.dispose();
    if (n1 !== g1) n1.dispose();
    if (n2 !== g2) n2.dispose();
    if (mergedSnow) wrapper.add(new THREE.Mesh(mergedSnow, snowMat));
  }
  return wrapper;
}

export class Vaz2107Vehicle {
  readonly group: THREE.Group;
  readonly chassisBody: CANNON.Body;
  readonly vehicle: CANNON.RaycastVehicle;
  readonly contactShadow: THREE.Mesh;
  readonly headBeamGroup: THREE.Group;
  readonly exhaustSteam: THREE.Points;
  readonly snowSpray: THREE.Points;

  private readonly heightmap: Heightmap;
  private glbModel: THREE.Object3D | null = null;
  private groundCalibrated = false;
  private lastTireGapCm = 0;

  private headlightsOn = false;
  private readonly headLights: THREE.SpotLight[] = [];
  private readonly rearGlowLight: THREE.SpotLight;
  private readonly carReflectiveMats: THREE.MeshPhysicalMaterial[] = [];
  private readonly headBulbMat: THREE.MeshStandardMaterial;
  private readonly brakeBulbMat: THREE.MeshStandardMaterial;
  private readonly amberBulbMat: THREE.MeshStandardMaterial;
  private readonly reverseBulbMat: THREE.MeshStandardMaterial;
  private readonly rearHaloMat: THREE.SpriteMaterial;
  private readonly plateLightMat: THREE.MeshStandardMaterial;

  private readonly wheelUniforms = {
    uWheelSpin: { value: 0.0 },
    uWheelSteer: { value: 0.0 },
  };
  private wheelSpinRad = 0;
  private wheelSteerRad = 0;

  private readonly sprayPositions: Float32Array;
  private readonly sprayVel: Float32Array;
  private readonly sprayLife: Float32Array;
  private sprayCursor = 0;

  private readonly steamPositions: Float32Array;
  private readonly steamVel: Float32Array;
  private readonly steamLife: Float32Array;
  private readonly steamLifeNorm: Float32Array;
  private readonly steamMaxLife: Float32Array;
  private steamCursor = 0;
  private steamTimer = 0;

  private lastGear = 'N';
  private readonly spawnPos = new THREE.Vector3();
  private spawnYaw = 0;
  private currentDriftDeg = 0;
  private isBrakingNow = false;
  private isHandbrakingNow = false;
  private wheelContacts = 0;

  constructor(world: CANNON.World, scene: THREE.Scene, heightmap: Heightmap) {
    this.heightmap = heightmap;
    this.group = new THREE.Group();
    this.group.name = 'VAZ_2107';
    scene.add(this.group);

    this.headBulbMat = new THREE.MeshStandardMaterial({
      color: 0xfff8e6,
      emissive: 0xffe4aa,
      emissiveIntensity: 0.0,
      roughness: 0.12,
    });
    this.brakeBulbMat = new THREE.MeshStandardMaterial({
      color: 0x991216,
      emissive: 0xff1e16,
      emissiveIntensity: 0.0,
      roughness: 0.14,
    });
    this.amberBulbMat = new THREE.MeshStandardMaterial({
      color: 0xb87018,
      emissive: 0xff8c1a,
      emissiveIntensity: 0.0,
      roughness: 0.18,
    });
    this.reverseBulbMat = new THREE.MeshStandardMaterial({
      color: 0xe8eef4,
      emissive: 0xffffff,
      emissiveIntensity: 0.0,
      roughness: 0.15,
    });
    this.plateLightMat = new THREE.MeshStandardMaterial({
      color: 0xfff0d0,
      emissive: 0xffdea0,
      emissiveIntensity: 0.0,
      roughness: 0.25,
    });
    this.rearHaloMat = new THREE.SpriteMaterial({
      map: this.createSoftRedHaloTexture(),
      color: 0xff2818,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    // 1. Physics chassis (+Z = forward, +X = left, +Y = up)
    const chassisShape = new CANNON.Box(new CANNON.Vec3(0.81, 0.42, 2.02));
    this.chassisBody = new CANNON.Body({
      mass: 1060,
      material: new CANNON.Material('chassis'),
      linearDamping: 0.06,
      angularDamping: 0.22,
    });
    this.chassisBody.addShape(chassisShape, new CANNON.Vec3(0, 0.34, 0));

    this.vehicle = new CANNON.RaycastVehicle({
      chassisBody: this.chassisBody,
      indexRightAxis: 0,
      indexUpAxis: 1,
      indexForwardAxis: 2,
    });

    const wheelOptions = {
      radius: 0.31,
      directionLocal: new CANNON.Vec3(0, -1, 0),
      suspensionStiffness: 34,
      suspensionRestLength: 0.3,
      frictionSlip: 2.35,
      dampingRelaxation: 2.5,
      dampingCompression: 3.7,
      maxSuspensionForce: 28000,
      rollInfluence: 0.11,
      axleLocal: new CANNON.Vec3(-1, 0, 0),
      chassisConnectionPointLocal: new CANNON.Vec3(0, 0, 0),
      maxSuspensionTravel: 0.22,
      customSlidingRotationalSpeed: -30,
      useCustomSlidingRotationalSpeed: true,
    };

    const track = 0.72;
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(track, -0.02, 1.24) });
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(-track, -0.02, 1.24) });
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(track, -0.02, -1.21) });
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(-track, -0.02, -1.21) });
    this.vehicle.addToWorld(world);

    // 2. Ground-hugging soft AO contact shadow directly under the chassis (eliminates floating illusion!)
    const shadowTex = this.createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(2.35, 4.95);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -6,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.renderOrder = 2;
    scene.add(this.contactShadow);

    // 3. Soft radial exhaust steam puffs (no square clipping, fades gently on tailpipe!)
    const sCount = 72;
    this.steamPositions = new Float32Array(sCount * 3);
    this.steamVel = new Float32Array(sCount * 3);
    this.steamLife = new Float32Array(sCount);
    this.steamLifeNorm = new Float32Array(sCount);
    this.steamMaxLife = new Float32Array(sCount);
    for (let i = 0; i < sCount; i++) {
      this.steamPositions[i * 3 + 1] = -999;
      this.steamMaxLife[i] = 1.0;
    }
    const steamGeo = new THREE.BufferGeometry();
    steamGeo.setAttribute('position', new THREE.BufferAttribute(this.steamPositions, 3));
    steamGeo.setAttribute('aLifeNorm', new THREE.BufferAttribute(this.steamLifeNorm, 1));
    this.exhaustSteam = new THREE.Points(
      steamGeo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          attribute float aLifeNorm;
          varying float vLife;
          void main() {
            vLife = aLifeNorm;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(mix(14.0, 46.0, 1.0 - aLifeNorm) * (10.5 / max(1.0, -mvPosition.z)), 5.0, 48.0);
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vLife;
          void main() {
            if (vLife <= 0.001) discard;
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c) * 2.0;
            if (d >= 1.0) discard;
            float radial = pow(1.0 - d, 2.2);
            float a = radial * sin(clamp(vLife, 0.0, 1.0) * 3.1415926) * 0.25;
            gl_FragColor = vec4(0.92, 0.95, 0.99, a);
          }
        `,
      })
    );
    this.exhaustSteam.frustumCulled = false;
    scene.add(this.exhaustSteam);

    const steamTex = this.createSoftPuffTexture();
    const pCount = 120;
    this.sprayPositions = new Float32Array(pCount * 3);
    this.sprayVel = new Float32Array(pCount * 3);
    this.sprayLife = new Float32Array(pCount);
    for (let i = 0; i < pCount; i++) this.sprayPositions[i * 3 + 1] = -999;
    const spGeo = new THREE.BufferGeometry();
    spGeo.setAttribute('position', new THREE.BufferAttribute(this.sprayPositions, 3));
    this.snowSpray = new THREE.Points(
      spGeo,
      new THREE.PointsMaterial({
        map: steamTex,
        color: 0xeaf2fb,
        size: 0.55,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      })
    );
    this.snowSpray.frustumCulled = false;
    scene.add(this.snowSpray);

    // 4. Headlights (SpotLights + ultra-soft additive volumetric winter air beams!)
    this.headBeamGroup = new THREE.Group();
    this.headBeamGroup.visible = false;
    const beamGeo = new THREE.CylinderGeometry(0.14, 1.55, 8.8, 12, 1, true);
    beamGeo.translate(0, -4.4, 0);
    beamGeo.rotateX(Math.PI * 0.5);
    const beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNrm;
        varying vec3 vView;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNrm = normalize(normalMatrix * normal);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNrm;
        varying vec3 vView;
        void main() {
          float lenFade = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
          float fres = pow(abs(dot(normalize(vNrm), normalize(vView))), 1.75);
          float a = lenFade * fres * 0.075;
          gl_FragColor = vec4(1.0, 0.92, 0.72, a);
        }
      `,
    });
    for (const sx of [-0.56, 0.56]) {
      const spot = new THREE.SpotLight(0xfff0c8, 0, 62, Math.PI / 5.0, 0.55, 1.25);
      spot.position.set(sx, 0.24, 1.98);
      spot.target.position.set(sx * 0.7, -0.5, 22);
      this.group.add(spot);
      this.group.add(spot.target);
      this.headLights.push(spot);

      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.set(sx, 0.22, 2.02);
      beam.rotation.x = 0.05;
      this.headBeamGroup.add(beam);
    }
    this.group.add(this.headBeamGroup);

    // Downward/backward SpotLight casting ruby-red glow on wet ice behind bumper (ZERO pink glare on mirrors/roof!)
    this.rearGlowLight = new THREE.SpotLight(0xff2014, 0, 5.2, Math.PI / 2.2, 0.85, 1.8);
    this.rearGlowLight.position.set(0, -0.08, -2.18);
    this.rearGlowLight.target.position.set(0, -1.75, -3.65);
    this.group.add(this.rearGlowLight);
    this.group.add(this.rearGlowLight.target);

    // Load CC-BY 4.0 VAZ-2107 GLB
    this.loadGlbModel();
  }

  private createSoftRedHaloTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0.0, 'rgba(255,90,60,0.95)');
    g.addColorStop(0.38, 'rgba(255,28,18,0.42)');
    g.addColorStop(1.0, 'rgba(255,10,10,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 128, 12, 64, 128, 92);
    g.addColorStop(0.0, 'rgba(8,12,20,0.92)');
    g.addColorStop(0.55, 'rgba(10,16,26,0.58)');
    g.addColorStop(1.0, 'rgba(10,16,26,0.0)');
    ctx.fillStyle = g;
    ctx.save();
    ctx.scale(0.85, 1.22);
    ctx.fillRect(0, -10, 160, 230);
    ctx.restore();
    return new THREE.CanvasTexture(c);
  }

  private createSoftPuffTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(240,246,255,0.85)');
    g.addColorStop(0.5, 'rgba(220,232,246,0.42)');
    g.addColorStop(1, 'rgba(210,224,240,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  private async loadGlbModel(): Promise<void> {
    try {
      const proto = await loadSharedVazPrototype();
      const model = proto.clone(true);

      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      box.getSize(size);
      const horizLen = Math.max(size.x, size.z);
      const yawFix = size.x > size.z ? Math.PI * 0.5 : 0;
      model.scale.setScalar(4.145 / Math.max(0.01, horizLen));
      model.rotation.y = yawFix;

      model.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(model);
      const c2 = new THREE.Vector3();
      box2.getCenter(c2);
      model.position.x -= c2.x;
      model.position.z -= c2.z;
      // Initial guess — immediately auto-calibrated to EXACT raycast hitPointWorld.y on first ground contact!
      model.position.y += -0.56 - box2.min.y;

      const uWheelSpin = this.wheelUniforms.uWheelSpin;
      const uWheelSteer = this.wheelUniforms.uWheelSteer;

      // Upgrade body paint (winter snow frost + lower road-salt grime), wheels (live vertex spin & steer!), & windows
      model.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          const nm = (mesh.name || '').toLowerCase();
          const oldMat = mesh.material as THREE.MeshStandardMaterial;

          if (nm.includes('carbody')) {
            const pMat = new THREE.MeshPhysicalMaterial({
              map: oldMat?.map ?? null,
              normalMap: oldMat?.normalMap ?? null,
              color: new THREE.Color('#8f1d28'),
              roughness: 0.24,
              metalness: 0.26,
              clearcoat: 1.0,
              clearcoatRoughness: 0.09,
              envMapIntensity: 1.95,
            });
            pMat.customProgramCacheKey = () => 'vaz-winter-body-v5b';
            pMat.onBeforeCompile = (shader) => {
              shader.vertexShader = shader.vertexShader
                .replace(
                  '#include <common>',
                  `#include <common>
                   varying vec3 vCarLocalPos;
                   varying vec3 vCarLocalNorm;`
                )
                .replace(
                  '#include <begin_vertex>',
                  `#include <begin_vertex>
                   vCarLocalPos = position;
                   vCarLocalNorm = normalize(normal);`
                );
              shader.fragmentShader = shader.fragmentShader
                .replace(
                  '#include <common>',
                  `#include <common>
                   varying vec3 vCarLocalPos;
                   varying vec3 vCarLocalNorm;
                   float cHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
                   float cSmoothNoise(vec2 p) {
                     vec2 i = floor(p), f = fract(p);
                     f = f * f * (3.0 - 2.0 * f);
                     return mix(mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x),
                                mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), f.x), f.y);
                   }`
                )
                .replace(
                  '#include <color_fragment>',
                  `#include <color_fragment>
                   float cGrain = cSmoothNoise(vCarLocalPos.xy * 18.0 + vec2(vCarLocalPos.z * 9.0, -vCarLocalPos.z * 7.0));
                   float cFine = cSmoothNoise(vCarLocalPos.xy * 42.0 + vCarLocalPos.z * 31.0);
                   float cSnow = smoothstep(0.84, 0.96, vCarLocalNorm.z) * smoothstep(0.75, 1.08, vCarLocalPos.z) * (0.55 + 0.45 * (cGrain * 0.7 + cFine * 0.3)) * 0.14;
                   float cDirt = smoothstep(0.56, 0.30, vCarLocalPos.z) * (0.5 + 0.5 * (cGrain * 0.6 + cFine * 0.4)) * 0.40;
                   diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.39, 0.36), cDirt);
                   diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.90, 0.93, 0.97), cSnow);`
                )
                .replace(
                  '#include <roughnessmap_fragment>',
                  `#include <roughnessmap_fragment>
                   float rGrain = cSmoothNoise(vCarLocalPos.xy * 18.0 + vec2(vCarLocalPos.z * 9.0, -vCarLocalPos.z * 7.0));
                   float rSnow = smoothstep(0.84, 0.96, vCarLocalNorm.z) * smoothstep(0.75, 1.08, vCarLocalPos.z) * (0.55 + 0.45 * rGrain) * 0.14;
                   float rDirt = smoothstep(0.56, 0.30, vCarLocalPos.z) * (0.5 + 0.5 * rGrain) * 0.40;
                   roughnessFactor = mix(roughnessFactor, 0.70, clamp(rDirt * 1.4, 0.0, 0.85));
                   roughnessFactor = mix(roughnessFactor, 0.80, clamp(rSnow * 3.0, 0.0, 0.72));`
                );
            };
            mesh.material = pMat;
            this.carReflectiveMats.push(pMat);
          } else if (nm.includes('bottom')) {
            const bMat = (oldMat ? oldMat.clone() : new THREE.MeshStandardMaterial({ color: 0x22252a, roughness: 0.78 }));
            bMat.customProgramCacheKey = () => 'vaz-wheel-anim-v5';
            bMat.onBeforeCompile = (shader) => {
              shader.uniforms.uWheelSpin = uWheelSpin;
              shader.uniforms.uWheelSteer = uWheelSteer;
              shader.vertexShader = shader.vertexShader
                .replace(
                  '#include <common>',
                  `#include <common>
                   uniform float uWheelSpin;
                   uniform float uWheelSteer;`
                )
                .replace(
                  '#include <beginnormal_vertex>',
                  `#include <beginnormal_vertex>
                   float wAxFrontN = -1.2059;
                   float wAxRearN  =  1.2059;
                   float wAxZN     =  0.3114;
                   bool isFrontN = abs(position.x) > 0.51 && length(vec2(position.y - wAxFrontN, position.z - wAxZN)) < 0.34;
                   bool isRearN  = abs(position.x) > 0.51 && length(vec2(position.y - wAxRearN,  position.z - wAxZN)) < 0.34;
                   if (isFrontN || isRearN) {
                     float cs = cos(uWheelSpin);
                     float sn = sin(uWheelSpin);
                     float ny = objectNormal.y * cs - objectNormal.z * sn;
                     float nz = objectNormal.y * sn + objectNormal.z * cs;
                     objectNormal.y = ny;
                     objectNormal.z = nz;
                     if (isFrontN) {
                       float cst = cos(uWheelSteer);
                       float sst = sin(uWheelSteer);
                       float nx = objectNormal.x * cst - objectNormal.y * sst;
                       float ny2 = objectNormal.x * sst + objectNormal.y * cst;
                       objectNormal.x = nx;
                       objectNormal.y = ny2;
                     }
                   }`
                )
                .replace(
                  '#include <begin_vertex>',
                  `#include <begin_vertex>
                   float wAxFront = -1.2059;
                   float wAxRear  =  1.2059;
                   float wAxZ     =  0.3114;
                   bool isFront = abs(position.x) > 0.51 && length(vec2(position.y - wAxFront, position.z - wAxZ)) < 0.34;
                   bool isRear  = abs(position.x) > 0.51 && length(vec2(position.y - wAxRear,  position.z - wAxZ)) < 0.34;
                   if (isFront || isRear) {
                     float ay = isFront ? wAxFront : wAxRear;
                     float dy = transformed.y - ay;
                     float dz = transformed.z - wAxZ;
                     float cs = cos(uWheelSpin);
                     float sn = sin(uWheelSpin);
                     transformed.y = ay + dy * cs - dz * sn;
                     transformed.z = wAxZ + dy * sn + dz * cs;
                     if (isFront) {
                       float cx = sign(position.x) * 0.67;
                       float dx = transformed.x - cx;
                       float dy2 = transformed.y - wAxFront;
                       float cst = cos(uWheelSteer);
                       float sst = sin(uWheelSteer);
                       transformed.x = cx + dx * cst - dy2 * sst;
                       transformed.y = wAxFront + dx * sst + dy2 * cst;
                     }
                   }`
                );
            };
            mesh.material = bMat;
          } else if (nm.includes('window')) {
            const gMat = new THREE.MeshPhysicalMaterial({
              color: new THREE.Color('#192533'),
              roughness: 0.05,
              metalness: 0.28,
              clearcoat: 1.0,
              clearcoatRoughness: 0.03,
              transparent: true,
              opacity: 0.68,
              envMapIntensity: 1.9,
            });
            mesh.material = gMat;
            this.carReflectiveMats.push(gMat);
          }
        }
      });

      this.group.add(model);
      this.glbModel = model;
      this.groundCalibrated = false;
    } catch (e) {
      console.warn('VAZ-2107 GLB failed to load:', e);
    }
  }

  private createCrispRearPlate(): THREE.Mesh {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 56;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#f4f6f9';
    ctx.fillRect(0, 0, 256, 56);
    ctx.strokeStyle = '#181c20';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 52);
    ctx.beginPath();
    ctx.moveTo(190, 2);
    ctx.lineTo(190, 54);
    ctx.stroke();

    ctx.fillStyle = '#101418';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('К707УР', 96, 40);

    ctx.font = 'bold 24px system-ui, sans-serif';
    ctx.fillText('96', 222, 29);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(210, 34, 24, 5);
    ctx.fillStyle = '#0057b7';
    ctx.fillRect(210, 39, 24, 5);
    ctx.fillStyle = '#d52b1e';
    ctx.fillRect(210, 44, 24, 5);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.Mesh(
      new THREE.PlaneGeometry(0.52, 0.115),
      new THREE.MeshBasicMaterial({ map: tex })
    );
  }

  private attachPlatesAndLights(contactLocalY: number): void {
    // Clean up previous attached overlays if re-calibrated
    const old = this.group.getObjectByName('vaz_optics');
    if (old) this.group.remove(old);

    const opt = new THREE.Group();
    opt.name = 'vaz_optics';

    // Crisp bright Sverdlovsk Oblast 96 RUS license plate positioned right over the baked plate!
    const rearPlate = this.createCrispRearPlate();
    rearPlate.position.set(0, contactLocalY + 0.78, -2.048);
    rearPlate.rotation.y = Math.PI;
    opt.add(rearPlate);

    // Multi-chamber authentic VAZ-2107 rear lamp assemblies + rear halo + volumetric headlight mist cones!
    const bezelMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.55, metalness: 0.4 });
    const coneGeo = new THREE.CylinderGeometry(0.14, 1.25, 10.5, 12, 1, true);
    coneGeo.rotateX(-Math.PI * 0.5);
    const coneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vN;
        varying vec3 vView;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vN;
        varying vec3 vView;
        void main() {
          float fadeLen = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.65) * smoothstep(0.0, 0.14, vUv.y);
          float edge = pow(abs(dot(vN, vView)), 1.6);
          float a = fadeLen * edge * 0.11;
          gl_FragColor = vec4(1.0, 0.94, 0.77, a);
        }
      `,
    });
    for (const sx of [-0.56, 0.56]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.025), this.headBulbMat);
      hl.position.set(sx, contactLocalY + 0.74, 2.02);
      hl.name = 'vaz_head_bulb';
      hl.visible = this.headlightsOn;
      opt.add(hl);

      // Soft frosted-mist volumetric beam cone slicing forward through evening fog
      const beam = new THREE.Mesh(coneGeo, coneMat);
      beam.position.set(sx, contactLocalY + 0.62, 7.35);
      beam.rotation.x = 0.04;
      beam.name = 'vaz_head_bulb';
      beam.visible = this.headlightsOn;
      opt.add(beam);

      const sSign = sx > 0 ? 1 : -1;
      const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.11, 0.018), bezelMat);
      bezel.position.set(sx, contactLocalY + 0.72, -2.012);
      bezel.name = 'vaz_tail_bulb';
      bezel.visible = false;
      opt.add(bezel);

      // Inner deep ruby brake/running chamber
      const red = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.082, 0.024), this.brakeBulbMat);
      red.position.set(sx - sSign * 0.055, contactLocalY + 0.72, -2.018);
      red.name = 'vaz_tail_bulb';
      red.visible = false;
      opt.add(red);

      // Outer amber turn-signal strip
      const amb = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.082, 0.024), this.amberBulbMat);
      amb.position.set(sx + sSign * 0.11, contactLocalY + 0.72, -2.018);
      amb.name = 'vaz_tail_bulb';
      amb.visible = false;
      opt.add(amb);

      // Crisp small reverse lens tucked along lower edge
      const rl = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.036, 0.028), this.reverseBulbMat);
      rl.position.set(sx - sSign * 0.12, contactLocalY + 0.70, -2.02);
      rl.name = 'vaz_rev_bulb';
      rl.visible = false;
      opt.add(rl);

      // Additive soft red evening halo sprite behind each taillight
      const halo = new THREE.Sprite(this.rearHaloMat);
      halo.scale.set(0.75, 0.36, 1);
      halo.position.set(sx - sSign * 0.04, contactLocalY + 0.72, -2.08);
      halo.name = 'vaz_tail_bulb';
      halo.visible = false;
      opt.add(halo);
    }

    // Subtle warm license-plate lamp strip above К707УР 96
    const pLight = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.018, 0.022), this.plateLightMat);
    pLight.position.set(0, contactLocalY + 0.855, -2.046);
    pLight.name = 'vaz_tail_bulb';
    pLight.visible = false;
    opt.add(pLight);

    this.group.add(opt);
  }

  /** Apply dynamic CubeCamera envMap to glossy clearcoat paint & tinted windows */
  setEnvironmentMap(envMap: THREE.Texture | null): void {
    for (const m of this.carReflectiveMats) {
      m.envMap = envMap;
      m.needsUpdate = true;
    }
  }

  get isModelLoaded(): boolean {
    return this.glbModel !== null;
  }

  setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    this.headBeamGroup.visible = on;
    for (const s of this.headLights) s.intensity = on ? 65 : 0;
    this.headBulbMat.emissiveIntensity = on ? 3.8 : 0.0;
    const h = this.group.getObjectByName('vaz_optics');
    h?.traverse((o) => {
      if (o.name === 'vaz_head_bulb') o.visible = on;
    });
  }

  get headlights(): boolean {
    return this.headlightsOn;
  }

  setSpawn(x: number, y: number, z: number, yawRad: number): void {
    this.spawnPos.set(x, y, z);
    this.spawnYaw = yawRad;
    this.reset();
  }

  reset(x?: number, y?: number, z?: number, yawRad?: number): void {
    const px = x ?? this.spawnPos.x;
    const py = (y ?? this.spawnPos.y) + 0.62;
    const pz = z ?? this.spawnPos.z;
    const yaw = yawRad ?? this.spawnYaw;
    this.chassisBody.position.set(px, py, pz);
    this.chassisBody.velocity.set(0, 0, 0);
    this.chassisBody.angularVelocity.set(0, 0, 0);
    this.chassisBody.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), yaw);
    this.chassisBody.wakeUp();
  }

  applyControls(input: VehicleInput, dt: number): void {
    const vel = this.chassisBody.velocity;
    const q = this.chassisBody.quaternion;

    const forward = new CANNON.Vec3(0, 0, 1);
    const right = new CANNON.Vec3(1, 0, 0);
    q.vmult(forward, forward);
    q.vmult(right, right);

    const forwardSpeed = vel.dot(forward);
    const lateralSpeed = vel.dot(right);
    const speedMs = Math.hypot(vel.x, vel.z);

    const steerLimit = THREE.MathUtils.lerp(0.54, 0.24, Math.min(1, speedMs / 28));
    const targetSteer = input.steer * steerLimit;
    this.vehicle.setSteeringValue(targetSteer, 0);
    this.vehicle.setSteeringValue(targetSteer, 1);

    // Animate baked GLB wheel spin & front-wheel steering in vertex shader!
    this.wheelSpinRad += (forwardSpeed / 0.31) * dt;
    this.wheelSteerRad += (targetSteer - this.wheelSteerRad) * Math.min(1, dt * 12);
    this.wheelUniforms.uWheelSpin.value = this.wheelSpinRad;
    this.wheelUniforms.uWheelSteer.value = this.wheelSteerRad;

    const maxForwardSpeed = 36.0;
    const maxReverseSpeed = 11.0;
    let engineForce = 0;
    let serviceBrake = 0;
    let isRev = false;

    if (input.forward > 0.01) {
      if (forwardSpeed < -0.8) {
        serviceBrake = 40 * input.forward;
      } else {
        const taper = Math.max(0.22, 1.0 - Math.max(0, forwardSpeed) / maxForwardSpeed);
        engineForce = -5200 * input.forward * taper;
      }
      this.lastGear = forwardSpeed < 6 ? '1' : forwardSpeed < 13 ? '2' : forwardSpeed < 20 ? '3' : '4';
    } else if (input.brake > 0.01) {
      if (forwardSpeed > 0.7) {
        serviceBrake = 44 * input.brake;
      } else if (forwardSpeed > -maxReverseSpeed) {
        engineForce = 2600 * input.brake;
        isRev = true;
        this.lastGear = 'R';
      }
    } else if (speedMs < 0.8) {
      this.lastGear = 'N';
    }

    this.vehicle.applyEngineForce(engineForce, 2);
    this.vehicle.applyEngineForce(engineForce, 3);
    this.vehicle.applyEngineForce(0, 0);
    this.vehicle.applyEngineForce(0, 1);

    // Simple, effortless RWD winter sideways slide ("бочком" with W+A/D or Space!)
    const frontGrip = 2.85;
    const powerSlide = input.forward > 0.3 && Math.abs(input.steer) > 0.2;
    const rearGrip = input.handbrake ? 0.92 : powerSlide ? 1.52 : 2.2;
    this.vehicle.wheelInfos[0].frictionSlip = frontGrip;
    this.vehicle.wheelInfos[1].frictionSlip = frontGrip;
    this.vehicle.wheelInfos[2].frictionSlip = rearGrip;
    this.vehicle.wheelInfos[3].frictionSlip = rearGrip;

    this.vehicle.setBrake(serviceBrake * 1.15, 0);
    this.vehicle.setBrake(serviceBrake * 1.15, 1);
    const rearHandbrake = input.handbrake ? 14 : 0;
    this.vehicle.setBrake(Math.max(serviceBrake * 0.8, rearHandbrake), 2);
    this.vehicle.setBrake(Math.max(serviceBrake * 0.8, rearHandbrake), 3);

    const slipAbs = Math.abs(lateralSpeed);
    this.currentDriftDeg =
      speedMs > 2.2
        ? Math.min(89, (Math.atan2(slipAbs, Math.max(0.5, Math.abs(forwardSpeed))) * 180) / Math.PI)
        : 0;
    this.isBrakingNow = serviceBrake > 1 || input.handbrake;
    this.isHandbrakingNow = input.handbrake;

    // Optics glow (multi-chamber taillights + subtle tarmac red reflection + license plate glow!)
    const showTail = this.isBrakingNow || this.headlightsOn;
    this.brakeBulbMat.emissiveIntensity = this.isBrakingNow ? 4.0 : this.headlightsOn ? 1.6 : 0.0;
    this.amberBulbMat.emissiveIntensity = this.headlightsOn ? 0.65 : 0.0;
    this.plateLightMat.emissiveIntensity = this.headlightsOn ? 1.6 : 0.0;
    this.rearHaloMat.opacity = this.isBrakingNow ? 0.58 : this.headlightsOn ? 0.34 : 0.0;
    this.rearGlowLight.intensity = this.isBrakingNow ? 7.5 : this.headlightsOn ? 3.8 : 0.0;
    this.reverseBulbMat.emissiveIntensity = isRev ? 3.5 : 0.0;
    const opt = this.group.getObjectByName('vaz_optics');
    opt?.traverse((o) => {
      if (o.name === 'vaz_tail_bulb') o.visible = showTail;
      if (o.name === 'vaz_rev_bulb') o.visible = isRev;
    });

    // Clean left-bottom cold-weather exhaust steam (never smudges over right taillight!)
    this.steamTimer += dt;
    const emitInterval = input.forward > 0.2 ? 0.036 : 0.075;
    if (this.steamTimer >= emitInterval) {
      this.steamTimer = 0;
      const pipe = new THREE.Vector3(-0.46, -0.35, -2.14);
      pipe.applyQuaternion(this.group.quaternion).add(this.group.position);
      const idx = this.steamCursor * 3;
      this.steamPositions[idx] = pipe.x + (Math.random() - 0.5) * 0.05;
      this.steamPositions[idx + 1] = pipe.y;
      this.steamPositions[idx + 2] = pipe.z + (Math.random() - 0.5) * 0.05;
      this.steamVel[idx] = -forward.x * (1.4 + input.forward * 1.3) - right.x * 0.25 + (Math.random() - 0.5) * 0.32;
      this.steamVel[idx + 1] = 0.28 + Math.random() * 0.28;
      this.steamVel[idx + 2] = -forward.z * (1.4 + input.forward * 1.3) - right.z * 0.25 + (Math.random() - 0.5) * 0.32;
      const maxL = 0.9 + Math.random() * 0.45;
      this.steamLife[this.steamCursor] = maxL;
      this.steamMaxLife[this.steamCursor] = maxL;
      this.steamLifeNorm[this.steamCursor] = 1.0;
      this.steamCursor = (this.steamCursor + 1) % this.steamLife.length;
    }
    this.updateParticles(this.steamPositions, this.steamVel, this.steamLife, this.exhaustSteam, dt, 0.24, this.steamLifeNorm, this.steamMaxLife);

    // Snow spray from rear wheels
    if (speedMs > 4.5 || slipAbs > 2.0) {
      const emit = input.handbrake || slipAbs > 2.0 ? 2 : 1;
      for (let e = 0; e < emit; e++) {
        for (const wi of [2, 3]) {
          const wt = this.vehicle.wheelInfos[wi].worldTransform;
          const idx = this.sprayCursor * 3;
          this.sprayPositions[idx] = wt.position.x + (Math.random() - 0.5) * 0.28;
          this.sprayPositions[idx + 1] = wt.position.y - 0.2;
          this.sprayPositions[idx + 2] = wt.position.z + (Math.random() - 0.5) * 0.28;
          this.sprayVel[idx] = -vel.x * 0.2 + (Math.random() - 0.5) * 1.6;
          this.sprayVel[idx + 1] = 0.8 + Math.random() * 1.4;
          this.sprayVel[idx + 2] = -vel.z * 0.2 + (Math.random() - 0.5) * 1.6;
          this.sprayLife[this.sprayCursor] = 0.5 + Math.random() * 0.3;
          this.sprayCursor = (this.sprayCursor + 1) % this.sprayLife.length;
        }
      }
    }
    this.updateParticles(this.sprayPositions, this.sprayVel, this.sprayLife, this.snowSpray, dt, -3.2);
  }

  private updateParticles(
    pos: Float32Array,
    vel: Float32Array,
    life: Float32Array,
    pts: THREE.Points,
    dt: number,
    gravityY: number,
    lifeNorm?: Float32Array,
    maxLife?: Float32Array
  ): void {
    for (let i = 0; i < life.length; i++) {
      if (life[i] > 0) {
        life[i] -= dt;
        const idx = i * 3;
        pos[idx] += vel[idx] * dt;
        pos[idx + 1] += vel[idx + 1] * dt;
        pos[idx + 2] += vel[idx + 2] * dt;
        vel[idx + 1] += gravityY * dt;
        if (life[i] <= 0) {
          pos[idx + 1] = -999;
          if (lifeNorm) lifeNorm[i] = 0;
        } else if (lifeNorm && maxLife) {
          lifeNorm[i] = life[i] / Math.max(0.01, maxLife[i]);
        }
      }
    }
    pts.geometry.attributes.position.needsUpdate = true;
    if (lifeNorm) pts.geometry.attributes.aLifeNorm.needsUpdate = true;
  }

  readonly lastWheelHits: Array<{ hit: boolean; x: number; y: number; z: number }> = [
    { hit: false, x: 0, y: 0, z: 0 },
    { hit: false, x: 0, y: 0, z: 0 },
    { hit: false, x: 0, y: 0, z: 0 },
    { hit: false, x: 0, y: 0, z: 0 },
  ];

  syncVisuals(): void {
    this.group.position.set(
      this.chassisBody.position.x,
      this.chassisBody.position.y,
      this.chassisBody.position.z
    );
    this.group.quaternion.set(
      this.chassisBody.quaternion.x,
      this.chassisBody.quaternion.y,
      this.chassisBody.quaternion.z,
      this.chassisBody.quaternion.w
    );
    this.group.updateMatrixWorld(true);

    // IMPORTANT: Read wi.isInContact BEFORE calling updateWheelTransform(i), because
    // cannon-es updateWheelTransformWorld() resets wheel.isInContact = false!
    let contacts = 0;
    let sumLocalContactY = 0;
    for (let i = 0; i < 4; i++) {
      const wi = this.vehicle.wheelInfos[i];
      const lh = this.lastWheelHits[i];
      lh.hit = wi.isInContact;
      if (wi.isInContact) {
        contacts++;
        lh.x = wi.raycastResult.hitPointWorld.x;
        lh.y = wi.raycastResult.hitPointWorld.y;
        lh.z = wi.raycastResult.hitPointWorld.z;
        sumLocalContactY += lh.y - this.chassisBody.position.y;
      }
      this.vehicle.updateWheelTransform(i);
    }
    this.wheelContacts = contacts;

    // One-shot mathematically exact tire-to-road auto-calibration (ZERO floating, ZERO sinking!)
    if (this.glbModel && !this.groundCalibrated && contacts >= 3) {
      const avgContactLocalY = sumLocalContactY / contacts;
      const worldBox = new THREE.Box3().setFromObject(this.glbModel);
      const worldMinY = worldBox.min.y;
      const localMinY = worldMinY - this.chassisBody.position.y;
      // Exact terrain diagonal now matches CANNON.Heightfield -> road surface sits at +0.07m above ground!
      const roadOffset = 0.065;
      const deltaY = avgContactLocalY + roadOffset - localMinY;
      this.glbModel.position.y += deltaY;
      this.lastTireGapCm = Number(((avgContactLocalY + roadOffset - (localMinY + deltaY)) * 100).toFixed(1));
      this.groundCalibrated = true;
      this.attachPlatesAndLights(avgContactLocalY + roadOffset);
      console.log('VAZ-2107 auto-grounded:', {
        contacts,
        avgContactLocalY: avgContactLocalY.toFixed(3),
        worldMinY: worldMinY.toFixed(3),
        chassisY: this.chassisBody.position.y.toFixed(3),
        deltaApplied: deltaY.toFixed(3),
        tireGapCm: this.lastTireGapCm,
      });
    }

    // Pin soft AO contact shadow cleanly on top of the winter road directly beneath the car
    const gx = this.chassisBody.position.x;
    const gz = this.chassisBody.position.z;
    const gy = this.heightmap.getHeight(gx, gz);
    const fwd = new CANNON.Vec3(0, 0, 1);
    this.chassisBody.quaternion.vmult(fwd, fwd);
    const yaw = Math.atan2(fwd.x, fwd.z);
    this.contactShadow.position.set(gx, gy + 0.085, gz);
    this.contactShadow.rotation.y = yaw;
  }

  getTelemetry(): VehicleTelemetry {
    const v = this.chassisBody.velocity;
    const speedKmh = Math.hypot(v.x, v.z) * 3.6;
    const fwd = new CANNON.Vec3(0, 0, 1);
    this.chassisBody.quaternion.vmult(fwd, fwd);
    const yaw = Math.atan2(fwd.x, fwd.z);
    const rpm = Math.min(6200, Math.round(900 + ((speedKmh % 36) / 36) * 4400));
    return {
      speedKmh,
      rpm,
      gear: this.lastGear,
      driftAngleDeg: this.currentDriftDeg,
      isBraking: this.isBrakingNow,
      isHandbraking: this.isHandbrakingNow,
      headlightsOn: this.headlightsOn,
      position: this.group.position.clone(),
      yaw,
      wheelContacts: this.wheelContacts,
      tireGapCm: this.lastTireGapCm,
    };
  }
}
