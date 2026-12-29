import type { LandmarkMeta, LodHorizonData } from '../types/world';

/**
 * «Зимний Курск»-style dark-navy interactive maps:
 *  - Circular live bottom-left minimap rotating with the player VAZ-2107
 *  - Full-screen town map dialog (click any landmark or click anywhere on the map to teleport!)
 */
export class Minimap {
  private readonly miniCanvas: HTMLCanvasElement;
  private readonly miniCtx: CanvasRenderingContext2D;
  private readonly fullCanvas: HTMLCanvasElement;
  private readonly fullCtx: CanvasRenderingContext2D;
  private readonly dialog: HTMLDialogElement;
  private readonly lod: LodHorizonData;
  private readonly landmarks: LandmarkMeta[];
  private readonly onTeleport: (x: number, z: number, yaw?: number, label?: string) => void;

  // Full-map world bounds for Bolshoy Istok
  private readonly bounds = { minX: -2800, maxX: 1900, minZ: -2500, maxZ: 900 };

  constructor(
    lod: LodHorizonData,
    landmarks: LandmarkMeta[],
    onTeleport: (x: number, z: number, yaw?: number, label?: string) => void
  ) {
    this.lod = lod;
    this.landmarks = landmarks;
    this.onTeleport = onTeleport;

    this.miniCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    this.miniCtx = this.miniCanvas.getContext('2d')!;
    this.fullCanvas = document.getElementById('fullmap-canvas') as HTMLCanvasElement;
    this.fullCtx = this.fullCanvas.getContext('2d')!;
    this.dialog = document.getElementById('map-dialog') as HTMLDialogElement;

    this.miniCanvas.addEventListener('click', () => this.open());
    document.getElementById('btn-map')?.addEventListener('click', () => this.open());
    document.getElementById('btn-close-map')?.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('click', (e) => {
      if (e.target === this.dialog) this.dialog.close();
    });

    // Click anywhere on full map to teleport VAZ-2107!
    this.fullCanvas.addEventListener('click', (e) => {
      const rect = this.fullCanvas.getBoundingClientRect();
      const u = (e.clientX - rect.left) / rect.width;
      const v = (e.clientY - rect.top) / rect.height;
      const wx = this.bounds.minX + u * (this.bounds.maxX - this.bounds.minX);
      const wz = this.bounds.minZ + v * (this.bounds.maxZ - this.bounds.minZ);
      // Snap to nearest landmark pin if clicked close to one
      for (const lm of this.landmarks) {
        if (Math.hypot(wx - lm.x, wz - lm.z) < 160) {
          this.onTeleport(lm.spawnX, lm.spawnZ, lm.spawnYaw, lm.name);
          this.dialog.close();
          return;
        }
      }
      this.onTeleport(wx, wz, undefined, 'Большой Исток');
      this.dialog.close();
    });

    // Populate landmark quick-teleport buttons inside map dialog
    const lmBar = document.getElementById('map-landmarks');
    if (lmBar) {
      for (const lm of this.landmarks) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'seg-btn';
        b.textContent = lm.name;
        b.addEventListener('click', () => {
          this.onTeleport(lm.spawnX, lm.spawnZ, lm.spawnYaw, lm.name);
          this.dialog.close();
        });
        lmBar.append(b);
      }
    }
  }

  open(): void {
    if (!this.dialog.open) {
      this.dialog.showModal();
      this.renderFull(0, 0, 0);
    }
  }

  update(px: number, pz: number, yaw: number): void {
    this.renderMini(px, pz, yaw);
    if (this.dialog.open) {
      this.renderFull(px, pz, yaw);
    }
  }

  private renderMini(px: number, pz: number, yaw: number): void {
    const ctx = this.miniCtx;
    const S = this.miniCanvas.width;
    const half = S * 0.5;
    const scale = S / 420; // ~210m view radius

    ctx.save();
    ctx.clearRect(0, 0, S, S);
    ctx.beginPath();
    ctx.arc(half, half, half - 2, 0, Math.PI * 2);
    ctx.clip();

    // Dark navy map base
    ctx.fillStyle = '#0e192b';
    ctx.fillRect(0, 0, S, S);

    ctx.translate(half, half);
    // North up is cleaner to read and matches reference when arrow rotates
    ctx.scale(scale, scale);
    ctx.translate(-px, -pz);

    // River Iset
    ctx.strokeStyle = '#255c8c';
    ctx.fillStyle = '#255c8c';
    ctx.lineWidth = 14;
    for (const w of this.lod.w) {
      if (w.p.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(w.p[0][0], w.p[0][1]);
      for (let i = 1; i < w.p.length; i++) ctx.lineTo(w.p[i][0], w.p[i][1]);
      if (w.poly) {
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.stroke();
      }
    }

    // Buildings near player
    ctx.fillStyle = '#1f2e47';
    for (const [cx, cz, w, d] of this.lod.b) {
      if (Math.abs(cx - px) > 260 || Math.abs(cz - pz) > 260) continue;
      ctx.fillRect(cx - w * 0.5, cz - d * 0.5, w, d);
    }

    // Railways
    ctx.strokeStyle = '#5a6678';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2.5;
    for (const line of this.lod.rail) {
      if (line.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(line[0][0], line[0][1]);
      for (let i = 1; i < line.length; i++) ctx.lineTo(line[i][0], line[i][1]);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Roads (golden major arteries, pale residential streets)
    for (const r of this.lod.r) {
      if (r.p.length < 2) continue;
      const major = ['primary', 'secondary', 'tertiary'].includes(r.k);
      ctx.strokeStyle = major ? '#f0a943' : '#52627b';
      ctx.lineWidth = major ? 6.5 : 3.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(r.p[0][0], r.p[0][1]);
      for (let i = 1; i < r.p.length; i++) ctx.lineTo(r.p[i][0], r.p[i][1]);
      ctx.stroke();
    }

    // Landmarks dots
    for (const lm of this.landmarks) {
      ctx.fillStyle = '#ffbc42';
      ctx.beginPath();
      ctx.arc(lm.x, lm.z, 7.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Player heading arrow
    ctx.translate(px, pz);
    ctx.rotate(-yaw + Math.PI);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0e192b';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(9, 10);
    ctx.lineTo(0, 5);
    ctx.lineTo(-9, 10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.restore();

    // Outer subtle ring & North indicator 'С'
    ctx.strokeStyle = 'rgba(215,230,248,0.5)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(half, half, half - 2, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#0e192b';
    ctx.beginPath();
    ctx.arc(half, 14, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f2b850';
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('С', half, 14);
  }

  private renderFull(px: number, pz: number, yaw: number): void {
    const ctx = this.fullCtx;
    const W = this.fullCanvas.width;
    const H = this.fullCanvas.height;
    const sx = W / (this.bounds.maxX - this.bounds.minX);
    const sz = H / (this.bounds.maxZ - this.bounds.minZ);
    const toX = (x: number) => (x - this.bounds.minX) * sx;
    const toY = (z: number) => (z - this.bounds.minZ) * sz;

    ctx.fillStyle = '#0e1828';
    ctx.fillRect(0, 0, W, H);

    // Water
    ctx.strokeStyle = '#255c8c';
    ctx.fillStyle = '#255c8c';
    ctx.lineWidth = 6;
    for (const w of this.lod.w) {
      if (w.p.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toX(w.p[0][0]), toY(w.p[0][1]));
      for (let i = 1; i < w.p.length; i++) ctx.lineTo(toX(w.p[i][0]), toY(w.p[i][1]));
      if (w.poly) {
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.stroke();
      }
    }

    // All 2,570 real OSM buildings
    ctx.fillStyle = '#1e2c44';
    for (const [cx, cz, w, d] of this.lod.b) {
      ctx.fillRect(toX(cx - w * 0.5), toY(cz - d * 0.5), Math.max(2, w * sx), Math.max(2, d * sz));
    }

    // Railway
    ctx.strokeStyle = '#738298';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 2;
    for (const line of this.lod.rail) {
      if (line.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toX(line[0][0]), toY(line[0][1]));
      for (let i = 1; i < line.length; i++) ctx.lineTo(toX(line[i][0]), toY(line[i][1]));
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Roads
    for (const r of this.lod.r) {
      if (r.p.length < 2) continue;
      const major = ['primary', 'secondary', 'tertiary'].includes(r.k);
      ctx.strokeStyle = major ? '#f0a943' : '#53657f';
      ctx.lineWidth = major ? 4.2 : 1.7;
      ctx.beginPath();
      ctx.moveTo(toX(r.p[0][0]), toY(r.p[0][1]));
      for (let i = 1; i < r.p.length; i++) ctx.lineTo(toX(r.p[i][0]), toY(r.p[i][1]));
      ctx.stroke();
    }

    // Landmark pins with clear Russian labels
    for (const lm of this.landmarks) {
      const lx = toX(lm.x);
      const ly = toY(lm.z);
      ctx.fillStyle = '#ffbb42';
      ctx.strokeStyle = '#0c1624';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(lx, ly, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(10,18,30,0.82)';
      const tw = ctx.measureText(lm.name).width + 12;
      ctx.fillRect(lx - tw * 0.5, ly - 32, tw, 20);
      ctx.fillStyle = '#fff5dc';
      ctx.fillText(lm.name, lx, ly - 17);
    }

    // Player arrow
    ctx.save();
    ctx.translate(toX(px), toY(pz));
    ctx.rotate(-yaw + Math.PI);
    ctx.fillStyle = '#ff5a4f';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
