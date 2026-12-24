import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PAD_BUTTON,
  applyDeadzone,
  applyRadialDeadzone,
  mapGamepad,
  resolveKeyboardRotation,
  resolvePadRotation,
  type PadSnapshot,
} from '../bindings';
import { GamepadController } from '../gamepad';
import { KeyboardController } from '../../physics/controls';

function pad(axes: number[] = [0, 0, 0, 0], pressed: number[] = [], values: Record<number, number> = {}): PadSnapshot {
  const buttons = Array.from({ length: 16 }, (_, i) => ({
    pressed: pressed.includes(i) || (values[i] ?? 0) > 0.5,
    value: values[i] ?? (pressed.includes(i) ? 1 : 0),
  }));
  return { axes, buttons };
}

describe('deadzones', () => {
  it('zeroes small values and rescales the rest', () => {
    expect(applyDeadzone(0.1)).toBe(0);
    expect(applyDeadzone(-0.1)).toBe(0);
    expect(applyDeadzone(1)).toBeCloseTo(1);
    expect(applyDeadzone(-1)).toBeCloseTo(-1);
    expect(applyDeadzone(0.575)).toBeCloseTo(0.5, 2);
  });
  it('radial deadzone kills diagonal drift and caps at 1', () => {
    expect(applyRadialDeadzone(0.1, 0.1)).toEqual([0, 0]);
    const [x, y] = applyRadialDeadzone(1, 1);
    expect(Math.hypot(x, y)).toBeCloseTo(1);
  });
});

describe('mapGamepad', () => {
  it('maps left stick to steer and triggers to sheet rate', () => {
    expect(mapGamepad(pad([0.9, 0, 0, 0])).steer).toBeGreaterThan(0.8);
    expect(mapGamepad(pad([-1, 0, 0, 0])).steer).toBeCloseTo(-1);
    expect(mapGamepad(pad([0.05, 0, 0, 0])).steer).toBe(0);
    expect(mapGamepad(pad([], [], { [PAD_BUTTON.RT]: 0.5 })).sheetRate).toBeCloseTo(0.5);
    expect(mapGamepad(pad([], [], { [PAD_BUTTON.LT]: 1 })).sheetRate).toBe(-1);
    expect(mapGamepad(pad([], [], { [PAD_BUTTON.LT]: 1, [PAD_BUTTON.RT]: 1 })).sheetRate).toBe(0);
  });
  it('right stick up is a frontflip (+Y)', () => {
    const i = mapGamepad(pad([0, 0, 0, -1]));
    expect(i.rightY).toBeCloseTo(1);
  });
  it('maps face and shoulder buttons', () => {
    expect(mapGamepad(pad([], [PAD_BUTTON.A])).jumpHeld).toBe(true);
    expect(mapGamepad(pad([], [PAD_BUTTON.B])).jibe).toBe(true);
    expect(mapGamepad(pad([], [PAD_BUTTON.X])).grab).toBe('indy');
    expect(mapGamepad(pad([], [PAD_BUTTON.Y])).grab).toBe('tail');
    expect(mapGamepad(pad([], [PAD_BUTTON.LB])).boardThrow).toBe(true);
    expect(mapGamepad(pad([], [PAD_BUTTON.RB])).boardThrow).toBe(true);
    expect(mapGamepad(pad([], [PAD_BUTTON.Select])).cycleCamera).toBe(true);
    expect(mapGamepad(pad([], [PAD_BUTTON.Start])).toggleMenu).toBe(true);
    expect(mapGamepad(pad([], [PAD_BUTTON.R3])).replay).toBe(true);
    expect(mapGamepad(pad()).replay).toBe(false);
  });
  it('tolerates empty snapshots', () => {
    const i = mapGamepad({ axes: [], buttons: [] });
    expect(i.steer).toBe(0);
    expect(i.jumpHeld).toBe(false);
  });
});

