import type { ControlInput, ControlMode } from '../types';
import { KeyboardController } from '../physics/controls';
import { KEY_BINDINGS, resolvePadRotation, type InputAction } from './bindings';
import { GamepadController, neutralPadFrame } from './gamepad';

export interface InputContext {
  /** True when the rider is clear of the water (from SimulationState.isAirborne). */
  airborne: boolean;
}

export interface InputManagerOptions {
  /** Fired for discrete actions (camera cycle, menu toggle) from any device. */
  onAction?: (action: InputAction) => void;
  /** Suppresses global key actions (e.g. tutorial open). */
  isBlocked?: () => boolean;
}

/**
 * Single entry point for raw input. Merges devices into the ControlInput the
 * simulation consumes and routes discrete UI actions to one callback.
 */
export class InputManager {
  private readonly keyboard: KeyboardController;
  private readonly gamepad: GamepadController;
  private readonly options: InputManagerOptions;
  private replayActive = false;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(initialMode: ControlMode = 'simple', options: InputManagerOptions = {}) {
    this.keyboard = new KeyboardController(initialMode);
    this.options = options;
    this.gamepad = new GamepadController();
    this.onKeyDownBound = (e) => this.handleGlobalKey(e);
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDownBound);
    }
  }

  public getMode(): ControlMode {
    return this.keyboard.getMode();
  }

  public setMode(mode: ControlMode): void {
    this.keyboard.setMode(mode);
  }

  public toggleMode(): ControlMode {
    return this.keyboard.toggleMode();
  }

  public setPaused(paused: boolean): void {
    this.keyboard.setPaused(paused);
  }

  /**
   * While a replay plays the sim is paused, but the pad keeps being polled so
   * B / right-stick click can leave it. Everything else stays neutral.
   */
  public setReplayActive(active: boolean): void {
    this.replayActive = active;
  }

  public isPaused(): boolean {
    return this.keyboard.isPaused();
  }

  public clearTransientInputs(): void {
    this.keyboard.clearTransientInputs();
  }

  public triggerRelaunch(): void {
    this.keyboard.triggerRelaunch();
  }

  public isGamepadConnected(): boolean {
    return this.gamepad.isConnected();
  }

  public update(dt: number, ctx: InputContext = { airborne: false }): ControlInput {
    const paused = this.keyboard.isPaused();
    const listening = !paused || this.replayActive;
    const pad = listening ? this.gamepad.poll() : neutralPadFrame();
    if (!listening) this.gamepad.reset();

    this.keyboard.setExternalSheetRate(pad.intent.sheetRate);
    const kb = this.keyboard.update(dt, ctx.airborne);

    if (pad.cycleCameraPressed && !this.replayActive) this.emit('cycleCamera');
    if (pad.toggleMenuPressed && !this.replayActive) this.emit('toggleMenu');
    if (this.replayActive) {
      if (pad.jibePressed || pad.replayPressed) this.emit('exitReplay');
      return kb;
    }
    if (pad.replayPressed) this.emit('watchReplay');
    if (!pad.connected) return kb;

    const i = pad.intent;
    const rot = resolvePadRotation(ctx.airborne, i.rightX, i.rightY);
    // Keep whichever steer source is deflected further (keyboard stays usable).
    const steer = Math.abs(i.steer) > Math.abs(kb.steer) ? i.steer : kb.steer;
    const padCarve = ctx.airborne ? 0 : i.rightX;
    const edge = Math.abs(padCarve) > Math.abs(kb.edge) ? padCarve : kb.edge;
    const rollModifier = kb.rollModifier || rot.rollModifier;
    const spin = Math.abs(rot.spin) > Math.abs(kb.spin) ? rot.spin : kb.spin;
    const flip = Math.abs(rot.flip) > Math.abs(kb.flip) ? rot.flip : kb.flip;

    return {
      ...kb,
      steer,
      edge,
      rollModifier,
      spin,
      flip,
      jumpHeld: kb.jumpHeld || i.jumpHeld,
      jumpTriggered: kb.jumpTriggered || pad.jumpReleased,
      grab: kb.grab !== 'none' ? kb.grab : i.grab,
      boardThrowTriggered: kb.boardThrowTriggered || pad.boardThrowPressed,
      jibeTriggered: kb.jibeTriggered || pad.jibePressed,
    };
  }

  public dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDownBound);
    }
    this.gamepad.dispose();
    this.keyboard.dispose();
  }

  private emit(action: InputAction): void {
    this.options.onAction?.(action);
  }

  private handleGlobalKey(e: KeyboardEvent): void {
    if (e.repeat || this.options.isBlocked?.()) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((KEY_BINDINGS.cycleCamera as readonly string[]).includes(e.code)) {
      this.emit('cycleCamera');
    } else if ((KEY_BINDINGS.watchReplay as readonly string[]).includes(e.code)) {
      this.emit('watchReplay');
    }
  }
}
