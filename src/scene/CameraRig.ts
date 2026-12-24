import * as THREE from 'three';
import type { CameraMode, SimulationState } from '../types';

const MIN_WAVE_CLEARANCE_M = 0.85;

function dampFactor(lambda: number, dt: number): number {
  return 1 - Math.exp(-lambda * Math.max(0, dt));
}

export interface PovMount {
  pos: THREE.Vector3;
  up: THREE.Vector3;
  lookHint: THREE.Vector3;
}

export class CameraRig {
  private mode: CameraMode = 'chase';
  private initialized = false;
  private cinematicPhase = 0;
  /** Non-null while the slow-mo replay orbit overrides the selected mode (0..1 clip progress). */
  private replayProgress: number | null = null;

  private readonly currentPos = new THREE.Vector3();
  private readonly currentTarget = new THREE.Vector3();
  private readonly currentUp = new THREE.Vector3(0, 1, 0);
  private currentFov = 58;
  /** 0..1 smoothed amount the chase cam widens/pulls back so the kite canopy stays in frame. */
  private frameBlend = 0;

  // Scratch vectors to avoid per-frame allocations
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();
  private readonly desiredUp = new THREE.Vector3(0, 1, 0);
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly riderPos = new THREE.Vector3();
  private readonly kitePos = new THREE.Vector3();
  private readonly headPos = new THREE.Vector3();
  private readonly barPos = new THREE.Vector3();
  private readonly dwDir = new THREE.Vector3();
  private readonly cwDir = new THREE.Vector3();
  private readonly boardFwd = new THREE.Vector3();
  private readonly toKite = new THREE.Vector3();

