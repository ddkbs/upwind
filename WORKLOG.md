# WORKLOG — UPWIND (Kitesurf Simulator)

## 2026-12-23
- **Projektstart & Architektur-Entscheidung**: Three.js + TypeScript + Vite + Vitest + Custom GLSL Ocean Shader statt Unreal Engine 5 gewählt (UE5 nicht installiert + binäre `.uasset`-Dateien blockieren parallele Subagents, atomare Commits und Physik-Unit-Tests).
- **Physik-Engine (`src/physics/`)**:
  - 8-Komponenten-Gerstner-Wellen (`waves.ts`) mit Tiefen-Dispersion, analytischen Normalen, Orbitalgeschwindigkeit, Jacobian-Foam, Shore-Damping und `lagoon-reef` Bathymetrie (flache Lagune + Outer Reef Kicker).
  - Marines Grenzschicht-Windfeld (`wind.ts`) mit logarithmischem Wind-Shear, mehrfrequenten Böen (±12 %) und Klippen-Windschatten.
  - Core XR 10m 5-Strut LEI Kite (`kite.ts`, `lines.ts`): Windfenster-Aerodynamik, scheinbarer Wind, $C_L/C_D$-Polare mit Backstall, Depower-Sheeting, 360°-Kite-Loops, Wassercrash & Wingtip-Relaunch, 4-Leinen-High-Y-Catenary.
  - Twin-Tip Board-Hydrodynamik, Wellen-Riding, Pop/Big Air, Crashes & Trick-Engine (`board.ts`, `controls.ts`, `tricks.ts`, `simulation.ts`): Simple/Pro-Steuerung, Upwind-Carving, Wave-Slashing, Front/Back Rolls, Indy/Tail/Nose Grabs, Megaloops.
- **Physics-Expert-Audit**: Kritischer Physics-Auditor prüfte alle 8 Physik-Module und behob 4 echte Bugs (Zenit-Gimbal-Snap per Parallel-Transport beseitigt, Upwind-Kantenlimit & Bar-Reach kalibriert, Airborne-Trick-Tracker + `bestJumpM` + Simple-Mode-Trim gefixt, Gerstner-Steilheits-Cap gegen Selbstüberschneidung ergänzt). **45/45 Tests grün**.
- **3D-Szene (`src/scene/`)**:
  - Custom GLSL Gerstner Ocean Shader (`OceanMesh.ts`) 1:1 synchron zur Physik mit Schlick-Fresnel, Beer-Lambert-Tiefenabsorption, Subsurface Scattering, dual-lobe GGX Sun Glints, lacy fBM Foam und 16-Punkt-Wake-Trail.
  - Physikalischer Rayleigh/Mie-Himmel + driftende Wolken + PMREM-Reflections (`SkyAndLighting.ts`).
  - 3 prozedurale Küsten-Spots (`CoastlineMesh.ts`): **Sandy Beach**, **Rocky Coast**, **Lagoon Reef**.
  - Core XR 10m 5-Strut Kite mit dynamischer Canopy-Billow-Animation, 6-Punkt-Bridle, 4 Leinen + Sensor-Bar (`KiteMesh.ts`), artikulierter Kiter mit 2-Bone-IK für Beine/Arme & Board-Grabs (`RiderMesh.ts`), Rooster-Tail-Spray & Splash-Partikel (`SpraySystem.ts`), 4-Modi-Kamera (`CameraRig.ts`).
- **Clay HUD & Web Audio (`src/ui/`, `src/audio/`)**:
  - Streng nach Davids Clay-Designsystem (`#1A1A1E`, 24 px Popover, Pill-Buttons, `#0A84FF` Akzent, kein AI-Fluff) mit Windfenster-Radar, Telemetrie-Pill, Trick-Banner, Spot-/Wind-/Kamera-Popover und prozeduralem Web-Audio-Synth (Brandung, Wind, Carving-Spray, Splashes).
- **Visuelles Browser-QA**: Live auf `127.0.0.1:5173` geprüft (0 JS-/WebGL-/GLSL-Fehler), alle 3 Spots + Steuerung + Tricks verifiziert. Zwei visuelle QA-Funde direkt behoben: Chase-Kamera-Framing für vollen Kite-Blick bei 12 Uhr/Jumps verbessert und Lagoon-Reef-Shorebreak-Streifen durch Strand-Distanzmaske + fBM-Warping beseitigt.
- **Pro-Kiter Steez-Redesign (`RiderMesh.ts`)**: Komplett neu geformte athletische Anatomie (`LatheGeometry`-Gliedmaßen, V-Taper-Neopren, Boardshorts über Wetsuit, Carbon-Hardshell-Trapez, Surfer-Haare & Sonnenbrille), tiefe asymmetrische Kitesurf-Haltung (gestrecktes vorderes Bein, gebeugtes hinteres Bein, 24–46° Lean-Back), einhändiges Cruisen und Big-Air-Bone-Out/Shifty.
- **Offen / Nächste mögliche Ausbaustufen**: Optional Gamepad-Support, weitere Kite-Modelle/Größen (z. B. 8m/12m), Directional Surfboard-Modus, Multiplayer/Ghost-Runs.
