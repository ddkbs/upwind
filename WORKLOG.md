# WORKLOG — UPWIND (Kitesurf Simulator)

## 2026-12-25 (Challenges, Slow-Mo-Replay, Rocky Coast)
- **Challenges pro Spot** (`src/game/challenges.ts`, Defs in `presets.ts`): je 4, leicht -> schwer (Sandy: 5 m, 300 m upwind, 720, 3x Combo clean+; Rocky: 8 m, 500 m, perfect Backroll, 4x Combo; Lagoon: 360, 400 m, 7 m, perfect 720). HUD-Pill "n/4 challenges" (aufklappbar), Toast bei Abschluss, Block im Summary-Board; localStorage `upwind.challenges.v1`.
- **Slow-Mo-Replay** (`src/replay/`): Ringpuffer ~12 s, bester Sprung (Score, dann Höhe, >=1,5 m) von Takeoff -0,5 s bis Landung +1 s; 0,3x mit Ease an den Enden, Orbit-Kamera, REPLAY-Pill. `V` / R3 startet, Esc/B/Tap beendet; "Watch best jump" im Summary.
- **Optik**: Rocky Coast kälter/dunkler (Reflexions-Tint, weniger Fresnel+Glint), Whitecaps als feine windgestreckte Spitze statt Klumpen (`thrCap` 0.60 regelt Menge).
- Commit-Reihenfolge nachträglich korrigiert (Ocean-Commit hatte Challenge-Presets mitgenommen), jeder Commit typecheckt einzeln.
- **Stand**: 125 Tests, tsc grün. Noch nicht gepusht (origin/main 52 hinter).
- **Offen**: Challenge-Ziele Rocky/Lagoon nach Gefühl tunen; Trick-Challenges matchen auf Trick-Namen (Umbenennen in `tricks.ts` bricht sie); Replay nur mit gescriptetem Crash getestet; echter Controller; im Phone-Summary scheint die HUD oben leicht durch.

## 2026-12-24 (Spiel-Loop, Gamepad, Optik-Pass)
- **Review-Ergebnis** als Anlass: Sandbox ohne Ziel, Tricks ohne Risiko, Score berechnet aber unsichtbar, ~24 Tasten ohne Gamepad.
- **Score-HUD**: Score/Combo-Pill, Trick-Toasts (Farbe = Grade, max 3), JUMP/Wipeout-Banner verschwindet jetzt korrekt (war UI-Linger-Timer).
- **Session-Summary**: Layout B (Vollbild-Board) von David gewählt, a/c entfernt; Tab öffnet, End session speichert Bestwerte pro Spot (`highscores.ts`, localStorage); Mindestwerte, damit "0 m" kein New best ist.
- **Input-Layer + Gamepad** (`src/input/`): ein InputManager für Tastatur+Pad, Hot-Plug, Deadzones; in der Luft werden A/D, W/S automatisch zu Spin/Flip (eigene `spin`/`flip`-Intents, lenken den Kite nicht mehr mit), Shift nur noch Alias.
- **Physik-Bug**: Leinenkraft bis 1e36 N, weil ein rückwärts loopender Kite Lift in Bewegungsrichtung bekam und sich aufschaukelte. Fix: Lift bei Rückströmung aus, Aero-Speed weich gesättigt, 5 kN Safety-Clamp; Regressionstest mit 36 Zufallsläufen.
- **Optik**: echter 4-Leiner (Y-Split 1,8 m über Bar, auch in `lines.ts`), Chase-Cam rahmt Rider (~17 % Bildhöhe) und weitet bei Kite im Zenit, Whitecaps windabhängig ab 10 kt (crest-locked, lacy), Plastik-Streifen entfernt (4 Normal-Oktaven mit fwidth-LOD), Wake als transparente Schaumspur (48 Punkte, ~5 s), weicherer Horizont.
- **Grafik High/Low** in Settings (Schatten, Pixel-Ratio, Instanzen), localStorage.
- **Stand**: 103 Tests, tsc, Build grün.
- **Offen**: Challenges pro Spot ("8 m springen", "720 landen", "500 m upwind"), Slow-Mo-Replay vom besten Sprung, Rocky Coast wirkt silbrig (Himmel/Basisfarbe), Grade-Schwellen per Spielgefühl nachziehen, echten Controller testen, Start-Taste vs. Maus-Menü-Status, Sourcemaps im Release-Build, große Dateien (CoastlineMesh 2,5k, RiderMesh 1,9k, board.step 550 Zeilen) aufteilen.