  public setMode(mode: CameraMode): void {
    this.mode = mode;
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  /** Replay orbit camera: pass the clip progress each frame, null to return to the chosen mode. */
  public setReplayOrbit(progress: number | null): void {
    this.replayProgress = progress;
  }

  public isReplayOrbit(): boolean {
    return this.replayProgress !== null;
  }

  /**
   * Resets damping state so the next update() snaps cleanly to the rider
   * without swooping across the ocean after a spot switch or rider reset.
   */
  public reset(): void {
    this.initialized = false;
    this.cinematicPhase = 0;
    this.frameBlend = 0;
  }

  public update(
    camera: THREE.PerspectiveCamera,
    state: SimulationState,
    waveHeightAtCam: number,
    dt: number,
    povMount?: PovMount,
  ): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    const { board, rider, kite } = state;

    this.riderPos.set(board.position.x, board.position.y + 0.9, board.position.z);
    this.kitePos.set(kite.position.x, kite.position.y, kite.position.z);
    this.headPos.set(rider.headPos.x, rider.headPos.y, rider.headPos.z);
    this.barPos.set(rider.barPos.x, rider.barPos.y, rider.barPos.z);

    // Wind-window basis: dw = downwind (where kite flies), cw = crosswind
    const dwX = Math.cos(state.windDirectionRad);
    const dwZ = Math.sin(state.windDirectionRad);
    this.dwDir.set(dwX, 0, dwZ);
    this.cwDir.set(-dwZ, 0, dwX);

    this.boardFwd.set(
      Math.cos(board.headingRad),
      0,
      Math.sin(board.headingRad),
    );
    this.toKite.subVectors(this.kitePos, this.riderPos);
    const kiteDist = Math.max(1, this.toKite.length());
    this.toKite.divideScalar(kiteDist);

    let desiredFov = 58;
    let posLambda = 5.5;
    let targetLambda = 7.5;

    const rigidPov = this.mode === 'pov' && this.replayProgress === null;

    if (this.replayProgress !== null) {
      // Cinematic orbit around the rider: a slow arc from the side, easing upward over the clip
      const p = this.replayProgress;
      const vx = board.velocity.x;
      const vz = board.velocity.z;
      const heading = Math.hypot(vx, vz) > 1 ? Math.atan2(vz, vx) : board.headingRad;
      const az = heading + Math.PI * 0.5 + (p - 0.5) * 2.1;
      const radius = 6.8 + Math.min(3, Math.max(0, board.heightAboveWater) * 0.35);
      const lift = THREE.MathUtils.smoothstep(p, 0, 1);
      this.desiredPos.set(
        this.riderPos.x + Math.cos(az) * radius,
        this.riderPos.y + 0.2 + lift * 1.3,
        this.riderPos.z + Math.sin(az) * radius,
      );
      this.desiredTarget.copy(this.riderPos);
      this.desiredTarget.y += 0.25;
      desiredFov = 50;
      posLambda = 7.0;
      targetLambda = 9.0;
    } else if (this.mode === 'chase') {
      // Pull back smoothly during Big Air jumps and Kite Loops
      const airPullback = Math.min(10, Math.max(0, board.heightAboveWater - 0.8) * 1.15);
      const loopPullback = kite.isLooping ? 4.0 : 0;
      const basePullback = airPullback + loopPullback;
      const baseFov = 62 + Math.min(10, board.speedMs * 0.38 + basePullback * 0.3);

      // Kite framing: measure how much of the frame rider + canopy need from the BASE camera
      // (independent of the blend itself, so no feedback), then blend toward a wider, pulled-back view.
      const baseUp = 9.0 + basePullback * 0.8;
      const baseTrail = 5.0 + basePullback * 0.3;
      const baseH = 3.3 + Math.max(0, board.heightAboveWater) * 0.45 + basePullback * 0.2;
      const bx = this.riderPos.x - this.dwDir.x * baseUp - this.boardFwd.x * baseTrail;
      const bz = this.riderPos.z - this.dwDir.z * baseUp - this.boardFwd.z * baseTrail;
      const by = Math.max(board.position.y + baseH, waveHeightAtCam + MIN_WAVE_CLEARANCE_M);
      const rPitch0 = Math.atan2(board.position.y + 0.6 - by, Math.max(1, Math.hypot(this.riderPos.x - bx, this.riderPos.z - bz)));
      const kPitch0 = Math.atan2(this.kitePos.y + 2.4 - by, Math.max(1, Math.hypot(this.kitePos.x - bx, this.kitePos.z - bz)));
      const baseV = THREE.MathUtils.degToRad(baseFov);
      const overflow = (kPitch0 - rPitch0) / baseV - 0.70; // fraction of frame height beyond comfortable
      const targetBlend = THREE.MathUtils.smoothstep(overflow, 0.0, 0.35);
      this.frameBlend += (targetBlend - this.frameBlend) * dampFactor(2.2, safeDt);
      const fb = this.frameBlend;

      const pullback = basePullback + fb * 7.0;

      const upwindDist = 9.0 + pullback * 0.8;
      const trailDist = 5.0 + pullback * 0.3;
      const camHeight = 3.3 + Math.max(0, board.heightAboveWater) * 0.45 + pullback * 0.2;

      this.desiredPos
        .copy(this.riderPos)
        .addScaledVector(this.dwDir, -upwindDist)
        .addScaledVector(this.boardFwd, -trailDist);
      this.desiredPos.y = Math.max(
        board.position.y + camHeight,
        waveHeightAtCam + MIN_WAVE_CLEARANCE_M,
      );
      // Look-ahead in travel direction (grows with speed)
      const lookAhead = 1.2 + Math.min(4.5, board.speedMs * 0.32);
      this.desiredTarget.copy(this.riderPos).addScaledVector(this.boardFwd, lookAhead);

      desiredFov = baseFov + fb * (80 - baseFov);

      // Solve pitch: rider sits ~20 % up from the bottom, kite top stays inside the frame
      const vfov = THREE.MathUtils.degToRad(desiredFov);
      const dx = this.desiredTarget.x - this.desiredPos.x;
      const dz = this.desiredTarget.z - this.desiredPos.z;
      const horiz = Math.max(1, Math.hypot(dx, dz));
      const riderPitch = Math.atan2(board.position.y + 0.6 - this.desiredPos.y, horiz);
      const kdx = this.kitePos.x - this.desiredPos.x;
      const kdz = this.kitePos.z - this.desiredPos.z;
      const kitePitch = Math.atan2(
        this.kitePos.y + 2.4 - this.desiredPos.y,
        Math.max(1, Math.hypot(kdx, kdz)),
      );
      const hi = riderPitch + vfov * (0.36 + 0.06 * fb);
      const lo = kitePitch - vfov * 0.42;
      let pitch = riderPitch + vfov * (0.32 + 0.1 * fb);
      pitch = Math.min(hi, Math.max(lo, pitch)); // rider always wins over the kite
      // Yaw: swing part-way toward the kite so a crosswind kite does not leave the frame
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (camera.aspect || 1.6));
      const riderYaw = Math.atan2(dz, dx);
      let yawDiff = Math.atan2(kdz, kdx) - riderYaw;
      yawDiff = Math.atan2(Math.sin(yawDiff), Math.cos(yawDiff));
      const maxYaw = hfov * 0.22;
      const yaw = riderYaw + Math.max(-maxYaw, Math.min(maxYaw, yawDiff * 0.5));
      const reach = Math.max(horiz, 8);
      this.desiredTarget.set(
        this.desiredPos.x + Math.cos(yaw) * reach,
        this.desiredPos.y + Math.tan(pitch) * reach,
        this.desiredPos.z + Math.sin(yaw) * reach,
      );
      posLambda = 4.2;
      targetLambda = 5.5;
    } else if (this.mode === 'cinematic') {
      // Sweeping low-angle surf-drone camera skimming near the ocean surface
      this.cinematicPhase += safeDt * 0.22;
      const sweepAngle = Math.sin(this.cinematicPhase) * 0.82;
      const radius = 12.0 + Math.min(6, Math.max(0, board.heightAboveWater) * 0.75);

      const offsetX =
        (-this.dwDir.x * Math.cos(sweepAngle) + this.cwDir.x * Math.sin(sweepAngle)) *
        radius;
      const offsetZ =
        (-this.dwDir.z * Math.cos(sweepAngle) + this.cwDir.z * Math.sin(sweepAngle)) *
        radius;

      this.desiredPos.set(
        this.riderPos.x + offsetX,
        waveHeightAtCam + 1.65 + Math.max(0, board.heightAboveWater) * 0.35,
        this.riderPos.z + offsetZ,
      );

      this.desiredTarget
        .copy(this.riderPos)
        .lerp(this.kitePos, 0.24)
        .addScaledVector(this.boardFwd, 1.8);
      this.desiredTarget.y += 0.6;

      desiredFov = 54;
      posLambda = 3.2;
      targetLambda = 5.5;
    } else if (this.mode === 'pov') {
      // True body-mounted first-person GoPro POV:
      // rigidly locked to eye/visor mount (zero translational lag!) framing arms, gripped bar, waves & kite
      if (povMount) {
        this.desiredPos.copy(povMount.pos);
        // Keep gaze anchored on the gripped control bar + horizon waves ahead so arms & bar stay in lower third
        this.desiredTarget
          .copy(this.barPos)
          .addScaledVector(this.boardFwd, 5.2)
          .lerp(povMount.lookHint, 0.35)
          .lerp(this.kitePos, kite.isLooping ? 0.12 : 0.04);
        this.desiredTarget.y = Math.min(this.desiredTarget.y, povMount.pos.y + 1.15);

        // True body roll/flip up-vector during saltos & rolls; HyperSmooth horizon blend on water
        const bodyUpWeight = board.isAirborne || rider.posture === 'crashing' ? 0.92 : 0.28;
        this.desiredUp.copy(this.worldUp).lerp(povMount.up, bodyUpWeight).normalize();
      } else {
        this.desiredPos
          .copy(this.headPos)
          .addScaledVector(this.toKite, 0.08);
        this.desiredPos.y += 0.14;
        this.desiredTarget
          .copy(this.barPos)
          .addScaledVector(this.boardFwd, 5.5);
        this.desiredUp.copy(this.worldUp);
      }

      desiredFov = 88 + Math.min(6, Math.max(0, board.heightAboveWater) * 0.4 + (kite.isLooping ? 3 : 0));
      posLambda = 100.0;
      targetLambda = 20.0;
    } else {
      // 'kite' mode: wide wind-window view framing full 22m lines + rider + Core XR canopy
      const upwindDist = 23.0 + Math.max(0, board.heightAboveWater) * 0.8;
      const sideOffset = -5.5;

      this.desiredPos
        .copy(this.riderPos)
        .addScaledVector(this.dwDir, -upwindDist)
        .addScaledVector(this.cwDir, sideOffset);
      this.desiredPos.y = Math.max(
        board.position.y + 8.5 + Math.max(0, board.heightAboveWater) * 0.5,
        waveHeightAtCam + MIN_WAVE_CLEARANCE_M,
      );

      // Center on the midpoint between rider and kite canopy
      this.desiredTarget.copy(this.riderPos).lerp(this.kitePos, 0.52);

      desiredFov = 62;
      posLambda = 3.8;
      targetLambda = 5.8;
    }

