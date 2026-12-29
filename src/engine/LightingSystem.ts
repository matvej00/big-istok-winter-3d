import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { assetUrl } from '../utils/yield';

export type TimeOfDay = 'day' | 'evening';

interface PooledLamp {
  pos: THREE.Vector3;
  head: THREE.Mesh;
  cone: THREE.Mesh;
}

/**
 * GTA-6 inspired atmospheric Ural winter lighting:
 *  - Sunny crisp winter day (warm low sun + cool blue snow bounce shadows + Poly Haven HDRI)
 *  - Toggleable winter evening (twilight blue sky + warm amber street lanterns + glowing windows)
 */
export class LightingSystem {
  readonly sunLight: THREE.DirectionalLight;
  readonly hemiLight: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;
  readonly skyDome: THREE.Mesh;
  readonly snowParticles: THREE.Points;

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly pmrem: THREE.PMREMGenerator;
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
  private eveningLoading = false;

  private readonly lamps: PooledLamp[] = [];
  private readonly pooledPointLights: THREE.PointLight[] = [];
  private readonly lampHeadMat: THREE.MeshStandardMaterial;
  private readonly lampConeMat: THREE.MeshBasicMaterial;
  private readonly snowPositions: Float32Array;
  private currentTime: TimeOfDay = 'day';
  private readonly shadowBoxSize: number;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, isMobile: boolean) {
    this.scene = scene;
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.shadowBoxSize = isMobile ? 52 : 76;

    // 1. Directional Ural winter sun (azimuth 142°, elevation 22°)
    this.sunLight = new THREE.DirectionalLight(0xfff1dc, 3.1);
    this.sunLight.position.set(60, 42, -55);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(isMobile ? 1024 : 2048, isMobile ? 1024 : 2048);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 260;
    this.sunLight.shadow.camera.left = -this.shadowBoxSize;
    this.sunLight.shadow.camera.right = this.shadowBoxSize;
    this.sunLight.shadow.camera.top = this.shadowBoxSize;
    this.sunLight.shadow.camera.bottom = -this.shadowBoxSize;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.04;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // 2. Hemisphere snow/sky bounce
    this.hemiLight = new THREE.HemisphereLight(0xa4ccff, 0x7d92ad, 1.05);
    scene.add(this.hemiLight);

    // 3. Atmospheric frost fog
    this.fog = new THREE.FogExp2(0xcde0f4, 0.00095);
    scene.fog = this.fog;

    // 4. Procedural atmospheric sky dome shader
    this.skyUniforms = {
      uTopColor: { value: new THREE.Color('#2158a6') },
      uMidColor: { value: new THREE.Color('#70a6e0') },
      uHorizonColor: { value: new THREE.Color('#f4e8d6') },
      uSunDir: { value: new THREE.Vector3(60, 42, -55).normalize() },
      uSunColor: { value: new THREE.Color('#fff2d2') },
      uSunIntensity: { value: 1.0 },
    };
    const skyGeo = new THREE.SphereGeometry(1950, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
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
        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.28, h));
          col = mix(col, uTopColor, smoothstep(0.22, 0.92, h));
          float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
          col += uSunColor * pow(sunDot, 22.0) * 0.28 * uSunIntensity;
          col += uSunColor * pow(sunDot, 380.0) * 1.45 * uSunIntensity;
          // Crisp low haze band
          float band = exp(-abs(d.y) * 14.0);
          col = mix(col, uHorizonColor, band * 0.35);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    scene.add(this.skyDome);

    // 5. Pooled real point lights for evening streetlights (max 6 active)
    const numLights = isMobile ? 3 : 6;
    for (let i = 0; i < numLights; i++) {
      const pl = new THREE.PointLight(0xffb55a, 0, 32, 1.5);
      pl.castShadow = false;
      scene.add(pl);
      this.pooledPointLights.push(pl);
    }

    this.lampHeadMat = new THREE.MeshStandardMaterial({
      color: 0xffefc9,
      emissive: 0xffb347,
      emissiveIntensity: 0.0,
      roughness: 0.3,
    });
    this.lampConeMat = new THREE.MeshBasicMaterial({
      map: this.createSoftConeTexture(),
      color: 0xffc66e,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    // 6. Gentle falling soft round snowflakes around camera (no square pixel dots!)
    const count = isMobile ? 380 : 750;
    this.snowPositions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 68;
      this.snowPositions[i * 3 + 1] = Math.random() * 28;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 68;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    const snowMat = new THREE.PointsMaterial({
      map: this.createSnowflakeTexture(),
      color: 0xf4f9ff,
      size: isMobile ? 0.24 : 0.22,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      alphaTest: 0.02,
    });
    this.snowParticles = new THREE.Points(snowGeo, snowMat);
    this.snowParticles.frustumCulled = false;
    scene.add(this.snowParticles);

    // Load day HDRI right away
    this.loadEnv('day');
  }

  private createSnowflakeTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 32;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 15);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.45, 'rgba(235,244,255,0.78)');
    g.addColorStop(1, 'rgba(220,235,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
    return new THREE.CanvasTexture(c);
  }

  private createSoftConeTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, 'rgba(255,214,132,0.85)');
    g.addColorStop(0.45, 'rgba(255,196,104,0.28)');
    g.addColorStop(1, 'rgba(255,180,90,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 128);
    return new THREE.CanvasTexture(c);
  }

  get timeOfDay(): TimeOfDay {
    return this.currentTime;
  }

  registerStreetLamp(pos: THREE.Vector3, head: THREE.Mesh, cone: THREE.Mesh): void {
    head.material = this.lampHeadMat;
    cone.material = this.lampConeMat;
    cone.visible = this.currentTime === 'evening';
    this.lamps.push({ pos, head, cone });
  }

  getLampHeadMaterial(): THREE.MeshStandardMaterial {
    return this.lampHeadMat;
  }

  getLampConeMaterial(): THREE.MeshBasicMaterial {
    return this.lampConeMat;
  }

  private loadEnv(mode: TimeOfDay): void {
    const file = mode === 'day' ? 'textures/env/winter_day_1k.hdr' : 'textures/env/winter_evening_1k.hdr';
    const loader = new RGBELoader();
    loader.load(
      assetUrl(file),
      (tex) => {
        const rt = this.pmrem.fromEquirectangular(tex);
        tex.dispose();
        if (mode === 'day') {
          this.envDay = rt.texture;
          if (this.currentTime === 'day') this.scene.environment = this.envDay;
        } else {
          this.envEvening = rt.texture;
          if (this.currentTime === 'evening') this.scene.environment = this.envEvening;
        }
      },
      undefined,
      () => {
        // Fallback: procedural sky lighting already looks crisp
      }
    );
  }

  setTimeOfDay(mode: TimeOfDay): void {
    this.currentTime = mode;
    const isEve = mode === 'evening';

    if (isEve) {
      this.sunLight.color.setHex(0x88b0f0);
      this.sunLight.intensity = 0.8;
      this.sunLight.position.set(-55, 38, 45);
      this.hemiLight.color.setHex(0x365a96);
      this.hemiLight.groundColor.setHex(0x233048);
      this.hemiLight.intensity = 0.75;
      this.fog.color.setHex(0x233658);
      this.fog.density = 0.00125;
      this.skyUniforms.uTopColor.value.set('#0a1a38');
      this.skyUniforms.uMidColor.value.set('#224174');
      this.skyUniforms.uHorizonColor.value.set('#6a5870');
      this.skyUniforms.uSunDir.value.set(-55, 16, 45).normalize();
      this.skyUniforms.uSunColor.value.set('#cfe0ff');
      this.skyUniforms.uSunIntensity.value = 0.35;
      this.renderer.toneMappingExposure = 1.18;
      this.lampHeadMat.emissiveIntensity = 3.0;
      this.lampConeMat.opacity = 0.065;
      if (this.envEvening) {
        this.scene.environment = this.envEvening;
      } else if (!this.eveningLoading) {
        this.eveningLoading = true;
        this.loadEnv('evening');
      }
    } else {
      this.sunLight.color.setHex(0xfff1dc);
      this.sunLight.intensity = 3.1;
      this.sunLight.position.set(60, 42, -55);
      this.hemiLight.color.setHex(0xa4ccff);
      this.hemiLight.groundColor.setHex(0x7d92ad);
      this.hemiLight.intensity = 1.05;
      this.fog.color.setHex(0xcde0f4);
      this.fog.density = 0.00095;
      this.skyUniforms.uTopColor.value.set('#2158a6');
      this.skyUniforms.uMidColor.value.set('#70a6e0');
      this.skyUniforms.uHorizonColor.value.set('#f4e8d6');
      this.skyUniforms.uSunDir.value.set(60, 42, -55).normalize();
      this.skyUniforms.uSunColor.value.set('#fff2d2');
      this.skyUniforms.uSunIntensity.value = 1.0;
      this.renderer.toneMappingExposure = 1.12;
      this.lampHeadMat.emissiveIntensity = 0.0;
      this.lampConeMat.opacity = 0.0;
      if (this.envDay) this.scene.environment = this.envDay;
    }

    for (const lamp of this.lamps) {
      lamp.cone.visible = isEve;
    }
    for (const pl of this.pooledPointLights) {
      pl.intensity = isEve ? 22 : 0;
    }
  }

  update(dt: number, focusPos: THREE.Vector3): void {
    // Snap directional shadow camera target to grid to prevent shadow swimming
    const snap = 4.0;
    const sx = Math.round(focusPos.x / snap) * snap;
    const sz = Math.round(focusPos.z / snap) * snap;
    const off = this.currentTime === 'day' ? { x: 60, y: 42, z: -55 } : { x: -55, y: 38, z: 45 };
    this.sunLight.target.position.set(sx, focusPos.y, sz);
    this.sunLight.position.set(sx + off.x, focusPos.y + off.y, sz + off.z);
    this.skyDome.position.set(focusPos.x, 0, focusPos.z);

    // Update falling snow box around camera focus
    const pos = this.snowPositions;
    const fallSpeed = 2.1 * dt;
    const driftX = 0.9 * dt;
    const half = 34;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] += driftX;
      pos[i + 1] -= fallSpeed;
      if (pos[i + 1] < focusPos.y - 2) pos[i + 1] = focusPos.y + 24;
      if (pos[i + 1] > focusPos.y + 26) pos[i + 1] = focusPos.y + 1;
      if (pos[i] < focusPos.x - half) pos[i] += half * 2;
      if (pos[i] > focusPos.x + half) pos[i] -= half * 2;
      if (pos[i + 2] < focusPos.z - half) pos[i + 2] += half * 2;
      if (pos[i + 2] > focusPos.z + half) pos[i + 2] -= half * 2;
    }
    this.snowParticles.geometry.attributes.position.needsUpdate = true;

    // Assign nearest streetlights to pooled PointLights in evening mode
    if (this.currentTime === 'evening' && this.lamps.length > 0) {
      const sorted = this.lamps
        .map((l) => ({ l, d2: l.pos.distanceToSquared(focusPos) }))
        .sort((a, b) => a.d2 - b.d2);
      for (let i = 0; i < this.pooledPointLights.length; i++) {
        const pl = this.pooledPointLights[i];
        if (i < sorted.length && sorted[i].d2 < 120 * 120) {
          pl.position.copy(sorted[i].l.pos);
          pl.intensity = 28;
        } else {
          pl.intensity = 0;
        }
      }
    }
  }
}
