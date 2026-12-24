import './styles.css';
import { TutorialOverlay } from './TutorialOverlay';
import { ScorePill } from './ScorePill';
import { TrickFeed } from './TrickFeed';
import { ChallengePill } from './ChallengePill';
import { ChallengeTracker, type ChallengeProgress } from '../game/challenges';
import { WIPEOUT_BANNER, bannerLingerMs } from './bannerState';
import { SummaryPanel, type SummaryData } from './SummaryPanel';
import { EMPTY_STATS, type LandingInfo, type SessionExtras, type SessionStats } from './sessionTypes';
import { findNewBests, loadBests, recordSession, sessionValues } from './highscores';
import type {
  CameraMode,
  ControlMode,
  KiteThemeId,
  SimulationState,
  SpotId,
  TrickCallout,
} from '../types';
import type { QualityLevel } from '../scene/SceneController';
import { SPOT_LIST } from '../spots/presets';
import { DEFAULT_KITE_THEME, KITE_THEMES, KITE_THEME_LIST } from '../scene/KiteThemes';

export type HudMenu = 'none' | 'settings' | 'controls';

export interface HudCallbacks {
  onSpotChange: (spotId: SpotId) => void;
  onKiteThemeChange: (themeId: KiteThemeId) => void;
  onWindChange: (windKnots: number) => void;
  onControlModeChange: (mode: ControlMode) => void;
  onCameraModeChange: (mode: CameraMode) => void;
  onQualityChange: (level: QualityLevel) => void;
  onSoundToggle: (enabled: boolean) => void;
  onResetRider: () => void;
  onTutorialOpenChange?: (open: boolean) => void;
  /** Fired when the session summary opens or closes (pause input while open). */
  onSummaryOpenChange?: (open: boolean) => void;
  /** Slow-mo replay of the best jump: trigger + availability (button is hidden without a clip). */
  onWatchReplay?: () => void;
  hasReplay?: () => boolean;
}

const CAMERA_OPTIONS: ReadonlyArray<{ id: CameraMode; label: string }> = [
  { id: 'chase', label: 'Chase' },
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'pov', label: 'POV' },
  { id: 'kite', label: 'Kite' },
];

const CONTROL_KEYS: ReadonlyArray<{ keys: string; action: string }> = [
  { keys: 'A / D', action: 'Steer kite' },
  { keys: 'W / S', action: 'Power / depower' },
  { keys: 'Q / E', action: 'Carve left / right' },
  { keys: 'X', action: '180° carving jibe' },
  { keys: 'Space', action: 'Load & pop' },
  { keys: 'Shift + A/D', action: '360° / 720° rolls' },
  { keys: 'Shift + W/S', action: 'Front / backflip' },
  { keys: 'T', action: 'Board throw & catch' },
  { keys: 'F / G / H', action: 'Board grabs' },
  { keys: 'R / C', action: 'Relaunch / camera' },
  { keys: 'V', action: 'Watch best jump' },
  { keys: 'Tab', action: 'Session summary' },
];

const BANNER_LINGER_MS = 1600;
const WIND_MIN = 10;
const WIND_MAX = 35;

const RADAR_CX = 58;
const RADAR_CY = 54;
const RADAR_R = 44;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function formatTrickBanner(trick: TrickCallout): string {
  const label = trick.label.toUpperCase();
  if (trick.heightM >= 0.5) {
    return `${label} · ${trick.heightM.toFixed(1)} m`;
  }
  return label;
}

export class Hud {
  private readonly root: HTMLDivElement;
  private readonly tutorial: TutorialOverlay;
  private readonly callbacks: HudCallbacks;

  private readonly speedValueEl: HTMLSpanElement;
  private readonly windValueEl: HTMLSpanElement;
  private readonly bestJumpValueEl: HTMLSpanElement;
  private readonly bannerEl: HTMLDivElement;
  private readonly scorePill = new ScorePill();
  private readonly trickFeed = new TrickFeed();
  private readonly challengePill = new ChallengePill();
  private challenges: ChallengeTracker | null = null;
  private lastSimTime = 0;
  private summary: SummaryPanel | null = null;
  private lastState: (SimulationState & SessionExtras) | null = null;
  private bestTrick = { name: '', points: 0 };
  private lastJumpCount = 0;
  private debugStats: SessionStats | null = null;
  private debugTotal: number | null = null;

  private readonly radarDotEl: SVGCircleElement;
  private readonly radarLineEl: SVGLineElement;
  private readonly sheetFillEl: HTMLDivElement;

  private readonly topRightEl: HTMLDivElement;
  private readonly controlsBtnEl: HTMLButtonElement;
  private readonly settingsBtnEl: HTMLButtonElement;
  private readonly settingsPopoverEl: HTMLDivElement;
  private readonly controlsPopoverEl: HTMLDivElement;

