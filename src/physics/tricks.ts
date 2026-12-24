import type {
  BoardLanding,
  BoardState,
  GrabType,
  KiteState,
  RiderState,
  TrickCallout,
  TrickType,
} from '../types';

export interface TrickTrackingState {
  wasAirborne: boolean;
  peakHeightM: number;
  maxRollRad: number;
  maxYawRad: number;
  maxPitchRad: number;
  pitchSign: number;
  didKiteLoop: boolean;
  grabsUsed: Set<GrabType>;
  boardThrows: number;
  jibeCooldown: number;
  rollSign?: number;
  /** Seconds spent airborne in the current jump */
  airtimeS?: number;
}

export interface TrickEvaluationResult {
  activeTrick: TrickCallout | null;
  completedTrick: TrickCallout | null;
  /** Trick that was in the air when the landing crashed (for HUD feedback) */
  attemptedTrick?: TrickCallout | null;
}

const SINGLE_ROTATION_THRESHOLD_RAD = Math.PI * 1.65;
const DOUBLE_ROTATION_THRESHOLD_RAD = Math.PI * 3.65;
const TRIPLE_ROTATION_THRESHOLD_RAD = Math.PI * 5.65;
const JUMP_MIN_HEIGHT_M = 1.5;
const BIG_AIR_HEIGHT_M = 5.0;
const MEGALOOP_MIN_HEIGHT_M = 3.0;

// --- Landing grading -----------------------------------------------------------
/** Rotation error (deg) below which a landing is graded perfect / clean / sketchy; beyond = crash */
export const LANDING_PERFECT_DEG = 12;
export const LANDING_CLEAN_DEG = 28;
export const LANDING_CRASH_DEG = 55;
/** Vertical touchdown speed (m/s) limits for perfect / clean / sketchy; beyond crash_flat = crash */
export const LANDING_PERFECT_VY = 9;
export const LANDING_CLEAN_VY = 11.5;
export const LANDING_CRASH_VY = 15;
/** Heading error against the travel direction tolerated before it counts (twin-tip is symmetric) */
const SIDEWAYS_DEADZONE_DEG = 20;
/** Touchdown is "flat" (belly-flop) when the board pitch is within this many radians of level */
const FLAT_PITCH_RAD = 0.2;
const RAD_TO_DEG = 180 / Math.PI;

export interface LandingInput {
  /** Accumulated air roll / pitch (rad); a clean landing is a multiple of 2*PI */
  airRollRad: number;
  airPitchRad: number;
  /** Board heading and horizontal velocity direction (rad) */
  headingRad: number;
  travelAngleRad: number;
  horizontalSpeedMs: number;
  /** Vertical velocity at touchdown (m/s, negative = falling) */
  vy: number;
  /** Board pitch at touchdown (rad) */
  pitchRad: number;
  /** Board is detached (thrown) at touchdown */
  boardOff: boolean;
}

function angleDistance(a: number, period: number): number {
  const r = ((a % period) + period) % period;
  return Math.min(r, period - r);
}

/**
 * Grades a touchdown. Backwards / switch landings are fine (twin-tip is symmetric):
 * the heading is compared modulo 180 deg and only counts beyond a deadzone.
 */
export function gradeLanding(input: LandingInput): BoardLanding {
  const rollErrDeg = angleDistance(input.airRollRad, Math.PI * 2) * RAD_TO_DEG;
  const pitchErrDeg = angleDistance(input.airPitchRad, Math.PI * 2) * RAD_TO_DEG;
  const sidewaysDeg =
    input.horizontalSpeedMs > 2
      ? angleDistance(input.headingRad - input.travelAngleRad, Math.PI) * RAD_TO_DEG
      : 0;
  const sidewaysErrDeg = Math.max(0, sidewaysDeg - SIDEWAYS_DEADZONE_DEG);
  const rotationErrorDeg = Math.max(rollErrDeg, pitchErrDeg, sidewaysErrDeg);
  const impactSpeedMs = Math.max(0, -input.vy);
  const flat = Math.abs(input.pitchRad) < FLAT_PITCH_RAD;
  const steepNoseDown = input.pitchRad < -0.65 && input.vy < -3.5;

  let crashReason = '';
  if (input.boardOff) crashReason = 'Landed without board';
  else if (rollErrDeg >= LANDING_CRASH_DEG && rollErrDeg >= pitchErrDeg) crashReason = 'Landed inverted mid-roll';
  else if (pitchErrDeg >= LANDING_CRASH_DEG) crashReason = 'Over-rotated jump landing';
  else if (sidewaysErrDeg >= LANDING_CRASH_DEG) crashReason = 'Landed sideways';
  else if (steepNoseDown) crashReason = 'Nose-dived on landing';
  else if (impactSpeedMs >= LANDING_CRASH_VY && flat) crashReason = 'Slammed flat on landing';

  let grade: BoardLanding['grade'];
  if (crashReason) grade = 'crash';
  else if (rotationErrorDeg >= LANDING_CLEAN_DEG || impactSpeedMs >= LANDING_CLEAN_VY) grade = 'sketchy';
  else if (rotationErrorDeg >= LANDING_PERFECT_DEG || impactSpeedMs >= LANDING_PERFECT_VY) grade = 'clean';
  else grade = 'perfect';

  return { grade, rotationErrorDeg, impactSpeedMs, crashReason };
}

