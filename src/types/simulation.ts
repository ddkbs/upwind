export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type SpotId = 'sandy-beach' | 'rocky-coast' | 'lagoon-reef';

export type KiteThemeId =
  | 'stealth-black'
  | 'core-yellow'
  | 'aluula-gold'
  | 'sunset-coral'
  | 'glacier-ice';

export type ControlMode = 'simple' | 'pro';

export type CameraMode = 'chase' | 'cinematic' | 'pov' | 'kite';

export type GrabType = 'none' | 'indy' | 'tail' | 'nose';

export type RiderPosture =
  | 'riding'
  | 'edging'
  | 'loading'
  | 'airborne'
  | 'grabbing'
  | 'crashing'
  | 'waterstart';

export type TrickType =
  | 'none'
  | 'jump'
  | 'big-air'
  | 'kite-loop'
  | 'megaloop'
  | 'back-roll'
  | 'front-roll'
  | 'double-back-roll'
  | 'double-front-roll'
  | 'triple-spin'
  | 'backflip'
  | 'frontflip'
  | 'double-flip'
  | 'board-throw'
  | 'indy-grab'
  | 'tail-grab'
  | 'nose-grab'
  | 'carving-jibe'
  | 'wave-slash';

export type BoardOffPhase = 'attached' | 'throwing' | 'airborne' | 'catching';

export interface BoardOffState {
  /** True while board is detached from rider's feet */
  active: boolean;
  phase: BoardOffPhase;
  /** Normalized progress [0, 1] through the throw-spin-catch arc */
  progress: number;
  /** Board offset relative to rider's board-mount frame (meters) */
  offset: Vec3;
  /** 3D tumbling rotation of the detached board (radians) */
  spinRad: Vec3;
  /** Number of completed board throws caught in the current jump */
  throwsCompleted: number;
}

export interface WaveComponent {
  /** Normalized propagation direction X */
  dirX: number;
  /** Normalized propagation direction Z */
  dirZ: number;
  /** Wavelength in meters */
  wavelength: number;
  /** Wave amplitude in meters (half trough-to-crest height) */
  amplitude: number;
  /** Gerstner steepness Q_i (sum of steepness <= 0.85 to prevent crest loops) */
  steepness: number;
  /** Initial phase offset in radians */
  phase: number;
}

export interface WaveSample {
  /** Surface elevation Y in meters */
  height: number;
  /** Unit surface normal pointing upward */
  normal: Vec3;
  /** Surface orbital water velocity in m/s */
  velocity: Vec3;
  /** Breaking / whitecap foam intensity in [0, 1] */
  foam: number;
  /** Approximate water depth in meters (0 at shoreline, positive offshore) */
  depth: number;
}

export interface WindSample {
  /** Wind velocity vector in m/s (direction wind blows TOWARD) */
  velocity: Vec3;
  /** Scalar wind speed in knots */
  speedKnots: number;
  /** Turbulence / gust multiplier around 1.0 */
  gustFactor: number;
}

export interface SpotConfig {
  id: SpotId;
  name: string;
  subtitle: string;
  /** Z coordinate where beach/cliff meets mean sea level (ocean is z > shoreZ) */
  shoreZ: number;
  /** Bathymetry slope: meters of depth per meter offshore */
  seabedSlope: number;
  /** Shallow water absorption tint (hex) */
  shallowColor: string;
  /** Deep offshore water tint (hex) */
  deepColor: string;
  /** Sun elevation in degrees above horizon */
  sunElevationDeg: number;
  /** Sun azimuth in degrees */
  sunAzimuthDeg: number;
  /** Default true wind speed at 10m height in knots */
  defaultWindKnots: number;
  /** Wind blowing-toward angle in radians in XZ plane (0 = +X, PI/2 = +Z) */
  windDirectionRad: number;
  /** Multi-octave Gerstner wave spectrum (8 components) */
  waves: WaveComponent[];
  /** Optional cliff wind-shadow strength near shore [0, 1] */
  cliffShadow: number;
  /** Per-spot goals, easiest first (see src/game/challenges.ts) */
  challenges: ChallengeDef[];
}

export type ChallengeGrade = 'sketchy' | 'clean' | 'perfect';

