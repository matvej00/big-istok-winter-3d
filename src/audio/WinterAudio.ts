import type { VehicleTelemetry } from '../vehicle/Vaz2107Vehicle';

/**
 * 0.00 MB Procedural Web Audio API winter driving soundscape:
 *  - Authentic VAZ-2107 4-cylinder engine purr/growl sweeping smoothly with RPM & throttle
 *  - Winter snowy/icy tire roll + crisp sideways snow-drift hiss when driftAngleDeg > 8°
 *  - Soft frosty Ural winter breeze
 * Lazily unlocked on first user gesture (silent & error-free in headless Playwright!).
 */
export class WinterAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private engGain: GainNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private hornGain: GainNode | null = null;
  private muted = false;
  private initialized = false;

  get isMuted(): boolean {
    return this.muted;
  }

  init(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.32;
      master.connect(ctx.destination);
      this.masterGain = master;

      // 1. VAZ-2107 4-cylinder engine synth (detuned sawtooth + warm triangle sub)
      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 180;
      engFilter.Q.value = 1.8;
      const engGain = ctx.createGain();
      engGain.gain.value = 0.14;
      engFilter.connect(engGain).connect(master);

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 48;
      osc1.connect(engFilter);
      osc1.start();

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 24;
      osc2.connect(engFilter);
      osc2.start();

      this.osc1 = osc1;
      this.osc2 = osc2;
      this.engFilter = engFilter;
      this.engGain = engGain;

      // Shared 2-second pink-ish noise buffer for tires & winter breeze
      const bufSize = ctx.sampleRate * 2;
      const nBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = nBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < bufSize; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.95 * b2 + w * 0.048;
        data[i] = (b0 + b1 + b2 + w * 0.18) * 0.65;
      }

      // 2. Icy tire roll & snow-slide drift hiss
      const tireSrc = ctx.createBufferSource();
      tireSrc.buffer = nBuf;
      tireSrc.loop = true;
      const tireFilter = ctx.createBiquadFilter();
      tireFilter.type = 'bandpass';
      tireFilter.frequency.value = 420;
      tireFilter.Q.value = 1.1;
      const tireGain = ctx.createGain();
      tireGain.gain.value = 0.0;
      tireSrc.connect(tireFilter).connect(tireGain).connect(master);
      tireSrc.start();
      this.tireFilter = tireFilter;
      this.tireGain = tireGain;

      // 3. Gentle Ural winter breeze
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = nBuf;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'lowpass';
      windFilter.frequency.value = 260;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.045;
      windSrc.connect(windFilter).connect(windGain).connect(master);
      windSrc.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      this.initialized = true;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } catch {
      // Silently ignore Web Audio failures in restricted/headless environments
    }
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.32, this.ctx.currentTime, 0.06);
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Classic dual-tone Soviet VAZ-2107 reed horn (410 Hz + 515 Hz through bandpass filter) */
  setHorn(active: boolean): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (active && !this.hornGain) {
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1100;
      bp.Q.value = 0.8;
      const g = this.ctx.createGain();
      g.gain.value = 0;
      bp.connect(g).connect(this.masterGain);
      const o1 = this.ctx.createOscillator();
      o1.type = 'sawtooth';
      o1.frequency.value = 410;
      o1.connect(bp);
      o1.start();
      const o2 = this.ctx.createOscillator();
      o2.type = 'sawtooth';
      o2.frequency.value = 515;
      o2.connect(bp);
      o2.start();
      this.hornGain = g;
    }
    if (this.hornGain) {
      this.hornGain.gain.cancelScheduledValues(now);
      this.hornGain.gain.setTargetAtTime(active ? 0.22 : 0.0, now, active ? 0.025 : 0.045);
    }
  }

  update(tel: VehicleTelemetry, throttle: number, timeSec: number): void {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Engine frequency & warmth
    const rpmNorm = Math.max(0, Math.min(1, (tel.rpm - 850) / 5200));
    const baseFreq = 38 + rpmNorm * 112 + throttle * 14;
    this.osc1?.frequency.setTargetAtTime(baseFreq, now, 0.05);
    this.osc2?.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.05);
    this.engFilter?.frequency.setTargetAtTime(160 + rpmNorm * 620 + throttle * 240, now, 0.06);
    this.engGain?.gain.setTargetAtTime(0.08 + rpmNorm * 0.09 + throttle * 0.06, now, 0.05);

    // Tire roll + crisp snow-drift hiss
    const spdNorm = Math.min(1, tel.speedKmh / 90);
    const driftFactor = tel.driftAngleDeg > 8 ? Math.min(1, (tel.driftAngleDeg - 8) / 36) : 0;
    this.tireFilter?.frequency.setTargetAtTime(320 + spdNorm * 480 + driftFactor * 1150, now, 0.08);
    this.tireGain?.gain.setTargetAtTime(spdNorm * 0.09 + driftFactor * 0.22, now, 0.06);

    // Subtle Ural wind swell
    const gust = 0.5 + 0.5 * Math.sin(timeSec * 0.23) * Math.cos(timeSec * 0.11);
    this.windFilter?.frequency.setTargetAtTime(180 + gust * 220, now, 0.2);
    this.windGain?.gain.setTargetAtTime(0.03 + gust * 0.03, now, 0.2);
  }
}
