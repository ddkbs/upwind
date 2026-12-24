import { describe, expect, it } from 'vitest';
import type { BoardState, GrabType, KiteState, RiderState } from '../../types';
import { SPOT_PRESETS } from '../../spots/presets';
import { createInitialBoardState, createInitialRiderState } from '../board';
import {
  LANDING_CLEAN_DEG,
  LANDING_CRASH_DEG,
  LANDING_CRASH_VY,
  LANDING_PERFECT_DEG,
  LANDING_POINT_MULTIPLIER,
  evaluateTricks,
  gradeLanding,
  type LandingInput,
  type TrickTrackingState,
} from '../tricks';

function makeKite(overrides: Partial<KiteState> = {}): KiteState {
  return {
    position: { x: 10, y: 18, z: 60 },
    velocity: { x: 0, y: 0, z: 0 },
    forward: { x: 0, y: 1, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    right: { x: 1, y: 0, z: 0 },
    azimuthRad: 0.4,
    elevationRad: 1.0,
    rollRad: 0,
    aoaRad: 0.14,
    lineTensionN: 650,
    powerFactor: 0.75,
    turnRateRadS: 0,
    loopProgressRad: 0,
    isLooping: false,
    isCrashed: false,
    crashTimer: 0,
    canopyBillow: 0.75,
    pullForce: { x: 200, y: 400, z: 300 },
    ...overrides,
  };
}

function makeTracking(overrides: Partial<TrickTrackingState> = {}): TrickTrackingState {
  return {
    wasAirborne: true,
    peakHeightM: 0,
    maxRollRad: 0,
    maxYawRad: 0,
    maxPitchRad: 0,
    pitchSign: 0,
    didKiteLoop: false,
    grabsUsed: new Set<GrabType>(),
    boardThrows: 0,
    jibeCooldown: 0,
    ...overrides,
  };
}

describe('trick detection and scoring', () => {
  const spot = SPOT_PRESETS['sandy-beach'];

  it('scores Big Air for jumps above 5m and Jump for 1.5–5m', () => {
    const board: BoardState = { ...createInitialBoardState(spot), isAirborne: false };
    const rider: RiderState = createInitialRiderState(board);
    const kite = makeKite();

    const jumpRes = evaluateTricks(makeTracking({ peakHeightM: 3.2 }), board, rider, kite, true, 1 / 60);
    expect(jumpRes.completedTrick).not.toBeNull();
    expect(jumpRes.completedTrick?.type).toBe('jump');
    expect(jumpRes.completedTrick?.label).toBe('JUMP');
    expect(jumpRes.completedTrick?.score).toBeGreaterThan(200);

    const bigAirRes = evaluateTricks(makeTracking({ peakHeightM: 8.6 }), board, rider, kite, true, 1 / 60);
    expect(bigAirRes.completedTrick).not.toBeNull();
    expect(bigAirRes.completedTrick?.type).toBe('big-air');
    expect(bigAirRes.completedTrick?.label).toBe('BIG AIR');
    expect(bigAirRes.completedTrick?.heightM).toBeCloseTo(8.6, 1);
    expect(bigAirRes.completedTrick?.score).toBeGreaterThan(jumpRes.completedTrick!.score);
  });

  it('detects Megaloop when kite loop completes above 3m and builds combo grab labels', () => {
    const board: BoardState = { ...createInitialBoardState(spot), isAirborne: false };
    const rider: RiderState = createInitialRiderState(board);
    const kite = makeKite();

    const tracking = makeTracking({
      peakHeightM: 4.4,
      didKiteLoop: true,
      grabsUsed: new Set<GrabType>(['tail']),
    });

    const res = evaluateTricks(tracking, board, rider, kite, true, 1 / 60);
    expect(res.completedTrick).not.toBeNull();
    expect(res.completedTrick?.type).toBe('megaloop');
    expect(res.completedTrick?.label).toBe('MEGALOOP + TAIL GRAB');
    expect(res.completedTrick?.combo).toBe(2);
    expect(res.completedTrick?.score).toBeGreaterThan(2000);
  });

  it('awards null completedTrick on crashed landing', () => {
    const board: BoardState = { ...createInitialBoardState(spot), isAirborne: false };
    const rider: RiderState = { ...createInitialRiderState(board), posture: 'crashing' };
    const kite = makeKite();

    const tracking = makeTracking({
      peakHeightM: 9.5,
      didKiteLoop: true,
      maxRollRad: Math.PI * 2,
      grabsUsed: new Set<GrabType>(['indy']),
    });

    const crashedRes = evaluateTricks(tracking, board, rider, kite, false, 1 / 60);
    expect(crashedRes.completedTrick).toBeNull();
    expect(crashedRes.activeTrick).toBeNull();
  });

  it('combines Big Air + Back Roll + Indy Grab on clean landing', () => {
    const board: BoardState = { ...createInitialBoardState(spot), isAirborne: false };
    const rider: RiderState = { ...createInitialRiderState(board), airRollRad: -Math.PI * 2 };
    const kite = makeKite();

    const tracking = makeTracking({
      peakHeightM: 7.2,
      maxRollRad: Math.PI * 2,
      grabsUsed: new Set<GrabType>(['indy']),
    });

    const res = evaluateTricks(tracking, board, rider, kite, true, 1 / 60);
    expect(res.completedTrick).not.toBeNull();
    expect(res.completedTrick?.label).toBe('BIG AIR + 360 BACK ROLL + INDY GRAB');
    expect(res.completedTrick?.combo).toBe(3);
  });

  it('detects 720 double rolls, 1080 triple spins, front/backflips, board throws, and carving jibes', () => {
    const board: BoardState = { ...createInitialBoardState(spot), isAirborne: false };
    const rider: RiderState = createInitialRiderState(board);
    const kite = makeKite();

    // 720 Double Back Roll + Board Throw
    const doubleRollThrow = evaluateTricks(
      makeTracking({
        peakHeightM: 4.2,
        maxRollRad: Math.PI * 4,
        rollSign: -1,
        boardThrows: 1,
      }),
      board,
      rider,
      kite,
      true,
      1 / 60,
    );
    expect(doubleRollThrow.completedTrick?.type).toBe('double-back-roll');
    expect(doubleRollThrow.completedTrick?.label).toBe('720 DOUBLE BACK ROLL + BOARD THROW + JUMP');

    // Megaloop + Backflip + Board Throw
    const epicCombo = evaluateTricks(
      makeTracking({
        peakHeightM: 4.5,
        didKiteLoop: true,
        maxPitchRad: Math.PI * 2,
        pitchSign: -1,
        boardThrows: 1,
      }),
      board,
      rider,
      kite,
      true,
      1 / 60,
    );
    expect(epicCombo.completedTrick?.type).toBe('megaloop');
    expect(epicCombo.completedTrick?.label).toBe('MEGALOOP + BACKFLIP + BOARD THROW');
    expect(epicCombo.completedTrick?.combo).toBe(3);

    // 1080 Triple Spin + Frontflip
    const tripleSpin = evaluateTricks(
      makeTracking({
        peakHeightM: 4.0,
        maxYawRad: Math.PI * 6,
        maxPitchRad: Math.PI * 2,
        pitchSign: 1,
      }),
      board,
      rider,
      kite,
      true,
      1 / 60,
    );
    expect(tripleSpin.completedTrick?.type).toBe('triple-spin');
    expect(tripleSpin.completedTrick?.label).toBe('1080 TRIPLE SPIN + FRONTFLIP + JUMP');

    // Double Salto + Double Board Throw
    const doubleSalto = evaluateTricks(
      makeTracking({
        peakHeightM: 4.5,
        maxPitchRad: Math.PI * 4,
        pitchSign: -1,
        boardThrows: 2,
      }),
      board,
      rider,
      kite,
      true,
      1 / 60,
    );
    expect(doubleSalto.completedTrick?.type).toBe('double-flip');
    expect(doubleSalto.completedTrick?.label).toBe('DOUBLE SALTO + DOUBLE BOARD THROW + JUMP');

    // Carving Jibe on water
    const jibeRes = evaluateTricks(
      makeTracking({ wasAirborne: false }),
      board,
      rider,
      kite,
      false,
      1 / 60,
      true,
    );
    expect(jibeRes.completedTrick?.type).toBe('carving-jibe');
    expect(jibeRes.completedTrick?.label).toBe('CARVING JIBE');
  });

  it('detects Wave Slash on steep wave face with hard carve and heavy spray', () => {
    const board: BoardState = {
      ...createInitialBoardState(spot),
      isAirborne: false,
      waveSlopeRad: 0.22,
      sprayIntensity: 0.82,
      yawRate: 1.15,
      speedMs: 9.2,
    };
    const rider: RiderState = createInitialRiderState(board);
    const kite = makeKite();

    const res = evaluateTricks(makeTracking({ wasAirborne: false }), board, rider, kite, true, 1 / 60);
    expect(res.completedTrick).not.toBeNull();
    expect(res.completedTrick?.type).toBe('wave-slash');
    expect(res.completedTrick?.label).toBe('WAVE SLASH');
  });
});

describe('landing grading', () => {
  const deg = (d: number) => (d * Math.PI) / 180;
  const base: LandingInput = {
    airRollRad: 0,
    airPitchRad: 0,
    headingRad: 0,
    travelAngleRad: 0,
    horizontalSpeedMs: 9,
    vy: -5,
    pitchRad: 0.1,
    boardOff: false,
  };

  it('grades a dead-on landing perfect', () => {
    const r = gradeLanding(base);
    expect(r.grade).toBe('perfect');
    expect(r.rotationErrorDeg).toBeCloseTo(0, 6);
  });

  it('treats full turns as zero error (360 / 720 rolls, double saltos)', () => {
    expect(gradeLanding({ ...base, airRollRad: Math.PI * 4 + deg(5), airPitchRad: -Math.PI * 2 }).grade).toBe('perfect');
  });

  it('steps through perfect -> clean -> sketchy -> crash on rotation error thresholds', () => {
    const at = (d: number) => gradeLanding({ ...base, airRollRad: deg(d) }).grade;
    expect(at(LANDING_PERFECT_DEG - 1)).toBe('perfect');
    expect(at(LANDING_PERFECT_DEG + 1)).toBe('clean');
    expect(at(LANDING_CLEAN_DEG - 1)).toBe('clean');
    expect(at(LANDING_CLEAN_DEG + 1)).toBe('sketchy');
    expect(at(LANDING_CRASH_DEG - 1)).toBe('sketchy');
    expect(at(LANDING_CRASH_DEG + 1)).toBe('crash');
    // negative rotation is symmetric
    expect(gradeLanding({ ...base, airPitchRad: -deg(LANDING_CRASH_DEG + 1) }).grade).toBe('crash');
  });

  it('does not penalize switch (backwards) landings on a symmetric twin-tip', () => {
    const r = gradeLanding({ ...base, headingRad: Math.PI, travelAngleRad: 0 });
    expect(r.grade).toBe('perfect');
    const sideways = gradeLanding({ ...base, headingRad: Math.PI / 2, travelAngleRad: 0 });
    expect(sideways.grade).toBe('crash');
    expect(sideways.crashReason).toBe('Landed sideways');
  });

  it('grades hard touchdowns by vertical speed and crashes only on a flat slam', () => {
    expect(gradeLanding({ ...base, vy: -10 }).grade).toBe('clean');
    expect(gradeLanding({ ...base, vy: -12.5 }).grade).toBe('sketchy');
    const slam = gradeLanding({ ...base, vy: -(LANDING_CRASH_VY + 1), pitchRad: 0 });
    expect(slam.grade).toBe('crash');
    expect(slam.crashReason).toBe('Slammed flat on landing');
    // same speed but board angled into the water is survivable (sketchy)
    expect(gradeLanding({ ...base, vy: -(LANDING_CRASH_VY + 1), pitchRad: 0.45 }).grade).toBe('sketchy');
  });

  it('crashes when the board is still detached', () => {
    const r = gradeLanding({ ...base, boardOff: true });
    expect(r.grade).toBe('crash');
    expect(r.crashReason).toBe('Landed without board');
  });

  it('scales trick points: perfect bonus, sketchy halved, crash none', () => {
    expect(LANDING_POINT_MULTIPLIER.perfect).toBeGreaterThan(1);
    expect(LANDING_POINT_MULTIPLIER.clean).toBe(1);
    expect(LANDING_POINT_MULTIPLIER.sketchy).toBe(0.5);
    expect(LANDING_POINT_MULTIPLIER.crash).toBe(0);
  });
});