/** One goal for a spot. `kind` picks the metric, `target` its threshold. */
export type ChallengeDef = { id: string; title: string } & (
  | { kind: 'height'; target: number }
  | { kind: 'airtime'; target: number }
  | { kind: 'upwind'; target: number }
  | { kind: 'distance'; target: number }
  | { kind: 'score'; target: number }
  | { kind: 'combo'; target: number }
  /** Land a trick whose name contains `match` at `minGrade` or better */
  | { kind: 'trick'; match: string[]; minGrade: ChallengeGrade; target?: number }
);

export interface KiteModelSpec {
  name: string;
  areaM2: number;
  spanM: number;
  chordM: number;
  lineLengthM: number;
  massKg: number;
  minAoaRad: number;
  maxAoaRad: number;
  stallAoaRad: number;
  maxCl: number;
  baseCd: number;
  turnRateRadS: number;
}

export interface KiteState {
  /** World-space center of effort of the kite */
  position: Vec3;
  /** World-space linear velocity in m/s */
  velocity: Vec3;
  /** Kite local forward axis (leading edge direction) */
  forward: Vec3;
  /** Kite local up axis (pointing out of canopy back/top) */
  up: Vec3;
  /** Kite local right axis (starboard wingtip) */
  right: Vec3;
  /** Azimuth in wind window: -PI/2 (9 o'clock) to +PI/2 (3 o'clock), 0 = straight downwind */
  azimuthRad: number;
  /** Elevation in wind window: 0 (water) to PI/2 (12 o'clock zenith) */
  elevationRad: number;
  /** Roll/heading orientation of kite canopy around its tether axis */
  rollRad: number;
  /** Current aerodynamic angle of attack in radians */
  aoaRad: number;
  /** Total tension across all lines in Newtons */
  lineTensionN: number;
  /** Normalized power output [0, 1] */
  powerFactor: number;
  /** Angular velocity of steering turn in rad/s */
  turnRateRadS: number;
  /** Cumulative rotation during an active kite loop (radians) */
  loopProgressRad: number;
  /** True while executing a full 360-degree kite loop */
  isLooping: boolean;
  /** True if kite has impacted the water */
  isCrashed: boolean;
  /** Seconds elapsed since kite water crash */
  crashTimer: number;
  /** Canopy tension / billowing animation factor [0, 1] */
  canopyBillow: number;
  /** Force vector exerted by the lines onto the rider's harness (Newtons) */
  pullForce: Vec3;
}

export interface LineSetState {
  barCenter: Vec3;
  barLeft: Vec3;
  barRight: Vec3;
  ySplit: Vec3;
  frontLeft: Vec3[];
  frontRight: Vec3[];
  rearLeft: Vec3[];
  rearRight: Vec3[];
  tensionN: number;
  slackFactor: number;
}

export interface BoardState {
  position: Vec3;
  velocity: Vec3;
  /** Heading in XZ plane (radians, 0 = +X, PI/2 = +Z) */
  headingRad: number;
  /** Nose pitch up/down in radians */
  pitchRad: number;
  /** Heel/edge roll angle in radians */
  rollRad: number;
  /** Angular yaw rate in rad/s */
  yawRate: number;
  /** Horizontal speed in m/s */
  speedMs: number;
  /** Horizontal speed in knots */
  speedKnots: number;
  /** True when board is clear of the water surface */
  isAirborne: boolean;
  /** Vertical clearance above local wave height in meters */
  heightAboveWater: number;
  /** Local wave slope along board heading in radians */
  waveSlopeRad: number;
  /** Rail edge engagement [0, 1] */
  edgeGrip: number;
  /** Water spray intensity [0, 1] */
  sprayIntensity: number;
  /** Board carving direction [-1, 1] */
  carvingDir: number;
  /** Remaining duration (s) of an active 180-degree carving jibe/transition */
  jibeTimer: number;
  /** Target heading (rad) for an active 180-degree carving jibe */
  jibeTargetHeadingRad: number;
}

