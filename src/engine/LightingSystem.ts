import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { assetUrl } from '../utils/yield';
import { fetchWithRetry } from '../utils/net';

export type TimeOfDay = 'day' | 'evening';

interface PooledLamp {
  pos: THREE.Vector3;
  halo: THREE.Sprite;
}

/**
 * Photorealistic Russian winter lighting inspired by «Зимний Курск»:
 *  - Airy pale-blue frosty winter daylight with crisp shadows & distance haze
 *  - Cobalt-blue winter evening twilight with warm glowing globes & soft radial halos
 *  - Live CubeCamera reflection probe (wet road wheel ruts & clearcoat VAZ-2107 reflect actual town!)
 *  - Subtle half-res UnrealBloomPass on Desktop (silky halos on evening streetlamps & headlights)
 */
export class LightingSystem {
  readonly sunLight: THREE.DirectionalLight;
  readonly hemiLight: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;
  readonly skyDome: THREE.Mesh;
  readonly snowParticles: THREE.Points;
  readonly groundDriftParticles: THREE.Points;
  readonly cubeCamera: THREE.CubeCamera;
  readonly cubeRT: THREE.WebGLCubeRenderTarget;

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly isMobile: boolean;
  private readonly composer: EffectComposer | null = null;
  private readonly bloomPass: UnrealBloomPass | null = null;

  private readonly skyUniforms: {
    uTopColor: { value: THREE.Color };
    uMidColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSunIntensity: { value: number };
  };

  private envDay: THREE.Texture | null = null;
  private envEvening: THREE.Texture | null = null;

