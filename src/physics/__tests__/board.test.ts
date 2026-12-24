import { describe, expect, it } from 'vitest';
import type { KiteState, RiderState, SpotConfig, Vec3, WaveSample } from '../../types';
import { SPOT_PRESETS } from '../../spots/presets';
import {
  POP_BASE_MS,
  POP_CHARGE_GAIN_MS,
  POP_KITE_LIFT_CAP_MS,
  POP_WAVE_KICK_CAP_MS,
  AIR_ROLL_MAX_RATE,
  AIR_SPIN_DAMPING,
  stepAirRotation,
  RIDER_MASS_KG,
  computePopVelocity,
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
    // Carve upwind onto close-hauled tack for 0.4s, then hold course
    const carveInput = { ...createDefaultControlInput('pro'), edge: 1.0 };
    const holdInput = createDefaultControlInput('pro');

    for (let i = 0; i < 120; i++) {
      const input = i < 24 ? carveInput : holdInput;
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
    // Carve upwind onto close-hauled tack for ~0.35s, then hold the tack cleanly for the rest of the 6s run
    const carveInput = { ...createDefaultControlInput('pro'), edge: 0.85 };
    const holdInput = createDefaultControlInput('pro');

    for (let i = 0; i < 360; i++) {
      const input = i < 22 ? carveInput : holdInput;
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

  it('executes a smooth 180-degree carving jibe (X key) that reverses heading and flips stance', () => {
    const windDirRad = 0;
    const testSpot: SpotConfig = { ...spot, windDirectionRad: windDirRad };
    let board = createInitialBoardState(testSpot);
    let rider = createInitialRiderState(board);
    const kite = makeKite({ x: 180, y: 260, z: 320 });

    const startHeading = board.headingRad;
    const startStance = rider.stance;
    expect(startStance).toBe('regular');

    // Trigger 180-deg jibe on step 0
    let jibeCompleted = false;
    for (let i = 0; i < 100; i++) {
      const input = {
        ...createDefaultControlInput('simple'),
        jibeTriggered: i === 0,
      };
      const res = stepBoard(board, rider, kite, FLAT_WAVE, input, windDirRad, testSpot, 1 / 60);
      board = res.board;
      rider = res.rider;
      if (res.completedJibe) {
        jibeCompleted = true;
      }
    }

    expect(jibeCompleted).toBe(true);
    // Heading reversed by ~PI radians
    const headingDelta = Math.abs(Math.atan2(
      Math.sin(board.headingRad - startHeading),
      Math.cos(board.headingRad - startHeading),
    ));
    expect(headingDelta).toBeGreaterThan(Math.PI - 0.45);
    expect(rider.stance).toBe('goofy');
    assertNoNaNs(board);
    assertNoNaNs(rider);
  });

  it('allows full 360-degree unrestricted Q/E manual carving across both tacks', () => {
    const windDirRad = 0;
    const testSpot: SpotConfig = { ...spot, windDirectionRad: windDirRad };
    let board = createInitialBoardState(testSpot);
    let rider = createInitialRiderState(board);
    const kite = makeKite({ x: 150, y: 240, z: 220 });

    // Hold E (+1, clockwise) for 2.2s — should cross into opposite tack freely (no wall!)
    const carveRight = { ...createDefaultControlInput('pro'), edge: 1.0 };
    let sawGoofy = false;
    let totalTurn = 0;
    for (let i = 0; i < 132; i++) {
      const prevHeading = board.headingRad;
      const res = stepBoard(board, rider, kite, FLAT_WAVE, carveRight, windDirRad, testSpot, 1 / 60);
      board = res.board;
      rider = res.rider;
      const stepDelta = Math.atan2(
        Math.sin(board.headingRad - prevHeading),
        Math.cos(board.headingRad - prevHeading),
      );
      totalTurn += stepDelta;
      if (rider.stance === 'goofy') sawGoofy = true;
    }

    expect(totalTurn).toBeGreaterThan(Math.PI * 0.95);
    expect(sawGoofy).toBe(true);

    // Now hold Q (-1, counter-clockwise) and verify it turns smoothly in the opposite direction
    const carveLeft = { ...createDefaultControlInput('pro'), edge: -1.0 };
    let leftTurn = 0;
    for (let i = 0; i < 132; i++) {
      const prevHeading = board.headingRad;
      const res = stepBoard(board, rider, kite, FLAT_WAVE, carveLeft, windDirRad, testSpot, 1 / 60);
      board = res.board;
      rider = res.rider;
      const stepDelta = Math.atan2(
        Math.sin(board.headingRad - prevHeading),
        Math.cos(board.headingRad - prevHeading),
      );
      leftTurn += stepDelta;
    }

    expect(leftTurn).toBeLessThan(-Math.PI * 0.95);
  });

  it('achieves >= 720-degree double spin (Shift + A/D) and >= 360-degree salto (Shift + W/S) airborne', () => {
    const kite = makeKite({ x: 120, y: 520, z: 200 });

    // Test 720+ spin
    let board = {
      ...createInitialBoardState(spot),
      position: { x: 0, y: 12, z: spot.shoreZ + 85 },
      velocity: { x: 4, y: 4, z: 6 },
      isAirborne: true,
      heightAboveWater: 12,
    };
    let rider: RiderState = { ...createInitialRiderState(board), posture: 'airborne' };
    const spinInput = {
      ...createDefaultControlInput('pro'),
      rollModifier: true,
      steer: -1.0,
    };

    let maxYaw = 0;
    let maxRoll = 0;
    for (let i = 0; i < 110; i++) {
      const res = stepBoard(board, rider, kite, FLAT_WAVE, spinInput, spot.windDirectionRad, spot, 1 / 60);
      board = res.board;
      rider = res.rider;
      maxYaw = Math.max(maxYaw, Math.abs(rider.airYawRad));
      maxRoll = Math.max(maxRoll, Math.abs(rider.airRollRad));
    }
    expect(Math.max(maxYaw, maxRoll)).toBeGreaterThanOrEqual(Math.PI * 4);

    // Test 360+ inverted backflip salto
    board = {
      ...createInitialBoardState(spot),
      position: { x: 0, y: 12, z: spot.shoreZ + 85 },
      velocity: { x: 4, y: 4, z: 6 },
      isAirborne: true,
      heightAboveWater: 12,
    };
    rider = { ...createInitialRiderState(board), posture: 'airborne' as const };
    const flipInput = {
      ...createDefaultControlInput('pro'),
      rollModifier: true,
      pitchFlip: -1.0,
    };

    let maxPitch = 0;
    for (let i = 0; i < 65; i++) {
      const res = stepBoard(board, rider, kite, FLAT_WAVE, flipInput, spot.windDirectionRad, spot, 1 / 60);
      board = res.board;
      rider = res.rider;
      maxPitch = Math.max(maxPitch, Math.abs(rider.airPitchRad));
    }
    expect(maxPitch).toBeGreaterThanOrEqual(Math.PI * 2);
  });

  it('detaches, spins, and catches the board mid-air (T key) and wipes out if landing mid-throw', () => {
    const kite = makeKite({ x: 100, y: 650, z: 180 });
    let board = {
      ...createInitialBoardState(spot),
      position: { x: 0, y: 10, z: spot.shoreZ + 85 },
      velocity: { x: 3, y: 4, z: 5 },
      isAirborne: true,
      heightAboveWater: 10,
    };
    let rider: RiderState = { ...createInitialRiderState(board), posture: 'airborne' };

    // Trigger board throw
    let sawThrowing = false;
    let sawAirbornePhase = false;
    let sawCatching = false;
    let maxBoardSpinX = 0;

    for (let i = 0; i < 90; i++) {
      const input = {
        ...createDefaultControlInput('simple'),
        boardThrowTriggered: i === 0,
      };
      const res = stepBoard(board, rider, kite, FLAT_WAVE, input, spot.windDirectionRad, spot, 1 / 60);
      board = res.board;
      rider = res.rider;
      if (rider.boardOff.phase === 'throwing') sawThrowing = true;
      if (rider.boardOff.phase === 'airborne') sawAirbornePhase = true;
      if (rider.boardOff.phase === 'catching') sawCatching = true;
      maxBoardSpinX = Math.max(maxBoardSpinX, Math.abs(rider.boardOff.spinRad.x));
    }

    expect(sawThrowing).toBe(true);
    expect(sawAirbornePhase).toBe(true);
    expect(sawCatching).toBe(true);
    expect(maxBoardSpinX).toBeGreaterThan(Math.PI * 3);
    expect(rider.boardOff.active).toBe(false);
    expect(rider.boardOff.phase).toBe('attached');
    expect(rider.boardOff.throwsCompleted).toBe(1);

    // Landing while boardOff.active === true triggers "Landed without board" wipeout
    const lowBoard = {
      ...createInitialBoardState(spot),
      position: { x: 0, y: 0.1, z: spot.shoreZ + 85 },
      velocity: { x: 3, y: -3.5, z: 4 },
      isAirborne: true,
      heightAboveWater: 0.1,
    };
    const detachedRider = {
      ...createInitialRiderState(lowBoard),
      posture: 'airborne' as const,
      boardOff: {
        active: true,
        phase: 'airborne' as const,
        progress: 0.5,
        offset: { x: 0.35, y: 1.3, z: -1.2 },
        spinRad: { x: Math.PI * 2, y: Math.PI, z: Math.PI },
        throwsCompleted: 0,
      },
    };
    const crashRes = stepBoard(
      lowBoard,
      detachedRider,
      kite,
      FLAT_WAVE,
      createDefaultControlInput('simple'),
      spot.windDirectionRad,
      spot,
      1 / 60,
    );
    expect(crashRes.crashedNow).toBe(true);
    expect(crashRes.crashReason).toBe('Landed without board');
    expect(crashRes.rider.boardOff.active).toBe(false);
  });

  describe('pop height budget', () => {
    /** Loads Space for 0.5 s on flat water, pops, and returns the peak height above water (m). */
    function popPeakHeightM(pullForce: Vec3, wave: WaveSample = FLAT_WAVE): number {
      const kite = makeKite(pullForce);
      let board = createInitialBoardState(spot);
      let rider = createInitialRiderState(board);
      const hold = { ...createDefaultControlInput('simple'), jumpHeld: true };
      for (let i = 0; i < 40; i++) {
        const res = stepBoard(board, rider, kite, wave, hold, spot.windDirectionRad, spot, 1 / 60);
        board = res.board;
        rider = res.rider;
      }
      const pop = { ...createDefaultControlInput('simple'), jumpTriggered: true };
      let peak = 0;
      for (let i = 0; i < 600 && (i === 0 || board.isAirborne); i++) {
        const res = stepBoard(board, rider, kite, wave, i === 0 ? pop : createDefaultControlInput('simple'), spot.windDirectionRad, spot, 1 / 60);
        board = res.board;
        rider = res.rider;
        peak = Math.max(peak, board.heightAboveWater);
      }
      return peak;
    }

    it('keeps a typical 20 kt pop (about 820 N vertical pull) in the 6-12 m big-air range', () => {
      const peak = popPeakHeightM({ x: 250, y: 820, z: 350 });
      expect(peak).toBeGreaterThan(6);
      expect(peak).toBeLessThan(12);
    });

    it('stays below 18 m even with extreme kite pull (passive lift path)', () => {
      expect(popPeakHeightM({ x: 400, y: 4000, z: 600 })).toBeLessThan(18);
    });

    it('caps every launch term so the strongest pop is bounded by the named constants', () => {
      const maxVy = POP_BASE_MS + POP_CHARGE_GAIN_MS + POP_KITE_LIFT_CAP_MS + POP_WAVE_KICK_CAP_MS;
      expect(computePopVelocity(1, 99999, 40, 1.0)).toBeCloseTo(maxVy, 6);
      expect(computePopVelocity(0, 0, 10, 0)).toBeCloseTo(POP_BASE_MS, 6);
      expect(maxVy).toBeLessThan(13.5);
    });
  });

  describe('air rotation inertia', () => {
    const DT = 1 / 60;

    it('ramps up to full spin rate instead of snapping to it', () => {
      let st = { angleRad: 0, rateRadS: 0 };
      st = stepAirRotation(st.angleRad, st.rateRadS, 1, AIR_ROLL_MAX_RATE, DT);
      expect(st.rateRadS).toBeGreaterThan(0);
      expect(st.rateRadS).toBeLessThan(AIR_ROLL_MAX_RATE * 0.25);
      for (let i = 0; i < 60; i++) st = stepAirRotation(st.angleRad, st.rateRadS, 1, AIR_ROLL_MAX_RATE, DT);
      expect(st.rateRadS).toBeCloseTo(AIR_ROLL_MAX_RATE, 3);
    });

    it('keeps spinning after the key is released and only slowly loses speed', () => {
      let st = { angleRad: 0, rateRadS: AIR_ROLL_MAX_RATE };
      for (let i = 0; i < 6; i++) st = stepAirRotation(st.angleRad, st.rateRadS, 0, AIR_ROLL_MAX_RATE, DT);
      // 0.1 s after release the rider is still rotating at > 75% of full rate
      expect(st.rateRadS).toBeGreaterThan(AIR_ROLL_MAX_RATE * 0.75);
      let coast = 0;
      st = { angleRad: 0, rateRadS: AIR_ROLL_MAX_RATE };
      for (let i = 0; i < 300; i++) {
        st = stepAirRotation(st.angleRad, st.rateRadS, 0, AIR_ROLL_MAX_RATE, DT);
        coast = st.angleRad;
      }
      // coasts roughly rate / damping radians (~half a turn+), not zero and not forever
      expect(coast).toBeGreaterThan(1.5);
      expect(coast).toBeLessThan((AIR_ROLL_MAX_RATE / AIR_SPIN_DAMPING) * 1.4);
    });

    it('counter-rotation brakes much faster than coasting', () => {
      let coast = { angleRad: 0, rateRadS: AIR_ROLL_MAX_RATE };
      let brake = { angleRad: 0, rateRadS: AIR_ROLL_MAX_RATE };
      for (let i = 0; i < 12; i++) {
        coast = stepAirRotation(coast.angleRad, coast.rateRadS, 0, AIR_ROLL_MAX_RATE, DT);
        brake = stepAirRotation(brake.angleRad, brake.rateRadS, -1, AIR_ROLL_MAX_RATE, DT);
      }
      expect(brake.rateRadS).toBeLessThan(coast.rateRadS - 3);
    });

    it('stepBoard: releasing Shift mid-spin does not stop the roll instantly', () => {
      const kite = makeKite({ x: 120, y: 300, z: 200 });
      let board = {
        ...createInitialBoardState(spot),
        position: { x: 0, y: 14, z: spot.shoreZ + 85 },
        velocity: { x: 4, y: 4, z: 6 },
        isAirborne: true,
        heightAboveWater: 14,
      };
      let rider: RiderState = { ...createInitialRiderState(board), posture: 'airborne' };
      const spin = { ...createDefaultControlInput('pro'), rollModifier: true, steer: 1 };
      for (let i = 0; i < 30; i++) {
        const res = stepBoard(board, rider, kite, FLAT_WAVE, spin, spot.windDirectionRad, spot, DT);
        board = res.board;
        rider = res.rider;
      }
      const angleAtRelease = rider.airRollRad;
      expect(rider.airRollRateRadS).toBeGreaterThan(AIR_ROLL_MAX_RATE * 0.9);
      const idle = createDefaultControlInput('pro');
      for (let i = 0; i < 12; i++) {
        const res = stepBoard(board, rider, kite, FLAT_WAVE, idle, spot.windDirectionRad, spot, DT);
        board = res.board;
        rider = res.rider;
      }
      expect(rider.airRollRad - angleAtRelease).toBeGreaterThan(0.8);
      expect(rider.airRollRateRadS).toBeGreaterThan(AIR_ROLL_MAX_RATE * 0.4);
    });
  });

  describe('touchdown in stepBoard', () => {
    function touchdown(airRollRad: number, vy = -5) {
      const board = {
        ...createInitialBoardState(spot),
        position: { x: 0, y: 0.1, z: spot.shoreZ + 85 },
        velocity: { x: 8, y: vy, z: 0 },
        headingRad: 0,
        isAirborne: true,
        heightAboveWater: 0.1,
      };
      const rider: RiderState = { ...createInitialRiderState(board), posture: 'airborne', airRollRad };
      return stepBoard(board, rider, makeKite({ x: 0, y: 0, z: 0 }), FLAT_WAVE, createDefaultControlInput('pro'), spot.windDirectionRad, spot, 1 / 60);
    }

    it('reports a perfect landing and keeps speed', () => {
      const res = touchdown(0.05);
      expect(res.crashedNow).toBe(false);
      expect(res.landing?.grade).toBe('perfect');
      expect(res.board.isAirborne).toBe(false);
      expect(res.board.speedMs).toBeGreaterThan(7.5);
    });

    it('sketchy landings survive but lose speed', () => {
      const res = touchdown((40 * Math.PI) / 180);
      expect(res.crashedNow).toBe(false);
      expect(res.landing?.grade).toBe('sketchy');
      expect(res.board.speedMs).toBeLessThan(8 * 0.8);
      expect(res.board.speedMs).toBeGreaterThan(8 * 0.6);
    });

    it('crashes on a big rotation error with the matching reason', () => {
      const res = touchdown((90 * Math.PI) / 180);
      expect(res.crashedNow).toBe(true);
      expect(res.landing?.grade).toBe('crash');
      expect(res.crashReason).toBe('Landed inverted mid-roll');
    });

    it('does not report a landing while still in the air or on the water', () => {
      const res = stepBoard(createInitialBoardState(spot), createInitialRiderState(createInitialBoardState(spot)), makeKite({ x: 0, y: 0, z: 0 }), FLAT_WAVE, createDefaultControlInput('pro'), spot.windDirectionRad, spot, 1 / 60);
      expect(res.landing).toBeNull();
    });
  });
});
