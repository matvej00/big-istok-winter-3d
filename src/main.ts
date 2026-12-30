import './styles/main.css';
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import type { WorldManifest } from './types/world';
import { Heightmap } from './world/Heightmap';
import { SurfaceLibrary } from './world/SurfaceLibrary';
import { TerrainSystem } from './world/TerrainSystem';
import { TreeLibrary } from './world/TreeLibrary';
import { LightingSystem, type TimeOfDay } from './engine/LightingSystem';
import { PlanarRoadReflector } from './engine/PlanarRoadReflector';
import { WorldManager } from './world/WorldManager';
import { TrafficSystem } from './world/TrafficSystem';
import { PedestrianSystem } from './world/PedestrianSystem';
import { Vaz2107Vehicle, type VehicleInput, type VehicleTelemetry } from './vehicle/Vaz2107Vehicle';
import { TireTrackSystem } from './vehicle/TireTrackSystem';
import { WinterAudio } from './audio/WinterAudio';
import { HudManager } from './ui/HudManager';
import { Minimap } from './ui/Minimap';
import { assetUrl, isMobileViewport } from './utils/yield';
import { fetchWithRetry, formatNetError, setNetProgressListener } from './utils/net';

function setBootProgress(msg: string): void {
  const btn = document.getElementById('btn-play');
  if (btn && (btn as HTMLButtonElement).disabled) btn.textContent = msg;
}

type CameraMode = 'chase' | 'hood' | 'orbit';

