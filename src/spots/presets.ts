import type { SpotConfig, SpotId, WaveComponent } from '../types';

function makeWave(
  angleDeg: number,
  wavelength: number,
  amplitude: number,
  steepness: number,
  phase: number
): WaveComponent {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    dirX: Math.cos(rad),
    dirZ: Math.sin(rad),
    wavelength,
    amplitude,
    steepness,
    phase,
  };
}

export const SPOT_PRESETS: Record<SpotId, SpotConfig> = {
  'sandy-beach': {
    id: 'sandy-beach',
    name: 'Sandy Beach',
    subtitle: 'Golden dunes, rolling swell & clean shorebreak',
    shoreZ: -45,
    seabedSlope: 0.045,
    shallowColor: '#19b5b8',
    deepColor: '#052744',
    sunElevationDeg: 28,
    sunAzimuthDeg: 215,
    defaultWindKnots: 20,
    // Side-onshore blowing mainly +X and slightly toward shore (-Z)
    windDirectionRad: -0.22,
    cliffShadow: 0.0,
    // Swells roll mainly toward shore (-Z, i.e. -90 deg) with cross-chop
    waves: [
      makeWave(-95, 42.0, 0.72, 0.14, 0.3),
      makeWave(-82, 29.0, 0.48, 0.12, 1.7),
      makeWave(-108, 21.0, 0.32, 0.10, 2.9),
      makeWave(-72, 14.5, 0.21, 0.09, 0.8),
      makeWave(-45, 9.8, 0.13, 0.08, 4.1),
      makeWave(-125, 7.2, 0.09, 0.07, 5.2),
      makeWave(-20, 4.9, 0.055, 0.06, 2.1),
      makeWave(-155, 3.4, 0.035, 0.05, 3.6),
    ],
    challenges: [
      { id: 'jump-5', title: 'Jump 5 m', kind: 'height', target: 5 },
      { id: 'upwind-300', title: 'Ride 300 m upwind', kind: 'upwind', target: 300 },
      { id: 'land-720', title: 'Land a 720', kind: 'trick', match: ['720', '1080'], minGrade: 'sketchy' },
      { id: 'combo-3', title: '3x combo, clean or better', kind: 'combo', target: 3 },
    ],
  },
  'rocky-coast': {
    id: 'rocky-coast',
    name: 'Rocky Coast',
    subtitle: 'Basalt cliffs, sea stacks & heavy ocean swell',
    shoreZ: -52,
    seabedSlope: 0.12,
    shallowColor: '#157f8c',
    deepColor: '#04182b',
    sunElevationDeg: 19,
    sunAzimuthDeg: 235,
    defaultWindKnots: 25,
    windDirectionRad: -0.15,
    cliffShadow: 0.45,
    waves: [
      makeWave(-88, 54.0, 1.15, 0.15, 0.5),
      makeWave(-102, 36.0, 0.74, 0.13, 2.2),
      makeWave(-74, 24.0, 0.46, 0.11, 4.0),
      makeWave(-115, 16.0, 0.28, 0.09, 1.1),
      makeWave(-60, 11.2, 0.18, 0.08, 3.4),
      makeWave(-32, 7.6, 0.11, 0.07, 5.1),
      makeWave(-138, 5.1, 0.065, 0.06, 0.9),
      makeWave(-15, 3.6, 0.04, 0.05, 2.7),
    ],
    challenges: [
      { id: 'jump-8', title: 'Jump 8 m', kind: 'height', target: 8 },
      { id: 'upwind-500', title: 'Ride 500 m upwind', kind: 'upwind', target: 500 },
      { id: 'perfect-backroll', title: 'Land a perfect backroll', kind: 'trick', match: ['BACK ROLL'], minGrade: 'perfect' },
      { id: 'combo-4', title: '4x combo, clean or better', kind: 'combo', target: 4 },
    ],
  },
  'lagoon-reef': {
    id: 'lagoon-reef',
    name: 'Lagoon Reef',
    subtitle: 'Turquoise flat-water butter & outer reef kickers',
    shoreZ: -40,
    seabedSlope: 0.025,
    shallowColor: '#24d6c8',
    deepColor: '#07466e',
    sunElevationDeg: 42,
    sunAzimuthDeg: 195,
    defaultWindKnots: 22,
    windDirectionRad: -0.18,
    cliffShadow: 0.0,
    waves: [
      makeWave(-92, 32.0, 0.26, 0.09, 0.4),
      makeWave(-78, 21.0, 0.16, 0.08, 1.9),
      makeWave(-106, 14.0, 0.11, 0.07, 3.1),
      makeWave(-65, 9.5, 0.075, 0.06, 0.6),
      makeWave(-40, 6.8, 0.05, 0.06, 2.5),
      makeWave(-122, 4.9, 0.035, 0.05, 4.4),
      makeWave(-18, 3.5, 0.022, 0.05, 1.3),
      makeWave(-148, 2.6, 0.015, 0.04, 5.0),
    ],
    challenges: [
      { id: 'land-360', title: 'Land a 360', kind: 'trick', match: ['360', '720', '1080'], minGrade: 'sketchy' },
      { id: 'upwind-400', title: 'Ride 400 m upwind', kind: 'upwind', target: 400 },
      { id: 'jump-7', title: 'Jump 7 m', kind: 'height', target: 7 },
      { id: 'perfect-720', title: 'Land a perfect 720', kind: 'trick', match: ['720', '1080'], minGrade: 'perfect' },
    ],
  },
};

export const SPOT_LIST: SpotConfig[] = [
  SPOT_PRESETS['sandy-beach'],
  SPOT_PRESETS['rocky-coast'],
  SPOT_PRESETS['lagoon-reef'],
];
