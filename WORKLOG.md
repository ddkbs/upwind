# WORKLOG — UPWIND (Kitesurf Simulator)

## 2026-12-23
- **Projektstart & Architektur-Entscheidung**: Three.js + TypeScript + Vite + Vitest + Custom GLSL Ocean Shader statt Unreal Engine 5 gewählt (UE5 nicht installiert + binäre `.uasset`-Dateien blockieren parallele Subagents, atomare Commits und Physik-Unit-Tests).
- **Name & UI-Stil**: Projektname `UPWIND`. Clay-Design-Guide (`~/Desktop/Projects/agent_knowledge/design/clay/README.md`) + Referenzbilder geprüft für minimalistisches, ruhiges Dark-HUD (`#1A1A1E`, 24px Radius, `#0A84FF` Akzent).
- **Scaffold**: Repo initialisiert, `package.json`, `tsconfig.json`, `vite.config.ts`, `src/types/simulation.ts` angelegt.
- **Offen**: Dependencies installieren, Physik-Engine (Wellen, Wind, Kite, Board, Rider, Tricks), Physics-Expert-Audit, 3D-Szene (Ocean Shader, Sky, 3 Spots, Core-Kite, Rider, Spray), Clay HUD, Browser-QA.
