import { describe, expect, it } from 'vitest';
import { StateRing } from '../stateRing';
import { cloneTree, copyInto, lerpInto } from '../stateCopy';
import { JumpRecorder, isBetterJump } from '../jumpRecorder';
import { ReplayPlayer, replaySpeed, sampleFrames, SLOW_SPEED } from '../replayPlayer';
import { KitesurfSimulation } from '../../physics/simulation';
import { createDefaultControlInput } from '../../physics/controls';
import type { LandingRecord, SimulationState } from '../../types';

const landing = (over: Partial<LandingRecord>): LandingRecord => ({
  grade: 'clean',
  trickName: 'Jump',
  points: 100,
  heightM: 3,
  airtimeS: 1,
  rotationErrorDeg: 5,
  t: 0,
  ...over,
});

/** Minimal fake state: only what the recorder / player look at plus a few payload fields. */
function fake(time: number, last: LandingRecord | null = null, x = time): SimulationState {
  return {
    time,
    lastLanding: last,
    board: { position: { x, y: 0, z: 0 }, headingRad: 0, isAirborne: false },
    lines: { frontLeft: [{ x, y: 0, z: 0 }] },
  } as unknown as SimulationState;
}

describe('stateCopy', () => {
  it('copyInto reuses objects and does not alias the source', () => {
    const src = { a: 1, n: { x: 2 }, arr: [{ v: 1 }, { v: 2 }], z: null as null | { q: number } };
    const dst = cloneTree(src);
    const inner = dst.n;
    src.n.x = 9;
    src.arr[1]!.v = 7;
    src.z = { q: 4 };
    copyInto(dst as never, src as never);
    expect(dst.n).toBe(inner);
    expect(dst.n.x).toBe(9);
    expect(dst.arr[1]!.v).toBe(7);
    expect(dst.z).toEqual({ q: 4 });
    expect(dst.z).not.toBe(src.z);
  });

  it('lerpInto interpolates numbers and never spins angles the long way', () => {
    const out = cloneTree({ x: 0, headingRad: 0, flag: false });
    lerpInto(out as never, { x: 0, headingRad: 3.0, flag: false } as never, { x: 10, headingRad: -3.0, flag: true } as never, 0.25);
    expect(out.x).toBeCloseTo(2.5);
    expect(out.headingRad).toBe(3.0);
    expect(out.flag).toBe(false);
  });
});

describe('StateRing', () => {
  it('wraps around and keeps the newest snapshots oldest-first', () => {
    const ring = new StateRing<SimulationState>(4);
    for (let i = 0; i < 10; i++) ring.push(fake(i));
    expect(ring.length).toBe(4);
    expect([0, 1, 2, 3].map((i) => ring.at(i).time)).toEqual([6, 7, 8, 9]);
  });

  it('copies on push so later mutation of the source does not leak in', () => {
    const ring = new StateRing<SimulationState>(3);
    const s = fake(1);
    ring.push(s);
    s.board.position.x = 999;
    expect(ring.at(0).board.position.x).toBe(1);
  });

  it('rate-limits pushes and clears on a time rewind', () => {
    const ring = new StateRing<SimulationState>(8, 0.1);
    expect(ring.push(fake(0))).toBe(true);
    expect(ring.push(fake(0.05))).toBe(false);
    expect(ring.push(fake(0.1))).toBe(true);
    ring.push(fake(0.0));
    expect(ring.length).toBe(1);
  });

  it('extract returns independent copies within the window', () => {
    const ring = new StateRing<SimulationState>(8);
    for (let i = 0; i < 8; i++) ring.push(fake(i));
    const clip = ring.extract(2, 4);
    expect(clip.map((s) => s.time)).toEqual([2, 3, 4]);
    ring.push(fake(8)); // overwrites time 0 slot, must not touch the clip
    ring.push(fake(9));
    ring.push(fake(10));
    expect(clip.map((s) => s.time)).toEqual([2, 3, 4]);
  });
});

