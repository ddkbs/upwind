export const WIPEOUT_BANNER = 'Wipeout — press R to relaunch';

/**
 * When live banner text ends, decide how long the last text stays visible.
 * Trick callouts linger briefly after landing; the wipeout prompt must vanish
 * as soon as the rider is back up, otherwise it contradicts what is on screen.
 */
export function bannerLingerMs(lastText: string, defaultLingerMs: number): number {
  return lastText === WIPEOUT_BANNER ? 0 : defaultLingerMs;
}
