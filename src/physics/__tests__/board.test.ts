import { describe, expect, it } from 'vitest';
import type { KiteState, SpotConfig, Vec3, WaveSample } from '../../types';
import { SPOT_PRESETS } from '../../spots/presets';
import {
  RIDER_MASS_KG,
  createInitialBoardState,
  createInitialRiderState,
  stepBoard,
} from '../board';
import { createDefaultControlInput } from '../controls';
import { dot, length, sub } from '../vec3';

const FLAT_WAVE: WaveSample = {
  height: 0,
  normal: { x: 0, y: 1, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  foam: 0,
  depth: 6,
};

function makeKite(pullForce: Vec3, position: Vec3 = { x: 12, y: 16, z: 60 }): KiteState {
  return {
    position,
    velocity: { x: 0, y: 0, z: 0 },
    forward: { x: 0, y: 1, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    right: { x: 1, y: 0, z: 0 },
    azimuthRad: 0.7,
    elevationRad: 0.85,
    rollRad: 0,
    aoaRad: 0.14,
    lineTensionN: Math.hypot(pullForce.x, pullForce.y, pullForce.z),
    powerFactor: 0.7,
    turnRateRadS: 0,
    loopProgressRad: 0,
    isLooping: false,
    isCrashed: false,
    crashTimer: 0,
    canopyBillow: 0.7,
    pullForce,
  };
}

function assertNoNaNs(obj: unknown, path = 'root'): void {
  if (typeof obj === 'number') {
    expect(Number.isNaN(obj), `NaN detected at ${path}`).toBe(false);
    expect(Number.isFinite(obj), `Non-finite number at ${path}`).toBe(true);
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assertNoNaNs(v, `${path}.${k}`);
    }
  }
}

describe('board hydrodynamics, wave riding, jumping, and crashes', () => {
  const spot: SpotConfig = SPOT_PRESETS['sandy-beach'];

  it('places initial board offshore at z = shoreZ + 85 moving across the wind at ~5 m/s', () => {
    const board = createInitialBoardState(spot);
    expect(board.position.x).toBe(0);
    expect(board.position.z).toBeCloseTo(spot.shoreZ + 85, 5);
    expect(board.speedMs).toBeCloseTo(5.0, 2);
    expect(board.isAirborne).toBe(false);
  });

  it('edging upwind creates a genuine upwind velocity component', () => {
    const windDirRad = 0; // Wind blows toward +X; upwind is -X
    const upwindDir: Vec3 = { x: -1, y: 0, z: 0 };
    const testSpot: SpotConfig = { ...spot, windDirectionRad: windDirRad };

    let board = createInitialBoardState(testSpot);
    let rider = createInitialRiderState(board);
    // Realistic kite pull at edge of wind window (mostly crosswind +Z, some downwind +X, some lift +Y)
    const kite = makeKite({ x: 240, y: 340, z: 540 }, { x: 10, y: 15, z: board.position.z + 18 });
    const input = { ...createDefaultControlInput('pro'), edge: 1.0 };

    for (let i = 0; i < 120; i++) {
      const res = stepBoard(board, rider, kite, FLAT_WAVE, input, windDirRad, testSpot, 1 / 60);
      board = res.board;
      rider = res.rider;
    }

    const upwindSpeed = dot(board.velocity, upwindDir);
    expect(upwindSpeed).toBeGreaterThan(1.0);
    expect(board.speedMs).toBeGreaterThan(4.0);
    assertNoNaNs(board);
    assertNoNaNs(rider);
  });

  it('wave slope accelerates the board smoothly down a steep wave face', () => {
    const windDirRad = 0;
    const testSpot: SpotConfig = { ...spot, windDirectionRad: windDirRad };

    // Board heading +Z (0, 0, 1) riding down a wave face whose normal tilts toward +Z
    let board = createInitialBoardState(testSpot);
    board = {
      ...board,
      headingRad: Math.PI / 2,
      velocity: { x: 0, y: 0, z: 3.0 },
      speedMs: 3.0,
    };
    let rider = createInitialRiderState(board);
    const zeroKite = makeKite({ x: 0, y: 0, z: 0 });
    const input = createDefaultControlInput('pro');

    // Wave sloping downward toward +Z -> normal tilts toward +Z
    const steepWave: WaveSample = {
      height: 1.2,
      normal: { x: 0, y: 0.88, z: 0.475 },
      velocity: { x: 0, y: 0, z: 0 },
      foam: 0.2,
      depth: 8,
    };

    const initialVz = board.velocity.z;
    for (let i = 0; i < 45; i++) {
      const res = stepBoard(board, rider, zeroKite, steepWave, input, windDirRad, testSpot, 1 / 60);
      board = res.board;
      rider = res.rider;
    }

    expect(board.velocity.z).toBeGreaterThan(initialVz + 1.5);
    assertNoNaNs(board);
  });

  it('Space pop + vertical kite lift launches the rider airborne', () => {
    let board = createInitialBoardState(spot);
    let rider = createInitialRiderState(board);
    const strongLiftKite = makeKite({ x: 200, y: 720, z: 320 });

    // Hold Space for 0.4s to build popCharge
    const holdInput = { ...createDefaultControlInput('simple'), jumpHeld: true };
    for (let i = 0; i < 24; i++) {
      const res = stepBoard(board, rider, strongLiftKite, FLAT_WAVE, holdInput, spot.windDirectionRad, spot, 1 / 60);
      board = res.board;
      rider = res.rider;
    }
    expect(rider.popCharge).toBeGreaterThan(0.7);
    expect(rider.posture).toBe('loading');

    // Release Space / trigger jump
    const popInput = { ...createDefaultControlInput('simple'), jumpHeld: false, jumpTriggered: true };
    const launchRes = stepBoard(board, rider, strongLiftKite, FLAT_WAVE, popInput, spot.windDirectionRad, spot, 1 / 60);
    board = launchRes.board;
    rider = launchRes.rider;

    expect(board.isAirborne).toBe(true);
    expect(board.velocity.y).toBeGreaterThan(7.0);
    expect(rider.posture).toBe('airborne');

    // Fly upward for 0.5s and verify significant height clearance
    const airInput = createDefaultControlInput('simple');
    for (let i = 0; i < 30; i++) {
      const res = stepBoard(board, rider, strongLiftKite, FLAT_WAVE, airInput, spot.windDirectionRad, spot, 1 / 60);
      board = res.board;
      rider = res.rider;
    }

    expect(board.heightAboveWater).toBeGreaterThan(2.5);
    assertNoNaNs(board);
    assertNoNaNs(rider);
  });

  it('landing inverted mid-roll triggers a wipeout crash and relaunch recovers cleanly', () => {
    const board = {
      ...createInitialBoardState(spot),
      position: { x: 0, y: 0.1, z: spot.shoreZ + 85 },
      velocity: { x: 3, y: -4.5, z: 4 },
      isAirborne: true,
      heightAboveWater: 0.1,
    };
    const rider = {
      ...createInitialRiderState(board),
      posture: 'airborne' as const,
      airRollRad: Math.PI * 0.9, // Upside down (~162 deg)
    };
    const kite = makeKite({ x: 150, y: 200, z: 250 });
    const input = createDefaultControlInput('simple');

    const crashRes = stepBoard(board, rider, kite, FLAT_WAVE, input, spot.windDirectionRad, spot, 1 / 60);
    expect(crashRes.crashedNow).toBe(true);
    expect(crashRes.crashReason.length).toBeGreaterThan(0);
    expect(crashRes.rider.posture).toBe('crashing');
    expect(crashRes.rider.crashTimer).toBeGreaterThan(1.5);
    expect(crashRes.landedJumpHeightM).toBe(0);

    // Relaunch recovers immediately and cleanly
    const relaunchInput = { ...createDefaultControlInput('simple'), relaunchTriggered: true };
    const recoverRes = stepBoard(
      crashRes.board,
      crashRes.rider,
      kite,
      FLAT_WAVE,
      relaunchInput,
      spot.windDirectionRad,
      spot,
      1 / 60,
    );
    expect(recoverRes.crashedNow).toBe(false);
    expect(recoverRes.rider.posture).toBe('waterstart');
    expect(recoverRes.rider.crashTimer).toBe(0);
    expect(recoverRes.rider.airRollRad).toBe(0);
    expect(recoverRes.board.isAirborne).toBe(false);
    assertNoNaNs(recoverRes.board);
    assertNoNaNs(recoverRes.rider);
  });

  it('produces zero NaNs over a full ride, passive kite boost, roll, grab, and landing', () => {
    let board = createInitialBoardState(spot);
    let rider = createInitialRiderState(board);

    // Phase 1: Passive kite-lift boost (> 1.12G vertical pull)
    const boostKite = makeKite({ x: 180, y: RIDER_MASS_KG * 9.81 * 1.25, z: 260 });
    const baseInput = createDefaultControlInput('simple');

    const boostRes = stepBoard(board, rider, boostKite, FLAT_WAVE, baseInput, spot.windDirectionRad, spot, 1 / 60);
    board = boostRes.board;
    rider = boostRes.rider;
    expect(board.isAirborne).toBe(true);

    // Phase 2: Mid-air roll + grab, then float down to landing
    const floatKite = makeKite({ x: 120, y: 260, z: 180 });
    for (let i = 0; i < 180; i++) {
      const airInput = {
        ...baseInput,
        rollModifier: i < 20,
        steer: i < 20 ? 1 : 0,
        grab: i >= 20 && i < 50 ? ('tail' as const) : ('none' as const),
      };
      const res = stepBoard(board, rider, floatKite, FLAT_WAVE, airInput, spot.windDirectionRad, spot, 1 / 60);
      board = res.board;
      rider = res.rider;
      assertNoNaNs(board, `step${i}.board`);
      assertNoNaNs(rider, `step${i}.rider`);
    }
  });

  it('maintains 10-18 kt planing speed while carving upwind without over-pinching', () => {
    const windDirRad = 0;
    const upwindDir: Vec3 = { x: -1, y: 0, z: 0 };
    const testSpot: SpotConfig = { ...spot, windDirectionRad: windDirRad };

    let board = createInitialBoardState(testSpot);
    let rider = createInitialRiderState(board);
    // 900 N kite parked at ~2 o'clock (az = +0.85, el = 0.72)
    const az = 0.85;
    const el = 0.72;
    const kite = makeKite(
      {
        x: Math.cos(el) * Math.cos(az) * 900,
        y: Math.sin(el) * 900,
        z: Math.cos(el) * Math.sin(az) * 900,
      },
      { x: 10, y: 15, z: board.position.z + 18 },
    );
    const input = { ...createDefaultControlInput('pro'), edge: 0.75 };

    for (let i = 0; i < 360; i++) {
      const res = stepBoard(board, rider, kite, FLAT_WAVE, input, windDirRad, testSpot, 1 / 60);
      board = res.board;
      rider = res.rider;
    }

    expect(board.speedKnots).toBeGreaterThan(10.0);
    expect(board.speedKnots).toBeLessThan(18.5);
    expect(dot(board.velocity, upwindDir)).toBeGreaterThan(2.0);
  });

  it('keeps harnessPos, headPos, and sheeting barPos kinematically consistent with board and leanAngleRad', () => {
    const board = createInitialBoardState(spot);
    const initRider = createInitialRiderState(board);
    expect(length(sub(initRider.harnessPos, board.position))).toBeCloseTo(1.05, 4);
    expect(length(sub(initRider.headPos, board.position))).toBeCloseTo(1.72, 4);

    const kite = makeKite({ x: 240, y: 340, z: 540 }, { x: 10, y: 15, z: board.position.z + 18 });
    let sheetOutRider = initRider;
    let sheetInRider = initRider;
    let bOut = board;
    let bIn = board;
    for (let i = 0; i < 60; i++) {
      const rOut = stepBoard(bOut, sheetOutRider, kite, FLAT_WAVE, { ...createDefaultControlInput('pro'), sheet: 0.05 }, spot.windDirectionRad, spot, 1 / 60);
      bOut = rOut.board;
      sheetOutRider = rOut.rider;

      const rIn = stepBoard(bIn, sheetInRider, kite, FLAT_WAVE, { ...createDefaultControlInput('pro'), sheet: 0.95 }, spot.windDirectionRad, spot, 1 / 60);
      bIn = rIn.board;
      sheetInRider = rIn.rider;
    }

    expect(length(sub(sheetInRider.harnessPos, bIn.position))).toBeCloseTo(1.05, 3);
    expect(length(sub(sheetInRider.headPos, bIn.position))).toBeCloseTo(1.72, 3);
    const reachOut = length(sub(sheetOutRider.barPos, sheetOutRider.harnessPos));
    const reachIn = length(sub(sheetInRider.barPos, sheetInRider.harnessPos));
    expect(reachIn).toBeLessThan(reachOut - 0.12);
  });
});