/** Score multiplier per grade (perfect gives a bonus, sketchy halves, crash scores nothing) */
export const LANDING_POINT_MULTIPLIER: Record<BoardLanding['grade'], number> = {
  perfect: 1.5,
  clean: 1,
  sketchy: 0.5,
  crash: 0,
};

interface TrickComponent {
  type: TrickType;
  label: string;
  score: number;
  priority: number;
}

function buildAirborneComponents(
  heightM: number,
  maxRollRad: number,
  maxYawRad: number,
  maxPitchRad: number,
  didKiteLoop: boolean,
  grabsUsed: ReadonlySet<GrabType>,
  boardThrows: number,
  rollSign: number,
  pitchSign: number,
): TrickComponent[] {
  const components: TrickComponent[] = [];

  // Kite loop / Megaloop
  if (didKiteLoop) {
    if (heightM >= MEGALOOP_MIN_HEIGHT_M) {
      components.push({
        type: 'megaloop',
        label: 'MEGALOOP',
        score: 1200 + Math.round(heightM * 120),
        priority: 100,
      });
    } else {
      components.push({
        type: 'kite-loop',
        label: 'KITE LOOP',
        score: 600 + Math.round(heightM * 80),
        priority: 85,
      });
    }
  }

  // Height classification (Big Air or Jump)
  if (heightM >= BIG_AIR_HEIGHT_M) {
    components.push({
      type: 'big-air',
      label: 'BIG AIR',
      score: 450 + Math.round(heightM * 95),
      priority: 75,
    });
  } else if (heightM >= JUMP_MIN_HEIGHT_M && !didKiteLoop) {
    components.push({
      type: 'jump',
      label: 'JUMP',
      score: 150 + Math.round(heightM * 55),
      priority: 30,
    });
  }

  // Multi-Spins: 360 / 720 / 1080 Front & Back Rolls
  const peakSpin = Math.max(maxRollRad, maxYawRad);
  if (peakSpin >= TRIPLE_ROTATION_THRESHOLD_RAD) {
    components.push({
      type: 'triple-spin',
      label: '1080 TRIPLE SPIN',
      score: 1800,
      priority: 92,
    });
  } else if (peakSpin >= DOUBLE_ROTATION_THRESHOLD_RAD) {
    const isFront = rollSign > 0;
    components.push({
      type: isFront ? 'double-front-roll' : 'double-back-roll',
      label: isFront ? '720 DOUBLE FRONT ROLL' : '720 DOUBLE BACK ROLL',
      score: 1150,
      priority: 82,
    });
  } else if (peakSpin >= SINGLE_ROTATION_THRESHOLD_RAD) {
    const isFront = rollSign > 0;
    components.push({
      type: isFront ? 'front-roll' : 'back-roll',
      label: isFront ? '360 FRONT ROLL' : '360 BACK ROLL',
      score: 520,
      priority: 65,
    });
  }

  // Inverted Saltos: Backflip / Frontflip / Double Salto
  if (maxPitchRad >= DOUBLE_ROTATION_THRESHOLD_RAD) {
    components.push({
      type: 'double-flip',
      label: 'DOUBLE SALTO',
      score: 1500,
      priority: 90,
    });
  } else if (maxPitchRad >= SINGLE_ROTATION_THRESHOLD_RAD) {
    const isFrontFlip = pitchSign > 0;
    components.push({
      type: isFrontFlip ? 'frontflip' : 'backflip',
      label: isFrontFlip ? 'FRONTFLIP' : 'BACKFLIP',
      score: 850,
      priority: 80,
    });
  }

  // Detached Board Throw & Catch
  if (boardThrows >= 2) {
    components.push({
      type: 'board-throw',
      label: 'DOUBLE BOARD THROW',
      score: 1400,
      priority: 78,
    });
  } else if (boardThrows >= 1) {
    components.push({
      type: 'board-throw',
      label: 'BOARD THROW',
      score: 750,
      priority: 70,
    });
  }

  // Board grabs
  if (grabsUsed.has('indy')) {
    components.push({
      type: 'indy-grab',
      label: 'INDY GRAB',
      score: 250,
      priority: 45,
    });
  }
  if (grabsUsed.has('tail')) {
    components.push({
      type: 'tail-grab',
      label: 'TAIL GRAB',
      score: 280,
      priority: 46,
    });
  }
  if (grabsUsed.has('nose')) {
    components.push({
      type: 'nose-grab',
      label: 'NOSE GRAB',
      score: 300,
      priority: 47,
    });
  }

  return components;
}

