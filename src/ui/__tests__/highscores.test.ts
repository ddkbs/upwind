import { describe, expect, it } from 'vitest';
import { findNewBests, loadBests, recordSession, type StorageLike } from '../highscores';

function memoryStorage(initial: Record<string, string> = {}): StorageLike {
  const data = { ...initial };
  return {
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

const values = {
  bestHeightM: 6,
  bestAirtimeS: 3,
  bestTrickPoints: 500,
  totalScore: 900,
  distanceM: 1200,
  upwindM: 150,
};

describe('highscores', () => {
  it('starts empty and marks every non-zero value as a new best', () => {
    const s = memoryStorage();
    expect(loadBests('sandy-beach', s).totalScore).toBe(0);
    expect(recordSession('sandy-beach', values, s).size).toBe(6);
  });

  it('keys bests per spot and only raises them', () => {
    const s = memoryStorage();
    recordSession('sandy-beach', values, s);
    const worse = { ...values, bestHeightM: 4, totalScore: 1500 };
    const fresh = recordSession('sandy-beach', worse, s);
    expect([...fresh]).toEqual(['totalScore']);
    const b = loadBests('sandy-beach', s);
    expect(b.bestHeightM).toBe(6);
    expect(b.totalScore).toBe(1500);
    expect(loadBests('rocky-coast', s).totalScore).toBe(0);
  });

  it('survives corrupt storage and does not mark zeros', () => {
    const s = memoryStorage({ 'upwind.highscores.v1': '{nope' });
    expect(loadBests('x', s).bestHeightM).toBe(0);
    expect(findNewBests({ ...values, bestHeightM: 0 }, loadBests('x', s)).has('bestHeightM')).toBe(false);
  });
  it('ignores tiny values like 0.3 m upwind', () => {
    const none = { bestHeightM: 0, bestAirtimeS: 0, bestTrickPoints: 0, totalScore: 0, distanceM: 0, upwindM: 0 };
    expect(findNewBests({ ...none, upwindM: 0.3, distanceM: 57 }, none)).toEqual(new Set(['distanceM']));
  });
});
