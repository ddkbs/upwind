import { describe, expect, it } from 'vitest';
import { createInitialKiteState } from '../kite';
import { CORE_XR_10M } from '../kiteSpec';
import { solveLineSet } from '../lines';
import { addScaled, length, scale, sub, v3 } from '../vec3';

describe('4-line high-Y catenary solver', () => {
  const harnessPos = v3(0, 1.1, 0);
  const barCenter = v3(0.4, 1.45, 0);
  const barRightAxis = v3(0, 0, 1);

  it('produces 10 points per line and connects bar/Y-split to kite attachments', () => {
    const kite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    const lines = solveLineSet(barCenter, barRightAxis, 0, kite, CORE_XR_10M);

    expect(lines.frontLeft).toHaveLength(10);
    expect(lines.frontRight).toHaveLength(10);
    expect(lines.rearLeft).toHaveLength(10);
    expect(lines.rearRight).toHaveLength(10);

    // Bar width is 0.52m
    const barWidth = length(sub(lines.barRight, lines.barLeft));
    expect(barWidth).toBeCloseTo(0.52, 4);

    // Front lines start at ySplit
    expect(lines.frontLeft[0]).toEqual(lines.ySplit);
    expect(lines.frontRight[0]).toEqual(lines.ySplit);

    // Rear lines start at barLeft / barRight
    expect(lines.rearLeft[0]).toEqual(lines.barLeft);
    expect(lines.rearRight[0]).toEqual(lines.barRight);

    // High-Y split sits 1.8 m above the bar along the tether toward the kite
    const toKite = sub(kite.position, barCenter);
    const expectedSplit = addScaled(barCenter, scale(toKite, 1 / length(toKite)), 1.8);
    expect(lines.ySplit.x).toBeCloseTo(expectedSplit.x, 3);
    expect(lines.ySplit.z).toBeCloseTo(expectedSplit.z, 3);
    expect(Math.hypot(lines.ySplit.x - barCenter.x, lines.ySplit.z - barCenter.z, lines.ySplit.y - barCenter.y)).toBeLessThan(1.9);

    // Wingtip endpoints are symmetric about kite center and within reasonable kite span
    const flEnd = lines.frontLeft[9]!;
    const frEnd = lines.frontRight[9]!;
    const rlEnd = lines.rearLeft[9]!;
    const rrEnd = lines.rearRight[9]!;

    expect(length(sub(frEnd, flEnd))).toBeCloseTo(CORE_XR_10M.spanM * 0.55, 2);
    expect(length(sub(rrEnd, rlEnd))).toBeCloseTo(CORE_XR_10M.spanM * 0.95, 2);
  });

  it('tilts the control bar when steering input is applied', () => {
    const kite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    const neutral = solveLineSet(barCenter, barRightAxis, 0, kite, CORE_XR_10M);
    const steerRight = solveLineSet(barCenter, barRightAxis, 1, kite, CORE_XR_10M);

    // Bar width stays constant at 0.52m
    expect(length(sub(steerRight.barRight, steerRight.barLeft))).toBeCloseTo(
      0.52,
      4,
    );

    // Steering right pulls barRight closer to rider (further from kite)
    const distNeutral = length(sub(kite.position, neutral.barRight));
    const distSteerRight = length(sub(kite.position, steerRight.barRight));
    expect(distSteerRight).toBeGreaterThan(distNeutral);
  });

  it('reduces catenary sag and slackFactor as line tension increases', () => {
    const baseKite = createInitialKiteState(harnessPos, 0, CORE_XR_10M);
    const lowTensionKite = { ...baseKite, lineTensionN: 100 };
    const highTensionKite = { ...baseKite, lineTensionN: 1400 };

    const slackLines = solveLineSet(
      barCenter,
      barRightAxis,
      0,
      lowTensionKite,
      CORE_XR_10M,
    );
    const tautLines = solveLineSet(
      barCenter,
      barRightAxis,
      0,
      highTensionKite,
      CORE_XR_10M,
    );

    expect(tautLines.slackFactor).toBeLessThan(slackLines.slackFactor);
    expect(tautLines.slackFactor).toBe(0);

    // Midpoint (index 5) sags less downward (higher Y) when taut
    const slackMidY = slackLines.rearLeft[5]!.y;
    const tautMidY = tautLines.rearLeft[5]!.y;
    expect(tautMidY).toBeGreaterThan(slackMidY);
  });
});
