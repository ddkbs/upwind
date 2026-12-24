import * as THREE from 'three';
import type { KiteModelSpec, KiteState, KiteThemeId, LineSetState, Vec3 } from '../types';
import { CORE_XR_10M } from '../physics/kiteSpec';
import { DEFAULT_KITE_THEME, KITE_THEMES, type KiteTheme } from './KiteThemes';

const CANOPY_SPAN_SEGS = 60;
const CANOPY_CHORD_SEGS = 16;
const STRUT_S_POSITIONS = [-0.68, -0.34, 0, 0.34, 0.68] as const;
const SCALLOP_STATIONS = [-1, -0.68, -0.34, 0, 0.34, 0.68, 1] as const;
const LE_SEAM_S_POSITIONS = [
  -0.85, -0.68, -0.51, -0.34, -0.17, 0, 0.17, 0.34, 0.51, 0.68, 0.85,
] as const;
const MAX_ARCH_THETA = Math.PI * 0.44;
const LINE_VERTS = 10;
const Y_SPLIT_HEIGHT_M = 1.8;
const BAR_WIDTH_M = 0.52;

interface CanopyPoint {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
}

/**
 * Computes normalized trailing-edge scallop indentation in [0, 1] between struts.
 * Zero at each strut and wingtip corner, peaking smoothly midway between bays.
 */
function computeTrailingEdgeScallop(s: number): number {
  const clamped = Math.max(-1, Math.min(1, s));
  for (let i = 0; i < SCALLOP_STATIONS.length - 1; i++) {
    const s0 = SCALLOP_STATIONS[i]!;
    const s1 = SCALLOP_STATIONS[i + 1]!;
    if (clamped >= s0 && clamped <= s1) {
      const t = (clamped - s0) / Math.max(1e-5, s1 - s0);
      // Slightly gentler scallop on the outermost wingtip bays
      const isOuterBay = i === 0 || i === SCALLOP_STATIONS.length - 2;
      const bayScale = isOuterBay ? 0.72 : 1.0;
      return Math.sin(t * Math.PI) * bayScale;
    }
  }
  return 0;
}

/**
 * Evaluates a point on the 5-Strut Delta-Bow LEI canopy in kite-local space:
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

  // Delta-bow swept leading edge & scalloped trailing edge between the 5 struts
  const leZ = spec.chordM * (0.56 - 0.68 * Math.pow(absS, 1.62));
  const scallopWave = computeTrailingEdgeScallop(s);
  const teZ =
    spec.chordM *
    (-0.47 + 0.04 * Math.cos(s * Math.PI * 0.5) + 0.065 * scallopWave);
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
 * Generates a high-resolution 1024x512 procedural ripstop canopy texture
 * for the selected theme: fine ripstop crosshatch micro-grid, double-stitched
 * curved panel seams, Dacron reinforcement bands, geometric chevrons, and
 * crisp minimal technical typography.
 */