## 2026-12-24 (Tricks mit Gewicht & Risiko)
- **Landing-Grades** (`tricks.ts` `gradeLanding`, `board.ts`): perfect/clean/sketchy/crash aus Rotationsfehler (Roll/Pitch zu 2π, Heading vs. Fahrtrichtung mod 180°, Twin-Tip symmetrisch -> Switch ok) und Aufprall-vy. Grenzen: 12°/28°/55°, vy 9/11,5/15 m/s (Crash bei vy nur bei flachem Aufprall). Sketchy: -30 % Speed, halbe Punkte; perfect x1,5.
- **Rotation mit Trägheit** (`stepAirRotation`): Winkelgeschwindigkeit baut sich auf (18 rad/s²), rollt nach Loslassen weiter (Dämpfung 2/s ≈ 160° Auslauf), Gegenrichtung bremst (28 rad/s²); kleine Landehilfe nur bei langsamen Spins nahe Vollwinkel. Altes Einrasten auf 2π entfernt.
- **Pop/Höhe**: eine Formel `computePopVelocity` = Basis 3,6 + Charge 3,8 + Kite-Lift (cap 3,0) + Wellen-Kicker (cap 2,5) = max 12,9 m/s; Kite kann in der Luft max 0,5 g tragen; passiver Kite-Lift gecappt; 0,8 s Landing-Cooldown gegen sofortiges Wiederabheben. Ergebnis: ~8 m bei 20 kt (820 N), max ~15-18 m nur mit viel Wind + Kicker.
- **Sim-State-Contract** (für HUD): `lastLanding`, `combo`, `totalScore`, `sessionStats`; Punkte = Trickscore x Grade x (1 + 0,1·Combo, max 10).
- Tests angepasst: Spin-Dauern (Rampe), Jump-Höhen (Pop kleiner), R-mid-throw wartet auf Höhe. **93 Tests** grün.
- Offen: ~~pullForce-Spikes~~ (behoben, siehe oben); Schwellen (Grades, Combo-Bonus) per Spielgefühl nachziehen.

## 2026-12-24
- **Freies 360°-Carven & 180°-Wende / Carving Jibe (`board.ts`, `simulation.ts`, `RiderMesh.ts`)**:
  - `Q` / `E` steuern jetzt direktes, uneingeschränktes 360°-Carven (keine künstliche Tack-Wand mehr).
  - **`X`** startet eine flüssige 1,35 s 180°-Carving-Jibe (Wende auf den Gegenkurs) inkl. verstärktem Spray, automatischem Stance-Wechsel (`regular` ↔ `goofy`), Dual-Tack-Stabilisierung und automatischem Kite-Cross-Over im Simple-Mode.
- **King-of-the-Air Big Air, 360°/720°/1080°-Spins & echte Saltos (`board.ts`, `tricks.ts`, `controls.ts`)**:
  - Stärkerer Pop + Kite-Lift + Wellen-Kicker-Synergie für hohe 8–22 m Boosts mit echter Hangtime.
  - **`Shift + A/D`**: Schnelle 360° / 720° Double / 1080° Triple Front-/Back-Rolls.
  - **`Shift + W/S`**: Echte Kopf-über-Kopf Frontflip-/Backflip-Saltos & Double Saltos (inkl. kompaktem 3D-Salto-Tuck).
- **Board-Off / Board-Throw & Catch (`T` / `B`)**:
  - Abgekoppelte 3D-Board-Physik & -Animation (`twinTipGroup` löst sich von den Füßen, fliegt in einer 1,15 s Parabel mit 720°-Spin vor dem Kiter, freie Bein-Kick-Pose + Greif-Arm-IK beim Abwurf & Fangen). Landen ohne gefangenes Board führt realistisch zum Wipeout (`Landed without board`).
