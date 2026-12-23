import { describe, expect, it } from 'vitest';
import {
  AIR_DENSITY,
  computeAirfoilPolars,
  createInitialKiteState,
  stepKite,
} from '../kite';
import { CORE_XR_10M } from '../kiteSpec';
import { dot, length, sub, v3 } from '../vec3';
import type { KiteState, Vec3 } from '../../types';

function assertFiniteVec3(v: Vec3): void {
  expect(Number.isFinite(v.x)).toBe(true);
  expect(Number.isFinite(v.y)).toBe(true);
  expect(Number.isFinite(v.z)).toBe(true);
}

function assertValidKiteState(k: KiteState): void {
  assertFiniteVec3(k.position);
  assertFiniteVec3(k.velocity);
  assertFiniteVec3(k.forward);
  assertFiniteVec3(k.up);
  assertFiniteVec3(k.right);
  assertFiniteVec3(k.pullForce);

  expect(Number.isFinite(k.azimuthRad)).toBe(true);
  expect(Number.isFinite(k.elevationRad)).toBe(true);
  expect(Number.isFinite(k.rollRad)).toBe(true);
  expect(Number.isFinite(k.aoaRad)).toBe(true);
  expect(Number.isFinite(k.lineTensionN)).toBe(true);
  expect(Number.isFinite(k.powerFactor)).toBe(true);
  expect(Number.isFinite(k.turnRateRadS)).toBe(true);
  expect(Number.isFinite(k.loopProgressRad)).toBe(true);
  expect(Number.isFinite(k.canopyBillow)).toBe(true);

  // Orthonormal basis check
  expect(length(k.forward)).toBeCloseTo(1, 4);
  expect(length(k.up)).toBeCloseTo(1, 4);
  expect(length(k.right)).toBeCloseTo(1, 4);
  expect(Math.abs(dot(k.forward, k.up))).toBeLessThan(1e-4);
  expect(Math.abs(dot(k.forward, k.right))).toBeLessThan(1e-4);
  expect(Math.abs(dot(k.up, k.right))).toBeLessThan(1e-4);
}

