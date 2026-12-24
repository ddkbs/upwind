import { describe, expect, it } from 'vitest';
import { KitesurfSimulation, FIXED_DT } from '../simulation';
import { createDefaultControlInput } from '../controls';
import type { ControlInput, SpotId } from '../../types';

const SPOTS: SpotId[] = ['sandy-beach', 'rocky-coast', 'lagoon-reef'];

/** Plausible ceiling for a 10 m kite at 20-25 kt incl. gusts, loops and dives */
const MAX_PLAUSIBLE_PULL_N = 4500;

function maxPull(
  spot: SpotId,
  seconds: number,
  inputAt: (i: number, rnd: () => number) => Partial<ControlInput>,
  seed = 1,
): number {
  const sim = new KitesurfSimulation(spot);
  let rng = seed * 9301 + 49297;
  const rnd = () => {
    rng = (rng * 9301 + 49297) % 233280;
    return rng / 233280;
  };
  let peak = 0;
  let input = createDefaultControlInput();
  for (let i = 0; i < seconds / FIXED_DT; i++) {
    input = { ...input, jumpTriggered: false, relaunchTriggered: false, ...inputAt(i, rnd) };
    const s = sim.stepFixed(FIXED_DT, input);
    const f = s.kite.pullForce;
    const mag = Math.hypot(f.x, f.y, f.z);
    expect(Number.isFinite(mag)).toBe(true);
    peak = Math.max(peak, mag, Math.abs(f.y));
  }
  return peak;
}

describe('kite pull force stays plausible', { timeout: 60_000 }, () => {
  it('steady cruising and sinking rider (no input) stays under 3 kN', () => {
    for (const spot of SPOTS) {
      expect(maxPull(spot, 40, () => ({ sheet: 0.5 }))).toBeLessThan(3000);
    }
  });

  it('big pops and repeated jump spam stay plausible', () => {
    for (const spot of SPOTS) {
      for (let seed = 1; seed <= 3; seed++) {
        const peak = maxPull(
          spot,
          40,
          (i, rnd) => {
            const phase = i % 360;
            return {
              sheet: phase < 200 ? 0.9 : 0.4,
              jumpHeld: phase > 150 && phase < 240,
              jumpTriggered: phase === 240,
              edge: rnd() - 0.5,
            };
          },
          seed,
        );
        expect(peak).toBeLessThan(MAX_PLAUSIBLE_PULL_N);
      }
    }
  });

  it('kite loops and crash/relaunch cycles stay plausible', () => {
    for (const spot of SPOTS) {
      const peak = maxPull(spot, 60, (i) => ({
        steer: Math.floor(i / 300) % 2 === 0 ? 1 : -1,
        sheet: 0.7,
        relaunchTriggered: i % 900 === 899,
      }));
      expect(peak).toBeLessThan(MAX_PLAUSIBLE_PULL_N);
    }
  });

  it('random chaotic input over many seeds never diverges (regression: reverse-flow lift blow-up)', () => {
    for (const spot of SPOTS) {
      for (let seed = 0; seed < 12; seed++) {
        const peak = maxPull(
          spot,
          40,
          (i, rnd) =>
            i % 90 === 0
              ? {
                  sheet: rnd(),
                  steer: rnd() < 0.3 ? (rnd() < 0.5 ? -1 : 1) : (rnd() - 0.5) * 0.6,
                  jumpHeld: rnd() < 0.4,
                  jumpTriggered: rnd() < 0.3,
                  relaunchTriggered: rnd() < 0.2,
                  edge: rnd() - 0.5,
                  rollModifier: rnd() < 0.3,
                }
              : {},
          seed,
        );
        // chaotic 3-s loop/dive spam: allow a bit more headroom, but nowhere near the old 43-500 kN
        expect(peak).toBeLessThanOrEqual(5000.01);
      }
    }
  }, 60_000);
});
