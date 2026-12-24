/// <reference types="vite/client" />
import type { CameraMode, ControlMode, KiteThemeId, SpotId } from './types';
import { KitesurfSimulation } from './physics/simulation';
import { InputManager } from './input/InputManager';
import { SceneController, type QualityLevel } from './scene/SceneController';
import { loadSavedKiteTheme, saveKiteTheme } from './scene/KiteThemes';
import { SoundEngine } from './audio/SoundEngine';
import { Hud, type HudMenu } from './ui/Hud';
import { loadSavedQuality, saveQuality } from './ui/graphicsPref';

const CAMERA_CYCLE: readonly CameraMode[] = ['chase', 'cinematic', 'pov', 'kite'];

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) {
    throw new Error('Missing #app root element');
  }

  let sceneController: SceneController | null = null;
  const sound = new SoundEngine();

  const sim = new KitesurfSimulation('sandy-beach', undefined, {
    onSplash: (pos, intensity) => {
      sceneController?.triggerSplash(pos, intensity);
      sound.triggerSplash(intensity);
    },
  });

  const initialKiteTheme = loadSavedKiteTheme();
  sceneController = new SceneController(root, sim.getSpot(), initialKiteTheme);
  const initialQuality = loadSavedQuality();
  if (initialQuality !== sceneController.getQuality()) sceneController.setQuality(initialQuality);
  const cycleCamera = (): void => {
    const current = sceneController?.getCameraMode() ?? 'chase';
    const nextIdx = (CAMERA_CYCLE.indexOf(current) + 1) % CAMERA_CYCLE.length;
    sceneController?.setCameraMode(CAMERA_CYCLE[nextIdx] ?? 'chase');
  };
  let hudRef: Hud | null = null;
  let menuOpen: HudMenu = 'none';
  const controls = new InputManager('simple', {
    isBlocked: () => (hudRef?.isTutorialOpen() || hudRef?.isSummaryOpen()) ?? false,
    onAction: (action) => {
      if (action === 'cycleCamera') cycleCamera();
      else if (action === 'toggleMenu') {
        menuOpen = menuOpen === 'none' ? 'settings' : 'none';
        hudRef?.setOpenMenu(menuOpen);
      }
    },
  });

  const hud = new Hud(root, {
    onSpotChange: (spotId: SpotId) => {
      sim.setSpot(spotId);
      sceneController?.applySpot(sim.getSpot());
    },
    onKiteThemeChange: (themeId: KiteThemeId) => {
      sceneController?.setKiteTheme(themeId);
      saveKiteTheme(themeId);
    },
    onWindChange: (windKnots: number) => {
      sim.setWindKnots(windKnots);
    },
    onControlModeChange: (mode: ControlMode) => {
      controls.setMode(mode);
    },
    onCameraModeChange: (mode: CameraMode) => {
      sceneController?.setCameraMode(mode);
    },
    onQualityChange: (level: QualityLevel) => {
      sceneController?.setQuality(level);
      saveQuality(level);
    },
    onSoundToggle: (enabled: boolean) => {
      sound.setEnabled(enabled);
    },
    onResetRider: () => {
      sim.reset();
      controls.clearTransientInputs();
      sceneController?.resetView();
    },
    onTutorialOpenChange: (open: boolean) => {
      controls.setPaused(open);
    },
    onSummaryOpenChange: (open: boolean) => {
      controls.setPaused(open);
    },
  });
  hudRef = hud;
  hud.setQuality(initialQuality);

  // Clean animation loop
  let lastTimeMs = performance.now();
  let rafId = 0;

  const frame = (nowMs: number): void => {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(Math.max((nowMs - lastTimeMs) / 1000, 0), 0.05);
    lastTimeMs = nowMs;

    const input = controls.update(dt, { airborne: sim.getState().board.isAirborne });
    const state = sim.step(dt, input);
    const spot = sim.getSpot();

    sceneController?.render(state, spot, dt);
    sound.update(state);
    hud.update(
      state,
      sceneController?.getCameraMode() ?? 'chase',
      controls.getMode(),
      sound.isEnabled(),
      sceneController?.getKiteTheme() ?? initialKiteTheme,
    );
  };

  // Render initial frame immediately
  const initialState = sim.getState();
  sceneController.render(initialState, sim.getSpot(), 0.016);
  hud.update(
    initialState,
    sceneController.getCameraMode(),
    controls.getMode(),
    sound.isEnabled(),
    sceneController.getKiteTheme(),
  );

  rafId = requestAnimationFrame(frame);

  // Clean up on Vite HMR dispose
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      cancelAnimationFrame(rafId);
      controls.dispose();
      hud.dispose();
      sound.dispose();
      sceneController?.dispose();
    });
  }
}

bootstrap();