  private readonly spotButtons = new Map<SpotId, HTMLButtonElement>();
  private readonly kiteThemeButtons = new Map<KiteThemeId, HTMLButtonElement>();
  private readonly kiteThemeNameEl: HTMLSpanElement;
  private readonly cameraButtons = new Map<CameraMode, HTMLButtonElement>();
  private readonly controlModeButtons = new Map<ControlMode, HTMLButtonElement>();
  private readonly qualityButtons = new Map<QualityLevel, HTMLButtonElement>();
  private readonly windSliderEl: HTMLInputElement;
  private readonly windSliderFillEl: HTMLDivElement;
  private readonly windSliderValEl: HTMLSpanElement;
  private readonly soundRowEl: HTMLButtonElement;
  private readonly soundStatusEl: HTMLSpanElement;

  private openMenu: HudMenu = 'none';
  private soundEnabled = false;
  private isDraggingWind = false;

  // Cached render values to avoid unnecessary DOM writes at 60fps
  private lastSpeedText = '';
  private lastWindText = '';
  private lastBestJumpText = '';
  private lastBannerText = '';
  private lastBannerVisible = false;
  private bannerHideAtMs = 0;
  private lastSpotId: SpotId | null = null;
  private lastKiteThemeId: KiteThemeId | null = null;
  private lastCameraMode: CameraMode | null = null;
  private lastControlMode: ControlMode | null = null;
  private lastSoundState: boolean | null = null;
  private lastWindSliderKnots = -1;

  private readonly handleDocPointerDown: (e: PointerEvent) => void;
  private readonly handleDocKeyDown: (e: KeyboardEvent) => void;

