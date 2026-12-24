/// <reference types="vite/client" />
import type { CameraMode, ControlMode, KiteThemeId, SpotId } from './types';
import { KitesurfSimulation } from './physics/simulation';
import { KeyboardController } from './physics/controls';
import { SceneController } from './scene/SceneController';
import { loadSavedKiteTheme, saveKiteTheme } from './scene/KiteThemes';
import { SoundEngine } from './audio/SoundEngine';
import { Hud } from './ui/Hud';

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
  const controls = new KeyboardController('simple');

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
  });

  // C key cycles camera modes cleanly
  const onGlobalKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat || hud.isTutorialOpen()) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'KeyC') {
      const current = sceneController?.getCameraMode() ?? 'chase';
      const nextIdx = (CAMERA_CYCLE.indexOf(current) + 1) % CAMERA_CYCLE.length;
      const nextMode = CAMERA_CYCLE[nextIdx] ?? 'chase';
      sceneController?.setCameraMode(nextMode);
    }
  };
  window.addEventListener('keydown', onGlobalKeyDown);

  // Clean animation loop
  let lastTimeMs = performance.now();
  let rafId = 0;

  const frame = (nowMs: number): void => {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(Math.max((nowMs - lastTimeMs) / 1000, 0), 0.05);
    lastTimeMs = nowMs;

    const input = controls.update(dt);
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
      window.removeEventListener('keydown', onGlobalKeyDown);
      controls.dispose();
      hud.dispose();
      sound.dispose();
      sceneController?.dispose();
    });
  }
}

bootstrap();