  private readonly lamps: PooledLamp[] = [];
  private readonly pooledPointLights: THREE.PointLight[] = [];
  private readonly mainSquareLight: THREE.PointLight;
  private readonly lampGlobeMat: THREE.MeshStandardMaterial;
  private readonly lampHaloMat: THREE.SpriteMaterial;
  private readonly snowPositions: Float32Array;
  private readonly driftPositions: Float32Array;
  private currentTime: TimeOfDay = 'day';
  private readonly shadowBoxSize: number;
  private probeFrame = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, isMobile: boolean) {
    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();
    this.shadowBoxSize = isMobile ? 44 : 62;

    // 1. Directional low Ural winter sun (crisp warm sunlight contrasting cool blue shadows!)
    this.sunLight = new THREE.DirectionalLight(0xfff3de, 3.15);
    this.sunLight.position.set(65, 42, -55);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(isMobile ? 1024 : 2048, isMobile ? 1024 : 2048);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 260;
    this.sunLight.shadow.camera.left = -this.shadowBoxSize;
    this.sunLight.shadow.camera.right = this.shadowBoxSize;
    this.sunLight.shadow.camera.top = this.shadowBoxSize;
    this.sunLight.shadow.camera.bottom = -this.shadowBoxSize;
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.025;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // 2. Hemisphere snow/sky bounce
    this.hemiLight = new THREE.HemisphereLight(0xbcd6f4, 0x70829c, 1.22);
    scene.add(this.hemiLight);

    // 3. Soft frosty aerial perspective haze (clean pale blue-white, zero muddy tan!)
    this.fog = new THREE.FogExp2(0xd6e0ec, 0.00118);
    scene.fog = this.fog;

    // 4. Atmospheric winter sky dome shader with subtle winter cloud wisps!
    this.skyUniforms = {
      uTopColor: { value: new THREE.Color('#7398c2') },
      uMidColor: { value: new THREE.Color('#aec4dc') },
      uHorizonColor: { value: new THREE.Color('#d6e0ec') },
      uSunDir: { value: new THREE.Vector3(65, 42, -55).normalize() },
      uSunColor: { value: new THREE.Color('#fff2d6') },
      uSunIntensity: { value: 0.85 },
    };
    this.skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(2050, 24, 16),
      new THREE.ShaderMaterial({
        uniforms: this.skyUniforms,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        vertexShader: /* glsl */ `
          varying vec3 vWorldDir;
          void main() {
            vWorldDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uTopColor;
          uniform vec3 uMidColor;
          uniform vec3 uHorizonColor;
          uniform vec3 uSunDir;
          uniform vec3 uSunColor;
          uniform float uSunIntensity;
          varying vec3 vWorldDir;

          float sHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float sNoise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(sHash(i), sHash(i + vec2(1.0, 0.0)), f.x),
                       mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          float sFbm(vec2 p) {
            float v = 0.0, a = 0.5;
            for (int i = 0; i < 3; i++) { v += a * sNoise(p); p *= 2.07; a *= 0.5; }
            return v;
          }

          void main() {
            vec3 d = normalize(vWorldDir);
            float h = clamp(d.y, 0.0, 1.0);
            vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.25, h));
            col = mix(col, uTopColor, smoothstep(0.22, 0.9, h));

            // 2-layer sunlit winter clouds (high wispy cirrus + soft lower horizon stratus)
            float isEve = 1.0 - smoothstep(0.32, 0.65, uSunIntensity);
            vec2 cUv = d.xz / (h + 0.22);
            float cirrus = smoothstep(0.46, 0.82, sFbm(cUv * 1.45 + vec2(1.7, -0.9)));
            float stratus = smoothstep(0.42, 0.80, sFbm(cUv * 0.72 + vec2(-2.3, 1.4)));
            float cloud = clamp(cirrus * 0.65 + stratus * 0.55, 0.0, 1.0);
            float cloudFade = smoothstep(0.03, 0.20, h) * (1.0 - smoothstep(0.75, 1.0, h) * 0.35);
            float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
            vec3 dayCloudCol = mix(vec3(0.92, 0.95, 0.99), vec3(1.0, 0.93, 0.84), pow(sunDot, 4.0) * 0.68);
            vec3 eveCloudCol = vec3(0.34, 0.33, 0.46);
            vec3 cloudCol = mix(dayCloudCol, eveCloudCol, isEve);
            col = mix(col, cloudCol, cloud * cloudFade * mix(0.16, 0.36, clamp(uSunIntensity, 0.0, 1.0)));

            // Subtle twinkling pinpoint stars in clear cobalt evening sky
            if (isEve > 0.1 && h > 0.20) {
              vec2 stCell = floor(d.xz / (h + 0.12) * 210.0);
              float starVal = sHash(stCell);
              float starMask = smoothstep(0.9968, 0.9995, starVal) * smoothstep(0.20, 0.55, h) * (1.0 - cloud * 0.8);
              col += vec3(0.88, 0.92, 1.0) * starMask * isEve * 0.95;
            }

            col += uSunColor * pow(sunDot, 20.0) * 0.22 * uSunIntensity;
            col += uSunColor * pow(sunDot, 320.0) * 1.15 * uSunIntensity;
            float band = exp(-abs(d.y) * 12.0);
            col = mix(col, uHorizonColor, band * 0.42);
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      })
    );
    scene.add(this.skyDome);

    // 5. Dynamic CubeCamera reflection probe for wet roads & clearcoat VAZ-2107
    this.cubeRT = new THREE.WebGLCubeRenderTarget(isMobile ? 64 : 128, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.cubeCamera = new THREE.CubeCamera(1.2, 650, this.cubeRT);
    scene.add(this.cubeCamera);

    // 6. Pooled real evening point lights (rich warm amber wash across icy streets!)
    const numLights = isMobile ? 4 : 8;
    for (let i = 0; i < numLights; i++) {
      const pl = new THREE.PointLight(0xffbe68, 0, 38, 1.35);
      scene.add(pl);
      this.pooledPointLights.push(pl);
    }
    this.mainSquareLight = new THREE.PointLight(0xffba64, 0, 48, 1.6);
    this.mainSquareLight.position.set(16, 263, -18);
    scene.add(this.mainSquareLight);

    this.lampGlobeMat = new THREE.MeshStandardMaterial({
      color: 0xfff0cc,
      emissive: 0xffb85a,
      emissiveIntensity: 0.0,
      roughness: 0.25,
    });
    this.lampHaloMat = new THREE.SpriteMaterial({
      map: this.createRadialHaloTexture(),
      color: 0xffca7a,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    // 7. Gentle soft round snowflakes
    const count = isMobile ? 420 : 950;
    this.snowPositions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 68;
      this.snowPositions[i * 3 + 1] = Math.random() * 28;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 68;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    this.snowParticles = new THREE.Points(
      snowGeo,
      new THREE.PointsMaterial({
        map: this.createSnowflakeTexture(),
        color: 0xf6faff,
        size: isMobile ? 0.16 : 0.14,
        transparent: true,
        opacity: 0.56,
        depthWrite: false,
        alphaTest: 0.02,
      })
    );
    this.snowParticles.frustumCulled = false;
    scene.add(this.snowParticles);

    // 7b. Wind-blown low ground snowdrift (позёмка) skimming across roads & snow squares!
    const dCount = isMobile ? 45 : 90;
    this.driftPositions = new Float32Array(dCount * 3);
    for (let i = 0; i < dCount; i++) {
      this.driftPositions[i * 3] = (Math.random() - 0.5) * 44;
      this.driftPositions[i * 3 + 1] = 0.15 + Math.random() * 0.95;
      this.driftPositions[i * 3 + 2] = (Math.random() - 0.5) * 44;
    }
    const dGeo = new THREE.BufferGeometry();
    dGeo.setAttribute('position', new THREE.BufferAttribute(this.driftPositions, 3));
    this.groundDriftParticles = new THREE.Points(
      dGeo,
      new THREE.PointsMaterial({
        map: this.createGroundDriftTexture(),
        color: 0xeef4fc,
        size: isMobile ? 1.45 : 1.75,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      })
    );
    this.groundDriftParticles.frustumCulled = false;
    this.groundDriftParticles.visible = !isMobile;
    scene.add(this.groundDriftParticles);

    // 8. Half-res Bloom composer on Desktop (keeps Day sharp, gives Evening lamps silky halos!)
    if (!isMobile) {
      this.composer = new EffectComposer(renderer);
      this.composer.addPass(new RenderPass(scene, camera));
      const bw = Math.max(1, Math.floor(window.innerWidth * 0.5));
      const bh = Math.max(1, Math.floor(window.innerHeight * 0.5));
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(bw, bh), 0.28, 0.45, 1.08);
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
    }

    this.loadEnv('day');
  }

  private createSnowflakeTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 32;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 14);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.5, 'rgba(235,244,255,0.72)');
    g.addColorStop(1, 'rgba(220,235,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
    return new THREE.CanvasTexture(c);
  }

  private createGroundDriftTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 32;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 16, 2, 32, 16, 28);
    g.addColorStop(0.0, 'rgba(240,246,255,0.9)');
    g.addColorStop(0.5, 'rgba(224,236,248,0.4)');
    g.addColorStop(1.0, 'rgba(220,232,248,0.0)');
    ctx.fillStyle = g;
    ctx.save();
    ctx.scale(1.0, 0.5);
    ctx.fillRect(0, 0, 64, 64);
    ctx.restore();
    return new THREE.CanvasTexture(c);
  }

  private createRadialHaloTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0.0, 'rgba(255,244,210,1.0)');
    g.addColorStop(0.25, 'rgba(255,204,120,0.52)');
    g.addColorStop(0.6, 'rgba(255,175,85,0.12)');
    g.addColorStop(1.0, 'rgba(255,160,60,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }

  get timeOfDay(): TimeOfDay {
    return this.currentTime;
  }

  getLampGlobeMaterial(): THREE.MeshStandardMaterial {
    return this.lampGlobeMat;
  }

  getLampHaloMaterial(): THREE.SpriteMaterial {
    return this.lampHaloMat;
  }

  registerLampHalo(pos: THREE.Vector3, halo: THREE.Sprite): void {
    halo.material = this.lampHaloMat;
    halo.visible = this.currentTime === 'evening';
    this.lamps.push({ pos, halo });
  }

  clearDynamicLamps(): void {
    this.lamps.length = 0;
  }

  setMainSquareLightPos(x: number, y: number, z: number): void {
    this.mainSquareLight.position.set(x, y, z);
  }

  onResize(width: number, height: number): void {
    if (this.composer) {
      this.composer.setSize(width, height);
    }
    if (this.bloomPass) {
      this.bloomPass.resolution.set(Math.max(1, width * 0.5), Math.max(1, height * 0.5));
    }
  }

  /** Build a clean cobalt-blue dusk PMREM environment (eliminates greenish tint from blaubeuren_night!) */
  private buildCobaltEveningEnv(): THREE.Texture {
    const skyScene = new THREE.Scene();
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(40, 16, 12),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `varying vec3 vD; void main(){ float h = clamp(vD.y, 0.0, 1.0); vec3 col = mix(vec3(0.24,0.22,0.34), vec3(0.08,0.14,0.32), smoothstep(0.0,0.45,h)); col = mix(col, vec3(0.05,0.09,0.22), smoothstep(0.45,1.0,h)); gl_FragColor = vec4(col,1.0); }`,
      })
    );
    skyScene.add(dome);
    const rt = this.pmrem.fromScene(skyScene, 0.04);
    dome.geometry.dispose();
    (dome.material as THREE.Material).dispose();
    return rt.texture;
  }

  private loadEnv(mode: TimeOfDay): void {
    if (mode === 'evening') {
      this.envEvening = this.buildCobaltEveningEnv();
      if (this.currentTime === 'evening') this.scene.environment = this.envEvening;
      return;
    }
    void fetchWithRetry(assetUrl('textures/env/winter_day_1k.hdr'), {
      responseType: 'arrayBuffer',
      retries: 3,
      timeoutMs: 25000,
    })
      .then((buf) => {
        const loader = new RGBELoader();
        const texData = loader.parse(buf);
        const tex = new THREE.DataTexture(texData.data, texData.width, texData.height, THREE.RGBAFormat, texData.type);
        tex.colorSpace = THREE.LinearSRGBColorSpace;
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        const rt = this.pmrem.fromEquirectangular(tex);
        tex.dispose();
        this.envDay = rt.texture;
        if (this.currentTime === 'day') this.scene.environment = this.envDay;
      })
      .catch(() => {
        // Fallback: CubeCamera + sky dome already illuminate cleanly
      });
  }

  setTimeOfDay(mode: TimeOfDay): void {
    this.currentTime = mode;
    const isEve = mode === 'evening';

    if (isEve) {
      this.sunLight.color.setHex(0xa8bef2);
      this.sunLight.intensity = 0.65;
      this.sunLight.position.set(-60, 38, 45);
      this.hemiLight.color.setHex(0x4a6aa8);
      this.hemiLight.groundColor.setHex(0x283044);
      this.hemiLight.intensity = 0.72;
      this.fog.color.setHex(0x203152);
      this.fog.density = 0.00112;
      this.skyUniforms.uTopColor.value.set('#182a54');
      this.skyUniforms.uMidColor.value.set('#2c4478');
      this.skyUniforms.uHorizonColor.value.set('#584f6e');
      this.skyUniforms.uSunDir.value.set(-60, 18, 45).normalize();
      this.skyUniforms.uSunColor.value.set('#c4d8ff');
      this.skyUniforms.uSunIntensity.value = 0.28;
      this.renderer.toneMappingExposure = 1.12;
      this.lampGlobeMat.emissiveIntensity = 3.2;
      this.lampHaloMat.opacity = 0.30;
      if (this.bloomPass) this.bloomPass.strength = 0.28;
      if (this.bloomPass) this.bloomPass.threshold = 1.02;
      if (!this.envEvening) this.envEvening = this.buildCobaltEveningEnv();
      this.scene.environment = this.envEvening;
    } else {
      this.sunLight.color.setHex(0xfff3de);
      this.sunLight.intensity = 3.15;
      this.sunLight.position.set(65, 42, -55);
      this.hemiLight.color.setHex(0xbcd6f4);
      this.hemiLight.groundColor.setHex(0x70829c);
      this.hemiLight.intensity = 1.22;
      this.fog.color.setHex(0xd6e0ec);
      this.fog.density = 0.00118;
      this.skyUniforms.uTopColor.value.set('#7398c2');
      this.skyUniforms.uMidColor.value.set('#aec4dc');
      this.skyUniforms.uHorizonColor.value.set('#d6e0ec');
      this.skyUniforms.uSunDir.value.set(65, 42, -55).normalize();
      this.skyUniforms.uSunColor.value.set('#fff2d6');
      this.skyUniforms.uSunIntensity.value = 0.85;
      this.renderer.toneMappingExposure = 1.08;
      this.lampGlobeMat.emissiveIntensity = 0.0;
      this.lampHaloMat.opacity = 0.0;
      if (this.bloomPass) this.bloomPass.strength = 0.08;
      if (this.envDay) this.scene.environment = this.envDay;
    }

    for (const l of this.lamps) l.halo.visible = isEve;
    for (const pl of this.pooledPointLights) pl.intensity = isEve ? 66 : 0;
    this.mainSquareLight.intensity = isEve ? 52 : 0;
  }

  /** Capture real surrounding buildings/sky/lamps into CubeCamera for wet roads & clearcoat car */
  updateReflectionProbe(carGroup: THREE.Object3D, focusPos: THREE.Vector3, force = false): void {
    this.probeFrame++;
    const interval = this.isMobile ? 120 : 28;
    if (!force && this.probeFrame % interval !== 1) return;
    const prevVis = carGroup.visible;
    carGroup.visible = false;
    this.cubeCamera.position.set(focusPos.x, focusPos.y + 1.6, focusPos.z);
    this.cubeCamera.update(this.renderer, this.scene);
    carGroup.visible = prevVis;
  }

  update(dt: number, focusPos: THREE.Vector3): void {
    const snap = 4.0;
    const sx = Math.round(focusPos.x / snap) * snap;
    const sz = Math.round(focusPos.z / snap) * snap;
    const off = this.currentTime === 'day' ? { x: 65, y: 42, z: -55 } : { x: -60, y: 38, z: 45 };
    this.sunLight.target.position.set(sx, focusPos.y, sz);
    this.sunLight.position.set(sx + off.x, focusPos.y + off.y, sz + off.z);
    this.skyDome.position.set(focusPos.x, 0, focusPos.z);

    // Falling snow around camera
    const pos = this.snowPositions;
    const fall = 2.0 * dt;
    const wind = 0.85 * dt;
    const half = 34;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] += wind;
      pos[i + 1] -= fall;
      if (pos[i + 1] < focusPos.y - 2) pos[i + 1] = focusPos.y + 24;
      if (pos[i + 1] > focusPos.y + 26) pos[i + 1] = focusPos.y + 1;
      if (pos[i] < focusPos.x - half) pos[i] += half * 2;
      if (pos[i] > focusPos.x + half) pos[i] -= half * 2;
      if (pos[i + 2] < focusPos.z - half) pos[i + 2] += half * 2;
      if (pos[i + 2] > focusPos.z + half) pos[i + 2] -= half * 2;
    }
    this.snowParticles.geometry.attributes.position.needsUpdate = true;

    // Wind-blown low ground snowdrift (позёмка) skimming sideways around player (desktop only)
    if (!this.isMobile) {
      const dp = this.driftPositions;
      const dHalf = 22;
      const dWindX = 4.2 * dt;
      const dWindZ = 1.1 * dt;
      for (let i = 0; i < dp.length; i += 3) {
        dp[i] += dWindX;
        dp[i + 2] += dWindZ;
        if (dp[i] < focusPos.x - dHalf) dp[i] += dHalf * 2;
        if (dp[i] > focusPos.x + dHalf) dp[i] -= dHalf * 2;
        if (dp[i + 2] < focusPos.z - dHalf) dp[i + 2] += dHalf * 2;
        if (dp[i + 2] > focusPos.z + dHalf) dp[i + 2] -= dHalf * 2;
        dp[i + 1] = focusPos.y - 1.65 + ((i % 7) * 0.14);
      }
      this.groundDriftParticles.geometry.attributes.position.needsUpdate = true;
    }

    // Assign nearest streetlights to pooled PointLights in evening mode
    if (this.currentTime === 'evening' && this.lamps.length > 0) {
      const sorted = this.lamps
        .map((l) => ({ l, d2: l.pos.distanceToSquared(focusPos) }))
        .sort((a, b) => a.d2 - b.d2);
      for (let i = 0; i < this.pooledPointLights.length; i++) {
        const pl = this.pooledPointLights[i];
        if (i < sorted.length && sorted[i].d2 < 160 * 160) {
          pl.position.set(sorted[i].l.pos.x, sorted[i].l.pos.y - 0.3, sorted[i].l.pos.z);
          pl.intensity = 66;
        } else {
          pl.intensity = 0;
        }
      }
    }
  }

  render(camera: THREE.PerspectiveCamera): void {
    if (this.composer && this.currentTime === 'evening') {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, camera);
    }
  }
}