describe('kite aerodynamics', () => {
  const harnessPos = v3(0, 1.1, 0);
  const harnessVel = v3(0, 0, 0);
  const wind20kt = v3(10.3, 0, 0); // ~20 knots blowing toward +X

  it('exports standard sea-level air density', () => {
    expect(AIR_DENSITY).toBe(1.225);
  });

  it('places initial kite cleanly at 11 o-clock at full line length', () => {
    const kite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    assertValidKiteState(kite);

    const dist = length(sub(kite.position, harnessPos));
    expect(dist).toBeCloseTo(CORE_XR_10M.lineLengthM, 4);
    expect(kite.azimuthRad).toBeCloseTo(-0.35, 4);
    expect(kite.elevationRad).toBeCloseTo(1.05, 4);
    expect(kite.isCrashed).toBe(false);
    expect(kite.position.x).toBeGreaterThan(harnessPos.x);
    expect(kite.position.y).toBeGreaterThan(harnessPos.y + 15);
  });

  it('models linear lift slope up to stall and smooth post-stall backstall', () => {
    const low = computeAirfoilPolars(CORE_XR_10M.minAoaRad, CORE_XR_10M);
    const mid = computeAirfoilPolars(0.2, CORE_XR_10M);
    const atStall = computeAirfoilPolars(CORE_XR_10M.stallAoaRad, CORE_XR_10M);
    const postStall = computeAirfoilPolars(
      CORE_XR_10M.stallAoaRad + 0.18,
      CORE_XR_10M,
    );

    expect(mid.cl).toBeGreaterThan(low.cl);
    expect(atStall.cl).toBeGreaterThan(mid.cl);
    expect(atStall.cl).toBeCloseTo(CORE_XR_10M.maxCl, 2);

    // Backstall drops Cl and spikes Cd
    expect(postStall.cl).toBeLessThan(atStall.cl);
    expect(postStall.cd).toBeGreaterThan(atStall.cd);
    expect(low.cd).toBeGreaterThan(CORE_XR_10M.baseCd);
  });

  it('increases AoA and line tension when sheeting in', () => {
    const base = createInitialKiteState(harnessPos, 0, CORE_XR_10M);

    let depowered = base;
    let powered = base;
    for (let i = 0; i < 30; i++) {
      depowered = stepKite(
        depowered,
        harnessPos,
        harnessVel,
        wind20kt,
        0,
        0.05,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
      powered = stepKite(
        powered,
        harnessPos,
        harnessVel,
        wind20kt,
        0,
        0.95,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
    }

    expect(powered.aoaRad).toBeGreaterThan(depowered.aoaRad);
    expect(powered.lineTensionN).toBeGreaterThan(depowered.lineTensionN * 1.4);
  });

  it('generates significantly more pull flying through the power zone than parked at zenith', () => {
    // 1. Park at zenith (12 o'clock)
    let zenithKite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    for (let i = 0; i < 180; i++) {
      zenithKite = stepKite(
        zenithKite,
        harnessPos,
        harnessVel,
        wind20kt,
        0,
        0.55,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
    }

    // 2. Dive and sweep across the power zone
    let powerKite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    let maxPowerTension = 0;
    for (let i = 0; i < 120; i++) {
      // Steer hard right for 0.8s to dive into the power zone, then hold sweeping right
      const steer = i < 48 ? 0.85 : 0.15;
      powerKite = stepKite(
        powerKite,
        harnessPos,
        harnessVel,
        wind20kt,
        steer,
        0.55,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
      if (powerKite.lineTensionN > maxPowerTension) {
        maxPowerTension = powerKite.lineTensionN;
      }
    }

    expect(maxPowerTension).toBeGreaterThan(zenithKite.lineTensionN * 1.8);
    expect(length(powerKite.pullForce)).toBeCloseTo(powerKite.lineTensionN, 2);
  });

  it('changes roll and azimuth in the expected directions when steering right or left', () => {
    const start = createInitialKiteState(harnessPos, 0, CORE_XR_10M);

    let steeredRight = start;
    let steeredLeft = start;
    for (let i = 0; i < 45; i++) {
      steeredRight = stepKite(
        steeredRight,
        harnessPos,
        harnessVel,
        wind20kt,
        0.65,
        0.5,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
      steeredLeft = stepKite(
        steeredLeft,
        harnessPos,
        harnessVel,
        wind20kt,
        -0.65,
        0.5,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
    }

    expect(steeredRight.rollRad).toBeGreaterThan(0.2);
    expect(steeredLeft.rollRad).toBeLessThan(-0.2);
    expect(steeredRight.azimuthRad).toBeGreaterThan(start.azimuthRad);
    expect(steeredLeft.azimuthRad).toBeLessThan(start.azimuthRad);
  });

  it('completes a full 360-degree kite loop under sustained hard steer', () => {
    let kite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    let sawLooping = false;
    let maxLoopProgress = 0;

    for (let i = 0; i < 240; i++) {
      kite = stepKite(
        kite,
        harnessPos,
        harnessVel,
        wind20kt,
        1.0,
        0.65,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
      if (kite.isLooping) sawLooping = true;
      if (kite.loopProgressRad > maxLoopProgress) {
        maxLoopProgress = kite.loopProgressRad;
      }
    }

    expect(sawLooping).toBe(true);
    expect(maxLoopProgress).toBeGreaterThanOrEqual(Math.PI * 2);
    expect(kite.isCrashed).toBe(false);
  });

  it('handles water crash and relaunches cleanly via trigger or sustained steer', () => {
    const initial = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    // Force kite onto the water surface
    const lowKite: KiteState = {
      ...initial,
      position: v3(CORE_XR_10M.lineLengthM, 0.4, 0),
      velocity: v3(0, -5, 0),
      elevationRad: 0.01,
    };

    const crashed = stepKite(
      lowKite,
      harnessPos,
      harnessVel,
      wind20kt,
      0,
      0.5,
      false,
      0,
      1 / 60,
      CORE_XR_10M,
    );
    expect(crashed.isCrashed).toBe(true);

    // 1. Relaunch via explicit trigger
    const relaunchedByTrigger = stepKite(
      crashed,
      harnessPos,
      harnessVel,
      wind20kt,
      0,
      0.5,
      true,
      0,
      1 / 60,
      CORE_XR_10M,
    );
    expect(relaunchedByTrigger.isCrashed).toBe(false);
    expect(relaunchedByTrigger.elevationRad).toBeCloseTo(0.55, 2);
    assertValidKiteState(relaunchedByTrigger);

    // 2. Relaunch by holding steer > 0.5 for > 1.2s
    let k = crashed;
    for (let i = 0; i < 90; i++) {
      k = stepKite(
        k,
        harnessPos,
        harnessVel,
        wind20kt,
        0.8,
        0.4,
        false,
        0,
        1 / 60,
        CORE_XR_10M,
      );
    }
    expect(k.isCrashed).toBe(false);
    expect(k.elevationRad).toBeGreaterThan(0.4);
    assertValidKiteState(k);
  });

  it('produces zero NaNs and maintains valid orthonormal frame over 600 steps', () => {
    let kite = createInitialKiteState(harnessPos, 0.3, CORE_XR_10M);

    for (let i = 0; i < 600; i++) {
      const t = i / 60;
      const steer = Math.sin(t * 1.7) * 0.9;
      const sheet = 0.5 + 0.45 * Math.cos(t * 1.1);
      const wind = v3(
        Math.cos(0.3) * (10 + 2 * Math.sin(t * 0.5)),
        0,
        Math.sin(0.3) * (10 + 2 * Math.sin(t * 0.5)),
      );
      const riderPos = v3(t * 2, 1.1, t * 4);
      const riderVel = v3(2, 0, 4);

      kite = stepKite(
        kite,
        riderPos,
        riderVel,
        wind,
        steer,
        sheet,
        kite.isCrashed && kite.crashTimer > 0.5,
        0,
        1 / 60,
        CORE_XR_10M,
      );
      assertValidKiteState(kite);
    }
  });

  it('flies smoothly across zenith (11 -> 12 -> 1 o-clock) without gimbal snapping', () => {
    let kite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    // Climb to high elevation near zenith first
    for (let i = 0; i < 180; i++) {
      kite = stepKite(kite, harnessPos, harnessVel, wind20kt, 0, 0.55, false, 0, 1 / 60, CORE_XR_10M);
    }
    expect(kite.azimuthRad).toBeLessThan(0);
    expect(kite.elevationRad).toBeGreaterThan(1.25);

    let maxFwdAngleStepDeg = 0;
    let prevFwd = kite.forward;
    for (let i = 0; i < 120; i++) {
      kite = stepKite(kite, harnessPos, harnessVel, wind20kt, 0.4, 0.55, false, 0, 1 / 60, CORE_XR_10M);
      const stepRad = Math.acos(Math.max(-1, Math.min(1, dot(kite.forward, prevFwd))));
      maxFwdAngleStepDeg = Math.max(maxFwdAngleStepDeg, (stepRad * 180) / Math.PI);
      prevFwd = kite.forward;
      assertValidKiteState(kite);
    }

    expect(kite.azimuthRad).toBeGreaterThan(0.2);
    expect(maxFwdAngleStepDeg).toBeLessThan(6.0);
  });

  it('produces physically realistic line tension at zenith, cruising power zone, and hard kite loops', () => {
    // Zenith parked at 20 kts
    let zenith = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    for (let i = 0; i < 180; i++) {
      zenith = stepKite(zenith, harnessPos, harnessVel, wind20kt, 0, 0.55, false, 0, 1 / 60, CORE_XR_10M);
    }
    expect(zenith.lineTensionN).toBeGreaterThan(250);
    expect(zenith.lineTensionN).toBeLessThan(900);

    // Kite loop from el = 0.75 rad (must not crash and peak tension stays physically realistic)
    const el0 = 0.75;
    let loopKite: KiteState = {
      ...createInitialKiteState(harnessPos, 0, CORE_XR_10M),
      position: v3(
        harnessPos.x + Math.cos(el0) * CORE_XR_10M.lineLengthM,
        harnessPos.y + Math.sin(el0) * CORE_XR_10M.lineLengthM,
        harnessPos.z,
      ),
      azimuthRad: 0,
      elevationRad: el0,
      rollRad: 0,
    };
    let peakLoopTension = 0;
    for (let i = 0; i < 180; i++) {
      loopKite = stepKite(loopKite, harnessPos, harnessVel, wind20kt, 1.0, 0.65, false, 0, 1 / 60, CORE_XR_10M);
      peakLoopTension = Math.max(peakLoopTension, loopKite.lineTensionN);
      expect(loopKite.isCrashed).toBe(false);
    }
    expect(peakLoopTension).toBeGreaterThan(1500);
    expect(peakLoopTension).toBeLessThan(3400);
  });
});
