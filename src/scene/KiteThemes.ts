import type { KiteThemeId } from '../types';

export type { KiteThemeId };

export interface KiteTheme {
  id: KiteThemeId;
  name: string;
  /** Primary marble swatch color */
  swatch: string;
  /** Hue-shifted lighter rim/highlight for Clay marble */
  swatchLight: string;
  /** Hue-shifted shade for Clay marble */
  swatchShade: string;

  /** Leading edge & struts inflatable tube PBR properties */
  leColor: string;
  leRoughness: number;
  leMetalness: number;
  leClearcoat: number;
  leClearcoatRoughness: number;
  seamRingColor: string;
  reinforcementColor: string;
  collarAccentColor: string;

  /** High-res ripstop canopy texture palette */
  canopyBase: string;
  canopyBaseTop: string;
  canopyBaseBottom: string;
  canopySecondary: string;
  canopyChevron: string;
  canopyReinforcement: string;
  canopyPinstripe: string;
  canopyMarkColor: string;
  canopySubMarkColor: string;
  canopySeamColor: string;
  canopyRipstopColor: string;
  canopyRipstopFineColor: string;

  /** Canopy physical material & backlit translucency */
  canopyRoughness: number;
  canopyClearcoat: number;
  canopySheen: number;
  canopySheenColor: string;
  canopyBacklightColor: string;
  canopyBacklightBase: number;
  canopyBacklightPower: number;

  /** Technical typography markings */
  badgeTitle: string;
  badgeSubtitle: string;

  /** Control bar accents */
  barLeftFloat: string;
  barRightFloat: string;
  barLeftGrip: string;
  barQrCuff: string;
}

export const KITE_THEME_STORAGE_KEY = 'upwind_kite_theme_v1';
export const DEFAULT_KITE_THEME: KiteThemeId = 'stealth-black';

