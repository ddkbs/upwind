import type {
  ControlInput,
  KiteModelSpec,
  SimulationState,
  SpotConfig,
  SpotId,
  TrickCallout,
  Vec3,
} from '../types';
import { SPOT_PRESETS } from '../spots/presets';
import { CORE_XR_10M } from './kiteSpec';
import { sampleOcean } from './waves';
import { sampleWind } from './wind';
import { createInitialKiteState, stepKite } from './kite';
import { solveLineSet } from './lines';
import { createInitialBoardState, createInitialRiderState, stepBoard } from './board';
import { evaluateTricks, type TrickTrackingState } from './tricks';
import { clamp, cross, length, normalize, sub } from './vec3';

export const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;
const MAX_SUBSTEPS = 8;
const WORLD_UP: Vec3 = { x: 0, y: 1, z: 0 };

export interface SimulationCallbacks {
  onSplash?: (pos: Vec3, intensity: number) => void;
  onTrickLanded?: (trick: TrickCallout) => void;
  onCrash?: (reason: string) => void;
}

function makeTrickTracker(): TrickTrackingState {
  return {
    wasAirborne: false,
    peakHeightM: 0,
    maxRollRad: 0,
    maxYawRad: 0,
    didKiteLoop: false,
    grabsUsed: new Set(),
  };
}

export class KitesurfSimulation {
  private spot: SpotConfig;
  private spec: KiteModelSpec;
  private state: SimulationState;
  private trickTracker: TrickTrackingState;
  private accumulator = 0;
  private callbacks: SimulationCallbacks;

  constructor(
    spotId: SpotId = 'sandy-beach',
    spec: KiteModelSpec = CORE_XR_10M,
    callbacks: SimulationCallbacks = {},
  ) {
    this.spec = spec;
    this.spot = SPOT_PRESETS[spotId];
    this.callbacks = callbacks;
    this.trickTracker = makeTrickTracker();
    this.state = this.buildInitialState(this.spot, this.spot.defaultWindKnots);
  }

  private buildInitialState(spot: SpotConfig, windKnots: number): SimulationState {
    const board = createInitialBoardState(spot);
    const wave = sampleOcean(board.position.x, board.position.z, 0, spot);
    board.position.y = wave.height;

    const rider = createInitialRiderState(board);
    const kite = createInitialKiteState(rider.harnessPos, spot.windDirectionRad, this.spec);
    const barRightAxis = this.computeBarRightAxis(rider.barPos, kite.position);
    const lines = solveLineSet(rider.barPos, barRightAxis, rider.barSteer, kite, this.spec);

    return {
      time: 0,
      spotId: spot.id,
      windKnots,
      windDirectionRad: spot.windDirectionRad,
      kite,
      lines,
      board,
      rider,
      activeTrick: null,
      lastTrick: null,
      currentJumpPeakM: 0,
      bestJumpM: 0,
      totalScore: 0,
      windWindowPos: {
        x: clamp(kite.azimuthRad / (Math.PI * 0.5), -1, 1),
        y: clamp(kite.elevationRad / (Math.PI * 0.5), 0, 1),
      },
    };
  }

  private computeBarRightAxis(barCenter: Vec3, kitePos: Vec3): Vec3 {
    const toKite = sub(kitePos, barCenter);
    const dir = length(toKite) > 1e-4 ? normalize(toKite) : { x: 1, y: 0, z: 0 };
    const right = cross(dir, WORLD_UP);
    return length(right) > 1e-4 ? normalize(right) : { x: 0, y: 0, z: 1 };
  }

  public getState(): SimulationState {
    return this.state;
  }

  public getSpot(): SpotConfig {
    return this.spot;
  }

  public getKiteSpec(): KiteModelSpec {
    return this.spec;
  }

  public setSpot(spotId: SpotId): void {
    this.spot = SPOT_PRESETS[spotId];
    this.trickTracker = makeTrickTracker();
    this.accumulator = 0;
    this.state = this.buildInitialState(this.spot, this.spot.defaultWindKnots);
  }

  public setWindKnots(knots: number): void {
    this.state = {
      ...this.state,
      windKnots: clamp(knots, 8, 40),
    };
  }

  public reset(): void {
    this.trickTracker = makeTrickTracker();
    this.accumulator = 0;
    this.state = this.buildInitialState(this.spot, this.state.windKnots);
  }

