import * as THREE from 'three';
import type { BoardState, LineSetState, RiderState } from '../types';

const BOARD_LENGTH = 1.38;
const BOARD_WIDTH = 0.41;
const FOOT_STANCE_HALF_X = 0.27;
const UPPER_LEG_LEN = 0.43;
const LOWER_LEG_LEN = 0.42;
const UPPER_ARM_LEN = 0.34;
const LOWER_ARM_LEN = 0.33;
const LATHE_SEGMENTS = 14;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Generates a glossy carbon-white-yellow twin-tip kiteboard deck texture.
 */
function createBoardDeckTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Carbon weave dark base
  ctx.fillStyle = '#171a20';
  ctx.fillRect(0, 0, width, height);

  // Subtle diagonal carbon weave texture
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
  ctx.lineWidth = 2;
  for (let i = -height; i < width + height; i += 10) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + height, height);
    ctx.stroke();
  }

  // Crisp white asymmetric racing deck panels
  ctx.fillStyle = '#f2f5f8';
  ctx.beginPath();
  ctx.moveTo(width * 0.14, 0);
  ctx.lineTo(width * 0.44, 0);
  ctx.lineTo(width * 0.34, height);
  ctx.lineTo(width * 0.08, height);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(width * 0.66, 0);
  ctx.lineTo(width * 0.92, 0);
  ctx.lineTo(width * 0.86, height);
  ctx.lineTo(width * 0.56, height);
  ctx.closePath();
  ctx.fill();

  // Iconic Core Yellow (#FFD200) twin-tip accent stripes
  ctx.fillStyle = '#FFD200';
  ctx.fillRect(0, height * 0.44, width, height * 0.12);

  // Sharp black center graphic stripe
  ctx.fillStyle = '#14171c';
  ctx.fillRect(width * 0.38, height * 0.42, width * 0.24, height * 0.16);

  // Center UPWIND mark
  ctx.fillStyle = '#FFD200';
  ctx.font = '800 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('UPWIND', width * 0.5, height * 0.5);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a curved-rocker twin-tip kiteboard geometry (~1.38m x 0.41m)
 * with rounded tips and realistic 4.2cm tip rocker.
 */
