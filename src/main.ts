/// <reference types="vite/client" />
import type { CameraMode, ControlMode, KiteThemeId, SpotId } from './types';
import { KitesurfSimulation } from './physics/simulation';
import { createDefaultControlInput } from './physics/controls';
import { InputManager } from './input/InputManager';
import { SceneController, type QualityLevel } from './scene/SceneController';
import { loadSavedKiteTheme, saveKiteTheme } from './scene/KiteThemes';
import { SoundEngine } from './audio/SoundEngine';
import { Hud, type HudMenu } from './ui/Hud';
import { loadSavedQuality, saveQuality } from './ui/graphicsPref';
import { JumpRecorder } from './replay/jumpRecorder';
import { ReplayPlayer } from './replay/replayPlayer';
import { ReplayOverlay } from './ui/ReplayOverlay';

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

  // Slow-mo replay of the session's best jump
  const recorder = new JumpRecorder();
  const player = new ReplayPlayer();
  let reopenSummary = false;
  const stopReplay = (): void => {
    if (!player.isActive()) return;
    player.stop();
    replayUi.hide();
    sceneController?.setReplayOrbit(null);
    sceneController?.resetView();
    controls.setReplayActive(false);
    controls.setPaused(false);
    controls.clearTransientInputs();
    if (reopenSummary) hudRef?.openSummary();
    reopenSummary = false;
  };
  const startReplay = (): void => {
    const clip = recorder.getBest();
    if (!clip || player.isActive()) return;
    reopenSummary = hudRef?.isSummaryOpen() ?? false;
    hudRef?.closeSummary();
    hudRef?.setOpenMenu('none');
    player.start(clip);
    replayUi.show(clip.landing);
    controls.setPaused(true);
    controls.setReplayActive(true);
  };
  const controls = new InputManager('simple', {
    isBlocked: () => (hudRef?.isTutorialOpen() || hudRef?.isSummaryOpen()) ?? false,
    onAction: (action) => {
      if (action === 'cycleCamera') cycleCamera();
      else if (action === 'toggleMenu') {
        menuOpen = menuOpen === 'none' ? 'settings' : 'none';
        hudRef?.setOpenMenu(menuOpen);
      } else if (action === 'watchReplay') {
        if (player.isActive()) stopReplay();
        else startReplay();
      } else if (action === 'exitReplay') stopReplay();
    },
  });

  const hud = new Hud(root, {
    onSpotChange: (spotId: SpotId) => {
      sim.setSpot(spotId);
      recorder.reset();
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
      recorder.reset();
      controls.clearTransientInputs();
      sceneController?.resetView();
    },
    onTutorialOpenChange: (open: boolean) => {
      controls.setPaused(open);
    },
    onSummaryOpenChange: (open: boolean) => {
      controls.setPaused(open);
    },
    onWatchReplay: startReplay,
    hasReplay: () => recorder.hasClip(),
  });
  hudRef = hud;
  const replayUi = new ReplayOverlay(root, { onExit: stopReplay });
  hud.setQuality(initialQuality);

  // Clean animation loop
  let lastTimeMs = performance.now();
  let rafId = 0;

  const frame = (nowMs: number): void => {
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(Math.max((nowMs - lastTimeMs) / 1000, 0), 0.05);
    lastTimeMs = nowMs;

    if (player.isActive()) {
      controls.update(dt, { airborne: false }); // only listens for the pad's exit buttons
      const f = player.update(dt);
      if (f) {
        sceneController?.setReplayOrbit(f.progress);
        replayUi.setSpeed(f.speed);
        sceneController?.render(f.state, sim.getSpot(), dt * f.speed);
        return;
      }
    }

    const input = controls.update(dt, { airborne: sim.getState().board.isAirborne });
    const state = sim.step(dt, input);
    recorder.record(state);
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

  if (import.meta.env.DEV) {
    // Dev helper: play a scripted jump to fill the recorder, e.g. __upwindDebug.autoJump()
    (window as unknown as { __upwindDebug?: unknown }).__upwindDebug = {
      autoJump: (): boolean => {
        const base = { ...createDefaultControlInput('simple'), sheet: 0.85 };
        const step = (inp: typeof base): void => {
          recorder.record(sim.stepFixed(1 / 60, inp));
        };
        for (let i = 0; i < 240; i++) step(base);
        for (let i = 0; i < 60; i++) step({ ...base, jumpHeld: true, sheet: 0.95 });
        step({ ...base, jumpHeld: false, jumpTriggered: true, sheet: 0.95 });
        for (let i = 0; i < 420; i++) step({ ...base, sheet: 0.9 });
        return recorder.hasClip();
      },
      startReplay,
      stopReplay,
      recorder,
    };
  }

  // Clean up on Vite HMR dispose
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      cancelAnimationFrame(rafId);
      controls.dispose();
      hud.dispose();
      replayUi.dispose();
      sound.dispose();
      sceneController?.dispose();
    });
  }
}

bootstrap();
