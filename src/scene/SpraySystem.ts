import * as THREE from 'three';
import type { BoardState, RiderState, Vec3 } from '../types';

export interface WakePoint {
  x: number;
  z: number;
  age: number;
  intensity: number;
}

const MAX_PARTICLES = 960;
const MAX_WAKE_POINTS = 48;
const WAKE_SAMPLE_INTERVAL_S = 0.085;
const WAKE_MAX_AGE_S = 5.5;
const GRAVITY = 9.81;

/**
 * Creates a soft radial water-mist & droplet sprite texture so particles
 * blend smoothly with zero hard edges or square artifacts.
 */
function createSpraySpriteTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5;

  // Soft radial mist core
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, cx);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.95)');
  grad.addColorStop(0.28, 'rgba(242, 250, 255, 0.68)');
  grad.addColorStop(0.62, 'rgba(225, 244, 255, 0.24)');
  grad.addColorStop(1.0, 'rgba(220, 242, 255, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle organic micro-droplet speckles inside the soft radius
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  const droplets: Array<[number, number, number]> = [
    [0.42, 0.36, 4.5],
    [0.62, 0.44, 3.8],
    [0.38, 0.60, 4.2],
    [0.58, 0.64, 3.2],
    [0.50, 0.28, 3.0],
    [0.29, 0.48, 2.8],
  ];
  for (const [rx, ry, r] of droplets) {
    ctx.beginPath();
    ctx.arc(rx * size, ry * size, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

const SPRAY_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  varying float vAlpha;

  void main() {
    vAlpha = aAlpha;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.0, -mvPosition.z);
    gl_PointSize = clamp(aSize * (340.0 / dist), 1.5, 180.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const SPRAY_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.005) discard;
    vec4 tex = texture2D(uMap, gl_PointCoord);
    float alpha = tex.a * vAlpha;
    if (alpha <= 0.005) discard;
    gl_FragColor = vec4(uColor * tex.rgb, alpha);
  }
`;

export class SpraySystem {
  public readonly group: THREE.Group;
  public readonly points: THREE.Points;

  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly spriteTexture: THREE.CanvasTexture | null;

  private readonly positions = new Float32Array(MAX_PARTICLES * 3);
  private readonly velocities = new Float32Array(MAX_PARTICLES * 3);
  private readonly ages = new Float32Array(MAX_PARTICLES);
  private readonly lifetimes = new Float32Array(MAX_PARTICLES);
  private readonly startSizes = new Float32Array(MAX_PARTICLES);
  private readonly growthRates = new Float32Array(MAX_PARTICLES);
  private readonly baseAlphas = new Float32Array(MAX_PARTICLES);
  private readonly sizes = new Float32Array(MAX_PARTICLES);
  private readonly alphas = new Float32Array(MAX_PARTICLES);

  private cursor = 0;
  private roosterAccum = 0;
  private spindriftAccum = 0;
  private wakeAccum = 0;
  private wasAirborne = false;
  private wasCrashing = false;
  private peakHeightBeforeLand = 0;

  private readonly wakePoints: WakePoint[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SpraySystem';

    // Initialize all particles as dead
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.ages[i] = 10;
      this.lifetimes[i] = 1;
      this.alphas[i] = 0;
      this.sizes[i] = 0;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.positions, 3),
    );
    this.geometry.setAttribute(
      'aSize',
      new THREE.BufferAttribute(this.sizes, 1),
    );
    this.geometry.setAttribute(
      'aAlpha',
      new THREE.BufferAttribute(this.alphas, 1),
    );

    this.spriteTexture = createSpraySpriteTexture();

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.spriteTexture },
        uColor: { value: new THREE.Color(0xf0f8ff) },
      },
      vertexShader: SPRAY_VERTEX_SHADER,
      fragmentShader: SPRAY_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.group.add(this.points);
  }

  private spawnParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    lifetime: number,
    startSize: number,
    growthRate: number,
    baseAlpha: number,
  ): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;

    this.positions[i * 3] = x;
    this.positions[i * 3 + 1] = y;
    this.positions[i * 3 + 2] = z;

    this.velocities[i * 3] = vx;
    this.velocities[i * 3 + 1] = vy;
    this.velocities[i * 3 + 2] = vz;

    this.ages[i] = 0;
    this.lifetimes[i] = Math.max(0.15, lifetime);
    this.startSizes[i] = startSize;
    this.growthRates[i] = growthRate;
    this.baseAlphas[i] = baseAlpha;
    this.sizes[i] = startSize;
    this.alphas[i] = baseAlpha;
  }

  /**
   * Emits a dramatic water splash burst (e.g. jump landing or wipeout impact).
   */
  public triggerSplash(pos: Vec3, intensity: number): void {
    const clamped = Math.max(0.2, Math.min(2.0, intensity));
    const count = Math.floor(38 + clamped * 52);

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radialSpeed = (1.6 + Math.random() * 4.4) * clamped;
      const upSpeed = (2.2 + Math.random() * 5.2) * clamped;
      const isMist = Math.random() < 0.45;

      this.spawnParticle(
        pos.x + (Math.random() - 0.5) * 0.5,
        pos.y + 0.08 + Math.random() * 0.25,
        pos.z + (Math.random() - 0.5) * 0.5,
        Math.cos(angle) * radialSpeed,
        upSpeed,
        Math.sin(angle) * radialSpeed,
        isMist ? 0.9 + Math.random() * 0.8 : 0.55 + Math.random() * 0.55,
        isMist ? 0.55 + Math.random() * 0.4 : 0.22 + Math.random() * 0.24,
        isMist ? 1.8 : 0.65,
        isMist ? 0.42 : 0.72,
      );
    }
  }

  /**
   * Returns recent wake trail samples for OceanMesh surface foam rendering.
   */
  public getWakePoints(): readonly WakePoint[] {
    return this.wakePoints;
  }

  /**
   * Clears all active spray particles, wake foam trail, and landing/crash edge detectors.
   * Call on spot switch or rider reset so old trails/splashes don't leak across teleports.
   */
  public reset(): void {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.ages[i] = 10;
      this.lifetimes[i] = 1;
      this.alphas[i] = 0;
      this.sizes[i] = 0;
    }
    this.cursor = 0;
    this.roosterAccum = 0;
    this.spindriftAccum = 0;
    this.wakeAccum = 0;
    this.wasAirborne = false;
    this.wasCrashing = false;
    this.peakHeightBeforeLand = 0;
    this.wakePoints.length = 0;

    (this.geometry.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  }

  public update(
    board: BoardState,
    rider: RiderState,
    windDirRad: number,
    windKnots: number,
    dt: number,
  ): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    const windMs = windKnots * 0.514444;
    const windDirX = Math.cos(windDirRad);
    const windDirZ = Math.sin(windDirRad);

    // 1. Auto-detect landing & crash splash bursts
    if (board.isAirborne) {
      this.peakHeightBeforeLand = Math.max(
        this.peakHeightBeforeLand,
        board.heightAboveWater,
      );
    } else if (this.wasAirborne) {
      const landingIntensity = Math.min(
        1.8,
        0.45 + this.peakHeightBeforeLand * 0.22,
      );
      this.triggerSplash(board.position, landingIntensity);
      this.peakHeightBeforeLand = 0;
    }
    this.wasAirborne = board.isAirborne;

    const isCrashing = rider.posture === 'crashing';
    if (isCrashing && !this.wasCrashing) {
      this.triggerSplash(board.position, 1.45);
    }
    this.wasCrashing = isCrashing;

    // 2. Continuous rooster-tail rail spray while planing/carving on water
    if (!board.isAirborne && board.speedMs > 1.4 && board.sprayIntensity > 0.02) {
      const rate = 24 + board.sprayIntensity * 145;
      this.roosterAccum += rate * safeDt;

      const fwdX = Math.cos(board.headingRad);
      const fwdZ = Math.sin(board.headingRad);
      const sideX = -fwdZ;
      const sideZ = fwdX;
      // Spray throws off the edged heelside/windward rail & tail
      const railSign = board.carvingDir >= 0 ? 1 : -1;

      while (this.roosterAccum >= 1) {
        this.roosterAccum -= 1;

        const alongBoard = -0.58 + Math.random() * 0.65;
        const px =
          board.position.x + fwdX * alongBoard + sideX * (0.18 * railSign);
        const py = board.position.y + 0.04 + Math.random() * 0.08;
        const pz =
          board.position.z + fwdZ * alongBoard + sideZ * (0.18 * railSign);

        const speedScale = Math.min(1.6, board.speedMs / 10);
        const sideVel = (1.6 + Math.random() * 2.8) * speedScale * railSign;
        const backVel = -(0.6 + Math.random() * 1.4) * speedScale;
        const upVel =
          (1.4 + Math.random() * 2.6) * (0.5 + board.sprayIntensity * 0.8);

        const vx =
          board.velocity.x * 0.35 +
          fwdX * backVel +
          sideX * sideVel +
          windDirX * windMs * 0.22;
        const vz =
          board.velocity.z * 0.35 +
          fwdZ * backVel +
          sideZ * sideVel +
          windDirZ * windMs * 0.22;

        const isFineMist = Math.random() < 0.42;
        this.spawnParticle(
          px,
          py,
          pz,
          vx,
          upVel,
          vz,
          isFineMist ? 0.75 + Math.random() * 0.55 : 0.42 + Math.random() * 0.38,
          isFineMist ? 0.38 + Math.random() * 0.3 : 0.16 + Math.random() * 0.18,
          isFineMist ? 1.4 : 0.55,
          isFineMist ? 0.34 : 0.64,
        );
      }
    }

    // 3. High-wind spindrift mist blown downwind off wave crests (> 18 kts)
    if (windKnots > 18) {
      const spindriftRate = (windKnots - 18) * 2.4;
      this.spindriftAccum += spindriftRate * safeDt;
      while (this.spindriftAccum >= 1) {
        this.spindriftAccum -= 1;
        const rx = board.position.x + (Math.random() - 0.5) * 42;
        const rz = board.position.z + (Math.random() - 0.5) * 42;
        const ry = Math.max(0.2, board.position.y - board.heightAboveWater + 0.35 + Math.random() * 0.5);

        this.spawnParticle(
          rx,
          ry,
          rz,
          windDirX * windMs * (0.75 + Math.random() * 0.35),
          0.35 + Math.random() * 0.6,
          windDirZ * windMs * (0.75 + Math.random() * 0.35),
          1.1 + Math.random() * 0.9,
          0.65 + Math.random() * 0.6,
          1.25,
          0.16 + Math.min(0.14, (windKnots - 18) * 0.01),
        );
      }
    }

    // 4. Integrate active particles (ballistic gravity + aerodynamic wind drift)
    const dragFactor = Math.exp(-1.8 * safeDt);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const age = this.ages[i]! + safeDt;
      const life = this.lifetimes[i]!;

      if (age >= life) {
        this.ages[i] = life;
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        continue;
      }

      this.ages[i] = age;
      const t = age / life;

      // Apply wind drift & gravity
      const vx =
        this.velocities[i * 3]! * dragFactor +
        windDirX * windMs * 0.45 * (1 - dragFactor);
      const vy = this.velocities[i * 3 + 1]! - GRAVITY * 0.68 * safeDt;
      const vz =
        this.velocities[i * 3 + 2]! * dragFactor +
        windDirZ * windMs * 0.45 * (1 - dragFactor);

      this.velocities[i * 3] = vx;
      this.velocities[i * 3 + 1] = vy;
      this.velocities[i * 3 + 2] = vz;

      this.positions[i * 3] = this.positions[i * 3]! + vx * safeDt;
      this.positions[i * 3 + 1] = this.positions[i * 3 + 1]! + vy * safeDt;
      this.positions[i * 3 + 2] = this.positions[i * 3 + 2]! + vz * safeDt;

      // Smooth fade-in and soft fade-out curve
      const fadeIn = Math.min(1, t * 7);
      const fadeOut = (1 - t) * (1 - t);
      this.alphas[i] = this.baseAlphas[i]! * fadeIn * fadeOut;
      this.sizes[i] = this.startSizes[i]! + age * this.growthRates[i]!;
    }

    (
      this.geometry.getAttribute('position') as THREE.BufferAttribute
    ).needsUpdate = true;
    (this.geometry.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate =
      true;
    (
      this.geometry.getAttribute('aAlpha') as THREE.BufferAttribute
    ).needsUpdate = true;

    // 5. Update persistent wake trail ring buffer for OceanMesh
    for (let i = this.wakePoints.length - 1; i >= 0; i--) {
      const wp = this.wakePoints[i]!;
      wp.age += safeDt;
      if (wp.age > WAKE_MAX_AGE_S) {
        this.wakePoints.splice(i, 1);
      }
    }

    if (!board.isAirborne && board.speedMs > 1.2) {
      this.wakeAccum += safeDt;
      if (this.wakeAccum >= WAKE_SAMPLE_INTERVAL_S) {
        this.wakeAccum = 0;
        const wakeIntensity = Math.min(
          1,
          0.25 + board.sprayIntensity * 0.6 + (board.speedMs / 16) * 0.3,
        );
        this.wakePoints.push({
          x: board.position.x,
          z: board.position.z,
          age: 0,
          intensity: wakeIntensity,
        });
        if (this.wakePoints.length > MAX_WAKE_POINTS) {
          this.wakePoints.shift();
        }
      }
    }
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.spriteTexture?.dispose();
  }
}
