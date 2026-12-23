import * as THREE from 'three';
import type { KiteModelSpec, KiteState, LineSetState, Vec3 } from '../types';
import { CORE_XR_10M } from '../physics/kiteSpec';

const CANOPY_SPAN_SEGS = 44;
const CANOPY_CHORD_SEGS = 14;
const STRUT_S_POSITIONS = [-0.68, -0.34, 0, 0.34, 0.68] as const;
const MAX_ARCH_THETA = Math.PI * 0.44;
const LINE_VERTS = 10;
const BAR_WIDTH_M = 0.52;

interface CanopyPoint {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
}

/**
 * Evaluates a point on the Core XR 5-Strut Delta-Bow canopy in kite-local space:
 *   +X = kite.right (starboard wingtip)
 *   +Y = kite.up (top/extrados of canopy, radially outward from rider)
 *   +Z = kite.forward (leading edge / nose)
 */
function sampleCanopySurface(
  s: number,
  v: number,
  spec: KiteModelSpec,
): CanopyPoint {
  const halfSpan = spec.spanM * 0.5;
  const wingtipDrop = spec.spanM * 0.22 * 1.04;
  const absS = Math.abs(s);

  const theta = s * MAX_ARCH_THETA;
  const sinMax = Math.sin(MAX_ARCH_THETA);
  const cosMax = Math.cos(MAX_ARCH_THETA);

  const x = (halfSpan * Math.sin(theta)) / sinMax;
  const archNorm = (1 - Math.cos(theta)) / (1 - cosMax);
  const baseY = 0.06 * (1 - s * s) - wingtipDrop * archNorm;

  // Delta-bow swept leading edge & gently scalloped trailing edge
  const leZ = spec.chordM * (0.56 - 0.68 * Math.pow(absS, 1.62));
  const teZ = spec.chordM * (-0.47 + 0.04 * Math.cos(s * Math.PI * 0.5));
  const localChord = Math.max(0.35, leZ - teZ);

  // Reflexed LEI airfoil camber along chord parameter v in [0, 1]
  const camberProfile = Math.sin(Math.pow(v, 0.72) * Math.PI);
  const camberDepth = localChord * 0.145 * camberProfile * (1 - 0.32 * s * s);

  // Outward normal of the C-bow arch in the XY plane
  const nx = Math.sin(theta);
  const ny = Math.cos(theta);

  const z = leZ + (teZ - leZ) * v;
  return {
    x: x + nx * camberDepth,
    y: baseY + ny * camberDepth,
    z,
    nx,
    ny,
  };
}

/**
 * Builds a smooth tapered tube along an ordered sequence of 3D points.
 */
