import type { LandingGrade, LandingInfo } from './sessionTypes';

const MAX_TOASTS = 3;
const TOAST_LIFETIME_MS = 2500;
const TOAST_FADE_MS = 320;

export const GRADE_LABEL: Record<LandingGrade, string> = {
  perfect: 'Perfect',
  clean: 'Clean',
  sketchy: 'Sketchy',
  crash: 'Crash',
};

/** Stack of short toasts, one per landing. Max three, each fades after ~2.5 s. */
export class TrickFeed {
  public readonly el: HTMLDivElement;
  private lastT: number | null | undefined = undefined;
  private readonly timers = new Map<HTMLElement, number>();

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'hud-feed';
    this.el.setAttribute('aria-live', 'polite');
  }

  /** Call every frame; spawns a toast when landing.t changes. */
  public update(landing: LandingInfo | null | undefined): void {
    const t = landing ? landing.t : null;
    if (this.lastT === undefined) {
      // First frame: never replay a landing that existed before we started.
      this.lastT = t;
      return;
    }
    if (t === this.lastT) return;
    this.lastT = t;
    if (landing) this.push(landing);
  }

  public push(landing: LandingInfo): void {
    const toast = document.createElement('div');
    toast.className = `hud-toast grade-${landing.grade}`;

    const marble = document.createElement('span');
    marble.className = 'hud-toast-marble';

    const name = document.createElement('span');
    name.className = 'hud-toast-name';
    name.textContent = landing.trickName || 'Jump';

    const grade = document.createElement('span');
    grade.className = 'hud-toast-grade';
    grade.textContent = GRADE_LABEL[landing.grade];

    const pts = document.createElement('span');
    pts.className = 'hud-toast-points';
    pts.textContent = landing.points > 0 ? `+${Math.round(landing.points).toLocaleString('en-US')}` : '0';

    toast.append(marble, name, grade, pts);
    this.show(toast);
  }

  private show(toast: HTMLDivElement): void {
    this.el.prepend(toast);
    requestAnimationFrame(() => toast.classList.add('is-in'));

    this.timers.set(
      toast,
      window.setTimeout(() => this.dismiss(toast), TOAST_LIFETIME_MS),
    );

    const toasts = Array.from(this.el.children).filter(
      (c) => !c.classList.contains('is-out'),
    ) as HTMLElement[];
    for (const extra of toasts.slice(MAX_TOASTS)) this.dismiss(extra);
  }

  /** Toast for a completed challenge: same pill, perfect-green marble. */
  public pushChallenge(title: string): void {
    const toast = document.createElement('div');
    toast.className = 'hud-toast grade-perfect';
    const marble = document.createElement('span');
    marble.className = 'hud-toast-marble';
    const name = document.createElement('span');
    name.className = 'hud-toast-name';
    name.textContent = title;
    const tag = document.createElement('span');
    tag.className = 'hud-toast-grade';
    tag.textContent = 'Challenge complete';
    toast.append(marble, name, tag);
    this.show(toast);
  }

  public dispose(): void {
    for (const id of this.timers.values()) window.clearTimeout(id);
    this.timers.clear();
    this.el.remove();
  }

  private dismiss(toast: HTMLElement): void {
    const timer = this.timers.get(toast);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    this.timers.delete(toast);
    toast.classList.add('is-out');
    window.setTimeout(() => toast.remove(), TOAST_FADE_MS);
  }
}
