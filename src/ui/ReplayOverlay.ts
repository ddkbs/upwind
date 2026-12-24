import type { LandingRecord } from '../types';
import { GRADE_LABEL } from './TrickFeed';

export interface ReplayOverlayCallbacks {
  onExit: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Tag + trick name over the slow-mo replay. A tap anywhere or Esc leaves it; the HUD fades out meanwhile. */
export class ReplayOverlay {
  private readonly root: HTMLDivElement;
  private readonly speedEl: HTMLSpanElement;
  private readonly nameEl: HTMLSpanElement;
  private readonly gradeEl: HTMLSpanElement;
  private readonly marble: HTMLSpanElement;
  private open = false;
  private lastSpeedText = '';
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    private readonly callbacks: ReplayOverlayCallbacks,
  ) {
    this.root = el('div', 'rp');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onExit();
    });

    const tag = el('div', 'rp-tag');
    this.marble = el('span', 'rp-marble');
    this.speedEl = el('span', 'rp-speed');
    tag.append(this.marble, el('span', 'rp-label', 'REPLAY'), el('span', 'rp-dot', '·'), this.speedEl);

    const trick = el('div', 'rp-trick');
    this.nameEl = el('span', 'rp-name');
    this.gradeEl = el('span', 'rp-grade');
    trick.append(this.nameEl, this.gradeEl);

    const hint = el('div', 'rp-hint', 'Esc, B or tap to exit');
    this.root.append(tag, trick, hint);
    container.appendChild(this.root);

    this.onKeyDown = (e: KeyboardEvent) => {
      if (!this.open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.onExit();
      } else if (e.key === 'Tab') {
        e.preventDefault(); // no session summary on top of the replay
        e.stopPropagation();
      }
    };
    document.addEventListener('keydown', this.onKeyDown, true);
  }

  public isOpen(): boolean {
    return this.open;
  }

  public show(landing: LandingRecord): void {
    this.open = true;
    this.root.className = `rp is-open grade-${landing.grade}`;
    this.root.setAttribute('aria-hidden', 'false');
    this.nameEl.textContent = landing.trickName;
    this.gradeEl.textContent = `${GRADE_LABEL[landing.grade]} · ${landing.heightM.toFixed(1)} m`;
    this.setSpeed(1);
    document.body.classList.add('replay-active');
  }

  public hide(): void {
    this.open = false;
    this.root.className = 'rp';
    this.root.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('replay-active');
  }

  public setSpeed(speed: number): void {
    const text = `${speed.toFixed(1)}x`;
    if (text === this.lastSpeedText) return;
    this.lastSpeedText = text;
    this.speedEl.textContent = text;
  }

  public dispose(): void {
    document.removeEventListener('keydown', this.onKeyDown, true);
    document.body.classList.remove('replay-active');
    this.root.remove();
  }
}
