import type { LandingRecord, SimulationState } from '../types';
import { StateRing } from './stateRing';

export const BUFFER_SECONDS = 12;
/** Snapshots are limited to ~90 Hz so high refresh screens do not shrink the window. */
export const MAX_RECORD_HZ = 90;
export const PRE_TAKEOFF_S = 0.5;
export const POST_LANDING_S = 1.0;
/** Jumps lower than this are not worth a replay. */
export const MIN_CLIP_HEIGHT_M = 1.5;

export interface ReplayClip {
  frames: SimulationState[];
  landing: LandingRecord;
  startTime: number;
  endTime: number;
}

/** Score first (grade and combo already folded in), height as the tie-break / fallback. */
export function isBetterJump(candidate: LandingRecord, best: LandingRecord | null): boolean {
  if (!best) return true;
  if (candidate.points !== best.points) return candidate.points > best.points;
  return candidate.heightM > best.heightM;
}

export function isReplayWorthy(landing: LandingRecord): boolean {
  return landing.heightM >= MIN_CLIP_HEIGHT_M;
}

interface Pending {
  landing: LandingRecord;
  start: number;
  end: number;
}

/**
 * Keeps a rolling window of simulation snapshots and, per landing, decides
 * whether that jump becomes the session's best clip.
 */
export class JumpRecorder {
  private readonly ring = new StateRing<SimulationState>(
    Math.ceil(BUFFER_SECONDS * MAX_RECORD_HZ),
    1 / MAX_RECORD_HZ - 1e-4,
  );
  private best: ReplayClip | null = null;
  private pending: Pending | null = null;
  private lastLandingT: number | null | undefined = undefined;

  /** Call once per rendered sim frame with the fresh state. */
  public record(state: SimulationState): void {
    const before = this.ring.length;
    this.ring.push(state);
    if (this.ring.length < before) this.pending = null; // ring cleared by a time rewind

    const landing = state.lastLanding;
    const t = landing ? landing.t : null;
    if (this.lastLandingT === undefined) {
      this.lastLandingT = t; // a landing that predates us is not ours
    } else if (t !== this.lastLandingT) {
      this.lastLandingT = t;
      if (landing) this.onLanding(landing);
    }

    if (this.pending && state.time >= this.pending.end) this.finalize();
  }

  public getBest(): ReplayClip | null {
    return this.best;
  }

  public hasClip(): boolean {
    return this.best !== null;
  }

  /** New session: forget the clip, the buffer and any pending landing. */
  public reset(): void {
    this.ring.clear();
    this.best = null;
    this.pending = null;
    this.lastLandingT = undefined;
  }

  private onLanding(landing: LandingRecord): void {
    if (this.pending) this.finalize();
    if (!isReplayWorthy(landing) || !isBetterJump(landing, this.best?.landing ?? null)) return;
    this.pending = {
      landing,
      start: landing.t - landing.airtimeS - PRE_TAKEOFF_S,
      end: landing.t + POST_LANDING_S,
    };
  }

  private finalize(): void {
    const p = this.pending;
    this.pending = null;
    if (!p || !isBetterJump(p.landing, this.best?.landing ?? null)) return;
    const frames = this.ring.extract(p.start, p.end);
    if (frames.length < 2) return;
    this.best = {
      frames,
      landing: p.landing,
      startTime: frames[0]!.time,
      endTime: frames[frames.length - 1]!.time,
    };
  }
}
