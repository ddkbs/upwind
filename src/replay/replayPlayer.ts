import type { SimulationState } from '../types';
import { cloneTree, lerpInto } from './stateCopy';
import type { ReplayClip } from './jumpRecorder';

export const SLOW_SPEED = 0.3;
/** Fraction of the clip over which the speed eases between 1x and the slow-mo rate. */
export const EASE_FRACTION = 0.15;

const smooth = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** Playback rate at clip progress p in [0, 1]: 1x at both ends, SLOW_SPEED in the middle. */
export function replaySpeed(p: number): number {
  const edge = Math.min(p, 1 - p);
  return SLOW_SPEED + (1 - SLOW_SPEED) * (1 - smooth(edge / EASE_FRACTION));
}

/** Interpolated state at time t (clamped to the clip) written into `out`. */
export function sampleFrames(frames: readonly SimulationState[], t: number, out: SimulationState): void {
  const first = frames[0]!;
  const last = frames[frames.length - 1]!;
  const tt = Math.min(last.time, Math.max(first.time, t));
  let lo = 0;
  let hi = frames.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.time <= tt) lo = mid;
    else hi = mid;
  }
  const a = frames[lo]!;
  const b = frames[hi]!;
  const span = b.time - a.time;
  lerpInto(out as never, a as never, b as never, span > 1e-9 ? (tt - a.time) / span : 0);
}

export interface ReplayFrame {
  state: SimulationState;
  /** Current playback rate (1 = real time) */
  speed: number;
  /** Clip progress in [0, 1) */
  progress: number;
}

/** Plays a clip in a loop with eased slow motion. Pure logic, no rendering. */
export class ReplayPlayer {
  private clip: ReplayClip | null = null;
  private scratch: SimulationState | null = null;
  private clipT = 0;
  private frame: ReplayFrame | null = null;

  public isActive(): boolean {
    return this.clip !== null;
  }

  public getClip(): ReplayClip | null {
    return this.clip;
  }

  public start(clip: ReplayClip): void {
    this.clip = clip;
    this.scratch = cloneTree(clip.frames[0]!);
    this.clipT = 0;
    this.frame = { state: this.scratch, speed: 1, progress: 0 };
  }

  public stop(): void {
    this.clip = null;
    this.scratch = null;
    this.frame = null;
  }

  /** Advance by real seconds; returns the state to draw (reused object) or null when idle. */
  public update(realDt: number): ReplayFrame | null {
    const clip = this.clip;
    if (!clip || !this.scratch || !this.frame) return null;
    const duration = clip.endTime - clip.startTime;
    const progress = duration > 0 ? this.clipT / duration : 0;
    const speed = replaySpeed(progress);
    this.clipT += Math.max(0, realDt) * speed;
    if (this.clipT >= duration) this.clipT = 0;
    sampleFrames(clip.frames, clip.startTime + this.clipT, this.scratch);
    this.frame.speed = speed;
    this.frame.progress = duration > 0 ? this.clipT / duration : 0;
    return this.frame;
  }
}
