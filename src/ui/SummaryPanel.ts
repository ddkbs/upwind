import type { BestKey, SpotBests } from './highscores';
import type { SessionStats } from './sessionTypes';

export type SummaryVariant = 'a' | 'b' | 'c';

export interface SummaryData {
  spotName: string;
  stats: SessionStats;
  totalScore: number;
  bestTrickName: string;
  /** Stored personal bests for this spot (before this session is saved). */
  bests: SpotBests;
  newBests: ReadonlySet<BestKey>;
}

export interface SummaryCallbacks {
  onClose: () => void;
  onEndSession: () => void;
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

export function parseSummaryVariant(search: string): SummaryVariant {
  const v = new URLSearchParams(search).get('summary');
  return v === 'b' || v === 'c' ? v : 'a';
}

const crashText = (n: number): string => `${n} ${n === 1 ? 'crash' : 'crashes'}`;

/** Grid layouts fold crashes into the jumps tile so the tiles pair up. */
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
    mk('totalScore', 'Total score', d.totalScore, fmtInt),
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

/**
 * Session summary. Three interchangeable layouts share one data model:
 * a = compact card, b = full-screen stat board, c = side sheet.
 */
export class SummaryPanel {
  private readonly root: HTMLDivElement;
  private readonly variant: SummaryVariant;
  private readonly callbacks: SummaryCallbacks;
  private open = false;
  private returnFocus: HTMLElement | null = null;
  private endBtn: HTMLButtonElement | null = null;
  private keepBtn: HTMLButtonElement | null = null;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(container: HTMLElement, variant: SummaryVariant, callbacks: SummaryCallbacks) {
    this.variant = variant;
    this.callbacks = callbacks;
    this.root = el('div', `sum sum-${variant}`);
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Session summary');
    this.root.setAttribute('aria-hidden', 'true');
    container.appendChild(this.root);

    this.onKeyDown = (e: KeyboardEvent) => {
      if (!this.open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.callbacks.onClose();
      } else if (e.key === 'Tab') {
        // Keep focus on the two actions instead of leaking to the sea behind
        e.preventDefault();
        const order = [this.keepBtn, this.endBtn].filter((b): b is HTMLButtonElement => b !== null);
        const idx = order.indexOf(document.activeElement as HTMLButtonElement);
        const next = order[(idx + (e.shiftKey ? order.length - 1 : 1)) % order.length];
        next?.focus();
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

    const scrim = el('div', 'sum-scrim');
    scrim.addEventListener('click', () => this.callbacks.onClose());

    const surface = el('div', 'sum-surface');
    const head = el('div', 'sum-head');
    head.append(el('div', 'sum-title', 'Session'), el('div', 'sum-spot', d.spotName));

    const body = this.variant === 'a' ? this.bodyCard(rows) : this.variant === 'b' ? this.bodyBoard(rows) : this.bodySheet(rows);

    const foot = el('div', 'sum-foot');
    this.keepBtn = el('button', 'sum-btn sum-btn-ghost', 'Keep riding');
    this.keepBtn.type = 'button';
    this.keepBtn.addEventListener('click', () => this.callbacks.onClose());
    this.endBtn = el('button', 'sum-btn sum-btn-primary', 'End session');
    this.endBtn.type = 'button';
    this.endBtn.addEventListener('click', () => this.callbacks.onEndSession());
    foot.append(this.keepBtn, this.endBtn);

    surface.append(head, body, foot);
    this.root.append(scrim, surface);
  }

  /** Variant a: hero score, then a 2-column grid of small tiles. */
  private bodyCard(rows: Row[]): HTMLElement {
    const [hero, ...rest] = gridRows(rows);
    const wrap = el('div', 'sum-body');
    if (hero) {
      const h = el('div', 'sum-hero');
      h.append(el('div', 'sum-hero-value', hero.value));
      const meta = el('div', 'sum-hero-meta');
      meta.append(el('span', 'sum-label', hero.label));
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

  /** Variant b: oversized numbers, three columns, generous space. */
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

  /** Variant c: a quiet list, label left, value right, best underneath. */
  private bodySheet(rows: Row[]): HTMLElement {
    const list = el('div', 'sum-body sum-list');
    rows.forEach((r, i) => {
      const row = el('div', 'sum-row');
      if (i === 0) row.classList.add('is-hero');
      const left = el('div', 'sum-row-left');
      left.append(el('span', 'sum-label', r.label));
      if (r.note && r.label !== 'Jumps') left.append(el('span', 'sum-note', r.note));
      const right = el('div', 'sum-row-right');
      right.append(el('span', 'sum-value', r.value));
      if (r.isNew) right.append(newBestMark());
      else if (r.pb) right.append(el('span', 'sum-pb', r.pb));
      row.append(left, right);
      list.append(row);
    });
    return list;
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
