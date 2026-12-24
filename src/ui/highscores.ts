import type { SessionStats } from './sessionTypes';

/** Personal bests for one spot. */
export interface SpotBests {
  bestHeightM: number;
  bestAirtimeS: number;
  bestTrickPoints: number;
  totalScore: number;
  distanceM: number;
  upwindM: number;
}

export type BestKey = keyof SpotBests;

export const BEST_KEYS: readonly BestKey[] = [
  'bestHeightM',
  'bestAirtimeS',
  'bestTrickPoints',
  'totalScore',
  'distanceM',
  'upwindM',
];

/** Smallest value that counts as a best, so "0 m" never shows as a new best. */
const MIN_BEST: SpotBests = {
  bestHeightM: 0.5,
  bestAirtimeS: 0.3,
  bestTrickPoints: 1,
  totalScore: 1,
  distanceM: 10,
  upwindM: 5,
};

export const STORAGE_KEY = 'upwind.highscores.v1';

type Store = Record<string, Partial<SpotBests>>;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function emptyBests(): SpotBests {
  return {
    bestHeightM: 0,
    bestAirtimeS: 0,
    bestTrickPoints: 0,
    totalScore: 0,
    distanceM: 0,
    upwindM: 0,
  };
}

function readStore(storage: StorageLike | null): Store {
  if (!storage) return {};
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

export function loadBests(spotId: string, storage: StorageLike | null = defaultStorage()): SpotBests {
  const entry = readStore(storage)[spotId] ?? {};
  const out = emptyBests();
  for (const key of BEST_KEYS) {
    const v = entry[key];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[key] = v;
  }
  return out;
}

/** Flatten a session into the comparable values stored as personal bests. */
export function sessionValues(stats: SessionStats, totalScore: number): SpotBests {
  return {
    bestHeightM: stats.bestHeightM,
    bestAirtimeS: stats.bestAirtimeS,
    bestTrickPoints: stats.bestTrickPoints,
    totalScore,
    distanceM: stats.distanceM,
    upwindM: stats.upwindM,
  };
}

/** Keys where this session beats the stored best (a first non-zero result counts). */
export function findNewBests(values: SpotBests, bests: SpotBests): Set<BestKey> {
  const out = new Set<BestKey>();
  for (const key of BEST_KEYS) {
    if (values[key] >= MIN_BEST[key] && values[key] > bests[key]) out.add(key);
  }
  return out;
}

/** Persist any improved bests for a spot. Returns the new-best keys. */
export function recordSession(
  spotId: string,
  values: SpotBests,
  storage: StorageLike | null = defaultStorage(),
): Set<BestKey> {
  const bests = loadBests(spotId, storage);
  const fresh = findNewBests(values, bests);
  if (fresh.size === 0 || !storage) return fresh;
  const store = readStore(storage);
  const next = { ...bests };
  for (const key of fresh) next[key] = values[key];
  store[spotId] = next;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // storage full or blocked: bests just won't persist
  }
  return fresh;
}
