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
});