declare global {
  interface Window {
    __GAME_DEBUG__?: {
      ready: boolean;
      vazLoaded: boolean;
      enterGame: () => void;
      getTelemetry: () => VehicleTelemetry;
      getRenderStats: () => { calls: number; triangles: number; geometries: number; textures: number };
      getUpY: () => number;
      setInputOverride: (inp: Partial<VehicleInput> | null) => void;
      setTime: (t: TimeOfDay) => void;
      setCameraMode: (m: CameraMode) => void;
      setOrbitPose: (yaw: number, dist: number, height: number) => void;
      teleport: (x: number, z: number, yaw?: number) => Promise<void>;
      openMap: () => void;
      resetCar: () => void;
      stepPhysics: (seconds: number) => void;
      getSurfaceCount: () => number;
      getLandmarks: () => WorldManifest['landmarks'];
      getStreetName: () => string;
      getTrafficCount: () => number;
      getPedestrianCount: () => number;
      getTireTrackSegments: () => number;
    };
  }
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const mobile = isMobileViewport();

  // 1. Renderer setup (ACES Filmic + crisp shadows)
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !mobile,
    powerPreference: 'high-performance',
  });
  let currentQuality: 'auto' | 'mobile' | 'high' = 'auto';
  const applyQuality = (q: 'auto' | 'mobile' | 'high') => {
    currentQuality = q;
    const isLow = q === 'mobile' || (q === 'auto' && mobile);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isLow ? 1.15 : 2.0));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = !isLow;
    if (isLow) renderer.shadowMap.needsUpdate = true;
  };
  applyQuality('auto');
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // 2. Scene & camera (near=0.5 prevents distant z-fighting)
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.5, 2250);

  // 3. Physics world (cannon-es)
  const world = new CANNON.World();
  world.gravity.set(0, -9.81, 0);
  world.broadphase = new CANNON.SAPBroadphase(world);
  world.defaultContactMaterial.friction = 0.25;
  world.defaultContactMaterial.restitution = 0.06;

  // 4. Load real Bolshoy Istok manifest, unified heightmap, photo PBR facades, trees & roads in parallel!
  setNetProgressListener((done, total) => {
    if (total > 1) setBootProgress(`Загрузка ${done}/${total}…`);
  });
  setBootProgress('Загружаю карту посёлка…');
  const manifest = (await fetchWithRetry(assetUrl('data/world/manifest.json'), {
    responseType: 'json',
    retries: 4,
    timeoutMs: 15000,
  })) as WorldManifest;

  setBootProgress('Загружаю фасады и дороги…');
  const [heightmap, surfaces, trees] = await Promise.all([
    Heightmap.load(manifest.heightmap),
    SurfaceLibrary.create(renderer, mobile),
    TreeLibrary.create(Math.min(8, renderer.capabilities.getMaxAnisotropy())),
  ]);
  const terrain = await TerrainSystem.create(heightmap, renderer, mobile);
  const lighting = new LightingSystem(scene, renderer, camera, mobile);
  const reflector = new PlanarRoadReflector(mobile);
  terrain.bindPlanarReflector(reflector, mobile ? 0.62 : 0.88);
  const worldMgr = new WorldManager(scene, world, manifest, terrain, surfaces, trees, lighting);
  worldMgr.buildTerrainPhysics();
  const traffic = new TrafficSystem(scene, heightmap);
  const pedestrians = new PedestrianSystem(scene, heightmap, mobile);
  const tireTracks = new TireTrackSystem(scene);
  const audio = new WinterAudio();

  // Bind live CubeCamera reflection probe to wet winter roads!
  terrain.setEnvironmentMap(lighting.cubeRT.texture);

  // 5. Real OSM ул. Ленина spawn (heading East past ЦКД, Мемориал, real Ural houses, towards Church vista!)
  setBootProgress('Собираю улицы и машины…');
  const spawnX = -29.1;
  const spawnZ = -36.2;
  const spawnYaw = 1.65;
  const lodData = await worldMgr.init();
  await Promise.all([
    worldMgr.ensureAreaLoaded(spawnX, spawnZ),
    traffic.init(lodData, lighting.cubeRT.texture),
  ]);

  // 6. Spawn photorealistic VAZ-2107 with auto-grounded tires & live clearcoat reflections!
  const car = new Vaz2107Vehicle(world, scene, heightmap);
  car.setEnvironmentMap(lighting.cubeRT.texture);
  const spawnY = heightmap.getHeight(spawnX, spawnZ);
  car.setSpawn(spawnX, spawnY, spawnZ, spawnYaw);

  // Settle suspension on boot so start screen car sits flush on the wet tarmac!
  for (let i = 0; i < 45; i++) {
    car.applyControls({ forward: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
    world.step(1 / 60);
  }
  car.syncVisuals();
  lighting.updateReflectionProbe(car.group, car.group.position, true);

  // 7. Camera state (hero framing on start overlay -> chase cam on Поехали)
  let inGame = false;
  let camMode: CameraMode = 'chase';
  const camPos = new THREE.Vector3(spawnX - 9.2, spawnY + 3.2, spawnZ - 1.2);
  const camTarget = new THREE.Vector3(spawnX + 10, spawnY + 1.8, spawnZ + 2.5);
  let driftLead = 0;
  let orbitYaw = 2.4;
  let orbitDist = 6.8;
  let orbitHeight = 2.1;

  // 8. Input & UI
  const keys = new Set<string>();
  let inputOverride: Partial<VehicleInput> | null = null;

  const setTime = (mode: TimeOfDay) => {
    lighting.setTimeOfDay(mode);
    terrain.setEvening(mode === 'evening');
    surfaces.setEvening(mode === 'evening');
    worldMgr.setEvening(mode === 'evening');
    traffic.setEvening(mode === 'evening');
    car.setHeadlights(mode === 'evening');
    lighting.updateReflectionProbe(car.group, car.group.position, true);
    renderer.shadowMap.needsUpdate = true;
  };

  let minimap: Minimap | null = null;
  const teleportTo = async (x: number, z: number, yaw?: number, label?: string) => {
    await worldMgr.ensureAreaLoaded(x, z);
    const ty = heightmap.getHeight(x, z);
    car.reset(x, ty, z, yaw ?? spawnYaw);
    tireTracks.clear();
    for (let i = 0; i < 30; i++) {
      car.applyControls({ forward: 0, brake: 0, steer: 0, handbrake: false }, 1 / 60);
      world.step(1 / 60);
    }
    car.syncVisuals();
    const fwdX = Math.sin(yaw ?? spawnYaw);
    const fwdZ = Math.cos(yaw ?? spawnYaw);
    camPos.set(x - fwdX * 8, ty + 3.3, z - fwdZ * 8);
    camTarget.set(x + fwdX * 4, ty + 1.2, z + fwdZ * 4);
    lighting.updateReflectionProbe(car.group, car.group.position, true);
    renderer.shadowMap.needsUpdate = true;
    hud.setStreet(label ?? worldMgr.getStreetNameAt(x, z));
  };

  const hud = new HudManager({
    onStartGame: () => { inGame = true; audio.init(); },
    onOpenMap: () => minimap?.open(),
    onToggleTime: (t) => setTime(t),
    onToggleCamera: () => {
      camMode = camMode === 'chase' ? 'hood' : camMode === 'hood' ? 'orbit' : 'chase';
    },
    onToggleHeadlights: () => car.setHeadlights(!car.headlights),
    onToggleAudio: () => { audio.init(); return audio.toggleMute(); },
    onResetCar: () => void teleportTo(spawnX, spawnZ, spawnYaw, 'улица Ленина'),
    onQualityChange: (q) => applyQuality(q),
  });

  if (lodData) {
    minimap = new Minimap(lodData, manifest.landmarks, (x, z, yaw, label) => {
      void teleportTo(x, z, yaw, label);
    });
  }

  // Mark start button ready!
  setNetProgressListener(null);
  hud.setReady();
  hud.setStreet(worldMgr.getStreetNameAt(spawnX, spawnZ));

  // Keyboard bindings
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'KeyC') {
      camMode = camMode === 'chase' ? 'hood' : camMode === 'hood' ? 'orbit' : 'chase';
    } else if (e.code === 'KeyL') {
      car.setHeadlights(!car.headlights);
    } else if (e.code === 'KeyU') {
      audio.init();
      audio.toggleMute();
    } else if (e.code === 'KeyH') {
      audio.init();
      audio.setHorn(true);
      pedestrians.onPlayerHorn(car.group.position);
    } else if (e.code === 'KeyR') {
      void teleportTo(spawnX, spawnZ, spawnYaw, 'улица Ленина');
    } else if (e.code === 'KeyM') {
      minimap?.open();
    } else if (e.code === 'Escape') {
      const dlg = document.getElementById('menu-dialog') as HTMLDialogElement | null;
      if (dlg && !dlg.open) dlg.showModal();
    }
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.code === 'KeyH') audio.setHorn(false);
  });
  window.addEventListener('blur', () => audio.setHorn(false));

  // Orbit drag
  let dragging = false;
  let lastPtrX = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (camMode === 'orbit') { dragging = true; lastPtrX = e.clientX; }
  });
  window.addEventListener('pointermove', (e) => {
    if (dragging && camMode === 'orbit') {
      orbitYaw -= (e.clientX - lastPtrX) * 0.008;
      lastPtrX = e.clientX;
    }
  });
  window.addEventListener('pointerup', () => { dragging = false; });

  const onResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyQuality(currentQuality);
    renderer.setSize(w, h, false);
    lighting.onResize(w, h);
  };
  window.addEventListener('resize', onResize);

  let paused = document.hidden;
  document.addEventListener('visibilitychange', () => {
    paused = document.hidden;
    if (!paused) lastTime = performance.now();
  });

  // Expose debug handle for automated Playwright visual/physics/FPS verification
  window.__GAME_DEBUG__ = {
    ready: true,
    get vazLoaded() { return car.isModelLoaded; },
    enterGame: () => { inGame = true; hud.enterGame(); },
    getTelemetry: () => car.getTelemetry(),
    getRenderStats: () => ({
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
    }),
    getUpY: () => {
      const up = new CANNON.Vec3(0, 1, 0);
      car.chassisBody.quaternion.vmult(up, up);
      return up.y;
    },
    setInputOverride: (inp) => { inputOverride = inp; },
    setTime: (t) => { setTime(t); hud.syncTimeLabel(t); },
    setCameraMode: (m) => { camMode = m; },
    setOrbitPose: (yaw, dist, height) => { camMode = 'orbit'; orbitYaw = yaw; orbitDist = dist; orbitHeight = height; },
    teleport: async (x, z, yaw) => { await teleportTo(x, z, yaw); },
    openMap: () => minimap?.open(),
    resetCar: () => { void teleportTo(spawnX, spawnZ, spawnYaw, 'улица Ленина'); },
    stepPhysics: (seconds) => {
      const steps = Math.max(1, Math.round(seconds / (1 / 60)));
      for (let i = 0; i < steps; i++) {
        car.applyControls(readInput(), 1 / 60);
        world.step(1 / 60);
        if (i % 3 === 0) {
          car.syncVisuals();
          const t = car.getTelemetry();
          tireTracks.update(car.vehicle, heightmap, t.driftAngleDeg, t.isBraking, car.lastWheelHits);
        }
      }
      car.syncVisuals();
    },
    getSurfaceCount: () => surfaces.totalSurfaces,
    getLandmarks: () => manifest.landmarks,
    getStreetName: () => worldMgr.getStreetNameAt(car.group.position.x, car.group.position.z),
    getTrafficCount: () => traffic.count,
    getPedestrianCount: () => pedestrians.count,
    getTireTrackSegments: () => tireTracks.segmentCount,
  };

  function readInput(): VehicleInput {
    const base: VehicleInput = {
      forward: inGame && (keys.has('KeyW') || keys.has('ArrowUp') || hud.touch.gas) ? 1 : 0,
      brake: inGame && (keys.has('KeyS') || keys.has('ArrowDown') || hud.touch.brake) ? 1 : 0,
      steer: inGame ? ((keys.has('KeyA') || keys.has('ArrowLeft') || hud.touch.left ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') || hud.touch.right ? 1 : 0)) : 0,
      handbrake: inGame && (keys.has('Space') || hud.touch.handbrake),
    };
    if (inputOverride) {
      return {
        forward: inputOverride.forward ?? base.forward,
        brake: inputOverride.brake ?? base.brake,
        steer: inputOverride.steer ?? base.steer,
        handbrake: inputOverride.handbrake ?? base.handbrake,
      };
    }
    return base;
  }

  let lastTime = performance.now();
  let streetTick = 0;
  let shadowFrame = 0;
  const fixedStep = 1 / 60;
  const desiredCam = new THREE.Vector3();
  const lookVec = new THREE.Vector3();
  const fwdVec = new THREE.Vector3();

  function animate(now: number): void {
    requestAnimationFrame(animate);
    if (paused) return;
    shadowFrame++;
    if (!renderer.shadowMap.autoUpdate && (shadowFrame <= 3 || shadowFrame % 4 === 1)) {
      renderer.shadowMap.needsUpdate = true;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    const input = readInput();
    car.applyControls(input, dt);
    world.step(fixedStep, dt, mobile ? 2 : 4);
    car.syncVisuals();

    const tel = car.getTelemetry();
    if (inGame) {
      tireTracks.update(car.vehicle, heightmap, tel.driftAngleDeg, tel.isBraking, car.lastWheelHits);
    }
    fwdVec.set(Math.sin(tel.yaw), 0, Math.cos(tel.yaw));

    if (!inGame) {
      // Hero framing over real winter ул. Ленина with gentle breathing sway
      const sway = Math.sin(now * 0.00035) * 0.7;
      camera.position.set(tel.position.x - fwdVec.x * 7.4 + sway, tel.position.y + 2.35, tel.position.z - fwdVec.z * 7.4 + 1.8);
      camera.lookAt(tel.position.x + fwdVec.x * 16, tel.position.y + 1.9, tel.position.z + fwdVec.z * 16);
    } else if (camMode === 'chase') {
      // Dynamic speed FOV warp (56° idle -> 62.5° at >= 85 km/h)
      const targetFov = 56 + Math.min(6.5, (tel.speedKmh / 85) * 6.5);
      if (Math.abs(targetFov - camera.fov) > 0.05) {
        camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-5.0 * dt));
        camera.updateProjectionMatrix();
      }
      // Velocity-slip lateral drift lead camera feel while sliding "бочком"
      const slipBoost = Math.min(1.0, tel.driftAngleDeg / 38);
      const targetLead = input.steer * (Math.min(1.4, tel.speedKmh * 0.036) + slipBoost * 0.65);
      driftLead += (THREE.MathUtils.clamp(targetLead, -1.9, 1.9) - driftLead) * (1 - Math.exp(-5.5 * dt));
      const rightX = -fwdVec.z;
      const rightZ = fwdVec.x;

      const dist = 6.9 + Math.min(2.4, tel.speedKmh * 0.022);
      desiredCam.copy(tel.position).addScaledVector(fwdVec, -dist);
      desiredCam.x += rightX * driftLead * 0.55;
      desiredCam.z += rightZ * driftLead * 0.55;
      desiredCam.y += 2.65;
      const gAtCam = heightmap.getHeight(desiredCam.x, desiredCam.z) + 1.1;
      if (desiredCam.y < gAtCam) desiredCam.y = gAtCam;
      camPos.lerp(desiredCam, 1 - Math.exp(-8.0 * dt));
      lookVec.copy(tel.position).addScaledVector(fwdVec, 5.2);
      lookVec.x -= rightX * driftLead * 0.35;
      lookVec.z -= rightZ * driftLead * 0.35;
      lookVec.y += 1.05;
      camTarget.lerp(lookVec, 1 - Math.exp(-10.5 * dt));
      camera.position.copy(camPos);
      camera.lookAt(camTarget);
    } else if (camMode === 'hood') {
      desiredCam.copy(tel.position).addScaledVector(fwdVec, 0.45);
      desiredCam.y += 1.12;
      lookVec.copy(tel.position).addScaledVector(fwdVec, 20);
      lookVec.y += 0.92;
      camera.position.copy(desiredCam);
      camera.lookAt(lookVec);
    } else {
      const ox = tel.position.x + Math.sin(tel.yaw + orbitYaw) * orbitDist;
      const oz = tel.position.z + Math.cos(tel.yaw + orbitYaw) * orbitDist;
      const oy = Math.max(heightmap.getHeight(ox, oz) + 0.5, tel.position.y + orbitHeight);
      camera.position.set(ox, oy, oz);
      camera.lookAt(tel.position.x, tel.position.y + 0.55, tel.position.z);
    }

    worldMgr.update(now * 0.001, tel.position.x, tel.position.z);
    traffic.update(dt, tel.position);
    pedestrians.update(dt, tel.position);
    if (inGame) audio.update(tel, input.forward, now * 0.001);
    lighting.update(dt, camera.position);
    lighting.updateReflectionProbe(car.group, tel.position, false);
    // Real-time planar mirror reflections on wet glossy winter roads!
    const roadPlaneY = heightmap.getHeight(tel.position.x, tel.position.z) + 0.075;
    const hidden = worldMgr.getReflectionHiddenMeshes();
    hidden.push(car.contactShadow, car.headBeamGroup, lighting.snowParticles, lighting.groundDriftParticles, ...traffic.getReflectionHiddenMeshes());
    reflector.update(renderer, scene, camera, roadPlaneY, hidden);
    lighting.render(camera);

    if (inGame) {
      hud.update(tel, dt, renderer.info.render.calls);
      minimap?.update(tel.position.x, tel.position.z, tel.yaw);
      streetTick += dt;
      if (streetTick > 0.65) {
        streetTick = 0;
        hud.setStreet(worldMgr.getStreetNameAt(tel.position.x, tel.position.z));
      }
    }
  }

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Fatal boot error:', err);
  const btn = document.getElementById('btn-play') as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Сеть/VPN: нажми, чтобы повторить';
    btn.title = formatNetError(err);
    btn.onclick = () => window.location.reload();
  }
});