function createTwinTipGeometry(): THREE.BufferGeometry {
  const segsX = 28;
  const segsZ = 10;
  const halfL = BOARD_LENGTH * 0.5;
  const halfW = BOARD_WIDTH * 0.5;

  const cols = segsX + 1;
  const rows = segsZ + 1;
  const topCount = cols * rows;
  const positions = new Float32Array(topCount * 2 * 3);
  const uvs = new Float32Array(topCount * 2 * 2);
  const indices: number[] = [];

  for (let ix = 0; ix <= segsX; ix++) {
    const u = ix / segsX;
    const nx = u * 2 - 1; // [-1, 1]
    const x = nx * halfL;
    // Rounded twin-tip outline (full waist, smoothly tapered tips)
    const outlineFactor = Math.pow(Math.max(0.02, 1 - Math.pow(Math.abs(nx), 3.4)), 0.42);
    const localHalfW = halfW * outlineFactor;
    // Continuous tip rocker (~4.2 cm rise at tips)
    const rockerY = 0.042 * nx * nx;
    // Slight deck thickness tapering toward tips & rails
    const centerThick = 0.014 * (1 - 0.55 * nx * nx);

    for (let iz = 0; iz <= segsZ; iz++) {
      const v = iz / segsZ;
      const nz = v * 2 - 1; // [-1, 1]
      const z = nz * localHalfW;
      const railTaper = Math.sqrt(Math.max(0, 1 - nz * nz * 0.88));
      const halfT = centerThick * railTaper;
      // Subtle single concave bottom
      const concave = 0.003 * (1 - nz * nz);

      const topIdx = ix * rows + iz;
      positions[topIdx * 3] = x;
      positions[topIdx * 3 + 1] = rockerY + halfT;
      positions[topIdx * 3 + 2] = z;
      uvs[topIdx * 2] = u;
      uvs[topIdx * 2 + 1] = v;

      const botIdx = topCount + topIdx;
      positions[botIdx * 3] = x;
      positions[botIdx * 3 + 1] = rockerY - halfT + concave;
      positions[botIdx * 3 + 2] = z;
      uvs[botIdx * 2] = u;
      uvs[botIdx * 2 + 1] = v;
    }
  }

  // Top deck faces
  for (let ix = 0; ix < segsX; ix++) {
    for (let iz = 0; iz < segsZ; iz++) {
      const a = ix * rows + iz;
      const b = (ix + 1) * rows + iz;
      const c = ix * rows + (iz + 1);
      const d = (ix + 1) * rows + (iz + 1);
      indices.push(a, c, b, b, c, d);
    }
  }

  // Bottom hull faces (reversed winding)
  for (let ix = 0; ix < segsX; ix++) {
    for (let iz = 0; iz < segsZ; iz++) {
      const a = topCount + ix * rows + iz;
      const b = topCount + (ix + 1) * rows + iz;
      const c = topCount + ix * rows + (iz + 1);
      const d = topCount + (ix + 1) * rows + (iz + 1);
      indices.push(a, b, c, b, d, c);
    }
  }

  // Stitch perimeter rails
  for (let ix = 0; ix < segsX; ix++) {
    // -Z rail (iz = 0)
    const t0 = ix * rows;
    const t1 = (ix + 1) * rows;
    const b0 = topCount + t0;
    const b1 = topCount + t1;
    indices.push(t0, t1, b0, t1, b1, b0);

    // +Z rail (iz = segsZ)
    const t2 = ix * rows + segsZ;
    const t3 = (ix + 1) * rows + segsZ;
    const b2 = topCount + t2;
    const b3 = topCount + t3;
    indices.push(t2, b2, t3, t3, b2, b3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Creates a smooth sculpted LatheGeometry from [y, radius] profile stations
 * (ordered bottom-to-top so normals point outward), with optional elliptical X/Z scaling.
 */
function createSculptedLathe(
  profile: ReadonlyArray<readonly [number, number]>,
  segments = LATHE_SEGMENTS,
  scaleX = 1,
  scaleZ = 1,
  phiStart = 0,
  phiLength = Math.PI * 2,
): THREE.LatheGeometry {
  const pts = profile.map(([y, r]) => new THREE.Vector2(Math.max(0.0005, r), y));
  const geo = new THREE.LatheGeometry(pts, segments, phiStart, phiLength);
  if (scaleX !== 1 || scaleZ !== 1) {
    geo.scale(scaleX, 1, scaleZ);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Analytic 2-bone IK solver: computes the intermediate joint (elbow or knee)
 * given root A, target B, segment lengths L1, L2, and a pole hint direction.
 */
function solveTwoBoneIK(
  root: THREE.Vector3,
  target: THREE.Vector3,
  len1: number,
  len2: number,
  poleHint: THREE.Vector3,
  outJoint: THREE.Vector3,
  tmpDir: THREE.Vector3,
  tmpBend: THREE.Vector3,
): void {
  tmpDir.subVectors(target, root);
  const rawDist = tmpDir.length();
  const minDist = Math.abs(len1 - len2) + 0.025;
  const maxDist = len1 + len2 - 0.006;
  const dist = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist > 1e-5) {
    tmpDir.divideScalar(rawDist);
  } else {
    tmpDir.set(0, -1, 0);
  }

  // Law of cosines for distance along root->target and perpendicular bend height
  const cosAngle = (len1 * len1 + dist * dist - len2 * len2) / (2 * len1 * dist);
  const clampedCos = Math.max(-1, Math.min(1, cosAngle));
  const along = len1 * clampedCos;
  const perp = len1 * Math.sqrt(Math.max(0, 1 - clampedCos * clampedCos));

  // Project poleHint orthogonal to root->target
  tmpBend.copy(poleHint).addScaledVector(tmpDir, -poleHint.dot(tmpDir));
  if (tmpBend.lengthSq() < 1e-6) {
    tmpBend.set(0, 0, 1).addScaledVector(tmpDir, -tmpDir.z);
  }
  tmpBend.normalize();

  outJoint
    .copy(root)
    .addScaledVector(tmpDir, along)
    .addScaledVector(tmpBend, perp);
}

export class RiderMesh {
  public readonly group: THREE.Group;
  private readonly airSpinPivot: THREE.Group;
  private readonly boardGroup: THREE.Group;
  private readonly twinTipGroup: THREE.Group;
  private readonly riderGroup: THREE.Group;

  // Hierarchical rider joints
  private readonly pelvis: THREE.Group;
  private readonly torso: THREE.Group;
  private readonly head: THREE.Group;
  private readonly hairGroup: THREE.Group;

  private readonly leftUpperLeg: THREE.Group;
  private readonly leftLowerLeg: THREE.Group;
  private readonly leftFoot: THREE.Group;
  private readonly rightUpperLeg: THREE.Group;
  private readonly rightLowerLeg: THREE.Group;
  private readonly rightFoot: THREE.Group;

  private readonly leftUpperArm: THREE.Group;
  private readonly leftLowerArm: THREE.Group;
  private readonly rightUpperArm: THREE.Group;
  private readonly rightLowerArm: THREE.Group;

  private readonly leftShoulderAnchor: THREE.Object3D;
  private readonly rightShoulderAnchor: THREE.Object3D;
  private readonly leftHipAnchor: THREE.Object3D;
  private readonly rightHipAnchor: THREE.Object3D;

  private readonly boardTexture: THREE.CanvasTexture | null;
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];

  // Smooth procedural animation states
  private lastTime = -1;
  private stanceSign = 1;
  private oneHandBlend = 0;
  private airborneBlend = 0;
  private grabBlend = 0;
  private boardOffBlend = 0;
  private boardReachBlend = 0;
  private saltoTuckBlend = 0;
  private lastGrab: RiderState['grab'] = 'none';

  // Scratch vectors & basis matrices for zero-GC updates
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpBend = new THREE.Vector3();
  private readonly tmpBarLeft = new THREE.Vector3();
  private readonly tmpBarRight = new THREE.Vector3();
  private readonly tmpBarCenter = new THREE.Vector3();
  private readonly tmpTargetLeft = new THREE.Vector3();
  private readonly tmpTargetRight = new THREE.Vector3();
  private readonly tmpOneHandTarget = new THREE.Vector3();
  private readonly tmpBoardOffHandTarget = new THREE.Vector3();
  private readonly tmpBoardOffFootL = new THREE.Vector3();
  private readonly tmpBoardOffFootR = new THREE.Vector3();
  private readonly tmpPole = new THREE.Vector3();
  private readonly tmpShoulderL = new THREE.Vector3();
  private readonly tmpShoulderR = new THREE.Vector3();
  private readonly tmpHipL = new THREE.Vector3();
  private readonly tmpHipR = new THREE.Vector3();
  private readonly tmpFootL = new THREE.Vector3();
  private readonly tmpFootR = new THREE.Vector3();
  private readonly tmpBasisX = new THREE.Vector3();
  private readonly tmpBasisY = new THREE.Vector3();
  private readonly tmpBasisZ = new THREE.Vector3();
  private readonly tmpBasisMat = new THREE.Matrix4();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'RiderSystem';

    // Pivot centered near rider COM (~0.72m above board) for clean airborne spins/rolls
    this.airSpinPivot = new THREE.Group();
    this.airSpinPivot.position.set(0, 0.72, 0);
    this.group.add(this.airSpinPivot);

    this.boardGroup = new THREE.Group();
    this.boardGroup.position.set(0, -0.72, 0);
    this.airSpinPivot.add(this.boardGroup);

    // Detached twin-tip board pivot (sibling of riderGroup so board-off throws move ONLY the board)
    this.twinTipGroup = new THREE.Group();
    this.twinTipGroup.name = 'TwinTipBoard';
    this.boardGroup.add(this.twinTipGroup);

    this.boardTexture = createBoardDeckTexture();
    this.buildTwinTipBoard();

    // Articulated Kitesurfer root (in boardGroup space)
    this.riderGroup = new THREE.Group();
    this.riderGroup.name = 'ArticulatedRider';
    this.boardGroup.add(this.riderGroup);

    // Pro Surf / Big Air Materials
    const wetsuitMat = new THREE.MeshPhysicalMaterial({
      color: 0x15181e,
      roughness: 0.36,
      metalness: 0.04,
      clearcoat: 0.28,
      clearcoatRoughness: 0.34,
    });
    const seamPanelMat = new THREE.MeshPhysicalMaterial({
      color: 0x262c36,
      roughness: 0.48,
      metalness: 0.05,
      clearcoat: 0.14,
      clearcoatRoughness: 0.42,
    });
    const boardshortsMat = new THREE.MeshStandardMaterial({
      color: 0x1b2b36,
      roughness: 0.72,
      metalness: 0.02,
    });
    const carbonHarnessMat = new THREE.MeshPhysicalMaterial({
      color: 0x101318,
      roughness: 0.24,
      metalness: 0.22,
      clearcoat: 0.65,
      clearcoatRoughness: 0.2,
    });
    const webbingMat = new THREE.MeshStandardMaterial({
      color: 0x1c2028,
      roughness: 0.84,
      metalness: 0.04,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xd8dfe8,
      roughness: 0.2,
      metalness: 0.9,
    });
    const yellowTrimMat = new THREE.MeshStandardMaterial({
      color: 0xffd200,
      roughness: 0.36,
      metalness: 0.05,
    });
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xc9926b,
      roughness: 0.52,
      metalness: 0.02,
    });
    const hairDarkMat = new THREE.MeshStandardMaterial({
      color: 0x3b281a,
      roughness: 0.78,
      metalness: 0.02,
    });
    const hairSunMat = new THREE.MeshStandardMaterial({
      color: 0x5c422a,
      roughness: 0.76,
      metalness: 0.02,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x101216,
      roughness: 0.32,
      metalness: 0.18,
    });
    const lensMat = new THREE.MeshPhysicalMaterial({
      color: 0x0d2530,
      roughness: 0.06,
      metalness: 0.62,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      iridescence: 0.85,
      iridescenceIOR: 1.4,
    });
    const bootieMat = new THREE.MeshStandardMaterial({
      color: 0x12151b,
      roughness: 0.58,
      metalness: 0.03,
    });
    const soleMat = new THREE.MeshStandardMaterial({
      color: 0x2a303a,
      roughness: 0.85,
      metalness: 0.02,
    });

    this.disposableMaterials.push(
      wetsuitMat,
      seamPanelMat,
      boardshortsMat,
      carbonHarnessMat,
      webbingMat,
      steelMat,
      yellowTrimMat,
      skinMat,
      hairDarkMat,
      hairSunMat,
      frameMat,
      lensMat,
      bootieMat,
      soleMat,
    );

    // -----------------------------------------------------------------------
    // PELVIS + BOARDSHORTS WAIST + CARBON HARDSHELL WAIST HARNESS
    // -----------------------------------------------------------------------
    this.pelvis = new THREE.Group();
    this.pelvis.position.set(0, 0.68, 0);
    this.riderGroup.add(this.pelvis);

    // Sculpted athletic pelvis / boardshorts seat (oval cross-section)
    const shortsHipGeo = createSculptedLathe(
      [
        [-0.085, 0.04],
        [-0.072, 0.125],
        [-0.035, 0.146],
        [0.015, 0.148],
        [0.055, 0.136],
        [0.075, 0.128],
      ],
      16,
      1.18,
      0.86,
    );
    this.disposableGeometries.push(shortsHipGeo);
    const shortsHipMesh = new THREE.Mesh(shortsHipGeo, boardshortsMat);
    shortsHipMesh.castShadow = true;
    this.pelvis.add(shortsHipMesh);

    // Boardshorts drawcord waistband
    const waistbandGeo = createSculptedLathe(
      [
        [0.052, 0.137],
        [0.078, 0.134],
        [0.082, 0.126],
      ],
      16,
      1.17,
      0.86,
    );
    this.disposableGeometries.push(waistbandGeo);
    const waistbandMesh = new THREE.Mesh(waistbandGeo, seamPanelMat);
    this.pelvis.add(waistbandMesh);

    // Sleek Carbon Hardshell Lumbar Harness (Mystic Stealth / Ride Engine style)
    // Wraps cleanly around back (+Z, phi = 0) and flanks (±X)
    const carbonShellGeo = createSculptedLathe(
      [
        [0.045, 0.140],
        [0.068, 0.155],
        [0.115, 0.162],
        [0.168, 0.156],
        [0.195, 0.140],
      ],
      16,
      1.16,
      0.92,
      -Math.PI * 0.66,
      Math.PI * 1.32,
    );
    this.disposableGeometries.push(carbonShellGeo);
    const carbonShellMesh = new THREE.Mesh(carbonShellGeo, carbonHarnessMat);
    carbonShellMesh.castShadow = true;
    this.pelvis.add(carbonShellMesh);

    // Subtle Core Yellow accent trim along lower carbon hardshell spine
    const harnessTrimGeo = createSculptedLathe(
      [
        [0.062, 0.156],
        [0.076, 0.159],
      ],
      16,
      1.16,
      0.93,
      -Math.PI * 0.52,
      Math.PI * 1.04,
    );
    this.disposableGeometries.push(harnessTrimGeo);
    const harnessTrimMesh = new THREE.Mesh(harnessTrimGeo, yellowTrimMat);
    this.pelvis.add(harnessTrimMesh);

    // Matte webbing waist straps wrapping around to front spreader bar
    const strapBeltGeo = createSculptedLathe(
      [
        [0.085, 0.142],
        [0.148, 0.144],
      ],
      16,
      1.15,
      0.87,
    );
    this.disposableGeometries.push(strapBeltGeo);
    const strapBeltMesh = new THREE.Mesh(strapBeltGeo, webbingMat);
    this.pelvis.add(strapBeltMesh);

    // Contoured stainless steel Spreader Bar & Forged Hook at navel (-Z)
    const spreaderPadGeo = new THREE.BoxGeometry(0.21, 0.068, 0.022);
    this.disposableGeometries.push(spreaderPadGeo);
    const spreaderPad = new THREE.Mesh(spreaderPadGeo, carbonHarnessMat);
    spreaderPad.position.set(0, 0.116, -0.125);
    this.pelvis.add(spreaderPad);

    const spreaderBarGeo = new THREE.BoxGeometry(0.19, 0.036, 0.016);
    this.disposableGeometries.push(spreaderBarGeo);
    const spreaderBar = new THREE.Mesh(spreaderBarGeo, steelMat);
    spreaderBar.position.set(0, 0.116, -0.141);
    this.pelvis.add(spreaderBar);

    const hookGeo = new THREE.TorusGeometry(0.026, 0.0065, 8, 14, Math.PI * 1.28);
    this.disposableGeometries.push(hookGeo);
    const hook = new THREE.Mesh(hookGeo, steelMat);
    hook.position.set(0, 0.118, -0.168);
    hook.rotation.y = Math.PI * 0.5;
    hook.rotation.z = -0.22;
    this.pelvis.add(hook);

    // Hip socket anchors (attached to pelvis)
    this.leftHipAnchor = new THREE.Object3D();
    this.leftHipAnchor.position.set(-0.105, -0.025, 0);
    this.rightHipAnchor = new THREE.Object3D();
    this.rightHipAnchor.position.set(0.105, -0.025, 0);
    this.pelvis.add(this.leftHipAnchor, this.rightHipAnchor);

    // -----------------------------------------------------------------------
    // SCULPTED ATHLETIC V-TAPER WETSUIT TORSO
    // -----------------------------------------------------------------------
    this.torso = new THREE.Group();
    this.torso.position.set(0, 0.11, 0);
    this.pelvis.add(this.torso);

    // V-taper athletic torso: trim waist -> broad lats & pecs -> sculpted traps
    const torsoGeo = createSculptedLathe(
      [
        [-0.03, 0.118],
        [0.04, 0.120],
        [0.12, 0.134],
        [0.21, 0.156],
        [0.29, 0.172],
        [0.355, 0.174],
        [0.395, 0.148],
        [0.425, 0.095],
        [0.445, 0.068],
      ],
      16,
      1.24,
      0.78,
    );
    this.disposableGeometries.push(torsoGeo);
    const torsoMesh = new THREE.Mesh(torsoGeo, wetsuitMat);
    torsoMesh.castShadow = true;
    this.torso.add(torsoMesh);

    // Sleek slate-grey ergonomic side-seam panels hugging the lats & ribs
    for (const side of [-1, 1]) {
      const phiCenter = side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      const sidePanelGeo = createSculptedLathe(
        [
          [0.03, 0.122],
          [0.14, 0.138],
          [0.25, 0.165],
          [0.33, 0.175],
        ],
        10,
        1.255,
        0.79,
        phiCenter - 0.36,
        0.72,
      );
      this.disposableGeometries.push(sidePanelGeo);
      const sidePanel = new THREE.Mesh(sidePanelGeo, seamPanelMat);
      this.torso.add(sidePanel);
    }

    // Subtle contoured chest zip panel (matte slate over pecs, no boxy vest!)
    const chestPanelGeo = createSculptedLathe(
      [
        [0.19, 0.153],
        [0.27, 0.173],
        [0.34, 0.175],
        [0.38, 0.156],
      ],
      12,
      1.21,
      0.81,
      Math.PI - 0.58,
      1.16,
    );
    this.disposableGeometries.push(chestPanelGeo);
    const chestPanel = new THREE.Mesh(chestPanelGeo, seamPanelMat);
    this.torso.add(chestPanel);

    // Shoulder anchors on broad athletic V-taper
    this.leftShoulderAnchor = new THREE.Object3D();
    this.leftShoulderAnchor.position.set(-0.215, 0.355, -0.005);
    this.rightShoulderAnchor = new THREE.Object3D();
    this.rightShoulderAnchor.position.set(0.215, 0.355, -0.005);
    this.torso.add(this.leftShoulderAnchor, this.rightShoulderAnchor);

    // -----------------------------------------------------------------------
    // PRO SURFER HEAD (NO HELMET! Windswept Hair + Polarized Wrap Shades)
    // -----------------------------------------------------------------------
    this.head = new THREE.Group();
    this.head.position.set(0, 0.435, 0);
    this.torso.add(this.head);

    // Wetsuit collar ring
    const collarGeo = createSculptedLathe(
      [
        [-0.01, 0.072],
        [0.025, 0.062],
        [0.038, 0.056],
      ],
      14,
      1.05,
      1.0,
    );
    this.disposableGeometries.push(collarGeo);
    const collarMesh = new THREE.Mesh(collarGeo, wetsuitMat);
    this.head.add(collarMesh);

    // Sculpted athletic tanned neck
    const neckGeo = createSculptedLathe(
      [
        [0.032, 0.054],
        [0.065, 0.049],
        [0.095, 0.052],
      ],
      12,
      1.0,
      1.02,
    );
    this.disposableGeometries.push(neckGeo);
    const neckMesh = new THREE.Mesh(neckGeo, skinMat);
    neckMesh.castShadow = true;
    this.head.add(neckMesh);

    // Sculpted tanned head with natural jaw & cranium taper
    const craniumGeo = createSculptedLathe(
      [
        [0.078, 0.001],
        [0.088, 0.056],
        [0.118, 0.076],
        [0.158, 0.089],
        [0.205, 0.095],
        [0.242, 0.084],
        [0.266, 0.054],
        [0.275, 0.001],
      ],
      16,
      0.94,
      1.08,
    );
    this.disposableGeometries.push(craniumGeo);
    const craniumMesh = new THREE.Mesh(craniumGeo, skinMat);
    craniumMesh.castShadow = true;
    this.head.add(craniumMesh);

    // Subtle sculpted nose bridge & chin definition
    const noseGeo = new THREE.ConeGeometry(0.016, 0.036, 6);
    noseGeo.rotateX(-Math.PI * 0.42);
    this.disposableGeometries.push(noseGeo);
    const noseMesh = new THREE.Mesh(noseGeo, skinMat);
    noseMesh.position.set(0, 0.162, -0.098);
    this.head.add(noseMesh);

    // Swept-back windswept surfer hair (layered organic tufts flowing downwind)
    this.hairGroup = new THREE.Group();
    this.hairGroup.position.set(0, 0.215, 0.015);
    this.head.add(this.hairGroup);

    // Main swept hair crown
    const hairCrownGeo = createSculptedLathe(
      [
        [-0.045, 0.075],
        [-0.01, 0.096],
        [0.032, 0.098],
        [0.064, 0.074],
        [0.078, 0.001],
      ],
      14,
      0.98,
      1.14,
    );
    this.disposableGeometries.push(hairCrownGeo);
    const hairCrown = new THREE.Mesh(hairCrownGeo, hairDarkMat);
    hairCrown.position.set(0, 0.002, 0.012);
    hairCrown.rotation.x = 0.24;
    hairCrown.castShadow = true;
    this.hairGroup.add(hairCrown);

    // Layered windswept surfer hair tufts sweeping back (+Z) & slightly downwind (-X)
    const tuftGeo = createSculptedLathe(
      [
        [0.0, 0.002],
        [0.035, 0.018],
        [0.085, 0.028],
        [0.125, 0.022],
        [0.145, 0.002],
      ],
      8,
      1.25,
      0.7,
    );
    this.disposableGeometries.push(tuftGeo);

    const tuftConfigs: ReadonlyArray<{
      pos: [number, number, number];
      rot: [number, number, number];
      scale: [number, number, number];
      sun: boolean;
    }> = [
      { pos: [0.0, 0.052, 0.005], rot: [1.18, -0.15, 0.08], scale: [1.15, 1.05, 1.0], sun: true },
      { pos: [-0.038, 0.042, 0.012], rot: [1.26, -0.32, 0.24], scale: [0.95, 0.95, 0.9], sun: false },
      { pos: [0.04, 0.042, 0.01], rot: [1.22, 0.14, -0.2], scale: [0.95, 0.92, 0.9], sun: true },
      { pos: [-0.018, 0.028, 0.048], rot: [1.46, -0.22, 0.12], scale: [1.05, 0.88, 0.85], sun: false },
      { pos: [0.026, 0.025, 0.046], rot: [1.48, 0.18, -0.14], scale: [1.0, 0.85, 0.85], sun: false },
      { pos: [-0.062, 0.008, 0.032], rot: [1.55, -0.45, 0.35], scale: [0.8, 0.78, 0.78], sun: true },
      { pos: [0.062, 0.008, 0.032], rot: [1.55, 0.35, -0.32], scale: [0.8, 0.78, 0.78], sun: false },
    ];
    for (const cfg of tuftConfigs) {
      const tuft = new THREE.Mesh(tuftGeo, cfg.sun ? hairSunMat : hairDarkMat);
      tuft.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      tuft.rotation.set(cfg.rot[0], cfg.rot[1], cfg.rot[2]);
      tuft.scale.set(cfg.scale[0], cfg.scale[1], cfg.scale[2]);
      tuft.castShadow = true;
      this.hairGroup.add(tuft);
    }

    // Wrap-around Polarized Sport Sunglasses (matte black frame + iridescent dark lens)
    const shadesGroup = new THREE.Group();
    shadesGroup.position.set(0, 0.184, -0.006);
    this.head.add(shadesGroup);

    // Curved wrap-around polarized shield lens (centered at -Z, phi = PI)
    const lensGeo = createSculptedLathe(
      [
        [-0.019, 0.104],
        [0.0, 0.107],
        [0.019, 0.104],
      ],
      14,
      0.95,
      1.04,
      Math.PI - 0.78,
      1.56,
    );
    this.disposableGeometries.push(lensGeo);
    const lensMesh = new THREE.Mesh(lensGeo, lensMat);
    shadesGroup.add(lensMesh);

    // Matte black top brow bar
    const browFrameGeo = createSculptedLathe(
      [
        [0.017, 0.105],
        [0.024, 0.108],
        [0.025, 0.101],
      ],
      14,
      0.96,
      1.05,
      Math.PI - 0.84,
      1.68,
    );
    this.disposableGeometries.push(browFrameGeo);
    const browFrame = new THREE.Mesh(browFrameGeo, frameMat);
    shadesGroup.add(browFrame);

    // Slim temple arms wrapping back past the temples
    const templeGeo = new THREE.BoxGeometry(0.010, 0.012, 0.105);
    this.disposableGeometries.push(templeGeo);
    for (const side of [-1, 1]) {
      const temple = new THREE.Mesh(templeGeo, frameMat);
      temple.position.set(side * 0.088, 0.011, -0.025);
      temple.rotation.y = side * 0.12;
      shadesGroup.add(temple);
    }

    // -----------------------------------------------------------------------
    // SCULPTED ATHLETIC LIMBS (14-seg LatheGeometry, NO cylinders/boxes/balls)
    // -----------------------------------------------------------------------
    this.leftUpperLeg = this.createSculptedThigh(
      UPPER_LEG_LEN,
      -1,
      wetsuitMat,
      boardshortsMat,
      yellowTrimMat,
      seamPanelMat,
    );
    this.leftLowerLeg = this.createSculptedCalf(LOWER_LEG_LEN, wetsuitMat, seamPanelMat);
    this.leftFoot = this.createSculptedBootie(bootieMat, soleMat);

    this.rightUpperLeg = this.createSculptedThigh(
      UPPER_LEG_LEN,
      1,
      wetsuitMat,
      boardshortsMat,
      yellowTrimMat,
      seamPanelMat,
    );
    this.rightLowerLeg = this.createSculptedCalf(LOWER_LEG_LEN, wetsuitMat, seamPanelMat);
    this.rightFoot = this.createSculptedBootie(bootieMat, soleMat);

    this.leftUpperArm = this.createSculptedUpperArm(UPPER_ARM_LEN, wetsuitMat, seamPanelMat);
    this.leftLowerArm = this.createSculptedForearm(LOWER_ARM_LEN, wetsuitMat, skinMat, -1);

    this.rightUpperArm = this.createSculptedUpperArm(UPPER_ARM_LEN, wetsuitMat, seamPanelMat);
    this.rightLowerArm = this.createSculptedForearm(LOWER_ARM_LEN, wetsuitMat, skinMat, 1);

    this.riderGroup.add(
      this.leftUpperLeg,
      this.leftLowerLeg,
      this.leftFoot,
      this.rightUpperLeg,
      this.rightLowerLeg,
      this.rightFoot,
      this.leftUpperArm,
      this.leftLowerArm,
      this.rightUpperArm,
      this.rightLowerArm,
    );
  }

  private buildTwinTipBoard(): void {
    const deckGeo = createTwinTipGeometry();
    this.disposableGeometries.push(deckGeo);

    const deckMat = new THREE.MeshPhysicalMaterial({
      map: this.boardTexture,
      color: 0xffffff,
      roughness: 0.2,
      metalness: 0.1,
      clearcoat: 0.78,
      clearcoatRoughness: 0.15,
    });
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x16191f,
      roughness: 0.85,
      metalness: 0.02,
    });
    const strapMat = new THREE.MeshStandardMaterial({
      color: 0x20252e,
      roughness: 0.65,
      metalness: 0.05,
    });
    const finMat = new THREE.MeshStandardMaterial({
      color: 0xffd200,
      roughness: 0.35,
      metalness: 0.1,
    });
    this.disposableMaterials.push(deckMat, padMat, strapMat, finMat);

    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    this.twinTipGroup.add(deckMesh);

    // Ergonomic EVA Footpads & Arched Footstraps (duck stance ±12°)
    const padGeo = new THREE.BoxGeometry(0.135, 0.018, 0.26);
    const strapGeo = new THREE.TorusGeometry(0.068, 0.016, 7, 14, Math.PI);
    this.disposableGeometries.push(padGeo, strapGeo);

    for (const side of [-1, 1]) {
      const padGroup = new THREE.Group();
      padGroup.position.set(side * FOOT_STANCE_HALF_X, 0.018, 0.01);
      padGroup.rotation.y = side * -0.21;

      const pad = new THREE.Mesh(padGeo, padMat);
      padGroup.add(pad);

      const strap = new THREE.Mesh(strapGeo, strapMat);
      strap.position.set(0, 0.012, -0.01);
      strap.rotation.y = Math.PI * 0.5;
      padGroup.add(strap);

      this.twinTipGroup.add(padGroup);
    }

    // Center grab handle
    const handleGeo = new THREE.TorusGeometry(0.085, 0.011, 6, 14, Math.PI);
    this.disposableGeometries.push(handleGeo);
    const handle = new THREE.Mesh(handleGeo, strapMat);
    handle.position.set(0, 0.014, 0.105);
    this.twinTipGroup.add(handle);

    // 4 sharp G10 fins underneath the twin-tip
    const finGeo = new THREE.BoxGeometry(0.10, 0.052, 0.008);
    this.disposableGeometries.push(finGeo);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const fin = new THREE.Mesh(finGeo, finMat);
        fin.position.set(sx * 0.52, -0.012, sz * 0.142);
        this.twinTipGroup.add(fin);
      }
    }
  }

  /**
   * Sculpted athletic thigh with quad/hamstring taper + boardshorts leg & Core Yellow outer trim.
   */
  private createSculptedThigh(
    length: number,
    sideSign: -1 | 1,
    wetsuitMat: THREE.Material,
    boardshortsMat: THREE.Material,
    yellowTrimMat: THREE.Material,
    kneePadMat: THREE.Material,
  ): THREE.Group {
    const seg = new THREE.Group();

    // Organic quad/hamstring wetsuit thigh (bottom-to-top from -length to 0)
    const thighGeo = createSculptedLathe(
      [
        [-length - 0.01, 0.044],
        [-length * 0.92, 0.052],
        [-length * 0.72, 0.060],
        [-length * 0.45, 0.074],
        [-length * 0.22, 0.081],
        [-length * 0.05, 0.080],
        [0.02, 0.068],
      ],
      LATHE_SEGMENTS,
      0.96,
      1.06,
    );
    this.disposableGeometries.push(thighGeo);
    const thighMesh = new THREE.Mesh(thighGeo, wetsuitMat);
    thighMesh.castShadow = true;
    seg.add(thighMesh);

    // Stylish relaxed boardshort leg cuff over upper 58% of thigh
    const shortEnd = -length * 0.58;
    const shortGeo = createSculptedLathe(
      [
        [shortEnd, 0.072],
        [shortEnd + 0.015, 0.082],
        [-length * 0.34, 0.090],
        [-length * 0.12, 0.094],
        [0.025, 0.086],
      ],
      LATHE_SEGMENTS,
      1.02,
      1.08,
    );
    this.disposableGeometries.push(shortGeo);
    const shortMesh = new THREE.Mesh(shortGeo, boardshortsMat);
    shortMesh.castShadow = true;
    seg.add(shortMesh);

    // Subtle Core Yellow side racing trim on outer edge of boardshort leg
    const outerPhi = sideSign > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
    const trimGeo = createSculptedLathe(
      [
        [shortEnd + 0.012, 0.0835],
        [-length * 0.34, 0.0915],
        [-length * 0.12, 0.0955],
      ],
      6,
      1.025,
      1.085,
      outerPhi - 0.14,
      0.28,
    );
    this.disposableGeometries.push(trimGeo);
    const trimMesh = new THREE.Mesh(trimGeo, yellowTrimMat);
    seg.add(trimMesh);

    // Sculpted ergonomic knee cap pad
    const kneeGeo = new THREE.SphereGeometry(0.052, 12, 10);
    kneeGeo.scale(0.95, 1.02, 1.05);
    this.disposableGeometries.push(kneeGeo);
    const kneeMesh = new THREE.Mesh(kneeGeo, kneePadMat);
    kneeMesh.position.set(0, -length, -0.004);
    seg.add(kneeMesh);

    return seg;
  }

  /**
   * Sculpted athletic calf with defined gastrocnemius curve tapering down to a slim ankle.
   */
  private createSculptedCalf(
    length: number,
    wetsuitMat: THREE.Material,
    seamPanelMat: THREE.Material,
  ): THREE.Group {
    const seg = new THREE.Group();

    const calfGeo = createSculptedLathe(
      [
        [-length - 0.005, 0.032],
        [-length * 0.86, 0.034],
        [-length * 0.66, 0.043],
        [-length * 0.42, 0.056],
        [-length * 0.26, 0.058],
        [-length * 0.10, 0.052],
        [0.01, 0.048],
      ],
      LATHE_SEGMENTS,
      0.92,
      1.08,
    );
    this.disposableGeometries.push(calfGeo);
    const calfMesh = new THREE.Mesh(calfGeo, wetsuitMat);
    calfMesh.position.set(0, 0, 0.006); // Gastrocnemius fullness slightly posterior (+Z)
    calfMesh.castShadow = true;
    seg.add(calfMesh);

    // Subtle ankle wetsuit cuff band
    const cuffGeo = createSculptedLathe(
      [
        [-length + 0.005, 0.034],
        [-length + 0.032, 0.036],
      ],
      LATHE_SEGMENTS,
      0.95,
      1.05,
    );
    this.disposableGeometries.push(cuffGeo);
    const cuffMesh = new THREE.Mesh(cuffGeo, seamPanelMat);
    seg.add(cuffMesh);

    return seg;
  }

  /**
   * Realistic sculpted neoprene surf bootie / athletic foot profile (NO box feet!).
   */
  private createSculptedBootie(
    bootieMat: THREE.Material,
    soleMat: THREE.Material,
  ): THREE.Group {
    const foot = new THREE.Group();

    // Sculpted elongated foot silhouette (oriented along -Z from heel to toe)
    const upperGeo = createSculptedLathe(
      [
        [-0.145, 0.002], // rounded toe tip
        [-0.132, 0.034], // forefoot
        [-0.085, 0.044], // ball of foot
        [-0.025, 0.043], // arch / instep
        [0.032, 0.042], // heel cup
        [0.068, 0.030], // back of heel
        [0.076, 0.002],
      ],
      14,
      1.05,
      0.66,
    );
    // Rotate so Lathe Y axis runs along Z (toe toward -Z, heel toward +Z)
    upperGeo.rotateX(Math.PI * 0.5);
    upperGeo.translate(0, 0.022, -0.025);
    this.disposableGeometries.push(upperGeo);
    const upperMesh = new THREE.Mesh(upperGeo, bootieMat);
    upperMesh.castShadow = true;
    foot.add(upperMesh);

    // Thin vulcanized rubber sole pad
    const soleGeo = createSculptedLathe(
      [
        [-0.142, 0.002],
        [-0.125, 0.035],
        [-0.078, 0.045],
        [-0.02, 0.039],
        [0.045, 0.038],
        [0.072, 0.002],
      ],
      14,
      1.04,
      0.18,
    );
    soleGeo.rotateX(Math.PI * 0.5);
    soleGeo.translate(0, 0.005, -0.025);
    this.disposableGeometries.push(soleGeo);
    const soleMesh = new THREE.Mesh(soleGeo, soleMat);
    foot.add(soleMesh);

    return foot;
  }

  /**
   * Sculpted upper arm with athletic deltoid shoulder cap & bicep/tricep taper.
   */
  private createSculptedUpperArm(
    length: number,
    wetsuitMat: THREE.Material,
    seamPanelMat: THREE.Material,
  ): THREE.Group {
    const seg = new THREE.Group();

    const upperArmGeo = createSculptedLathe(
      [
        [-length - 0.008, 0.035],
        [-length * 0.88, 0.039],
        [-length * 0.62, 0.047],
        [-length * 0.36, 0.052], // bicep / tricep swell
        [-length * 0.16, 0.050],
        [-length * 0.02, 0.058], // deltoid cap
        [0.032, 0.044],
        [0.048, 0.002],
      ],
      LATHE_SEGMENTS,
      0.96,
      1.06,
    );
    this.disposableGeometries.push(upperArmGeo);
    const armMesh = new THREE.Mesh(upperArmGeo, wetsuitMat);
    armMesh.castShadow = true;
    seg.add(armMesh);

    // Subtle elbow joint transition
    const elbowGeo = new THREE.SphereGeometry(0.037, 10, 8);
    this.disposableGeometries.push(elbowGeo);
    const elbowMesh = new THREE.Mesh(elbowGeo, seamPanelMat);
    elbowMesh.position.set(0, -length, 0);
    seg.add(elbowMesh);

    return seg;
  }

  /**
   * Sculpted muscular forearm tapering to slim wrist + curved gripping hand (NO ball hands!).
   */
  private createSculptedForearm(
    length: number,
    wetsuitMat: THREE.Material,
    skinMat: THREE.Material,
    sideSign: -1 | 1,
  ): THREE.Group {
    const seg = new THREE.Group();

    // Wetsuit forearm (tapers down to wrist cuff at 92% length)
    const forearmGeo = createSculptedLathe(
      [
        [-length * 0.94, 0.028],
        [-length * 0.72, 0.033],
        [-length * 0.42, 0.041],
        [-length * 0.22, 0.044], // brachioradialis swell
        [-length * 0.05, 0.039],
        [0.01, 0.036],
      ],
      LATHE_SEGMENTS,
      0.94,
      1.04,
    );
    this.disposableGeometries.push(forearmGeo);
    const forearmMesh = new THREE.Mesh(forearmGeo, wetsuitMat);
    forearmMesh.castShadow = true;
    seg.add(forearmMesh);

    // Tanned wrist bridge
    const wristGeo = createSculptedLathe(
      [
        [-length - 0.005, 0.025],
        [-length * 0.92, 0.027],
      ],
      10,
      0.92,
      1.08,
    );
    this.disposableGeometries.push(wristGeo);
    const wristMesh = new THREE.Mesh(wristGeo, skinMat);
    seg.add(wristMesh);

    // Sculpted curved gripping hand (palm + curled fingers + opposed thumb)
    const handGroup = new THREE.Group();
    handGroup.position.set(0, -length, 0);

    // Palm
    const palmGeo = createSculptedLathe(
      [
        [-0.048, 0.028],
        [-0.025, 0.032],
        [0.0, 0.025],
      ],
      10,
      0.58,
      1.12,
    );
    this.disposableGeometries.push(palmGeo);
    const palmMesh = new THREE.Mesh(palmGeo, skinMat);
    palmMesh.castShadow = true;
    handGroup.add(palmMesh);

    // Curled gripping fingers wrapping around control bar
    const fingerArchGeo = new THREE.TorusGeometry(0.022, 0.0125, 7, 10, Math.PI * 1.15);
    fingerArchGeo.scale(1.1, 1.0, 1.45);
    this.disposableGeometries.push(fingerArchGeo);
    const fingerArch = new THREE.Mesh(fingerArchGeo, skinMat);
    fingerArch.position.set(-sideSign * 0.008, -0.055, -0.004);
    fingerArch.rotation.y = Math.PI * 0.5;
    fingerArch.rotation.z = Math.PI * 0.92;
    handGroup.add(fingerArch);

    // Opposed thumb
    const thumbGeo = createSculptedLathe(
      [
        [-0.036, 0.007],
        [-0.018, 0.010],
        [0.0, 0.011],
      ],
      8,
      1.0,
      1.0,
    );
    this.disposableGeometries.push(thumbGeo);
    const thumbMesh = new THREE.Mesh(thumbGeo, skinMat);
    thumbMesh.position.set(-sideSign * 0.016, -0.018, -0.020);
    thumbMesh.rotation.set(0.45, 0, -sideSign * 0.55);
    handGroup.add(thumbMesh);

    seg.add(handGroup);
    return seg;
  }

  /**
   * Positions and orients a limb segment from start -> end with a deterministic
   * anatomical forward hint (-Z faces forwardHint, +Y points from end to start).
   */
  private orientLimbWithPole(
    limb: THREE.Group,
    start: THREE.Vector3,
    end: THREE.Vector3,
    forwardHint: THREE.Vector3,
  ): void {
    limb.position.copy(start);
    this.tmpBasisY.subVectors(start, end);
    if (this.tmpBasisY.lengthSq() <= 1e-6) return;
    this.tmpBasisY.normalize();

    // Local +Z points opposite forwardHint (so local -Z faces forwardHint)
    this.tmpBasisZ
      .copy(forwardHint)
      .negate()
      .addScaledVector(this.tmpBasisY, forwardHint.dot(this.tmpBasisY));
    if (this.tmpBasisZ.lengthSq() < 1e-6) {
      this.tmpBasisZ.set(0, 0, 1).addScaledVector(this.tmpBasisY, -this.tmpBasisY.z);
    }
    this.tmpBasisZ.normalize();

    this.tmpBasisX.crossVectors(this.tmpBasisY, this.tmpBasisZ).normalize();
    this.tmpBasisMat.makeBasis(this.tmpBasisX, this.tmpBasisY, this.tmpBasisZ);
    limb.quaternion.setFromRotationMatrix(this.tmpBasisMat);
  }

  public update(
    board: BoardState,
    rider: RiderState,
    lines: LineSetState,
    time: number,
  ): void {
    // Safe dt derived from simulation time for smooth damped transitions
    const rawDt = this.lastTime >= 0 ? time - this.lastTime : 1 / 60;
    const dt = clamp(rawDt > 0 && rawDt < 0.25 ? rawDt : 1 / 60, 0.001, 0.1);
    this.lastTime = time;

    // 1. Position root at board position & align heading/pitch/roll
    //    headingRad: 0 = +X, PI/2 = +Z => Three.js rotY = -headingRad
    this.group.position.set(
      board.position.x,
      board.position.y,
      board.position.z,
    );
    this.group.rotation.order = 'YXZ';
    this.group.rotation.set(
      board.rollRad,
      -board.headingRad,
      board.pitchRad,
    );

    const isCrashing = rider.posture === 'crashing';
    const boardOffActive = board.isAirborne && !isCrashing && rider.boardOff.active;
    const grabActive = board.isAirborne && !isCrashing && !boardOffActive && rider.grab !== 'none';
    if (grabActive) {
      this.lastGrab = rider.grab;
    }

    // Smoothly damp stance mirroring (+1 regular, -1 goofy over ~0.3s)
    const targetStance = rider.stance === 'goofy' ? -1 : 1;
    this.stanceSign = lerp(this.stanceSign, targetStance, 1 - Math.exp(-dt * 10.0));
    const s = this.stanceSign;
    const goofyFactor = clamp((1 - s) * 0.5, 0, 1);

    // Detect fast airborne saltos / 720s for tight athletic gymnast tuck
    const isFastSpin =
      board.isAirborne &&
      !isCrashing &&
      !boardOffActive &&
      (Math.abs(rider.airPitchRad) > 0.4 || Math.abs(rider.airRollRad) > 0.6);

    // Smoothly damp airborne, grab, board-off, salto tuck, and one-handed pro cruising states
    const wantsAir = board.isAirborne && !isCrashing ? 1 : 0;
    const wantsGrab = grabActive ? 1 : 0;
    const wantsBoardOff = boardOffActive ? 1 : 0;
    const wantsSaltoTuck = isFastSpin ? 1 : 0;
    const wantsOneHand =
      !board.isAirborne &&
      !isCrashing &&
      board.speedMs > 5.0 &&
      Math.abs(rider.barSteer) < 0.25 &&
      rider.popCharge < 0.08 &&
      Math.abs(s) > 0.85
        ? 1
        : 0;

    let wantsBoardReach = 0;
    if (boardOffActive) {
      if (rider.boardOff.phase === 'throwing' || rider.boardOff.phase === 'catching') {
        wantsBoardReach = 1;
      } else if (rider.boardOff.phase === 'airborne') {
        const p = rider.boardOff.progress;
        wantsBoardReach =
          p < 0.35 ? clamp((0.35 - p) / 0.15, 0, 1) : p > 0.68 ? clamp((p - 0.68) / 0.15, 0, 1) : 0;
      }
    }

    this.airborneBlend = lerp(this.airborneBlend, wantsAir, 1 - Math.exp(-dt * 8.5));
    this.grabBlend = lerp(this.grabBlend, wantsGrab, 1 - Math.exp(-dt * 11.0));
    this.boardOffBlend = lerp(this.boardOffBlend, wantsBoardOff, 1 - Math.exp(-dt * 14.0));
    this.boardReachBlend = lerp(this.boardReachBlend, wantsBoardReach, 1 - Math.exp(-dt * 14.0));
    this.saltoTuckBlend = lerp(this.saltoTuckBlend, wantsSaltoTuck, 1 - Math.exp(-dt * 12.0));
    this.oneHandBlend = lerp(this.oneHandBlend, wantsOneHand, 1 - Math.exp(-dt * 7.8));

    // 2. Airborne spin/roll around COM pivot + Big Air shifty tweak (or crash tumble)
    const speedFactor = clamp(board.speedMs / 10.5, 0, 1);
    const tensionFactor = clamp(lines.tensionN / 1100, 0, 1);
    const activeSpinMag = Math.abs(rider.airRollRad) + Math.abs(rider.airPitchRad);
    const shiftyFactor =
      this.airborneBlend *
      (1 - this.boardOffBlend * 0.7) *
      clamp(1 - activeSpinMag * 0.45, 0.15, 1);

    // Iconic Big Air shifty tweak: board yaws & heels slightly beneath the rider (mirrored by stance)
    const shiftyYaw = s * shiftyFactor * (0.26 + 0.12 * this.grabBlend);
    const shiftyRoll = shiftyFactor * (0.18 + 0.14 * this.grabBlend);
    const shiftyPitch = s * shiftyFactor * (-0.11 - 0.08 * this.grabBlend);

    if (isCrashing) {
      const tumble = time * 2.6;
      this.airSpinPivot.rotation.order = 'YXZ';
      this.airSpinPivot.rotation.set(
        Math.sin(tumble) * 0.92,
        Math.cos(tumble * 0.72) * 0.95,
        Math.sin(tumble * 1.15) * 0.72,
      );
      this.boardGroup.position.set(0.36, -0.78, 0.28);
    } else if (board.isAirborne || this.airborneBlend > 0.01) {
      this.airSpinPivot.rotation.order = 'YXZ';
      this.airSpinPivot.rotation.set(
        rider.airRollRad + shiftyRoll,
        rider.airYawRad + shiftyYaw,
        rider.airPitchRad + shiftyPitch,
      );
      // Pull board closer to body during Big Air, deep grabs, and fast salto/720 tucks
      const grabTuck =
        0.06 * this.airborneBlend +
        0.16 * this.grabBlend +
        0.20 * this.saltoTuckBlend * (1 - this.grabBlend * 0.4);
      this.boardGroup.position.set(0, -0.72 + grabTuck, 0);
    } else {
      this.airSpinPivot.rotation.set(0, 0, 0);
      this.boardGroup.position.set(0, -0.72, 0);
    }

    // 2b. Detached 3D board-throw transform (ONLY moves twinTipGroup, keeping rider under harness/bar)
    if (boardOffActive) {
      this.twinTipGroup.position.set(
        rider.boardOff.offset.x,
        rider.boardOff.offset.y,
        rider.boardOff.offset.z,
      );
      this.twinTipGroup.rotation.order = 'YXZ';
      this.twinTipGroup.rotation.set(
        rider.boardOff.spinRad.x,
        rider.boardOff.spinRad.y,
        rider.boardOff.spinRad.z,
      );
    } else {
      this.twinTipGroup.position.set(0, 0, 0);
      this.twinTipGroup.rotation.set(0, 0, 0);
    }

    // Update world matrix so we can convert world bar targets into boardGroup local space
    this.group.updateMatrixWorld(true);

    // 3. REAL Pro Kitesurfer Stance, Weight-Shift, Stance Mirroring & Airborne Bone-Out
    const leanSign = Math.abs(rider.leanAngleRad) > 0.02 ? Math.sign(rider.leanAngleRad) : 1;

    // On water: amplify leanAngleRad to a committed athletic 24°–46° (0.42–0.80 rad) counter-balance
    const minAthleticLean = 0.42 * (0.38 + 0.62 * speedFactor);
    const waterLeanMag = clamp(
      Math.max(Math.abs(rider.leanAngleRad) * 1.38, minAthleticLean) +
        board.edgeGrip * 0.19 +
        tensionFactor * 0.12 +
        rider.popCharge * 0.14,
      0.20,
      0.80,
    );
    const airLeanMag = clamp(Math.abs(rider.leanAngleRad) * 0.65 + 0.14, 0.10, 0.42);
    const visualLeanRad = leanSign * lerp(waterLeanMag, airLeanMag, this.airborneBlend);

    // Rhythmic knee-pumping over ocean chop + dynamic weight-shift when carving
    const chopPump =
      (1 - this.airborneBlend) *
      Math.sin(time * 4.2 + board.speedMs * 0.35) *
      0.016 *
      speedFactor;
    const carveShiftX = (1 - this.airborneBlend) * clamp(board.carvingDir, -1, 1) * 0.032;

    // Asymmetric back-foot weight shift (-s * X = back foot, +s * X = front foot)
    // Water: -0.15m to -0.20m toward back foot so front leg drives straight & back knee compresses!
    const waterShiftX = -s * (0.145 + 0.048 * speedFactor + 0.022 * board.edgeGrip) + carveShiftX;
    // Airborne: shift further back (-s * 0.23m) to bone out front leg & tuck back knee high!
    let airShiftX = -s * 0.23;
    if (this.grabBlend > 0.005) {
      const grabShift =
        this.lastGrab === 'tail' ? -s * 0.27 : this.lastGrab === 'nose' ? s * 0.19 : -s * 0.18;
      airShiftX = lerp(airShiftX, grabShift, this.grabBlend);
    }
    if (this.boardOffBlend > 0.005) {
      // Center pelvis cleanly under harness during detached board-throw
      airShiftX = lerp(airShiftX, 0, this.boardOffBlend * 0.8);
    }
    if (this.saltoTuckBlend > 0.005) {
      // Compact centered tuck during rapid saltos / 720s
      airShiftX = lerp(airShiftX, 0, this.saltoTuckBlend * 0.78);
    }
    const pelvisX = isCrashing ? 0.04 : lerp(waterShiftX, airShiftX, this.airborneBlend);

    // Low athletic pelvis height (0.60m–0.70m on water instead of stiff 0.84m!)
    const waterFlex = clamp(rider.kneeFlex + rider.popCharge * 0.25, 0, 1);
    const waterPelvisY = clamp(0.695 - waterFlex * 0.105 - 0.022 * speedFactor + chopPump, 0.56, 0.70);
    let airPelvisY = lerp(0.63, 0.51, this.grabBlend);
    airPelvisY = lerp(airPelvisY, 0.67, this.boardOffBlend);
    airPelvisY = lerp(airPelvisY, 0.45, this.saltoTuckBlend);
    const pelvisY = isCrashing ? 0.62 : lerp(waterPelvisY, airPelvisY, this.airborneBlend);

    const leanZ = Math.sin(visualLeanRad) * (0.44 - 0.14 * this.airborneBlend) * (1 - this.saltoTuckBlend * 0.45);

    // Pelvis tilt: bold heel-side counter-lean + hip drop toward back leg for bone-out (mirrored by stance)
    const boneOutHipTilt =
      s *
      this.airborneBlend *
      (1 - this.boardOffBlend) *
      (1 - this.saltoTuckBlend * 0.7) *
      (this.grabBlend > 0.01 && this.lastGrab === 'nose' ? -0.18 : 0.20);
    const waterHipTilt = s * (1 - this.airborneBlend) * (0.07 + 0.04 * speedFactor);
    const grabPitch = this.grabBlend * -0.26;
    const saltoPelvisPitch = this.saltoTuckBlend * -0.34;
    const grabSideLean =
      s *
      this.grabBlend *
      (this.lastGrab === 'tail' ? 0.22 : this.lastGrab === 'nose' ? -0.24 : 0.06);

    this.pelvis.position.set(pelvisX, pelvisY, leanZ);
    this.pelvis.rotation.order = 'YXZ';
    this.pelvis.rotation.set(
      visualLeanRad * 0.52 + grabPitch + saltoPelvisPitch,
      rider.torsoTwistRad * 0.28 - shiftyYaw * 0.45 + s * 0.12 * (1 - this.airborneBlend),
      waterHipTilt + boneOutHipTilt + grabSideLean,
    );

    // Torso: open shoulders toward kite, trailing shoulder dropped low, counter-twist on shifty
    const trailingShoulderDrop =
      s * ((1 - this.airborneBlend) * (0.10 + 0.06 * speedFactor) + this.oneHandBlend * 0.08) +
      grabSideLean * 0.9;
    const torsoYaw =
      rider.torsoTwistRad * 0.55 -
      shiftyYaw * 0.65 +
      s * (0.16 * (1 - this.airborneBlend) + 0.14 * this.oneHandBlend);
    const torsoPitch =
      visualLeanRad * 0.40 +
      this.grabBlend * -0.42 +
      this.saltoTuckBlend * -0.46 +
      this.boardOffBlend * -0.14;

    this.torso.rotation.order = 'YXZ';
    this.torso.rotation.set(torsoPitch, torsoYaw, trailingShoulderDrop);

    // Head: stays level with horizon & turns smoothly to look FORWARD in direction of travel (+s * X),
    // or tracks the spinning flying twin-tip board during a board-off throw!
    let lookForwardYaw =
      s * lerp(-0.56 - 0.16 * speedFactor, -0.28, this.airborneBlend) -
      rider.torsoTwistRad * 0.35 +
      s *
        this.grabBlend *
        (this.lastGrab === 'tail' ? 0.45 : this.lastGrab === 'nose' ? -0.35 : 0.08);
    let headLevelPitch =
      -visualLeanRad * 0.68 + 0.08 + this.grabBlend * 0.38 + this.saltoTuckBlend * 0.28;
    const headLevelRoll = -(waterHipTilt + trailingShoulderDrop) * 0.65;

    if (this.boardOffBlend > 0.005) {
      const lookDx = this.twinTipGroup.position.x - pelvisX;
      const lookDy = this.twinTipGroup.position.y - (pelvisY + 0.56);
      const lookDz = this.twinTipGroup.position.z - leanZ;
      const boardLookYaw = clamp(Math.atan2(-lookDx, -lookDz) - torsoYaw * 0.5, -1.05, 1.05);
      const boardLookPitch = clamp(
        Math.atan2(lookDy, Math.max(0.15, Math.hypot(lookDx, lookDz))) - visualLeanRad * 0.45,
        -0.85,
        0.55,
      );
      lookForwardYaw = lerp(lookForwardYaw, boardLookYaw, this.boardOffBlend);
      headLevelPitch = lerp(headLevelPitch, boardLookPitch, this.boardOffBlend);
    }

    this.head.rotation.order = 'YXZ';
    this.head.rotation.set(headLevelPitch, lookForwardYaw, headLevelRoll);

    // Subtle windswept surfer hair flutter in apparent wind
    const windFlutter = Math.sin(time * 9.5) * 0.035 + Math.cos(time * 14.3) * 0.02;
    this.hairGroup.rotation.set(
      0.08 + speedFactor * 0.14 + windFlutter * 0.6,
      -s * 0.12 * speedFactor + windFlutter,
      windFlutter * 0.5,
    );

    // Refresh local transforms of pelvis/torso anchors
    this.boardGroup.updateMatrixWorld(true);

    // 4. Solve 2-Bone Leg IK (feet locked into straps, or detached & kicked out during board-off!)
    this.leftHipAnchor.getWorldPosition(this.tmpHipL);
    this.rightHipAnchor.getWorldPosition(this.tmpHipR);
    this.boardGroup.worldToLocal(this.tmpHipL);
    this.boardGroup.worldToLocal(this.tmpHipR);

    if (isCrashing) {
      this.tmpFootL.set(-0.44, 0.20 + Math.sin(time * 5.2) * 0.14, -0.18);
      this.tmpFootR.set(0.46, 0.24 + Math.cos(time * 4.7) * 0.14, 0.16);
    } else {
      this.tmpFootL.set(-FOOT_STANCE_HALF_X, 0.028, 0.01);
      this.tmpFootR.set(FOOT_STANCE_HALF_X, 0.028, 0.01);

      if (this.boardOffBlend > 0.005) {
        const phase = rider.boardOff.phase;
        const p = rider.boardOff.progress;
        if (phase === 'throwing') {
          const tuck = Math.sin(clamp(p / 0.25, 0, 1) * Math.PI * 0.5);
          this.tmpBoardOffFootL.set(-0.24, 0.06 + 0.24 * tuck, 0.06 * tuck);
          this.tmpBoardOffFootR.set(0.24, 0.06 + 0.22 * tuck, 0.04 * tuck);
        } else if (phase === 'catching') {
          const returnT = clamp((p - 0.78) / 0.22, 0, 1);
          this.tmpBoardOffFootL.set(
            lerp(-0.26, -FOOT_STANCE_HALF_X, returnT),
            lerp(0.24, 0.028, returnT),
            lerp(0.05, 0.01, returnT),
          );
          this.tmpBoardOffFootR.set(
            lerp(0.26, FOOT_STANCE_HALF_X, returnT),
            lerp(0.22, 0.028, returnT),
            lerp(0.04, 0.01, returnT),
          );
        } else {
          // Iconic mid-air pro board-off spread / kick-out pose!
          const kickWave = Math.sin(clamp((p - 0.22) / 0.56, 0, 1) * Math.PI);
          const frontLift = 0.24 + 0.18 * kickWave;
          const backLift = 0.20 + 0.14 * kickWave;
          const leftLift = lerp(backLift, frontLift, goofyFactor);
          const rightLift = lerp(frontLift, backLift, goofyFactor);
          this.tmpBoardOffFootL.set(
            -0.34 - 0.15 * kickWave,
            leftLift,
            lerp(0.08, -0.10, goofyFactor) * kickWave,
          );
          this.tmpBoardOffFootR.set(
            0.34 + 0.15 * kickWave,
            rightLift,
            lerp(-0.10, 0.08, goofyFactor) * kickWave,
          );
        }
        this.tmpFootL.lerp(this.tmpBoardOffFootL, this.boardOffBlend);
        this.tmpFootR.lerp(this.tmpBoardOffFootR, this.boardOffBlend);
      }
    }

    // Back leg (-s * X) tucks high in Big Air while front leg (+s * X) bones out;
    // both knees tuck high during fast saltos/720s and board-off throws!
    const backKneeUp = this.airborneBlend * (rider.grab === 'nose' ? 0.10 : 0.42);
    const frontKneeUp = this.airborneBlend * (rider.grab === 'nose' ? 0.44 : 0.12);
    const leftKneeUp =
      lerp(backKneeUp, frontKneeUp, goofyFactor) +
      this.saltoTuckBlend * 0.52 +
      this.boardOffBlend * 0.34;
    const rightKneeUp =
      lerp(frontKneeUp, backKneeUp, goofyFactor) +
      this.saltoTuckBlend * 0.52 +
      this.boardOffBlend * 0.34;

    this.tmpPole.set(-0.38, 0.18 + leftKneeUp, -1.0).normalize();
    solveTwoBoneIK(
      this.tmpHipL,
      this.tmpFootL,
      UPPER_LEG_LEN,
      LOWER_LEG_LEN,
      this.tmpPole,
      this.tmpVecA,
      this.tmpDir,
      this.tmpBend,
    );
    this.orientLimbWithPole(this.leftUpperLeg, this.tmpHipL, this.tmpVecA, this.tmpPole);
    this.orientLimbWithPole(this.leftLowerLeg, this.tmpVecA, this.tmpFootL, this.tmpPole);
    this.leftFoot.position.copy(this.tmpFootL);
    this.leftFoot.rotation.set(-0.35 * this.boardOffBlend, 0.21, 0.12 * this.boardOffBlend);

    this.tmpPole.set(0.32, 0.16 + rightKneeUp, -1.0).normalize();
    solveTwoBoneIK(
      this.tmpHipR,
      this.tmpFootR,
      UPPER_LEG_LEN,
      LOWER_LEG_LEN,
      this.tmpPole,
      this.tmpVecB,
      this.tmpDir,
      this.tmpBend,
    );
    this.orientLimbWithPole(this.rightUpperLeg, this.tmpHipR, this.tmpVecB, this.tmpPole);
    this.orientLimbWithPole(this.rightLowerLeg, this.tmpVecB, this.tmpFootR, this.tmpPole);
    this.rightFoot.position.copy(this.tmpFootR);
    this.rightFoot.rotation.set(-0.35 * this.boardOffBlend, -0.21, -0.12 * this.boardOffBlend);

    // 5. Solve 2-Bone Arm IK toward Control Bar, Board-Throw Reach, One-Handed Steez, or Board Grab!
    this.leftShoulderAnchor.getWorldPosition(this.tmpShoulderL);
    this.rightShoulderAnchor.getWorldPosition(this.tmpShoulderR);
    this.boardGroup.worldToLocal(this.tmpShoulderL);
    this.boardGroup.worldToLocal(this.tmpShoulderR);

    this.tmpBarLeft.set(lines.barLeft.x, lines.barLeft.y, lines.barLeft.z);
    this.tmpBarRight.set(lines.barRight.x, lines.barRight.y, lines.barRight.z);
    this.boardGroup.worldToLocal(this.tmpBarLeft);
    this.boardGroup.worldToLocal(this.tmpBarRight);
    this.tmpBarCenter.addVectors(this.tmpBarLeft, this.tmpBarRight).multiplyScalar(0.5);

    // Grip on the carbon bar's ergonomic inner grip zones (~68% from center to bar tips, not the outer floats)
    const gripL = this.tmpVecA.copy(this.tmpBarCenter).lerp(this.tmpBarLeft, 0.68);
    const gripR = this.tmpVecB.copy(this.tmpBarCenter).lerp(this.tmpBarRight, 0.68);
    const distLL = this.tmpShoulderL.distanceToSquared(gripL);
    const distLR = this.tmpShoulderL.distanceToSquared(gripR);
    if (distLL <= distLR) {
      this.tmpTargetLeft.copy(gripL);
      this.tmpTargetRight.copy(gripR);
    } else {
      this.tmpTargetLeft.copy(gripR);
      this.tmpTargetRight.copy(gripL);
    }

    const trailingIsLeft = s >= 0;

    if (isCrashing) {
      // Dramatic ragdoll arms during wipeout
      this.tmpTargetLeft.copy(this.tmpShoulderL).add(
        this.tmpVecC.set(-0.44, 0.14 + Math.sin(time * 6.2) * 0.16, -0.24),
      );
      this.tmpTargetRight.copy(this.tmpShoulderR).add(
        this.tmpVecC.set(0.44, 0.10 + Math.cos(time * 5.6) * 0.16, -0.22),
      );
    } else if (this.boardOffBlend > 0.005) {
      // Board-throw & catch: leading hand locked on bar center, trailing hand reaches to flying board
      // during throw/catch and opens out stylishly while watching the board spin mid-air!
      const freeSide = trailingIsLeft ? -1 : 1;
      this.tmpBoardOffHandTarget.set(
        pelvisX + freeSide * 0.56,
        pelvisY + 0.28,
        leanZ - 0.16,
      );
      this.tmpBoardOffHandTarget.lerp(this.twinTipGroup.position, this.boardReachBlend);

      if (trailingIsLeft) {
        this.tmpTargetLeft.lerp(this.tmpBoardOffHandTarget, this.boardOffBlend);
        this.tmpTargetRight.lerp(this.tmpBarCenter, 0.78 * this.boardOffBlend);
      } else {
        this.tmpTargetRight.lerp(this.tmpBoardOffHandTarget, this.boardOffBlend);
        this.tmpTargetLeft.lerp(this.tmpBarCenter, 0.78 * this.boardOffBlend);
      }
    } else if (this.grabBlend > 0.005) {
      // Deep tweaked board grabs (mirrored cleanly for regular & goofy stances)
      if (this.lastGrab === 'indy') {
        this.tmpVecC.set(s * 0.02, 0.02, -0.205);
        if (trailingIsLeft) {
          this.tmpTargetRight.lerp(this.tmpVecC, this.grabBlend);
          this.tmpTargetLeft.lerp(this.tmpBarCenter, 0.45 * this.grabBlend);
        } else {
          this.tmpTargetLeft.lerp(this.tmpVecC, this.grabBlend);
          this.tmpTargetRight.lerp(this.tmpBarCenter, 0.45 * this.grabBlend);
        }
      } else if (this.lastGrab === 'tail') {
        this.tmpVecC.set(-s * 0.64, 0.042, -0.04);
        if (trailingIsLeft) {
          this.tmpTargetLeft.lerp(this.tmpVecC, this.grabBlend);
          this.tmpTargetRight.lerp(this.tmpBarCenter, 0.45 * this.grabBlend);
        } else {
          this.tmpTargetRight.lerp(this.tmpVecC, this.grabBlend);
          this.tmpTargetLeft.lerp(this.tmpBarCenter, 0.45 * this.grabBlend);
        }
      } else if (this.lastGrab === 'nose') {
        this.tmpVecC.set(s * 0.64, 0.042, -0.04);
        if (trailingIsLeft) {
          this.tmpTargetRight.lerp(this.tmpVecC, this.grabBlend);
          this.tmpTargetLeft.lerp(this.tmpBarCenter, 0.45 * this.grabBlend);
        } else {
          this.tmpTargetLeft.lerp(this.tmpVecC, this.grabBlend);
          this.tmpTargetRight.lerp(this.tmpBarCenter, 0.45 * this.grabBlend);
        }
      }
    } else if (this.oneHandBlend > 0.005) {
      // Iconic one-handed pro freeride steez: trailing (-stanceSign) arm extends low & out toward spray!
      const freeSide = trailingIsLeft ? -1 : 1;
      this.tmpOneHandTarget.set(
        pelvisX + freeSide * 0.50,
        pelvisY - 0.24 + Math.sin(time * 2.9) * 0.032,
        leanZ + 0.18,
      );
      if (trailingIsLeft) {
        this.tmpTargetLeft.lerp(this.tmpOneHandTarget, this.oneHandBlend);
        this.tmpTargetRight.lerp(this.tmpBarCenter, 0.42 * this.oneHandBlend);
      } else {
        this.tmpTargetRight.lerp(this.tmpOneHandTarget, this.oneHandBlend);
        this.tmpTargetLeft.lerp(this.tmpBarCenter, 0.42 * this.oneHandBlend);
      }
    }

    if (this.saltoTuckBlend > 0.005 && !isCrashing) {
      // Compact arms closer to bar center during fast saltos / 720s
      this.tmpTargetLeft.lerp(this.tmpBarCenter, 0.28 * this.saltoTuckBlend);
      this.tmpTargetRight.lerp(this.tmpBarCenter, 0.28 * this.saltoTuckBlend);
    }

    // Left arm IK
    const leftFreeLift = trailingIsLeft ? this.oneHandBlend * 0.35 + this.boardOffBlend * 0.3 : 0;
    this.tmpPole.set(-0.72, -0.58 + leftFreeLift, 0.32).normalize();
    solveTwoBoneIK(
      this.tmpShoulderL,
      this.tmpTargetLeft,
      UPPER_ARM_LEN,
      LOWER_ARM_LEN,
      this.tmpPole,
      this.tmpVecA,
      this.tmpDir,
      this.tmpBend,
    );
    this.orientLimbWithPole(this.leftUpperArm, this.tmpShoulderL, this.tmpVecA, this.tmpPole);
    this.orientLimbWithPole(this.leftLowerArm, this.tmpVecA, this.tmpTargetLeft, this.tmpPole);

    // Right arm IK
    const rightFreeLift = !trailingIsLeft ? this.oneHandBlend * 0.35 + this.boardOffBlend * 0.3 : 0;
    this.tmpPole.set(0.72, -0.58 + rightFreeLift, 0.32).normalize();
    solveTwoBoneIK(
      this.tmpShoulderR,
      this.tmpTargetRight,
      UPPER_ARM_LEN,
      LOWER_ARM_LEN,
      this.tmpPole,
      this.tmpVecB,
      this.tmpDir,
      this.tmpBend,
    );
    this.orientLimbWithPole(this.rightUpperArm, this.tmpShoulderR, this.tmpVecB, this.tmpPole);
    this.orientLimbWithPole(this.rightLowerArm, this.tmpVecB, this.tmpTargetRight, this.tmpPole);
  }

  /** Show/hide the head mesh (hidden in first-person POV so camera sits cleanly at eye/visor level). */
  public setHeadVisible(visible: boolean): void {
    this.head.visible = visible;
  }

  /**
   * Returns the rider's actual visual spreader-bar hook position in world space
   * so the control bar, chicken loop, and hands align with zero gap.
   */
  public getVisualHarnessPos(outHarness: THREE.Vector3): void {
    this.group.updateMatrixWorld(true);
    outHarness.set(0, 0.04, -0.175);
    this.pelvis.localToWorld(outHarness);
  }

  /**
   * Computes world-space first-person POV camera mount cleanly at eye/visor height
   * forward of the neck collar (zero torso-rim clipping, arms & gripped bar framed naturally).
   */
  public getPovMount(
    outPos: THREE.Vector3,
    outUp: THREE.Vector3,
    outLookHint: THREE.Vector3,
  ): void {
    this.group.updateMatrixWorld(true);
    // Eye / GoPro visor mount cleanly in front of the neck collar so torso never blocks the lens
    outPos.set(0, 0.27, -0.15);
    this.head.localToWorld(outPos);

    // True body up axis from torso world transform (flips/rolls with 360s, 720s, and saltos!)
    outUp.set(0, 1, 0).transformDirection(this.torso.matrixWorld).normalize();

    // Natural gaze across the gripped bar, approaching waves, and kite
    outLookHint.set(this.stanceSign * 2.2, 0.12, -5.8);
    this.torso.localToWorld(outLookHint);
  }

  public dispose(): void {
    for (const geo of this.disposableGeometries) {
      geo.dispose();
    }
    for (const mat of this.disposableMaterials) {
      mat.dispose();
    }
    this.boardTexture?.dispose();
  }
}
