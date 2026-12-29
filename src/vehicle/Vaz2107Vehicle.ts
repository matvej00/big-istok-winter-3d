import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { assetUrl } from '../utils/yield';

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
}

/**
 * Playable VAZ-2107 ("Семёрка") using proven cannon-es RaycastVehicle physics.
 * Tuned for snowy Ural winter streets:
 *  - Responsive rear-wheel drive
 *  - Progressive ABS-like braking without nose-flipping
 *  - Smooth controlled winter drift (dynamic rear lateral friction slip -> NEVER locks dead!)
 */
export class Vaz2107Vehicle {
  readonly group: THREE.Group;
  readonly chassisBody: CANNON.Body;
  readonly vehicle: CANNON.RaycastVehicle;
  readonly wheelMeshes: THREE.Object3D[] = [];
  readonly snowSpray: THREE.Points;

  private headlightsOn = false;
  private readonly headLights: THREE.SpotLight[] = [];
  private readonly headBulbMat: THREE.MeshStandardMaterial;
  private readonly brakeBulbMat: THREE.MeshStandardMaterial;
  private readonly reverseBulbMat: THREE.MeshStandardMaterial;
  private readonly sprayPositions: Float32Array;
  private readonly sprayVel: Float32Array;
  private readonly sprayLife: Float32Array;
  private sprayCursor = 0;
  private lastGear = 'N';
  // Dynamic model alignment: also raise/lower visual offset to stay exact against raycast wheel ground contact
  private glbModel: THREE.Object3D | null = null;
  private glbLocalMinY = 0;

  // Dimensions (real VAZ-2107: 4.145m x 1.62m x 1.446m)
  private readonly spawnPos = new THREE.Vector3();
  private spawnYaw = 0;
  private currentDriftDeg = 0;
  private isBrakingNow = false;
  private isHandbrakingNow = false;