describe('clip selection', () => {
  it('prefers score, falls back to height on equal points', () => {
    expect(isBetterJump(landing({ points: 200 }), landing({ points: 100, heightM: 9 }))).toBe(true);
    expect(isBetterJump(landing({ points: 50, heightM: 9 }), landing({ points: 100 }))).toBe(false);
    expect(isBetterJump(landing({ points: 0, heightM: 6 }), landing({ points: 0, heightM: 4 }))).toBe(true);
    expect(isBetterJump(landing({ points: 0, heightM: 4 }), landing({ points: 0, heightM: 4 }))).toBe(false);
    expect(isBetterJump(landing({}), null)).toBe(true);
  });

  function run(rec: JumpRecorder, from: number, to: number, last: LandingRecord | null): void {
    for (let t = from; t <= to + 1e-9; t += 1 / 60) rec.record(fake(t, last));
  }

  it('keeps takeoff-0.5s .. landing+1s and only the best jump', () => {
    const rec = new JumpRecorder();
    run(rec, 0, 4.9, null);
    const a = landing({ t: 5, airtimeS: 1.5, points: 100, heightM: 3 });
    run(rec, 5, 6.2, a); // first frame with the landing, then the 1 s tail
    const clip = rec.getBest()!;
    expect(clip.landing).toBe(a);
    expect(clip.startTime).toBeGreaterThanOrEqual(3 - 1 / 60);
    expect(clip.startTime).toBeLessThan(3 + 1 / 30);
    expect(clip.endTime).toBeGreaterThan(5.95);
    expect(clip.endTime).toBeLessThanOrEqual(6.0 + 1e-6);

    // worse jump later: ignored
    const worse = landing({ t: 9, points: 40, heightM: 2 });
    run(rec, 6.2, 9, null);
    run(rec, 9, 10.2, worse);
    expect(rec.getBest()!.landing).toBe(a);

    // better jump replaces it
    const better = landing({ t: 13, points: 300, heightM: 5 });
    run(rec, 10.2, 13, worse);
    run(rec, 13, 14.2, better);
    expect(rec.getBest()!.landing).toBe(better);
  });

  it('ignores tiny hops and landings that predate the recorder, and reset forgets', () => {
    const rec = new JumpRecorder();
    const old = landing({ t: 1, points: 500, heightM: 8 });
    run(rec, 2, 3, old);
    expect(rec.hasClip()).toBe(false);
    const hop = landing({ t: 5, heightM: 0.6, points: 10 });
    run(rec, 3, 5, old);
    run(rec, 5, 7, hop);
    expect(rec.hasClip()).toBe(false);
    const ok = landing({ t: 9, heightM: 2.5 });
    run(rec, 7, 9, hop);
    run(rec, 9, 10.2, ok);
    expect(rec.hasClip()).toBe(true);
    rec.reset();
    expect(rec.hasClip()).toBe(false);
  });

  it('records a real simulated jump end to end', () => {
    const sim = new KitesurfSimulation('lagoon-reef');
    const rec = new JumpRecorder();
    const input = { ...createDefaultControlInput('simple'), sheet: 0.85 };
    const step = (inp: typeof input): void => rec.record(sim.stepFixed(1 / 60, inp));
    for (let i = 0; i < 240; i++) step(input);
    for (let i = 0; i < 60; i++) step({ ...input, jumpHeld: true, sheet: 0.95 });
    step({ ...input, jumpHeld: false, jumpTriggered: true, sheet: 0.95 });
    for (let i = 0; i < 480; i++) step({ ...input, sheet: 0.9 });
    const clip = rec.getBest();
    expect(clip).not.toBeNull();
    expect(clip!.frames.length).toBeGreaterThan(30);
    expect(Math.max(...clip!.frames.map((f) => f.board.heightAboveWater))).toBeGreaterThan(1.2);
  });
});

describe('ReplayPlayer', () => {
  it('replaySpeed is 1x at the ends and slow in the middle', () => {
    expect(replaySpeed(0)).toBeCloseTo(1);
    expect(replaySpeed(1)).toBeCloseTo(1);
    expect(replaySpeed(0.5)).toBeCloseTo(SLOW_SPEED);
    expect(replaySpeed(0.05)).toBeGreaterThan(SLOW_SPEED);
    expect(replaySpeed(0.05)).toBeLessThan(1);
  });

  it('interpolates between frames', () => {
    const frames = [fake(0, null, 0), fake(1, null, 10)];
    const out = cloneTree(frames[0]!);
    sampleFrames(frames, 0.3, out);
    expect(out.board.position.x).toBeCloseTo(3);
    sampleFrames(frames, 5, out);
    expect(out.board.position.x).toBeCloseTo(10);
  });

  it('plays slower than real time overall, loops, and stops', () => {
    const frames: SimulationState[] = [];
    for (let i = 0; i <= 120; i++) frames.push(fake(i / 60, null, i / 60));
    const clip = { frames, landing: landing({}), startTime: 0, endTime: 2 };
    const p = new ReplayPlayer();
    p.start(clip);
    expect(p.isActive()).toBe(true);
    let elapsed = 0;
    let f = p.update(0)!;
    let guard = 0;
    while (guard++ < 10000) {
      const prev = f.progress;
      f = p.update(1 / 60)!;
      elapsed += 1 / 60;
      if (f.progress < prev) break; // looped
    }
    expect(elapsed).toBeGreaterThan(2 / 0.7); // clearly slower than 2 s of real time
    expect(elapsed).toBeLessThan(2 / SLOW_SPEED);
    p.stop();
    expect(p.isActive()).toBe(false);
    expect(p.update(0.1)).toBeNull();
  });
});
