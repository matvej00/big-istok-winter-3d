import type { LandmarkMeta, LodHorizonData } from '../types/world';

/**
 * Circular dark-navy OSM Minimap + Full-screen Interactive Map Dialog (M)
 * Inspired by «Зимний Курск» (step_14_shot_2.png):
 *  - Green forest/park zones (`lodData.woods`)
 *  - Crisp blue River Iset (`lodData.w`)
 *  - Building footprints
 *  - Color-coded road hierarchy + rotated Russian street name labels
 *  - Golden landmark markers with click-to-teleport on full map
 */
export class Minimap {
  private readonly miniCanvas: HTMLCanvasElement;
  private readonly miniCtx: CanvasRenderingContext2D;
  private readonly fullCanvas: HTMLCanvasElement;
  private readonly fullCtx: CanvasRenderingContext2D;
  private readonly dialog: HTMLDialogElement;
  private readonly landmarkRow: HTMLElement;

  private readonly data: LodHorizonData;
  private readonly landmarks: LandmarkMeta[];
  private readonly onTeleport: (x: number, z: number, yaw?: number, label?: string) => void;

  private viewScale = 0.26;
  private viewCx = 120;
  private viewCz = -200;

  constructor(
    data: LodHorizonData,
    landmarks: LandmarkMeta[],
    onTeleport: (x: number, z: number, yaw?: number, label?: string) => void
  ) {
    this.data = data;
    this.landmarks = landmarks;
    this.onTeleport = onTeleport;

    this.miniCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    this.miniCtx = this.miniCanvas.getContext('2d')!;
    this.fullCanvas = document.getElementById('fullmap-canvas') as HTMLCanvasElement;
    this.fullCtx = this.fullCanvas.getContext('2d')!;
    this.dialog = document.getElementById('map-dialog') as HTMLDialogElement;
    this.landmarkRow = document.getElementById('map-landmarks') as HTMLElement;

    this.buildLandmarkButtons();
    this.bindEvents();
  }

  private buildLandmarkButtons(): void {
    this.landmarkRow.innerHTML = '';
    for (const lm of this.landmarks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = lm.name;
      btn.addEventListener('click', () => {
        this.onTeleport(lm.spawnX, lm.spawnZ, lm.spawnYaw, lm.name);
        this.close();
      });
      this.landmarkRow.appendChild(btn);
    }
  }

  private bindEvents(): void {
    const closeBtn = document.getElementById('btn-close-map');
    closeBtn?.addEventListener('click', () => this.close());
    this.dialog.addEventListener('click', (e) => {
      if (e.target === this.dialog) this.close();
    });

    this.fullCanvas.addEventListener('click', (e) => {
      const rect = this.fullCanvas.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * this.fullCanvas.width;
      const py = ((e.clientY - rect.top) / rect.height) * this.fullCanvas.height;
      const wx = this.viewCx + (px - this.fullCanvas.width * 0.5) / this.viewScale;
      const wz = this.viewCz + (py - this.fullCanvas.height * 0.5) / this.viewScale;
      this.onTeleport(wx, wz, 0, 'Выбранная точка');
      this.close();
    });
  }

  open(): void {
    if (!this.dialog.open) this.dialog.showModal();
    this.renderFull(this.lastPlayerX, this.lastPlayerZ, this.lastYaw);
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }

  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private lastYaw = 0;

  update(px: number, pz: number, yawRad: number): void {
    this.lastPlayerX = px;
    this.lastPlayerZ = pz;
    this.lastYaw = yawRad;
    this.renderMini(px, pz, yawRad);
    if (this.dialog.open) this.renderFull(px, pz, yawRad);
  }

