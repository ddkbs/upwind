import type { ControlInput, ControlMode, GrabType } from '../types';
import { clamp, lerp } from './vec3';
import { resolveKeyboardRotation } from '../input/bindings';

const DEFAULT_SHEET = 0.55;
const MIN_SHEET = 0.1;
const MAX_SHEET = 1.0;

/**
 * Creates a clean default ControlInput for headless tests or initial state.
 */
export function createDefaultControlInput(mode: ControlMode = 'simple'): ControlInput {
  return {
    steer: 0,
    sheet: DEFAULT_SHEET,
    edge: 0,
    jumpHeld: false,
    jumpTriggered: false,
    rollModifier: false,
    spin: 0,
    flip: 0,
    grab: 'none',
    boardThrowTriggered: false,
    jibeTriggered: false,
    relaunchTriggered: false,
    mode,
  };
}

/**
 * Keyboard input handler for UPWIND supporting Simple (assist) and Pro modes.
 * Attaches cleanly to `window` and produces a smoothed ControlInput each frame.
 */
export class KeyboardController {
  private readonly keysDown = new Set<string>();
  private mode: ControlMode = 'simple';
  private steer = 0;
  private spin = 0;
  private sheet = DEFAULT_SHEET;
  private targetSheet = DEFAULT_SHEET;
  private edge = 0;
  private pendingJumpTrigger = false;
  private pendingRelaunchTrigger = false;
  private pendingBoardThrowTrigger = false;
  private pendingJibeTrigger = false;
  private paused = false;
  /** Analog sheet rate (-1..1) fed by other devices; applied each update. */
  private externalSheetRate = 0;
  private disposed = false;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;

  constructor(initialMode: ControlMode = 'simple') {
    this.mode = initialMode;
    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onBlurBound = this.handleBlur.bind(this);

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDownBound);
      window.addEventListener('keyup', this.onKeyUpBound);
      window.addEventListener('blur', this.onBlurBound);
    }
  }

  public getMode(): ControlMode {
    return this.mode;
  }

  public setMode(mode: ControlMode): void {
    this.mode = mode;
  }

  public toggleMode(): ControlMode {
    this.mode = this.mode === 'simple' ? 'pro' : 'simple';
    return this.mode;
  }

  public setTargetSheet(sheet: number): void {
    this.targetSheet = clamp(sheet, MIN_SHEET, MAX_SHEET);
  }

  public triggerRelaunch(): void {
    this.pendingRelaunchTrigger = true;
  }

  /** Sets the analog sheet rate (-1 out .. +1 in) from non-keyboard devices. */
  public setExternalSheetRate(rate: number): void {
    this.externalSheetRate = clamp(rate, -1, 1);
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.clearTransientInputs();
    }
  }

  public clearTransientInputs(): void {
    this.keysDown.clear();
    this.pendingJumpTrigger = false;
    this.pendingRelaunchTrigger = false;
    this.pendingBoardThrowTrigger = false;
    this.pendingJibeTrigger = false;
  }

  /**
   * Advances input smoothing by dt seconds and returns the frame's ControlInput.
   * One-shot triggers (jumpTriggered, relaunchTriggered) are consumed on read.
   */
  public update(dt: number, airborne = false): ControlInput {
    const safeDt = clamp(dt, 0, 0.1);

    // Steering: A/ArrowLeft (-1) vs D/ArrowRight (+1)
    const steerLeft = this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft');
    const steerRight = this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight');
    const shiftHeld = this.keysDown.has('ShiftLeft') || this.keysDown.has('ShiftRight');
    const sheetIn = this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp');
    const sheetOut = this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown');
    const rot = resolveKeyboardRotation(
      airborne,
      shiftHeld,
      sheetIn,
      sheetOut,
      steerLeft,
      steerRight,
    );

    // While rotating (airborne or Shift), A/D feed spin and the kite is not steered.
    const targetSteer = rot.rollModifier ? 0 : (steerRight ? 1 : 0) - (steerLeft ? 1 : 0);
    this.steer = lerp(this.steer, targetSteer, clamp(safeDt * 9, 0, 1));
    if (Math.abs(this.steer) < 0.005 && targetSteer === 0) {
      this.steer = 0;
    }
    this.spin = lerp(this.spin, rot.spin, clamp(safeDt * 9, 0, 1));
    if (Math.abs(this.spin) < 0.005 && rot.spin === 0) {
      this.spin = 0;
    }

    // Sheeting: W/ArrowUp sheets in (+), S/ArrowDown sheets out (-).
    // While airborne (or with Shift held) W/S drive flips and A/D drive spin instead.
    const { rollModifier, flip, sheetDelta } = rot;
    const totalSheet = clamp(sheetDelta + this.externalSheetRate, -1, 1);
    if (totalSheet !== 0) {
      this.targetSheet = clamp(this.targetSheet + totalSheet * 0.78 * safeDt, MIN_SHEET, MAX_SHEET);
    }
    this.sheet = lerp(this.sheet, this.targetSheet, clamp(safeDt * 11, 0, 1));

    // Board carve: Q carves left (-1) vs E carves right (+1)
    const carveLeft = this.keysDown.has('KeyQ');
    const carveRight = this.keysDown.has('KeyE');
    const targetEdge = (carveRight ? 1 : 0) - (carveLeft ? 1 : 0);
    this.edge = lerp(this.edge, targetEdge, clamp(safeDt * 9, 0, 1));
    if (Math.abs(this.edge) < 0.005 && targetEdge === 0) {
      this.edge = 0;
    }

    // Space hold & release trigger
    const jumpHeld = this.keysDown.has('Space');
    const jumpTriggered = this.pendingJumpTrigger;
    this.pendingJumpTrigger = false;

    // Grabs: F = Indy, G = Tail, H = Nose
    let grab: GrabType = 'none';
    if (this.keysDown.has('KeyF')) {
      grab = 'indy';
    } else if (this.keysDown.has('KeyG')) {
      grab = 'tail';
    } else if (this.keysDown.has('KeyH')) {
      grab = 'nose';
    }

    // One-shot triggers
    const boardThrowTriggered = this.pendingBoardThrowTrigger;
    this.pendingBoardThrowTrigger = false;
    const jibeTriggered = this.pendingJibeTrigger;
    this.pendingJibeTrigger = false;
    const relaunchTriggered = this.pendingRelaunchTrigger;
    this.pendingRelaunchTrigger = false;

    return {
      steer: this.steer,
      sheet: this.sheet,
      edge: this.edge,
      jumpHeld,
      jumpTriggered,
      rollModifier,
      spin: this.spin,
      flip,
      grab,
      boardThrowTriggered,
      jibeTriggered,
      relaunchTriggered,
      mode: this.mode,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.keysDown.clear();
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDownBound);
      window.removeEventListener('keyup', this.onKeyUpBound);
      window.removeEventListener('blur', this.onBlurBound);
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.paused) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    if (e.code === 'KeyR' && !e.repeat) {
      this.pendingRelaunchTrigger = true;
    }
    if ((e.code === 'KeyT' || e.code === 'KeyB') && !e.repeat) {
      this.pendingBoardThrowTrigger = true;
    }
    if (e.code === 'KeyX' && !e.repeat) {
      this.pendingJibeTrigger = true;
    }

    this.keysDown.add(e.code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (this.paused) {
      this.keysDown.delete(e.code);
      return;
    }
    if (e.code === 'Space' && this.keysDown.has('Space')) {
      this.pendingJumpTrigger = true;
    }
    this.keysDown.delete(e.code);
  }

  private handleBlur(): void {
    this.keysDown.clear();
  }
}