    if (!rigidPov) {
      this.desiredUp.copy(this.worldUp);
    }

    // Enforce wave-surface clearance on desired position (tighter in POV so low carves/wipeouts stay attached)
    const minY = waveHeightAtCam + (rigidPov ? 0.28 : MIN_WAVE_CLEARANCE_M);
    if (this.desiredPos.y < minY) {
      this.desiredPos.y = minY;
    }

    if (!this.initialized) {
      this.currentPos.copy(this.desiredPos);
      this.currentTarget.copy(this.desiredTarget);
      this.currentUp.copy(this.desiredUp);
      this.currentFov = desiredFov;
      this.initialized = true;
    } else {
      // In POV mode, lock camera position rigidly to the body mount (zero trailing lag at high speed!)
      if (rigidPov) {
        this.currentPos.copy(this.desiredPos);
      } else {
        this.currentPos.lerp(this.desiredPos, dampFactor(posLambda, safeDt));
      }
      this.currentTarget.lerp(
        this.desiredTarget,
        dampFactor(targetLambda, safeDt),
      );
      this.currentUp.lerp(this.desiredUp, dampFactor(rigidPov ? 14.0 : 8.0, safeDt)).normalize();
      this.currentFov +=
        (desiredFov - this.currentFov) * dampFactor(5.0, safeDt);
    }

    // Hard wave-clearance clamp after damping so camera NEVER clips underwater
    if (this.currentPos.y < minY) {
      this.currentPos.y = minY;
    }

    camera.up.copy(this.currentUp);
    camera.position.copy(this.currentPos);
    camera.lookAt(this.currentTarget);

    if (Math.abs(camera.fov - this.currentFov) > 0.01) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }
  }
}
