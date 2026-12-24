import type {
  BoardLanding,
  ControlInput,
  KiteModelSpec,
  LandingRecord,
  SessionStats,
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
import { LANDING_POINT_MULTIPLIER, evaluateTricks, type TrickTrackingState } from './tricks';
import { add, clamp, cross, dot, length, normalize, scale, smoothstep, sub } from './vec3';

export const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;
const MAX_SUBSTEPS = 8;
const WORLD_UP: Vec3 = { x: 0, y: 1, z: 0 };

export interface SimulationCallbacks {
  onSplash?: (pos: Vec3, intensity: number) => void;
  onTrickLanded?: (trick: TrickCallout) => void;
  onCrash?: (reason: string) => void;
  onLanding?: (landing: LandingRecord) => void;
}

/** A non-crash landing only counts (combo, stats, lastLanding) from this peak height */
const MIN_RECORDED_JUMP_M = 1.5;
/** Each consecutive clean-or-better landing adds this much to the next trick's points (max 10 steps) */
const COMBO_POINT_BONUS = 0.1;
const MAX_COMBO_BONUS_STEPS = 10;
/** Ignore position jumps larger than this per step (relaunch, spot reset) for distance stats */
const MAX_STAT_STEP_M = 5;

function makeSessionStats(): SessionStats {
  return {
    jumps: 0,
    bestHeightM: 0,
    bestAirtimeS: 0,
    bestTrickPoints: 0,
    crashes: 0,
    distanceM: 0,
    upwindM: 0,
  };
}

function makeTrickTracker(jibeCooldown = 0): TrickTrackingState {
  return {
    wasAirborne: false,
    peakHeightM: 0,
    maxRollRad: 0,
    maxYawRad: 0,
    maxPitchRad: 0,
    pitchSign: 0,
    didKiteLoop: false,
    grabsUsed: new Set(),
    boardThrows: 0,
    jibeCooldown,
    rollSign: 0,
    airtimeS: 0,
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
    const barRightAxis = this.computeBarRightAxis(rider.barPos, kite.position, kite.right);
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
      lastLanding: null,
      combo: 0,
      sessionStats: makeSessionStats(),
      windWindowPos: {
        x: clamp(kite.azimuthRad / (Math.PI * 0.5), -1, 1),
        y: clamp(kite.elevationRad / (Math.PI * 0.5), 0, 1),
      },
    };
  }

  /**
   * Builds the HUD landing record for a touchdown, or null when there was none
   * (or it was only a small hop). Points = trick score x grade multiplier x combo bonus.
   */
  private buildLandingRecord(
    landing: BoardLanding | null,
    completed: TrickCallout | null,
    attempted: TrickCallout | null,
    comboBefore: number,
    t: number,
  ): LandingRecord | null {
    if (!landing) return null;
    const tracker = this.trickTracker;
    if (landing.grade !== 'crash' && tracker.peakHeightM < MIN_RECORDED_JUMP_M) return null;

    const comboBonus = 1 + COMBO_POINT_BONUS * Math.min(comboBefore, MAX_COMBO_BONUS_STEPS);
    const points = completed
      ? Math.round(completed.score * LANDING_POINT_MULTIPLIER[landing.grade] * comboBonus)
      : 0;
    return {
      grade: landing.grade,
      trickName: (completed ?? attempted)?.label ?? 'JUMP',
      points,
      heightM: Math.round(tracker.peakHeightM * 10) / 10,
      airtimeS: Math.round((tracker.airtimeS ?? 0) * 100) / 100,
      rotationErrorDeg: Math.round(landing.rotationErrorDeg * 10) / 10,
      t,
    };
  }

  private computeBarRightAxis(barCenter: Vec3, kitePos: Vec3, fallbackRight: Vec3): Vec3 {
    const toKite = sub(kitePos, barCenter);
    const dir = length(toKite) > 1e-4 ? normalize(toKite) : { x: 1, y: 0, z: 0 };
    const right = cross(dir, WORLD_UP);
    return length(right) > 1e-3 ? normalize(right) : fallbackRight;
  }

  /**
   * Gentle Simple-mode kite-trim assist when the rider is on water with neutral steer:
   * trims the kite toward the riding window (~1:30-2:00 on starboard tack, ~10:00-10:30 on port)
   * so default freeriding maintains smooth planing speed instead of stalling at 12 o'clock.
   */
  private computeSimpleModeSteerAssist(prevState: SimulationState, input: ControlInput): number {
    if (
      input.mode !== 'simple' ||
      Math.abs(input.steer) >= 0.05 ||
      prevState.board.isAirborne ||
      prevState.rider.posture === 'crashing' ||
      prevState.kite.isCrashed
    ) {
      return input.steer;
    }

    const dw: Vec3 = {
      x: Math.cos(prevState.windDirectionRad),
      y: 0,
      z: Math.sin(prevState.windDirectionRad),
    };
    const cw: Vec3 = { x: -dw.z, y: 0, z: dw.x };
    // During an active 180-deg jibe, aim the kite toward the target tack so it arcs across 12 o'clock
    const refHeading =
      prevState.board.jibeTimer > 0
        ? prevState.board.jibeTargetHeadingRad
        : prevState.board.headingRad;
    const boardFwd: Vec3 = {
      x: Math.cos(refHeading),
      y: 0,
      z: Math.sin(refHeading),
    };
    const tackSign = dot(boardFwd, cw) >= 0 ? 1 : -1;

    // Target riding window position: sweeps across 12 o'clock on jibe, trims to +-0.72 rad on tack
    const targetAz = tackSign * (prevState.board.jibeTimer > 0 ? 0.35 : 0.72);
    const targetEl = prevState.board.jibeTimer > 0 ? 0.85 : 0.78;
    const cosEl = Math.cos(targetEl);
    const targetRadial: Vec3 = {
      x: cosEl * (Math.cos(targetAz) * dw.x + Math.sin(targetAz) * cw.x),
      y: Math.sin(targetEl),
      z: cosEl * (Math.cos(targetAz) * dw.z + Math.sin(targetAz) * cw.z),
    };

    const kite = prevState.kite;
    const radial = kite.up;
    const toTarget = sub(targetRadial, radial);
    const toTargetTan = sub(toTarget, {
      x: radial.x * dot(toTarget, radial),
      y: radial.y * dot(toTarget, radial),
      z: radial.z * dot(toTarget, radial),
    });
    const dist = length(toTargetTan);

    // Smoothly blend between flying toward target park spot and pointing nose up to park cleanly
    const eElevRaw = sub(WORLD_UP, scale(radial, radial.y));
    const eElev = length(eElevRaw) > 1e-4 ? normalize(eElevRaw) : kite.forward;
    const toTargetBlend = smoothstep(0.08, 0.45, dist);
    const toTargetDir = dist > 1e-4 ? scale(toTargetTan, 1 / dist) : eElev;
    const desiredDir = normalize(
      add(scale(eElev, 1 - toTargetBlend), scale(toTargetDir, toTargetBlend)),
    );

    const sinErr = dot(cross(kite.forward, desiredDir), radial);
    const cosErr = dot(kite.forward, desiredDir);
    const angleErr = Math.atan2(sinErr, cosErr);
    return clamp(angleErr * 0.5, -0.55, 0.55);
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
    if (!Number.isFinite(frameDeltaS) || frameDeltaS <= 0) {
      return this.state;
    }
    const clampedDelta = clamp(frameDeltaS, 0, MAX_FRAME_DT);
    this.accumulator += clampedDelta;

    let steps = 0;
    let currentInput = input;

    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.stepFixed(FIXED_DT, currentInput);
      this.accumulator -= FIXED_DT;
      steps++;
      // One-shot triggers fire only on the first substep
      if (
        currentInput.jumpTriggered ||
        currentInput.relaunchTriggered ||
        currentInput.boardThrowTriggered ||
        currentInput.jibeTriggered
      ) {
        currentInput = {
          ...currentInput,
          jumpTriggered: false,
          relaunchTriggered: false,
          boardThrowTriggered: false,
          jibeTriggered: false,
        };
      }
    }

    return this.state;
  }

  /**
   * Execute a single deterministic fixed-timestep physics step.
   */
  public stepFixed(dt: number, input: ControlInput): SimulationState {
    if (!Number.isFinite(dt) || dt <= 0) {
      return this.state;
    }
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
    const effectiveSteer = this.computeSimpleModeSteerAssist(prevState, input);
    const kite = stepKite(
      prevState.kite,
      prevState.rider.harnessPos,
      prevState.board.velocity,
      kiteWind.velocity,
      effectiveSteer,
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

    const { board, rider, crashedNow, crashReason, landedJumpHeightM, completedJibe } = boardStep;

    // 5. Solve 4-line high-Y catenary geometry
    const barRightAxis = this.computeBarRightAxis(rider.barPos, kite.position, kite.right);
    const lines = solveLineSet(rider.barPos, barRightAxis, rider.barSteer, kite, this.spec);

    // 6. Evaluate tricks & combos, then advance persistent airborne trick tracker
    this.trickTracker.jibeCooldown = Math.max(0, this.trickTracker.jibeCooldown - dt);
    const landedCleanly = !crashedNow && landedJumpHeightM > 0;
    const trickRes = evaluateTricks(
      this.trickTracker,
      board,
      rider,
      kite,
      landedCleanly,
      dt,
      completedJibe,
    );

    if (completedJibe && trickRes.completedTrick?.type === 'carving-jibe') {
      this.trickTracker.jibeCooldown = 1.5;
    }

    // Landing record: read the tracker before it is reset below
    const landingRecord = this.buildLandingRecord(
      boardStep.landing,
      trickRes.completedTrick,
      trickRes.attemptedTrick ?? null,
      prevState.combo,
      nextTime,
    );

    if (board.isAirborne) {
      this.trickTracker.airtimeS = (this.trickTracker.airtimeS ?? 0) + dt;
      this.trickTracker.wasAirborne = true;
      this.trickTracker.peakHeightM = Math.max(
        this.trickTracker.peakHeightM,
        board.heightAboveWater,
      );
      this.trickTracker.maxRollRad = Math.max(
        this.trickTracker.maxRollRad,
        Math.abs(rider.airRollRad),
      );
      this.trickTracker.maxYawRad = Math.max(
        this.trickTracker.maxYawRad,
        Math.abs(rider.airYawRad),
      );
      this.trickTracker.maxPitchRad = Math.max(
        this.trickTracker.maxPitchRad,
        Math.abs(rider.airPitchRad),
      );
      if (Math.abs(rider.airRollRad) > 0.15) {
        this.trickTracker.rollSign = Math.sign(rider.airRollRad);
      }
      if (Math.abs(rider.airPitchRad) > 0.15) {
        this.trickTracker.pitchSign = Math.sign(rider.airPitchRad);
      }
      this.trickTracker.boardThrows = Math.max(
        this.trickTracker.boardThrows,
        rider.boardOff.throwsCompleted,
      );
      if (kite.isLooping || Math.abs(kite.loopProgressRad) >= Math.PI * 1.5) {
        this.trickTracker.didKiteLoop = true;
      }
      if (rider.grab !== 'none') {
        this.trickTracker.grabsUsed.add(rider.grab);
      }
    } else if (this.trickTracker.wasAirborne) {
      this.trickTracker = makeTrickTracker(this.trickTracker.jibeCooldown);
    }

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

    let combo = prevState.combo;
    let lastLanding = prevState.lastLanding;
    const stats: SessionStats = { ...prevState.sessionStats };

    if (trickRes.completedTrick) {
      // Jump tricks pay out through the landing grade; other tricks (jibes, slashes) pay as scored
      const trick = landingRecord
        ? { ...trickRes.completedTrick, score: landingRecord.points }
        : trickRes.completedTrick;
      lastTrick = trick;
      totalScore += trick.score;
      this.callbacks.onTrickLanded?.(trick);
    }

    if (landingRecord) {
      lastLanding = landingRecord;
      stats.jumps += 1;
      stats.bestTrickPoints = Math.max(stats.bestTrickPoints, landingRecord.points);
      if (landingRecord.grade !== 'crash') {
        stats.bestHeightM = Math.max(stats.bestHeightM, landingRecord.heightM);
        stats.bestAirtimeS = Math.max(stats.bestAirtimeS, landingRecord.airtimeS);
      }
      combo =
        landingRecord.grade === 'perfect' || landingRecord.grade === 'clean' ? combo + 1 : 0;
      this.callbacks.onLanding?.(landingRecord);
    }

    if (crashedNow) {
      stats.crashes += 1;
      combo = 0;
    }

    const stepDx = board.position.x - prevState.board.position.x;
    const stepDz = board.position.z - prevState.board.position.z;
    const stepLen = Math.hypot(stepDx, stepDz);
    if (stepLen < MAX_STAT_STEP_M) {
      stats.distanceM += stepLen;
      const windX = Math.cos(prevState.windDirectionRad);
      const windZ = Math.sin(prevState.windDirectionRad);
      stats.upwindM += Math.max(0, -(stepDx * windX + stepDz * windZ));
    }

    const actualLandedPeakM = landedCleanly
      ? Math.max(prevState.currentJumpPeakM, landedJumpHeightM)
      : 0;
    if (actualLandedPeakM > bestJumpM) {
      bestJumpM = actualLandedPeakM;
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
      lastLanding,
      combo,
      sessionStats: stats,
      windWindowPos: {
        x: clamp(kite.azimuthRad / (Math.PI * 0.5), -1, 1),
        y: clamp(kite.elevationRad / (Math.PI * 0.5), 0, 1),
      },
    };

    return this.state;
  }
}
