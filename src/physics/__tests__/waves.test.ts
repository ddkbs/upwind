import { describe, expect, it } from 'vitest';
import { SPOT_LIST, SPOT_PRESETS } from '../../spots/presets';
import type { SpotConfig } from '../../types';
import { dot, length, normalize } from '../vec3';
import {
  GRAVITY,
  MAX_WAVES,
  getEffectiveWaveAmplitudes,
  sampleOcean,
  waterDepthAt,
} from '../waves';

describe('waves & bathymetry', () => {
  it('produces unit-length upward normals, finite height/velocity, and foam in [0, 1] across all spots', () => {
    for (const spot of SPOT_LIST) {
      for (const offsetZ of [-5, 0, 2, 15, 60, 112, 180]) {
        for (const t of [0, 1.7, 5.4, 13.2]) {
          const sample = sampleOcean(23.5, spot.shoreZ + offsetZ, t, spot);

          expect(Number.isFinite(sample.height)).toBe(true);
          expect(Number.isFinite(sample.velocity.x)).toBe(true);
          expect(Number.isFinite(sample.velocity.y)).toBe(true);
          expect(Number.isFinite(sample.velocity.z)).toBe(true);
          expect(Number.isFinite(sample.depth)).toBe(true);
          expect(sample.depth).toBeGreaterThanOrEqual(0);

          expect(length(sample.normal)).toBeCloseTo(1, 5);
          expect(sample.normal.y).toBeGreaterThan(0);

          expect(sample.foam).toBeGreaterThanOrEqual(0);
          expect(sample.foam).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('returns 0 depth at or landward of shoreZ and damps wave amplitude smoothly to 0 near waterline', () => {
    const sandy = SPOT_PRESETS['sandy-beach'];

    expect(waterDepthAt(sandy.shoreZ - 10, sandy)).toBe(0);
    expect(waterDepthAt(sandy.shoreZ, sandy)).toBe(0);
    expect(waterDepthAt(sandy.shoreZ + 100, sandy)).toBeCloseTo(100 * sandy.seabedSlope, 6);

    const onShore = sampleOcean(0, sandy.shoreZ, 3.0, sandy);
    expect(onShore.height).toBe(0);
    expect(onShore.velocity).toEqual({ x: 0, y: 0, z: 0 });
    expect(onShore.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(onShore.foam).toBe(0);

    // Measure RMS amplitude very close to waterline (depth < 0.4m) vs deep offshore
    const nearShoreZ = sandy.shoreZ + 6; // depth ~0.27m
    const deepZ = sandy.shoreZ + 140;
    let nearSumSq = 0;
    let deepSumSq = 0;
    const samples = 40;
    for (let i = 0; i < samples; i++) {
      const t = i * 0.35;
      nearSumSq += sampleOcean(10, nearShoreZ, t, sandy).height ** 2;
      deepSumSq += sampleOcean(10, deepZ, t, sandy).height ** 2;
    }
    const nearRms = Math.sqrt(nearSumSq / samples);
    const deepRms = Math.sqrt(deepSumSq / samples);

    expect(nearRms).toBeLessThan(deepRms * 0.35);
  });

  it('generates shorebreak foam in shallow water (depth between 0.2m and 3.0m)', () => {
    const sandy = SPOT_PRESETS['sandy-beach'];
    // depth = 25 * 0.045 = 1.125m (right in shorebreak zone)
    const shorebreakSample = sampleOcean(5, sandy.shoreZ + 25, 2.0, sandy);
    expect(shorebreakSample.depth).toBeGreaterThan(0.2);
    expect(shorebreakSample.depth).toBeLessThan(3.0);
    expect(shorebreakSample.foam).toBeGreaterThan(0.1);
  });

  it('models lagoon-reef bathymetry and keeps the inner lagoon much calmer than the outer reef', () => {
    const lagoon = SPOT_PRESETS['lagoon-reef'];

    // Flat shallow lagoon between shoreZ + 20 and shoreZ + 90 (~1.5 - 2.5m)
    for (const off of [20, 45, 70, 90]) {
      const d = waterDepthAt(lagoon.shoreZ + off, lagoon);
      expect(d).toBeGreaterThanOrEqual(1.4);
      expect(d).toBeLessThanOrEqual(2.5);
    }

    // Outer reef ridge around shoreZ + 110 is shallower than the deep ocean beyond
    const ridgeDepth = waterDepthAt(lagoon.shoreZ + 110, lagoon);
    const outerOceanDepth = waterDepthAt(lagoon.shoreZ + 180, lagoon);
    expect(ridgeDepth).toBeLessThan(2.0);
    expect(outerOceanDepth).toBeGreaterThan(10);

    // Inner lagoon wave energy should be dramatically calmer than outer reef kickers
    const innerZ = lagoon.shoreZ + 45;
    const reefZ = lagoon.shoreZ + 112;
    let innerSumSq = 0;
    let reefSumSq = 0;
    const n = 50;
    for (let i = 0; i < n; i++) {
      const x = i * 3.1;
      const t = i * 0.4;
      innerSumSq += sampleOcean(x, innerZ, t, lagoon).height ** 2;
      reefSumSq += sampleOcean(x, reefZ, t, lagoon).height ** 2;
    }
    const innerRms = Math.sqrt(innerSumSq / n);
    const reefRms = Math.sqrt(reefSumSq / n);

    expect(innerRms).toBeLessThan(reefRms * 0.25);
  });

  it('propagates wave crests along (dirX, dirZ) at the dispersion phase speed', () => {
    const dirAngle = 0.6;
    const dirX = Math.cos(dirAngle);
    const dirZ = Math.sin(dirAngle);
    const wavelength = 30;
    const amplitude = 0.6;

    const singleWaveSpot: SpotConfig = {
      ...SPOT_PRESETS['sandy-beach'],
      shoreZ: -500, // ensure deep water (depth >> wavelength)
      seabedSlope: 0.2,
      waves: [
        {
          dirX,
          dirZ,
          wavelength,
          amplitude,
          steepness: 0.15,
          phase: 0,
        },
      ],
    };

    const k = (Math.PI * 2) / wavelength;
    const depth = waterDepthAt(0, singleWaveSpot);
    const omega = Math.sqrt(GRAVITY * k * Math.tanh(k * Math.max(depth, 0.35)));
    const phaseSpeed = omega / k;

    // Locate a crest at t = 0: theta = PI/2 => s0 = (PI/2) / k
    const s0 = Math.PI / (2 * k);
    const x0 = dirX * s0;
    const z0 = dirZ * s0;
    const atT0 = sampleOcean(x0, z0, 0, singleWaveSpot);
    expect(atT0.height).toBeCloseTo(amplitude, 4);

    // After dt seconds, the crest must have moved by phaseSpeed * dt along (dirX, dirZ)
    const dt = 1.0;
    const dist = phaseSpeed * dt;
    const x1 = x0 + dirX * dist;
    const z1 = z0 + dirZ * dist;
    const atT1 = sampleOcean(x1, z1, dt, singleWaveSpot);
    expect(atT1.height).toBeCloseTo(amplitude, 4);

    // Moving opposite to propagation direction should land near a trough, not a crest
    const wrong = sampleOcean(x0 - dirX * dist, z0 - dirZ * dist, dt, singleWaveSpot);
    expect(wrong.height).toBeLessThan(0);
  });

  it('returns MAX_WAVES effective wave amplitudes', () => {
    const amps = getEffectiveWaveAmplitudes(SPOT_PRESETS['sandy-beach']);
    expect(amps).toHaveLength(MAX_WAVES);
    expect(amps[0]).toBeCloseTo(SPOT_PRESETS['sandy-beach'].waves[0]!.amplitude, 5);
  });

  it('matches analytical wave normal sign and direction against numerical finite differences', () => {
    const eps = 1e-3;
    for (const spot of SPOT_LIST) {
      for (let i = 0; i < 12; i++) {
        const x = i * 8.7;
        const z = spot.shoreZ + 65 + i * 3.5;
        const t = i * 0.65;

        const center = sampleOcean(x, z, t, spot);
        const dhdx =
          (sampleOcean(x + eps, z, t, spot).height - sampleOcean(x - eps, z, t, spot).height) /
          (2 * eps);
        const dhdz =
          (sampleOcean(x, z + eps, t, spot).height - sampleOcean(x, z - eps, t, spot).height) /
          (2 * eps);

        const fdNormal = normalize({ x: -dhdx, y: 1, z: -dhdz });
        expect(center.normal.y).toBeGreaterThan(0);
        expect(dot(center.normal, fdNormal)).toBeGreaterThan(0.97);
        if (Math.abs(dhdx) > 0.02) {
          expect(Math.sign(center.normal.x)).toBe(Math.sign(-dhdx));
        }
        if (Math.abs(dhdz) > 0.02) {
          expect(Math.sign(center.normal.z)).toBe(Math.sign(-dhdz));
        }
      }
    }
  });

  it('caps total Gerstner steepness so extreme wave configs never invert normals or self-intersect', () => {
    const extremeSpot: SpotConfig = {
      ...SPOT_PRESETS['rocky-coast'],
      waves: SPOT_PRESETS['rocky-coast'].waves.map((w) => ({ ...w, steepness: 0.4 })),
    };

    for (let i = 0; i < 20; i++) {
      const sample = sampleOcean(i * 4.2, extremeSpot.shoreZ + 90 + i * 2.1, i * 0.3, extremeSpot);
      expect(sample.normal.y).toBeGreaterThan(0.1);
      expect(length(sample.normal)).toBeCloseTo(1, 5);
    }
  });
});
