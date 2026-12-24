import type {
  BoardLanding,
  BoardOffState,
  BoardState,
  ControlInput,
  KiteState,
  RiderPosture,
  RiderState,
  SpotConfig,
  Vec3,
  WaveSample,
} from '../types';
import { GRAVITY } from './waves';
import { gradeLanding } from './tricks';
import { addScaled, clamp, dot, length, lerp, normalize, smoothstep, sub, wrapAngle } from './vec3';

/** Combined mass of rider, harness, wetsuit, and twin-tip board (kg) */
export const RIDER_MASS_KG = 78;

const WATER_DENSITY = 1025;
const MS_TO_KNOTS = 1.94384449;
const TWO_PI = Math.PI * 2;
const WATER_CONTACT_MARGIN_M = 0.25;
const SHORE_BUFFER_M = 3.5;
const MAX_COAST_X = 720;
const POP_CHARGE_TIME_S = 0.45;
/** After touchdown the kite cannot passively bounce the rider back up for this long */
const LANDING_COOLDOWN_S = 0.8;
/** Share of horizontal speed kept after a sketchy landing */
const SKETCHY_LANDING_SPEED_KEEP = 0.7;
const CRASH_DURATION_S = 2.2;

// --- Pop / launch tuning -----------------------------------------------------
// Launch vertical speed = base + charge + kite lift + wave kick (each capped), so
// the strongest possible pop is POP_BASE + POP_CHARGE_GAIN + POP_KITE_LIFT_CAP +
// POP_WAVE_KICK_CAP = 12.9 m/s. In the air the kite can only offset part of
// gravity (AIR_KITE_LIFT_MAX_G), which keeps hangtime long but height sane:
// ~6-12 m at 20 kt, ~15-18 m only with strong wind, kite sent and a wave kicker.
/** Vertical speed (m/s) of a zero-charge pop */
export const POP_BASE_MS = 3.6;
/** Extra vertical speed (m/s) at full popCharge */
export const POP_CHARGE_GAIN_MS = 3.8;
/** Vertical speed (m/s) per m/s^2 of vertical kite pull acceleration at takeoff */
export const POP_KITE_LIFT_GAIN = 0.35;
export const POP_KITE_LIFT_CAP_MS = 3.0;
/** Vertical speed (m/s) per m/s of forward speed up a wave face (times sin of slope) */
export const POP_WAVE_KICK_GAIN = 0.9;
export const POP_WAVE_KICK_CAP_MS = 2.5;
// --- Air rotation (spins / saltos) ---------------------------------------------
// Input sets a target angular velocity; the rider reaches it with AIR_SPIN_ACCEL,
// keeps coasting when the key is released (only AIR_SPIN_DAMPING slows it) and can
// stop it early by pushing the opposite way (AIR_SPIN_BRAKE). Release roughly
// 150-170 deg before the landing orientation, or tap the opposite key, to stick it.
export const AIR_ROLL_MAX_RATE = 6.2;
export const AIR_PITCH_MAX_RATE = 7.4;
/** Yaw turns together with the spin (board rotates with the rider) */
export const AIR_YAW_PER_ROLL = 7.6 / 6.2;
export const AIR_SPIN_ACCEL = 18;
export const AIR_SPIN_BRAKE = 28;
export const AIR_SPIN_DAMPING = 2.0;
/** Slow spins near a full turn are gently pulled onto it (spotting the landing) */
const AIR_SPIN_ASSIST_WINDOW_RAD = 0.5;
const AIR_SPIN_ASSIST_MAX_RATE = 1.6;
const AIR_SPIN_ASSIST_GAIN = 3.0;

/**
 * Advances one air-rotation axis with ramp-up and inertia.
 * `axisInput` in [-1, 1] (0 when the key is released), returns new angle and rate.
 */
export function stepAirRotation(
  angleRad: number,
  rateRadS: number,
  axisInput: number,
  maxRate: number,
  dt: number,
): { angleRad: number; rateRadS: number } {
  let rate = rateRadS;
  if (Math.abs(axisInput) > 0.08) {
    const target = axisInput * maxRate;
    const braking = rate * target < 0 || Math.abs(target) < Math.abs(rate);
    const accel = braking ? AIR_SPIN_BRAKE : AIR_SPIN_ACCEL;
    rate += clamp(target - rate, -accel * dt, accel * dt);
  } else {
    rate *= Math.exp(-AIR_SPIN_DAMPING * dt);
  }
  let angle = angleRad + rate * dt;

  if (Math.abs(axisInput) <= 0.08 && Math.abs(rate) < AIR_SPIN_ASSIST_MAX_RATE) {
    const nearest = Math.round(angle / TWO_PI) * TWO_PI;
    if (Math.abs(nearest - angle) < AIR_SPIN_ASSIST_WINDOW_RAD) {
      angle = lerp(angle, nearest, clamp(dt * AIR_SPIN_ASSIST_GAIN, 0, 1));
    }
  }
  return { angleRad: angle, rateRadS: rate };
}

/** Vertical speed (m/s) of a passive kite-lift launch before its capped excess-pull term */
const PASSIVE_LIFT_BASE_MS = 2.4;
/** Largest share of gravity the kite may cancel while the rider is airborne */
export const AIR_KITE_LIFT_MAX_G = 0.5;

export interface StepBoardResult {
  board: BoardState;
  rider: RiderState;
  crashedNow: boolean;
  crashReason: string;
  landedJumpHeightM: number;
  completedJibe: boolean;
  /** Set on the step the rider touches down after being airborne */
  landing: BoardLanding | null;
}

