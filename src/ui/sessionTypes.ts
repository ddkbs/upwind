/**
 * UI-side view of the session/landing contract added by the physics layer.
 * Kept local and optional so the HUD works before and after the sim state lands.
 */
export type LandingGrade = 'perfect' | 'clean' | 'sketchy' | 'crash';

export interface LandingInfo {
  grade: LandingGrade;
  trickName: string;
  points: number;
  heightM: number;
  airtimeS: number;
  rotationErrorDeg: number;
  t: number;
}

export interface SessionStats {
  jumps: number;
  bestHeightM: number;
  bestAirtimeS: number;
  bestTrickPoints: number;
  crashes: number;
  distanceM: number;
  upwindM: number;
}

export interface SessionExtras {
  lastLanding?: LandingInfo | null;
  combo?: number;
  totalScore?: number;
  sessionStats?: SessionStats;
}

export const EMPTY_STATS: SessionStats = {
  jumps: 0,
  bestHeightM: 0,
  bestAirtimeS: 0,
  bestTrickPoints: 0,
  crashes: 0,
  distanceM: 0,
  upwindM: 0,
};
