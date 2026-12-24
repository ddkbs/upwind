import { cloneTree, copyInto } from './stateCopy';

export interface Timed {
  time: number;
}

/**
 * Fixed-capacity ring of state snapshots. Slots are allocated on first use and
 * reused afterwards, so steady-state recording does not create garbage.
 * Pushes closer together than `minIntervalS` are dropped to bound the rate.
 */
export class StateRing<T extends Timed> {
  private readonly slots: (T | undefined)[];
  private head = 0;
  private count = 0;
  private lastTime = -Infinity;

  constructor(
    public readonly capacity: number,
    private readonly minIntervalS = 0,
  ) {
    this.slots = new Array<T | undefined>(capacity).fill(undefined);
  }

  public get length(): number {
    return this.count;
  }

  /** Returns false when the snapshot was skipped by the rate limit. */
  public push(state: T): boolean {
    if (state.time < this.lastTime) this.clear(); // sim was reset / rewound
    if (state.time - this.lastTime < this.minIntervalS) return false;
    const slot = this.slots[this.head];
    if (slot) copyInto(slot as never, state as never);
    else this.slots[this.head] = cloneTree(state);
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.count + 1, this.capacity);
    this.lastTime = state.time;
    return true;
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
    this.lastTime = -Infinity;
  }

  /** i = 0 is the oldest stored snapshot. The object is live: do not keep it. */
  public at(i: number): T {
    const idx = (this.head - this.count + i + this.capacity * 2) % this.capacity;
    return this.slots[idx] as T;
  }

  public oldestTime(): number {
    return this.count ? this.at(0).time : Infinity;
  }

  /** Independent copies of every snapshot with t0 <= time <= t1, oldest first. */
  public extract(t0: number, t1: number): T[] {
    const out: T[] = [];
    for (let i = 0; i < this.count; i++) {
      const s = this.at(i);
      if (s.time >= t0 && s.time <= t1) out.push(cloneTree(s));
    }
    return out;
  }
}