/**
 * Launch vertical speed (m/s) of an active pop:
 * base + charge + kite lift + wave kick, each term capped (see POP_* constants).
 */
export function computePopVelocity(
  popCharge: number,
  kitePullY: number,
  forwardSpeedMs: number,
  waveSlopeRad: number,
): number {
  const charge = clamp(popCharge, 0, 1) * POP_CHARGE_GAIN_MS;
  const kiteLift = clamp(
    Math.max(0, kitePullY / RIDER_MASS_KG) * POP_KITE_LIFT_GAIN,
    0,
    POP_KITE_LIFT_CAP_MS,
  );
  const waveKick =
    waveSlopeRad > 0.06
      ? clamp(Math.max(0, forwardSpeedMs) * Math.sin(waveSlopeRad) * POP_WAVE_KICK_GAIN, 0, POP_WAVE_KICK_CAP_MS)
      : 0;
  return POP_BASE_MS + charge + kiteLift + waveKick;
}

function createAttachedBoardOffState(throwsCompleted = 0): BoardOffState {
  return {
    active: false,
    phase: 'attached',
    progress: 0,
    offset: { x: 0, y: 0, z: 0 },
    spinRad: { x: 0, y: 0, z: 0 },
    throwsCompleted,
  };
}

/**
 * Creates the initial twin-tip board state offshore, gliding smoothly across
 * the wind at ~5 m/s so the simulator feels alive immediately on launch.
 */
export function createInitialBoardState(spot: SpotConfig): BoardState {
  // Crosswind heading pointing gently offshore (+Z)
  const headingRad = wrapAngle(spot.windDirectionRad + Math.PI * 0.5);
  const initialSpeedMs = 5.0;
  const vx = Math.cos(headingRad) * initialSpeedMs;
  const vz = Math.sin(headingRad) * initialSpeedMs;

  return {
    position: { x: 0, y: 0, z: spot.shoreZ + 85 },
    velocity: { x: vx, y: 0, z: vz },
    headingRad,
    pitchRad: 0.04,
    rollRad: 0.14,
    yawRate: 0,
    speedMs: initialSpeedMs,
    speedKnots: initialSpeedMs * MS_TO_KNOTS,
    isAirborne: false,
    heightAboveWater: 0,
    waveSlopeRad: 0,
    edgeGrip: 0.4,
    sprayIntensity: 0.25,
    carvingDir: 0,
    jibeTimer: 0,
    jibeTargetHeadingRad: headingRad,
  };
}

/**
 * Creates the initial rider state aligned with the board.
 */
export function createInitialRiderState(board: BoardState): RiderState {
  const leanAngleRad = 0.18;
  const fwd: Vec3 = { x: Math.cos(board.headingRad), y: 0, z: Math.sin(board.headingRad) };
  const right: Vec3 = { x: -Math.sin(board.headingRad), y: 0, z: Math.cos(board.headingRad) };
  const bodyAxis = normalize({
    x: right.x * Math.sin(leanAngleRad),
    y: Math.max(0.25, Math.cos(leanAngleRad)),
    z: right.z * Math.sin(leanAngleRad),
  });

  const harnessPos = addScaled(board.position, bodyAxis, 1.05);
  const barDir = normalize({ x: fwd.x * 0.5 - right.x * 0.6, y: 0.62, z: fwd.z * 0.5 - right.z * 0.6 });
  const barPos = addScaled(harnessPos, barDir, 0.42);
  const headPos = addScaled(board.position, bodyAxis, 1.72);

  return {
    posture: 'riding',
    stance: 'regular',
    leanAngleRad,
    kneeFlex: 0.3,
    torsoTwistRad: 0,
    barSheeting: 0.55,
    barSteer: 0,
    grab: 'none',
    airPitchRad: 0,
    airYawRad: 0,
    airRollRad: 0,
    airRollRateRadS: 0,
    airPitchRateRadS: 0,
    boardOff: createAttachedBoardOffState(),
    crashTimer: 0,
    crashReason: '',
    popCharge: 0,
    landingCooldownS: 0,
    harnessPos,
    barPos,
    headPos,
  };
}

