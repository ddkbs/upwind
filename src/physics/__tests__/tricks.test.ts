import { describe, expect, it } from 'vitest';
import type { BoardState, GrabType, KiteState, RiderState } from '../../types';
import { SPOT_PRESETS } from '../../spots/presets';
import { createInitialBoardState, createInitialRiderState } from '../board';
import { evaluateTricks, type TrickTrackingState } from '../tricks';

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
    didKiteLoop: false,
    grabsUsed: new Set<GrabType>(),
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
    expect(res.completedTrick?.label).toBe('BIG AIR + BACK ROLL + INDY GRAB');
    expect(res.completedTrick?.combo).toBe(3);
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
