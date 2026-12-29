import './styles/main.css';
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import type { WorldManifest } from './types/world';
import { Heightmap } from './world/Heightmap';
import { SurfaceLibrary } from './world/SurfaceLibrary';
import { TerrainSystem } from './world/TerrainSystem';
import { LightingSystem, type TimeOfDay } from './engine/LightingSystem';
import { MainSquareBuilder } from './world/MainSquareBuilder';
import { Vaz2107Vehicle, type VehicleInput, type VehicleTelemetry } from './vehicle/Vaz2107Vehicle';
import { HudManager } from './ui/HudManager';
import { assetUrl, isMobileViewport } from './utils/yield';

type CameraMode = 'chase' | 'hood' | 'orbit';

declare global {
  interface Window {
    __GAME_DEBUG__?: {
      ready: boolean;
      vazLoaded: boolean;
      getTelemetry: () => VehicleTelemetry;
      getRenderStats: () => { calls: number; triangles: number; geometries: number; textures: number };
      getUpY: () => number;
      setInputOverride: (inp: Partial<VehicleInput> | null) => void;
      setTime: (t: TimeOfDay) => void;
      setCameraMode: (m: CameraMode) => void;
      resetCar: () => void;
      setOrbitPose: (yaw: number, dist: number, height: number) => void;
      stepPhysics: (seconds: number) => void;
      getSurfaceCount: () => number;
      getLandmarks: () => WorldManifest['landmarks'];
    };
  }
}