function updateRiderKinematics(
  board: BoardState,
  rider: RiderState,
  kite: KiteState,
  input: ControlInput,
  dt: number,
): RiderState {
  const fwd: Vec3 = { x: Math.cos(board.headingRad), y: 0, z: Math.sin(board.headingRad) };
  const right: Vec3 = { x: -Math.sin(board.headingRad), y: 0, z: Math.cos(board.headingRad) };

  const kiteLatPull = dot(kite.pullForce, right);
  const targetLean =
    rider.posture === 'crashing'
      ? 0.05
      : clamp((-kiteLatPull / (RIDER_MASS_KG * GRAVITY)) * 0.65, -0.78, 0.78);
  const leanAngleRad = lerp(rider.leanAngleRad, targetLean, clamp(dt * 6.5, 0, 1));

  let targetKneeFlex = 0.25 + 0.3 * board.edgeGrip;
  if (rider.posture === 'loading') {
    targetKneeFlex = 0.45 + 0.45 * rider.popCharge;
  } else if (rider.posture === 'grabbing') {
    targetKneeFlex = 0.78;
  } else if (rider.posture === 'airborne') {
    targetKneeFlex = 0.38;
  } else if (rider.posture === 'crashing') {
    targetKneeFlex = 0.6;
  }
  const kneeFlex = lerp(rider.kneeFlex, clamp(targetKneeFlex, 0, 1), clamp(dt * 9, 0, 1));

  const toKiteHoriz: Vec3 = {
    x: kite.position.x - board.position.x,
    y: 0,
    z: kite.position.z - board.position.z,
  };
  const toKiteLen = length(toKiteHoriz);
  let targetTwist = 0;
  if (toKiteLen > 0.5) {
    const kiteFwd = dot(toKiteHoriz, fwd) / toKiteLen;
    const kiteRight = dot(toKiteHoriz, right) / toKiteLen;
    targetTwist = clamp(Math.atan2(kiteRight, Math.max(0.2, kiteFwd)) * 0.45, -0.75, 0.75);
  }
  const torsoTwistRad = lerp(rider.torsoTwistRad, targetTwist, clamp(dt * 6, 0, 1));

  const barSheeting = lerp(rider.barSheeting, clamp(input.sheet, 0, 1), clamp(dt * 12, 0, 1));
  const barSteer = lerp(rider.barSteer, clamp(input.steer, -1, 1), clamp(dt * 12, 0, 1));

  // Leaned body axis: leans along board right vector by leanAngleRad
  const sinLean = Math.sin(leanAngleRad);
  const cosLean = Math.cos(leanAngleRad);
  const bodyAxis = normalize({
    x: right.x * sinLean,
    y: Math.max(0.25, cosLean),
    z: right.z * sinLean,
  });

  const harnessPos = addScaled(board.position, bodyAxis, 1.05);
  const toKiteVec = sub(kite.position, harnessPos);
  const toKiteDir = length(toKiteVec) > 0.1 ? normalize(toKiteVec) : { x: fwd.x, y: 0.5, z: fwd.z };
  const barReachM = lerp(0.56, 0.3, barSheeting);
  const barPos = addScaled(harnessPos, toKiteDir, barReachM);
  const headPos = addScaled(board.position, bodyAxis, 1.72);

  return {
    ...rider,
    leanAngleRad,
    kneeFlex,
    torsoTwistRad,
    barSheeting,
    barSteer,
    harnessPos,
    barPos,
    headPos,
  };
}

/**
 * Advances twin-tip board hydrodynamics, wave surfing, pop/Big Air jumping,
 * airborne rotation/grabs, wipeout crashes, and rider kinematics by dt seconds.
 */
