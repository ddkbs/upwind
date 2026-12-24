import type {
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
}

export interface TrickEvaluationResult {
  activeTrick: TrickCallout | null;
  completedTrick: TrickCallout | null;
}

const SINGLE_ROTATION_THRESHOLD_RAD = Math.PI * 1.65;
const DOUBLE_ROTATION_THRESHOLD_RAD = Math.PI * 3.65;
const TRIPLE_ROTATION_THRESHOLD_RAD = Math.PI * 5.65;
const JUMP_MIN_HEIGHT_M = 1.5;
const BIG_AIR_HEIGHT_M = 5.0;
const MEGALOOP_MIN_HEIGHT_M = 3.0;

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
    if (!landedCleanly) {
      return { activeTrick: null, completedTrick: null };
    }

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

    return {
      activeTrick: null,
      completedTrick: assembleCallout(components, prevState.peakHeightM, 3.0),
    };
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