function createCanopyTexture(theme: KiteTheme): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const width = 1024;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // 1. Base canopy ripstop with subtle LE-to-TE depth gradient
  const baseGrad = ctx.createLinearGradient(0, 0, 0, height);
  baseGrad.addColorStop(0, theme.canopyBaseTop);
  baseGrad.addColorStop(0.24, theme.canopyBase);
  baseGrad.addColorStop(0.84, theme.canopyBase);
  baseGrad.addColorStop(1, theme.canopyBaseBottom);
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, width, height);

  // 2. Center power panel (secondary fabric cut)
  ctx.fillStyle = theme.canopySecondary;
  ctx.beginPath();
  ctx.moveTo(width * 0.355, 0);
  ctx.lineTo(width * 0.645, 0);
  ctx.lineTo(width * 0.59, height * 0.9);
  ctx.lineTo(width * 0.41, height * 0.9);
  ctx.closePath();
  ctx.fill();

  // 3. Outer wingtip secondary panels
  const drawWingtipPanel = (isRight: boolean) => {
    ctx.fillStyle = theme.canopySecondary;
    ctx.beginPath();
    if (!isRight) {
      ctx.moveTo(0, height * 0.06);
      ctx.lineTo(width * 0.165, height * 0.04);
      ctx.lineTo(width * 0.12, height * 0.84);
      ctx.lineTo(0, height * 0.9);
    } else {
      ctx.moveTo(width, height * 0.06);
      ctx.lineTo(width * 0.835, height * 0.04);
      ctx.lineTo(width * 0.88, height * 0.84);
      ctx.lineTo(width, height * 0.9);
    }
    ctx.closePath();
    ctx.fill();
  };
  drawWingtipPanel(false);
  drawWingtipPanel(true);

  // 4. Subtle geometric chevrons & swept mid-canopy slashes
  ctx.fillStyle = theme.canopyChevron;
  const drawQuad = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    x4: number,
    y4: number,
  ) => {
    ctx.beginPath();
    ctx.moveTo(width * x1, height * y1);
    ctx.lineTo(width * x2, height * y2);
    ctx.lineTo(width * x3, height * y3);
    ctx.lineTo(width * x4, height * y4);
    ctx.closePath();
    ctx.fill();
  };

  // Center framing slashes
  drawQuad(0.338, 0.04, 0.358, 0.04, 0.412, 0.9, 0.394, 0.9);
  drawQuad(0.642, 0.04, 0.662, 0.04, 0.606, 0.9, 0.588, 0.9);

  // Mid-canopy dynamic aerodynamic chevrons (left & right)
  drawQuad(0.185, 0.14, 0.222, 0.14, 0.278, 0.54, 0.244, 0.54);
  drawQuad(0.244, 0.54, 0.278, 0.54, 0.228, 0.88, 0.194, 0.88);
  drawQuad(0.778, 0.14, 0.815, 0.14, 0.756, 0.54, 0.722, 0.54);
  drawQuad(0.722, 0.54, 0.756, 0.54, 0.806, 0.88, 0.772, 0.88);

  // Subtle center apex chevron above typography
  ctx.beginPath();
  ctx.moveTo(width * 0.5, height * 0.13);
  ctx.lineTo(width * 0.565, height * 0.245);
  ctx.lineTo(width * 0.545, height * 0.245);
  ctx.lineTo(width * 0.5, height * 0.165);
  ctx.lineTo(width * 0.455, height * 0.245);
  ctx.lineTo(width * 0.435, height * 0.245);
  ctx.closePath();
  ctx.fill();

  // Wingtip chevron accent bars
  drawQuad(0.055, 0.26, 0.082, 0.26, 0.115, 0.52, 0.088, 0.52);
  drawQuad(0.918, 0.26, 0.945, 0.26, 0.912, 0.52, 0.885, 0.52);

  // 5. Dacron leading-edge & scalloped trailing-edge reinforcement bands
  ctx.fillStyle = theme.canopyReinforcement;
  ctx.fillRect(0, 0, width, height * 0.058);

  // Trailing-edge Dacron band with subtle contour echoing the scalloped bays
  ctx.beginPath();
  ctx.moveTo(0, height);
  ctx.lineTo(0, height * 0.885);
  for (let i = 0; i <= 64; i++) {
    const u = i / 64;
    const s = u * 2 - 1;
    const scallop = computeTrailingEdgeScallop(s);
    const y = height * (0.885 - 0.018 * scallop);
    ctx.lineTo(u * width, y);
  }
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();

  // Crisp trailing-edge pinstripe along the Dacron seam
  ctx.strokeStyle = theme.canopyPinstripe;
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let i = 0; i <= 64; i++) {
    const u = i / 64;
    const s = u * 2 - 1;
    const scallop = computeTrailingEdgeScallop(s);
    const y = height * (0.878 - 0.018 * scallop);
    if (i === 0) ctx.moveTo(u * width, y);
    else ctx.lineTo(u * width, y);
  }
  ctx.stroke();

  // 6. Double-stitched curved panel seams (spanwise & strutwise)
  const drawDoubleStitchCurve = (
    drawPath: (offsetY: number) => void,
    lineWidth = 1.5,
  ) => {
    ctx.save();
    ctx.strokeStyle = theme.canopySeamColor;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash([]);
    ctx.beginPath();
    drawPath(0);
    ctx.stroke();

    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    drawPath(3);
    ctx.stroke();
    ctx.restore();
  };

  // Three curved spanwise canopy panel seams
  for (const frac of [0.28, 0.56, 0.78]) {
    drawDoubleStitchCurve((dy) => {
      ctx.moveTo(0, height * (frac + 0.04) + dy);
      ctx.quadraticCurveTo(
        width * 0.5,
        height * (frac - 0.035) + dy,
        width,
        height * (frac + 0.04) + dy,
      );
    });
  }

  // Double-stitched strut seam lines
  for (const sPos of STRUT_S_POSITIONS) {
    const x = (sPos + 1) * 0.5 * width;
    ctx.save();
    ctx.strokeStyle = theme.canopySeamColor;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();

    ctx.lineWidth = 1;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(x - 3.5, height * 0.06);
    ctx.lineTo(x - 3.5, height * 0.88);
    ctx.moveTo(x + 3.5, height * 0.06);
    ctx.lineTo(x + 3.5, height * 0.88);
    ctx.stroke();
    ctx.restore();
  }

  // 7. Fine ripstop crosshatch micro-grid (two scales for authentic woven feel)
  ctx.strokeStyle = theme.canopyRipstopFineColor;
  ctx.lineWidth = 0.75;
  const microStep = 8;
  ctx.beginPath();
  for (let x = 0; x < width; x += microStep) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = 0; y < height; y += microStep) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();

  ctx.strokeStyle = theme.canopyRipstopColor;
  ctx.lineWidth = 1;
  const macroStep = 24;
  ctx.beginPath();
  for (let x = 0; x < width; x += macroStep) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = 0; y < height; y += macroStep) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();

  // Subtle diagonal carbon-weave twill texture on Stealth Black canopy
  if (theme.id === 'stealth-black') {
    ctx.save();
    ctx.strokeStyle = 'rgba(205, 218, 240, 0.045)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let d = -height; d < width + height; d += 12) {
      ctx.moveTo(d, 0);
      ctx.lineTo(d + height, height);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let d = -height; d < width + height; d += 24) {
      ctx.moveTo(d + height, 0);
      ctx.lineTo(d, height);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 8. Minimal technical typography (crisp, low-key contrast)
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = theme.canopyMarkColor;
  ctx.font =
    '700 34px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif';
  ctx.fillText(theme.badgeTitle, width * 0.5, height * 0.45);

  ctx.fillStyle = theme.canopySubMarkColor;
  ctx.font =
    '600 17px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif';
  ctx.fillText(theme.badgeSubtitle, width * 0.5, height * 0.555);

  // Subtle wingtip size markings
  ctx.font =
    '600 15px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif';
  ctx.fillText('10.0M', width * 0.085, height * 0.72);
  ctx.fillText('10.0M', width * 0.915, height * 0.72);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a tileable 128x128 ripstop weave height/bump map so specular
 * sunlight breaks across woven canopy threads instead of looking like flat plastic.
 */
function createRipstopBumpTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#787878';
  ctx.fillRect(0, 0, size, size);

  // Fine woven twill base
  ctx.strokeStyle = '#989898';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < size; i += 4) {
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
  }
  ctx.stroke();

  // Raised ripstop reinforcement grid threads
  ctx.strokeStyle = '#d4d4d4';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < size; i += 16) {
    ctx.moveTo(i + 0.5, 0);
    ctx.lineTo(i + 0.5, size);
    ctx.moveTo(0, i + 0.5);
    ctx.lineTo(size, i + 0.5);
  }
  ctx.stroke();

  // Subtle diagonal carbon-weave ridges
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let d = -size; d < size * 2; d += 8) {
    ctx.moveTo(d, 0);
    ctx.lineTo(d + size, size);
  }
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 8);
  tex.anisotropy = 4;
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
  private readonly chickenLoopGroup: THREE.Group;
  private readonly trimCleatGroup: THREE.Group;
  private readonly lowerDepowerRope: THREE.Mesh;
  private readonly upperDepowerRope: THREE.Mesh;

  private readonly canopyGeo: THREE.BufferGeometry;
  private readonly canopyBasePos: Float32Array;
  private readonly canopyNormalsXY: Float32Array;
  private readonly canopyBillowWeights: Float32Array;
  private readonly canopyFlutterWeights: Float32Array;

  private readonly canopyMaterial: THREE.MeshPhysicalMaterial;
  private readonly dacronMat: THREE.MeshPhysicalMaterial;
  private readonly seamRingMat: THREE.MeshPhysicalMaterial;
  private readonly reinforcementMat: THREE.MeshStandardMaterial;
  private readonly collarAccentMat: THREE.MeshStandardMaterial;

  private readonly barLeftFloatMat: THREE.MeshStandardMaterial;
  private readonly barRightFloatMat: THREE.MeshStandardMaterial;
  private readonly barLeftGripMat: THREE.MeshStandardMaterial;
  private readonly barQrCuffMat: THREE.MeshStandardMaterial;

  private canopyTexture: THREE.CanvasTexture | null = null;
  private canopyBumpTexture: THREE.CanvasTexture | null = null;
  private currentThemeId: KiteThemeId = DEFAULT_KITE_THEME;
  private currentTheme: KiteTheme = KITE_THEMES[DEFAULT_KITE_THEME];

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
  private readonly tmpHarnessPos = new THREE.Vector3();
  private readonly tmpBarCenter = new THREE.Vector3();
  private readonly tmpYSplit = new THREE.Vector3();
  private readonly tmpQrTop = new THREE.Vector3();
  private readonly tmpTrimCleatPos = new THREE.Vector3();
  private readonly tmpRopeDir = new THREE.Vector3();
  private readonly tmpRopeMid = new THREE.Vector3();
  private readonly tmpUnitY = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(
    spec: KiteModelSpec = CORE_XR_10M,
    initialTheme: KiteThemeId = DEFAULT_KITE_THEME,
  ) {
    this.currentThemeId = initialTheme;
    this.currentTheme = KITE_THEMES[initialTheme];

    this.group = new THREE.Group();
    this.group.name = 'KiteSystem';

    this.kiteGroup = new THREE.Group();
    this.kiteGroup.name = 'UpwindXRKite';
    this.group.add(this.kiteGroup);

    // 1. Cambered Scalloped Ripstop Canopy Mesh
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

    this.canopyBumpTexture = createRipstopBumpTexture();

    this.canopyMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: this.currentTheme.canopyRoughness,
      metalness: 0.02,
      clearcoat: this.currentTheme.canopyClearcoat,
      clearcoatRoughness: 0.36,
      sheen: this.currentTheme.canopySheen,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color(this.currentTheme.canopySheenColor),
      bumpMap: this.canopyBumpTexture,
      bumpScale: 0.008,
      emissive: new THREE.Color(this.currentTheme.canopyBacklightColor),
      emissiveIntensity: this.currentTheme.canopyBacklightBase,
      side: THREE.DoubleSide,
    });
    this.disposableMaterials.push(this.canopyMaterial);

    const canopyMesh = new THREE.Mesh(this.canopyGeo, this.canopyMaterial);
    canopyMesh.castShadow = true;
    canopyMesh.receiveShadow = true;
    this.kiteGroup.add(canopyMesh);

    // 2. Pressurized Inflatable Leading Edge, Seam Rings, 5 Struts & Wingtip Hardware
    this.dacronMat = new THREE.MeshPhysicalMaterial({
      color: this.currentTheme.leColor,
      roughness: this.currentTheme.leRoughness,
      metalness: this.currentTheme.leMetalness,
      clearcoat: this.currentTheme.leClearcoat,
      clearcoatRoughness: this.currentTheme.leClearcoatRoughness,
    });
    this.seamRingMat = new THREE.MeshPhysicalMaterial({
      color: this.currentTheme.seamRingColor,
      roughness: Math.min(0.48, this.currentTheme.leRoughness + 0.06),
      metalness: Math.min(0.42, this.currentTheme.leMetalness + 0.1),
      clearcoat: 0.38,
      clearcoatRoughness: 0.24,
    });
    this.reinforcementMat = new THREE.MeshStandardMaterial({
      color: this.currentTheme.reinforcementColor,
      roughness: 0.52,
      metalness: 0.1,
    });
    this.collarAccentMat = new THREE.MeshStandardMaterial({
      color: this.currentTheme.collarAccentColor,
      roughness: 0.38,
      metalness: 0.12,
    });
    this.disposableMaterials.push(
      this.dacronMat,
      this.seamRingMat,
      this.reinforcementMat,
      this.collarAccentMat,
    );

    this.buildLeadingEdge(spec);
    this.buildStruts(spec);
    this.buildWingtipDetails(spec);

    // 3. 6-Point Front Bridle with Anodized Pulleys & Rear Wingtip Pigtails
    this.buildFrontBridleAndPulleys(spec);
    this.buildRearPigtails(spec);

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

    // 5. Carbon Control Bar (world space) with themeable accent floats
    this.barLeftFloatMat = new THREE.MeshStandardMaterial({
      color: this.currentTheme.barLeftFloat,
      roughness: 0.45,
      metalness: 0.08,
    });
    this.barRightFloatMat = new THREE.MeshStandardMaterial({
      color: this.currentTheme.barRightFloat,
      roughness: 0.42,
      metalness: 0.12,
    });
    this.barLeftGripMat = new THREE.MeshStandardMaterial({
      color: this.currentTheme.barLeftGrip,
      roughness: 0.55,
      metalness: 0.05,
    });
    this.barQrCuffMat = new THREE.MeshStandardMaterial({
      color: this.currentTheme.barQrCuff,
      roughness: 0.4,
      metalness: 0.14,
    });
    this.disposableMaterials.push(
      this.barLeftFloatMat,
      this.barRightFloatMat,
      this.barLeftGripMat,
      this.barQrCuffMat,
    );

    this.barGroup = this.buildControlBar();
    this.group.add(this.barGroup);

    // 6. World-space Harness-to-Bar Depower Rig (Chicken Loop, QR Cuff, 3D PU Rope, Trim Cleat)
    const depowerRig = this.buildDepowerRig();
    this.chickenLoopGroup = depowerRig.chickenLoopGroup;
    this.trimCleatGroup = depowerRig.trimCleatGroup;
    this.lowerDepowerRope = depowerRig.lowerDepowerRope;
    this.upperDepowerRope = depowerRig.upperDepowerRope;
    this.group.add(
      this.chickenLoopGroup,
      this.trimCleatGroup,
      this.lowerDepowerRope,
      this.upperDepowerRope,
    );

    // Apply initial theme texture & material sync
    this.applyTheme(initialTheme);
  }

  public getTheme(): KiteThemeId {
    return this.currentThemeId;
  }

  public applyTheme(themeId: KiteThemeId): void {
    const theme = KITE_THEMES[themeId];
    this.currentThemeId = themeId;
    this.currentTheme = theme;

    // Regenerate 1024x512 ripstop canopy texture without leaking GPU memory
    const nextTex = createCanopyTexture(theme);
    const prevTex = this.canopyTexture;
    this.canopyTexture = nextTex;
    this.canopyMaterial.map = nextTex;
    this.canopyMaterial.roughness = theme.canopyRoughness;
    this.canopyMaterial.clearcoat = theme.canopyClearcoat;
    this.canopyMaterial.sheen = theme.canopySheen;
    this.canopyMaterial.sheenColor.set(theme.canopySheenColor);
    this.canopyMaterial.emissive.set(theme.canopyBacklightColor);
    this.canopyMaterial.emissiveIntensity = theme.canopyBacklightBase;
    this.canopyMaterial.needsUpdate = true;
    prevTex?.dispose();

    // Update leading edge, struts, seam rings & reinforcements
    this.dacronMat.color.set(theme.leColor);
    this.dacronMat.roughness = theme.leRoughness;
    this.dacronMat.metalness = theme.leMetalness;
    this.dacronMat.clearcoat = theme.leClearcoat;
    this.dacronMat.clearcoatRoughness = theme.leClearcoatRoughness;

    this.seamRingMat.color.set(theme.seamRingColor);
    this.seamRingMat.roughness = Math.min(0.48, theme.leRoughness + 0.06);
    this.seamRingMat.metalness = Math.min(0.42, theme.leMetalness + 0.1);

    this.reinforcementMat.color.set(theme.reinforcementColor);
    this.collarAccentMat.color.set(theme.collarAccentColor);

    // Update control bar accents
    this.barLeftFloatMat.color.set(theme.barLeftFloat);
    this.barRightFloatMat.color.set(theme.barRightFloat);
    this.barLeftGripMat.color.set(theme.barLeftGrip);
    this.barQrCuffMat.color.set(theme.barQrCuff);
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

  private sampleLeadingEdgePoint(
    s: number,
    spec: KiteModelSpec,
  ): { pos: THREE.Vector3; radius: number } {
    const pt = sampleCanopySurface(s, 0, spec);
    const pos = new THREE.Vector3(
      pt.x - pt.nx * 0.025,
      pt.y - pt.ny * 0.025,
      pt.z + 0.03,
    );
    // Subtle pressurized-segment pillowing between LE panel seams
    let minSeamDist = 1;
    for (const seamS of LE_SEAM_S_POSITIONS) {
      const d = Math.abs(s - seamS);
      if (d < minSeamDist) minSeamDist = d;
    }
    const segmentPuff = 1 + 0.024 * Math.min(1, minSeamDist / 0.07);
    const taper = 1 - 0.56 * Math.pow(Math.abs(s), 1.4);
    const radius = 0.096 * taper * segmentPuff;
    return { pos, radius };
  }

  private buildLeadingEdge(spec: KiteModelSpec): void {
    const segs = 48;
    const points: THREE.Vector3[] = [];
    const radii: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const s = (i / segs) * 2 - 1;
      const sample = this.sampleLeadingEdgePoint(s, spec);
      points.push(sample.pos);
      radii.push(sample.radius);
    }

    const leGeo = createTaperedTubeGeometry(points, radii, 14);
    this.disposableGeometries.push(leGeo);
    const leMesh = new THREE.Mesh(leGeo, this.dacronMat);
    leMesh.castShadow = true;
    this.kiteGroup.add(leMesh);

    // Pressurized LE Dacron/Aluula seam collar rings at strut junctions & panel joints
    const upZ = new THREE.Vector3(0, 0, 1);
    const tangent = new THREE.Vector3();
    const quat = new THREE.Quaternion();

    for (const seamS of LE_SEAM_S_POSITIONS) {
      const center = this.sampleLeadingEdgePoint(seamS, spec);
      const prev = this.sampleLeadingEdgePoint(Math.max(-1, seamS - 0.02), spec);
      const next = this.sampleLeadingEdgePoint(Math.min(1, seamS + 0.02), spec);
      tangent.subVectors(next.pos, prev.pos).normalize();

      const isStrutJunction = (STRUT_S_POSITIONS as readonly number[]).includes(
        seamS,
      );
      const ringTube = isStrutJunction ? 0.0085 : 0.0055;
      const ringGeo = new THREE.TorusGeometry(
        center.radius * 1.015,
        ringTube,
        8,
        18,
      );
      this.disposableGeometries.push(ringGeo);

      const ringMesh = new THREE.Mesh(ringGeo, this.seamRingMat);
      ringMesh.position.copy(center.pos);
      quat.setFromUnitVectors(upZ, tangent);
      ringMesh.quaternion.copy(quat);
      this.kiteGroup.add(ringMesh);
    }

    // Smooth rounded wingtip end-caps
    const capGeo = new THREE.SphereGeometry(0.043, 12, 8);
    this.disposableGeometries.push(capGeo);
    const leftTip = new THREE.Mesh(capGeo, this.reinforcementMat);
    leftTip.position.copy(points[0]!);
    const rightTip = new THREE.Mesh(capGeo, this.reinforcementMat);
    rightTip.position.copy(points[points.length - 1]!);
    this.kiteGroup.add(leftTip, rightTip);
  }

  private buildStruts(spec: KiteModelSpec): void {
    const chordSteps = 14;

    for (const sPos of STRUT_S_POSITIONS) {
      const points: THREE.Vector3[] = [];
      const radii: number[] = [];
      const outerScale = 1 - 0.24 * Math.abs(sPos);

      for (let i = 0; i <= chordSteps; i++) {
        const t = i / chordSteps;
        const v = 0.015 + t * 0.98;
        const pt = sampleCanopySurface(sPos, v, spec);
        // Smooth taper down to a sleek trailing-edge fairing tip
        const r =
          (0.058 * Math.pow(1 - t, 0.88) + 0.0065) * outerScale;
        points.push(
          new THREE.Vector3(
            pt.x - pt.nx * (r * 0.82),
            pt.y - pt.ny * (r * 0.82),
            pt.z,
          ),
        );
        radii.push(r);
      }

      const strutGeo = createTaperedTubeGeometry(points, radii, 10);
      this.disposableGeometries.push(strutGeo);
      const strutMesh = new THREE.Mesh(strutGeo, this.dacronMat);
      strutMesh.castShadow = true;
      this.kiteGroup.add(strutMesh);

      // Speed-pump strut-to-LE junction collar
      const collarGeo = new THREE.SphereGeometry(radii[0]! * 1.14, 10, 8);
      this.disposableGeometries.push(collarGeo);
      const collar = new THREE.Mesh(collarGeo, this.collarAccentMat);
      collar.position.copy(points[0]!);
      collar.scale.set(1, 0.88, 1.18);
      this.kiteGroup.add(collar);

      // Tapered Dacron strut-to-canopy trailing-edge fairing cap
      const tailPt = points[points.length - 1]!;
      const tailPrev = points[points.length - 2]!;
      const tailDir = new THREE.Vector3().subVectors(tailPt, tailPrev).normalize();
      const fairingGeo = new THREE.ConeGeometry(radii[radii.length - 2]! * 1.15, 0.11, 8);
      fairingGeo.rotateX(Math.PI * 0.5);
      this.disposableGeometries.push(fairingGeo);
      const fairing = new THREE.Mesh(fairingGeo, this.reinforcementMat);
      fairing.position.copy(tailPt).addScaledVector(tailDir, -0.02);
      fairing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tailDir);
      fairing.scale.set(1.35, 0.55, 1);
      this.kiteGroup.add(fairing);
    }
  }

  /**
   * Builds reinforced Dacron wingtip guards & mini wingtip trailing-edge battens.
   */
  private buildWingtipDetails(spec: KiteModelSpec): void {
    for (const sign of [-1, 1] as const) {
      // 1. Reinforced Dacron wingtip edge guard running from LE tip to rear wingtip
      const guardPts: THREE.Vector3[] = [];
      const guardRadii: number[] = [];
      const steps = 8;
      for (let i = 0; i <= steps; i++) {
        const v = i / steps;
        const pt = sampleCanopySurface(sign * 0.995, v, spec);
        guardPts.push(new THREE.Vector3(pt.x, pt.y, pt.z));
        guardRadii.push(0.024 * (1 - 0.5 * v) + 0.008);
      }
      const guardGeo = createTaperedTubeGeometry(guardPts, guardRadii, 7);
      this.disposableGeometries.push(guardGeo);
      const guardMesh = new THREE.Mesh(guardGeo, this.reinforcementMat);
      this.kiteGroup.add(guardMesh);

      // 2. Mini wingtip batten rod stabilizing the outer trailing-edge bay
      const battenS = sign * 0.855;
      const battenPts: THREE.Vector3[] = [];
      const battenRadii: number[] = [];
      for (let i = 0; i <= 5; i++) {
        const v = 0.54 + (i / 5) * 0.45;
        const pt = sampleCanopySurface(battenS, v, spec);
        battenPts.push(
          new THREE.Vector3(pt.x - pt.nx * 0.008, pt.y - pt.ny * 0.008, pt.z),
        );
        battenRadii.push(0.0085 * (1 - 0.35 * (i / 5)));
      }
      const battenGeo = createTaperedTubeGeometry(battenPts, battenRadii, 6);
      this.disposableGeometries.push(battenGeo);
      const battenMesh = new THREE.Mesh(battenGeo, this.reinforcementMat);
      this.kiteGroup.add(battenMesh);
    }
  }

  private buildFrontBridleAndPulleys(spec: KiteModelSpec): void {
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

    // Intermediate pulley cascade lines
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
      opacity: 0.88,
    });

    this.disposableGeometries.push(bridleGeo);
    this.disposableMaterials.push(bridleMat);
    const bridleLines = new THREE.LineSegments(bridleGeo, bridleMat);
    this.kiteGroup.add(bridleLines);

    // Dark anodized bridle pulley beads at tow & cascade junctions
    const pulleyMat = new THREE.MeshStandardMaterial({
      color: 0x252a33,
      roughness: 0.28,
      metalness: 0.82,
    });
    const pulleySheaveMat = new THREE.MeshStandardMaterial({
      color: 0x7b8394,
      roughness: 0.3,
      metalness: 0.88,
    });
    this.disposableMaterials.push(pulleyMat, pulleySheaveMat);

    const bodyGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.024, 10);
    bodyGeo.rotateZ(Math.PI * 0.5);
    const sheaveGeo = new THREE.TorusGeometry(0.014, 0.0045, 6, 12);
    this.disposableGeometries.push(bodyGeo, sheaveGeo);

    const pulleyPositions = [leftTow, rightTow, leftMid, rightMid];
    for (let i = 0; i < pulleyPositions.length; i++) {
      const pos = pulleyPositions[i]!;
      const scale = i < 2 ? 1.0 : 0.78;
      const pulleyGroup = new THREE.Group();
      pulleyGroup.position.copy(pos);
      pulleyGroup.scale.setScalar(scale);
      pulleyGroup.add(
        new THREE.Mesh(bodyGeo, pulleyMat),
        new THREE.Mesh(sheaveGeo, pulleySheaveMat),
      );
      this.kiteGroup.add(pulleyGroup);
    }
  }

  /**
   * Builds crisp rear wingtip pigtail attachment loops at both trailing wingtips.
   */
  private buildRearPigtails(spec: KiteModelSpec): void {
    const pigtailVerts: number[] = [];
    const loopGeo = new THREE.TorusGeometry(0.016, 0.0045, 6, 12);
    const knotGeo = new THREE.SphereGeometry(0.011, 8, 6);
    const loopMat = new THREE.MeshStandardMaterial({
      color: 0x353c48,
      roughness: 0.35,
      metalness: 0.65,
    });
    const pigtailLineMat = new THREE.LineBasicMaterial({
      color: 0x242932,
      transparent: true,
      opacity: 0.9,
    });
    this.disposableGeometries.push(loopGeo, knotGeo);
    this.disposableMaterials.push(loopMat, pigtailLineMat);

    for (const sign of [-1, 1] as const) {
      const anchor = sampleCanopySurface(sign * 0.97, 0.94, spec);
      const start = new THREE.Vector3(anchor.x, anchor.y, anchor.z);
      const end = new THREE.Vector3(
        anchor.x - sign * 0.06,
        anchor.y - 0.16,
        anchor.z - 0.04,
      );
      pigtailVerts.push(start.x, start.y, start.z, end.x, end.y, end.z);

      const knot = new THREE.Mesh(knotGeo, this.reinforcementMat);
      knot.position.copy(start);
      const loop = new THREE.Mesh(loopGeo, loopMat);
      loop.position.copy(end);
      this.kiteGroup.add(knot, loop);
    }

    const pigtailGeo = new THREE.BufferGeometry();
    pigtailGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(pigtailVerts, 3),
    );
    this.disposableGeometries.push(pigtailGeo);
    this.kiteGroup.add(new THREE.LineSegments(pigtailGeo, pigtailLineMat));
  }

  private buildControlBar(): THREE.Group {
    const bar = new THREE.Group();
    bar.name = 'UpwindCarbonBar';

    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x14171d,
      roughness: 0.44,
      metalness: 0.3,
    });
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0xb8c0cc,
      roughness: 0.26,
      metalness: 0.85,
    });
    this.disposableMaterials.push(carbonMat, metalMat);

    // Main carbon bar grip along local X (-halfBar to +halfBar)
    const shaftGeo = new THREE.CylinderGeometry(0.014, 0.014, BAR_WIDTH_M, 12);
    shaftGeo.rotateZ(Math.PI * 0.5);
    this.disposableGeometries.push(shaftGeo);
    const shaft = new THREE.Mesh(shaftGeo, carbonMat);
    bar.add(shaft);

    // Left & right floats extending toward kite (+Y)
    const floatGeo = new THREE.CylinderGeometry(0.016, 0.02, 0.14, 10);
    this.disposableGeometries.push(floatGeo);

    const leftFloat = new THREE.Mesh(floatGeo, this.barLeftFloatMat);
    leftFloat.position.set(-BAR_WIDTH_M * 0.5, 0.075, 0);
    bar.add(leftFloat);

    const rightFloat = new THREE.Mesh(floatGeo, this.barRightFloatMat);
    rightFloat.position.set(BAR_WIDTH_M * 0.5, 0.075, 0);
    bar.add(rightFloat);

    // Left & right grip wraps
    const gripGeo = new THREE.CylinderGeometry(0.0155, 0.0155, 0.16, 10);
    gripGeo.rotateZ(Math.PI * 0.5);
    this.disposableGeometries.push(gripGeo);

    const leftGrip = new THREE.Mesh(gripGeo, this.barLeftGripMat);
    leftGrip.position.set(-0.14, 0, 0);
    const rightGrip = new THREE.Mesh(gripGeo, carbonMat);
    rightGrip.position.set(0.14, 0, 0);
    bar.add(leftGrip, rightGrip);

    // Center aluminum eyelet
    const eyeletGeo = new THREE.TorusGeometry(0.022, 0.006, 8, 16);
    this.disposableGeometries.push(eyeletGeo);
    const eyelet = new THREE.Mesh(eyeletGeo, metalMat);
    bar.add(eyelet);

    return bar;
  }

  /**
   * Builds the world-space harness-to-bar depower assembly:
   * - Molded PU chicken loop + quick-release cuff + stainless swivel at the rider's harness
   * - 3D PU-coated depower rope running through the bar's center eyelet
   * - Anodized trim cleat + pull toggle above the bar before the high-Y front line split
   */
  private buildDepowerRig(): {
    chickenLoopGroup: THREE.Group;
    trimCleatGroup: THREE.Group;
    lowerDepowerRope: THREE.Mesh;
    upperDepowerRope: THREE.Mesh;
  } {
    const puMat = new THREE.MeshStandardMaterial({
      color: 0x1a1e26,
      roughness: 0.36,
      metalness: 0.14,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xc2cad6,
      roughness: 0.24,
      metalness: 0.88,
    });
    const cleatMat = new THREE.MeshStandardMaterial({
      color: 0x262b35,
      roughness: 0.32,
      metalness: 0.72,
    });
    this.disposableMaterials.push(puMat, steelMat, cleatMat);

    // 1. Chicken loop + quick-release cuff anchored at harnessPos (+Y points toward bar)
    const chickenLoopGroup = new THREE.Group();
    chickenLoopGroup.name = 'HarnessChickenLoop';

    const loopGeo = new THREE.TorusGeometry(0.044, 0.0085, 8, 18);
    this.disposableGeometries.push(loopGeo);
    const chickenLoop = new THREE.Mesh(loopGeo, puMat);
    chickenLoop.position.set(0, 0.032, 0);
    chickenLoopGroup.add(chickenLoop);

    // Safety donkey-dick finger keeping loop locked in spreader hook
    const fingerGeo = new THREE.CylinderGeometry(0.0045, 0.0055, 0.075, 6);
    this.disposableGeometries.push(fingerGeo);
    const finger = new THREE.Mesh(fingerGeo, puMat);
    finger.position.set(0.036, 0.055, 0.016);
    finger.rotation.z = 0.55;
    finger.rotation.x = 0.25;
    chickenLoopGroup.add(finger);

    // Quick-release safety cuff
    const qrGeo = new THREE.CylinderGeometry(0.022, 0.019, 0.082, 12);
    this.disposableGeometries.push(qrGeo);
    const qrCuff = new THREE.Mesh(qrGeo, this.barQrCuffMat);
    qrCuff.position.set(0, 0.114, 0);
    chickenLoopGroup.add(qrCuff);

    // Stainless swivel collar at top of QR cuff
    const swivelGeo = new THREE.CylinderGeometry(0.014, 0.016, 0.028, 10);
    this.disposableGeometries.push(swivelGeo);
    const swivel = new THREE.Mesh(swivelGeo, steelMat);
    swivel.position.set(0, 0.168, 0);
    chickenLoopGroup.add(swivel);

    // 2. Two 3D PU-coated depower rope segments (harness -> barCenter -> trim cleat)
    const ropeGeo = new THREE.CylinderGeometry(0.0068, 0.0068, 1.0, 8);
    this.disposableGeometries.push(ropeGeo);
    const lowerDepowerRope = new THREE.Mesh(ropeGeo, puMat);
    lowerDepowerRope.frustumCulled = false;
    const upperDepowerRope = new THREE.Mesh(ropeGeo, puMat);
    upperDepowerRope.frustumCulled = false;

    // 3. Depower trim cleat & pull handle above the bar
    const trimCleatGroup = new THREE.Group();
    trimCleatGroup.name = 'DepowerTrimCleat';

    const cleatBodyGeo = new THREE.BoxGeometry(0.022, 0.068, 0.018);
    this.disposableGeometries.push(cleatBodyGeo);
    const cleatBody = new THREE.Mesh(cleatBodyGeo, cleatMat);
    trimCleatGroup.add(cleatBody);

    const toggleGeo = new THREE.CylinderGeometry(0.0085, 0.0095, 0.052, 8);
    this.disposableGeometries.push(toggleGeo);
    const trimToggle = new THREE.Mesh(toggleGeo, this.barQrCuffMat);
    trimToggle.position.set(0.022, -0.048, 0);
    trimToggle.rotation.z = 0.28;
    trimCleatGroup.add(trimToggle);

    return {
      chickenLoopGroup,
      trimCleatGroup,
      lowerDepowerRope,
      upperDepowerRope,
    };
  }

  private orientCylinderBetween(
    mesh: THREE.Mesh,
    start: THREE.Vector3,
    end: THREE.Vector3,
  ): void {
    this.tmpRopeDir.subVectors(end, start);
    const len = this.tmpRopeDir.length();
    if (len < 1e-4) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
    this.tmpRopeMid.addVectors(start, end).multiplyScalar(0.5);
    mesh.position.copy(this.tmpRopeMid);
    this.tmpRopeDir.divideScalar(len);
    this.tmpQuat.setFromUnitVectors(this.tmpUnitY, this.tmpRopeDir);
    mesh.quaternion.copy(this.tmpQuat);
    mesh.scale.set(1, len, 1);
  }

  /** Catenary from the (re-derived) Y-split to the front bridle attach point, the last physics point. */
  private writeFrontLine(
    target: { positions: Float32Array; geometry: THREE.BufferGeometry },
    pts: Vec3[],
    slack: number,
  ): void {
    const end = pts[pts.length - 1]!;
    const sx = this.tmpYSplit.x;
    const sy = this.tmpYSplit.y;
    const sz = this.tmpYSplit.z;
    const len = Math.hypot(end.x - sx, end.y - sy, end.z - sz);
    const maxSag = len * (0.008 + 0.095 * slack * slack);
    const n = Math.min(LINE_VERTS, target.positions.length / 3);
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      target.positions[i * 3] = sx + (end.x - sx) * t;
      target.positions[i * 3 + 1] = sy + (end.y - sy) * t - maxSag * 4 * t * (1 - t);
      target.positions[i * 3 + 2] = sz + (end.z - sz) * t;
    }
    (target.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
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

  public update(
    kite: KiteState,
    lines: LineSetState,
    time: number,
    harnessPos?: Vec3,
    sunDir?: Vec3,
  ): void {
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
    const flutterAmp = 0.022 * (1 - 0.65 * kite.powerFactor) + 0.006;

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

    // Subtle sunlit backlit translucency glow when powered & angled against the sun
    let sunBacklightScale = 1.0;
    if (sunDir) {
      const sunDot = Math.abs(
        this.tmpUp.x * sunDir.x +
          this.tmpUp.y * sunDir.y +
          this.tmpUp.z * sunDir.z,
      );
      sunBacklightScale = 0.55 + 0.68 * sunDot;
    }
    this.canopyMaterial.emissiveIntensity =
      (this.currentTheme.canopyBacklightBase +
        this.currentTheme.canopyBacklightPower * kite.powerFactor) *
      sunBacklightScale;

    // 3. Update 4 flying lines. On a real kite the two front lines run the full length and
    //    only join the short centre/depower line ~1.8 m above the bar (pigtail Y), so the
    //    Y-split is re-derived here instead of using the physics high-Y at 45 % of the lines.
    this.tmpBarCenter.set(lines.barCenter.x, lines.barCenter.y, lines.barCenter.z);
    this.tmpYSplit
      .set(kite.position.x, kite.position.y, kite.position.z)
      .sub(this.tmpBarCenter);
    const tetherLen = this.tmpYSplit.length();
    this.tmpYSplit
      .multiplyScalar(tetherLen > 1e-4 ? Y_SPLIT_HEIGHT_M / tetherLen : 0)
      .add(this.tmpBarCenter);
    this.tmpYSplit.y -= 0.03 + 0.1 * lines.slackFactor;
    this.writeFrontLine(this.frontLeftLine, lines.frontLeft, lines.slackFactor);
    this.writeFrontLine(this.frontRightLine, lines.frontRight, lines.slackFactor);
    this.updateLineBuffer(this.rearLeftLine, lines.rearLeft);
    this.updateLineBuffer(this.rearRightLine, lines.rearRight);

    // 4. Position & orient Control Bar
    this.tmpBarCenter.set(
      lines.barCenter.x,
      lines.barCenter.y,
      lines.barCenter.z,
    );
    this.barGroup.position.copy(this.tmpBarCenter);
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

    this.tmpBarY.subVectors(this.tmpYSplit, this.tmpBarCenter);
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

    // 5. Connect Harness Chicken Loop -> QR Cuff -> 3D Depower Rope -> Bar Eyelet -> Trim Cleat -> High-Y Split
    if (harnessPos) {
      this.tmpHarnessPos.set(harnessPos.x, harnessPos.y, harnessPos.z);
    } else {
      this.tmpHarnessPos
        .copy(this.tmpBarCenter)
        .addScaledVector(this.tmpBarY, -0.36);
    }

    this.tmpRopeDir.subVectors(this.tmpBarCenter, this.tmpHarnessPos);
    const harnessToBarDist = this.tmpRopeDir.length();
    if (harnessToBarDist > 1e-4) {
      this.tmpRopeDir.divideScalar(harnessToBarDist);
    } else {
      this.tmpRopeDir.copy(this.tmpBarY);
    }

    // Anchor chicken loop & QR cuff right on the rider's harness hook, pointing toward bar
    this.chickenLoopGroup.position.copy(this.tmpHarnessPos);
    this.tmpQuat.setFromUnitVectors(this.tmpUnitY, this.tmpRopeDir);
    this.chickenLoopGroup.quaternion.copy(this.tmpQuat);

    // Lower 3D PU depower rope from QR swivel top to bar center eyelet
    const qrOffset = Math.min(0.175, Math.max(0.02, harnessToBarDist - 0.02));
    this.tmpQrTop
      .copy(this.tmpHarnessPos)
      .addScaledVector(this.tmpRopeDir, qrOffset);
    this.orientCylinderBetween(
      this.lowerDepowerRope,
      this.tmpQrTop,
      this.tmpBarCenter,
    );

    // Upper 3D PU depower rope from bar center eyelet to trim cleat (0.46m above bar)
    const upperDist = this.tmpBarCenter.distanceTo(this.tmpYSplit);
    const trimLen = Math.min(0.46, upperDist * 0.5);
    this.tmpTrimCleatPos
      .copy(this.tmpBarCenter)
      .addScaledVector(this.tmpBarY, trimLen);
    this.orientCylinderBetween(
      this.upperDepowerRope,
      this.tmpBarCenter,
      this.tmpTrimCleatPos,
    );

    this.trimCleatGroup.position.copy(this.tmpTrimCleatPos);
    this.tmpQuat.setFromUnitVectors(this.tmpUnitY, this.tmpBarY);
    this.trimCleatGroup.quaternion.copy(this.tmpQuat);

    // Center high-Y depower line continuing from trim cleat to Y-split
    const dp = this.depowerLine.positions;
    dp[0] = this.tmpTrimCleatPos.x;
    dp[1] = this.tmpTrimCleatPos.y;
    dp[2] = this.tmpTrimCleatPos.z;
    dp[3] = this.tmpYSplit.x;
    dp[4] = this.tmpYSplit.y;
    dp[5] = this.tmpYSplit.z;
    (
      this.depowerLine.geometry.getAttribute('position') as THREE.BufferAttribute
    ).needsUpdate = true;
  }

  public dispose(): void {
    for (const geo of this.disposableGeometries) {
      geo.dispose();
    }
    for (const mat of this.disposableMaterials) {
      mat.dispose();
    }
    this.canopyTexture?.dispose();
    this.canopyBumpTexture?.dispose();
  }
}
