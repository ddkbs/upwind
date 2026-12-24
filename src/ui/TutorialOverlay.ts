const STORAGE_KEY = 'upwind_tutorial_seen_v1';

interface TutorialStep {
  title: string;
  body: string;
  keys: ReadonlyArray<{ cap: string; label: string }>;
}

const TUTORIAL_STEPS: ReadonlyArray<TutorialStep> = [
  {
    title: 'Fly & carve',
    body: 'Steer the kite through the wind window and carve freely in any direction.',
    keys: [
      { cap: 'A / D', label: 'Steer kite left or right' },
      { cap: 'W / S', label: 'Sheet bar in (power) or out' },
      { cap: 'Q / E', label: 'Carve board 360°' },
      { cap: 'X', label: '180° carving jibe & stance switch' },
    ],
  },
  {
    title: 'Boost big air',
    body: 'Build speed, load your edge, send the kite to 12 o’clock, and launch off a wave.',
    keys: [
      { cap: 'Hold Space', label: 'Load rail edge tension' },
      { cap: 'A / D → 12', label: 'Send kite overhead for lift' },
      { cap: 'Release Space', label: 'Pop off the wave face' },
      { cap: 'Keep W', label: 'Hold power for max hangtime' },
    ],
  },
  {
    title: 'Stomp tricks & POV',
    body: 'Chain spins, inverted saltos, and board throws — catch the board before landing.',
    keys: [
      { cap: 'Shift + A / D', label: '360° / 720° / 1080° rolls' },
      { cap: 'Shift + W / S', label: 'Frontflip / backflip salto' },
      { cap: 'T', label: 'Board throw & catch' },
      { cap: 'F / G / H · C', label: 'Grabs · Switch camera (incl. POV)' },
    ],
  },
];

function hasSeenTutorial(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function markTutorialSeen(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export class TutorialOverlay {
  private readonly backdropEl: HTMLDivElement;
  private readonly dialogEl: HTMLDivElement;
  private readonly titleEl: HTMLHeadingElement;
  private readonly bodyEl: HTMLParagraphElement;
  private readonly keysEl: HTMLDivElement;
  private readonly dotsEl: HTMLDivElement;
  private readonly nextBtnEl: HTMLButtonElement;
  private readonly skipBtnEl: HTMLButtonElement;
  private readonly dotEls: HTMLSpanElement[] = [];

  private stepIndex = 0;
  private openState = false;
  private readonly onOpenChange?: (open: boolean) => void;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(root: HTMLElement, onOpenChange?: (open: boolean) => void) {
    this.onOpenChange = onOpenChange;
    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'tut-backdrop';
    this.backdropEl.setAttribute('role', 'dialog');
    this.backdropEl.setAttribute('aria-modal', 'true');
    this.backdropEl.setAttribute('aria-label', 'UPWIND tutorial');

    this.dialogEl = document.createElement('div');
    this.dialogEl.className = 'tut-dialog';

    const header = document.createElement('div');
    header.className = 'tut-header';
    const brand = document.createElement('span');
    brand.className = 'tut-brand';
    brand.textContent = 'UPWIND';
    this.titleEl = document.createElement('h2');
    this.titleEl.className = 'tut-title';
    header.append(brand, this.titleEl);

    this.bodyEl = document.createElement('p');
    this.bodyEl.className = 'tut-body';

    this.keysEl = document.createElement('div');
    this.keysEl.className = 'tut-keys';

    const footer = document.createElement('div');
    footer.className = 'tut-footer';

    this.dotsEl = document.createElement('div');
    this.dotsEl.className = 'tut-dots';
    for (let i = 0; i < TUTORIAL_STEPS.length; i++) {
      const dot = document.createElement('span');
      dot.className = 'tut-dot';
      this.dotEls.push(dot);
      this.dotsEl.appendChild(dot);
    }

    const actions = document.createElement('div');
    actions.className = 'tut-actions';

    this.skipBtnEl = document.createElement('button');
    this.skipBtnEl.type = 'button';
    this.skipBtnEl.className = 'tut-btn-ghost';
    this.skipBtnEl.textContent = 'Skip';
    this.skipBtnEl.addEventListener('click', () => this.close());

    this.nextBtnEl = document.createElement('button');
    this.nextBtnEl.type = 'button';
    this.nextBtnEl.className = 'tut-btn-primary';
    this.nextBtnEl.addEventListener('click', () => this.advance());

    actions.append(this.skipBtnEl, this.nextBtnEl);
    footer.append(this.dotsEl, actions);

    this.dialogEl.append(header, this.bodyEl, this.keysEl, footer);
    this.backdropEl.appendChild(this.dialogEl);
    root.appendChild(this.backdropEl);

    // Dismiss on backdrop click
    this.backdropEl.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdropEl) {
        this.close();
      }
    });

    this.onKeyDown = (e: KeyboardEvent) => {
      if (!this.openState) return;
      if (e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        this.advance();
      } else if (e.key === 'ArrowLeft' && this.stepIndex > 0) {
        e.preventDefault();
        e.stopPropagation();
        this.renderStep(this.stepIndex - 1);
      } else if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', this.onKeyDown, { capture: true });

    this.renderStep(0);

    // Automatically open on first visit
    if (!hasSeenTutorial()) {
      requestAnimationFrame(() => this.open());
    }
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(): void {
    this.renderStep(0);
    if (!this.openState) {
      this.openState = true;
      this.backdropEl.classList.add('is-open');
      this.onOpenChange?.(true);
    }
  }

  public close(): void {
    const wasOpen = this.openState;
    this.openState = false;
    this.backdropEl.classList.remove('is-open');
    markTutorialSeen();
    if (wasOpen) {
      this.onOpenChange?.(false);
    }
  }

  private advance(): void {
    if (this.stepIndex < TUTORIAL_STEPS.length - 1) {
      this.renderStep(this.stepIndex + 1);
    } else {
      this.close();
    }
  }

  private renderStep(index: number): void {
    this.stepIndex = index;
    const step = TUTORIAL_STEPS[index] ?? TUTORIAL_STEPS[0]!;
    this.titleEl.textContent = step.title;
    this.bodyEl.textContent = step.body;

    this.keysEl.innerHTML = '';
    for (const item of step.keys) {
      const row = document.createElement('div');
      row.className = 'tut-key-row';
      row.innerHTML = `<span class="tut-key-cap">${item.cap}</span><span class="tut-key-label">${item.label}</span>`;
      this.keysEl.appendChild(row);
    }

    for (let i = 0; i < this.dotEls.length; i++) {
      this.dotEls[i]?.classList.toggle('is-active', i === index);
    }

    const isLast = index === TUTORIAL_STEPS.length - 1;
    this.nextBtnEl.textContent = isLast ? 'Start riding' : 'Next';
    this.skipBtnEl.style.display = isLast ? 'none' : '';
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown, { capture: true });
    this.backdropEl.remove();
  }
}
