import * as THREE from 'three';

/**
 * Real-time planar wet-road reflection renderer inspired by «Зимний Курск».
 * Mirrors the camera across y = planeY into a compact half-res render target
 * (512×288 desktop / 256×144 mobile), avoiding clipping-plane shader recompiles
 * by simply hiding terrain/road receiver meshes during the reflection pass.
 */
export class PlanarRoadReflector {
  readonly rt: THREE.WebGLRenderTarget;
  readonly texture: THREE.Texture;
  readonly matrix = new THREE.Matrix4();

  private readonly virtualCam = new THREE.PerspectiveCamera();
  private readonly biasMatrix = new THREE.Matrix4().set(
    0.5, 0.0, 0.0, 0.5,
    0.0, 0.5, 0.0, 0.5,
    0.0, 0.0, 0.5, 0.5,
    0.0, 0.0, 0.0, 1.0
  );
  private readonly fwd = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly isMobile: boolean;
  private frame = 0;

  constructor(isMobile: boolean) {
    this.isMobile = isMobile;
    const w = isMobile ? 256 : 512;
    const h = isMobile ? 144 : 288;
    this.rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.texture = this.rt.texture;
    this.texture.generateMipmaps = false;
  }

  update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    mainCam: THREE.PerspectiveCamera,
    planeY: number,
    hiddenObjects: THREE.Object3D[],
    force = false
  ): void {
    this.frame++;
    if (!force && this.isMobile && this.frame % 10 !== 1) return;

    const vCam = this.virtualCam;
    vCam.fov = mainCam.fov;
    vCam.aspect = mainCam.aspect;
    vCam.near = 0.5;
    vCam.far = 900;
    vCam.updateProjectionMatrix();

    // Mirror camera position & look target across horizontal plane y = planeY
    mainCam.getWorldDirection(this.fwd);
    this.target.copy(mainCam.position).addScaledVector(this.fwd, 50);

    vCam.position.set(mainCam.position.x, 2 * planeY - mainCam.position.y, mainCam.position.z);
    vCam.up.set(0, 1, 0);
    vCam.lookAt(this.target.x, 2 * planeY - this.target.y, this.target.z);
    vCam.updateMatrixWorld(true);

    // Compute world -> reflection UV projection matrix
    this.matrix
      .copy(this.biasMatrix)
      .multiply(vCam.projectionMatrix)
      .multiply(vCam.matrixWorldInverse);

    // Hide road/terrain receivers & disable shadow re-rendering during reflection pass
    const savedVis: boolean[] = new Array(hiddenObjects.length);
    for (let i = 0; i < hiddenObjects.length; i++) {
      savedVis[i] = hiddenObjects[i].visible;
      hiddenObjects[i].visible = false;
    }
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, vCam);
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.enabled = prevShadow;

    for (let i = 0; i < hiddenObjects.length; i++) {
      hiddenObjects[i].visible = savedVis[i];
    }
  }

  dispose(): void {
    this.rt.dispose();
  }
}
