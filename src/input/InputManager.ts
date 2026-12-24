import type { ControlInput, ControlMode } from '../types';
import { KeyboardController } from '../physics/controls';
import { KEY_BINDINGS, type InputAction } from './bindings';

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
  private readonly options: InputManagerOptions;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(initialMode: ControlMode = 'simple', options: InputManagerOptions = {}) {
    this.keyboard = new KeyboardController(initialMode);
    this.options = options;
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

  public isPaused(): boolean {
    return this.keyboard.isPaused();
  }

  public clearTransientInputs(): void {
    this.keyboard.clearTransientInputs();
  }

  public triggerRelaunch(): void {
    this.keyboard.triggerRelaunch();
  }

  public update(dt: number, ctx: InputContext = { airborne: false }): ControlInput {
    return this.keyboard.update(dt, ctx.airborne);
  }

  public dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDownBound);
    }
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
    }
  }
}