describe('airborne rotation remap', () => {
  it('keyboard: W/S become flips when airborne without Shift', () => {
    const r = resolveKeyboardRotation(true, false, true, false);
    expect(r).toEqual({ rollModifier: true, spin: 0, flip: 1, sheetDelta: 0 });
  });
  it('keyboard: A/D become spin when airborne', () => {
    expect(resolveKeyboardRotation(true, false, false, false, false, true).spin).toBe(1);
    expect(resolveKeyboardRotation(true, false, false, false, true, false).spin).toBe(-1);
  });
  it('keyboard: grounded W/S still sheet; Shift remains an alias', () => {
    expect(resolveKeyboardRotation(false, false, true, false)).toEqual({ rollModifier: false, spin: 0, flip: 0, sheetDelta: 1 });
    expect(resolveKeyboardRotation(false, true, false, true)).toEqual({ rollModifier: true, spin: 0, flip: -1, sheetDelta: 0 });
    expect(resolveKeyboardRotation(false, true, false, false, true, false).spin).toBe(-1);
  });
  it('pad: right stick rotates only in the air and never carries steer', () => {
    expect(resolvePadRotation(false, 0.9, 0).rollModifier).toBe(false);
    const r = resolvePadRotation(true, 0.9, -0.5);
    expect(r).toEqual({ rollModifier: true, spin: 0.9, flip: -0.5 });
    expect(resolvePadRotation(true, 0, 0)).toEqual({ rollModifier: false, spin: 0, flip: 0 });
  });
});

describe('KeyboardController airborne behaviour', () => {
  // Node test env has no DOM: stand in a tiny window that the controller can subscribe to.
  type Handler = (e: { code: string; target: null; repeat: boolean; preventDefault: () => void }) => void;
  let handlers: Record<string, Handler[]>;
  beforeEach(() => {
    handlers = {};
    vi.stubGlobal('window', {
      addEventListener: (t: string, h: Handler) => (handlers[t] ??= []).push(h),
      removeEventListener: () => {},
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  function fire(type: string, code: string): void {
    for (const h of handlers[type] ?? []) h({ code, target: null, repeat: false, preventDefault: () => {} });
  }
  const press = (code: string): void => fire('keydown', code);
  const release = (code: string): void => fire('keyup', code);
  it('airborne A/D spins without steering the kite', () => {
    const kc = new KeyboardController('pro');
    press('KeyD');
    let out = kc.update(0.016, true);
    for (let i = 0; i < 30; i++) out = kc.update(0.016, true);
    expect(out.spin).toBeGreaterThan(0.9);
    expect(out.steer).toBe(0);
    release('KeyD');
    kc.dispose();
  });
  it('grounded A/D steers and does not spin', () => {
    const kc = new KeyboardController('pro');
    press('KeyD');
    let out = kc.update(0.016, false);
    for (let i = 0; i < 30; i++) out = kc.update(0.016, false);
    expect(out.steer).toBeGreaterThan(0.9);
    expect(out.spin).toBe(0);
    release('KeyD');
    kc.dispose();
  });

  it('sets rollModifier when airborne and external sheet rate moves the bar', () => {
    const kc = new KeyboardController('pro');
    expect(kc.update(0.016, true).rollModifier).toBe(true);
    expect(kc.update(0.016, false).rollModifier).toBe(false);
    const before = kc.update(0.016, false).sheet;
    kc.setExternalSheetRate(1);
    let sheet = before;
    for (let i = 0; i < 30; i++) sheet = kc.update(0.016, false).sheet;
    expect(sheet).toBeGreaterThan(before);
    kc.dispose();
  });
});

describe('GamepadController', () => {
  const mk = (p: PadSnapshot, connected = true, index = 0): Gamepad =>
    ({ ...p, connected, index, mapping: 'standard' }) as unknown as Gamepad;

  it('detects rising edges once and handles hot-unplug', () => {
    let current: (Gamepad | null)[] = [mk(pad())];
    const gc = new GamepadController(() => current);
    expect(gc.poll().connected).toBe(true);
    current = [mk(pad([], [PAD_BUTTON.B, PAD_BUTTON.A]))];
    const f1 = gc.poll();
    expect(f1.jibePressed).toBe(true);
    expect(f1.jumpPressed).toBe(true);
    expect(gc.poll().jibePressed).toBe(false);
    current = [mk(pad())];
    expect(gc.poll().jumpReleased).toBe(true);
    current = [null];
    const gone = gc.poll();
    expect(gone.connected).toBe(false);
    expect(gc.isConnected()).toBe(false);
    gc.dispose();
  });

  it('ignores buttons already held when a pad appears', () => {
    let current: (Gamepad | null)[] = [null];
    const gc = new GamepadController(() => current);
    current = [mk(pad([], [PAD_BUTTON.Start]))];
    expect(gc.poll().toggleMenuPressed).toBe(false);
    gc.dispose();
  });
});
