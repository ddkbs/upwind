import type { SpotConfig, WaveSample } from '../types';
import { clamp, cross, normalize, smoothstep } from './vec3';

export const GRAVITY = 9.81;
export const MAX_WAVES = 8;

const TWO_PI = Math.PI * 2;

/**
 * Bathymetry model: returns water depth in meters at world Z coordinate.
 * Returns 0 for dry shore (z <= spot.shoreZ) and positive offshore.
 * Kept algebraically simple so the ocean vertex/fragment shaders can mirror it 1:1.
 */
export function waterDepthAt(z: number, spot: SpotConfig): number {
  const offshore = z - spot.shoreZ;
  if (offshore <= 0) return 0;

  if (spot.id === 'lagoon-reef') {
    // Gentle beach ramp into a ~1.55m-2.35m flat turquoise lagoon up to offshore = 95m
    const beachRamp = smoothstep(0, 14, offshore);
    const lagoonFloor = beachRamp * (1.55 + 0.8 * smoothstep(10, 95, offshore));
    // Shallow outer reef ridge centered around z = shoreZ + 110m
    const reefDist = (offshore - 110) / 14;
    const reefRidge = Math.exp(-reefDist * reefDist) * 0.95 * smoothstep(85, 102, offshore);
    // Steep outer reef drop-off into deep open ocean beyond the reef shelf
    const dropoff = smoothstep(108, 150, offshore) * ((offshore - 108) * 0.14 + 3.5);
    return Math.max(0, lagoonFloor - reefRidge + dropoff);
  }

  return offshore * spot.seabedSlope;
}

/**
 * Spatial amplitude multiplier for shore damping and lagoon-reef sheltering/shoaling.
 * Mirrors the GLSL ocean vertex shader damping curve.
 */
export function waveAmplitudeScaleAt(z: number, depth: number, spot: SpotConfig): number {
  // Smooth shore damping so wave amplitude tapers gracefully to 0 at the beach waterline (depth < 0.8m)
  const shoreDamp = smoothstep(0.05, 0.85, depth);
  if (shoreDamp <= 0) return 0;

  if (spot.id === 'lagoon-reef') {
    const offshore = z - spot.shoreZ;
    // Calm butter-flat water inside lagoon (z < shoreZ + 95m), transitioning to open ocean outside
    const outsideLagoon = smoothstep(82, 106, offshore);
    // Outer reef kicker shoaling boost centered around z = shoreZ + 112m
    const reefDist = (offshore - 112) / 16;
    const reefKickerBoost = Math.exp(-reefDist * reefDist) * 0.75;
    const lagoonFactor = 0.24 + outsideLagoon * 1.46 + reefKickerBoost;
    return shoreDamp * lagoonFactor;
  }

  return shoreDamp;
}

/**
 * Returns the effective wave amplitudes (padded to MAX_WAVES) for a spot at a given world Z.
 * Defaults to open-water amplitudes (far offshore) when z is omitted.
 */
export function getEffectiveWaveAmplitudes(spot: SpotConfig, z?: number): number[] {
  const sampleZ = z ?? spot.shoreZ + 200;
  const depth = waterDepthAt(sampleZ, spot);
  const ampScale = waveAmplitudeScaleAt(sampleZ, depth, spot);
  const result: number[] = new Array<number>(MAX_WAVES).fill(0);
  const count = Math.min(spot.waves.length, MAX_WAVES);
  for (let i = 0; i < count; i++) {
    const wave = spot.waves[i];
    if (wave) {
      result[i] = wave.amplitude * ampScale;
    }
  }
  return result;
}

/**
 * Evaluates the multi-octave Gerstner wave ocean surface at world (x, z) and simulation time.
 * Uses exact deep/intermediate dispersion: omega = sqrt(g * k * tanh(k * max(depth, 0.35))).
 */
export function sampleOcean(x: number, z: number, time: number, spot: SpotConfig): WaveSample {
  const depth = waterDepthAt(z, spot);
  const ampScale = waveAmplitudeScaleAt(z, depth, spot);

  if (ampScale <= 1e-6) {
    return {
      height: 0,
      normal: { x: 0, y: 1, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      foam: 0,
      depth,
    };
  }

  // Cap steepness scaling so sum(q_i) <= 0.85 (positive Jacobian, no crest self-intersection)
  const count = Math.min(spot.waves.length, MAX_WAVES);
  let totalBaseSteepness = 0;
  for (let i = 0; i < count; i++) {
    const w = spot.waves[i];
    if (w) totalBaseSteepness += Math.max(0, w.steepness);
  }
  const maxSafeSteepnessScale = totalBaseSteepness > 1e-6 ? 0.85 / totalBaseSteepness : 1.55;
  const steepnessScale = Math.min(ampScale, 1.55, maxSafeSteepnessScale);
  const dispersionDepth = Math.max(depth, 0.35);

  let height = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;

  // Tangent T = dP/dx and Bitangent B = dP/dz
  let tx = 1;
  let ty = 0;
  let tz = 0;

  let bx = 0;
  let by = 0;
  let bz = 1;

  for (let i = 0; i < count; i++) {
    const w = spot.waves[i];
    if (!w) continue;

    const k = TWO_PI / w.wavelength;
    const omega = Math.sqrt(GRAVITY * k * Math.tanh(k * dispersionDepth));
    const a = w.amplitude * ampScale;
    const q = w.steepness * steepnessScale;

    const theta = k * (w.dirX * x + w.dirZ * z) - omega * time + w.phase;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);

    // Surface elevation
    height += a * sinT;

    // Orbital velocity: dP/dt
    const horizSpeed = (q * omega) / k;
    vx += horizSpeed * w.dirX * sinT;
    vy -= a * omega * cosT;
    vz += horizSpeed * w.dirZ * sinT;

    // Analytical partial derivatives for tangent, bitangent, and Jacobian
    const qSin = q * sinT;
    const kaCos = k * a * cosT;

    tx -= qSin * w.dirX * w.dirX;
    ty += kaCos * w.dirX;
    tz -= qSin * w.dirX * w.dirZ;

    bx -= qSin * w.dirX * w.dirZ;
    by += kaCos * w.dirZ;
    bz -= qSin * w.dirZ * w.dirZ;
  }

  // Right-handed upward normal: normalize(B x T)
  const normal = normalize(cross({ x: bx, y: by, z: bz }, { x: tx, y: ty, z: tz }));

  // 2D horizontal Jacobian determinant: J < 1 at pinched crests, J > 1 at troughs
  const jacobian = tx * bz - tz * bx;
  const crestFoam = smoothstep(0.62, 0.22, jacobian);

  // Shorebreak foam band for shallow breaking water (0.2m <= depth <= 3.0m)
  const shoreBand = smoothstep(0.18, 0.65, depth) * (1 - smoothstep(1.85, 3.05, depth));
  const shoreFoam = shoreBand * clamp(0.25 + 0.45 * Math.min(ampScale, 1.2) + height * 0.5, 0, 1);

  const foam = clamp(crestFoam + shoreFoam * 0.75, 0, 1);

  return {
    height,
    normal,
    velocity: { x: vx, y: vy, z: vz },
    foam,
    depth,
  };
}
