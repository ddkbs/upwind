import { describe, expect, it } from 'vitest';
import { KitesurfSimulation, FIXED_DT } from '../simulation';
import { createDefaultControlInput } from '../controls';
import type { TrickTrackingState } from '../tricks';

describe('KitesurfSimulation integration', () => {
  it('runs 5 seconds of steady freeriding without NaNs and maintains planing speed', () => {
    const sim = new KitesurfSimulation('sandy-beach');
    const input = createDefaultControlInput();

    for (let i = 0; i < 600; i++) {
      sim.stepFixed(FIXED_DT, input);
    }

    const s = sim.getState();
    expect(Number.isFinite(s.board.position.x)).toBe(true);
    expect(Number.isFinite(s.board.position.y)).toBe(true);
    expect(Number.isFinite(s.board.position.z)).toBe(true);
    expect(Number.isFinite(s.kite.position.x)).toBe(true);
    expect(Number.isFinite(s.kite.lineTensionN)).toBe(true);
    expect(s.board.speedMs).toBeGreaterThan(2.5);
    expect(s.kite.isCrashed).toBe(false);
  });

  it('switches spots cleanly and resets state to spot defaults', () => {
    const sim = new KitesurfSimulation('sandy-beach');
    sim.setSpot('rocky-coast');
    expect(sim.getState().spotId).toBe('rocky-coast');
    expect(sim.getState().windKnots).toBe(25);

    sim.setSpot('lagoon-reef');
    expect(sim.getState().spotId).toBe('lagoon-reef');
    expect(sim.getState().windKnots).toBe(22);
  });

  it('launches airborne when loading Space and releasing with sheeted kite', () => {
    const sim = new KitesurfSimulation('lagoon-reef');
    const input = createDefaultControlInput();
    input.sheet = 0.85;

    // Build speed first
    for (let i = 0; i < 240; i++) {
      sim.stepFixed(FIXED_DT, input);
    }

    // Load pop
    const holdInput = { ...input, jumpHeld: true, sheet: 0.95 };
    for (let i = 0; i < 60; i++) {
      sim.stepFixed(FIXED_DT, holdInput);
    }

    // Trigger jump
    sim.stepFixed(FIXED_DT, { ...input, jumpHeld: false, jumpTriggered: true, sheet: 0.95 });

    let peakHeight = 0;
    for (let i = 0; i < 180; i++) {
      sim.stepFixed(FIXED_DT, { ...input, sheet: 0.9 });
      peakHeight = Math.max(peakHeight, sim.getState().board.heightAboveWater);
    }

    expect(peakHeight).toBeGreaterThan(1.2);
  });

  it('tracks airborne tricks, fires onTrickLanded, and records actual peak jump height in bestJumpM', () => {
    const landedLabels: string[] = [];
    const sim = new KitesurfSimulation('lagoon-reef', undefined, {
      onTrickLanded: (trick) => landedLabels.push(trick.label),
    });
    const input = { ...createDefaultControlInput('simple'), sheet: 0.85 };

    for (let i = 0; i < 240; i++) {
      sim.stepFixed(FIXED_DT, input);
    }
    for (let i = 0; i < 60; i++) {
      sim.stepFixed(FIXED_DT, { ...input, jumpHeld: true, sheet: 0.95 });
    }
    sim.stepFixed(FIXED_DT, { ...input, jumpHeld: false, jumpTriggered: true, sheet: 0.95 });

    let peakHeight = 0;
    for (let i = 0; i < 420; i++) {
      const s = sim.stepFixed(FIXED_DT, { ...input, sheet: 0.9 });
      peakHeight = Math.max(peakHeight, s.board.heightAboveWater);
    }

    const end = sim.getState();
    expect(peakHeight).toBeGreaterThan(1.5);
    expect(landedLabels.length).toBeGreaterThanOrEqual(1);
    expect(end.totalScore).toBeGreaterThan(0);
    expect(end.bestJumpM).toBeGreaterThan(1.5);
  });

  it('maintains smooth planing speed and keeps windWindowPos normalized during default freeriding', () => {
    const sim = new KitesurfSimulation('sandy-beach');
    const input = createDefaultControlInput('simple');

    for (let i = 0; i < 120 * 10; i++) {
      const s = sim.stepFixed(FIXED_DT, input);
      expect(s.windWindowPos.x).toBeGreaterThanOrEqual(-1);
      expect(s.windWindowPos.x).toBeLessThanOrEqual(1);
      expect(s.windWindowPos.y).toBeGreaterThanOrEqual(0);
      expect(s.windWindowPos.y).toBeLessThanOrEqual(1);
    }

    const end = sim.getState();
    expect(end.board.speedKnots).toBeGreaterThan(8.0);
    expect(end.kite.isCrashed).toBe(false);
    expect(end.rider.posture).not.toBe('crashing');
  });

  it('completes a 180-degree carving jibe in Simple mode, switches stance, and scores CARVING JIBE', () => {
    const landedLabels: string[] = [];
    const sim = new KitesurfSimulation('lagoon-reef', undefined, {
      onTrickLanded: (trick) => landedLabels.push(trick.label),
    });
    sim.setWindKnots(16);
    const baseInput = createDefaultControlInput('simple');

    // Settle onto steady water planing first
    const cruiseInput = { ...baseInput, sheet: 0.45 };
    for (let i = 0; i < 180; i++) {
      sim.stepFixed(FIXED_DT, cruiseInput);
    }
    const beforeJibe = sim.getState();
    expect(beforeJibe.board.isAirborne).toBe(false);
    expect(beforeJibe.rider.stance).toBe('regular');

    // Trigger 180-degree jibe and ride through completion
    sim.stepFixed(FIXED_DT, { ...cruiseInput, jibeTriggered: true });
    for (let i = 0; i < 240; i++) {
      sim.stepFixed(FIXED_DT, cruiseInput);
    }

    const afterJibe = sim.getState();
    expect(afterJibe.rider.stance).toBe('goofy');
    expect(landedLabels).toContain('CARVING JIBE');
    expect(afterJibe.kite.isCrashed).toBe(false);
  });

  it('ignores dt = 0, negative dt, and NaN without poisoning simulation state', () => {
    const sim = new KitesurfSimulation('sandy-beach');
    const input = createDefaultControlInput('simple');
    const before = sim.getState();

    sim.step(0, input);
    sim.step(-0.1, input);
    sim.step(Number.NaN, input);
    sim.stepFixed(0, input);
    sim.stepFixed(-0.02, input);
    sim.stepFixed(Number.NaN, input);

    expect(sim.getState().time).toBe(before.time);
    expect(Number.isFinite(sim.getState().board.position.x)).toBe(true);

    // Subsequent normal step advances cleanly (accumulator was not poisoned by NaN)
    sim.step(0.02, input);
    expect(sim.getState().time).toBeGreaterThan(0);
    expect(Number.isFinite(sim.getState().board.position.x)).toBe(true);
  });

  it('recovers cleanly when pressing R mid-board-throw without NaNs or stuck detached board', () => {
    const sim = new KitesurfSimulation('lagoon-reef');
    const input = { ...createDefaultControlInput('simple'), sheet: 0.9 };

    for (let i = 0; i < 180; i++) {
      sim.stepFixed(FIXED_DT, input);
    }
    for (let i = 0; i < 60; i++) {
      sim.stepFixed(FIXED_DT, { ...input, jumpHeld: true, sheet: 0.95 });
    }
    sim.stepFixed(FIXED_DT, { ...input, jumpHeld: false, jumpTriggered: true, sheet: 0.95 });

    // Fly up above 1.0m (whichever launch got us there) and trigger board throw
    for (let i = 0; i < 360; i++) {
      const s = sim.stepFixed(FIXED_DT, input);
      if (s.board.isAirborne && s.board.heightAboveWater > 1.0) break;
    }
    sim.stepFixed(FIXED_DT, { ...input, boardThrowTriggered: true });
    expect(sim.getState().rider.boardOff.active).toBe(true);

    // Press R (relaunch) mid-throw
    const recovered = sim.stepFixed(FIXED_DT, { ...input, relaunchTriggered: true });
    expect(recovered.board.isAirborne).toBe(false);
    expect(recovered.rider.boardOff.active).toBe(false);
    expect(recovered.rider.posture).toBe('waterstart');
    expect(Number.isFinite(recovered.board.position.x)).toBe(true);
    expect(Number.isFinite(recovered.kite.position.y)).toBe(true);
  });

  it('keeps the rider within the soft alongshore bay boundary when riding far along X', () => {
    const sim = new KitesurfSimulation('sandy-beach');
    const input = createDefaultControlInput('simple');
    // Force rider near the eastern bay edge and ride further east
    const s = sim.getState();
    s.board.position.x = 718;
    s.board.velocity.x = 12;
    s.board.headingRad = 0;

    for (let i = 0; i < 120; i++) {
      sim.stepFixed(FIXED_DT, input);
    }

    expect(Math.abs(sim.getState().board.position.x)).toBeLessThanOrEqual(720);
    expect(Number.isFinite(sim.getState().board.position.x)).toBe(true);
  });

  describe('landing contract (lastLanding, combo, totalScore, sessionStats)', () => {
    /** Puts the rider 5 cm above the water, falling, as if a 6 m jump just ended. */
    function forceTouchdown(sim: KitesurfSimulation, airRollRad: number, vy = -6): void {
      const s = sim.getState();
      s.board.isAirborne = true;
      s.board.position.y = -0.1;
      s.board.heightAboveWater = 0.1;
      s.board.velocity = { x: s.board.velocity.x, y: vy, z: s.board.velocity.z };
      s.rider.airRollRad = airRollRad;
      s.rider.boardOff.active = false;
      const tracker = (sim as unknown as { trickTracker: TrickTrackingState }).trickTracker;
      tracker.wasAirborne = true;
      tracker.peakHeightM = 6.2;
      tracker.airtimeS = 2.4;
      tracker.maxRollRad = Math.PI * 2;
      tracker.rollSign = 1;
    }

    function landOnce(sim: KitesurfSimulation, airRollRad: number, vy?: number) {
      forceTouchdown(sim, airRollRad, vy);
      return sim.stepFixed(FIXED_DT, createDefaultControlInput('pro'));
    }

    it('starts with an empty contract', () => {
      const s = new KitesurfSimulation('sandy-beach').getState();
      expect(s.lastLanding).toBeNull();
      expect(s.combo).toBe(0);
      expect(s.totalScore).toBe(0);
      expect(s.sessionStats).toEqual({
        jumps: 0,
        bestHeightM: 0,
        bestAirtimeS: 0,
        bestTrickPoints: 0,
        crashes: 0,
        distanceM: 0,
        upwindM: 0,
      });
    });

    it('records a perfect landing once, with points, height, airtime and time stamp', () => {
      const sim = new KitesurfSimulation('sandy-beach');
      const s = landOnce(sim, 0.03);
      expect(s.lastLanding).not.toBeNull();
      expect(s.lastLanding?.grade).toBe('perfect');
      expect(s.lastLanding?.trickName).toContain('360 FRONT ROLL');
      expect(s.lastLanding?.points).toBeGreaterThan(0);
      expect(s.lastLanding?.heightM).toBe(6.2);
      expect(s.lastLanding?.airtimeS).toBe(2.4);
      expect(s.lastLanding?.rotationErrorDeg).toBeLessThan(5);
      expect(s.combo).toBe(1);
      expect(s.totalScore).toBe(s.lastLanding?.points);
      expect(s.sessionStats.jumps).toBe(1);
      expect(s.sessionStats.bestHeightM).toBe(6.2);
      expect(s.sessionStats.bestTrickPoints).toBe(s.lastLanding?.points);

      // t is set once per landing: later steps keep the same record
      const t = s.lastLanding?.t;
      const later = sim.stepFixed(FIXED_DT, createDefaultControlInput('pro'));
      expect(later.lastLanding?.t).toBe(t);
      expect(later.sessionStats.jumps).toBe(1);
    });

    it('builds a combo on clean landings and pays more for it', () => {
      const sim = new KitesurfSimulation('sandy-beach');
      const first = landOnce(sim, 0.03).lastLanding?.points ?? 0;
      const second = landOnce(sim, 0.03);
      expect(second.combo).toBe(2);
      expect(second.lastLanding?.points).toBeGreaterThan(first);
    });

    it('resets the combo on a crash and counts it, with zero points', () => {
      const sim = new KitesurfSimulation('sandy-beach');
      landOnce(sim, 0.03);
      const scoreBefore = landOnce(sim, 0.03).totalScore;
      expect(sim.getState().combo).toBe(2);

      const crashed = landOnce(sim, Math.PI * 0.9);
      expect(crashed.lastLanding?.grade).toBe('crash');
      expect(crashed.lastLanding?.points).toBe(0);
      expect(crashed.combo).toBe(0);
      expect(crashed.sessionStats.crashes).toBe(1);
      expect(crashed.sessionStats.jumps).toBe(3);
      expect(crashed.totalScore).toBe(scoreBefore);
    });

    it('resets the combo on a sketchy landing and halves its trick points', () => {
      const sim = new KitesurfSimulation('sandy-beach');
      const perfect = landOnce(sim, 0.03).lastLanding?.points ?? 0;
      const sketchy = landOnce(sim, (40 * Math.PI) / 180);
      expect(sketchy.lastLanding?.grade).toBe('sketchy');
      expect(sketchy.combo).toBe(0);
      expect(sketchy.sessionStats.crashes).toBe(0);
      expect(sketchy.lastLanding?.points).toBeLessThan(perfect / 2);
    });

    it('does not record small hops and tracks distance and upwind progress', () => {
      const sim = new KitesurfSimulation('sandy-beach');
      forceTouchdown(sim, 0);
      (sim as unknown as { trickTracker: TrickTrackingState }).trickTracker.peakHeightM = 0.6;
      const hop = sim.stepFixed(FIXED_DT, createDefaultControlInput('pro'));
      expect(hop.lastLanding).toBeNull();
      expect(hop.combo).toBe(0);

      const input = createDefaultControlInput('pro');
      for (let i = 0; i < 240; i++) sim.stepFixed(FIXED_DT, input);
      const stats = sim.getState().sessionStats;
      expect(stats.distanceM).toBeGreaterThan(3);
      expect(stats.upwindM).toBeGreaterThanOrEqual(0);
      expect(stats.upwindM).toBeLessThanOrEqual(stats.distanceM + 1e-6);
    });
  });
});
