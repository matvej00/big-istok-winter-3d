import type { TimeOfDay } from '../engine/LightingSystem';
import type { VehicleTelemetry } from '../vehicle/Vaz2107Vehicle';
import { CREDITS_LIST } from '../data/credits';

export interface HudCallbacks {
  onToggleTime: (t: TimeOfDay) => void;
  onToggleCamera: () => void;
  onToggleHeadlights: () => void;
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

  private readonly speedEl: HTMLElement;
  private readonly gearEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly infoEl: HTMLElement;
  private readonly menuDialog: HTMLDialogElement;
  private readonly creditsDialog: HTMLDialogElement;
  private readonly timeBtn: HTMLButtonElement;
  private readonly lightsBtn: HTMLButtonElement;
  private fpsSamples: number[] = [];

  constructor(callbacks: HudCallbacks) {
    this.speedEl = document.getElementById('hud-speed')!;
    this.gearEl = document.getElementById('hud-gear')!;
    this.fpsEl = document.getElementById('hud-fps')!;
    this.infoEl = document.getElementById('hud-status')!;
    this.menuDialog = document.getElementById('menu-dialog') as HTMLDialogElement;
    this.creditsDialog = document.getElementById('credits-dialog') as HTMLDialogElement;
    this.timeBtn = document.getElementById('btn-time-toggle') as HTMLButtonElement;
    this.lightsBtn = document.getElementById('btn-lights') as HTMLButtonElement;

    this.populateCreditsModal();

    // Header actions
    document.getElementById('btn-menu')?.addEventListener('click', () => {
      if (!this.menuDialog.open) this.menuDialog.showModal();
    });
    document.getElementById('btn-close-menu')?.addEventListener('click', () => this.menuDialog.close());
    document.getElementById('btn-open-credits')?.addEventListener('click', () => {
      this.menuDialog.close();
      this.creditsDialog.showModal();
    });
    document.getElementById('btn-close-credits')?.addEventListener('click', () => this.creditsDialog.close());

    // Close dialogs on backdrop click
    for (const dlg of [this.menuDialog, this.creditsDialog]) {
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) dlg.close();
      });
    }

    // Time of day switch (Day / Evening)
    const setDay = document.getElementById('opt-day') as HTMLButtonElement | null;
    const setEve = document.getElementById('opt-evening') as HTMLButtonElement | null;
    const syncTimeUi = (mode: TimeOfDay) => {
      setDay?.classList.toggle('active', mode === 'day');
      setEve?.classList.toggle('active', mode === 'evening');
      if (this.timeBtn) {
        this.timeBtn.textContent = mode === 'day' ? '☀ День' : '🌙 Вечер';
        this.timeBtn.setAttribute('aria-pressed', String(mode === 'evening'));
      }
    };
    let currentTime: TimeOfDay = 'day';
    const toggleTime = (next: TimeOfDay) => {
      currentTime = next;
      syncTimeUi(next);
      callbacks.onToggleTime(next);
    };
    setDay?.addEventListener('click', () => toggleTime('day'));
    setEve?.addEventListener('click', () => toggleTime('evening'));
    this.timeBtn?.addEventListener('click', () => toggleTime(currentTime === 'day' ? 'evening' : 'day'));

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
    this.lightsBtn?.addEventListener('click', () => callbacks.onToggleHeadlights());
    document.getElementById('btn-reset')?.addEventListener('click', () => callbacks.onResetCar());

    // Touch controls visibility toggle
    const touchWrap = document.getElementById('touch-controls')!;
    const touchToggle = document.getElementById('opt-touch') as HTMLInputElement | null;
    if (touchToggle) {
      touchToggle.checked = window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 820;
      touchWrap.classList.toggle('force-show', touchToggle.checked);
      touchToggle.addEventListener('change', () => {
        touchWrap.classList.toggle('force-show', touchToggle.checked);
      });
    }

    // Multi-touch bindings for mobile pedals & steering
    const bindHold = (id: string, key: keyof TouchControlState) => {
      const el = document.getElementById(id);
      if (!el) return;
      const down = (e: Event) => {
        e.preventDefault();
        this.touch[key] = true;
        el.classList.add('pressed');
      };
      const up = (e: Event) => {
        e.preventDefault();
        this.touch[key] = false;
        el.classList.remove('pressed');
      };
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

  setStatus(text: string): void {
    if (this.infoEl) this.infoEl.textContent = text;
  }

  update(tel: VehicleTelemetry, dt: number, drawCalls: number, triangles: number): void {
    const kmh = Math.round(tel.speedKmh);
    this.speedEl.textContent = String(kmh);
    this.gearEl.textContent = tel.gear;
    this.lightsBtn.setAttribute('aria-pressed', String(tel.headlightsOn));

    if (dt > 0.001) {
      this.fpsSamples.push(1 / dt);
      if (this.fpsSamples.length > 24) this.fpsSamples.shift();
      const avg = this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length;
      this.fpsEl.textContent = `${Math.round(avg)} FPS · ${drawCalls} dc · ${Math.round(triangles / 1000)}k Δ`;
    }
  }
}
