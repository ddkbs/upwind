import type { KiteModelSpec, KiteState, LineSetState, Vec3 } from '../types';
import { CORE_XR_10M } from './kiteSpec';
import {
  add,
  addScaled,
  clamp,
  dot,
  length,
  lerpVec3,
  normalize,
  scale,
  sub,
} from './vec3';

const BAR_WIDTH_M = 0.52;
const MAX_BAR_TILT_RAD = 0.42;
/** Height of the front-line Y join above the bar, metres (keep in sync with KiteMesh) */
const Y_SPLIT_HEIGHT_M = 1.8;
const LINE_POINTS = 10;

function buildCatenaryCurve(
  start: Vec3,
  end: Vec3,
  slackFactor: number,
  sagScale: number,
): Vec3[] {
  const points: Vec3[] = [];
  const lineLen = length(sub(end, start));
  const maxSag = lineLen * (0.008 + 0.095 * slackFactor * slackFactor) * sagScale;

  for (let i = 0; i < LINE_POINTS; i++) {
    const t = i / (LINE_POINTS - 1);
    const p = lerpVec3(start, end, t);
    // Smooth parabolic catenary approximation: 0 at endpoints, peak at midpoint
    const sag = maxSag * 4 * t * (1 - t);
    points.push({ x: p.x, y: p.y - sag, z: p.z });
  }

  return points;
}

/**
 * Solves the 4-line Core Sensor high-Y bar & catenary line geometry
 * connecting the control bar and high-Y split to the kite's front bridle and rear wingtips.
 */
export function solveLineSet(
  barCenter: Vec3,
  barRightAxis: Vec3,
  barSteer: number,
  kite: KiteState,
  spec: KiteModelSpec = CORE_XR_10M,
): LineSetState {
  const toKite = sub(kite.position, barCenter);
  const tetherDir = length(toKite) > 1e-4 ? normalize(toKite) : kite.up;

  // Orthonormalize bar right axis against tether direction
  const rightProj = sub(
    barRightAxis,
    scale(tetherDir, dot(barRightAxis, tetherDir)),
  );
  const barRightUnit =
    length(rightProj) > 1e-4 ? normalize(rightProj) : kite.right;

  const steer = clamp(barSteer, -1, 1);
  const tiltRad = steer * MAX_BAR_TILT_RAD;
  const halfBar = BAR_WIDTH_M * 0.5;

  // Steering right pulls right bar end toward rider (-tetherDir) and pushes left away (+tetherDir)
  const tiltedRightAxis = add(
    scale(barRightUnit, Math.cos(tiltRad)),
    scale(tetherDir, -Math.sin(tiltRad)),
  );

  const barRight = addScaled(barCenter, tiltedRightAxis, halfBar);
  const barLeft = addScaled(barCenter, tiltedRightAxis, -halfBar);

  const tensionN = Math.max(0, kite.lineTensionN);
  const slackFactor = clamp(1 - tensionN / 1200, 0, 1);

  // Core Sensor pigtail: the front lines join the short centre/depower line ~1.8 m above the
  // bar (matches KiteMesh Y_SPLIT_HEIGHT_M), along the tether toward the kite.
  const ySplitLen = Math.min(Y_SPLIT_HEIGHT_M, length(toKite));
  const rawYSplit = addScaled(barCenter, tetherDir, ySplitLen);
  const ySplitSag = ySplitLen * (0.008 + 0.095 * slackFactor * slackFactor);
  const ySplit: Vec3 = {
    x: rawYSplit.x,
    y: rawYSplit.y - ySplitSag,
    z: rawYSplit.z,
  };

  // Kite bridle & wingtip attachment points in world space
  const halfSpan = spec.spanM * 0.5;
  const frontBridleArchDrop = spec.spanM * 0.14;
  const wingtipArchDrop = spec.spanM * 0.22;

  const frontCenter = addScaled(
    addScaled(kite.position, kite.forward, spec.chordM * 0.38),
    kite.up,
    -frontBridleArchDrop,
  );
  const frontLeftAttach = addScaled(frontCenter, kite.right, -halfSpan * 0.55);
  const frontRightAttach = addScaled(frontCenter, kite.right, halfSpan * 0.55);

  const rearCenter = addScaled(
    addScaled(kite.position, kite.forward, -spec.chordM * 0.45),
    kite.up,
    -wingtipArchDrop,
  );
  const rearLeftAttach = addScaled(rearCenter, kite.right, -halfSpan * 0.95);
  const rearRightAttach = addScaled(rearCenter, kite.right, halfSpan * 0.95);

  // Front lines carry primary load (1.0x sag); rear steering lines carry less tension (1.25x sag)
  const frontLeft = buildCatenaryCurve(ySplit, frontLeftAttach, slackFactor, 1.0);
  const frontRight = buildCatenaryCurve(ySplit, frontRightAttach, slackFactor, 1.0);
  const rearLeft = buildCatenaryCurve(barLeft, rearLeftAttach, slackFactor, 1.25);
  const rearRight = buildCatenaryCurve(barRight, rearRightAttach, slackFactor, 1.25);

  return {
    barCenter,
    barLeft,
    barRight,
    ySplit,
    frontLeft,
    frontRight,
    rearLeft,
    rearRight,
    tensionN,
    slackFactor,
  };
}
