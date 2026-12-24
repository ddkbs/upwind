import { describe, expect, it } from 'vitest';
import { KitesurfSimulation, FIXED_DT } from '../simulation';
import { createDefaultControlInput } from '../controls';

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
});
