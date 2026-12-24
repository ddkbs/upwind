import type { BestKey, SpotBests } from './highscores';
import type { ChallengeProgress } from '../game/challenges';
import type { SessionStats } from './sessionTypes';

export interface SummaryData {
  spotName: string;
  stats: SessionStats;
  totalScore: number;
  bestTrickName: string;
  /** Stored personal bests for this spot (before this session is saved). */
  bests: SpotBests;
  newBests: ReadonlySet<BestKey>;
  challenges?: readonly ChallengeProgress[];
  /** A best-jump clip exists, so the replay button is shown. */
  canReplay?: boolean;
}

export interface SummaryCallbacks {
  onClose: () => void;
  onEndSession: () => void;
  /** Play the slow-mo replay of the best jump. */
  onWatchReplay?: () => void;
}

interface Row {
  key: BestKey | null;
  label: string;
  value: string;
  note?: string;
  pb?: string;
  isNew: boolean;
}

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US');
const fmtM = (n: number): string => `${n.toFixed(1)} m`;
const fmtS = (n: number): string => `${n.toFixed(1)} s`;
const fmtDist = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(2)} km` : `${Math.round(n)} m`);

const crashText = (n: number): string => `${n} ${n === 1 ? 'crash' : 'crashes'}`;

/** The board folds crashes into the jumps tile so the tiles pair up. */
function gridRows(rows: Row[]): Row[] {
  return rows.filter((r) => r.label !== 'Crashes');
}

function buildRows(d: SummaryData): Row[] {
  const mk = (
    key: BestKey,
    label: string,
    session: number,
    fmt: (n: number) => string,
    note?: string,
  ): Row => {
    const isNew = d.newBests.has(key);
    const stored = d.bests[key];
    return {
      key,
      label,
      value: session > 0 ? fmt(session) : '—',
      note,
      pb: !isNew && stored > 0 ? `Best ${fmt(stored)}` : undefined,
      isNew,
    };
  };
  const s = d.stats;
  return [
    { ...mk('totalScore', 'Total score', d.totalScore, fmtInt), value: fmtInt(d.totalScore) },
    mk('bestHeightM', 'Best height', s.bestHeightM, fmtM),
    mk('bestAirtimeS', 'Best airtime', s.bestAirtimeS, fmtS),
    mk('bestTrickPoints', 'Best trick', s.bestTrickPoints, fmtInt, s.bestTrickPoints > 0 ? d.bestTrickName : undefined),
    { key: null, label: 'Jumps', value: String(s.jumps), isNew: false, note: crashText(s.crashes) },
    { key: null, label: 'Crashes', value: String(s.crashes), isNew: false },
    mk('distanceM', 'Distance', s.distanceM, fmtDist),
    mk('upwindM', 'Upwind gain', s.upwindM, fmtDist),
  ];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function newBestMark(): HTMLSpanElement {
  const mark = el('span', 'sum-new');
  mark.append(el('span', 'sum-new-marble'), document.createTextNode('New best'));
  return mark;
}

/** Session summary: full-screen board with a big score and a grid of stat tiles over the dimmed sea. */
export class SummaryPanel {
  private readonly root: HTMLDivElement;
  private readonly callbacks: SummaryCallbacks;
  private open = false;
  private returnFocus: HTMLElement | null = null;
  private endBtn: HTMLButtonElement | null = null;
  private keepBtn: HTMLButtonElement | null = null;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(container: HTMLElement, callbacks: SummaryCallbacks) {
    this.callbacks = callbacks;
    this.root = el('div', 'sum');
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Session summary');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.callbacks.onClose();
    });
    container.appendChild(this.root);

    this.onKeyDown = (e: KeyboardEvent) => {
      if (!this.open) return;
      if (e.key === 'Escape' || e.key === 'Tab') {
        // Tab opens the board, so it closes it again too
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.onClose();
      } else if (e.key === 'Enter' && document.activeElement !== this.keepBtn) {
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.onEndSession();
      }
    };
    document.addEventListener('keydown', this.onKeyDown, true);
  }

  public isOpen(): boolean {
    return this.open;
  }

  public show(data: SummaryData): void {
    this.render(data);
    if (!this.open) {
      this.open = true;
      this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.root.classList.add('is-open');
    this.root.setAttribute('aria-hidden', 'false');
    this.endBtn?.focus({ preventScroll: true });
  }

  public hide(): void {
    if (!this.open) return;
    this.open = false;
    this.root.classList.remove('is-open');
    this.root.setAttribute('aria-hidden', 'true');
    this.returnFocus?.focus({ preventScroll: true });
    this.returnFocus = null;
  }

  public dispose(): void {
    document.removeEventListener('keydown', this.onKeyDown, true);
    this.root.remove();
  }

  private render(d: SummaryData): void {
    const rows = buildRows(d);
    this.root.replaceChildren();

    const surface = el('div', 'sum-surface');
    const head = el('div', 'sum-head');
    head.append(el('div', 'sum-title', 'Session'), el('div', 'sum-spot', d.spotName));

    const body = this.bodyBoard(rows);
    if (d.challenges?.length) body.append(this.challengeBlock(d.challenges));

    const foot = el('div', 'sum-foot');
    this.keepBtn = el('button', 'sum-btn sum-btn-ghost', 'Keep riding');
    this.keepBtn.type = 'button';
    this.keepBtn.addEventListener('click', () => this.callbacks.onClose());
    this.endBtn = el('button', 'sum-btn sum-btn-primary', 'End session');
    this.endBtn.type = 'button';
    this.endBtn.addEventListener('click', () => this.callbacks.onEndSession());
    if (d.canReplay && this.callbacks.onWatchReplay) {
      const replayBtn = el('button', 'sum-btn sum-btn-ghost sum-btn-replay');
      replayBtn.type = 'button';
      replayBtn.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.5 2.8v10.4a.6.6 0 0 0 .92.5l8-5.2a.6.6 0 0 0 0-1l-8-5.2a.6.6 0 0 0-.92.5Z"/></svg><span>Watch best jump</span>';
      replayBtn.addEventListener('click', () => this.callbacks.onWatchReplay?.());
      foot.append(replayBtn);
    }
    foot.append(this.keepBtn, this.endBtn);

    surface.append(head, body, foot);
    this.root.append(surface);
  }

  /** Oversized score, then three columns of tiles (2 then 1 on narrow screens). */
  private bodyBoard(rows: Row[]): HTMLElement {
    const [hero, ...rest] = gridRows(rows);
    const wrap = el('div', 'sum-body');
    if (hero) {
      const h = el('div', 'sum-hero');
      const label = el('div', 'sum-label', hero.label);
      h.append(label, el('div', 'sum-hero-value', hero.value));
      const meta = el('div', 'sum-hero-meta');
      if (hero.isNew) meta.append(newBestMark());
      else if (hero.pb) meta.append(el('span', 'sum-pb', hero.pb));
      h.append(meta);
      wrap.append(h);
    }
    const grid = el('div', 'sum-grid');
    for (const r of rest) grid.append(this.tile(r));
    wrap.append(grid);
    return wrap;
  }

  private challengeBlock(items: readonly ChallengeProgress[]): HTMLElement {
    const done = items.filter((p) => p.done).length;
    const block = el('div', 'sum-challenges');
    const head = el('div', 'sum-challenges-head');
    head.append(el('div', 'sum-label', 'Challenges'), el('div', 'sum-label', `${done}/${items.length}`));
    const list = el('ul', 'sum-challenge-list');
    for (const p of items) {
      const li = el('li', `sum-challenge${p.done ? ' is-done' : ''}`);
      li.append(
        el('span', 'sum-challenge-mark'),
        el('span', 'sum-challenge-title', p.def.title),
        el('span', 'sum-note', p.done ? 'Done' : p.detail || 'Not yet'),
      );
      const bar = el('span', 'sum-challenge-bar');
      const fill = el('span', '');
      fill.style.width = `${Math.round(p.progress * 100)}%`;
      bar.append(fill);
      li.append(bar);
      list.append(li);
    }
    block.append(head, list);
    return block;
  }

  private tile(r: Row): HTMLElement {
    const t = el('div', 'sum-tile');
    t.append(el('div', 'sum-label', r.label), el('div', 'sum-value', r.value));
    const foot = el('div', 'sum-tile-foot');
    if (r.isNew) foot.append(newBestMark());
    else if (r.note) foot.append(el('span', 'sum-note', r.note));
    else if (r.pb) foot.append(el('span', 'sum-pb', r.pb));
    t.append(foot);
    return t;
  }
}
