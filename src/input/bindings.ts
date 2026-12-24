import type { ControlInput, ControlMode, GrabType } from '../types';
import { clamp } from '../physics/vec3';

/** Discrete, edge-triggered actions that are not part of ControlInput. */
export type InputAction = 'cycleCamera' | 'toggleMenu' | 'watchReplay' | 'exitReplay';

/** Keyboard codes for one-shot / global actions (single source of truth). */
export const KEY_BINDINGS = {
  steerLeft: ['KeyA', 'ArrowLeft'],
  steerRight: ['KeyD', 'ArrowRight'],
  sheetIn: ['KeyW', 'ArrowUp'],
  sheetOut: ['KeyS', 'ArrowDown'],
  carveLeft: ['KeyQ'],
  carveRight: ['KeyE'],
  rollModifier: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
  grabIndy: ['KeyF'],
  grabTail: ['KeyG'],
  grabNose: ['KeyH'],
  relaunch: ['KeyR'],
  boardThrow: ['KeyT', 'KeyB'],
  jibe: ['KeyX'],
  cycleCamera: ['KeyC'],
  watchReplay: ['KeyV'],
} as const;

/** Standard-mapping gamepad button indices (Xbox / PS / 8BitDo in XInput mode). */
export const PAD_BUTTON = {
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  Select: 8,
  Start: 9,
  L3: 10,
  R3: 11,
} as const;

export const STICK_DEADZONE = 0.15;
export const TRIGGER_DEADZONE = 0.05;
export const SHEET_RATE = 0.78;
export const MIN_SHEET = 0.1;
export const MAX_SHEET = 1.0;

/**
 * Radial deadzone for a stick, rescaled so output starts at 0 right outside
 * the deadzone and reaches 1 at full deflection. Returns [x, y].
 */
export function applyRadialDeadzone(
  x: number,
  y: number,
  deadzone = STICK_DEADZONE,
): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag <= deadzone || mag === 0) return [0, 0];
  const scaled = Math.min(1, (mag - deadzone) / (1 - deadzone));
  const k = scaled / mag;
  return [x * k, y * k];
}

/** Single-axis deadzone with rescale. */
export function applyDeadzone(v: number, deadzone = STICK_DEADZONE): number {
  const a = Math.abs(v);
  if (a <= deadzone) return 0;
  return Math.sign(v) * Math.min(1, (a - deadzone) / (1 - deadzone));
}

/** Minimal gamepad snapshot so mapping stays pure and testable. */
export interface PadSnapshot {
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value: number }[];
}

export interface PadIntent {
  /** Left stick X, deadzoned, -1..1 */
  steer: number;
  /** Net sheet rate -1 (out) .. +1 (in) from the triggers */
  sheetRate: number;
  /** Right stick X: carve (ground) / spin (air), -1..1 */
  rightX: number;
  /** Right stick Y: flip (air), +1 = frontflip (stick up), -1 = backflip */
  rightY: number;
  jumpHeld: boolean;
  grab: GrabType;
  /** Raw held state of edge-detected buttons (edges computed by the controller) */
  jibe: boolean;
  boardThrow: boolean;
  relaunch: boolean;
  cycleCamera: boolean;
  toggleMenu: boolean;
  /** Right stick click: watch the best jump (B exits it) */
  replay: boolean;
}

function btn(p: PadSnapshot, i: number): { pressed: boolean; value: number } {
  return p.buttons[i] ?? { pressed: false, value: 0 };
}

function trigger(p: PadSnapshot, i: number): number {
  const b = btn(p, i);
  const v = b.value > 0 ? b.value : b.pressed ? 1 : 0;
  return v <= TRIGGER_DEADZONE ? 0 : v;
}

/** Pure mapping from a standard-mapping gamepad snapshot to intents. */
export function mapGamepad(p: PadSnapshot): PadIntent {
  const steer = applyDeadzone(p.axes[0] ?? 0);
  const [rx, ryRaw] = applyRadialDeadzone(p.axes[2] ?? 0, p.axes[3] ?? 0);
  // Gamepad Y is +1 when pushed down; flip so stick up = +1 (frontflip).
  const rightY = ryRaw === 0 ? 0 : -ryRaw;
  const sheetRate = clamp(trigger(p, PAD_BUTTON.RT) - trigger(p, PAD_BUTTON.LT), -1, 1);

  let grab: GrabType = 'none';
  if (btn(p, PAD_BUTTON.X).pressed) grab = 'indy';
  else if (btn(p, PAD_BUTTON.Y).pressed) grab = 'tail';

  return {
    steer,
    sheetRate,
    rightX: rx,
    rightY,
    jumpHeld: btn(p, PAD_BUTTON.A).pressed,
    grab,
    jibe: btn(p, PAD_BUTTON.B).pressed,
    boardThrow: btn(p, PAD_BUTTON.LB).pressed || btn(p, PAD_BUTTON.RB).pressed,
    relaunch: false,
    cycleCamera: btn(p, PAD_BUTTON.Select).pressed,
    toggleMenu: btn(p, PAD_BUTTON.Start).pressed,
    replay: btn(p, PAD_BUTTON.R3).pressed,
  };
}

/** Air rotation intent resolved for the sim. Never touches kite steer. */
export interface AirRotation {
  rollModifier: boolean;
  spin: number;
  flip: number;
}

const ROT_THRESHOLD = 0.08;

/**
 * Keyboard: while airborne, A/D and W/S always mean spin/flip (Shift is an alias
 * that also works on the ground). Kite steer is not fed while rotating.
 */
export function resolveKeyboardRotation(
  airborne: boolean,
  shiftHeld: boolean,
  sheetIn: boolean,
  sheetOut: boolean,
  left = false,
  right = false,
): { rollModifier: boolean; spin: number; flip: number; sheetDelta: number } {
  const rollModifier = shiftHeld || airborne;
  const axis = (sheetIn ? 1 : 0) - (sheetOut ? 1 : 0);
  return {
    rollModifier,
    spin: rollModifier ? (right ? 1 : 0) - (left ? 1 : 0) : 0,
    flip: rollModifier ? axis : 0,
    sheetDelta: rollModifier ? 0 : axis,
  };
}

/**
 * Gamepad: airborne + right stick deflected => rotation (X = spin, Y = flip).
 * The left stick keeps steering the kite independently.
 */
export function resolvePadRotation(
  airborne: boolean,
  rightX: number,
  rightY: number,
): AirRotation {
  if (airborne && (Math.abs(rightX) > ROT_THRESHOLD || Math.abs(rightY) > ROT_THRESHOLD)) {
    return { rollModifier: true, spin: rightX, flip: rightY };
  }
  return { rollModifier: false, spin: 0, flip: 0 };
}

export function stepSheet(target: number, rate: number, dt: number): number {
  return clamp(target + rate * SHEET_RATE * dt, MIN_SHEET, MAX_SHEET);
}

export type { ControlInput, ControlMode };
