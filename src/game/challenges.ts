import type { ChallengeDef, ChallengeGrade } from '../types';
import type { LandingInfo, SessionStats } from '../ui/sessionTypes';
import type { StorageLike } from '../ui/highscores';

export const CHALLENGES_KEY = 'upwind.challenges.v1';

const GRADE_RANK: Record<string, number> = { crash: 0, sketchy: 1, clean: 2, perfect: 3 };

/** What the sim reports; everything is optional so partial states work. */
export interface ChallengeInput {
  stats: SessionStats;
  totalScore: number;
  combo: number;
}

/** Session-scoped facts that stats alone can't tell (landings seen). */
export interface ChallengeSession {
  bestCombo: number;
  /** Best grade rank (1..3) landed per challenge id, trick challenges only */
  trickGrade: Record<string, number>;
}

export interface ChallengeProgress {
  def: ChallengeDef;
  /** 0..1 */
  progress: number;
  /** Short value text like "3.2 / 5 m", empty for yes/no goals */
  detail: string;
  done: boolean;
}

export function newChallengeSession(): ChallengeSession {
  return { bestCombo: 0, trickGrade: {} };
}

/** Feed one landing into the session; returns true if it changed anything. */
export function recordLanding(
  defs: readonly ChallengeDef[],
  session: ChallengeSession,
  landing: LandingInfo,
): void {
  const rank = GRADE_RANK[landing.grade] ?? 0;
  if (rank < 1) return;
  const name = (landing.trickName ?? '').toUpperCase();
  for (const def of defs) {
    if (def.kind !== 'trick') continue;
    if (!def.match.some((m) => name.includes(m.toUpperCase()))) continue;
    session.trickGrade[def.id] = Math.max(session.trickGrade[def.id] ?? 0, rank);
  }
}

export function recordCombo(session: ChallengeSession, combo: number): void {
  if (combo > session.bestCombo) session.bestCombo = combo;
}

const fmtM = (n: number): string => `${Math.round(n)} m`;

export function evaluateChallenge(
  def: ChallengeDef,
  input: ChallengeInput,
  session: ChallengeSession,
): ChallengeProgress {
  const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
  const num = (value: number, target: number, fmt: (n: number) => string): ChallengeProgress => ({
    def,
    progress: clamp01(value / target),
    detail: `${fmt(Math.min(value, target))} / ${fmt(target)}`,
    done: value >= target,
  });
  switch (def.kind) {
    case 'height':
      return num(input.stats.bestHeightM, def.target, (n) => `${n.toFixed(1)} m`);
    case 'airtime':
      return num(input.stats.bestAirtimeS, def.target, (n) => `${n.toFixed(1)} s`);
    case 'upwind':
      return num(input.stats.upwindM, def.target, fmtM);
    case 'distance':
      return num(input.stats.distanceM, def.target, fmtM);
    case 'score':
      return num(input.totalScore, def.target, (n) => Math.round(n).toLocaleString('en-US'));
    case 'combo': {
      const best = Math.max(session.bestCombo, input.combo);
      return num(best, def.target, (n) => `${Math.floor(n)}x`);
    }
    case 'trick': {
      const need = GRADE_RANK[def.minGrade satisfies ChallengeGrade] ?? 1;
      const got = session.trickGrade[def.id] ?? 0;
      const done = got >= need;
      return { def, progress: done ? 1 : 0, detail: '', done };
    }
  }
}

export function evaluateAll(
  defs: readonly ChallengeDef[],
  input: ChallengeInput,
  session: ChallengeSession,
): ChallengeProgress[] {
  return defs.map((d) => evaluateChallenge(d, input, session));
}

// ---- persistence (completion per spot) ----

type Store = Record<string, string[]>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readStore(storage: StorageLike | null): Store {
  if (!storage) return {};
  try {
    const raw = storage.getItem(CHALLENGES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

export function loadCompleted(spotId: string, storage: StorageLike | null = defaultStorage()): Set<string> {
  const list = readStore(storage)[spotId];
  return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
}

export function saveCompleted(
  spotId: string,
  ids: ReadonlySet<string>,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  const store = readStore(storage);
  store[spotId] = [...ids];
  try {
    storage.setItem(CHALLENGES_KEY, JSON.stringify(store));
  } catch {
    // storage blocked: completion just won't persist
  }
}

/**
 * Tracks one spot's challenges across frames: session facts + persisted completion.
 * `update` returns the challenges that completed for the first time (for toasts).
 */
export class ChallengeTracker {
  private session = newChallengeSession();
  private completed: Set<string>;
  private lastLandingT: number | null | undefined = undefined;

  constructor(
    private spotId: string,
    private defs: readonly ChallengeDef[],
    private readonly storage: StorageLike | null = defaultStorage(),
  ) {
    this.completed = loadCompleted(spotId, storage);
  }

  public setSpot(spotId: string, defs: readonly ChallengeDef[]): void {
    this.spotId = spotId;
    this.defs = defs;
    this.completed = loadCompleted(spotId, this.storage);
    this.resetSession();
  }

  /** New run: forget session-only facts, keep persisted completion. */
  public resetSession(): void {
    this.session = newChallengeSession();
    this.lastLandingT = undefined;
  }

  public getSpotId(): string {
    return this.spotId;
  }

  public update(input: ChallengeInput, landing: LandingInfo | null | undefined): ChallengeDef[] {
    const t = landing ? landing.t : null;
    if (this.lastLandingT === undefined) {
      this.lastLandingT = t;
    } else if (t !== this.lastLandingT) {
      this.lastLandingT = t;
      if (landing) recordLanding(this.defs, this.session, landing);
    }
    recordCombo(this.session, input.combo);

    const fresh: ChallengeDef[] = [];
    for (const p of evaluateAll(this.defs, input, this.session)) {
      if (p.done && !this.completed.has(p.def.id)) {
        this.completed.add(p.def.id);
        fresh.push(p.def);
      }
    }
    if (fresh.length) saveCompleted(this.spotId, this.completed, this.storage);
    return fresh;
  }

  /** Progress for display: persisted completion counts as done. */
  public snapshot(input: ChallengeInput): ChallengeProgress[] {
    return evaluateAll(this.defs, input, this.session).map((p) =>
      this.completed.has(p.def.id) ? { ...p, progress: 1, done: true } : p,
    );
  }
}