async function bootstrap(): Promise<void> {
  const loaderEl = document.getElementById('loader')!;
  const loaderText = document.getElementById('loader-text')!;
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const mobile = isMobileViewport();

  // 1. Renderer setup
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !mobile,
    powerPreference: 'high-performance',
  });
  let currentQuality: 'auto' | 'mobile' | 'high' = 'auto';
  const applyQuality = (q: 'auto' | 'mobile' | 'high') => {
    currentQuality = q;
    const isLow = q === 'mobile' || (q === 'auto' && mobile);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isLow ? 1.35 : 2.0));
    renderer.shadowMap.enabled = true;
  };
  applyQuality('auto');
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // 2. Scene & camera (near=0.5 prevents distant z-fighting!)
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.5, 2200);
  camera.position.set(14, 6, -42);

  // 3. Physics world (cannon-es)
  const world = new CANNON.World();
  world.gravity.set(0, -9.81, 0);
  world.broadphase = new CANNON.SAPBroadphase(world);
  world.defaultContactMaterial.friction = 0.25;
  world.defaultContactMaterial.restitution = 0.08;

  // 4. Load real Bolshoy Istok manifest & heightmap
  loaderText.textContent = 'Загружаем карту высот и контуры Большого Истока…';
  const manRes = await fetch(assetUrl('data/world/manifest.json'));
  if (!manRes.ok) throw new Error(`manifest HTTP ${manRes.status}`);
  const manifest = (await manRes.json()) as WorldManifest;

  const heightmap = await Heightmap.load(manifest.heightmap);
  const lighting = new LightingSystem(scene, renderer, mobile);
  const surfaces = new SurfaceLibrary(renderer);
  const terrain = new TerrainSystem(heightmap, renderer);
  const squareBuilder = new MainSquareBuilder(scene, world, terrain, surfaces, lighting);
  squareBuilder.buildTerrainPhysics(manifest);

  // 5. Build distant town silhouette + preload props + Main Square real OSM chunks
  loaderText.textContent = `Строим Главную площадь и ${surfaces.totalSurfaces} поверхностей домов…`;
  await squareBuilder.preloadProps();
  await Promise.all([
    squareBuilder.loadDistantHorizon(),
    squareBuilder.buildPrototypeSquare(manifest),
  ]);

  // 6. Spawn playable VAZ-2107 cleanly in the right-hand lane of ul. Lenina facing West past Main Square
  loaderText.textContent = 'Ставим ВАЗ-2107 на Главную площадь…';
  const car = new Vaz2107Vehicle(world, scene);
  const sq = manifest.landmarks.find((l) => l.id === 'square')!;
  const spawnX = 18.0;
  const spawnZ = -38.0;
  const spawnYaw = -Math.PI * 0.5; // -X West along ul. Lenina toward CKD & Memorial vista
  const spawnY = heightmap.getHeight(spawnX, spawnZ) + 0.25;
  car.setSpawn(spawnX, spawnY, spawnZ, spawnYaw);

  // 7. Camera state
  let camMode: CameraMode = 'chase';
  const camPos = new THREE.Vector3(spawnX + 9, spawnY + 4.2, spawnZ + 2);
  const camTarget = new THREE.Vector3(spawnX - 4, spawnY + 1.4, spawnZ + 6);
  let orbitYaw = 0.7;
  let orbitDist = 7.4;
  let orbitHeight = 2.6;
  void sq;

  // 8. Input state
  const keys = new Set<string>();
  let inputOverride: Partial<VehicleInput> | null = null;

  const setTime = (mode: TimeOfDay) => {
    lighting.setTimeOfDay(mode);
    surfaces.setEvening(mode === 'evening');
    squareBuilder.setEvening(mode === 'evening');
    car.setHeadlights(mode === 'evening');
  };

  const hud = new HudManager({
    onToggleTime: (t) => setTime(t),
    onToggleCamera: () => {
      camMode = camMode === 'chase' ? 'hood' : camMode === 'hood' ? 'orbit' : 'chase';
    },
    onToggleHeadlights: () => car.setHeadlights(!car.headlights),
    onResetCar: () => car.reset(),
    onQualityChange: (q) => applyQuality(q),
  });

  // Keyboard bindings
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'KeyC') {
      camMode = camMode === 'chase' ? 'hood' : camMode === 'hood' ? 'orbit' : 'chase';
    } else if (e.code === 'KeyL') {
      car.setHeadlights(!car.headlights);
    } else if (e.code === 'KeyR') {
      car.reset();
    } else if (e.code === 'Escape') {
      const dlg = document.getElementById('menu-dialog') as HTMLDialogElement | null;
      if (dlg && !dlg.open) dlg.showModal();
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));

  // Orbit drag on canvas
  let dragging = false;
  let lastPtrX = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (camMode === 'orbit') {
      dragging = true;
      lastPtrX = e.clientX;
    }
  });
  window.addEventListener('pointermove', (e) => {
    if (dragging && camMode === 'orbit') {
      orbitYaw -= (e.clientX - lastPtrX) * 0.008;
      lastPtrX = e.clientX;
    }
  });
  window.addEventListener('pointerup', () => { dragging = false; });

  // Resize handler
  const onResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyQuality(currentQuality);
    renderer.setSize(w, h, false);
  };
  window.addEventListener('resize', onResize);

  // Pause rendering when tab hidden (modern-web-guidance efficient-background-processing)
  let paused = document.hidden;
  document.addEventListener('visibilitychange', () => {
    paused = document.hidden;
    if (!paused) lastTime = performance.now();
  });

  // Hide loader smoothly
  hud.setStatus(`OSM: ${manifest.stats.buildings} домов · ${surfaces.totalSurfaces} поверхн. · рельеф ${manifest.heightmap.originElevASL}м`);
  loaderEl.classList.add('hidden');
  setTimeout(() => { loaderEl.style.display = 'none'; }, 500);

  // Expose debug handle for automated Playwright physics & FPS checks
  window.__GAME_DEBUG__ = {
    ready: true,
    get vazLoaded() { return car.isModelLoaded; },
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
    setTime: (t) => {
      setTime(t);
      const btn = document.getElementById('btn-time-toggle');
      if (btn) {
        btn.textContent = t === 'day' ? '☀ День' : '🌙 Вечер';
        btn.setAttribute('aria-pressed', String(t === 'evening'));
      }
    },
    setCameraMode: (m) => { camMode = m; },
    resetCar: () => car.reset(),
    setOrbitPose: (yaw, dist, height) => {
      camMode = 'orbit';
      orbitYaw = yaw;
      orbitDist = dist;
      orbitHeight = height;
    },
    stepPhysics: (seconds) => {
      const steps = Math.max(1, Math.round(seconds / fixedStep));
      for (let i = 0; i < steps; i++) {
        car.applyControls(readInput(), fixedStep);
        world.step(fixedStep);
      }
      car.syncVisuals();
    },
    getSurfaceCount: () => surfaces.totalSurfaces,
    getLandmarks: () => manifest.landmarks,
  };

  // Main fixed-step simulation + render loop
  const fixedStep = 1 / 60;
  let lastTime = performance.now();
  const desiredCam = new THREE.Vector3();
  const lookVec = new THREE.Vector3();
  const fwdVec = new THREE.Vector3();

  function readInput(): VehicleInput {
    const forwardKey = keys.has('KeyW') || keys.has('ArrowUp') || hud.touch.gas ? 1 : 0;
    const brakeKey = keys.has('KeyS') || keys.has('ArrowDown') || hud.touch.brake ? 1 : 0;
    const leftKey = keys.has('KeyA') || keys.has('ArrowLeft') || hud.touch.left ? 1 : 0;
    const rightKey = keys.has('KeyD') || keys.has('ArrowRight') || hud.touch.right ? 1 : 0;
    const hb = keys.has('Space') || hud.touch.handbrake;
    const base: VehicleInput = {
      forward: forwardKey,
      brake: brakeKey,
      steer: leftKey - rightKey,
      handbrake: hb,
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

  function animate(now: number): void {
    requestAnimationFrame(animate);
    if (paused) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    // Step vehicle controls & physics
    const input = readInput();
    car.applyControls(input, dt);
    world.step(fixedStep, dt, 4);
    car.syncVisuals();

    // Update camera
    const tel = car.getTelemetry();
    fwdVec.set(Math.sin(tel.yaw), 0, Math.cos(tel.yaw));

    if (camMode === 'chase') {
      const dist = 7.4 + Math.min(2.6, tel.speedKmh * 0.025);
      desiredCam.copy(tel.position).addScaledVector(fwdVec, -dist);
      desiredCam.y += 3.15;
      const gAtCam = heightmap.getHeight(desiredCam.x, desiredCam.z) + 1.1;
      if (desiredCam.y < gAtCam) desiredCam.y = gAtCam;
      camPos.lerp(desiredCam, 1 - Math.exp(-7.5 * dt));
      lookVec.copy(tel.position).addScaledVector(fwdVec, 4.2);
      lookVec.y += 1.25;
      camTarget.lerp(lookVec, 1 - Math.exp(-10 * dt));
      camera.position.copy(camPos);
      camera.lookAt(camTarget);
    } else if (camMode === 'hood') {
      desiredCam.copy(tel.position).addScaledVector(fwdVec, 0.45);
      desiredCam.y += 1.18;
      lookVec.copy(tel.position).addScaledVector(fwdVec, 18);
      lookVec.y += 0.95;
      camera.position.copy(desiredCam);
      camera.lookAt(lookVec);
    } else {
      const ox = tel.position.x + Math.sin(tel.yaw + orbitYaw) * orbitDist;
      const oz = tel.position.z + Math.cos(tel.yaw + orbitYaw) * orbitDist;
      const oy = Math.max(heightmap.getHeight(ox, oz) + 0.8, tel.position.y + orbitHeight);
      camera.position.set(ox, oy, oz);
      camera.lookAt(tel.position.x, tel.position.y + 0.85, tel.position.z);
    }

    lighting.update(dt, camera.position);
    renderer.render(scene, camera);

    hud.update(tel, dt, renderer.info.render.calls, renderer.info.render.triangles);
  }

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Fatal boot error:', err);
  const t = document.getElementById('loader-text');
  if (t) t.textContent = `Ошибка загрузки: ${err instanceof Error ? err.message : String(err)}`;
});