export const KITE_THEMES: Record<KiteThemeId, KiteTheme> = {
  'stealth-black': {
    id: 'stealth-black',
    name: 'Stealth Black',
    swatch: '#181A20',
    swatchLight: '#494F61',
    swatchShade: '#0C0E13',

    leColor: '#141820',
    leRoughness: 0.24,
    leMetalness: 0.26,
    leClearcoat: 0.72,
    leClearcoatRoughness: 0.16,
    seamRingColor: '#2e3543',
    reinforcementColor: '#0e1117',
    collarAccentColor: '#525b6e',

    canopyBase: '#151820',
    canopyBaseTop: '#11141b',
    canopyBaseBottom: '#1a1e28',
    canopySecondary: '#1f2430',
    canopyChevron: '#2d3445',
    canopyReinforcement: '#0c0f14',
    canopyPinstripe: '#647087',
    canopyMarkColor: 'rgba(195, 205, 222, 0.82)',
    canopySubMarkColor: 'rgba(168, 179, 198, 0.62)',
    canopySeamColor: 'rgba(182, 194, 214, 0.28)',
    canopyRipstopColor: 'rgba(220, 230, 245, 0.085)',
    canopyRipstopFineColor: 'rgba(0, 0, 0, 0.34)',

    canopyRoughness: 0.56,
    canopyClearcoat: 0.24,
    canopySheen: 0.62,
    canopySheenColor: '#8290ab',
    canopyBacklightColor: '#735c42',
    canopyBacklightBase: 0.065,
    canopyBacklightPower: 0.125,

    badgeTitle: 'UPWIND · XR10',
    badgeSubtitle: 'CARBON PRO',

    barLeftFloat: '#8a242c',
    barRightFloat: '#3a404d',
    barLeftGrip: '#6e1e25',
    barQrCuff: '#474e5c',
  },

  'core-yellow': {
    id: 'core-yellow',
    name: 'Core Yellow',
    swatch: '#FFD200',
    swatchLight: '#FFF08A',
    swatchShade: '#D99400',

    leColor: '#181b21',
    leRoughness: 0.34,
    leMetalness: 0.08,
    leClearcoat: 0.24,
    leClearcoatRoughness: 0.34,
    seamRingColor: '#262b34',
    reinforcementColor: '#12151a',
    collarAccentColor: '#ffd200',

    canopyBase: '#f4f6f9',
    canopyBaseTop: '#eceff4',
    canopyBaseBottom: '#dde3ec',
    canopySecondary: '#FFD200',
    canopyChevron: '#181b21',
    canopyReinforcement: '#181b21',
    canopyPinstripe: '#FFD200',
    canopyMarkColor: 'rgba(23, 26, 31, 0.88)',
    canopySubMarkColor: 'rgba(36, 41, 51, 0.72)',
    canopySeamColor: 'rgba(24, 27, 33, 0.32)',
    canopyRipstopColor: 'rgba(30, 38, 48, 0.065)',
    canopyRipstopFineColor: 'rgba(255, 255, 255, 0.16)',

    canopyRoughness: 0.38,
    canopyClearcoat: 0.14,
    canopySheen: 0.22,
    canopySheenColor: '#fff4c2',
    canopyBacklightColor: '#fff5d6',
    canopyBacklightBase: 0.06,
    canopyBacklightPower: 0.06,

    badgeTitle: 'UPWIND · XR10',
    badgeSubtitle: 'EXOTEX 2',

    barLeftFloat: '#e53935',
    barRightFloat: '#ffd200',
    barLeftGrip: '#d32f2f',
    barQrCuff: '#ffd200',
  },

  'aluula-gold': {
    id: 'aluula-gold',
    name: 'Aluula Gold',
    swatch: '#C8A862',
    swatchLight: '#F0D99B',
    swatchShade: '#8F6F2F',

    leColor: '#c8a862',
    leRoughness: 0.27,
    leMetalness: 0.44,
    leClearcoat: 0.42,
    leClearcoatRoughness: 0.24,
    seamRingColor: '#a68743',
    reinforcementColor: '#1b1d22',
    collarAccentColor: '#e5cb89',

    canopyBase: '#f5f6f8',
    canopyBaseTop: '#eef0f4',
    canopyBaseBottom: '#dfe3ea',
    canopySecondary: '#1c1f26',
    canopyChevron: '#c8a862',
    canopyReinforcement: '#17191f',
    canopyPinstripe: '#c8a862',
    canopyMarkColor: 'rgba(200, 168, 98, 0.9)',
    canopySubMarkColor: 'rgba(230, 234, 240, 0.72)',
    canopySeamColor: 'rgba(28, 31, 38, 0.28)',
    canopyRipstopColor: 'rgba(26, 30, 38, 0.06)',
    canopyRipstopFineColor: 'rgba(255, 246, 220, 0.15)',

    canopyRoughness: 0.35,
    canopyClearcoat: 0.2,
    canopySheen: 0.28,
    canopySheenColor: '#f2dfb0',
    canopyBacklightColor: '#f7e6bd',
    canopyBacklightBase: 0.06,
    canopyBacklightPower: 0.065,

    badgeTitle: 'UPWIND · XR10',
    badgeSubtitle: 'ALUULA D/LAB',

    barLeftFloat: '#c84b31',
    barRightFloat: '#c8a862',
    barLeftGrip: '#a83c26',
    barQrCuff: '#c8a862',
  },

  'sunset-coral': {
    id: 'sunset-coral',
    name: 'Sunset Coral',
    swatch: '#E8563A',
    swatchLight: '#FF987D',
    swatchShade: '#A92E1C',

    leColor: '#101217',
    leRoughness: 0.34,
    leMetalness: 0.12,
    leClearcoat: 0.28,
    leClearcoatRoughness: 0.32,
    seamRingColor: '#232730',
    reinforcementColor: '#0c0e12',
    collarAccentColor: '#e8563a',

    canopyBase: '#1b1e25',
    canopyBaseTop: '#161920',
    canopyBaseBottom: '#21252e',
    canopySecondary: '#e8563a',
    canopyChevron: '#292e39',
    canopyReinforcement: '#0f1116',
    canopyPinstripe: '#f27257',
    canopyMarkColor: 'rgba(246, 247, 250, 0.88)',
    canopySubMarkColor: 'rgba(246, 247, 250, 0.62)',
    canopySeamColor: 'rgba(255, 255, 255, 0.16)',
    canopyRipstopColor: 'rgba(255, 235, 225, 0.06)',
    canopyRipstopFineColor: 'rgba(0, 0, 0, 0.22)',

    canopyRoughness: 0.4,
    canopyClearcoat: 0.16,
    canopySheen: 0.3,
    canopySheenColor: '#ff8a6b',
    canopyBacklightColor: '#d95b38',
    canopyBacklightBase: 0.055,
    canopyBacklightPower: 0.075,

    badgeTitle: 'UPWIND · XR10',
    badgeSubtitle: 'APEX EDITION',

    barLeftFloat: '#e8563a',
    barRightFloat: '#2d323d',
    barLeftGrip: '#c9442b',
    barQrCuff: '#e8563a',
  },

  'glacier-ice': {
    id: 'glacier-ice',
    name: 'Glacier Ice',
    swatch: '#38B6FF',
    swatchLight: '#9BE0FF',
    swatchShade: '#1576CC',

    leColor: '#132238',
    leRoughness: 0.32,
    leMetalness: 0.14,
    leClearcoat: 0.28,
    leClearcoatRoughness: 0.3,
    seamRingColor: '#213858',
    reinforcementColor: '#0e192a',
    collarAccentColor: '#38b6ff',

    canopyBase: '#eef4fa',
    canopyBaseTop: '#e4eef8',
    canopyBaseBottom: '#d4e2f1',
    canopySecondary: '#38b6ff',
    canopyChevron: '#132238',
    canopyReinforcement: '#132238',
    canopyPinstripe: '#38b6ff',
    canopyMarkColor: 'rgba(19, 34, 56, 0.9)',
    canopySubMarkColor: 'rgba(19, 34, 56, 0.68)',
    canopySeamColor: 'rgba(19, 34, 56, 0.26)',
    canopyRipstopColor: 'rgba(19, 34, 56, 0.06)',
    canopyRipstopFineColor: 'rgba(255, 255, 255, 0.22)',

    canopyRoughness: 0.36,
    canopyClearcoat: 0.18,
    canopySheen: 0.26,
    canopySheenColor: '#a6e1ff',
    canopyBacklightColor: '#bfe9ff',
    canopyBacklightBase: 0.065,
    canopyBacklightPower: 0.065,

    badgeTitle: 'UPWIND · XR10',
    badgeSubtitle: 'GLACIER SERIES',

    barLeftFloat: '#d94848',
    barRightFloat: '#38b6ff',
    barLeftGrip: '#b83939',
    barQrCuff: '#38b6ff',
  },
};

export const KITE_THEME_LIST: readonly KiteTheme[] = [
  KITE_THEMES['stealth-black'],
  KITE_THEMES['core-yellow'],
  KITE_THEMES['aluula-gold'],
  KITE_THEMES['sunset-coral'],
  KITE_THEMES['glacier-ice'],
];

export function isKiteThemeId(value: unknown): value is KiteThemeId {
  return typeof value === 'string' && value in KITE_THEMES;
}

export function loadSavedKiteTheme(): KiteThemeId {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_KITE_THEME;
    }
    const raw = window.localStorage.getItem(KITE_THEME_STORAGE_KEY);
    return isKiteThemeId(raw) ? raw : DEFAULT_KITE_THEME;
  } catch {
    return DEFAULT_KITE_THEME;
  }
}

export function saveKiteTheme(themeId: KiteThemeId): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(KITE_THEME_STORAGE_KEY, themeId);
    }
  } catch {
    // Ignore storage quota or private mode errors
  }
}