function assembleCallout(
  components: TrickComponent[],
  heightM: number,
  timeRemaining: number,
): TrickCallout | null {
  if (components.length === 0) return null;

  // Sort by priority descending so epic tricks lead the label (e.g. "MEGALOOP + TAIL GRAB")
  const sorted = [...components].sort((a, b) => b.priority - a.priority);
  const primary = sorted[0];
  if (!primary) return null;

  const rawScore = sorted.reduce((sum, c) => sum + c.score, 0);
  const combo = sorted.length;
  const comboMultiplier = 1 + (combo - 1) * 0.35;
  const totalScore = Math.round(rawScore * comboMultiplier);
  const label = sorted.map((c) => c.label).join(' + ');

  return {
    type: primary.type,
    label,
    heightM: Math.round(heightM * 10) / 10,
    score: totalScore,
    combo,
    timeRemaining,
  };
}

/**
 * Evaluates live airborne tricks, completed trick landings, and wave slashes.
 */
export function evaluateTricks(
  prevState: TrickTrackingState,
  board: BoardState,
  rider: RiderState,
  kite: KiteState,
  landedCleanly: boolean,
  dt: number,
  completedJibe = false,
): TrickEvaluationResult {
  // Currently airborne: show live active trick preview
  if (board.isAirborne) {
    const liveHeight = Math.max(prevState.peakHeightM, board.heightAboveWater);
    const liveRoll = Math.max(prevState.maxRollRad, Math.abs(rider.airRollRad));
    const liveYaw = Math.max(prevState.maxYawRad, Math.abs(rider.airYawRad));
    const livePitch = Math.max(prevState.maxPitchRad, Math.abs(rider.airPitchRad));
    const liveBoardThrows = Math.max(prevState.boardThrows, rider.boardOff.throwsCompleted);
    const liveLoop =
      prevState.didKiteLoop ||
      kite.isLooping ||
      Math.abs(kite.loopProgressRad) >= Math.PI * 1.5;

    const liveGrabs = new Set<GrabType>(prevState.grabsUsed);
    if (rider.grab !== 'none') {
      liveGrabs.add(rider.grab);
    }

    const effectiveRollSign =
      Math.abs(rider.airRollRad) > 0.15
        ? Math.sign(rider.airRollRad)
        : (prevState.rollSign ?? 0);
    const effectivePitchSign =
      Math.abs(rider.airPitchRad) > 0.15
        ? Math.sign(rider.airPitchRad)
        : prevState.pitchSign;

    const components = buildAirborneComponents(
      liveHeight,
      liveRoll,
      liveYaw,
      livePitch,
      liveLoop,
      liveGrabs,
      liveBoardThrows,
      effectiveRollSign,
      effectivePitchSign,
    );

    return {
      activeTrick: assembleCallout(components, liveHeight, Math.max(0.4, dt * 2)),
      completedTrick: null,
    };
  }

  // Just landed from a jump
  if (prevState.wasAirborne && !board.isAirborne) {
    const effectiveRollSign =
      prevState.rollSign !== undefined && prevState.rollSign !== 0
        ? prevState.rollSign
        : rider.airRollRad;
    const effectivePitchSign =
      prevState.pitchSign !== 0 ? prevState.pitchSign : rider.airPitchRad;

    const components = buildAirborneComponents(
      prevState.peakHeightM,
      prevState.maxRollRad,
      prevState.maxYawRad,
      prevState.maxPitchRad,
      prevState.didKiteLoop,
      prevState.grabsUsed,
      prevState.boardThrows,
      effectiveRollSign,
      effectivePitchSign,
    );

    const callout = assembleCallout(components, prevState.peakHeightM, 3.0);
    if (!landedCleanly) {
      return { activeTrick: null, completedTrick: null, attemptedTrick: callout };
    }
    return { activeTrick: null, completedTrick: callout, attemptedTrick: callout };
  }

  // On water: detect completed 180-degree Carving Jibe
  if (completedJibe && rider.posture !== 'crashing' && prevState.jibeCooldown <= 0) {
    const score = Math.round(320 + board.speedMs * 20);
    const jibe: TrickCallout = {
      type: 'carving-jibe',
      label: 'CARVING JIBE',
      heightM: 0,
      score,
      combo: 1,
      timeRemaining: 2.4,
    };
    return {
      activeTrick: jibe,
      completedTrick: jibe,
    };
  }

  // On water: detect Wave Slash (hard carve on a steep wave face with heavy spray)
  if (
    rider.posture !== 'crashing' &&
    Math.abs(board.waveSlopeRad) > 0.12 &&
    board.sprayIntensity > 0.65 &&
    Math.abs(board.yawRate) > 0.7 &&
    board.speedMs > 6.5
  ) {
    const score = Math.round(220 + board.speedMs * 15 + board.sprayIntensity * 120);
    const slash: TrickCallout = {
      type: 'wave-slash',
      label: 'WAVE SLASH',
      heightM: 0,
      score,
      combo: 1,
      timeRemaining: 2.2,
    };
    return {
      activeTrick: slash,
      completedTrick: slash,
    };
  }

  return { activeTrick: null, completedTrick: null };
}