  constructor(world: CANNON.World, scene: THREE.Scene, paintColor?: number) {
    this.group = new THREE.Group();
    this.group.name = 'VAZ_2107';
    scene.add(this.group);

    // Light materials
    this.headBulbMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffeec4,
      emissiveIntensity: 0.2,
      roughness: 0.15,
    });
    this.brakeBulbMat = new THREE.MeshStandardMaterial({
      color: 0x991111,
      emissive: 0xff2211,
      emissiveIntensity: 0.25,
      roughness: 0.2,
    });
    this.reverseBulbMat = new THREE.MeshStandardMaterial({
      color: 0xdadada,
      emissive: 0xffffff,
      emissiveIntensity: 0.0,
      roughness: 0.2,
    });

    // 1. Physics chassis (cannon-es RaycastVehicle, +Z = forward, +X = left, +Y = up)
    const chassisShape = new CANNON.Box(new CANNON.Vec3(0.81, 0.42, 2.02));
    this.chassisBody = new CANNON.Body({
      mass: 1060,
      material: new CANNON.Material('chassis'),
      linearDamping: 0.06,
      angularDamping: 0.22,
    });
    // Raise collision box relative to CoM so CoM sits low (anti-flip stability)
    this.chassisBody.addShape(chassisShape, new CANNON.Vec3(0, 0.34, 0));
    // NOTE: RaycastVehicle.addToWorld(world) adds chassisBody automatically — do NOT add twice!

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
      suspensionRestLength: 0.32,
      frictionSlip: 2.35,
      dampingRelaxation: 2.4,
      dampingCompression: 3.6,
      maxSuspensionForce: 28000,
      rollInfluence: 0.12,
      axleLocal: new CANNON.Vec3(-1, 0, 0),
      chassisConnectionPointLocal: new CANNON.Vec3(0, 0, 0),
      maxSuspensionTravel: 0.24,
      customSlidingRotationalSpeed: -30,
      useCustomSlidingRotationalSpeed: true,
    };

    const track = 0.72;
    const frontZ = 1.24;
    const rearZ = -1.21;
    const mountY = -0.02;

    // Wheel order: 0 FL, 1 FR, 2 RL, 3 RR
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(track, mountY, frontZ) });
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(-track, mountY, frontZ) });
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(track, mountY, rearZ) });
    this.vehicle.addWheel({ ...wheelOptions, chassisConnectionPointLocal: new CANNON.Vec3(-track, mountY, rearZ) });
    this.vehicle.addToWorld(world);

    // 2. Build detailed Russian stamped steel wheels (always cleanly rotating & steering!)
    for (let i = 0; i < 4; i++) {
      const wg = this.createStampedWheel(i % 2 === 0 ? 1 : -1);
      scene.add(wg);
      this.wheelMeshes.push(wg);
    }

    // 3. Fallback crisp visual shell while GLB streams in (replaced once loaded)
    this.addFallbackLightsAndHull(paintColor);

    // 4. Snow spray particle emitter behind rear wheels
    const pCount = 120;
    this.sprayPositions = new Float32Array(pCount * 3);
    this.sprayVel = new Float32Array(pCount * 3);
    this.sprayLife = new Float32Array(pCount);
    for (let i = 0; i < pCount; i++) this.sprayPositions[i * 3 + 1] = -999;
    const spGeo = new THREE.BufferGeometry();
    spGeo.setAttribute('position', new THREE.BufferAttribute(this.sprayPositions, 3));
    const spMat = new THREE.PointsMaterial({
      color: 0xeef5fc,
      size: 0.38,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.snowSpray = new THREE.Points(spGeo, spMat);
    this.snowSpray.frustumCulled = false;
    scene.add(this.snowSpray);

    // Load real CC-BY 4.0 VAZ-2107 GLB
    this.loadGlbModel(paintColor);
  }

  private createStampedWheel(sideSign: number): THREE.Group {
    const g = new THREE.Group();
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1e2125, roughness: 0.88, metalness: 0.06 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xbac3cd, roughness: 0.38, metalness: 0.72 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0x2a2f35, roughness: 0.45, metalness: 0.6 });

    const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.19, 18), tireMat);
    tire.rotation.z = Math.PI * 0.5;
    tire.castShadow = true;
    g.add(tire);

    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.2, 14), rimMat);
    rim.rotation.z = Math.PI * 0.5;
    g.add(rim);

    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.215, 10), capMat);
    hub.rotation.z = Math.PI * 0.5;
    g.add(hub);

    // Ventilation lug marks so rotation is visibly unmistakable
    const lugMat = new THREE.MeshBasicMaterial({ color: 0x262b30 });
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2;
      const lug = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.04, 0.04), lugMat);
      lug.position.set(sideSign * 0.102, Math.cos(a) * 0.125, Math.sin(a) * 0.125);
      g.add(lug);
    }
    return g;
  }

  private addFallbackLightsAndHull(paintColor = 0xa82722): void {
    // Working headlights (2 spotlights anchored to front grille)
    for (const sx of [-0.56, 0.56]) {
      const spot = new THREE.SpotLight(0xfff0c8, 0, 56, Math.PI / 5.2, 0.5, 1.3);
      spot.position.set(sx, 0.44, 1.98);
      spot.target.position.set(sx * 0.85, -0.35, 18);
      this.group.add(spot);
      this.group.add(spot.target);
      this.headLights.push(spot);

      // Flush recessed emissive lenses (subtle when off, crisp glow when on!)
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.02), this.headBulbMat);
      hl.position.set(sx, 0.44, 2.02);
      hl.name = 'vaz_head_bulb';
      this.group.add(hl);

      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.09, 0.02), this.brakeBulbMat);
      tl.position.set(sx, 0.45, -1.99);
      tl.name = 'vaz_tail_bulb';
      this.group.add(tl);

      const rl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, 0.025), this.reverseBulbMat);
      rl.position.set(sx * 0.84, 0.45, -1.995);
      rl.name = 'vaz_rev_bulb';
      this.group.add(rl);
    }

    // Placeholder low-poly VAZ silhouette until GLB finishes downloading
    const ph = new THREE.Group();
    ph.name = 'vaz_placeholder';
    const bodyMat = new THREE.MeshStandardMaterial({ color: paintColor, roughness: 0.35, metalness: 0.35 });
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.56, 4.1), bodyMat);
    lower.position.y = 0.35;
    lower.castShadow = true;
    ph.add(lower);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.5, 2.0), bodyMat);
    cabin.position.set(0, 0.86, -0.15);
    cabin.castShadow = true;
    ph.add(cabin);
    this.group.add(ph);
  }

  private async loadGlbModel(paintColor?: number): Promise<void> {
    try {
      await MeshoptDecoder.ready;
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.loadAsync(assetUrl('models/vaz2107.glb'));
      const model = gltf.scene;

      // Remove placeholder hull
      const ph = this.group.getObjectByName('vaz_placeholder');
      if (ph) this.group.remove(ph);

      // Compute bounds and normalize to real VAZ-2107 length = 4.145m
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      // Detect which horizontal axis is car length (larger of X or Z)
      let yawFix = 0;
      const horizLen = Math.max(size.x, size.z);
      if (size.x > size.z) {
        yawFix = Math.PI * 0.5;
      }
      const scale = 4.145 / Math.max(0.01, horizLen);
      model.scale.setScalar(scale);
      model.rotation.y = yawFix;

      // Recompute bounds after scale+rotate so tire bottoms sit at chassis-local y = -0.56 (world y = ground!)
      model.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(model);
      const c2 = new THREE.Vector3();
      box2.getCenter(c2);
      // Adjust local Y so GLB tire bottoms rest flush on the asphalt surface.
      // Pass 3 (-0.56) buried wheels+doors; Pass 4 (-0.02) buried lower half of tire (~0.24m).
      // Lifting to (+0.22) places full rubber tires flush on the tarmac!
      model.position.x -= c2.x;
      model.position.z -= c2.z;
      model.position.y += 0.22 - box2.min.y;
      console.log('VAZ-2107 loaded:', { sizeY: (box2.max.y - box2.min.y).toFixed(2), prevMinY: box2.min.y.toFixed(2) });

      // Check materials: optionally tint body, hide separate static wheel meshes if cleanly named
      model.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          const nm = (mesh.name || '').toLowerCase();
          if (nm.includes('wheel') || nm.includes('tire') || nm.includes('tyre')) {
            mesh.visible = false;
          }
          if (paintColor && mesh.material && (nm.includes('body') || nm.includes('paint') || nm.includes('car'))) {
            const mat = (mesh.material as THREE.MeshStandardMaterial).clone();
            mat.color.setHex(paintColor);
            mesh.material = mat;
          }
        }
      });

      // Because old_car_-_vaz_2107.glb has its wheels baked into the car meshes (no separate wheel nodes),
      // hide the 4 fallback procedural wheels once the real GLB loads so there are NO double overlapping wheels!
      let hasSeparateGlbWheels = false;
      model.traverse((obj) => {
        const nm = (obj.name || '').toLowerCase();
        if ((obj as THREE.Mesh).isMesh && (nm.includes('wheel') || nm.includes('tire') || nm.includes('tyre'))) {
          hasSeparateGlbWheels = true;
        }
      });
      if (!hasSeparateGlbWheels) {
        for (const wm of this.wheelMeshes) {
          wm.visible = false;
        }
      }

      // Hide bulky placeholder bulb boxes when idle; keep subtle emissive lenses only during glow
      this.group.traverse((o) => {
        if (o.name === 'vaz_tail_bulb' || o.name === 'vaz_rev_bulb' || o.name === 'vaz_head_bulb') {
          o.visible = false;
        }
      });

      this.group.add(model);
      this.glbModel = model;
      this.glbLocalMinY = box2.min.y;
      console.log('VAZ-2107 loaded:', { sizeY: (box2.max.y - box2.min.y).toFixed(2), minY: this.glbLocalMinY.toFixed(2) });
    } catch (e) {
      console.warn('VAZ-2107 GLB failed to load, keeping procedural hull:', e);
    }
  }

  get isModelLoaded(): boolean {
    return this.glbModel !== null;
  }

  setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    for (const s of this.headLights) {
      s.intensity = on ? 65 : 0;
    }
    this.headBulbMat.emissiveIntensity = on ? 4.0 : 0.2;
    this.group.traverse((o) => {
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
    const py = (y ?? this.spawnPos.y) + 0.65;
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

    // Local axes of chassis
    const forward = new CANNON.Vec3(0, 0, 1);
    const right = new CANNON.Vec3(1, 0, 0);
    q.vmult(forward, forward);
    q.vmult(right, right);

    const forwardSpeed = vel.dot(forward);
    const lateralSpeed = vel.dot(right);
    const speedMs = Math.hypot(vel.x, vel.z);

    // Steering angle reduces smoothly at high speed for planted highway control
    const steerLimit = THREE.MathUtils.lerp(0.54, 0.24, Math.min(1, speedMs / 28));
    const steerAngle = input.steer * steerLimit;
    this.vehicle.setSteeringValue(steerAngle, 0);
    this.vehicle.setSteeringValue(steerAngle, 1);

    // RWD Engine force & clean forward/reverse transitions
    const maxForwardSpeed = 36.0; // ~130 km/h
    const maxReverseSpeed = 11.0; // ~40 km/h
    let engineForce = 0;
    let serviceBrake = 0;
    let isRev = false;

    // Note: in cannon-es RaycastVehicle, applyEngineForce pushes along -axle×up = -forward when axleLocal=(-1,0,0),
    // so negate force to drive forward (+Z)! Verified empirically in Playwright physics test.
    if (input.forward > 0.01) {
      if (forwardSpeed < -0.8) {
        serviceBrake = 38 * input.forward;
      } else {
        const taper = Math.max(0.22, 1.0 - Math.max(0, forwardSpeed) / maxForwardSpeed);
        engineForce = -5200 * input.forward * taper;
      }
      this.lastGear = forwardSpeed < 6 ? '1' : forwardSpeed < 13 ? '2' : forwardSpeed < 20 ? '3' : '4';
    } else if (input.brake > 0.01) {
      if (forwardSpeed > 0.7) {
        // Smooth ABS-like braking that never nose-locks or flips
        serviceBrake = 44 * input.brake;
      } else if (forwardSpeed > -maxReverseSpeed) {
        engineForce = 2600 * input.brake;
        isRev = true;
        this.lastGear = 'R';
      }
    } else if (speedMs < 0.8) {
      this.lastGear = 'N';
    }

    // Apply RWD propulsion (rear wheels 2, 3)
    this.vehicle.applyEngineForce(engineForce, 2);
    this.vehicle.applyEngineForce(engineForce, 3);
    this.vehicle.applyEngineForce(0, 0);
    this.vehicle.applyEngineForce(0, 1);

    // Simple, effortless sideways slide tuning ("бочком" with W+A/D or light Space tap!)
    const frontGrip = 2.85;
    const powerSlide = input.forward > 0.3 && Math.abs(input.steer) > 0.2;
    const rearGrip = input.handbrake ? 0.92 : powerSlide ? 1.52 : 2.2;
    this.vehicle.wheelInfos[0].frictionSlip = frontGrip;
    this.vehicle.wheelInfos[1].frictionSlip = frontGrip;
    this.vehicle.wheelInfos[2].frictionSlip = rearGrip;
    this.vehicle.wheelInfos[3].frictionSlip = rearGrip;

    // Smooth front-biased braking; gentle rear-only handbrake so car doesn't lock dead
    this.vehicle.setBrake(serviceBrake * 1.15, 0);
    this.vehicle.setBrake(serviceBrake * 1.15, 1);
    const rearHandbrake = input.handbrake ? 14 : 0;
    this.vehicle.setBrake(Math.max(serviceBrake * 0.8, rearHandbrake), 2);
    this.vehicle.setBrake(Math.max(serviceBrake * 0.8, rearHandbrake), 3);

    // Slip angle telemetry (read-only)
    const slipAbs = Math.abs(lateralSpeed);
    this.currentDriftDeg =
      speedMs > 2.2
        ? Math.min(89, (Math.atan2(slipAbs, Math.max(0.5, Math.abs(forwardSpeed))) * 180) / Math.PI)
        : 0;
    this.isBrakingNow = serviceBrake > 1 || input.handbrake;
    this.isHandbrakingNow = input.handbrake;

    // Brake & reverse lights feedback (show sleek glow lenses only when active!)
    const showTail = this.isBrakingNow || this.headlightsOn;
    this.brakeBulbMat.emissiveIntensity = this.isBrakingNow ? 4.2 : this.headlightsOn ? 1.4 : 0.0;
    this.reverseBulbMat.emissiveIntensity = isRev ? 3.5 : 0.0;
    this.group.traverse((o) => {
      if (o.name === 'vaz_tail_bulb') o.visible = showTail;
      if (o.name === 'vaz_rev_bulb') o.visible = isRev;
    });

    // Emit snow spray behind rear wheels when moving or drifting
    if (speedMs > 4 || slipAbs > 1.8) {
      const emit = input.handbrake || slipAbs > 2.2 ? 3 : 1;
      for (let e = 0; e < emit; e++) {
        for (const wi of [2, 3]) {
          const wt = this.vehicle.wheelInfos[wi].worldTransform;
          const idx = this.sprayCursor * 3;
          this.sprayPositions[idx] = wt.position.x + (Math.random() - 0.5) * 0.25;
          this.sprayPositions[idx + 1] = wt.position.y - 0.2;
          this.sprayPositions[idx + 2] = wt.position.z + (Math.random() - 0.5) * 0.25;
          this.sprayVel[idx] = -vel.x * 0.22 + (Math.random() - 0.5) * 1.8;
          this.sprayVel[idx + 1] = 1.1 + Math.random() * 1.8;
          this.sprayVel[idx + 2] = -vel.z * 0.22 + (Math.random() - 0.5) * 1.8;
          this.sprayLife[this.sprayCursor] = 0.55 + Math.random() * 0.35;
          this.sprayCursor = (this.sprayCursor + 1) % this.sprayLife.length;
        }
      }
    }
    this.updateSpray(dt);
  }

  private updateSpray(dt: number): void {
    const pos = this.sprayPositions;
    const vel = this.sprayVel;
    const life = this.sprayLife;
    for (let i = 0; i < life.length; i++) {
      if (life[i] > 0) {
        life[i] -= dt;
        const idx = i * 3;
        pos[idx] += vel[idx] * dt;
        pos[idx + 1] += vel[idx + 1] * dt;
        pos[idx + 2] += vel[idx + 2] * dt;
        vel[idx + 1] -= 3.6 * dt;
        if (life[i] <= 0) pos[idx + 1] = -999;
      }
    }
    this.snowSpray.geometry.attributes.position.needsUpdate = true;
  }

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

    for (let i = 0; i < 4; i++) {
      this.vehicle.updateWheelTransform(i);
      const t = this.vehicle.wheelInfos[i].worldTransform;
      const m = this.wheelMeshes[i];
      m.position.set(t.position.x, t.position.y, t.position.z);
      m.quaternion.set(t.quaternion.x, t.quaternion.y, t.quaternion.z, t.quaternion.w);
    }

    // Wait: remove any unused ref warning cleanly
    void this.glbLocalMinY;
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
    };
  }
}
