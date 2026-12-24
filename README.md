# UPWIND

A realistic 3D kitesurfing simulator built with Three.js, TypeScript, custom GLSL ocean shaders, and a deterministic aerodynamics & hydrodynamics physics engine.

## Features

- **Realistic Ocean & Coastal Spots**: Multi-octave Gerstner wave spectrum shared between the GPU water shader (Fresnel reflections, subsurface scattering, depth-based color absorption, dynamic crest & shore foam) and the physics engine.
- **3 Coastal Environments**:
  - **Sandy Beach** — Golden dunes, sandbars, rolling Atlantic swell, and shorebreak.
  - **Rocky Coast** — Basalt cliffs, sea stacks, deep slate ocean, and heavier swell.
  - **Lagoon Reef** — Flat turquoise speed lagoon inside an outer breaking reef.
- **Core-Style 5-Strut LEI Kite Aerodynamics**: Full wind-window physics with apparent wind, angle-of-attack lift/drag polars, depower sheeting, 4-line catenary geometry, kite loops, water crashes, and relaunch.
- **Board Hydrodynamics & Rider**: Twin-tip edging, upwind carving, wave face riding, pop & big air, kite loops, front/back rolls, board grabs (Indy, Tail, Nose), and wipeouts with smooth water-start recovery.

## Controls

| Action | Keys |
|---|---|
| Steer Kite Left / Right | `A` / `D` or `←` / `→` |
| Sheet Bar In (Power) / Out (Depower) | `W` / `S` or `↑` / `↓` |
| Carve Left / Right (Edge Board) | `Q` / `E` |
| 180° Carving Jibe (Switch Stance) | `X` |
| Load & Pop (Jump) | `Space` |
| 360° / 720° Front & Back Rolls (Airborne) | `Shift` + `A` / `D` |
| Frontflip / Backflip Saltos (Airborne) | `Shift` + `W` / `S` |
| Board Throw & Catch (Airborne) | `T` |
| Board Grabs (Airborne) | `F` (Indy), `G` (Tail), `H` (Nose) |
| Kite Loop (Airborne) | Crank `A` or `D` fully |
| Water-Start / Relaunch | `R` |
| Cycle Camera | `C` |

## Development

```bash
npm install
npm run dev
npm run typecheck
npm test
```