- **Echte First-Person-POV-Kamera (`RiderMesh.ts`, `CameraRig.ts`, `SceneController.ts`)**:
  - Kopf-Mesh wird im POV-Modus ausgeblendet; Kamera sitzt leicht zurückversetzt direkt im Körper (`getPovMount`, Near-Plane `0.07`, GoPro-SuperView `88°–94°` FOV), sodass Schultern, Arme, Bar, Beine, Twin-Tip und Board-Throws im Blickfeld bleiben und sich der Horizont bei Saltos & 360°/720° körperfest mitdreht.
- **Clay Onboarding-Tutorial (`TutorialOverlay.ts`, `Hud.ts`, `styles.css`)**:
  - Kurzes 3-Schritte-Tutorial im Clay-Stil beim ersten Webseiten-Besuch (`localStorage`), per `Enter`/`Esc` bedienbar und jederzeit über `? → Replay tutorial` erneut abrufbar.
- **Personalisierbarer Stealth-Black-Kite & 3D-Realismus-Critic (`KiteThemes.ts`, `KiteMesh.ts`, `OceanMesh.ts`, `CoastlineMesh.ts`, `Hud.ts`)**:
  - **5 Kite-Colorways** live im Clay-Settings-Menü wählbar (glossy Clay-Marble-Swatches, `localStorage`-persistiert), Standard: **Stealth Black** (matte Carbon/Obsidian-Canopy mit 1024 px Ripstop + 128 px Weave-Bump-Map, glänzende Carbon/Aluula-Leading-Edge, Titan-Nahtringe, Scalloped Trailing Edge, Bridle-Pulleys).
  - **Critical 3D Realism Critic**: Echtes 3D-Harness-zu-Bar-Rig (Chicken Loop, QR-Cuff, Swivel, 3D-Depower-Rope & Trim-Cleat), tieferer Ozean-Wellental-AO + Kapillar-Glints + türkiser Schaum-Übergang, glatte Küstenklippen ohne `flatShading`.
  - **Browser-QA**: 0 Konsolen-/Shader-Fehler; Bar + Chicken Loop + Depower-Rope 1:1 am visuellen Trapez-Haken verankert (Hände greifen die Bar jetzt ohne Lücke), POV-Nachziehlag entfernt (`currentPos.copy(desiredPos)`), Kamera vor Halskragen platziert (kein Torso-Clipping) und Blickwinkel auf Bar + Wellen + Kite geankert.
- **QA Bug-Hunter & Publish-Readiness (`731e299`, `f8351a6`, `f92b2a0`, `3a3d45b`)**:
  - Echten Wake-Bug behoben (`OceanMesh` lud die 16 ältesten statt neuesten Wake-Punkte); Spray & Kamera resetten sauber bei Spot-Wechsel/Reset; Tutorial & Slider blocken Spieltasten sauber; `dt=NaN`-Guard + `±720 m` Bucht-Grenze + Web-Audio-`visibilitychange`-Härtung (**54/54 Tests** grün).
  - Publish-Polish: Stealth-Black/Core-Yellow SVG-Favicon, Meta-/OG-Tags, Full-Viewport-CSS-Reset (kein 8 px Margin/Scrollbar), `base: './'` und `vendor-three` Chunk-Split.
- **Fotorealistischer Strand & Küsten-Overhaul (`CoastlineMesh.ts`, `SceneController.ts`)**:
  - Custom GLSL Nasssand-Spiegel-Swash-Shader (Schlick-Fresnel, GGX-Glanz, animierte Swash-Wasserlinie, windgeriffelte goldene Dünen, Quarz-Mikroglitzern, ±1600 m Küste), ~460 im Wind wippende Dünengras-Büschel, 4 geparkte LEI-Kites am Strand, dynamische Windfahnen, Dünenzaun, Treibholz, Kite-Club-Strandhütte mit Windsack, Basalt-Klippen-Shader + Leuchtturm (*Rocky Coast*) und Kaustik-Lagune + Palmen (*Lagoon Reef*). Live-Browser-QA aller 3 Spots mit 0 Konsolen-/Shader-Fehlern bestanden.
- **Verifikation**: `npm run build` + **54/54 Vitest-Tests** grün, Clay-HUD-Controls & `README.md` aktualisiert.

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
