import type { KiteModelSpec, KiteState, Vec3 } from '../types';
import { CORE_XR_10M } from './kiteSpec';
import {
  add,
  addScaled,
  clamp,
  cross,
  dot,
  length,
  lerp,
  normalize,
  rotateAroundAxis,
  scale,
  smoothstep,
  sub,
  v3,
  wrapAngle,
} from './vec3';

/** Standard sea-level air density in kg/m³ */
export const AIR_DENSITY = 1.225;

const GRAVITY = 9.81;
const WORLD_UP: Vec3 = { x: 0, y: 1, z: 0 };
const ZERO_LIFT_AOA_RAD = -0.04;
const OSWALD_EFFICIENCY = 0.72;
const LINE_BRIDLE_CD = 0.06;
const WATER_CRASH_CLEARANCE_M = 0.6;
const SUBSTEPS = 4;
/** Apparent-wind speed at which aero force saturates (soft cap), m/s */
const AERO_SPEED_SOFT_CAP_MS = 26;
/** Below this apparent-wind speed the aero force is untouched, m/s */
const AERO_SPEED_KNEE_MS = 18;
/** Hard safety ceiling on line tension (rider would be unhooked / kite depowered), N */
const MAX_LINE_TENSION_N = 5000;

interface WindWindowFrame {
  dw: Vec3;
  cw: Vec3;
}

function computeWindWindowFrame(windVel: Vec3): WindWindowFrame {
  const horizSpeed = Math.hypot(windVel.x, windVel.z);
  const dw: Vec3 =
    horizSpeed > 1e-4
      ? { x: windVel.x / horizSpeed, y: 0, z: windVel.z / horizSpeed }
      : { x: 1, y: 0, z: 0 };
  const cw: Vec3 = { x: -dw.z, y: 0, z: dw.x };
  return { dw, cw };
}

function sphericalBasis(
  azimuthRad: number,
  elevationRad: number,
  frame: WindWindowFrame,
): { radial: Vec3; eElev: Vec3; eAz: Vec3 } {
  const cosEl = Math.cos(elevationRad);
  const sinEl = Math.sin(elevationRad);
  const cosAz = Math.cos(azimuthRad);
  const sinAz = Math.sin(azimuthRad);

  const radial: Vec3 = {
    x: cosEl * (cosAz * frame.dw.x + sinAz * frame.cw.x),
    y: sinEl,
    z: cosEl * (cosAz * frame.dw.z + sinAz * frame.cw.z),
  };

  const eElev: Vec3 = {
    x: -sinEl * (cosAz * frame.dw.x + sinAz * frame.cw.x),
    y: cosEl,
    z: -sinEl * (cosAz * frame.dw.z + sinAz * frame.cw.z),
  };

  const eAz: Vec3 = {
    x: -sinAz * frame.dw.x + cosAz * frame.cw.x,
    y: 0,
    z: -sinAz * frame.dw.z + cosAz * frame.cw.z,
  };

  return { radial, eElev, eAz };
}

function orientationFromSpherical(
  azimuthRad: number,
  elevationRad: number,
  rollRad: number,
  frame: WindWindowFrame,
): { radial: Vec3; forward: Vec3; up: Vec3; right: Vec3 } {
  const { radial, eElev, eAz } = sphericalBasis(azimuthRad, elevationRad, frame);
  const cosR = Math.cos(rollRad);
  const sinR = Math.sin(rollRad);

  const forward = normalize(add(scale(eElev, cosR), scale(eAz, sinR)));
  const up = normalize(radial);
  const right = normalize(cross(up, forward));

  return { radial: up, forward, up, right };
}

function extractSphericalAngles(
  radial: Vec3,
  frame: WindWindowFrame,
  fallbackAzimuth: number,
): { azimuthRad: number; elevationRad: number } {
  const radialUp = clamp(radial.y, -1, 1);
  const elevationRad = Math.asin(radialUp);
  const radialDw = dot(radial, frame.dw);
  const radialCw = dot(radial, frame.cw);
  const horizLen = Math.hypot(radialDw, radialCw);
  const azimuthRad =
    horizLen > 1e-3 ? Math.atan2(radialCw, radialDw) : fallbackAzimuth;
  return { azimuthRad, elevationRad };
}

