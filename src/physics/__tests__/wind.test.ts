import { describe, expect, it } from 'vitest';
import { SPOT_PRESETS } from '../../spots/presets';
import { KNOTS_TO_MS, MS_TO_KNOTS, sampleWind } from '../wind';

describe('boundary-layer wind field', () => {
  it('exports consistent knot <-> m/s conversion constants', () => {
    expect(KNOTS_TO_MS).toBeCloseTo(0.514444, 6);
    expect(KNOTS_TO_MS * MS_TO_KNOTS).toBeCloseTo(1, 10);
  });

  it('increases wind speed logarithmically with altitude and clamps below 0.5m', () => {
    const spot = SPOT_PRESETS['sandy-beach'];
    const baseKnots = 20;
    const dir = spot.windDirectionRad;

    const atZero = sampleWind(0, 0, 100, 4.0, baseKnots, dir, spot);
    const atHalfM = sampleWind(0, 0.5, 100, 4.0, baseKnots, dir, spot);
    const at1M = sampleWind(0, 1.0, 100, 4.0, baseKnots, dir, spot);
    const at10M = sampleWind(0, 10.0, 100, 4.0, baseKnots, dir, spot);
    const at20M = sampleWind(0, 20.0, 100, 4.0, baseKnots, dir, spot);

    // Clamped at 0.5m
    expect(atZero.speedKnots).toBeCloseTo(atHalfM.speedKnots, 8);
    // Strictly increasing with height
    expect(at1M.speedKnots).toBeGreaterThan(atHalfM.speedKnots);
    expect(at10M.speedKnots).toBeGreaterThan(at1M.speedKnots);
    expect(at20M.speedKnots).toBeGreaterThan(at10M.speedKnots);

    // Ratio at 20m vs 10m should match ln(20/0.002) / ln(10/0.002)
    const expectedRatio = Math.log(20 / 0.002) / Math.log(10 / 0.002);
    expect(at20M.speedKnots / at10M.speedKnots).toBeCloseTo(expectedRatio, 5);
  });

  it('aligns wind velocity vector with windDirectionRad and matches speedKnots', () => {
    const spot = SPOT_PRESETS['sandy-beach'];

    for (const angle of [0, Math.PI / 4, -0.35, Math.PI, -2.1]) {
      const sample = sampleWind(15, 10, 80, 2.5, 22, angle, spot);
      const speedMs = Math.hypot(sample.velocity.x, sample.velocity.y, sample.velocity.z);

      expect(sample.velocity.y).toBe(0);
      expect(speedMs).toBeCloseTo(sample.speedKnots * KNOTS_TO_MS, 6);

      const unitX = sample.velocity.x / speedMs;
      const unitZ = sample.velocity.z / speedMs;
      expect(unitX).toBeCloseTo(Math.cos(angle), 6);
      expect(unitZ).toBeCloseTo(Math.sin(angle), 6);
    }
  });

  it('keeps gustFactor bounded within +-12% and varies smoothly across time and space', () => {
    const spot = SPOT_PRESETS['sandy-beach'];
    let minGust = Infinity;
    let maxGust = -Infinity;

    for (let t = 0; t < 30; t += 0.5) {
      for (const x of [-40, 0, 50]) {
        const w = sampleWind(x, 10, 100, t, 20, spot.windDirectionRad, spot);
        expect(w.gustFactor).toBeGreaterThanOrEqual(0.88 - 1e-9);
        expect(w.gustFactor).toBeLessThanOrEqual(1.12 + 1e-9);
        minGust = Math.min(minGust, w.gustFactor);
        maxGust = Math.max(maxGust, w.gustFactor);
      }
    }

    // Should actually exhibit realistic lulls and gusts, not stay constant at 1.0
    expect(minGust).toBeLessThan(0.95);
    expect(maxGust).toBeGreaterThan(1.05);
  });

  it('applies cliff wind shadow near shore on rocky-coast and clears beyond 40m offshore', () => {
    const rocky = SPOT_PRESETS['rocky-coast'];
    const sandy = SPOT_PRESETS['sandy-beach'];
    const dir = rocky.windDirectionRad;

    // Compare wind speed normalized by gustFactor so spatial gust phase doesn't confound the shadow check
    const nearCliff = sampleWind(0, 6, rocky.shoreZ + 8, 5.0, 25, dir, rocky);
    const farOffshore = sampleWind(0, 6, rocky.shoreZ + 80, 5.0, 25, dir, rocky);

    const nearNormalized = nearCliff.speedKnots / nearCliff.gustFactor;
    const farNormalized = farOffshore.speedKnots / farOffshore.gustFactor;

    expect(nearNormalized).toBeLessThan(farNormalized * 0.75);

    // Beyond 40m from shore, cliff shadow should be completely gone
    const at50m = sampleWind(0, 6, rocky.shoreZ + 50, 5.0, 25, dir, rocky);
    expect(at50m.speedKnots / at50m.gustFactor).toBeCloseTo(farNormalized, 6);

    // Sandy beach has cliffShadow = 0, so near-shore normalized speed equals offshore normalized speed
    const sandyNear = sampleWind(0, 6, sandy.shoreZ + 8, 5.0, 25, dir, sandy);
    const sandyFar = sampleWind(0, 6, sandy.shoreZ + 80, 5.0, 25, dir, sandy);
    expect(sandyNear.speedKnots / sandyNear.gustFactor).toBeCloseTo(
      sandyFar.speedKnots / sandyFar.gustFactor,
      6
    );
  });
});