function createTaperedTubeGeometry(
  points: THREE.Vector3[],
  radii: number[],
  radialSegments = 10,
): THREE.BufferGeometry {
  const count = points.length;
  const ringVerts = radialSegments + 1;
  const positions = new Float32Array(count * ringVerts * 3);
  const normals = new Float32Array(count * ringVerts * 3);
  const uvs = new Float32Array(count * ringVerts * 2);
  const indices: number[] = [];

  const tangent = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const prevNormal = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < count; i++) {
    const p = points[i]!;
    const pPrev = points[Math.max(0, i - 1)]!;
    const pNext = points[Math.min(count - 1, i + 1)]!;
    tangent.subVectors(pNext, pPrev).normalize();

    if (i === 0) {
      const ref =
        Math.abs(tangent.y) < 0.9
          ? new THREE.Vector3(0, 1, 0)
          : new THREE.Vector3(0, 0, 1);
      binormal.crossVectors(tangent, ref).normalize();
      normal.crossVectors(binormal, tangent).normalize();
    } else {
      // Parallel transport frame to avoid twisting
      normal
        .copy(prevNormal)
        .addScaledVector(tangent, -prevNormal.dot(tangent));
      if (normal.lengthSq() < 1e-6) {
        normal.set(0, 1, 0);
      }
      normal.normalize();
      binormal.crossVectors(tangent, normal).normalize();
    }
    prevNormal.copy(normal);

    const r = radii[i] ?? 0.04;
    const uCoord = i / Math.max(1, count - 1);

    for (let j = 0; j <= radialSegments; j++) {
      const angle = (j / radialSegments) * Math.PI * 2;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      const dirX = normal.x * cosA + binormal.x * sinA;
      const dirY = normal.y * cosA + binormal.y * sinA;
      const dirZ = normal.z * cosA + binormal.z * sinA;

      const idx = i * ringVerts + j;
      positions[idx * 3] = p.x + dirX * r;
      positions[idx * 3 + 1] = p.y + dirY * r;
      positions[idx * 3 + 2] = p.z + dirZ * r;

      normals[idx * 3] = dirX;
      normals[idx * 3 + 1] = dirY;
      normals[idx * 3 + 2] = dirZ;

      uvs[idx * 2] = uCoord;
      uvs[idx * 2 + 1] = j / radialSegments;
    }
  }

  for (let i = 0; i < count - 1; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Generates a high-resolution procedural Core XR canopy texture:
 * crisp white CoreTex 2 ripstop + iconic Core Yellow (#FFD200) panels +
 * sharp black ExoTex technical stripes + fine ripstop grid.
 */
function createCoreCanopyTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const width = 1024;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Base crisp white CoreTex 2 canopy
  ctx.fillStyle = '#f4f6f9';
  ctx.fillRect(0, 0, width, height);

  // Subtle top-to-trailing-edge shading gradient
  const baseGrad = ctx.createLinearGradient(0, 0, 0, height);
  baseGrad.addColorStop(0, '#eef1f5');
  baseGrad.addColorStop(0.2, '#f9fafc');
  baseGrad.addColorStop(0.85, '#f2f4f8');
  baseGrad.addColorStop(1, '#dfe4ec');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, width, height);

  // Iconic Core Yellow (#FFD200) center power chevron panel
  ctx.fillStyle = '#FFD200';
  ctx.beginPath();
  ctx.moveTo(width * 0.37, 0);
  ctx.lineTo(width * 0.63, 0);
  ctx.lineTo(width * 0.58, height * 0.88);
  ctx.lineTo(width * 0.42, height * 0.88);
  ctx.closePath();
  ctx.fill();

  // Outer wingtip Core Yellow accent panels
  const drawWingtipYellow = (isRight: boolean) => {
    ctx.fillStyle = '#FFD200';
    ctx.beginPath();
    if (!isRight) {
      ctx.moveTo(0, height * 0.08);
      ctx.lineTo(width * 0.16, height * 0.04);
      ctx.lineTo(width * 0.11, height * 0.78);
      ctx.lineTo(0, height * 0.86);
    } else {
      ctx.moveTo(width, height * 0.08);
      ctx.lineTo(width * 0.84, height * 0.04);
      ctx.lineTo(width * 0.89, height * 0.78);
      ctx.lineTo(width, height * 0.86);
    }
    ctx.closePath();
    ctx.fill();
  };
  drawWingtipYellow(false);
  drawWingtipYellow(true);

  // Sharp ExoTex black technical diagonal racing stripes
  ctx.fillStyle = '#181b20';
  const drawStripe = (x1: number, x2: number, x3: number, x4: number) => {
    ctx.beginPath();
    ctx.moveTo(width * x1, 0);
    ctx.lineTo(width * x2, 0);
    ctx.lineTo(width * x3, height);
    ctx.lineTo(width * x4, height);
    ctx.closePath();
    ctx.fill();
  };
  // Framing stripes around center yellow panel
  drawStripe(0.352, 0.374, 0.422, 0.402);
  drawStripe(0.626, 0.648, 0.598, 0.578);
  // Mid-canopy dynamic slash stripes
  drawStripe(0.18, 0.215, 0.255, 0.228);
  drawStripe(0.785, 0.82, 0.772, 0.745);

  // Dark ExoTex leading-edge & trailing-edge reinforcement bands
  ctx.fillStyle = '#181b20';
  ctx.fillRect(0, 0, width, height * 0.055);
  ctx.fillRect(0, height * 0.89, width, height * 0.11);

  // Thin Core Yellow pinstripe along trailing edge reinforcement
  ctx.fillStyle = '#FFD200';
  ctx.fillRect(0, height * 0.875, width, height * 0.018);

  // Bold "CORE" geometric brand mark in center panel (readable from below & above)
  ctx.save();
  ctx.fillStyle = '#171a1f';
  ctx.font = '900 76px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('CORE', width * 0.5, height * 0.44);
  ctx.font = '700 26px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = '#242933';
  ctx.fillText('XR · 10M', width * 0.5, height * 0.62);
  ctx.restore();

  // Strut seam stitching lines
  ctx.strokeStyle = 'rgba(24, 27, 32, 0.45)';
  ctx.lineWidth = 3;
  for (const sPos of STRUT_S_POSITIONS) {
    const x = ((sPos + 1) * 0.5) * width;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  // Fine CoreTex 2 ripstop grid pattern
  ctx.strokeStyle = 'rgba(30, 38, 48, 0.065)';
  ctx.lineWidth = 1;
  const gridStep = 12;
  for (let x = 0; x < width; x += gridStep) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 0; y < height; y += gridStep) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createDynamicLine(
  vertexCount: number,
  color: number,
  opacity: number,
): { line: THREE.Line; positions: Float32Array; geometry: THREE.BufferGeometry } {
  const positions = new Float32Array(vertexCount * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.LineBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
  });
  const line = new THREE.Line(geometry, material);
  line.frustumCulled = false;
  return { line, positions, geometry };
}

