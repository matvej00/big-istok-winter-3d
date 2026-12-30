import type { TimeOfDay } from '../engine/LightingSystem';
import type { VehicleTelemetry } from '../vehicle/Vaz2107Vehicle';
import { CREDITS_LIST } from '../data/credits';

export interface HudCallbacks {
  onStartGame: () => void;
  onOpenMap: () => void;
  onToggleTime: (t: TimeOfDay) => void;
  onToggleCamera: () => void;
  onToggleHeadlights: () => void;
  onToggleAudio?: () => boolean;
  onResetCar: () => void;
  onQualityChange: (q: 'auto' | 'mobile' | 'high') => void;
}

export interface TouchControlState {
  left: boolean;
  right: boolean;
  gas: boolean;
  brake: boolean;
  handbrake: boolean;
}

export class HudManager {
  readonly touch: TouchControlState = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    handbrake: false,
  };

  private readonly startOverlay: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly startMapBtn: HTMLButtonElement;
  private readonly speedEl: HTMLElement;
  private readonly gearEl: HTMLElement;
  private readonly streetEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly needleEl: SVGLineElement;
  private readonly menuDialog: HTMLDialogElement;
  private readonly creditsDialog: HTMLDialogElement;
  private readonly timeBtn: HTMLButtonElement;
  private readonly lightsBtn: HTMLButtonElement;
  private fpsSamples: number[] = [];
  private currentTime: TimeOfDay = 'day';

  constructor(callbacks: HudCallbacks) {
    this.startOverlay = document.getElementById('start-overlay')!;
    this.playBtn = document.getElementById('btn-play') as HTMLButtonElement;
    this.startMapBtn = document.getElementById('btn-start-map') as HTMLButtonElement;
    this.speedEl = document.getElementById('hud-speed')!;
    this.gearEl = document.getElementById('hud-gear')!;
    this.streetEl = document.getElementById('hud-street')!;
    this.fpsEl = document.getElementById('hud-fps')!;
    this.needleEl = document.getElementById('speedo-needle') as unknown as SVGLineElement;
    this.menuDialog = document.getElementById('menu-dialog') as HTMLDialogElement;
    this.creditsDialog = document.getElementById('credits-dialog') as HTMLDialogElement;
    this.timeBtn = document.getElementById('btn-time-toggle') as HTMLButtonElement;
    this.lightsBtn = document.getElementById('btn-lights') as HTMLButtonElement;

    this.buildSpeedoTicks();
    this.populateCreditsModal();

    // Start overlay actions
    this.playBtn.addEventListener('click', () => {
      this.enterGame();
      callbacks.onStartGame();
    });
    this.startMapBtn.addEventListener('click', () => {
      this.enterGame();
      callbacks.onStartGame();
      callbacks.onOpenMap();
    });

    // Sync Day/Evening buttons across start screen, HUD, and menu
    const applyTime = (mode: TimeOfDay) => {
      this.currentTime = mode;
      const isEve = mode === 'evening';
      document.getElementById('start-day')?.classList.toggle('active', !isEve);
      document.getElementById('start-evening')?.classList.toggle('active', isEve);
      document.getElementById('start-day')?.setAttribute('aria-pressed', String(!isEve));
      document.getElementById('start-evening')?.setAttribute('aria-pressed', String(isEve));
      document.getElementById('opt-day')?.classList.toggle('active', !isEve);
      document.getElementById('opt-evening')?.classList.toggle('active', isEve);
      this.timeBtn.textContent = isEve ? '🌙' : '☀';
      this.timeBtn.setAttribute('aria-pressed', String(isEve));
      callbacks.onToggleTime(mode);
    };
    document.getElementById('start-day')?.addEventListener('click', () => applyTime('day'));
    document.getElementById('start-evening')?.addEventListener('click', () => applyTime('evening'));
    document.getElementById('opt-day')?.addEventListener('click', () => applyTime('day'));
    document.getElementById('opt-evening')?.addEventListener('click', () => applyTime('evening'));
    this.timeBtn.addEventListener('click', () => applyTime(this.currentTime === 'day' ? 'evening' : 'day'));

    // Menu & Credits dialogs
    document.getElementById('btn-menu')?.addEventListener('click', () => {
      if (!this.menuDialog.open) this.menuDialog.showModal();
    });
    document.getElementById('btn-close-menu')?.addEventListener('click', () => this.menuDialog.close());
    document.getElementById('btn-open-credits')?.addEventListener('click', () => {
      this.menuDialog.close();
      this.creditsDialog.showModal();
    });
    document.getElementById('btn-close-credits')?.addEventListener('click', () => this.creditsDialog.close());
    for (const dlg of [this.menuDialog, this.creditsDialog]) {
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) dlg.close();
      });
    }

    // Quality buttons
    for (const q of ['auto', 'mobile', 'high'] as const) {
      document.getElementById(`opt-q-${q}`)?.addEventListener('click', () => {
        for (const o of ['auto', 'mobile', 'high']) {
          document.getElementById(`opt-q-${o}`)?.classList.toggle('active', o === q);
        }
        callbacks.onQualityChange(q);
      });
    }

    // Quick buttons
    document.getElementById('btn-camera')?.addEventListener('click', () => callbacks.onToggleCamera());
    this.lightsBtn.addEventListener('click', () => callbacks.onToggleHeadlights());
    const audioBtn = document.getElementById('btn-audio') as HTMLButtonElement | null;
    audioBtn?.addEventListener('click', () => {
      if (!callbacks.onToggleAudio) return;
      const muted = callbacks.onToggleAudio();
      audioBtn.textContent = muted ? '🔇' : '🔊';
      audioBtn.setAttribute('aria-pressed', String(!muted));
    });
    document.getElementById('btn-reset')?.addEventListener('click', () => callbacks.onResetCar());

    // FPS toggle
    const fpsToggle = document.getElementById('opt-fps') as HTMLInputElement | null;
    fpsToggle?.addEventListener('change', () => {
      this.fpsEl.classList.toggle('hidden', !fpsToggle.checked);
    });

    // Touch controls visibility toggle
    const touchWrap = document.getElementById('touch-controls')!;
    const touchToggle = document.getElementById('opt-touch') as HTMLInputElement | null;
    if (touchToggle) {
      const autoTouch = window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 820;
      touchToggle.checked = autoTouch;
      touchWrap.classList.toggle('force-show', autoTouch);
      touchToggle.addEventListener('change', () => {
        touchWrap.classList.toggle('force-show', touchToggle.checked);
      });
    }

    const bindHold = (id: string, key: keyof TouchControlState) => {
      const el = document.getElementById(id);
      if (!el) return;
      const down = (e: Event) => { e.preventDefault(); this.touch[key] = true; el.classList.add('pressed'); };
      const up = (e: Event) => { e.preventDefault(); this.touch[key] = false; el.classList.remove('pressed'); };
      el.addEventListener('pointerdown', down);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('pointerleave', up);
    };
    bindHold('touch-left', 'left');
    bindHold('touch-right', 'right');
    bindHold('touch-gas', 'gas');
    bindHold('touch-brake', 'brake');
    bindHold('touch-handbrake', 'handbrake');
  }

  setReady(): void {
    this.playBtn.disabled = false;
    this.playBtn.textContent = 'Поехали';
    this.startMapBtn.disabled = false;
  }

  enterGame(): void {
    this.startOverlay.classList.add('fade-out');
    setTimeout(() => this.startOverlay.classList.add('hidden'), 420);
    for (const id of ['hud-top', 'minimap-wrap', 'speedo-wrap', 'hud-hint', 'touch-controls']) {
      document.getElementById(id)?.classList.remove('hidden');
    }
  }

  syncTimeLabel(mode: TimeOfDay): void {
    this.currentTime = mode;
    const isEve = mode === 'evening';
    this.timeBtn.textContent = isEve ? '🌙' : '☀';
    this.timeBtn.setAttribute('aria-pressed', String(isEve));
    document.getElementById('start-day')?.classList.toggle('active', !isEve);
    document.getElementById('start-evening')?.classList.toggle('active', isEve);
    document.getElementById('opt-day')?.classList.toggle('active', !isEve);
    document.getElementById('opt-evening')?.classList.toggle('active', isEve);
  }

  setStreet(name: string): void {
    if (this.streetEl.textContent !== name) {
      this.streetEl.textContent = name;
    }
  }

  private buildSpeedoTicks(): void {
    const g = document.getElementById('speedo-ticks');
    if (!g) return;
    const ns = 'http://www.w3.org/2000/svg';
    for (let v = 0; v <= 160; v += 20) {
      const ang = (-125 + (v / 160) * 250) * (Math.PI / 180);
      const r1 = 48;
      const r2 = v % 40 === 0 ? 40 : 44;
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', String(60 + Math.sin(ang) * r1));
      line.setAttribute('y1', String(60 - Math.cos(ang) * r1));
      line.setAttribute('x2', String(60 + Math.sin(ang) * r2));
      line.setAttribute('y2', String(60 - Math.cos(ang) * r2));
      line.setAttribute('stroke', v >= 120 ? '#f08636' : 'rgba(220,234,250,0.65)');
      line.setAttribute('stroke-width', v % 40 === 0 ? '2.2' : '1.3');
      g.append(line);
      if (v % 40 === 0) {
        const tx = document.createElementNS(ns, 'text');
        tx.setAttribute('x', String(60 + Math.sin(ang) * 32));
        tx.setAttribute('y', String(60 - Math.cos(ang) * 32 + 3.5));
        tx.setAttribute('fill', '#d6e4f4');
        tx.setAttribute('font-size', '9');
        tx.setAttribute('font-weight', '700');
        tx.setAttribute('text-anchor', 'middle');
        tx.textContent = String(v);
        g.append(tx);
      }
    }
  }

  private populateCreditsModal(): void {
    const list = document.getElementById('credits-modal-list');
    if (!list) return;
    for (const item of CREDITS_LIST) {
      const row = document.createElement('div');
      row.className = 'credit-row';
      const title = document.createElement('strong');
      title.textContent = item.name;
      const meta = document.createElement('span');
      meta.textContent = `${item.author} — ${item.license}`;
      row.append(title, meta);
      list.append(row);
    }
  }

  update(tel: VehicleTelemetry, dt: number, drawCalls: number): void {
    const kmh = tel.speedKmh < 1.6 ? 0 : Math.min(180, Math.round(tel.speedKmh));
    this.speedEl.textContent = String(kmh);
    this.gearEl.textContent = tel.gear;
    const deg = -125 + (kmh / 160) * 250;
    this.needleEl.setAttribute('transform', `rotate(${deg.toFixed(1)} 60 60)`);
    this.lightsBtn.setAttribute('aria-pressed', String(tel.headlightsOn));

    if (dt > 0.001) {
      this.fpsSamples.push(1 / dt);
      if (this.fpsSamples.length > 24) this.fpsSamples.shift();
      const avg = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;
      this.fpsEl.textContent = `${Math.round(avg)} FPS · ${drawCalls} dc`;
    }
  }
}