  constructor(container: HTMLElement, callbacks: HudCallbacks) {
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'upwind-hud';

    // 1. Top-left Telemetry Pill
    const telemetry = document.createElement('div');
    telemetry.className = 'hud-telemetry';

    const speedMetric = this.createMetric('Speed', '0.0 kt');
    this.speedValueEl = speedMetric.valueEl;

    const windMetric = this.createMetric('Wind', '20 kt');
    this.windValueEl = windMetric.valueEl;

    const jumpMetric = this.createMetric('Best', '—');
    this.bestJumpValueEl = jumpMetric.valueEl;

    telemetry.append(
      speedMetric.el,
      this.createMetricDivider(),
      windMetric.el,
      this.createMetricDivider(),
      jumpMetric.el
    );

    const topLeft = document.createElement('div');
    topLeft.className = 'hud-top-left';
    topLeft.append(telemetry, this.scorePill.el, this.challengePill.el);

    // 2. Top-center Trick / Crash Banner
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'hud-banner';
    this.bannerEl.setAttribute('aria-live', 'polite');

    // 3. Bottom-left Compact Wind Window Radar
    const radar = document.createElement('div');
    radar.className = 'hud-radar';
    radar.setAttribute('aria-label', 'Wind window radar');

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 116 60');
    svg.setAttribute('class', 'hud-radar-svg');

    // Subtle power zone inner semicircle
    const powerR = RADAR_R * 0.56;
    const powerZone = document.createElementNS(svgNS, 'path');
    powerZone.setAttribute(
      'd',
      `M ${RADAR_CX - powerR} ${RADAR_CY} A ${powerR} ${powerR} 0 0 1 ${RADAR_CX + powerR} ${RADAR_CY} Z`
    );
    powerZone.setAttribute('fill', 'rgba(255, 255, 255, 0.055)');
    svg.appendChild(powerZone);

    // Outer 9–12–3 wind window arc
    const outerArc = document.createElementNS(svgNS, 'path');
    outerArc.setAttribute(
      'd',
      `M ${RADAR_CX - RADAR_R} ${RADAR_CY} A ${RADAR_R} ${RADAR_R} 0 0 1 ${RADAR_CX + RADAR_R} ${RADAR_CY}`
    );
    outerArc.setAttribute('fill', 'none');
    outerArc.setAttribute('stroke', 'rgba(255, 255, 255, 0.16)');
    outerArc.setAttribute('stroke-width', '1.2');
    outerArc.setAttribute('stroke-linecap', 'round');
    svg.appendChild(outerArc);

    // Horizon baseline
    const baseline = document.createElementNS(svgNS, 'line');
    baseline.setAttribute('x1', String(RADAR_CX - RADAR_R));
    baseline.setAttribute('y1', String(RADAR_CY));
    baseline.setAttribute('x2', String(RADAR_CX + RADAR_R));
    baseline.setAttribute('y2', String(RADAR_CY));
    baseline.setAttribute('stroke', 'rgba(255, 255, 255, 0.08)');
    baseline.setAttribute('stroke-width', '1');
    svg.appendChild(baseline);

    // 12 o'clock tick
    const zenithTick = document.createElementNS(svgNS, 'line');
    zenithTick.setAttribute('x1', String(RADAR_CX));
    zenithTick.setAttribute('y1', String(RADAR_CY - RADAR_R - 2));
    zenithTick.setAttribute('x2', String(RADAR_CX));
    zenithTick.setAttribute('y2', String(RADAR_CY - RADAR_R + 3));
    zenithTick.setAttribute('stroke', 'rgba(255, 255, 255, 0.28)');
    zenithTick.setAttribute('stroke-width', '1.1');
    zenithTick.setAttribute('stroke-linecap', 'round');
    svg.appendChild(zenithTick);

    // Subtle tether line from rider to kite
    this.radarLineEl = document.createElementNS(svgNS, 'line');
    this.radarLineEl.setAttribute('x1', String(RADAR_CX));
    this.radarLineEl.setAttribute('y1', String(RADAR_CY));
    this.radarLineEl.setAttribute('x2', String(RADAR_CX));
    this.radarLineEl.setAttribute('y2', String(RADAR_CY - RADAR_R));
    this.radarLineEl.setAttribute('stroke', 'rgba(255, 255, 255, 0.14)');
    this.radarLineEl.setAttribute('stroke-width', '1');
    svg.appendChild(this.radarLineEl);

    // Live Core yellow kite dot
    this.radarDotEl = document.createElementNS(svgNS, 'circle');
    this.radarDotEl.setAttribute('cx', String(RADAR_CX));
    this.radarDotEl.setAttribute('cy', String(RADAR_CY - RADAR_R));
    this.radarDotEl.setAttribute('r', '4');
    this.radarDotEl.setAttribute('fill', '#FFD200');
    svg.appendChild(this.radarDotEl);

    const sheetTrack = document.createElement('div');
    sheetTrack.className = 'hud-sheet-track';
    this.sheetFillEl = document.createElement('div');
    this.sheetFillEl.className = 'hud-sheet-fill';
    sheetTrack.appendChild(this.sheetFillEl);

    radar.append(svg, sheetTrack);

    // 4. Top-right Control Pill & Popovers
    this.topRightEl = document.createElement('div');
    this.topRightEl.className = 'hud-top-right';

    const controlPill = document.createElement('div');
    controlPill.className = 'hud-control-pill';

    this.controlsBtnEl = document.createElement('button');
    this.controlsBtnEl.type = 'button';
    this.controlsBtnEl.className = 'hud-icon-btn';
    this.controlsBtnEl.setAttribute('aria-label', 'Controls');
    this.controlsBtnEl.setAttribute('aria-expanded', 'false');
    this.controlsBtnEl.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.25"/><path d="M6.25 6.2a1.85 1.85 0 0 1 3.55.7c0 1.2-1.8 1.55-1.8 2.55"/><circle cx="8" cy="11.6" r="0.5" fill="currentColor" stroke="none"/></svg>`;
    this.controlsBtnEl.addEventListener('click', () => {
      this.setOpenMenu(this.openMenu === 'controls' ? 'none' : 'controls');
    });

    this.settingsBtnEl = document.createElement('button');
    this.settingsBtnEl.type = 'button';
    this.settingsBtnEl.className = 'hud-icon-btn';
    this.settingsBtnEl.setAttribute('aria-label', 'Settings');
    this.settingsBtnEl.setAttribute('aria-expanded', 'false');
    this.settingsBtnEl.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><line x1="2.5" y1="4.5" x2="13.5" y2="4.5"/><circle cx="5.5" cy="4.5" r="1.5" fill="#1A1A1E"/><line x1="2.5" y1="8" x2="13.5" y2="8"/><circle cx="10.5" cy="8" r="1.5" fill="#1A1A1E"/><line x1="2.5" y1="11.5" x2="13.5" y2="11.5"/><circle cx="6.5" cy="11.5" r="1.5" fill="#1A1A1E"/></svg>`;
    this.settingsBtnEl.addEventListener('click', () => {
      this.setOpenMenu(this.openMenu === 'settings' ? 'none' : 'settings');
    });

    controlPill.append(this.controlsBtnEl, this.settingsBtnEl);

    // Settings Popover
    this.settingsPopoverEl = document.createElement('div');
    this.settingsPopoverEl.className = 'hud-popover hud-popover-settings';

    // Spot group
    const spotGroup = document.createElement('div');
    spotGroup.className = 'hud-group';
    const spotLabel = document.createElement('div');
    spotLabel.className = 'hud-group-label';
    spotLabel.textContent = 'Spot';
    spotGroup.appendChild(spotLabel);

    for (const spot of SPOT_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-row';
      btn.innerHTML = `<span>${spot.name}</span><span class="hud-row-dot"></span>`;
      btn.addEventListener('click', () => {
        this.callbacks.onSpotChange(spot.id);
      });
      this.spotButtons.set(spot.id, btn);
      spotGroup.appendChild(btn);
    }

    // Kite colorway marble swatch group (Clay marbles: 2 stacked radial gradients, light at 62% 30%)
    const kiteBlock = document.createElement('div');
    kiteBlock.className = 'hud-kite-block';

    const kiteHeader = document.createElement('div');
    kiteHeader.className = 'hud-kite-header';
    const kiteTitle = document.createElement('span');
    kiteTitle.className = 'hud-slider-title';
    kiteTitle.textContent = 'Kite';
    this.kiteThemeNameEl = document.createElement('span');
    this.kiteThemeNameEl.className = 'hud-kite-name';
    this.kiteThemeNameEl.textContent = KITE_THEMES[DEFAULT_KITE_THEME].name;
    kiteHeader.append(kiteTitle, this.kiteThemeNameEl);

    const marbleRow = document.createElement('div');
    marbleRow.className = 'hud-marbles';
    marbleRow.setAttribute('role', 'radiogroup');
    marbleRow.setAttribute('aria-label', 'Kite colorway');

    for (const theme of KITE_THEME_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-marble';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-label', theme.name);
      btn.setAttribute('aria-checked', 'false');
      btn.title = theme.name;
      btn.style.setProperty('--marble-base', theme.swatch);
      btn.style.setProperty('--marble-light', theme.swatchLight);
      btn.style.setProperty('--marble-shade', theme.swatchShade);
      btn.addEventListener('click', () => {
        this.callbacks.onKiteThemeChange(theme.id);
      });
      this.kiteThemeButtons.set(theme.id, btn);
      marbleRow.appendChild(btn);
    }

    kiteBlock.append(kiteHeader, marbleRow);

    // Wind slider block
    const windBlock = document.createElement('div');
    windBlock.className = 'hud-slider-block';

    const windHeader = document.createElement('div');
    windHeader.className = 'hud-slider-header';
    const windTitle = document.createElement('span');
    windTitle.className = 'hud-slider-title';
    windTitle.textContent = 'Wind';
    this.windSliderValEl = document.createElement('span');
    this.windSliderValEl.className = 'hud-slider-val';
    this.windSliderValEl.textContent = '20 kt';
    windHeader.append(windTitle, this.windSliderValEl);

    const sliderWrap = document.createElement('div');
    sliderWrap.className = 'hud-slider-wrap';

    const sliderTrack = document.createElement('div');
    sliderTrack.className = 'hud-slider-track';
    this.windSliderFillEl = document.createElement('div');
    this.windSliderFillEl.className = 'hud-slider-fill';
    sliderTrack.appendChild(this.windSliderFillEl);

    this.windSliderEl = document.createElement('input');
    this.windSliderEl.type = 'range';
    this.windSliderEl.className = 'hud-slider-input';
    this.windSliderEl.min = String(WIND_MIN);
    this.windSliderEl.max = String(WIND_MAX);
    this.windSliderEl.step = '1';
    this.windSliderEl.value = '20';
    this.windSliderEl.setAttribute('aria-label', 'Wind speed in knots');

    this.windSliderEl.addEventListener('pointerdown', () => {
      this.isDraggingWind = true;
    });
    const finishWindDrag = () => {
      this.isDraggingWind = false;
    };
    this.windSliderEl.addEventListener('pointerup', finishWindDrag);
    this.windSliderEl.addEventListener('pointercancel', finishWindDrag);
    this.windSliderEl.addEventListener('blur', finishWindDrag);
    this.windSliderEl.addEventListener('input', () => {
      const val = Number(this.windSliderEl.value);
      this.applyWindSliderVisual(val);
      this.callbacks.onWindChange(val);
    });

    sliderWrap.append(sliderTrack, this.windSliderEl);
    windBlock.append(windHeader, sliderWrap);

    // Controls mode segmented pill
    const controlsGroup = document.createElement('div');
    controlsGroup.className = 'hud-group';
    const controlsLabel = document.createElement('div');
    controlsLabel.className = 'hud-group-label';
    controlsLabel.textContent = 'Controls';
    const segWrap = document.createElement('div');
    segWrap.className = 'hud-segment-wrap';
    const seg = document.createElement('div');
    seg.className = 'hud-segment';

    for (const opt of [
      { id: 'simple' as ControlMode, label: 'Simple' },
      { id: 'pro' as ControlMode, label: 'Pro' },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-segment-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.callbacks.onControlModeChange(opt.id);
      });
      this.controlModeButtons.set(opt.id, btn);
      seg.appendChild(btn);
    }
    segWrap.appendChild(seg);
    controlsGroup.append(controlsLabel, segWrap);

    // Graphics quality segmented pill
    const graphicsGroup = document.createElement('div');
    graphicsGroup.className = 'hud-group';
    const graphicsLabel = document.createElement('div');
    graphicsLabel.className = 'hud-group-label';
    graphicsLabel.textContent = 'Graphics';
    const gfxWrap = document.createElement('div');
    gfxWrap.className = 'hud-segment-wrap';
    const gfxSeg = document.createElement('div');
    gfxSeg.className = 'hud-segment';
    for (const opt of [
      { id: 'high' as QualityLevel, label: 'High' },
      { id: 'low' as QualityLevel, label: 'Low' },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-segment-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.setQuality(opt.id);
        this.callbacks.onQualityChange(opt.id);
      });
      this.qualityButtons.set(opt.id, btn);
      gfxSeg.appendChild(btn);
    }
    gfxWrap.appendChild(gfxSeg);
    graphicsGroup.append(graphicsLabel, gfxWrap);

    // Camera group
    const cameraGroup = document.createElement('div');
    cameraGroup.className = 'hud-group';
    const cameraLabel = document.createElement('div');
    cameraLabel.className = 'hud-group-label';
    cameraLabel.textContent = 'Camera';
    cameraGroup.appendChild(cameraLabel);

    for (const cam of CAMERA_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-row';
      btn.innerHTML = `<span>${cam.label}</span><span class="hud-row-dot"></span>`;
      btn.addEventListener('click', () => {
        this.callbacks.onCameraModeChange(cam.id);
      });
      this.cameraButtons.set(cam.id, btn);
      cameraGroup.appendChild(btn);
    }

    // Sound & Reset actions
    const actionsGroup = document.createElement('div');
    actionsGroup.className = 'hud-group';

    this.soundRowEl = document.createElement('button');
    this.soundRowEl.type = 'button';
    this.soundRowEl.className = 'hud-row';
    const soundLeft = document.createElement('span');
    soundLeft.className = 'hud-row-left';
    soundLeft.innerHTML = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2h2.4l3.3-2.7v9L4.9 9.8H2.5z"/><path d="M10.8 5.6a3.4 3.4 0 0 1 0 4.8"/><path d="M12.7 3.8a6 6 0 0 1 0 8.4"/></svg><span>Sound</span>`;
    this.soundStatusEl = document.createElement('span');
    this.soundStatusEl.className = 'hud-row-value';
    this.soundStatusEl.textContent = 'Off';
    this.soundRowEl.append(soundLeft, this.soundStatusEl);
    this.soundRowEl.addEventListener('click', () => {
      this.callbacks.onSoundToggle(!this.soundEnabled);
    });

    const summaryRow = document.createElement('button');
    summaryRow.type = 'button';
    summaryRow.className = 'hud-row';
    const summaryLeft = document.createElement('span');
    summaryLeft.className = 'hud-row-left';
    summaryLeft.innerHTML = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13V8.5"/><path d="M8 13V3.5"/><path d="M13 13V6.5"/></svg><span>Session summary</span>`;
    const summaryKey = document.createElement('span');
    summaryKey.className = 'hud-row-value';
    summaryKey.textContent = 'Tab';
    summaryRow.append(summaryLeft, summaryKey);
    summaryRow.addEventListener('click', () => {
      this.setOpenMenu('none');
      this.openSummary();
    });

    const resetRow = document.createElement('button');
    resetRow.type = 'button';
    resetRow.className = 'hud-row';
    const resetLeft = document.createElement('span');
    resetLeft.className = 'hud-row-left';
    resetLeft.innerHTML = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4L2.8 6.4"/><path d="M2.8 3.2v3.2H6"/></svg><span>Reset rider</span>`;
    resetRow.appendChild(resetLeft);
    resetRow.addEventListener('click', () => {
      this.setOpenMenu('none');
      this.callbacks.onResetRider();
    });

    actionsGroup.append(this.soundRowEl, summaryRow, resetRow);

    this.settingsPopoverEl.append(
      spotGroup,
      this.createDivider(),
      kiteBlock,
      this.createDivider(),
      windBlock,
      this.createDivider(),
      controlsGroup,
      this.createDivider(),
      graphicsGroup,
      this.createDivider(),
      cameraGroup,
      this.createDivider(),
      actionsGroup
    );

    // Controls Quick Reference Popover
    this.controlsPopoverEl = document.createElement('div');
    this.controlsPopoverEl.className = 'hud-popover hud-popover-controls';

    const keyList = document.createElement('div');
    keyList.className = 'hud-key-list';
    for (const item of CONTROL_KEYS) {
      const row = document.createElement('div');
      row.className = 'hud-key-row';
      row.innerHTML = `<span class="hud-key-cap">${item.keys}</span><span class="hud-key-action">${item.action}</span>`;
      keyList.appendChild(row);
    }
    const tutorialRow = document.createElement('button');
    tutorialRow.type = 'button';
    tutorialRow.className = 'hud-row';
    tutorialRow.style.marginTop = '4px';
    tutorialRow.innerHTML = `<span>Replay tutorial</span>`;
    tutorialRow.addEventListener('click', () => {
      this.setOpenMenu('none');
      this.tutorial.open();
    });

    this.controlsPopoverEl.append(keyList, this.createDivider(), tutorialRow);

    this.topRightEl.append(
      controlPill,
      this.settingsPopoverEl,
      this.controlsPopoverEl
    );

    this.root.append(topLeft, this.bannerEl, this.trickFeed.el, radar, this.topRightEl);
    this.tutorial = new TutorialOverlay(this.root, (open) => {
      this.callbacks.onTutorialOpenChange?.(open);
    });
    container.appendChild(this.root);

    this.summary = new SummaryPanel(this.root, {
      onClose: () => this.closeSummary(),
      onEndSession: () => this.endSession(),
      onWatchReplay: () => this.callbacks.onWatchReplay?.(),
    });
    if (import.meta.env.DEV) {
      (window as unknown as { __upwindHud?: Hud }).__upwindHud = this;
    }

    // Close popovers on outside click or Escape
    this.handleDocPointerDown = (e: PointerEvent) => {
      if (this.openMenu === 'none') return;
      const target = e.target as Node | null;
      if (target && !this.topRightEl.contains(target)) {
        this.setOpenMenu('none');
      }
    };
    this.handleDocKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Tab' && !e.repeat && !this.summary?.isOpen() && !this.tutorial.isOpen()) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault();
          this.openSummary();
          return;
        }
      }
      if (e.key === 'Escape' && this.openMenu !== 'none') {
        this.setOpenMenu('none');
      }
    };
    document.addEventListener('pointerdown', this.handleDocPointerDown);
    document.addEventListener('keydown', this.handleDocKeyDown);
  }

  public isTutorialOpen(): boolean {
    return this.tutorial.isOpen();
  }

  public isSummaryOpen(): boolean {
    return this.summary?.isOpen() ?? false;
  }

  public openSummary(): void {
    if (!this.summary || !this.lastState) return;
    this.setOpenMenu('none');
    const wasOpen = this.summary.isOpen();
    this.summary.show(this.buildSummaryData(this.lastState));
    if (!wasOpen) this.callbacks.onSummaryOpenChange?.(true);
  }

  public closeSummary(): void {
    if (!this.summary?.isOpen()) return;
    this.summary.hide();
    this.callbacks.onSummaryOpenChange?.(false);
  }

  /** Save personal bests for this spot, then start a fresh session. */
  private endSession(): void {
    const st = this.lastState;
    if (st) {
      const stats = this.currentStats(st);
      recordSession(st.spotId, sessionValues(stats, this.debugTotal ?? st.totalScore ?? 0));
    }
    this.bestTrick = { name: '', points: 0 };
    this.debugStats = null;
    this.debugTotal = null;
    this.closeSummary();
    this.callbacks.onResetRider();
  }

  private currentStats(st: SimulationState & SessionExtras): SessionStats {
    if (this.debugStats) return this.debugStats;
    if (st.sessionStats) return st.sessionStats;
    return { ...EMPTY_STATS, bestHeightM: st.bestJumpM };
  }

  private buildSummaryData(st: SimulationState & SessionExtras): SummaryData {
    const stats = this.currentStats(st);
    const total = this.debugTotal ?? st.totalScore ?? 0;
    const bests = loadBests(st.spotId);
    const spot = SPOT_LIST.find((sp) => sp.id === st.spotId);
    return {
      spotName: spot?.name ?? st.spotId,
      stats,
      totalScore: total,
      bestTrickName: this.bestTrick.name,
      bests,
      newBests: findNewBests(sessionValues(stats, total), bests),
      challenges: this.challengeSnapshot(st),
      canReplay: this.callbacks.hasReplay?.() ?? false,
    };
  }

  private challengeInput(extras: SimulationState & SessionExtras) {
    return {
      stats: this.currentStats(extras),
      totalScore: this.debugTotal ?? extras.totalScore ?? 0,
      combo: extras.combo ?? 0,
    };
  }

  private spotChallenges(spotId: string) {
    return SPOT_LIST.find((sp) => sp.id === spotId)?.challenges ?? [];
  }

  private updateChallenges(state: SimulationState, extras: SimulationState & SessionExtras): void {
    const spotId = state.spotId;
    if (!this.challenges || this.challenges.getSpotId() !== spotId) {
      this.challenges = new ChallengeTracker(spotId, this.spotChallenges(spotId));
    } else if (state.time < this.lastSimTime) {
      this.challenges.resetSession();
    }
    this.lastSimTime = state.time;
    const input = this.challengeInput(extras);
    for (const def of this.challenges.update(input, extras.lastLanding)) {
      this.trickFeed.pushChallenge(def.title);
    }
    this.challengePill.update(this.challenges.snapshot(input));
  }

  /** Challenge progress for the summary block. */
  private challengeSnapshot(st: SimulationState & SessionExtras): ChallengeProgress[] {
    return this.challenges?.snapshot(this.challengeInput(st)) ?? [];
  }

  /** Dev helpers (exposed as window.__upwindHud in dev builds). */
  public debugLanding(landing: LandingInfo): void {
    this.trickFeed.push(landing);
  }

  public debugChallenge(title = 'Jump 8 m'): void {
    this.trickFeed.pushChallenge(title);
  }

  public debugSession(stats: SessionStats, totalScore?: number): void {
    this.debugStats = stats;
    this.debugTotal = totalScore ?? null;
  }

  /** Reflect the active graphics preset in the settings control. */
  public setQuality(level: QualityLevel): void {
    for (const [id, btn] of this.qualityButtons) {
      btn.classList.toggle('is-active', id === level);
      btn.setAttribute('aria-pressed', String(id === level));
    }
  }

  public setOpenMenu(menu: HudMenu): void {
    this.openMenu = menu;
    this.settingsPopoverEl.classList.toggle('is-open', menu === 'settings');
    this.controlsPopoverEl.classList.toggle('is-open', menu === 'controls');
    this.settingsBtnEl.classList.toggle('is-active', menu === 'settings');
    this.controlsBtnEl.classList.toggle('is-active', menu === 'controls');
    this.settingsBtnEl.setAttribute('aria-expanded', String(menu === 'settings'));
    this.controlsBtnEl.setAttribute('aria-expanded', String(menu === 'controls'));
  }

  public update(
    state: SimulationState,
    cameraMode: CameraMode,
    controlMode: ControlMode,
    soundEnabled: boolean,
    kiteThemeId: KiteThemeId = DEFAULT_KITE_THEME
  ): void {
    this.soundEnabled = soundEnabled;
    this.lastState = state as SimulationState & SessionExtras;

    // 1. Telemetry pill
    const speedText = `${Math.max(0, state.board.speedKnots).toFixed(1)} kt`;
    if (speedText !== this.lastSpeedText) {
      this.lastSpeedText = speedText;
      this.speedValueEl.textContent = speedText;
    }

    const windRounded = Math.round(state.windKnots);
    const windText = `${windRounded} kt`;
    if (windText !== this.lastWindText) {
      this.lastWindText = windText;
      this.windValueEl.textContent = windText;
    }

    const bestJumpText =
      state.bestJumpM >= 0.3 ? `${state.bestJumpM.toFixed(1)} m` : '—';
    if (bestJumpText !== this.lastBestJumpText) {
      this.lastBestJumpText = bestJumpText;
      this.bestJumpValueEl.textContent = bestJumpText;
    }

    const extras = state as SimulationState & SessionExtras;
    this.scorePill.update(extras.totalScore ?? 0, extras.combo ?? 1);
    this.trickFeed.update(extras.lastLanding);
    this.trackSession(extras);
    this.updateChallenges(state, extras);

    // 2. Trick / crash banner: live while airborne, lingers briefly after, then fades
    const nowMs = performance.now();
    const airborne =
      state.board.isAirborne ||
      state.rider.posture === 'airborne' ||
      state.rider.posture === 'grabbing';
    let liveText = '';
    if (state.rider.posture === 'crashing') {
      liveText = WIPEOUT_BANNER;
    } else if (state.activeTrick && airborne) {
      liveText = formatTrickBanner(state.activeTrick);
    }

    if (liveText) {
      this.bannerHideAtMs = Infinity;
      if (liveText !== this.lastBannerText) {
        this.lastBannerText = liveText;
        this.bannerEl.textContent = liveText;
      }
    } else if (this.bannerHideAtMs === Infinity) {
      // Live text just ended (landed, or stale callout): start the linger timer
      this.bannerHideAtMs = nowMs + bannerLingerMs(this.lastBannerText, BANNER_LINGER_MS);
    }
    const bannerVisible = nowMs < this.bannerHideAtMs;
    if (bannerVisible !== this.lastBannerVisible) {
      this.lastBannerVisible = bannerVisible;
      this.bannerEl.classList.toggle('is-visible', bannerVisible);
    }

    // 3. Wind window radar & bar sheeting
    let wx = clamp(state.windWindowPos.x, -1, 1);
    let wy = clamp(state.windWindowPos.y, 0, 1);
    const mag = Math.hypot(wx, wy);
    if (mag > 1) {
      wx /= mag;
      wy /= mag;
    }
    const dotX = (RADAR_CX + wx * RADAR_R).toFixed(1);
    const dotY = (RADAR_CY - wy * RADAR_R).toFixed(1);
    this.radarDotEl.setAttribute('cx', dotX);
    this.radarDotEl.setAttribute('cy', dotY);
    this.radarLineEl.setAttribute('x2', dotX);
    this.radarLineEl.setAttribute('y2', dotY);

    const sheetPct = clamp(state.rider.barSheeting, 0, 1) * 100;
    this.sheetFillEl.style.width = `${sheetPct.toFixed(1)}%`;

    // 4. Settings popover sync
    if (state.spotId !== this.lastSpotId) {
      this.lastSpotId = state.spotId;
      for (const [id, btn] of this.spotButtons) {
        btn.classList.toggle('is-selected', id === state.spotId);
      }
    }

    if (kiteThemeId !== this.lastKiteThemeId) {
      this.lastKiteThemeId = kiteThemeId;
      this.kiteThemeNameEl.textContent = KITE_THEMES[kiteThemeId].name;
      for (const [id, btn] of this.kiteThemeButtons) {
        const active = id === kiteThemeId;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-checked', String(active));
      }
    }

    if (!this.isDraggingWind && windRounded !== this.lastWindSliderKnots) {
      this.applyWindSliderVisual(clamp(windRounded, WIND_MIN, WIND_MAX));
    }

    if (controlMode !== this.lastControlMode) {
      this.lastControlMode = controlMode;
      for (const [id, btn] of this.controlModeButtons) {
        btn.classList.toggle('is-active', id === controlMode);
      }
    }

    if (cameraMode !== this.lastCameraMode) {
      this.lastCameraMode = cameraMode;
      for (const [id, btn] of this.cameraButtons) {
        btn.classList.toggle('is-selected', id === cameraMode);
      }
    }

    if (soundEnabled !== this.lastSoundState) {
      this.lastSoundState = soundEnabled;
      this.soundStatusEl.textContent = soundEnabled ? 'On' : 'Off';
      this.soundStatusEl.classList.toggle('is-on', soundEnabled);
    }
  }

  private trackSession(extras: SessionExtras): void {
    const landing = extras.lastLanding;
    if (landing && landing.grade !== 'crash' && landing.points > this.bestTrick.points) {
      this.bestTrick = { name: landing.trickName, points: landing.points };
    }
    const jumps = extras.sessionStats?.jumps ?? 0;
    if (jumps < this.lastJumpCount) this.bestTrick = { name: '', points: 0 };
    this.lastJumpCount = jumps;
  }

  public dispose(): void {
    document.removeEventListener('pointerdown', this.handleDocPointerDown);
    document.removeEventListener('keydown', this.handleDocKeyDown);
    this.tutorial.dispose();
    this.trickFeed.dispose();
    this.challengePill.dispose();
    this.summary?.dispose();
    this.root.remove();
  }

  private applyWindSliderVisual(knots: number): void {
    const clamped = clamp(Math.round(knots), WIND_MIN, WIND_MAX);
    this.lastWindSliderKnots = clamped;
    this.windSliderEl.value = String(clamped);
    this.windSliderValEl.textContent = `${clamped} kt`;
    const pct = ((clamped - WIND_MIN) / (WIND_MAX - WIND_MIN)) * 100;
    this.windSliderFillEl.style.width = `${pct.toFixed(1)}%`;
  }

  private createMetric(
    label: string,
    initialValue: string
  ): { el: HTMLDivElement; valueEl: HTMLSpanElement } {
    const el = document.createElement('div');
    el.className = 'hud-metric';

    const labelEl = document.createElement('span');
    labelEl.className = 'hud-metric-label';
    labelEl.textContent = label;

    const valueEl = document.createElement('span');
    valueEl.className = 'hud-metric-value';
    valueEl.textContent = initialValue;

    el.append(labelEl, valueEl);
    return { el, valueEl };
  }

  private createMetricDivider(): HTMLSpanElement {
    const el = document.createElement('span');
    el.className = 'hud-metric-divider';
    return el;
  }

  private createDivider(): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'hud-divider';
    return el;
  }
}
