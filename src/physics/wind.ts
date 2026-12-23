import type { SpotConfig, WindSample } from '../types';
import { clamp, smoothstep } from './vec3';

export const KNOTS_TO_MS = 0.514444;
export const MS_TO_KNOTS = 1 / KNOTS_TO_MS;

const REFERENCE_HEIGHT_M = 10;
const ROUGHNESS_LENGTH_M = 0.002;
const LOG_REF_RATIO = Math.log(REFERENCE_HEIGHT_M / ROUGHNESS_LENGTH_M);

const TWO_PI = Math.PI * 2;
const CLIFF_SHADOW_RANGE_M = 40;

/**
 * Samples the 3D marine boundary-layer wind field at world position (x, y, z) and time.
 *
 * Includes:
 * - Logarithmic open-sea wind shear (z_ref = 10m, z_0 = 0.002m, clamped y >= 0.5m)
 * - Smooth multi-frequency spatially coherent gusts (+-12% over 6-18s periods)
 * - Coastal cliff wind shadow within 40m of shoreZ when spot.cliffShadow > 0
 */
export function sampleWind(
  x: number,
  y: number,
  z: number,
  time: number,
  baseWindKnots: number,
  windDirectionRad: number,
  spot: SpotConfig
): WindSample {
  const dirX = Math.cos(windDirectionRad);
  const dirZ = Math.sin(windDirectionRad);
  const safeBaseKnots = Math.max(0, baseWindKnots);

  // Logarithmic marine atmospheric boundary layer wind shear
  const clampedY = Math.max(y, 0.5);
  const shearFactor = Math.log(clampedY / ROUGHNESS_LENGTH_M) / LOG_REF_RATIO;

  // Spatially coherent multi-frequency gusts (+-12% lulls & gusts over ~6.4s - 17.3s periods)
  const alongWind = x * dirX + z * dirZ;
  const crossWind = -x * dirZ + z * dirX;
  const advectSpeed = Math.max(safeBaseKnots * KNOTS_TO_MS * 0.65, 2.5);

  const p1 = (alongWind - advectSpeed * time) * 0.018 + crossWind * 0.006 + (time * TWO_PI) / 17.3;
  const p2 =
    (alongWind - advectSpeed * 0.8 * time) * 0.031 - crossWind * 0.011 + (time * TWO_PI) / 10.7 + 1.3;
  const p3 =
    (alongWind - advectSpeed * 1.15 * time) * 0.047 + crossWind * 0.019 + (time * TWO_PI) / 6.4 + 2.7;

  // Weights sum to 1.0 so rawGust is strictly in [-1, 1] and gustFactor in [0.88, 1.12]
  const rawGust = 0.5 * Math.sin(p1) + 0.32 * Math.sin(p2) + 0.18 * Math.sin(p3);
  const gustFactor = 1 + 0.12 * rawGust;

  // Cliff wind shadow near shore when spot.cliffShadow > 0
  let shadowFactor = 1;
  if (spot.cliffShadow > 0) {
    const distFromShore = z - spot.shoreZ;
    if (distFromShore < CLIFF_SHADOW_RANGE_M) {
      const shoreProximity = 1 - smoothstep(0, CLIFF_SHADOW_RANGE_M, distFromShore);
      // Higher altitudes (e.g. kite above cliff rim) experience slightly less wind shadow
      const heightRelief = 1 - 0.35 * smoothstep(12, 30, clampedY);
      shadowFactor = 1 - clamp(spot.cliffShadow, 0, 0.9) * shoreProximity * heightRelief;
    }
  }

  const speedKnots = safeBaseKnots * shearFactor * gustFactor * shadowFactor;
  const speedMs = speedKnots * KNOTS_TO_MS;

  return {
    velocity: {
      x: dirX * speedMs,
      y: 0,
      z: dirZ * speedMs,
    },
    speedKnots,
    gustFactor,
  };
}