  /**
   * Advance the simulation by variable frameDeltaS using fixed 120 Hz substeps.
   */
  public step(frameDeltaS: number, input: ControlInput): SimulationState {
    const clampedDelta = clamp(frameDeltaS, 0, MAX_FRAME_DT);
    this.accumulator += clampedDelta;

    let steps = 0;
    let currentInput = input;

    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.stepFixed(FIXED_DT, currentInput);
      this.accumulator -= FIXED_DT;
      steps++;
      // One-shot triggers fire only on the first substep
      if (currentInput.jumpTriggered || currentInput.relaunchTriggered) {
        currentInput = {
          ...currentInput,
          jumpTriggered: false,
          relaunchTriggered: false,
        };
      }
    }

    return this.state;
  }

  /**
   * Execute a single deterministic fixed-timestep physics step.
   */
  public stepFixed(dt: number, input: ControlInput): SimulationState {
    const nextTime = this.state.time + dt;
    const prevState = this.state;

    // 1. Sample ocean wave under the board and under the kite
    const boardWave = sampleOcean(prevState.board.position.x, prevState.board.position.z, nextTime, this.spot);
    const kiteWave = sampleOcean(prevState.kite.position.x, prevState.kite.position.z, nextTime, this.spot);

    // 2. Sample wind at kite altitude
    const kiteWind = sampleWind(
      prevState.kite.position.x,
      prevState.kite.position.y,
      prevState.kite.position.z,
      nextTime,
      prevState.windKnots,
      prevState.windDirectionRad,
      this.spot,
    );

    // 3. Step Core LEI kite aerodynamics
    const kite = stepKite(
      prevState.kite,
      prevState.rider.harnessPos,
      prevState.board.velocity,
      kiteWind.velocity,
      input.steer,
      input.sheet,
      input.relaunchTriggered,
      kiteWave.height,
      dt,
      this.spec,
    );

    // 4. Step twin-tip board hydrodynamics, wave riding, jumps & crashes
    const boardStep = stepBoard(
      prevState.board,
      prevState.rider,
      kite,
      boardWave,
      input,
      prevState.windDirectionRad,
      this.spot,
      dt,
    );

    const { board, rider, crashedNow, crashReason, landedJumpHeightM } = boardStep;

    // 5. Solve 4-line high-Y catenary geometry
    const barRightAxis = this.computeBarRightAxis(rider.barPos, kite.position);
    const lines = solveLineSet(rider.barPos, barRightAxis, rider.barSteer, kite, this.spec);

    // 6. Evaluate tricks & combos
    const landedCleanly = !crashedNow && landedJumpHeightM > 0;
    const trickRes = evaluateTricks(this.trickTracker, board, rider, kite, landedCleanly, dt);

    // 7. Update callouts, jump peak, score, and callbacks
    let lastTrick = prevState.lastTrick;
    if (lastTrick) {
      const rem = lastTrick.timeRemaining - dt;
      lastTrick = rem > 0 ? { ...lastTrick, timeRemaining: rem } : null;
    }

    let totalScore = prevState.totalScore;
    let bestJumpM = prevState.bestJumpM;
    let currentJumpPeakM = board.isAirborne
      ? Math.max(prevState.currentJumpPeakM, board.heightAboveWater)
      : 0;

    if (trickRes.completedTrick) {
      lastTrick = trickRes.completedTrick;
      totalScore += trickRes.completedTrick.score;
      this.callbacks.onTrickLanded?.(trickRes.completedTrick);
    }

    if (landedCleanly && landedJumpHeightM > bestJumpM) {
      bestJumpM = landedJumpHeightM;
    }

    if (crashedNow) {
      this.callbacks.onCrash?.(crashReason);
      this.callbacks.onSplash?.(board.position, 1.0);
    } else if (landedJumpHeightM > 0.8) {
      this.callbacks.onSplash?.(board.position, clamp(landedJumpHeightM / 6, 0.35, 1.0));
    }

    this.state = {
      time: nextTime,
      spotId: this.spot.id,
      windKnots: prevState.windKnots,
      windDirectionRad: prevState.windDirectionRad,
      kite,
      lines,
      board,
      rider,
      activeTrick: trickRes.activeTrick,
      lastTrick,
      currentJumpPeakM,
      bestJumpM,
      totalScore,
      windWindowPos: {
        x: clamp(kite.azimuthRad / (Math.PI * 0.5), -1, 1),
        y: clamp(kite.elevationRad / (Math.PI * 0.5), 0, 1),
      },
    };

    return this.state;
  }
}
