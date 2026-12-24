import { describe, expect, it } from 'vitest';
import { WIPEOUT_BANNER, bannerLingerMs } from '../bannerState';

describe('bannerLingerMs', () => {
  it('drops the wipeout prompt immediately once the crash ends', () => {
    expect(bannerLingerMs(WIPEOUT_BANNER, 1600)).toBe(0);
  });

  it('keeps trick callouts visible for the default linger', () => {
    expect(bannerLingerMs('Backroll 360', 1600)).toBe(1600);
  });
});