export function stepBoard(
  board: BoardState,
  rider: RiderState,
  kite: KiteState,
  wave: WaveSample,
  input: ControlInput,
  windDirRad: number,
  spot: SpotConfig,
  dt: number,
): StepBoardResult {
  if (!Number.isFinite(dt) || dt <= 1e-6) {
    return {
      board,
      rider,
      crashedNow: false,
      crashReason: '',
      landedJumpHeightM: 0,
      completedJibe: false,
      landing: null,
    };
  }
  const safeDt = clamp(dt, 0, 0.05);

  let crashedNow = false;
  let crashReason = '';
  let landedJumpHeightM = 0;
  let completedJibe = false;
  let landing: BoardLanding | null = null;

  // Wind and upwind unit directions in XZ plane
  const windDir: Vec3 = { x: Math.cos(windDirRad), y: 0, z: Math.sin(windDirRad) };
  const upwindDir: Vec3 = { x: -windDir.x, y: 0, z: -windDir.z };

  // Handle instant relaunch / water-start recovery
  if (input.relaunchTriggered) {
    const recoveryHeading = wrapAngle(windDirRad + Math.PI * 0.5);
    const recoverySpeed = Math.max(3.8, Math.min(board.speedMs, 6.0));
    const recoveredBoard: BoardState = {
      ...board,
      position: {
        x: board.position.x,
        y: wave.height,
        z: Math.max(board.position.z, spot.shoreZ + SHORE_BUFFER_M + 2),
      },
      velocity: {
        x: Math.cos(recoveryHeading) * recoverySpeed,
        y: 0,
        z: Math.sin(recoveryHeading) * recoverySpeed,
      },
      headingRad: recoveryHeading,
      pitchRad: 0.03,
      rollRad: 0.1,
      yawRate: 0,
      speedMs: recoverySpeed,
      speedKnots: recoverySpeed * MS_TO_KNOTS,
      isAirborne: false,
      heightAboveWater: 0,
      waveSlopeRad: 0,
      edgeGrip: 0.35,
      sprayIntensity: 0.15,
      carvingDir: 0,
      jibeTimer: 0,
      jibeTargetHeadingRad: recoveryHeading,
    };
    const recoveredRider: RiderState = updateRiderKinematics(
      recoveredBoard,
      {
        ...rider,
        posture: 'waterstart',
        grab: 'none',
        airPitchRad: 0,
        airYawRad: 0,
        airRollRad: 0,
        airRollRateRadS: 0,
        airPitchRateRadS: 0,
        boardOff: createAttachedBoardOffState(),
        crashTimer: 0,
        crashReason: '',
        popCharge: 0,
      },
      kite,
      input,
      safeDt,
    );
    return {
      board: recoveredBoard,
      rider: recoveredRider,
      crashedNow: false,
      crashReason: '',
      landedJumpHeightM: 0,
      completedJibe: false,
      landing: null,
    };
  }

  // Handle active wipeout / crash state
  if (rider.posture === 'crashing') {
    const nextTimer = Math.max(0, rider.crashTimer - safeDt);
    const damp = Math.exp(-3.5 * safeDt);
    const vx = board.velocity.x * damp;
    const vz = board.velocity.z * damp;
    const nextX = clamp(board.position.x + vx * safeDt, -MAX_COAST_X, MAX_COAST_X);
    const nextZ = Math.max(spot.shoreZ + SHORE_BUFFER_M, board.position.z + vz * safeDt);
    const nextY = lerp(board.position.y, wave.height, clamp(safeDt * 8, 0, 1));
    const speedMs = Math.hypot(vx, vz);

    const recovered = nextTimer <= 0;
    const nextPosture: RiderPosture = recovered ? 'waterstart' : 'crashing';
    const nextHeading = recovered ? wrapAngle(windDirRad + Math.PI * 0.5) : board.headingRad;
    const outVx = recovered ? Math.cos(nextHeading) * 3.2 : vx;
    const outVz = recovered ? Math.sin(nextHeading) * 3.2 : vz;
    const outSpeed = Math.hypot(outVx, outVz);

    const nextBoard: BoardState = {
      ...board,
      position: { x: nextX, y: nextY, z: nextZ },
      velocity: { x: outVx, y: 0, z: outVz },
      headingRad: nextHeading,
      pitchRad: lerp(board.pitchRad, 0, clamp(safeDt * 5, 0, 1)),
      rollRad: lerp(board.rollRad, 0, clamp(safeDt * 5, 0, 1)),
      yawRate: 0,
      speedMs: outSpeed,
      speedKnots: outSpeed * MS_TO_KNOTS,
      isAirborne: false,
      heightAboveWater: Math.max(0, nextY - wave.height),
      waveSlopeRad: 0,
      edgeGrip: 0.1,
      sprayIntensity: nextTimer > CRASH_DURATION_S - 0.35 ? 0.85 : clamp(speedMs * 0.05, 0, 0.3),
      carvingDir: 0,
      jibeTimer: 0,
      jibeTargetHeadingRad: nextHeading,
    };

    const nextRider = updateRiderKinematics(
      nextBoard,
      {
        ...rider,
        posture: nextPosture,
        grab: 'none',
        airPitchRad: lerp(rider.airPitchRad, 0, clamp(safeDt * 6, 0, 1)),
        airYawRad: lerp(rider.airYawRad, 0, clamp(safeDt * 6, 0, 1)),
        airRollRad: lerp(rider.airRollRad, 0, clamp(safeDt * 6, 0, 1)),
        airRollRateRadS: 0,
        airPitchRateRadS: 0,
        boardOff: createAttachedBoardOffState(),
        crashTimer: nextTimer,
        crashReason: recovered ? '' : rider.crashReason,
        popCharge: 0,
      },
      kite,
      input,
      safeDt,
    );

    return {
      board: nextBoard,
      rider: nextRider,
      crashedNow: false,
      crashReason: '',
      landedJumpHeightM: 0,
      completedJibe: false,
      landing: null,
    };
  }

  // Mutable working variables
  let posX = board.position.x;
  let posY = board.position.y;
  let posZ = board.position.z;
  let vx = board.velocity.x;
  let vy = board.velocity.y;
  let vz = board.velocity.z;
  let headingRad = board.headingRad;
  let pitchRad = board.pitchRad;
  let rollRad = board.rollRad;
  let yawRate = board.yawRate;
  let isAirborne = board.isAirborne;
  let edgeGrip = board.edgeGrip;
  let sprayIntensity = board.sprayIntensity;
  let carvingDir = board.carvingDir;
  let jibeTimer = board.jibeTimer;
  let jibeTargetHeadingRad = board.jibeTargetHeadingRad;

  let posture: RiderPosture = rider.posture;
  let stance = rider.stance;
  let grab = rider.grab;
  let airPitchRad = rider.airPitchRad;
  let airYawRad = rider.airYawRad;
  let airRollRad = rider.airRollRad;
  let airRollRateRadS = rider.airRollRateRadS;
  let airPitchRateRadS = rider.airPitchRateRadS;
  let boardOff: BoardOffState = rider.boardOff;
  let popCharge = rider.popCharge;
  let landingCooldownS = Math.max(0, rider.landingCooldownS - safeDt);
  let crashTimer = rider.crashTimer;
  let activeCrashReason = rider.crashReason;

  const heightAboveWater = posY - wave.height;

  // Check landing transition from airborne to water
  if (isAirborne && heightAboveWater <= 0.18 && vy <= 0.5) {
    landing = gradeLanding({
      airRollRad,
      airPitchRad,
      headingRad,
      travelAngleRad: Math.atan2(vz, vx),
      horizontalSpeedMs: Math.hypot(vx, vz),
      vy,
      pitchRad,
      boardOff: boardOff.active,
    });

    if (landing.grade === 'crash') {
      crashedNow = true;
      crashReason = landing.crashReason;
      posture = 'crashing';
      crashTimer = CRASH_DURATION_S;
      activeCrashReason = crashReason;
      isAirborne = false;
      posY = wave.height;
      vx *= 0.35;
      vz *= 0.35;
      vy = 0;
      grab = 'none';
      boardOff = createAttachedBoardOffState();
      jibeTimer = 0;
      popCharge = 0;
      sprayIntensity = 0.95;

      const speedMs = Math.hypot(vx, vz);
      const crashedBoard: BoardState = {
        position: { x: posX, y: posY, z: posZ },
        velocity: { x: vx, y: 0, z: vz },
        headingRad,
        pitchRad: 0,
        rollRad: 0,
        yawRate: 0,
        speedMs,
        speedKnots: speedMs * MS_TO_KNOTS,
        isAirborne: false,
        heightAboveWater: 0,
        waveSlopeRad: 0,
        edgeGrip: 0.1,
        sprayIntensity,
        carvingDir: 0,
        jibeTimer: 0,
        jibeTargetHeadingRad: headingRad,
      };
      const crashedRider = updateRiderKinematics(
        crashedBoard,
        {
          ...rider,
          posture,
          stance,
          grab,
          airPitchRad,
          airYawRad,
          airRollRad,
          airRollRateRadS: 0,
          airPitchRateRadS: 0,
          boardOff,
          crashTimer,
          crashReason: activeCrashReason,
          popCharge,
          landingCooldownS,
        },
        kite,
        input,
        safeDt,
      );
      return {
        board: crashedBoard,
        rider: crashedRider,
        crashedNow,
        crashReason,
        landedJumpHeightM: 0,
        completedJibe: false,
        landing,
      };
    }

    // Survived: sketchy landings scrub speed
    landedJumpHeightM = Math.max(0.5, (vy * vy) / (2 * GRAVITY));
    if (landing.grade === 'sketchy') {
      vx *= SKETCHY_LANDING_SPEED_KEEP;
      vz *= SKETCHY_LANDING_SPEED_KEEP;
    }
    isAirborne = false;
    posY = wave.height;
    vy = 0;
    airPitchRad = 0;
    airYawRad = 0;
    airRollRad = 0;
    airRollRateRadS = 0;
    airPitchRateRadS = 0;
    grab = 'none';
    boardOff = createAttachedBoardOffState();
    jibeTimer = 0;
    jibeTargetHeadingRad = headingRad;
    posture = 'riding';
    landingCooldownS = LANDING_COOLDOWN_S;
  }

  // Board horizontal basis
  const fwd: Vec3 = { x: Math.cos(headingRad), y: 0, z: Math.sin(headingRad) };
  const right: Vec3 = { x: -Math.sin(headingRad), y: 0, z: Math.cos(headingRad) };

  // Local wave slope along board heading (+ = climbing wave face / kicker, - = riding down face)
  const waveNormal = wave.normal;
  const waveSlopeRad = Math.atan2(-dot(waveNormal, fwd), Math.max(0.2, waveNormal.y));

  if (!isAirborne && heightAboveWater <= WATER_CONTACT_MARGIN_M) {
    // -----------------------------------------------------------------------
    // ON-WATER HYDRODYNAMICS, 360-DEG CARVING, 180-DEG JIBES & WAVE SURFING
    // -----------------------------------------------------------------------
    const upwindOnRight = dot(upwindDir, right);
    const upwindSign = upwindOnRight >= 0 ? 1 : -1;
    // Dynamic stance mirrors rider weight-shift cleanly after a 180-deg Wende
    stance = upwindOnRight >= 0 ? 'regular' : 'goofy';

    // Direct intuitive carving: Q (-1) carves CCW/left, E (+1) carves CW/right — unrestricted 360 deg!
    const manualEdge = clamp(input.edge, -1, 1);

    // 180-degree carving jibe trigger (X key)
    if (input.jibeTriggered) {
      jibeTimer = 1.35;
      jibeTargetHeadingRad = wrapAngle(headingRad + Math.PI);
    }

    // Manual Q/E cancels any active auto-jibe cleanly
    if (Math.abs(manualEdge) > 0.05 && jibeTimer > 0) {
      jibeTimer = 0;
    }

    const isJibing = jibeTimer > 0;
    const edgingIntoWind = manualEdge * upwindSign;
    const autoEdgeAssist =
      input.mode === 'simple' && Math.abs(manualEdge) < 0.08 && !isJibing ? 0.32 : 0;
    const effectiveUpwindEdge = clamp(edgingIntoWind + autoEdgeAssist, -1, 1);

    let targetYawRate = 0;
    if (Math.abs(manualEdge) > 0.05) {
      // Full 360-degree unrestricted carving (no wall trapping on one tack)
      targetYawRate = manualEdge * 1.65;
    } else if (isJibing) {
      // Smooth 180-degree carving jibe arc preferring downwind sweep
      let jibeDiff = wrapAngle(jibeTargetHeadingRad - headingRad);
      if (Math.abs(jibeDiff) > Math.PI - 0.35) {
        jibeDiff = -upwindSign * Math.abs(jibeDiff);
      }
      targetYawRate = clamp(jibeDiff * 3.4, -2.7, 2.7);
      jibeTimer = Math.max(0, jibeTimer - safeDt);
    } else if (input.mode === 'simple') {
      // Dual-tack upwind stabilization: smoothly holds slight-upwind course on BOTH tacks
      const cwDir: Vec3 = { x: -windDir.z, y: 0, z: windDir.x };
      const tackSign = dot(fwd, cwDir) >= 0 ? 1 : -1;
      const idealDir = normalize({
        x: tackSign * cwDir.x + 0.26 * upwindDir.x,
        y: 0,
        z: tackSign * cwDir.z + 0.26 * upwindDir.z,
      });
      const idealHeadingRad = Math.atan2(idealDir.z, idealDir.x);
      const headingErr = wrapAngle(idealHeadingRad - headingRad);
      targetYawRate = clamp(headingErr * 1.4, -0.85, 0.85);
    }

    const yawResponse = isJibing ? 10 : 7.5;
    yawRate = lerp(yawRate, targetYawRate, clamp(safeDt * yawResponse, 0, 1));
    headingRad = wrapAngle(headingRad + yawRate * safeDt);

    // Check 180-degree carving jibe completion
    if (isJibing) {
      const remainingDiff = Math.abs(wrapAngle(jibeTargetHeadingRad - headingRad));
      if (remainingDiff < 0.14 || (jibeTimer <= 0 && remainingDiff < 0.45)) {
        jibeTimer = 0;
        completedJibe = true;
      }
    }

    const targetCarvingDir = isJibing
      ? clamp(targetYawRate / 2.7, -1, 1)
      : Math.abs(manualEdge) > 0.05
        ? manualEdge
        : autoEdgeAssist * upwindSign;
    carvingDir = lerp(carvingDir, targetCarvingDir, clamp(safeDt * 8, 0, 1));

    // Recompute basis after yaw update
    const nextFwd: Vec3 = { x: Math.cos(headingRad), y: 0, z: Math.sin(headingRad) };
    const nextRight: Vec3 = { x: -Math.sin(headingRad), y: 0, z: Math.cos(headingRad) };

    // Relative water velocity (board velocity minus wave orbital velocity)
    const vRelX = vx - wave.velocity.x;
    const vRelZ = vz - wave.velocity.z;
    const vFwd = vRelX * nextFwd.x + vRelZ * nextFwd.z;
    const vLat = vRelX * nextRight.x + vRelZ * nextRight.z;

    // Pop charge accumulation while holding Space
    if (input.jumpHeld) {
      popCharge = clamp(popCharge + safeDt / POP_CHARGE_TIME_S, 0, 1);
    }

    // Rail edge & 4-fin engagement (boosted during power jibe and pop loading)
    const rawEdgeGrip =
      0.32 +
      0.48 * Math.max(0, effectiveUpwindEdge) -
      0.16 * Math.max(0, -effectiveUpwindEdge) +
      (input.jumpHeld ? 0.32 * (0.4 + 0.6 * popCharge) : 0) +
      (isJibing ? 0.32 : 0);
    edgeGrip = clamp(rawEdgeGrip, 0.15, 1.0);

    // Decompose horizontal kite pull into board forward and lateral components
    const fKiteFwd = kite.pullForce.x * nextFwd.x + kite.pullForce.z * nextFwd.z;
    const fKiteLat = kite.pullForce.x * nextRight.x + kite.pullForce.z * nextRight.z;

    // Hydrodynamic keel/rail lift redirects lateral kite tension into upwind/forward drive
    const keelDriveFactor = 0.34 * edgeGrip * smoothstep(0.4, 3.5, Math.max(0, vFwd));
    const fKeelDrive = Math.abs(fKiteLat) * keelDriveFactor;

    // Planing forward drag: 0.5 * rho_w * Cd * A * vFwd^2 + low-speed skin friction
    const cdArea = 0.0085 + 0.006 * edgeGrip;
    const fDragFwd = -0.5 * WATER_DENSITY * cdArea * vFwd * Math.abs(vFwd) - 14 * vFwd;

    // Lateral hydrodynamic rail + 4-fin resistance (strongly prevents downwind leeway)
    const latStiffness = 220 + 680 * edgeGrip * (0.6 + 0.28 * Math.abs(vFwd));
    const maxLatForce = (RIDER_MASS_KG * Math.abs(vLat)) / safeDt * 0.85 + Math.abs(fKiteLat);
    const fHydroLat = clamp(-vLat * latStiffness, -maxLatForce, maxLatForce);

    // Wave face surfing: project gravity along the wave surface slope
    const fWaveX = RIDER_MASS_KG * GRAVITY * waveNormal.y * waveNormal.x * 1.15;
    const fWaveZ = RIDER_MASS_KG * GRAVITY * waveNormal.y * waveNormal.z * 1.15;

    // Combine forces in world XZ
    const fTotalFwd = fKiteFwd + fKeelDrive + fDragFwd;
    const fTotalLat = fKiteLat + fHydroLat;

    const fx = fTotalFwd * nextFwd.x + fTotalLat * nextRight.x + fWaveX;
    const fz = fTotalFwd * nextFwd.z + fTotalLat * nextRight.z + fWaveZ;

    vx += (fx / RIDER_MASS_KG) * safeDt;
    vz += (fz / RIDER_MASS_KG) * safeDt;

    // Additional implicit lateral leeway damping when hard on edge for crisp carving
    const newVRelX = vx - wave.velocity.x;
    const newVRelZ = vz - wave.velocity.z;
    const newVFwd = newVRelX * nextFwd.x + newVRelZ * nextFwd.z;
    const newVLat = newVRelX * nextRight.x + newVRelZ * nextRight.z;
    const dampedVLat = newVLat * Math.exp(-(2.5 + 8.5 * edgeGrip) * safeDt);
    vx = wave.velocity.x + newVFwd * nextFwd.x + dampedVLat * nextRight.x;
    vz = wave.velocity.z + newVFwd * nextFwd.z + dampedVLat * nextRight.z;

    posX += vx * safeDt;
    posZ += vz * safeDt;
    posY = wave.height;
    vy = wave.velocity.y;

    // Shoreline soft boundary (prevent riding onto dry land; cliffs can crash)
    const minShoreZ = spot.shoreZ + SHORE_BUFFER_M;
    if (posZ < minShoreZ) {
      if (spot.id === 'rocky-coast' && vz < -4.5) {
        crashedNow = true;
        crashReason = 'Slammed into rocky cliffs';
        posture = 'crashing';
        crashTimer = CRASH_DURATION_S;
        activeCrashReason = crashReason;
        posZ = minShoreZ + 1.0;
        vx *= 0.3;
        vz = Math.abs(vz) * 0.25;
      } else {
        posZ = minShoreZ;
        vz = Math.max(vz, 2.6);
        // Smoothly steer heading offshore (+Z)
        const offshoreHeading = Math.PI * 0.5;
        const diff = wrapAngle(offshoreHeading - headingRad);
        headingRad = wrapAngle(headingRad + clamp(diff, -2.5 * safeDt, 2.5 * safeDt));
      }
    }

    // Soft alongshore bay boundary (keeps rider within coastal terrain & float precision zone)
    if (posX > MAX_COAST_X) {
      posX = MAX_COAST_X;
      vx = Math.min(vx, -2.0);
      const inwardDiff = wrapAngle(Math.PI - headingRad);
      headingRad = wrapAngle(headingRad + clamp(inwardDiff, -2.2 * safeDt, 2.2 * safeDt));
    } else if (posX < -MAX_COAST_X) {
      posX = -MAX_COAST_X;
      vx = Math.max(vx, 2.0);
      const inwardDiff = wrapAngle(0 - headingRad);
      headingRad = wrapAngle(headingRad + clamp(inwardDiff, -2.2 * safeDt, 2.2 * safeDt));
    }

    const speedMs = Math.hypot(vx, vz);

    // Nose-dive / pearl crash into steep oncoming wave face at high speed
    if (
      !crashedNow &&
      speedMs > 9.0 &&
      waveSlopeRad > 0.34 &&
      (pitchRad < -0.18 || edgingIntoWind < -0.75)
    ) {
      crashedNow = true;
      crashReason = 'Pearled nose into steep wave';
      posture = 'crashing';
      crashTimer = CRASH_DURATION_S;
      activeCrashReason = crashReason;
      vx *= 0.3;
      vz *= 0.3;
      vy = 0;
      jibeTimer = 0;
      popCharge = 0;
    }

    // Pop & Jump launch check (King-of-the-Air Big Air boost)
    if (!crashedNow) {
      const activePop = input.jumpTriggered || (!input.jumpHeld && popCharge > 0.15);
      const passiveKiteLift =
        !isJibing && landingCooldownS <= 0 && kite.pullForce.y > RIDER_MASS_KG * GRAVITY * 1.12;
      const steepKickerLaunch = !isJibing && waveSlopeRad > 0.24 && newVFwd > 8.0;

      if (activePop) {
        vy = Math.max(vy, computePopVelocity(popCharge, kite.pullForce.y, newVFwd, waveSlopeRad));
        posY = wave.height + 0.3;
        isAirborne = true;
        jibeTimer = 0;
        popCharge = 0;
        posture = 'airborne';
      } else if (passiveKiteLift) {
        const excessG = kite.pullForce.y / RIDER_MASS_KG - GRAVITY;
        vy = Math.max(
          vy,
          PASSIVE_LIFT_BASE_MS + clamp(Math.max(0, excessG) * 0.55, 0, POP_KITE_LIFT_CAP_MS),
        );
        posY = wave.height + 0.3;
        isAirborne = true;
        jibeTimer = 0;
        popCharge = 0;
        posture = 'airborne';
      } else if (steepKickerLaunch) {
        vy = Math.max(vy, Math.min(newVFwd * Math.sin(waveSlopeRad) * 1.15, POP_WAVE_KICK_CAP_MS + POP_BASE_MS));
        posY = wave.height + 0.3;
        isAirborne = true;
        jibeTimer = 0;
        popCharge = 0;
        posture = 'airborne';
      } else {
        if (!input.jumpHeld) {
          popCharge = 0;
        }
        // Visual pitch & heel roll on water (conforming to wave face normal)
        const waveLatSlopeRad = Math.atan2(dot(waveNormal, nextRight), Math.max(0.2, waveNormal.y));
        const targetPitch = clamp(waveSlopeRad * 0.75 + 0.03 + 0.015 * Math.min(speedMs, 12), -0.45, 0.55);
        const targetRoll = clamp(
          upwindSign * (0.12 + 0.48 * edgeGrip) + waveLatSlopeRad * 0.55,
          -0.68,
          0.68,
        );
        pitchRad = lerp(pitchRad, targetPitch, clamp(safeDt * 10, 0, 1));
        rollRad = lerp(rollRad, targetRoll, clamp(safeDt * 9, 0, 1));

        if (input.jumpHeld) {
          posture = 'loading';
        } else if (edgeGrip > 0.62 && speedMs > 3.5) {
          posture = 'edging';
        } else if (speedMs < 2.2) {
          posture = 'waterstart';
        } else {
          posture = 'riding';
        }
      }
    }

    sprayIntensity = isAirborne
      ? 0
      : crashedNow
        ? 0.95
        : clamp((speedMs / 13) * (0.28 + 0.72 * edgeGrip) + (isJibing ? 0.28 : 0), 0, 1);
  } else {
    // -----------------------------------------------------------------------
    // AIRBORNE PHYSICS (BIG AIR, MULTI-SPINS, SALTOS, BOARD-OFF & GRABS)
    // -----------------------------------------------------------------------
    isAirborne = true;
    edgeGrip = 0;
    sprayIntensity = 0;
    jibeTimer = 0;
    carvingDir = lerp(carvingDir, 0, clamp(safeDt * 4, 0, 1));
    yawRate = lerp(yawRate, 0, clamp(safeDt * 4, 0, 1));

    // Full 3D kite pull + gravity + aerodynamic drag (0.025 * |v| * v)
    const speed3D = Math.hypot(vx, vy, vz);
    const dragCoeff = 0.025 * speed3D;

    const ax = kite.pullForce.x / RIDER_MASS_KG - dragCoeff * vx;
    const kiteLiftAccel = Math.min(kite.pullForce.y / RIDER_MASS_KG, GRAVITY * AIR_KITE_LIFT_MAX_G);
    const ay = kiteLiftAccel - GRAVITY - dragCoeff * vy;
    const az = kite.pullForce.z / RIDER_MASS_KG - dragCoeff * vz;

    vx += ax * safeDt;
    vy += ay * safeDt;
    vz += az * safeDt;

    posX = clamp(posX + vx * safeDt, -MAX_COAST_X, MAX_COAST_X);
    posY += vy * safeDt;
    posZ = Math.max(spot.shoreZ + SHORE_BUFFER_M, posZ + vz * safeDt);

    // Airborne rotations (Shift + A/D spins, Shift + W/S saltos) with ramp-up and inertia
    const spinAxis = input.rollModifier ? input.steer : 0;
    const flipAxis = input.rollModifier ? input.pitchFlip : 0;
    const roll = stepAirRotation(airRollRad, airRollRateRadS, spinAxis, AIR_ROLL_MAX_RATE, safeDt);
    airRollRad = roll.angleRad;
    airRollRateRadS = roll.rateRadS;
    airYawRad += airRollRateRadS * AIR_YAW_PER_ROLL * safeDt;
    const flip = stepAirRotation(airPitchRad, airPitchRateRadS, flipAxis, AIR_PITCH_MAX_RATE, safeDt);
    airPitchRad = flip.angleRad;
    airPitchRateRadS = flip.rateRadS;

    // Detached Board-Off / Board-Throw & Catch (T / B key while airborne)
    const currentAirHeight = posY - wave.height;
    if (!boardOff.active && currentAirHeight > 1.0 && input.boardThrowTriggered) {
      boardOff = {
        active: true,
        phase: 'throwing',
        progress: 0,
        offset: { x: 0, y: 0, z: 0 },
        spinRad: { x: 0, y: 0, z: 0 },
        throwsCompleted: boardOff.throwsCompleted,
      };
    }

    if (boardOff.active) {
      const nextProgress = boardOff.progress + safeDt / 1.15;
      if (nextProgress >= 1.0) {
        boardOff = createAttachedBoardOffState(boardOff.throwsCompleted + 1);
      } else if (nextProgress < 0.22) {
        const u = clamp(nextProgress / 0.22, 0, 1);
        const ease = 1 - (1 - u) * (1 - u);
        boardOff = {
          active: true,
          phase: 'throwing',
          progress: nextProgress,
          offset: { x: 0.25 * ease, y: 0.55 * ease, z: -0.55 * ease },
          spinRad: { x: u * 0.6, y: u * 0.3, z: u * 0.3 },
          throwsCompleted: boardOff.throwsCompleted,
        };
      } else if (nextProgress < 0.78) {
        const t = clamp((nextProgress - 0.22) / 0.56, 0, 1);
        const arc = Math.sin(t * Math.PI);
        boardOff = {
          active: true,
          phase: 'airborne',
          progress: nextProgress,
          offset: {
            x: 0.35 * arc,
            y: 0.95 * arc + 0.35,
            z: -0.85 * arc - 0.35,
          },
          spinRad: {
            x: t * Math.PI * 4,
            y: t * Math.PI * 2,
            z: t * Math.PI * 2,
          },
          throwsCompleted: boardOff.throwsCompleted,
        };
      } else {
        const u = clamp((nextProgress - 0.78) / 0.22, 0, 1);
        const rem = 1 - u * u;
        boardOff = {
          active: true,
          phase: 'catching',
          progress: nextProgress,
          offset: { x: 0, y: 0.35 * rem, z: -0.35 * rem },
          spinRad: { x: 0, y: 0, z: 0 },
          throwsCompleted: boardOff.throwsCompleted,
        };
      }
    }

    // Mid-air grabs (only when board is attached)
    grab = boardOff.active ? 'none' : input.grab;
    posture = grab !== 'none' ? 'grabbing' : 'airborne';

    // Pitch follows flight path gently
    const horizSpeed = Math.hypot(vx, vz);
    const targetPitch = clamp(Math.atan2(vy, Math.max(3.5, horizSpeed)) * 0.45, -0.55, 0.55);
    pitchRad = lerp(pitchRad, targetPitch, clamp(safeDt * 5, 0, 1));
    rollRad = lerp(rollRad, clamp(input.steer * 0.35, -0.5, 0.5), clamp(safeDt * 5, 0, 1));
  }

  const finalSpeedMs = Math.hypot(vx, vz);
  const finalHeightAboveWater = Math.max(0, posY - wave.height);

  const nextBoard: BoardState = {
    position: { x: posX, y: posY, z: posZ },
    velocity: { x: vx, y: vy, z: vz },
    headingRad,
    pitchRad,
    rollRad,
    yawRate,
    speedMs: finalSpeedMs,
    speedKnots: finalSpeedMs * MS_TO_KNOTS,
    isAirborne,
    heightAboveWater: finalHeightAboveWater,
    waveSlopeRad,
    edgeGrip,
    sprayIntensity,
    carvingDir,
    jibeTimer,
    jibeTargetHeadingRad,
  };

  const nextRider = updateRiderKinematics(
    nextBoard,
    {
      ...rider,
      posture,
      stance,
      grab,
      airPitchRad,
      airYawRad,
      airRollRad,
      airRollRateRadS,
      airPitchRateRadS,
      boardOff,
      crashTimer,
      crashReason: activeCrashReason,
      popCharge,
      landingCooldownS,
    },
    kite,
    input,
    safeDt,
  );

  return {
    board: nextBoard,
    rider: nextRider,
    crashedNow,
    crashReason,
    landedJumpHeightM,
    completedJibe,
    landing,
  };
}