  private drawMapLayer(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    cx: number,
    cz: number,
    scale: number,
    showLabels: boolean
  ): void {
    ctx.fillStyle = '#0e1726';
    ctx.fillRect(0, 0, W, H);

    const sx = (wx: number) => W * 0.5 + (wx - cx) * scale;
    const sy = (wz: number) => H * 0.5 + (wz - cz) * scale;

    // 1. Forest & park greenery zones
    if (this.data.woods) {
      ctx.fillStyle = 'rgba(34, 72, 48, 0.58)';
      for (const wd of this.data.woods) {
        if (wd.p.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(sx(wd.p[0][0]), sy(wd.p[0][1]));
        for (let i = 1; i < wd.p.length; i++) ctx.lineTo(sx(wd.p[i][0]), sy(wd.p[i][1]));
        ctx.closePath();
        ctx.fill();
      }
    }

    // 2. Water / River Iset
    ctx.strokeStyle = '#1e5b88';
    ctx.fillStyle = '#1e5b88';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const w of this.data.w) {
      if (w.p.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(sx(w.p[0][0]), sy(w.p[0][1]));
      for (let i = 1; i < w.p.length; i++) ctx.lineTo(sx(w.p[i][0]), sy(w.p[i][1]));
      if (w.poly) {
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.lineWidth = Math.max(2, 16 * scale);
        ctx.stroke();
      }
    }

    // 3. Buildings (dark muted navy-slate blocks)
    ctx.fillStyle = '#25354f';
    for (const b of this.data.b) {
      const [bx, bz, bw, bd] = b;
      const x = sx(bx), y = sy(bz);
      if (x < -30 || x > W + 30 || y < -30 || y > H + 30) continue;
      const rw = Math.max(1.5, bw * scale);
      const rh = Math.max(1.5, bd * scale);
      ctx.fillRect(x - rw * 0.5, y - rh * 0.5, rw, rh);
    }

    // 4. Railway tracks
    ctx.strokeStyle = 'rgba(180,192,208,0.45)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = Math.max(1, 2.2 * scale);
    for (const r of this.data.rail) {
      if (r.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(sx(r[0][0]), sy(r[0][1]));
      for (let i = 1; i < r.length; i++) ctx.lineTo(sx(r[i][0]), sy(r[i][1]));
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 5. Roads hierarchy (residential slate -> tertiary amber -> secondary bright orange!)
    for (const r of this.data.r) {
      if (r.p.length < 2) continue;
      const isSec = r.k === 'secondary' || r.k === 'primary';
      const isTert = r.k === 'tertiary';
      ctx.strokeStyle = isSec ? '#f59f38' : isTert ? '#e0b868' : 'rgba(165, 182, 206, 0.42)';
      ctx.lineWidth = isSec ? Math.max(2.6, 8.5 * scale) : isTert ? Math.max(2.0, 6.2 * scale) : Math.max(1.0, 3.0 * scale);
      ctx.beginPath();
      ctx.moveTo(sx(r.p[0][0]), sy(r.p[0][1]));
      for (let i = 1; i < r.p.length; i++) ctx.lineTo(sx(r.p[i][0]), sy(r.p[i][1]));
      ctx.stroke();
    }

    // 6. Rotated Russian street labels on full map (skip any label colliding with a landmark marker!)
    if (showLabels) {
      ctx.font = '600 10.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lmScreen = this.landmarks.map((lm) => [sx(lm.x), sy(lm.z)]);
      const used = new Set<string>();
      for (const r of this.data.r) {
        if (!r.n || used.has(r.n)) continue;
        if (!['улица Ленина', 'Красноармейская улица', 'улица Декабристов', 'Кооперативная улица', 'улица Свердлова', 'Советская улица', 'улица Металлистов', 'Колхозная улица', 'улица Калинина', 'улица Демьяна Бедного'].includes(r.n)) continue;
        if (r.p.length < 2) continue;
        const mid = Math.floor(r.p.length / 2);
        const a = r.p[Math.max(0, mid - 1)];
        const b = r.p[Math.min(r.p.length - 1, mid)];
        const mx = sx((a[0] + b[0]) * 0.5);
        const my = sy((a[1] + b[1]) * 0.5);
        if (mx < 36 || mx > W - 36 || my < 24 || my > H - 24) continue;
        if (lmScreen.some(([lx, ly]) => Math.hypot(mx - lx, my - ly) < 58)) continue;
        let ang = Math.atan2(sy(b[1]) - sy(a[1]), sx(b[0]) - sx(a[0]));
        if (ang > Math.PI * 0.5) ang -= Math.PI;
        if (ang < -Math.PI * 0.5) ang += Math.PI;
        used.add(r.n);
        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(ang);
        ctx.strokeStyle = 'rgba(10,16,28,0.92)';
        ctx.lineWidth = 3.2;
        ctx.strokeText(r.n, 0, 0);
        ctx.fillStyle = '#e8eef6';
        ctx.fillText(r.n, 0, 0);
        ctx.restore();
      }
    }

    // 7. Landmark amber markers
    for (const lm of this.landmarks) {
      const lx = sx(lm.x), ly = sy(lm.z);
      ctx.fillStyle = '#ffb838';
      ctx.beginPath();
      ctx.arc(lx, ly, showLabels ? 7.5 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#0e1726';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      if (showLabels) {
        ctx.font = 'bold 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.strokeStyle = 'rgba(10,16,28,0.95)';
        ctx.lineWidth = 3.5;
        ctx.strokeText(lm.name, lx, ly - 15);
        ctx.fillStyle = '#ffdf92';
        ctx.fillText(lm.name, lx, ly - 15);
      }
    }
  }

  private renderMini(px: number, pz: number, yawRad: number): void {
    const W = this.miniCanvas.width;
    const H = this.miniCanvas.height;
    const ctx = this.miniCtx;
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, W * 0.49, 0, Math.PI * 2);
    ctx.clip();

    this.drawMapLayer(ctx, W, H, px, pz, 0.42, false);

    // North indicator
    ctx.fillStyle = '#f4bf50';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('С', W * 0.5, 13);

    // Player VAZ arrow
    ctx.translate(W * 0.5, H * 0.5);
    ctx.rotate(-yawRad + Math.PI);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#d62828';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  }

  private renderFull(px: number, pz: number, yawRad: number): void {
    const W = this.fullCanvas.width;
    const H = this.fullCanvas.height;
    const ctx = this.fullCtx;
    this.viewCx = 140;
    this.viewCz = -220;
    this.viewScale = 0.28;
    this.drawMapLayer(ctx, W, H, this.viewCx, this.viewCz, this.viewScale, true);

    const sx = W * 0.5 + (px - this.viewCx) * this.viewScale;
    const sy = H * 0.5 + (pz - this.viewCz) * this.viewScale;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-yawRad + Math.PI);
    ctx.fillStyle = '#ff4b4b';
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
}
