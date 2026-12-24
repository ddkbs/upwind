import type { ChallengeProgress } from '../game/challenges';

/** Collapsed "2/4 challenges" pill; click to unfold the list for this spot. */
export class ChallengePill {
  public readonly el: HTMLDivElement;
  private readonly btn: HTMLButtonElement;
  private readonly countEl: HTMLSpanElement;
  private readonly listEl: HTMLUListElement;
  private lastKey = '';
  private readonly onDocPointerDown: (e: PointerEvent) => void;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'hud-challenges';

    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'hud-challenges-pill';
    this.btn.setAttribute('aria-expanded', 'false');

    const marble = document.createElement('span');
    marble.className = 'hud-challenges-marble';
    this.countEl = document.createElement('span');
    this.countEl.className = 'hud-challenges-count';
    const label = document.createElement('span');
    label.className = 'hud-metric-label';
    label.textContent = 'challenges';
    this.btn.append(marble, this.countEl, label);

    this.listEl = document.createElement('ul');
    this.listEl.className = 'hud-challenges-list';
    this.listEl.setAttribute('aria-label', 'Challenges');

    this.btn.addEventListener('click', () => this.setOpen(!this.isOpen()));
    this.el.append(this.btn, this.listEl);

    this.onDocPointerDown = (e: PointerEvent) => {
      if (this.isOpen() && !this.el.contains(e.target as Node | null)) this.setOpen(false);
    };
    document.addEventListener('pointerdown', this.onDocPointerDown);
  }

  public isOpen(): boolean {
    return this.el.classList.contains('is-open');
  }

  public setOpen(open: boolean): void {
    this.el.classList.toggle('is-open', open);
    this.btn.setAttribute('aria-expanded', String(open));
  }

  public update(items: readonly ChallengeProgress[]): void {
    const key = items.map((p) => `${p.def.id}:${p.done ? 1 : Math.round(p.progress * 100)}`).join('|');
    if (key === this.lastKey) return;
    this.lastKey = key;

    const done = items.filter((p) => p.done).length;
    this.countEl.textContent = `${done}/${items.length}`;
    this.el.classList.toggle('is-complete', items.length > 0 && done === items.length);
    this.el.hidden = items.length === 0;

    this.listEl.replaceChildren(
      ...items.map((p) => {
        const li = document.createElement('li');
        li.className = `hud-challenge${p.done ? ' is-done' : ''}`;
        const title = document.createElement('span');
        title.className = 'hud-challenge-title';
        title.textContent = p.def.title;
        const detail = document.createElement('span');
        detail.className = 'hud-challenge-detail';
        detail.textContent = p.done ? 'Done' : p.detail;
        const bar = document.createElement('span');
        bar.className = 'hud-challenge-bar';
        const fill = document.createElement('span');
        fill.style.width = `${Math.round(p.progress * 100)}%`;
        bar.append(fill);
        li.append(title, detail, bar);
        return li;
      }),
    );
  }

  public dispose(): void {
    document.removeEventListener('pointerdown', this.onDocPointerDown);
    this.el.remove();
  }
}
