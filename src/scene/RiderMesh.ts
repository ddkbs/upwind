import * as THREE from 'three';
import type { BoardState, LineSetState, RiderState } from '../types';

const BOARD_LENGTH = 1.38;
const BOARD_WIDTH = 0.41;
const FOOT_STANCE_HALF_X = 0.27;
const UPPER_LEG_LEN = 0.43;
const LOWER_LEG_LEN = 0.42;
const UPPER_ARM_LEN = 0.31;
const LOWER_ARM_LEN = 0.30;
const DOWN_AXIS = new THREE.Vector3(0, -1, 0);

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
  const minDist = Math.abs(len1 - len2) + 0.02;
  const maxDist = len1 + len2 - 0.008;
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
  private readonly riderGroup: THREE.Group;

  // Hierarchical rider joints
  private readonly pelvis: THREE.Group;
  private readonly torso: THREE.Group;
  private readonly head: THREE.Group;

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

  // Scratch vectors for zero-GC updates
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpBend = new THREE.Vector3();
  private readonly tmpBarLeft = new THREE.Vector3();
  private readonly tmpBarRight = new THREE.Vector3();
  private readonly tmpTargetLeft = new THREE.Vector3();
  private readonly tmpTargetRight = new THREE.Vector3();
  private readonly tmpPole = new THREE.Vector3();
  private readonly tmpShoulderL = new THREE.Vector3();
  private readonly tmpShoulderR = new THREE.Vector3();
  private readonly tmpHipL = new THREE.Vector3();
  private readonly tmpHipR = new THREE.Vector3();
  private readonly tmpFootL = new THREE.Vector3();
  private readonly tmpFootR = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'RiderSystem';

    // Pivot centered near rider COM (~0.75m above board) for clean airborne spins/rolls
    this.airSpinPivot = new THREE.Group();
    this.airSpinPivot.position.set(0, 0.72, 0);
    this.group.add(this.airSpinPivot);

    this.boardGroup = new THREE.Group();
    this.boardGroup.position.set(0, -0.72, 0);
    this.airSpinPivot.add(this.boardGroup);

    this.boardTexture = createBoardDeckTexture();
    this.buildTwinTipBoard();

    // Articulated Kitesurfer root (in boardGroup space)
    this.riderGroup = new THREE.Group();
    this.riderGroup.name = 'ArticulatedRider';
    this.boardGroup.add(this.riderGroup);

    // Materials
    const wetsuitMat = new THREE.MeshPhysicalMaterial({
      color: 0x181b20,
      roughness: 0.34,
      metalness: 0.04,
      clearcoat: 0.28,
      clearcoatRoughness: 0.32,
    });
    const accentSlateMat = new THREE.MeshStandardMaterial({
      color: 0x2a303a,
      roughness: 0.55,
      metalness: 0.05,
    });
    const harnessMat = new THREE.MeshStandardMaterial({
      color: 0x12151a,
      roughness: 0.45,
      metalness: 0.15,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xd6dce4,
      roughness: 0.22,
      metalness: 0.88,
    });
    const yellowTrimMat = new THREE.MeshStandardMaterial({
      color: 0xffd200,
      roughness: 0.38,
      metalness: 0.05,
    });
    const helmetMat = new THREE.MeshPhysicalMaterial({
      color: 0xf1f4f8,
      roughness: 0.22,
      metalness: 0.05,
      clearcoat: 0.65,
    });
    const visorMat = new THREE.MeshPhysicalMaterial({
      color: 0x0e141c,
      roughness: 0.08,
      metalness: 0.5,
      clearcoat: 0.9,
    });
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xd8a888,
      roughness: 0.58,
      metalness: 0.02,
    });
    this.disposableMaterials.push(
      wetsuitMat,
      accentSlateMat,
      harnessMat,
      steelMat,
      yellowTrimMat,
      helmetMat,
      visorMat,
      skinMat,
    );

    // Pelvis + Waist Harness + Spreader Bar
    this.pelvis = new THREE.Group();
    this.pelvis.position.set(0, 0.86, 0);
    this.riderGroup.add(this.pelvis);

    const pelvisGeo = new THREE.CapsuleGeometry(0.115, 0.12, 6, 12);
    pelvisGeo.rotateZ(Math.PI * 0.5);
    this.disposableGeometries.push(pelvisGeo);
    const pelvisMesh = new THREE.Mesh(pelvisGeo, wetsuitMat);
    pelvisMesh.castShadow = true;
    this.pelvis.add(pelvisMesh);

    // Waist harness belt
    const harnessGeo = new THREE.CylinderGeometry(0.142, 0.138, 0.15, 14);
    this.disposableGeometries.push(harnessGeo);
    const harnessMesh = new THREE.Mesh(harnessGeo, harnessMat);
    harnessMesh.position.set(0, 0.06, 0);
    this.pelvis.add(harnessMesh);

    // Harness Core Yellow side trim
    const trimGeo = new THREE.TorusGeometry(0.141, 0.008, 6, 18);
    trimGeo.rotateX(Math.PI * 0.5);
    this.disposableGeometries.push(trimGeo);
    const trimMesh = new THREE.Mesh(trimGeo, yellowTrimMat);
    trimMesh.position.set(0, 0.06, 0);
    this.pelvis.add(trimMesh);

    // Metallic spreader bar & hook facing -Z (toeside/upwind toward kite)
    const spreaderGeo = new THREE.BoxGeometry(0.22, 0.045, 0.025);
    this.disposableGeometries.push(spreaderGeo);
    const spreader = new THREE.Mesh(spreaderGeo, steelMat);
    spreader.position.set(0, 0.06, -0.145);
    this.pelvis.add(spreader);

    const hookGeo = new THREE.TorusGeometry(0.028, 0.007, 6, 12, Math.PI * 1.25);
    this.disposableGeometries.push(hookGeo);
    const hook = new THREE.Mesh(hookGeo, steelMat);
    hook.position.set(0, 0.06, -0.175);
    hook.rotation.y = Math.PI * 0.5;
    this.pelvis.add(hook);

    // Hip socket anchors (attached to pelvis)
    this.leftHipAnchor = new THREE.Object3D();
    this.leftHipAnchor.position.set(-0.11, -0.02, 0);
    this.rightHipAnchor = new THREE.Object3D();
    this.rightHipAnchor.position.set(0.11, -0.02, 0);
    this.pelvis.add(this.leftHipAnchor, this.rightHipAnchor);

    // Torso + Impact Vest
    this.torso = new THREE.Group();
    this.torso.position.set(0, 0.12, 0);
    this.pelvis.add(this.torso);

    const chestGeo = new THREE.CapsuleGeometry(0.145, 0.28, 8, 14);
    this.disposableGeometries.push(chestGeo);
    const chestMesh = new THREE.Mesh(chestGeo, wetsuitMat);
    chestMesh.scale.set(1.18, 1.0, 0.82);
    chestMesh.position.set(0, 0.24, 0);
    chestMesh.castShadow = true;
    this.torso.add(chestMesh);

    // Segmented Impact Vest over chest
    const vestGeo = new THREE.BoxGeometry(0.31, 0.29, 0.22);
    this.disposableGeometries.push(vestGeo);
    const vestMesh = new THREE.Mesh(vestGeo, accentSlateMat);
    vestMesh.position.set(0, 0.26, 0);
    vestMesh.castShadow = true;
    this.torso.add(vestMesh);

    // Shoulder anchors on torso
    this.leftShoulderAnchor = new THREE.Object3D();
    this.leftShoulderAnchor.position.set(-0.20, 0.40, 0);
    this.rightShoulderAnchor = new THREE.Object3D();
    this.rightShoulderAnchor.position.set(0.20, 0.40, 0);
    this.torso.add(this.leftShoulderAnchor, this.rightShoulderAnchor);

    // Head + Sporty Watersports Helmet + Sunglasses Visor
    this.head = new THREE.Group();
    this.head.position.set(0, 0.48, 0);
    this.torso.add(this.head);

    const neckGeo = new THREE.CylinderGeometry(0.052, 0.06, 0.09, 10);
    this.disposableGeometries.push(neckGeo);
    const neckMesh = new THREE.Mesh(neckGeo, wetsuitMat);
    neckMesh.position.set(0, 0.03, 0);
    this.head.add(neckMesh);

    const headGeo = new THREE.SphereGeometry(0.102, 14, 12);
    this.disposableGeometries.push(headGeo);
    const headMesh = new THREE.Mesh(headGeo, skinMat);
    headMesh.position.set(0, 0.135, 0);
    headMesh.castShadow = true;
    this.head.add(headMesh);

    const helmetGeo = new THREE.SphereGeometry(
      0.114,
      14,
      12,
      0,
      Math.PI * 2,
      0,
      Math.PI * 0.64,
    );
    this.disposableGeometries.push(helmetGeo);
    const helmetMesh = new THREE.Mesh(helmetGeo, helmetMat);
    helmetMesh.position.set(0, 0.145, 0.006);
    helmetMesh.castShadow = true;
    this.head.add(helmetMesh);

    // Yellow racing stripe on helmet
    const stripeGeo = new THREE.BoxGeometry(0.026, 0.09, 0.21);
    this.disposableGeometries.push(stripeGeo);
    const stripeMesh = new THREE.Mesh(stripeGeo, yellowTrimMat);
    stripeMesh.position.set(0, 0.215, 0.005);
    this.head.add(stripeMesh);

    // Dark polarized shades facing -Z (toward kite & horizon)
    const shadesGeo = new THREE.BoxGeometry(0.145, 0.042, 0.04);
    this.disposableGeometries.push(shadesGeo);
    const shadesMesh = new THREE.Mesh(shadesGeo, visorMat);
    shadesMesh.position.set(0, 0.142, -0.092);
    this.head.add(shadesMesh);

    // Legs (built in riderGroup space, positioned/oriented via 2-bone IK)
    this.leftUpperLeg = this.createLimbSegment(UPPER_LEG_LEN, 0.072, 0.056, wetsuitMat);
    this.leftLowerLeg = this.createLimbSegment(LOWER_LEG_LEN, 0.054, 0.040, wetsuitMat, accentSlateMat);
    this.leftFoot = this.createFootSegment(wetsuitMat);

    this.rightUpperLeg = this.createLimbSegment(UPPER_LEG_LEN, 0.072, 0.056, wetsuitMat);
    this.rightLowerLeg = this.createLimbSegment(LOWER_LEG_LEN, 0.054, 0.040, wetsuitMat, accentSlateMat);
    this.rightFoot = this.createFootSegment(wetsuitMat);

    // Arms (built in riderGroup space, positioned/oriented via 2-bone IK)
    this.leftUpperArm = this.createLimbSegment(UPPER_ARM_LEN, 0.050, 0.042, wetsuitMat);
    this.leftLowerArm = this.createLimbSegment(LOWER_ARM_LEN, 0.040, 0.032, wetsuitMat);
    this.addHandCap(this.leftLowerArm, LOWER_ARM_LEN, skinMat);

    this.rightUpperArm = this.createLimbSegment(UPPER_ARM_LEN, 0.050, 0.042, wetsuitMat);
    this.rightLowerArm = this.createLimbSegment(LOWER_ARM_LEN, 0.040, 0.032, wetsuitMat);
    this.addHandCap(this.rightLowerArm, LOWER_ARM_LEN, skinMat);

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
    this.boardGroup.add(deckMesh);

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

      this.boardGroup.add(padGroup);
    }

    // Center grab handle
    const handleGeo = new THREE.TorusGeometry(0.085, 0.011, 6, 14, Math.PI);
    this.disposableGeometries.push(handleGeo);
    const handle = new THREE.Mesh(handleGeo, strapMat);
    handle.position.set(0, 0.014, 0.105);
    this.boardGroup.add(handle);

    // 4 sharp G10 fins underneath the twin-tip
    const finGeo = new THREE.BoxGeometry(0.10, 0.052, 0.008);
    this.disposableGeometries.push(finGeo);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const fin = new THREE.Mesh(finGeo, finMat);
        fin.position.set(sx * 0.52, -0.012, sz * 0.142);
        this.boardGroup.add(fin);
      }
    }
  }

  private createLimbSegment(
    length: number,
    topRadius: number,
    botRadius: number,
    mat: THREE.Material,
    kneePadMat?: THREE.Material,
  ): THREE.Group {
    const seg = new THREE.Group();
    const cylGeo = new THREE.CylinderGeometry(topRadius, botRadius, length, 10);
    cylGeo.translate(0, -length * 0.5, 0);
    this.disposableGeometries.push(cylGeo);
    const mesh = new THREE.Mesh(cylGeo, mat);
    mesh.castShadow = true;
    seg.add(mesh);

    // Smooth joint sphere at origin (hip/knee/shoulder/elbow)
    const jointGeo = new THREE.SphereGeometry(topRadius * 0.98, 10, 8);
    this.disposableGeometries.push(jointGeo);
    const joint = new THREE.Mesh(jointGeo, kneePadMat ?? mat);
    seg.add(joint);

    return seg;
  }

  private createFootSegment(mat: THREE.Material): THREE.Group {
    const foot = new THREE.Group();
    const geo = new THREE.BoxGeometry(0.095, 0.048, 0.23);
    geo.translate(0, 0.024, -0.04);
    this.disposableGeometries.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    foot.add(mesh);
    return foot;
  }

  private addHandCap(
    lowerArm: THREE.Group,
    length: number,
    mat: THREE.Material,
  ): void {
    const handGeo = new THREE.SphereGeometry(0.036, 8, 8);
    this.disposableGeometries.push(handGeo);
    const hand = new THREE.Mesh(handGeo, mat);
    hand.position.set(0, -length, 0);
    lowerArm.add(hand);
  }

  private orientLimb(
    limb: THREE.Group,
    start: THREE.Vector3,
    end: THREE.Vector3,
  ): void {
    limb.position.copy(start);
    this.tmpDir.subVectors(end, start);
    if (this.tmpDir.lengthSq() > 1e-6) {
      this.tmpDir.normalize();
      limb.quaternion.setFromUnitVectors(DOWN_AXIS, this.tmpDir);
    }
  }

  public update(
    board: BoardState,
    rider: RiderState,
    lines: LineSetState,
    time: number,
  ): void {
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

    // 2. Airborne spin/roll around COM pivot (or crash tumble)
    const isCrashing = rider.posture === 'crashing';
    if (isCrashing) {
      const tumble = time * 2.4;
      this.airSpinPivot.rotation.set(
        Math.sin(tumble) * 0.85,
        Math.cos(tumble * 0.7) * 0.9,
        Math.sin(tumble * 1.1) * 0.65,
      );
      this.boardGroup.position.set(0.35, -0.78, 0.28);
    } else if (board.isAirborne) {
      this.airSpinPivot.rotation.order = 'YXZ';
      this.airSpinPivot.rotation.set(
        rider.airRollRad,
        rider.airYawRad,
        rider.airPitchRad,
      );
      // Slight stylish board tuck toward rider during grabs
      const grabTuck = rider.grab !== 'none' ? 0.14 : 0;
      this.boardGroup.position.set(0, -0.72 + grabTuck, 0);
    } else {
      this.airSpinPivot.rotation.set(0, 0, 0);
      this.boardGroup.position.set(0, -0.72, 0);
    }

    // Update world matrix so we can convert world bar targets into boardGroup local space
    this.group.updateMatrixWorld(true);

    // 3. Pose pelvis, torso & head in boardGroup local space
    const grabActive = board.isAirborne && rider.grab !== 'none';
    const effectiveFlex = Math.min(
      1,
      rider.kneeFlex + (grabActive ? 0.36 : 0) + (isCrashing ? 0.45 : 0),
    );
    const pelvisHeight = 0.84 - effectiveFlex * 0.24;
    const leanZ = Math.sin(rider.leanAngleRad) * 0.42;

    this.pelvis.position.set(0, pelvisHeight, leanZ);
    this.pelvis.rotation.set(
      rider.leanAngleRad * 0.55 + (grabActive ? -0.25 : 0),
      rider.torsoTwistRad * 0.35,
      0,
    );

    // Upper torso twists toward kite & leans back cleanly against harness pull
    this.torso.rotation.set(
      rider.leanAngleRad * 0.35 + (grabActive ? -0.35 : 0),
      rider.torsoTwistRad * 0.65,
      0,
    );

    // Head stays level & looks slightly up toward kite/direction of travel
    this.head.rotation.set(
      -rider.leanAngleRad * 0.45 + 0.12,
      -rider.torsoTwistRad * 0.25,
      0,
    );

    // Refresh local transforms of pelvis/torso anchors
    this.boardGroup.updateMatrixWorld(true);

    // 4. Solve 2-Bone Leg IK (feet locked into twin-tip straps!)
    this.leftHipAnchor.getWorldPosition(this.tmpHipL);
    this.rightHipAnchor.getWorldPosition(this.tmpHipR);
    this.boardGroup.worldToLocal(this.tmpHipL);
    this.boardGroup.worldToLocal(this.tmpHipR);

    if (isCrashing) {
      this.tmpFootL.set(-0.42, 0.18 + Math.sin(time * 5) * 0.12, -0.18);
      this.tmpFootR.set(0.45, 0.22 + Math.cos(time * 4.5) * 0.12, 0.16);
    } else {
      this.tmpFootL.set(-FOOT_STANCE_HALF_X, 0.032, 0.01);
      this.tmpFootR.set(FOOT_STANCE_HALF_X, 0.032, 0.01);
    }

    // Knees bend forward/toeside (-Z) and slightly outward (±X)
    this.tmpPole.set(-0.35, 0.15, -1.0).normalize();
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
    this.orientLimb(this.leftUpperLeg, this.tmpHipL, this.tmpVecA);
    this.orientLimb(this.leftLowerLeg, this.tmpVecA, this.tmpFootL);
    this.leftFoot.position.copy(this.tmpFootL);
    this.leftFoot.rotation.set(0, 0.21, 0);

    this.tmpPole.set(0.35, 0.15, -1.0).normalize();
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
    this.orientLimb(this.rightUpperLeg, this.tmpHipR, this.tmpVecB);
    this.orientLimb(this.rightLowerLeg, this.tmpVecB, this.tmpFootR);
    this.rightFoot.position.copy(this.tmpFootR);
    this.rightFoot.rotation.set(0, -0.21, 0);

    // 5. Solve 2-Bone Arm IK toward Control Bar ends (or Board Grab target!)
    this.leftShoulderAnchor.getWorldPosition(this.tmpShoulderL);
    this.rightShoulderAnchor.getWorldPosition(this.tmpShoulderR);
    this.boardGroup.worldToLocal(this.tmpShoulderL);
    this.boardGroup.worldToLocal(this.tmpShoulderR);

    this.tmpBarLeft.set(lines.barLeft.x, lines.barLeft.y, lines.barLeft.z);
    this.tmpBarRight.set(lines.barRight.x, lines.barRight.y, lines.barRight.z);
    this.boardGroup.worldToLocal(this.tmpBarLeft);
    this.boardGroup.worldToLocal(this.tmpBarRight);

    // Match left/right shoulder to nearest bar grip to prevent crossed arms
    const distLL = this.tmpShoulderL.distanceToSquared(this.tmpBarLeft);
    const distLR = this.tmpShoulderL.distanceToSquared(this.tmpBarRight);
    if (distLL <= distLR) {
      this.tmpTargetLeft.copy(this.tmpBarLeft);
      this.tmpTargetRight.copy(this.tmpBarRight);
    } else {
      this.tmpTargetLeft.copy(this.tmpBarRight);
      this.tmpTargetRight.copy(this.tmpBarLeft);
    }

    if (isCrashing) {
      // Splayed ragdoll arms during wipeout
      this.tmpTargetLeft.copy(this.tmpShoulderL).add(
        this.tmpVecC.set(-0.42, 0.12 + Math.sin(time * 6) * 0.15, -0.25),
      );
      this.tmpTargetRight.copy(this.tmpShoulderR).add(
        this.tmpVecC.set(0.42, 0.08 + Math.cos(time * 5.5) * 0.15, -0.22),
      );
    } else if (grabActive) {
      // Keep one hand on bar, reach free hand down to grab the twin-tip!
      if (rider.grab === 'indy') {
        this.tmpTargetRight.set(0.02, 0.02, -0.20);
      } else if (rider.grab === 'tail') {
        this.tmpTargetLeft.set(-0.62, 0.04, -0.04);
      } else if (rider.grab === 'nose') {
        this.tmpTargetRight.set(0.62, 0.04, -0.04);
      }
    }

    // Left arm IK (elbow flares slightly out & down)
    this.tmpPole.set(-0.75, -0.6, 0.25).normalize();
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
    this.orientLimb(this.leftUpperArm, this.tmpShoulderL, this.tmpVecA);
    this.orientLimb(this.leftLowerArm, this.tmpVecA, this.tmpTargetLeft);

    // Right arm IK
    this.tmpPole.set(0.75, -0.6, 0.25).normalize();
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
    this.orientLimb(this.rightUpperArm, this.tmpShoulderR, this.tmpVecB);
    this.orientLimb(this.rightLowerArm, this.tmpVecB, this.tmpTargetRight);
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