export interface RiderState {
  posture: RiderPosture;
  stance: 'regular' | 'goofy';
  /** Body lean back against kite pull in radians */
  leanAngleRad: number;
  /** Knee bend compression [0, 1] */
  kneeFlex: number;
  /** Upper torso twist toward kite in radians */
  torsoTwistRad: number;
  /** Bar sheeting [0 = depowered/bar out, 1 = powered/bar in] */
  barSheeting: number;
  /** Bar steering [-1 = left, +1 = right] */
  barSteer: number;
  /** Active mid-air board grab */
  grab: GrabType;
  /** Airborne spin accumulation (radians) */
  airPitchRad: number;
  airYawRad: number;
  airRollRad: number;
  /** Airborne angular velocities (rad/s): spins build up and coast, they do not stop with the key */
  airRollRateRadS: number;
  airPitchRateRadS: number;
  /** Detached board-off / board-throw state while airborne */
  boardOff: BoardOffState;
  /** Seconds remaining in wipeout/crash state */
  crashTimer: number;
  /** Reason for the latest crash (for HUD feedback) */
  crashReason: string;
  /** Pop load charge [0, 1] while holding Space on water */
  popCharge: number;
  /** Seconds after a landing during which passive kite lift cannot re-launch the rider */
  landingCooldownS: number;
  /** World-space harness attachment point */
  harnessPos: Vec3;
  /** World-space control bar center */
  barPos: Vec3;
  /** World-space rider head position */
  headPos: Vec3;
}

export type LandingGrade = 'perfect' | 'clean' | 'sketchy' | 'crash';

/** Raw result of a touchdown, produced by the board step */
export interface BoardLanding {
  grade: LandingGrade;
  /** Worst of roll / pitch / sideways error against a clean landing orientation (deg) */
  rotationErrorDeg: number;
  /** Vertical speed at touchdown (m/s, positive) */
  impactSpeedMs: number;
  /** Why it was a crash (empty otherwise) */
  crashReason: string;
}

/** Result of the latest recorded landing; stable contract read by the HUD */
export interface LandingRecord {
  grade: LandingGrade;
  /** Label of the trick that was landed (or attempted, on a crash) */
  trickName: string;
  /** Points awarded after grade and combo multipliers (0 on a crash) */
  points: number;
  heightM: number;
  airtimeS: number;
  rotationErrorDeg: number;
  /** Simulation time (s) at touchdown; set once per landing */
  t: number;
}

export interface SessionStats {
  /** Recorded jump landings (>= 1.5 m peak, or any crash landing) */
  jumps: number;
  bestHeightM: number;
  bestAirtimeS: number;
  bestTrickPoints: number;
  crashes: number;
  /** Total distance travelled (m) */
  distanceM: number;
  /** Cumulative progress made against the wind (m) */
  upwindM: number;
}

export interface TrickCallout {
  type: TrickType;
  label: string;
  heightM: number;
  score: number;
  combo: number;
  timeRemaining: number;
}

export interface ControlInput {
  /** Bar steer left (-1) to right (+1) */
  steer: number;
  /** Bar sheet out (0) to sheet in (1) */
  sheet: number;
  /** Board carve/edge downwind (-1) to upwind (+1) */
  edge: number;
  /** Space held to load pop / edge */
  jumpHeld: boolean;
  /** One-shot release/trigger to pop */
  jumpTriggered: boolean;
  /** True while the rider is giving air-rotation input (Shift alias, airborne keys, right stick). Informational. */
  rollModifier: boolean;
  /** Air spin intent, independent of kite steer (-1 = left, +1 = right) */
  spin: number;
  /** Air flip/salto intent (-1 = backflip, +1 = frontflip) */
  flip: number;
  /** Requested board grab while airborne */
  grab: GrabType;
  /** One-shot trigger to throw & catch the board while airborne (T key) */
  boardThrowTriggered: boolean;
  /** One-shot trigger to carve a smooth 180-degree jibe/turn on water (X key) */
  jibeTriggered: boolean;
  /** One-shot reset / water-start */
  relaunchTriggered: boolean;
  /** Simple assist vs full manual pro mode */
  mode: ControlMode;
}

export interface SimulationState {
  time: number;
  spotId: SpotId;
  windKnots: number;
  windDirectionRad: number;
  kite: KiteState;
  lines: LineSetState;
  board: BoardState;
  rider: RiderState;
  activeTrick: TrickCallout | null;
  lastTrick: TrickCallout | null;
  currentJumpPeakM: number;
  bestJumpM: number;
  totalScore: number;
  /** Latest recorded landing, null until the first one */
  lastLanding: LandingRecord | null;
  /** Consecutive perfect/clean landings; reset by a sketchy landing or any crash */
  combo: number;
  sessionStats: SessionStats;
  /** Normalized 2D wind-window coordinates for HUD radar: x in [-1, 1], y in [0, 1] */
  windWindowPos: { x: number; y: number };
}