export class KiteMesh {
  public readonly group: THREE.Group;
  private readonly kiteGroup: THREE.Group;
  private readonly barGroup: THREE.Group;

  private readonly canopyGeo: THREE.BufferGeometry;
  private readonly canopyBasePos: Float32Array;
  private readonly canopyNormalsXY: Float32Array;
  private readonly canopyBillowWeights: Float32Array;
  private readonly canopyFlutterWeights: Float32Array;
  private readonly canopyMaterial: THREE.MeshPhysicalMaterial;
  private readonly canopyTexture: THREE.CanvasTexture | null;

  private readonly frontLeftLine: {
    line: THREE.Line;
    positions: Float32Array;
    geometry: THREE.BufferGeometry;
  };
  private readonly frontRightLine: {
    line: THREE.Line;
    positions: Float32Array;
    geometry: THREE.BufferGeometry;
  };
  private readonly rearLeftLine: {
    line: THREE.Line;
    positions: Float32Array;
    geometry: THREE.BufferGeometry;
  };
  private readonly rearRightLine: {
    line: THREE.Line;
    positions: Float32Array;
    geometry: THREE.BufferGeometry;
  };
  private readonly depowerLine: {
    line: THREE.Line;
    positions: Float32Array;
    geometry: THREE.BufferGeometry;
  };

  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];

  // Scratch math objects to avoid per-frame allocations
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpBarX = new THREE.Vector3();
  private readonly tmpBarY = new THREE.Vector3();
  private readonly tmpBarZ = new THREE.Vector3();

  constructor(spec: KiteModelSpec = CORE_XR_10M) {
    this.group = new THREE.Group();
    this.group.name = 'KiteSystem';

    this.kiteGroup = new THREE.Group();
    this.kiteGroup.name = 'CoreXRKite';
    this.group.add(this.kiteGroup);

    // 1. Cambered Ripstop Canopy Mesh
    this.canopyTexture = createCoreCanopyTexture();
    const {
      geometry,
      basePositions,
      normalsXY,
      billowWeights,
      flutterWeights,
    } = this.buildCanopyGeometry(spec);
    this.canopyGeo = geometry;
    this.canopyBasePos = basePositions;
    this.canopyNormalsXY = normalsXY;
    this.canopyBillowWeights = billowWeights;
    this.canopyFlutterWeights = flutterWeights;
    this.disposableGeometries.push(geometry);

    this.canopyMaterial = new THREE.MeshPhysicalMaterial({
      map: this.canopyTexture,
      color: 0xffffff,
      roughness: 0.38,
      metalness: 0.02,
      clearcoat: 0.14,
      clearcoatRoughness: 0.45,
      emissive: new THREE.Color('#fff5d6'),
      emissiveIntensity: 0.07,
      side: THREE.DoubleSide,
    });
    this.disposableMaterials.push(this.canopyMaterial);

    const canopyMesh = new THREE.Mesh(this.canopyGeo, this.canopyMaterial);
    canopyMesh.castShadow = true;
    canopyMesh.receiveShadow = true;
    this.kiteGroup.add(canopyMesh);

    // 2. ExoTex Dark-Graphite Dacron Inflatable Leading Edge + 5 Struts
    const dacronMat = new THREE.MeshPhysicalMaterial({
      color: 0x1b1e23,
      roughness: 0.34,
      metalness: 0.08,
      clearcoat: 0.22,
      clearcoatRoughness: 0.35,
    });
    this.disposableMaterials.push(dacronMat);

    const accentYellowMat = new THREE.MeshStandardMaterial({
      color: 0xffd200,
      roughness: 0.4,
      metalness: 0.05,
    });
    this.disposableMaterials.push(accentYellowMat);

    this.buildLeadingEdge(spec, dacronMat);
    this.buildStruts(spec, dacronMat, accentYellowMat);

    // 3. 6-Point Front Bridle
    this.buildFrontBridle(spec);

    // 4. 4 Flying Lines + High-Y Center Depower Line (world space)
    this.frontLeftLine = createDynamicLine(LINE_VERTS, 0xdce4ee, 0.72);
    this.frontRightLine = createDynamicLine(LINE_VERTS, 0xdce4ee, 0.72);
    this.rearLeftLine = createDynamicLine(LINE_VERTS, 0xcfd8e3, 0.65);
    this.rearRightLine = createDynamicLine(LINE_VERTS, 0xcfd8e3, 0.65);
    this.depowerLine = createDynamicLine(2, 0x262b33, 0.9);

    for (const entry of [
      this.frontLeftLine,
      this.frontRightLine,
      this.rearLeftLine,
      this.rearRightLine,
      this.depowerLine,
    ]) {
      this.group.add(entry.line);
      this.disposableGeometries.push(entry.geometry);
      this.disposableMaterials.push(entry.line.material as THREE.Material);
    }

    // 5. Core Sensor Control Bar (world space)
    this.barGroup = this.buildControlBar();
    this.group.add(this.barGroup);
  }

  private buildCanopyGeometry(spec: KiteModelSpec): {
    geometry: THREE.BufferGeometry;
    basePositions: Float32Array;
    normalsXY: Float32Array;
    billowWeights: Float32Array;
    flutterWeights: Float32Array;
  } {
    const cols = CANOPY_SPAN_SEGS + 1;
    const rows = CANOPY_CHORD_SEGS + 1;
    const vertCount = cols * rows;

    const positions = new Float32Array(vertCount * 3);
    const basePositions = new Float32Array(vertCount * 3);
    const normalsXY = new Float32Array(vertCount * 2);
    const billowWeights = new Float32Array(vertCount);
    const flutterWeights = new Float32Array(vertCount);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    for (let iv = 0; iv <= CANOPY_CHORD_SEGS; iv++) {
      const v = iv / CANOPY_CHORD_SEGS;
      for (let is = 0; is <= CANOPY_SPAN_SEGS; is++) {
        const u = is / CANOPY_SPAN_SEGS;
        const s = u * 2 - 1;
        const pt = sampleCanopySurface(s, v, spec);

        const idx = iv * cols + is;
        positions[idx * 3] = pt.x;
        positions[idx * 3 + 1] = pt.y;
        positions[idx * 3 + 2] = pt.z;

        basePositions[idx * 3] = pt.x;
        basePositions[idx * 3 + 1] = pt.y;
        basePositions[idx * 3 + 2] = pt.z;

        normalsXY[idx * 2] = pt.nx;
        normalsXY[idx * 2 + 1] = pt.ny;

        uvs[idx * 2] = u;
        uvs[idx * 2 + 1] = 1 - v;

        // Distance to nearest inflatable strut so canopy stays pinned to struts & LE
        let minStrutDist = 1;
        for (const strutS of STRUT_S_POSITIONS) {
          const d = Math.abs(s - strutS);
          if (d < minStrutDist) minStrutDist = d;
        }
        const betweenStruts = Math.min(1, minStrutDist / 0.16);
        const chordEnvelope = Math.sin(v * Math.PI);
        billowWeights[idx] = betweenStruts * chordEnvelope * (1 - 0.35 * s * s);
        flutterWeights[idx] = betweenStruts * v * v;
      }
    }

    for (let iv = 0; iv < CANOPY_CHORD_SEGS; iv++) {
      for (let is = 0; is < CANOPY_SPAN_SEGS; is++) {
        const a = iv * cols + is;
        const b = a + 1;
        const c = (iv + 1) * cols + is;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    return {
      geometry,
      basePositions,
      normalsXY,
      billowWeights,
      flutterWeights,
    };
  }

  private buildLeadingEdge(spec: KiteModelSpec, mat: THREE.Material): void {
    const segs = 36;
    const points: THREE.Vector3[] = [];
    const radii: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const s = (i / segs) * 2 - 1;
      const pt = sampleCanopySurface(s, 0, spec);
      // Center LE tube slightly beneath the leading-edge seam
      points.push(
        new THREE.Vector3(pt.x - pt.nx * 0.025, pt.y - pt.ny * 0.025, pt.z + 0.03),
      );
      const taper = 1 - 0.56 * Math.pow(Math.abs(s), 1.4);
      radii.push(0.095 * taper);
    }

    const leGeo = createTaperedTubeGeometry(points, radii, 12);
    this.disposableGeometries.push(leGeo);
    const leMesh = new THREE.Mesh(leGeo, mat);
    leMesh.castShadow = true;
    this.kiteGroup.add(leMesh);

    // Smooth rounded wingtip end-caps
    const capGeo = new THREE.SphereGeometry(0.042, 10, 8);
    this.disposableGeometries.push(capGeo);
    const leftTip = new THREE.Mesh(capGeo, mat);
    leftTip.position.copy(points[0]!);
    const rightTip = new THREE.Mesh(capGeo, mat);
    rightTip.position.copy(points[points.length - 1]!);
    this.kiteGroup.add(leftTip, rightTip);
  }

  private buildStruts(
    spec: KiteModelSpec,
    dacronMat: THREE.Material,
    accentMat: THREE.Material,
  ): void {
    const chordSteps = 12;

    for (const sPos of STRUT_S_POSITIONS) {
      const points: THREE.Vector3[] = [];
      const radii: number[] = [];
      const outerScale = 1 - 0.24 * Math.abs(sPos);

      for (let i = 0; i <= chordSteps; i++) {
        const v = 0.02 + (i / chordSteps) * 0.94;
        const pt = sampleCanopySurface(sPos, v, spec);
        const r = (0.056 * (1 - 0.74 * v) + 0.008) * outerScale;
        // Struts sit cleanly on the underside of the canopy
        points.push(
          new THREE.Vector3(pt.x - pt.nx * (r * 0.85), pt.y - pt.ny * (r * 0.85), pt.z),
        );
        radii.push(r);
      }

      const strutGeo = createTaperedTubeGeometry(points, radii, 9);
      this.disposableGeometries.push(strutGeo);
      const strutMesh = new THREE.Mesh(strutGeo, dacronMat);
      strutMesh.castShadow = true;
      this.kiteGroup.add(strutMesh);

      // Subtle Core Yellow Speed-Pump collar near LE junction
      const collarGeo = new THREE.SphereGeometry(radii[0]! * 1.12, 8, 6);
      this.disposableGeometries.push(collarGeo);
      const collar = new THREE.Mesh(collarGeo, accentMat);
      collar.position.copy(points[0]!);
      this.kiteGroup.add(collar);
    }
  }

  private buildFrontBridle(spec: KiteModelSpec): void {
    const halfSpan = spec.spanM * 0.5;
    const frontBridleArchDrop = spec.spanM * 0.14;
    const bridleZ = spec.chordM * 0.38;

    const leftTow = new THREE.Vector3(
      -halfSpan * 0.55,
      -frontBridleArchDrop,
      bridleZ,
    );
    const rightTow = new THREE.Vector3(
      halfSpan * 0.55,
      -frontBridleArchDrop,
      bridleZ,
    );

    const verts: number[] = [];
    const pushSeg = (a: THREE.Vector3, b: THREE.Vector3) => {
      verts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    };

    const attachS = [0.2, 0.5, 0.78];
    const leftPts: THREE.Vector3[] = [];
    const rightPts: THREE.Vector3[] = [];

    for (const sAbs of attachS) {
      const lp = sampleCanopySurface(-sAbs, 0.01, spec);
      const rp = sampleCanopySurface(sAbs, 0.01, spec);
      const lv = new THREE.Vector3(lp.x, lp.y - 0.04, lp.z);
      const rv = new THREE.Vector3(rp.x, rp.y - 0.04, rp.z);
      leftPts.push(lv);
      rightPts.push(rv);
      pushSeg(lv, leftTow);
      pushSeg(rv, rightTow);
    }

    // Subtle intermediate pulley cascade lines
    const leftMid = leftPts[0]!.clone().lerp(leftTow, 0.52);
    const rightMid = rightPts[0]!.clone().lerp(rightTow, 0.52);
    pushSeg(leftPts[1]!, leftMid);
    pushSeg(rightPts[1]!, rightMid);

    const bridleGeo = new THREE.BufferGeometry();
    bridleGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(verts, 3),
    );
    const bridleMat = new THREE.LineBasicMaterial({
      color: 0x20252d,
      transparent: true,
      opacity: 0.85,
    });

    this.disposableGeometries.push(bridleGeo);
    this.disposableMaterials.push(bridleMat);
    const bridleLines = new THREE.LineSegments(bridleGeo, bridleMat);
    this.kiteGroup.add(bridleLines);
  }

  private buildControlBar(): THREE.Group {
    const bar = new THREE.Group();
    bar.name = 'CoreSensorBar';

    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x1b1f26,
      roughness: 0.48,
      metalness: 0.25,
    });
    const redMat = new THREE.MeshStandardMaterial({
      color: 0xe53935,
      roughness: 0.45,
      metalness: 0.05,
    });
    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xffd200,
      roughness: 0.4,
      metalness: 0.05,
    });
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0xcfd6df,
      roughness: 0.25,
      metalness: 0.85,
    });
    this.disposableMaterials.push(carbonMat, redMat, yellowMat, metalMat);

    // Main carbon bar grip along local X (-halfBar to +halfBar)
    const shaftGeo = new THREE.CylinderGeometry(0.014, 0.014, BAR_WIDTH_M, 12);
    shaftGeo.rotateZ(Math.PI * 0.5);
    this.disposableGeometries.push(shaftGeo);
    const shaft = new THREE.Mesh(shaftGeo, carbonMat);
    bar.add(shaft);

    // Left (Red) & Right (Yellow/Black) bar ends + floats extending toward kite (+Y)
    const floatGeo = new THREE.CylinderGeometry(0.016, 0.02, 0.14, 10);
    this.disposableGeometries.push(floatGeo);

    const leftFloat = new THREE.Mesh(floatGeo, redMat);
    leftFloat.position.set(-BAR_WIDTH_M * 0.5, 0.075, 0);
    bar.add(leftFloat);

    const rightFloat = new THREE.Mesh(floatGeo, yellowMat);
    rightFloat.position.set(BAR_WIDTH_M * 0.5, 0.075, 0);
    bar.add(rightFloat);

    // Left red & right yellow grip wraps
    const gripGeo = new THREE.CylinderGeometry(0.0155, 0.0155, 0.16, 10);
    gripGeo.rotateZ(Math.PI * 0.5);
    this.disposableGeometries.push(gripGeo);

    const leftGrip = new THREE.Mesh(gripGeo, redMat);
    leftGrip.position.set(-0.14, 0, 0);
    const rightGrip = new THREE.Mesh(gripGeo, carbonMat);
    rightGrip.position.set(0.14, 0, 0);
    bar.add(leftGrip, rightGrip);

    // Center aluminum eyelet
    const eyeletGeo = new THREE.TorusGeometry(0.022, 0.006, 8, 16);
    this.disposableGeometries.push(eyeletGeo);
    const eyelet = new THREE.Mesh(eyeletGeo, metalMat);
    bar.add(eyelet);

    // Quick-release safety cuff & chicken loop extending toward rider (-Y)
    const qrGeo = new THREE.CylinderGeometry(0.02, 0.018, 0.075, 10);
    this.disposableGeometries.push(qrGeo);
    const qrCuff = new THREE.Mesh(qrGeo, yellowMat);
    qrCuff.position.set(0, -0.06, 0);
    bar.add(qrCuff);

    const chickenLoopGeo = new THREE.TorusGeometry(0.045, 0.008, 8, 18);
    this.disposableGeometries.push(chickenLoopGeo);
    const chickenLoop = new THREE.Mesh(chickenLoopGeo, carbonMat);
    chickenLoop.position.set(0, -0.14, 0);
    bar.add(chickenLoop);

    return bar;
  }

  private updateLineBuffer(
    target: { positions: Float32Array; geometry: THREE.BufferGeometry },
    pts: Vec3[],
  ): void {
    const count = Math.min(pts.length, target.positions.length / 3);
    for (let i = 0; i < count; i++) {
      const p = pts[i]!;
      target.positions[i * 3] = p.x;
      target.positions[i * 3 + 1] = p.y;
      target.positions[i * 3 + 2] = p.z;
    }
    const attr = target.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
  }

  public update(kite: KiteState, lines: LineSetState, time: number): void {
    // 1. Transform kite body to world-space orthonormal basis (right, up, forward)
    this.kiteGroup.position.set(
      kite.position.x,
      kite.position.y,
      kite.position.z,
    );
    this.tmpRight.set(kite.right.x, kite.right.y, kite.right.z).normalize();
    this.tmpUp.set(kite.up.x, kite.up.y, kite.up.z).normalize();
    this.tmpForward
      .set(kite.forward.x, kite.forward.y, kite.forward.z)
      .normalize();

    this.tmpMat4.makeBasis(this.tmpRight, this.tmpUp, this.tmpForward);
    this.kiteGroup.quaternion.setFromRotationMatrix(this.tmpMat4);

    // 2. Dynamic canopy billowing & subtle trailing-edge flutter
    const posAttr = this.canopyGeo.getAttribute(
      'position',
    ) as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const billowAmp = 0.085 * kite.canopyBillow;
    const flutterAmp = (0.022 * (1 - 0.65 * kite.powerFactor)) + 0.006;

    const vertCount = this.canopyBillowWeights.length;
    for (let i = 0; i < vertCount; i++) {
      const bw = this.canopyBillowWeights[i]!;
      const fw = this.canopyFlutterWeights[i]!;
      const bx = this.canopyBasePos[i * 3]!;
      const by = this.canopyBasePos[i * 3 + 1]!;
      const bz = this.canopyBasePos[i * 3 + 2]!;

      const flutter =
        fw > 0.001
          ? Math.sin(time * 22 + bx * 4.5) * flutterAmp * fw
          : 0;
      const disp = billowAmp * bw + flutter;

      posArr[i * 3] = bx + this.canopyNormalsXY[i * 2]! * disp;
      posArr[i * 3 + 1] = by + this.canopyNormalsXY[i * 2 + 1]! * disp;
      posArr[i * 3 + 2] = bz;
    }
    posAttr.needsUpdate = true;

    // Slight sunlit backlight warmth boost when powered
    this.canopyMaterial.emissiveIntensity = 0.06 + 0.05 * kite.powerFactor;

    // 3. Update 4 flying lines & high-Y center depower line
    this.updateLineBuffer(this.frontLeftLine, lines.frontLeft);
    this.updateLineBuffer(this.frontRightLine, lines.frontRight);
    this.updateLineBuffer(this.rearLeftLine, lines.rearLeft);
    this.updateLineBuffer(this.rearRightLine, lines.rearRight);

    const dp = this.depowerLine.positions;
    dp[0] = lines.barCenter.x;
    dp[1] = lines.barCenter.y;
    dp[2] = lines.barCenter.z;
    dp[3] = lines.ySplit.x;
    dp[4] = lines.ySplit.y;
    dp[5] = lines.ySplit.z;
    (
      this.depowerLine.geometry.getAttribute('position') as THREE.BufferAttribute
    ).needsUpdate = true;

    // 4. Position & orient Control Bar
    this.barGroup.position.set(
      lines.barCenter.x,
      lines.barCenter.y,
      lines.barCenter.z,
    );
    this.tmpBarX.set(
      lines.barRight.x - lines.barLeft.x,
      lines.barRight.y - lines.barLeft.y,
      lines.barRight.z - lines.barLeft.z,
    );
    if (this.tmpBarX.lengthSq() > 1e-6) {
      this.tmpBarX.normalize();
    } else {
      this.tmpBarX.set(1, 0, 0);
    }

    this.tmpBarY.set(
      lines.ySplit.x - lines.barCenter.x,
      lines.ySplit.y - lines.barCenter.y,
      lines.ySplit.z - lines.barCenter.z,
    );
    if (this.tmpBarY.lengthSq() > 1e-6) {
      this.tmpBarY.normalize();
    } else {
      this.tmpBarY.set(0, 1, 0);
    }

    this.tmpBarZ.crossVectors(this.tmpBarX, this.tmpBarY);
    if (this.tmpBarZ.lengthSq() > 1e-6) {
      this.tmpBarZ.normalize();
      this.tmpBarY.crossVectors(this.tmpBarZ, this.tmpBarX).normalize();
      this.tmpMat4.makeBasis(this.tmpBarX, this.tmpBarY, this.tmpBarZ);
      this.barGroup.quaternion.setFromRotationMatrix(this.tmpMat4);
    }
  }

  public dispose(): void {
    for (const geo of this.disposableGeometries) {
      geo.dispose();
    }
    for (const mat of this.disposableMaterials) {
      mat.dispose();
    }
    this.canopyTexture?.dispose();
  }
}
