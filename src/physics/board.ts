import type {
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
import { addScaled, clamp, dot, length, lerp, normalize, smoothstep, sub, wrapAngle } from './vec3';

/** Combined mass of rider, harness, wetsuit, and twin-tip board (kg) */
export const RIDER_MASS_KG = 78;

const WATER_DENSITY = 1025;
const MS_TO_KNOTS = 1.94384449;
const TWO_PI = Math.PI * 2;
const WATER_CONTACT_MARGIN_M = 0.25;
const SHORE_BUFFER_M = 3.5;
const POP_CHARGE_TIME_S = 0.45;
const CRASH_DURATION_S = 2.2;

export interface StepBoardResult {
  board: BoardState;
  rider: RiderState;
  crashedNow: boolean;
  crashReason: string;
  landedJumpHeightM: number;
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
    crashTimer: 0,
    crashReason: '',
    popCharge: 0,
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
  const safeDt = clamp(dt, 0, 0.05);
  if (safeDt <= 1e-6) {
    return {
      board,
      rider,
      crashedNow: false,
      crashReason: '',
      landedJumpHeightM: 0,
    };
  }

  let crashedNow = false;
  let crashReason = '';
  let landedJumpHeightM = 0;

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
    };
  }

  // Handle active wipeout / crash state
  if (rider.posture === 'crashing') {
    const nextTimer = Math.max(0, rider.crashTimer - safeDt);
    const damp = Math.exp(-3.5 * safeDt);
    const vx = board.velocity.x * damp;
    const vz = board.velocity.z * damp;
    const nextX = board.position.x + vx * safeDt;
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

  let posture: RiderPosture = rider.posture;
  let grab = rider.grab;
  let airPitchRad = rider.airPitchRad;
  let airYawRad = rider.airYawRad;
  let airRollRad = rider.airRollRad;
  let popCharge = rider.popCharge;
  let crashTimer = rider.crashTimer;
  let activeCrashReason = rider.crashReason;

  const heightAboveWater = posY - wave.height;

  // Check landing transition from airborne to water
  if (isAirborne && heightAboveWater <= 0.18 && vy <= 0.5) {
    const rollErr = Math.abs(wrapAngle(airRollRad));
    const pitchErr = Math.abs(wrapAngle(airPitchRad));
    const steepNoseDown = pitchRad < -0.65 && vy < -3.5;

    if (rollErr > 0.85 || pitchErr > 0.85 || steepNoseDown) {
      crashedNow = true;
      if (rollErr > 0.85) {
        crashReason = 'Landed inverted mid-roll';
      } else if (pitchErr > 0.85) {
        crashReason = 'Over-rotated jump landing';
      } else {
        crashReason = 'Nose-dived on landing';
      }
      posture = 'crashing';
      crashTimer = CRASH_DURATION_S;
      activeCrashReason = crashReason;
      isAirborne = false;
      posY = wave.height;
      vx *= 0.35;
      vz *= 0.35;
      vy = 0;
      grab = 'none';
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
      };
      const crashedRider = updateRiderKinematics(
        crashedBoard,
        {
          ...rider,
          posture,
          grab,
          airPitchRad,
          airYawRad,
          airRollRad,
          crashTimer,
          crashReason: activeCrashReason,
          popCharge,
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
      };
    }

    // Clean landing!
    landedJumpHeightM = Math.max(0.5, (vy * vy) / (2 * GRAVITY));
    isAirborne = false;
    posY = wave.height;
    vy = 0;
    airPitchRad = 0;
    airYawRad = 0;
    airRollRad = 0;
    grab = 'none';
    posture = 'riding';
  }

  // Board horizontal basis
  const fwd: Vec3 = { x: Math.cos(headingRad), y: 0, z: Math.sin(headingRad) };
  const right: Vec3 = { x: -Math.sin(headingRad), y: 0, z: Math.cos(headingRad) };

  // Local wave slope along board heading (+ = climbing wave face / kicker, - = riding down face)
  const waveNormal = wave.normal;
  const waveSlopeRad = Math.atan2(-dot(waveNormal, fwd), Math.max(0.2, waveNormal.y));

  if (!isAirborne && heightAboveWater <= WATER_CONTACT_MARGIN_M) {
    // -----------------------------------------------------------------------
    // ON-WATER HYDRODYNAMICS & WAVE SURFING
    // -----------------------------------------------------------------------
    const upwindOnRight = dot(upwindDir, right);
    const upwindSign = upwindOnRight >= 0 ? 1 : -1;

    // Auto-carve assist in 'simple' mode gently holds an upwind edge so beginners track upwind
    const manualEdge = clamp(input.edge, -1, 1);
    const autoEdgeAssist = input.mode === 'simple' && Math.abs(manualEdge) < 0.08 ? 0.32 : 0;
    const effectiveEdge = clamp(manualEdge + autoEdgeAssist, -1, 1);
    carvingDir = lerp(carvingDir, effectiveEdge, clamp(safeDt * 8, 0, 1));

    // Yaw control: carving upwind turns heading toward upwindDir (clamped to realistic tack angle)
    const upwindAlign = dot(fwd, upwindDir); // 1 = dead upwind, 0 = crosswind, -1 = dead downwind
    let targetYawRate = 0;
    if (Math.abs(manualEdge) > 0.05) {
      // Prevent turning past realistic twin-tip close-hauled limit (~28 deg upwind of beam reach)
      const upwindTurnScale = manualEdge > 0 ? smoothstep(0.48, 0.22, upwindAlign) : 1.0;
      targetYawRate = manualEdge * upwindSign * 1.45 * upwindTurnScale;
    } else if (input.mode === 'simple') {
      // Gentle heading stabilization toward slight upwind tack (~14 deg upwind of crosswind)
      const desiredAlign = 0.24;
      const alignErr = desiredAlign - upwindAlign;
      targetYawRate = clamp(alignErr * 1.1, -0.65, 0.65) * upwindSign;
    }

    yawRate = lerp(yawRate, targetYawRate, clamp(safeDt * 7, 0, 1));
    headingRad = wrapAngle(headingRad + yawRate * safeDt);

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

    // Rail edge & 4-fin engagement
    const rawEdgeGrip =
      0.32 +
      0.48 * Math.max(0, effectiveEdge) -
      0.16 * Math.max(0, -effectiveEdge) +
      (input.jumpHeld ? 0.32 * (0.4 + 0.6 * popCharge) : 0);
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

    const speedMs = Math.hypot(vx, vz);

    // Nose-dive / pearl crash into steep oncoming wave face at high speed
    if (
      !crashedNow &&
      speedMs > 9.0 &&
      waveSlopeRad > 0.34 &&
      (pitchRad < -0.18 || manualEdge < -0.75)
    ) {
      crashedNow = true;
      crashReason = 'Pearled nose into steep wave';
      posture = 'crashing';
      crashTimer = CRASH_DURATION_S;
      activeCrashReason = crashReason;
      vx *= 0.3;
      vz *= 0.3;
      vy = 0;
      popCharge = 0;
    }

    // Pop & Jump launch check
    if (!crashedNow) {
      const activePop = input.jumpTriggered || (!input.jumpHeld && popCharge > 0.15);
      const passiveKiteLift = kite.pullForce.y > RIDER_MASS_KG * GRAVITY * 1.12;
      const steepKickerLaunch = waveSlopeRad > 0.24 && newVFwd > 8.0;

      if (activePop) {
        const popImpulse = 2.5 + popCharge * 3.8;
        const kiteLiftBoost = Math.max(0, kite.pullForce.y / RIDER_MASS_KG) * 0.45;
        const waveRampBoost =
          waveSlopeRad > 0.08 ? Math.max(0, newVFwd) * Math.sin(waveSlopeRad) * 1.15 : 0;
        vy = Math.max(vy, popImpulse + kiteLiftBoost + waveRampBoost);
        posY = wave.height + 0.3;
        isAirborne = true;
        popCharge = 0;
        posture = 'airborne';
      } else if (passiveKiteLift) {
        const excessG = kite.pullForce.y / RIDER_MASS_KG - GRAVITY;
        vy = Math.max(vy, 2.4 + Math.max(0, excessG) * 0.55);
        posY = wave.height + 0.3;
        isAirborne = true;
        popCharge = 0;
        posture = 'airborne';
      } else if (steepKickerLaunch) {
        vy = Math.max(vy, newVFwd * Math.sin(waveSlopeRad) * 1.15);
        posY = wave.height + 0.3;
        isAirborne = true;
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
        : clamp((speedMs / 13) * (0.28 + 0.72 * edgeGrip), 0, 1);
  } else {
    // -----------------------------------------------------------------------
    // AIRBORNE PHYSICS (BIG AIR, HANGTIME, MEGALOOPS, ROLLS & GRABS)
    // -----------------------------------------------------------------------
    isAirborne = true;
    edgeGrip = 0;
    sprayIntensity = 0;
    carvingDir = lerp(carvingDir, 0, clamp(safeDt * 4, 0, 1));
    yawRate = lerp(yawRate, 0, clamp(safeDt * 4, 0, 1));

    // Full 3D kite pull + gravity + aerodynamic drag (0.025 * |v| * v)
    const speed3D = Math.hypot(vx, vy, vz);
    const dragCoeff = 0.025 * speed3D;

    const ax = kite.pullForce.x / RIDER_MASS_KG - dragCoeff * vx;
    const ay = kite.pullForce.y / RIDER_MASS_KG - GRAVITY - dragCoeff * vy;
    const az = kite.pullForce.z / RIDER_MASS_KG - dragCoeff * vz;

    vx += ax * safeDt;
    vy += ay * safeDt;
    vz += az * safeDt;

    posX += vx * safeDt;
    posY += vy * safeDt;
    posZ = Math.max(spot.shoreZ + SHORE_BUFFER_M, posZ + vz * safeDt);

    // Airborne rotations (Front/Back Roll when Shift + Steer held)
    if (input.rollModifier && Math.abs(input.steer) > 0.08) {
      airRollRad += input.steer * 4.8 * safeDt;
      airYawRad += input.steer * 3.6 * safeDt;
    } else {
      // Gently untwist toward nearest full 2*PI revolution so completed rolls land cleanly
      const nearestRoll = Math.round(airRollRad / TWO_PI) * TWO_PI;
      const nearestPitch = Math.round(airPitchRad / TWO_PI) * TWO_PI;
      airRollRad = lerp(airRollRad, nearestRoll, clamp(safeDt * 2.8, 0, 1));
      airPitchRad = lerp(airPitchRad, nearestPitch, clamp(safeDt * 2.8, 0, 1));
    }

    // Mid-air grabs
    grab = input.grab;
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
  };

  const nextRider = updateRiderKinematics(
    nextBoard,
    {
      ...rider,
      posture,
      grab,
      airPitchRad,
      airYawRad,
      airRollRad,
      crashTimer,
      crashReason: activeCrashReason,
      popCharge,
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
  };
}
