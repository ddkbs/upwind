import type { SimulationState } from '../types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Pure procedural Web Audio synthesizer for UPWIND.
 * Generates ocean surf, wind whistle, board carving spray, and impact splashes
 * with zero external audio assets. Starts muted until enabled by a user gesture.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private surfSource: AudioBufferSourceNode | null = null;
  private surfFilter: BiquadFilterNode | null = null;
  private surfGain: GainNode | null = null;

  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private windBedSource: AudioBufferSourceNode | null = null;
  private windBedFilter: BiquadFilterNode | null = null;
  private windBedGain: GainNode | null = null;

  private carveSource: AudioBufferSourceNode | null = null;
  private carveHighpass: BiquadFilterNode | null = null;
  private carveGain: GainNode | null = null;

  private whiteBuffer: AudioBuffer | null = null;
  private pinkBuffer: AudioBuffer | null = null;

  private enabled = false;
  private disposed = false;
  private readonly handleVisibilityChange: () => void;

  constructor() {
    this.handleVisibilityChange = () => {
      if (!this.ctx || !this.enabled || this.disposed) return;
      if (document.hidden) {
        if (this.ctx.state === 'running') {
          void this.ctx.suspend().catch(() => undefined);
        }
      } else if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => undefined);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(on: boolean): void {
    if (this.disposed) return;
    this.enabled = on;

    if (on) {
      this.ensureInitialized();
      if (!this.ctx || !this.masterGain) {
        this.enabled = false;
        return;
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => undefined);
      }
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.setTargetAtTime(1.0, now, 0.08);
    } else if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.setTargetAtTime(0.0, now, 0.06);
    }
  }

  public update(state: SimulationState): void {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    if (
      !this.surfFilter ||
      !this.surfGain ||
      !this.windFilter ||
      !this.windGain ||
      !this.windBedFilter ||
      !this.windBedGain ||
      !this.carveHighpass ||
      !this.carveGain
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const windNorm = clamp((state.windKnots - 8) / 28, 0, 1);

    // 1. Ocean surf ambient: gently undulating low-pass pink/brown noise
    const swellCycle = 0.5 + 0.5 * Math.sin(state.time * 0.72);
    const secondaryWave = 0.5 + 0.5 * Math.sin(state.time * 0.31 + 1.4);
    const surfMod = 0.65 * swellCycle + 0.35 * secondaryWave;
    const surfCutoff = 155 + surfMod * 165 + windNorm * 95;
    const surfLevel = 0.11 + surfMod * 0.09 + windNorm * 0.05;

    this.surfFilter.frequency.setTargetAtTime(surfCutoff, now, 0.14);
    this.surfGain.gain.setTargetAtTime(surfLevel, now, 0.14);

    // 2. Wind whistle + coastal rush: responds to windKnots, kite speed & line tension
    const tensionNorm = clamp(state.kite.lineTensionN / 1600, 0, 1);
    const kiteSpeed = Math.hypot(
      state.kite.velocity.x,
      state.kite.velocity.y,
      state.kite.velocity.z
    );
    const apparentNorm = clamp(kiteSpeed / 26, 0, 1);
    const whistleEnergy = clamp(
      windNorm * 0.55 + tensionNorm * 0.3 + apparentNorm * 0.35,
      0,
      1.2
    );

    const whistleFreq = 360 + windNorm * 460 + apparentNorm * 320 + tensionNorm * 140;
    const whistleLevel = 0.015 + whistleEnergy * 0.065;
    this.windFilter.frequency.setTargetAtTime(whistleFreq, now, 0.09);
    this.windGain.gain.setTargetAtTime(whistleLevel, now, 0.09);

    const bedFreq = 190 + windNorm * 180 + apparentNorm * 80;
    const bedLevel = 0.025 + windNorm * 0.06 + state.kite.powerFactor * 0.025;
    this.windBedFilter.frequency.setTargetAtTime(bedFreq, now, 0.12);
    this.windBedGain.gain.setTargetAtTime(bedLevel, now, 0.12);

    // 3. Board carving hiss: high-pass water spray proportional to sprayIntensity & speedMs
    const onWater = !state.board.isAirborne && state.rider.posture !== 'crashing';
    if (!onWater) {
      this.carveGain.gain.setTargetAtTime(0.0, now, 0.035);
    } else {
      const speedNorm = clamp(state.board.speedMs / 16, 0, 1);
      const spray = clamp(state.board.sprayIntensity, 0, 1);
      const carveEnergy = speedNorm * (0.28 + 0.72 * spray);
      const carveCutoff = 1700 + speedNorm * 1300 + spray * 500;
      const carveLevel = carveEnergy * 0.18;

      this.carveHighpass.frequency.setTargetAtTime(carveCutoff, now, 0.06);
      this.carveGain.gain.setTargetAtTime(carveLevel, now, 0.05);
    }
  }

  public triggerSplash(intensity: number): void {
    if (!this.enabled || !this.ctx || !this.masterGain || !this.whiteBuffer) return;
    if (this.ctx.state !== 'running') return;

    const power = clamp(intensity, 0.08, 1.5);
    const now = this.ctx.currentTime;
    const duration = 0.38 + power * 0.34;

    // Sculpted noise spray burst
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.whiteBuffer;
    noise.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 0.85;
    filter.frequency.setValueAtTime(1900 + power * 900, now);
    filter.frequency.exponentialRampToValueAtTime(340, now + duration);

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.linearRampToValueAtTime(0.24 * Math.min(power, 1.2), now + 0.014);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.masterGain);

    noise.onended = () => {
      noise.disconnect();
      filter.disconnect();
      noiseGain.disconnect();
    };
    const offset = Math.random() * Math.max(0.1, this.whiteBuffer.duration - 0.5);
    noise.start(now, offset);
    noise.stop(now + duration + 0.02);

    // Low water impact thump
    const thump = this.ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(105 + power * 38, now);
    thump.frequency.exponentialRampToValueAtTime(36, now + 0.2);

    const thumpGain = this.ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.linearRampToValueAtTime(0.22 * Math.min(power, 1.15), now + 0.01);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    thump.connect(thumpGain);
    thumpGain.connect(this.masterGain);

    thump.onended = () => {
      thump.disconnect();
      thumpGain.disconnect();
    };
    thump.start(now);
    thump.stop(now + 0.26);
  }

  public dispose(): void {
    this.disposed = true;
    this.enabled = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }

    const sources = [
      this.surfSource,
      this.windSource,
      this.windBedSource,
      this.carveSource,
    ];
    for (const src of sources) {
      if (src) {
        try {
          src.stop();
          src.disconnect();
        } catch {
          // Ignore already stopped sources
        }
      }
    }

    this.surfSource = null;
    this.surfFilter = null;
    this.surfGain = null;
    this.windSource = null;
    this.windFilter = null;
    this.windGain = null;
    this.windBedSource = null;
    this.windBedFilter = null;
    this.windBedGain = null;
    this.carveSource = null;
    this.carveHighpass = null;
    this.carveGain = null;
    this.masterGain = null;
    this.whiteBuffer = null;
    this.pinkBuffer = null;

    if (this.ctx) {
      const ctxToClose = this.ctx;
      this.ctx = null;
      if (ctxToClose.state !== 'closed') {
        void ctxToClose.close().catch(() => undefined);
      }
    }
  }

  private ensureInitialized(): void {
    if (this.ctx) return;

    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    let ctx: AudioContext;
    try {
      ctx = new AudioCtx();
    } catch {
      return;
    }
    this.ctx = ctx;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.0;
    masterGain.connect(ctx.destination);
    this.masterGain = masterGain;

    this.whiteBuffer = this.createWhiteNoiseBuffer(ctx, 4.0);
    this.pinkBuffer = this.createPinkBrownNoiseBuffer(ctx, 5.0);

    // Ocean surf chain
    const surfSource = ctx.createBufferSource();
    surfSource.buffer = this.pinkBuffer;
    surfSource.loop = true;

    const surfFilter = ctx.createBiquadFilter();
    surfFilter.type = 'lowpass';
    surfFilter.frequency.value = 220;
    surfFilter.Q.value = 0.7;

    const surfGain = ctx.createGain();
    surfGain.gain.value = 0.14;

    surfSource.connect(surfFilter);
    surfFilter.connect(surfGain);
    surfGain.connect(masterGain);
    surfSource.start();

    this.surfSource = surfSource;
    this.surfFilter = surfFilter;
    this.surfGain = surfGain;

    // Wind whistle chain (high resonant band)
    const windSource = ctx.createBufferSource();
    windSource.buffer = this.whiteBuffer;
    windSource.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 520;
    windFilter.Q.value = 4.2;

    const windGain = ctx.createGain();
    windGain.gain.value = 0.02;

    windSource.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(masterGain);
    windSource.start(0, 0.7);

    this.windSource = windSource;
    this.windFilter = windFilter;
    this.windGain = windGain;

    // Coastal wind bed chain (broader lower rush)
    const windBedSource = ctx.createBufferSource();
    windBedSource.buffer = this.pinkBuffer;
    windBedSource.loop = true;

    const windBedFilter = ctx.createBiquadFilter();
    windBedFilter.type = 'bandpass';
    windBedFilter.frequency.value = 260;
    windBedFilter.Q.value = 1.1;

    const windBedGain = ctx.createGain();
    windBedGain.gain.value = 0.04;

    windBedSource.connect(windBedFilter);
    windBedFilter.connect(windBedGain);
    windBedGain.connect(masterGain);
    windBedSource.start(0, 1.9);

    this.windBedSource = windBedSource;
    this.windBedFilter = windBedFilter;
    this.windBedGain = windBedGain;

    // Board carving spray hiss chain
    const carveSource = ctx.createBufferSource();
    carveSource.buffer = this.whiteBuffer;
    carveSource.loop = true;

    const carveHighpass = ctx.createBiquadFilter();
    carveHighpass.type = 'highpass';
    carveHighpass.frequency.value = 2200;
    carveHighpass.Q.value = 0.6;

    const carveLowpass = ctx.createBiquadFilter();
    carveLowpass.type = 'lowpass';
    carveLowpass.frequency.value = 7200;

    const carveGain = ctx.createGain();
    carveGain.gain.value = 0.0;

    carveSource.connect(carveHighpass);
    carveHighpass.connect(carveLowpass);
    carveLowpass.connect(carveGain);
    carveGain.connect(masterGain);
    carveSource.start(0, 2.3);

    this.carveSource = carveSource;
    this.carveHighpass = carveHighpass;
    this.carveGain = carveGain;
  }

  private createWhiteNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private createPinkBrownNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // Paul Kellet pink filter blended with soft brownian warmth
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    let brown = 0;
    let maxAbs = 0.001;

    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;

      brown = (brown + 0.025 * white) / 1.025;
      const sample = pink * 0.11 + brown * 1.4;
      data[i] = sample;
      const abs = Math.abs(sample);
      if (abs > maxAbs) maxAbs = abs;
    }

    // Normalize and crossfade loop seam for click-free looping
    const norm = 0.9 / maxAbs;
    for (let i = 0; i < length; i++) {
      data[i] = (data[i] ?? 0) * norm;
    }
    const fadeSamples = Math.min(2048, Math.floor(length * 0.05));
    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      const tailIdx = length - fadeSamples + i;
      const headVal = data[i] ?? 0;
      const tailVal = data[tailIdx] ?? 0;
      data[tailIdx] = tailVal * (1 - t) + headVal * t;
    }

    return buffer;
  }
}
