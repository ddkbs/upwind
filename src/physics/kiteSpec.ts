import type { KiteModelSpec } from '../types';

/**
 * Core XR8 10m² 5-Strut Delta-Bow LEI Kite specification.
 * Balanced for 16–28 kt freeride, huge boosted big air, and responsive kite loops.
 */
export const CORE_XR_10M: KiteModelSpec = {
  name: 'Core XR 10m',
  areaM2: 10.0,
  spanM: 6.4,
  chordM: 1.85,
  lineLengthM: 22.0,
  massKg: 3.3,
  minAoaRad: (3 * Math.PI) / 180,
  maxAoaRad: (18 * Math.PI) / 180,
  stallAoaRad: (21 * Math.PI) / 180,
  maxCl: 1.28,
  baseCd: 0.09,
  turnRateRadS: 2.35,
};