/**
 * Thin-cambered LEI kite airfoil polar model.
 * Linear lift curve up to stallAoaRad with smooth post-stall drop-off (backstall),
 * plus parasitic, induced, and stall drag components.
 */
export function computeAirfoilPolars(
  aoaRad: number,
  spec: KiteModelSpec,
): { cl: number; cd: number } {
  const effectiveAlpha = aoaRad - ZERO_LIFT_AOA_RAD;
  const effectiveStall = Math.max(spec.stallAoaRad - ZERO_LIFT_AOA_RAD, 0.05);
  const clSlope = spec.maxCl / effectiveStall;

  let cl: number;
  let stallCd = 0;

  if (aoaRad <= spec.stallAoaRad) {
    cl = clamp(clSlope * effectiveAlpha, -0.6, spec.maxCl);
  } else {
    const excess = aoaRad - spec.stallAoaRad;
    // Smooth post-stall lift drop-off so over-sheeting causes realistic backstall
    const dropFraction = 0.45 * (1 - Math.exp(-excess * 5.5));
    cl = spec.maxCl * (1 - dropFraction);
    stallCd = 1.45 * excess * excess + 0.4 * excess;
  }

  const aspectRatio = (spec.spanM * spec.spanM) / Math.max(spec.areaM2, 0.1);
  const inducedCd = (cl * cl) / (Math.PI * aspectRatio * OSWALD_EFFICIENCY);
  const profileCd = 0.05 * aoaRad * aoaRad;
  const cd = spec.baseCd + inducedCd + profileCd + stallCd;

  return { cl, cd };
}

/**
 * Creates an initial kite state cleanly parked at ~11 o'clock
 * (azimuth -0.35 rad, elevation 1.05 rad) at full line length downwind of the harness.
 */
export function createInitialKiteState(
  harnessPos: Vec3,
  windDirectionRad: number,
  spec: KiteModelSpec = CORE_XR_10M,
): KiteState {
  const azimuthRad = -0.35;
  const elevationRad = 1.05;
  const rollRad = 0;

  const dw: Vec3 = {
    x: Math.cos(windDirectionRad),
    y: 0,
    z: Math.sin(windDirectionRad),
  };
  const cw: Vec3 = { x: -dw.z, y: 0, z: dw.x };
  const frame: WindWindowFrame = { dw, cw };

  const { radial, forward, up, right } = orientationFromSpherical(
    azimuthRad,
    elevationRad,
    rollRad,
    frame,
  );
  const position = addScaled(harnessPos, radial, spec.lineLengthM);
  const initialAoa = lerp(spec.minAoaRad, spec.maxAoaRad, 0.45);
  const initialTension = 320;

  return {
    position,
    velocity: v3(0, 0, 0),
    forward,
    up,
    right,
    azimuthRad,
    elevationRad,
    rollRad,
    aoaRad: initialAoa,
    lineTensionN: initialTension,
    powerFactor: clamp(initialTension / 2400, 0, 1),
    turnRateRadS: 0,
    loopProgressRad: 0,
    isLooping: false,
    isCrashed: false,
    crashTimer: 0,
    canopyBillow: clamp(initialTension / 1600, 0.08, 1),
    pullForce: scale(radial, initialTension),
  };
}

/**
 * Advances the LEI kite aerodynamic simulation by dt seconds.
 */
