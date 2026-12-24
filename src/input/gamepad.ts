import { mapGamepad, type PadIntent, type PadSnapshot } from './bindings';

export interface PadFrame {
  connected: boolean;
  intent: PadIntent;
  /** Rising edges since the previous poll. */
  jibePressed: boolean;
  boardThrowPressed: boolean;
  jumpPressed: boolean;
  jumpReleased: boolean;
  cycleCameraPressed: boolean;
  toggleMenuPressed: boolean;
  replayPressed: boolean;
}

const NEUTRAL: PadSnapshot = { axes: [], buttons: [] };

export function neutralPadFrame(): PadFrame {
  return {
    connected: false,
    intent: mapGamepad(NEUTRAL),
    jibePressed: false,
    boardThrowPressed: false,
    jumpPressed: false,
    jumpReleased: false,
    cycleCameraPressed: false,
    toggleMenuPressed: false,
    replayPressed: false,
  };
}

/**
 * Polls the Gamepad API once per frame. Handles hot-plug (the pad in use can
 * vanish at any time) and derives rising/falling edges for one-shot buttons.
 */
export class GamepadController {
  private prev: PadIntent | null = null;
  private activeIndex: number | null = null;
  private readonly onConnectBound = (e: Event): void => {
    const pad = (e as GamepadEvent).gamepad;
    if (this.activeIndex === null && pad) this.activeIndex = pad.index;
  };
  private readonly onDisconnectBound = (e: Event): void => {
    const pad = (e as GamepadEvent).gamepad;
    if (pad && pad.index === this.activeIndex) {
      this.activeIndex = null;
      this.prev = null;
    }
  };

  constructor(
    private readonly getPads: () => ArrayLike<Gamepad | null> = () =>
      typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
        ? navigator.getGamepads()
        : [],
  ) {
    if (typeof window !== 'undefined') {
      window.addEventListener('gamepadconnected', this.onConnectBound);
      window.addEventListener('gamepaddisconnected', this.onDisconnectBound);
    }
  }

  public isConnected(): boolean {
    return this.activeIndex !== null;
  }

  /** Forget held state (e.g. when paused) so no stale edges fire on resume. */
  public reset(): void {
    this.prev = null;
  }

  public poll(): PadFrame {
    const pad = this.findPad();
    if (!pad) {
      this.activeIndex = null;
      this.prev = null;
      return neutralPadFrame();
    }
    this.activeIndex = pad.index;
    const intent = mapGamepad(pad);
    const prev = this.prev;
    // First frame after (re)connect: treat held buttons as already handled.
    const was = prev ?? intent;
    this.prev = intent;
    return {
      connected: true,
      intent,
      jibePressed: intent.jibe && !was.jibe,
      boardThrowPressed: intent.boardThrow && !was.boardThrow,
      jumpPressed: intent.jumpHeld && !was.jumpHeld,
      jumpReleased: !intent.jumpHeld && was.jumpHeld,
      cycleCameraPressed: intent.cycleCamera && !was.cycleCamera,
      toggleMenuPressed: intent.toggleMenu && !was.toggleMenu,
      replayPressed: intent.replay && !was.replay,
    };
  }

  public dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('gamepadconnected', this.onConnectBound);
      window.removeEventListener('gamepaddisconnected', this.onDisconnectBound);
    }
  }

  private findPad(): Gamepad | null {
    const pads = this.getPads();
    if (this.activeIndex !== null) {
      const p = pads[this.activeIndex];
      if (p && p.connected) return p;
    }
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected && p.mapping === 'standard') return p;
    }
    return null;
  }
}
