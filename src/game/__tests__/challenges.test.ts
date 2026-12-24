import { describe, expect, it } from 'vitest';
import {
  ChallengeTracker,
  evaluateChallenge,
  loadCompleted,
  newChallengeSession,
  recordLanding,
} from '../challenges';
import { SPOT_LIST } from '../../spots/presets';
import { EMPTY_STATS, type LandingInfo } from '../../ui/sessionTypes';
import type { StorageLike } from '../../ui/highscores';
import type { ChallengeDef } from '../../types';

function memoryStorage(): StorageLike {
  const data: Record<string, string> = {};
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
}

const landing = (over: Partial<LandingInfo>): LandingInfo => ({
  grade: 'clean',
  trickName: 'JUMP',
  points: 100,
  heightM: 3,
  airtimeS: 1,
  rotationErrorDeg: 5,
  t: 1,
  ...over,
});

const input = (stats = {}, combo = 0, totalScore = 0) => ({
  stats: { ...EMPTY_STATS, ...stats },
  combo,
  totalScore,
});

describe('spot challenge definitions', () => {
  it('every spot has 3-4 challenges with unique ids', () => {
    for (const spot of SPOT_LIST) {
      expect(spot.challenges.length).toBeGreaterThanOrEqual(3);
      expect(spot.challenges.length).toBeLessThanOrEqual(4);
      expect(new Set(spot.challenges.map((c) => c.id)).size).toBe(spot.challenges.length);
    }
  });
});

describe('evaluateChallenge', () => {
  const jump: ChallengeDef = { id: 'j', title: 'Jump 8 m', kind: 'height', target: 8 };
  it('reports partial progress and completion', () => {
    const s = newChallengeSession();
    const half = evaluateChallenge(jump, input({ bestHeightM: 4 }), s);
    expect(half.progress).toBeCloseTo(0.5);
    expect(half.done).toBe(false);
    expect(evaluateChallenge(jump, input({ bestHeightM: 9 }), s)).toMatchObject({ progress: 1, done: true });
  });

  it('combo uses the best streak seen, even after it broke', () => {
    const def: ChallengeDef = { id: 'c', title: '3x', kind: 'combo', target: 3 };
    const s = newChallengeSession();
    s.bestCombo = 3;
    expect(evaluateChallenge(def, input({}, 0), s).done).toBe(true);
  });

  it('trick challenges need the name and a minimum grade', () => {
    const def: ChallengeDef = {
      id: 'pb', title: 'Perfect backroll', kind: 'trick', match: ['BACK ROLL'], minGrade: 'perfect',
    };
    const s = newChallengeSession();
    recordLanding([def], s, landing({ trickName: '360 BACK ROLL', grade: 'clean' }));
    expect(evaluateChallenge(def, input(), s).done).toBe(false);
    recordLanding([def], s, landing({ trickName: '360 FRONT ROLL', grade: 'perfect' }));
    expect(evaluateChallenge(def, input(), s).done).toBe(false);
    recordLanding([def], s, landing({ trickName: '720 DOUBLE BACK ROLL + TAIL GRAB', grade: 'perfect' }));
    expect(evaluateChallenge(def, input(), s).done).toBe(true);
  });

  it('a crash never counts', () => {
    const def: ChallengeDef = { id: 'r', title: '720', kind: 'trick', match: ['720'], minGrade: 'sketchy' };
    const s = newChallengeSession();
    recordLanding([def], s, landing({ trickName: '720 DOUBLE FRONT ROLL', grade: 'crash' }));
    expect(evaluateChallenge(def, input(), s).done).toBe(false);
  });
});

describe('ChallengeTracker', () => {
  const defs: ChallengeDef[] = [
    { id: 'a', title: 'Jump 5 m', kind: 'height', target: 5 },
    { id: 'b', title: 'Land a 720', kind: 'trick', match: ['720'], minGrade: 'sketchy' },
  ];

  it('reports each completion once and persists per spot', () => {
    const store = memoryStorage();
    const tr = new ChallengeTracker('sandy-beach', defs, store);
    expect(tr.update(input({ bestHeightM: 2 }), null)).toEqual([]);
    expect(tr.update(input({ bestHeightM: 6 }), null).map((d) => d.id)).toEqual(['a']);
    expect(tr.update(input({ bestHeightM: 7 }), null)).toEqual([]);
    expect(loadCompleted('sandy-beach', store)).toEqual(new Set(['a']));
    expect(loadCompleted('rocky-coast', store).size).toBe(0);
  });

  it('ignores a landing that existed before it started, but counts new ones', () => {
    const tr = new ChallengeTracker('s', defs, memoryStorage());
    const old = landing({ trickName: '720 DOUBLE BACK ROLL', t: 5 });
    expect(tr.update(input(), old)).toEqual([]);
    const fresh = tr.update(input(), { ...old, t: 9 });
    expect(fresh.map((d) => d.id)).toEqual(['b']);
  });

  it('keeps completion across a session reset and a new tracker', () => {
    const store = memoryStorage();
    const tr = new ChallengeTracker('s', defs, store);
    tr.update(input({ bestHeightM: 6 }), null);
    tr.resetSession();
    const snap = tr.snapshot(input());
    expect(snap[0]?.done).toBe(true);
    expect(snap[1]?.done).toBe(false);
    expect(new ChallengeTracker('s', defs, store).snapshot(input())[0]?.done).toBe(true);
  });

  it('survives broken storage', () => {
    const bad: StorageLike = { getItem: () => '{nope', setItem: () => { throw new Error('full'); } };
    const tr = new ChallengeTracker('s', defs, bad);
    expect(() => tr.update(input({ bestHeightM: 6 }), null)).not.toThrow();
  });
});