export function stepKite(
  state: KiteState,
  harnessPos: Vec3,
  harnessVel: Vec3,
  windVelAtKite: Vec3,
  steerInput: number,
  sheetInput: number,
  relaunchTriggered: boolean,
  waterHeightAtKite: number,
  dt: number,
  spec: KiteModelSpec = CORE_XR_10M,
): KiteState {
  if (!Number.isFinite(dt) || dt <= 1e-6) {
    return { ...state };
  }
  const safeDt = clamp(dt, 0, 0.05);

  const steer = clamp(steerInput, -1, 1);
  const sheet = clamp(sheetInput, 0, 1);
  const frame = computeWindWindowFrame(windVelAtKite);

  // Handle crashed state & water relaunch
  if (state.isCrashed) {
    const nextCrashTimer = state.crashTimer + safeDt;
    const steerRelaunch = Math.abs(steer) > 0.5 && nextCrashTimer > 1.2;

    if (relaunchTriggered || steerRelaunch) {
      const side =
        Math.abs(steer) > 0.1
          ? Math.sign(steer)
          : state.azimuthRad >= 0
            ? 1
            : -1;
      const relaunchAz = side * 1.1;
      const relaunchElev = 0.55;
      const relaunchRoll = 0;

      const basis = orientationFromSpherical(
        relaunchAz,
        relaunchElev,
        relaunchRoll,
        frame,
      );
      const pos = addScaled(harnessPos, basis.radial, spec.lineLengthM);
      const climbVel = add(harnessVel, scale(basis.forward, 4.5));
      const aoaRad = lerp(spec.minAoaRad, spec.maxAoaRad, sheet);
      const tensionN = 260;

      return {
        position: pos,
        velocity: climbVel,
        forward: basis.forward,
        up: basis.up,
        right: basis.right,
        azimuthRad: relaunchAz,
        elevationRad: relaunchElev,
        rollRad: relaunchRoll,
        aoaRad,
        lineTensionN: tensionN,
        powerFactor: clamp(tensionN / 2400, 0, 1),
        turnRateRadS: 0,
        loopProgressRad: 0,
        isLooping: false,
        isCrashed: false,
        crashTimer: 0,
        canopyBillow: clamp(tensionN / 1600, 0.1, 1),
        pullForce: scale(basis.radial, tensionN),
      };
    }

    // Sitting on the water surface, damped and drifting gently downwind
    const surfaceY = waterHeightAtKite + 0.35;
    const dampedVel = scale(state.velocity, Math.exp(-6.0 * safeDt));
    const driftedPos = addScaled(state.position, dampedVel, safeDt);
    const rel = sub(
      { x: driftedPos.x, y: surfaceY, z: driftedPos.z },
      harnessPos,
    );
    const horizRel = v3(rel.x, 0, rel.z);
    const horizDist = length(horizRel);
    const dy = surfaceY - harnessPos.y;
    const targetHorizRadius = Math.sqrt(
      Math.max(spec.lineLengthM * spec.lineLengthM - dy * dy, 1.0),
    );
    const horizDir = horizDist > 1e-4 ? scale(horizRel, 1 / horizDist) : frame.dw;
    const pos: Vec3 = {
      x: harnessPos.x + horizDir.x * targetHorizRadius,
      y: surfaceY,
      z: harnessPos.z + horizDir.z * targetHorizRadius,
    };

    const radial = normalize(sub(pos, harnessPos));
    const angles = extractSphericalAngles(radial, frame, state.azimuthRad);
    const basis = orientationFromSpherical(
      angles.azimuthRad,
      angles.elevationRad,
      state.rollRad,
      frame,
    );
    const windSpeed = length(windVelAtKite);
    const waterDragTension = clamp(0.5 * AIR_DENSITY * windSpeed * windSpeed * 1.4, 20, 180);

    return {
      position: pos,
      velocity: { x: dampedVel.x, y: 0, z: dampedVel.z },
      forward: basis.forward,
      up: basis.up,
      right: basis.right,
      azimuthRad: angles.azimuthRad,
      elevationRad: angles.elevationRad,
      rollRad: state.rollRad,
      aoaRad: spec.minAoaRad,
      lineTensionN: waterDragTension,
      powerFactor: clamp(waterDragTension / 2400, 0, 1),
      turnRateRadS: 0,
      loopProgressRad: 0,
      isLooping: false,
      isCrashed: true,
      crashTimer: nextCrashTimer,
      canopyBillow: 0.12,
      pullForce: scale(radial, waterDragTension),
    };
  }

  // Effective aerodynamic mass includes entrained air volume for stable integration
  const effectiveMassKg =
    spec.massKg + 0.85 * AIR_DENSITY * spec.areaM2 * spec.chordM;

  let pos = { ...state.position };
  let vel = { ...state.velocity };
  let rollRad = state.rollRad;
  let turnRateRadS = state.turnRateRadS;
  let loopProgressRad = state.loopProgressRad;
  let azimuthRad = state.azimuthRad;
  let elevationRad = state.elevationRad;

  let aoaRad = state.aoaRad;
  let lineTensionN = state.lineTensionN;
  let isLooping = false;
  let radial = normalize(sub(pos, harnessPos));
  let forward = state.forward;
  let up = state.up;
  let right = state.right;

  // Ensure initial forward is unit-length and tangent to the tether sphere
  const initFwdProj = sub(forward, scale(radial, dot(forward, radial)));
  if (length(initFwdProj) > 1e-4) {
    forward = normalize(initFwdProj);
  } else {
    const initAngles = extractSphericalAngles(radial, frame, azimuthRad);
    forward = orientationFromSpherical(
      initAngles.azimuthRad,
      initAngles.elevationRad,
      rollRad,
      frame,
    ).forward;
  }

  const subDt = safeDt / SUBSTEPS;

  for (let step = 0; step < SUBSTEPS; step++) {
    const relFromHarness = sub(pos, harnessPos);
    const dist = length(relFromHarness);
    radial = dist > 1e-4 ? scale(relFromHarness, 1 / dist) : radial;

    const angles = extractSphericalAngles(radial, frame, azimuthRad);
    azimuthRad = angles.azimuthRad;
    elevationRad = angles.elevationRad;

    const { eElev, eAz } = sphericalBasis(azimuthRad, elevationRad, frame);

    // Parallel-transport forward onto the tangent plane of radial (singularity-free at zenith)
    const fwdTan = sub(forward, scale(radial, dot(forward, radial)));
    forward = length(fwdTan) > 1e-4 ? normalize(fwdTan) : eElev;
    up = radial;
    right = normalize(cross(up, forward));

    // Apparent wind at the kite
    const vApp = sub(windVelAtKite, vel);
    const vAppMag = length(vApp);
    const vAppDir = vAppMag > 1e-4 ? scale(vApp, 1 / vAppMag) : frame.dw;

    // Steering dynamics: rotate forward smoothly around radial axis
    const windAuthority = clamp(vAppMag / 9.5, 0.4, 1.85);
    const sheetAuthority = lerp(0.75, 1.18, sheet);
    const targetTurnRate = steer * spec.turnRateRadS * windAuthority * sheetAuthority;
    turnRateRadS = lerp(turnRateRadS, targetTurnRate, clamp(subDt * 14, 0, 1));

    // Gentle natural zenith stability when bar is neutral, fading out near zenith pole
    const currentRoll = Math.atan2(dot(forward, eAz), dot(forward, eElev));
    const autoStabilize =
      (1 - smoothstep(0.05, 0.25, Math.abs(steer))) *
      smoothstep(0.55, 1.05, elevationRad) *
      (1 - smoothstep(1.32, 1.46, elevationRad));
    const deltaRoll = turnRateRadS * subDt - currentRoll * autoStabilize * 0.45 * subDt;

    forward = normalize(rotateAroundAxis(forward, radial, deltaRoll));
    right = normalize(cross(radial, forward));
    rollRad = wrapAngle(Math.atan2(dot(forward, eAz), dot(forward, eElev)));

    // Track kite loop progress when steering hard
    if (Math.abs(steer) > 0.72) {
      loopProgressRad += Math.abs(turnRateRadS) * subDt;
      const inPowerZone = elevationRad < 1.15 && Math.abs(azimuthRad) < 1.1;
      isLooping = inPowerZone || loopProgressRad > 1.8;
    } else {
      loopProgressRad = Math.max(0, loopProgressRad - subDt * 3.0);
      isLooping = false;
    }

    // Angle of attack and airfoil polars
    const baseAoa = lerp(spec.minAoaRad, spec.maxAoaRad, sheet);
    const dynamicAoaPerturb = clamp(Math.abs(turnRateRadS) * 0.012, 0, 0.045);
    aoaRad = baseAoa + dynamicAoaPerturb;

    const { cl, cd } = computeAirfoilPolars(aoaRad, spec);
    // LEI canopies depower/deform under load, so aero force saturates instead of growing with
    // v^2 forever (a sheeted kite diving at 3x wind speed would otherwise pull >10 kN).
    const vAeroEff =
      vAppMag <= AERO_SPEED_KNEE_MS
        ? vAppMag
        : AERO_SPEED_KNEE_MS +
          (AERO_SPEED_SOFT_CAP_MS - AERO_SPEED_KNEE_MS) *
            Math.tanh((vAppMag - AERO_SPEED_KNEE_MS) / (AERO_SPEED_SOFT_CAP_MS - AERO_SPEED_KNEE_MS));
    const dynamicPressure = 0.5 * AIR_DENSITY * vAeroEff * vAeroEff;
    const liftN = dynamicPressure * spec.areaM2 * cl;
    const dragN = dynamicPressure * spec.areaM2 * (cd + LINE_BRIDLE_CD);

    // Lift acts perpendicular to apparent wind and canopy span (outward + forward)
    const rawLiftDir = cross(right, vAppDir);
    const rawLiftLen = length(rawLiftDir);
    let liftDir = rawLiftLen > 1e-4 ? scale(rawLiftDir, 1 / rawLiftLen) : radial;
    // Prevent discontinuous 180-deg flip: if canopy sees reverse flow, clamp radial component >= 0
    const liftRadComp = dot(liftDir, radial);
    if (liftRadComp < 0) {
      const liftTanOnly = sub(liftDir, scale(radial, liftRadComp));
      liftDir = length(liftTanOnly) > 1e-4 ? normalize(liftTanOnly) : radial;
    }

    // Reverse flow (kite sliding trailing-edge first, e.g. during a hard loop with a slack
    // line): a real canopy collapses/luffs instead of generating lift. Without this the lift
    // vector points along the motion, so lift ~ v^2 accelerates the kite and diverges.
    const reverseFlow = dot(vAppDir, forward);
    const liftGate = 1 - smoothstep(0.05, 0.45, reverseFlow);
    const reverseDragBoost = 1 + 1.5 * (1 - liftGate);
    const liftForce = scale(liftDir, liftN * liftGate);
    const dragForce = scale(vAppDir, dragN * reverseDragBoost);
    const gravityForce = scale(WORLD_UP, -spec.massKg * GRAVITY);
    const aeroForce = add(liftForce, dragForce);
    const totalForce = add(aeroForce, gravityForce);

    // Split force into radial (tether tension) and tangential (window travel)
    const radialForceMag = dot(totalForce, radial);
    let tangentialForce = sub(totalForce, scale(radial, radialForceMag));

    // Wingtip / keel directional stability: damp side-slip along right axis
    const relVel = sub(vel, harnessVel);
    const vRad = dot(relVel, radial);
    const vTan = sub(relVel, scale(radial, vRad));
    const vForward = dot(vTan, forward);
    const vSide = dot(vTan, right);

    const sideDampForce = scale(right, -vSide * effectiveMassKg * 9.5);
    const forwardDragDamp = scale(forward, -vForward * Math.abs(vForward) * 0.14);
    tangentialForce = add(tangentialForce, add(sideDampForce, forwardDragDamp));

    // Integrate velocity and position on the tether sphere
    vel = addScaled(vel, tangentialForce, subDt / effectiveMassKg);
    pos = addScaled(pos, vel, subDt);

    // Project onto hemisphere of radius L around harnessPos
    let nextRel = sub(pos, harnessPos);
    const nextDist = length(nextRel);
    let nextRadial = nextDist > 1e-4 ? scale(nextRel, 1 / nextDist) : radial;

    // Prevent kite from overshooting upwind past the wind window edge
    const radialDw = dot(nextRadial, frame.dw);
    if (radialDw < 0.04) {
      nextRadial = normalize(addScaled(nextRadial, frame.dw, 0.04 - radialDw));
    }
    // Cap slightly below exact 90° zenith pole to keep spherical telemetry well-conditioned
    if (nextRadial.y > 0.996) {
      const horiz = v3(nextRadial.x, 0, nextRadial.z);
      const hLen = length(horiz);
      const hDir = hLen > 1e-4 ? scale(horiz, 1 / hLen) : frame.dw;
      nextRadial = normalize(add(scale(hDir, 0.09), scale(WORLD_UP, 0.996)));
    }

    pos = addScaled(harnessPos, nextRadial, spec.lineLengthM);

    // Parallel-transport forward to nextRadial tangent plane
    const nextFwdTan = sub(forward, scale(nextRadial, dot(forward, nextRadial)));
    if (length(nextFwdTan) > 1e-4) {
      forward = normalize(nextFwdTan);
    }

    // Keep kite velocity tangent to the tether sphere (plus harness motion)
    const postRelVel = sub(vel, harnessVel);
    const postVRad = dot(postRelVel, nextRadial);
    vel = sub(vel, scale(nextRadial, postVRad));

    // Recompute centripetal + aerodynamic tether tension (no artificial loop multiplier)
    const postTanVel = sub(vel, harnessVel);
    const tanSpeedSq = dot(postTanVel, postTanVel);
    const centripetalN = (spec.massKg * tanSpeedSq) / spec.lineLengthM;
    lineTensionN = clamp(radialForceMag + centripetalN, 0, MAX_LINE_TENSION_N);
    radial = nextRadial;
  }

  // Final spherical angles and orthonormal basis (preserving parallel-transported forward)
  const finalAngles = extractSphericalAngles(radial, frame, azimuthRad);
  azimuthRad = finalAngles.azimuthRad;
  elevationRad = finalAngles.elevationRad;

  const finalSpherical = sphericalBasis(azimuthRad, elevationRad, frame);
  const finalFwdTan = sub(forward, scale(radial, dot(forward, radial)));
  forward = length(finalFwdTan) > 1e-4 ? normalize(finalFwdTan) : finalSpherical.eElev;
  up = normalize(radial);
  right = normalize(cross(up, forward));
  rollRad = wrapAngle(
    Math.atan2(dot(forward, finalSpherical.eAz), dot(forward, finalSpherical.eElev)),
  );

  // Check for water impact
  const isCrashed = pos.y <= waterHeightAtKite + WATER_CRASH_CLEARANCE_M;
  if (isCrashed) {
    pos = { ...pos, y: Math.max(pos.y, waterHeightAtKite + 0.35) };
    vel = scale(vel, 0.25);
    lineTensionN = Math.min(lineTensionN, 180);
    isLooping = false;
    loopProgressRad = 0;
  }

  const powerFactor = clamp(lineTensionN / 2400, 0, 1);
  const canopyBillow = isCrashed
    ? 0.12
    : clamp(lineTensionN / 1600, 0.08, 1);
  const pullForce = scale(radial, lineTensionN);

  return {
    position: pos,
    velocity: vel,
    forward,
    up,
    right,
    azimuthRad,
    elevationRad,
    rollRad,
    aoaRad,
    lineTensionN,
    powerFactor,
    turnRateRadS: isCrashed ? 0 : turnRateRadS,
    loopProgressRad,
    isLooping,
    isCrashed,
    crashTimer: isCrashed ? safeDt : 0,
    canopyBillow,
    pullForce,
  };
}
