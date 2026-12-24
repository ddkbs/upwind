import * as THREE from 'three';
import type { SpotConfig } from '../types';
import { waterDepthAt } from '../physics/waves';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iz: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2D(x: number, z: number, octaves = 4): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    val += amp * valueNoise2D(x * freq, z * freq);
    freq *= 2.03;
    amp *= 0.5;
  }
  return val;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export class CoastlineMesh {
  public readonly group: THREE.Group = new THREE.Group();

  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private disposed = false;

  constructor(initialSpot?: SpotConfig) {
    this.group.name = 'CoastlineGroup';
    if (initialSpot) {
      this.rebuildForSpot(initialSpot);
    }
  }

  public rebuildForSpot(spot: SpotConfig): void {
    if (this.disposed) return;
    this.clearCurrent();

    if (spot.id === 'sandy-beach') {
      this.buildSandyBeach(spot);
    } else if (spot.id === 'rocky-coast') {
      this.buildRockyCoast(spot);
    } else {
      this.buildLagoonReef(spot);
    }
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private clearCurrent(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      if (child) this.group.remove(child);
    }
    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.materials) mat.dispose();
    this.geometries = [];
    this.materials = [];
  }

  // ---------------------------------------------------------------------------
  // SPOT 1: SANDY BEACH
  // ---------------------------------------------------------------------------
  private buildSandyBeach(spot: SpotConfig): void {
    const shoreZ = spot.shoreZ;
    const widthX = 1400; // ±700m
    const zMin = shoreZ - 240;
    const zMax = shoreZ + 12;
    const depthZ = zMax - zMin;
    const segX = 180;
    const segZ = 72;

    const geo = this.trackGeometry(new THREE.PlaneGeometry(widthX, depthZ, segX, segZ));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const colSubmerged = new THREE.Color('#6f8572');
    const colWetSand = new THREE.Color('#8e734e');
    const colDrySand = new THREE.Color('#dfc28c');
    const colBrightDune = new THREE.Color('#ead4a4');
    const colScrubSand = new THREE.Color('#b6a77a');
    const tmpCol = new THREE.Color();

    const heightAt = (wx: number, wz: number): number => {
      // Gentle natural shoreline bay curve
      const shoreCurve = Math.sin(wx * 0.0045) * 3.8 + Math.cos(wx * 0.011) * 1.4;
      const inland = shoreZ + shoreCurve - wz; // positive inland, negative offshore

      if (inland <= 0) {
        // Underwater sand slope gently matching spot.seabedSlope
        return inland * spot.seabedSlope * 1.15;
      }

      // Smooth swash beach face rising to dry berm
      const beachRise = Math.min(inland, 22) * 0.095 + smoothstep(8, 34, inland) * 1.4;
      // Rolling multi-octave coastal dunes further inland
      const duneMask = smoothstep(14, 75, inland);
      const primaryDunes = fbm2D(wx * 0.014 + 4.1, wz * 0.022 + 1.7, 4);
      const ridgeDunes = Math.abs(fbm2D(wx * 0.0065 - 2.3, wz * 0.01 + 5.2, 3) - 0.5) * 2.0;
      const duneHeight = duneMask * (primaryDunes * 13.5 + ridgeDunes * 7.5 + smoothstep(60, 220, inland) * 6.0);

      return beachRise + duneHeight;
    };

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + (zMin + zMax) * 0.5;
      const y = heightAt(lx, wz);
      pos.setXYZ(i, lx, y, wz);

      // Color banding: submerged -> darkened wet-sand swash (0..0.9m) -> dry golden sand -> dune tops
      if (y < 0.0) {
        tmpCol.copy(colSubmerged).lerp(colWetSand, smoothstep(-0.7, 0.0, y));
      } else if (y < 0.95) {
        const wetT = smoothstep(0.08, 0.95, y);
        tmpCol.copy(colWetSand).lerp(colDrySand, wetT * wetT);
      } else {
        const duneT = smoothstep(1.2, 9.5, y);
        tmpCol.copy(colDrySand).lerp(colBrightDune, duneT * 0.65);
        const scrubPatch = smoothstep(0.48, 0.76, fbm2D(lx * 0.035, wz * 0.035, 3)) * smoothstep(2.4, 7.5, y);
        tmpCol.lerp(colScrubSand, scrubPatch * 0.55);
      }

      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const beachMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.02,
      })
    );

    const beachMesh = new THREE.Mesh(geo, beachMat);
    beachMesh.receiveShadow = true;
    beachMesh.castShadow = true;
    this.group.add(beachMesh);

    // Coastal dune grass & low shrubs via InstancedMesh
    const rng = mulberry32(42107);
    const tuftGeo = this.trackGeometry(new THREE.ConeGeometry(0.65, 1.15, 5));
    tuftGeo.translate(0, 0.48, 0);
    const tuftMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#5a6e43',
        roughness: 0.92,
        metalness: 0.0,
      })
    );

    const tuftCount = 320;
    const tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, tuftCount);
    tufts.castShadow = true;
    tufts.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const shrubTint = new THREE.Color();
    let placed = 0;
    let attempts = 0;
    while (placed < tuftCount && attempts < tuftCount * 5) {
      attempts++;
      const wx = (rng() * 2 - 1) * 560;
      const wz = shoreZ - 20 - rng() * 145;
      const wy = heightAt(wx, wz);
      if (wy < 2.2) continue;

      const scaleXZ = 0.7 + rng() * 1.45;
      const scaleY = 0.65 + rng() * 1.15;
      dummy.position.set(wx, wy - 0.12, wz);
      dummy.rotation.set((rng() - 0.5) * 0.25, rng() * Math.PI * 2, (rng() - 0.5) * 0.25);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      dummy.updateMatrix();
      tufts.setMatrixAt(placed, dummy.matrix);

      shrubTint.setHSL(0.22 + (rng() - 0.5) * 0.06, 0.26 + rng() * 0.14, 0.27 + rng() * 0.12);
      tufts.setColorAt(placed, shrubTint);
      placed++;
    }
    tufts.count = placed;
    tufts.instanceMatrix.needsUpdate = true;
    if (tufts.instanceColor) tufts.instanceColor.needsUpdate = true;
    this.group.add(tufts);

    // Distant rocky headland silhouettes on far left and far right
    this.addHeadland(-560, shoreZ - 18, 165, 38, 110, '#4d555e');
    this.addHeadland(575, shoreZ - 12, 180, 44, 120, '#48505a');
  }

  private addHeadland(
    cx: number,
    cz: number,
    radiusX: number,
    heightY: number,
    radiusZ: number,
    colorHex: string
  ): void {
    const geo = this.trackGeometry(new THREE.IcosahedronGeometry(1, 4));
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const n = fbm2D(x * 2.2 + cx * 0.01, z * 2.2 + cz * 0.01, 4);
      const strata = Math.sin(y * 12.0 + n * 3.5) * 0.04;
      const ridge = 0.68 + n * 0.62 + strata;
      y = Math.max(-0.22, y) * heightY * ridge;
      x *= radiusX * (0.86 + n * 0.28);
      z *= radiusZ * (0.86 + n * 0.28);
      pos.setXYZ(i, x, y, z);
    }
    geo.computeVertexNormals();

    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const colWetBase = new THREE.Color('#272d34');
    const colRockBase = new THREE.Color(colorHex);
    const colWarmRock = new THREE.Color('#6a6258');
    const colHeathTop = new THREE.Color('#546447');
    const colMarineHaze = new THREE.Color('#869fb2');
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const ly = pos.getY(i);
      const lz = pos.getZ(i);
      const ny = norm.getY(i);
      const worldY = ly - 2.5;
      const rockNoise = fbm2D(lx * 0.024 + cx * 0.01, lz * 0.024 + cz * 0.01, 3);
      const strataBand = 0.5 + 0.5 * Math.sin(worldY * 0.52 + rockNoise * 2.8);

      if (worldY < 2.2) {
        tmp.copy(colWetBase).lerp(colRockBase, smoothstep(-0.6, 2.2, worldY));
      } else {
        tmp.copy(colRockBase).lerp(colWarmRock, strataBand * 0.36);
        const flatTop = smoothstep(0.55, 0.86, ny) * smoothstep(heightY * 0.32, heightY * 0.68, worldY);
        tmp.lerp(colHeathTop, flatTop * (0.45 + 0.35 * rockNoise));
      }
      // Subtle marine distance haze so offshore headlands sit naturally in the atmosphere
      tmp.lerp(colMarineHaze, 0.16);

      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.93,
        metalness: 0.03,
      })
    );
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, -2.5, cz);
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  // ---------------------------------------------------------------------------
  // SPOT 2: ROCKY COAST
  // ---------------------------------------------------------------------------
  private buildRockyCoast(spot: SpotConfig): void {
    const shoreZ = spot.shoreZ;
    const widthX = 1400;
    const zMin = shoreZ - 260;
    const zMax = shoreZ + 14;
    const depthZ = zMax - zMin;
    const segX = 190;
    const segZ = 76;

    const geo = this.trackGeometry(new THREE.PlaneGeometry(widthX, depthZ, segX, segZ));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const colWetBasalt = new THREE.Color('#161a1f');
    const colDarkBasalt = new THREE.Color('#2c3037');
    const colStrataLight = new THREE.Color('#4a4e54');
    const colWarmStrata = new THREE.Color('#4b423b');
    const colMossTop = new THREE.Color('#3b4c32');
    const tmpCol = new THREE.Color();

    const inlandArr = new Float32Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + (zMin + zMax) * 0.5;

      // Rugged indented coastline
      const coastIndent =
        Math.sin(lx * 0.011) * 7.5 +
        Math.cos(lx * 0.027 + 1.1) * 3.8 +
        (fbm2D(lx * 0.02, 2.3, 3) - 0.5) * 9.0;
      const inland = shoreZ + coastIndent - wz;
      inlandArr[i] = inland;

      let y: number;
      if (inland <= 0) {
        y = inland * spot.seabedSlope * 1.4 - 0.35;
      } else {
        // Steep dramatic basalt cliff rise (28–48m)
        const cliffRamp = smoothstep(0, 26, inland);
        const secondTier = smoothstep(42, 110, inland);
        const macroHeight = 28 + fbm2D(lx * 0.0085 + 2.1, wz * 0.0085, 3) * 20;
        const crag = (fbm2D(lx * 0.045, wz * 0.045, 4) - 0.45) * 9.5;
        // Horizontal basalt strata ledges
        const rawH = cliffRamp * macroHeight + secondTier * 14.0 + crag * cliffRamp;
        const strataStep = Math.sin(rawH * 0.85) * 0.65;
        y = Math.max(-1.5, rawH + strataStep);
      }

      pos.setXYZ(i, lx, y, wz);
    }

    // Compute smooth vertex normals first for slope-aware basalt & coastal moss shading
    geo.computeVertexNormals();
    const norm = geo.attributes.normal as THREE.BufferAttribute;

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const y = pos.getY(i);
      const wz = pos.getZ(i);
      const ny = norm.getY(i);
      const inland = inlandArr[i] ?? 0;

      // Stratified volcanic rock shading with slope-driven moss ledges
      if (y < 2.8) {
        tmpCol.copy(colWetBasalt).lerp(colDarkBasalt, smoothstep(-0.5, 2.8, y));
      } else {
        const strataWave = 0.5 + 0.5 * Math.sin(y * 0.95 + fbm2D(lx * 0.03, wz * 0.03, 2) * 3.0);
        const steepFace = 1.0 - smoothstep(0.45, 0.84, ny);
        tmpCol.copy(colDarkBasalt).lerp(colStrataLight, strataWave * (0.42 + 0.24 * (1.0 - steepFace)));
        const warmBand = smoothstep(0.52, 0.84, fbm2D(lx * 0.018 + 7.1, y * 0.09, 2));
        tmpCol.lerp(colWarmStrata, warmBand * (0.25 + 0.22 * steepFace));

        // Windswept coastal moss clinging to flatter cliff ledges & high plateaus
        const ledgeFlat = smoothstep(0.58, 0.88, ny);
        const topMoss = ledgeFlat * smoothstep(14, 34, y) * smoothstep(18, 46, inland);
        tmpCol.lerp(colMossTop, topMoss * 0.72);
      }

      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const cliffMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.89,
        metalness: 0.06,
      })
    );

    const cliffMesh = new THREE.Mesh(geo, cliffMat);
    cliffMesh.castShadow = true;
    cliffMesh.receiveShadow = true;
    this.group.add(cliffMesh);

    // 10 dramatic offshore basalt sea stacks and coastal boulders emerging from the surf
    const stackSpecs: Array<{ x: number; zOff: number; rx: number; ry: number; rz: number; seed: number }> = [
      { x: -240, zOff: 22, rx: 14, ry: 22, rz: 12, seed: 11 },
      { x: -165, zOff: 14, rx: 10, ry: 16, rz: 9, seed: 23 },
      { x: -108, zOff: 28, rx: 12, ry: 19, rz: 10, seed: 37 },
      { x: -58, zOff: 12, rx: 7.5, ry: 11, rz: 6.5, seed: 41 },
      { x: 18, zOff: 16, rx: 8.5, ry: 13.5, rz: 7.5, seed: 53 },
      { x: 84, zOff: 26, rx: 13, ry: 24, rz: 11, seed: 67 },
      { x: 148, zOff: 15, rx: 9.5, ry: 14, rz: 8.5, seed: 79 },
      { x: 215, zOff: 32, rx: 15, ry: 26, rz: 12, seed: 89 },
      { x: -195, zOff: 36, rx: 6.5, ry: 7.5, rz: 6.0, seed: 101 },
      { x: 118, zOff: 38, rx: 6.0, ry: 6.8, rz: 5.5, seed: 113 },
    ];

    for (const s of stackSpecs) {
      const stackMesh = this.createSeaStack(s.rx, s.ry, s.rz, s.seed);
      stackMesh.position.set(s.x, -1.8, shoreZ + s.zOff);
      this.group.add(stackMesh);
    }
  }

  private createSeaStack(rx: number, ry: number, rz: number, seed: number): THREE.Mesh {
    const geo = this.trackGeometry(new THREE.IcosahedronGeometry(1, 3));
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const colWet = new THREE.Color('#12161b');
    const colRock = new THREE.Color('#2d323a');
    const colTop = new THREE.Color('#535961');
    const colLichen = new THREE.Color('#47573d');
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);

      // Taper slightly upward into a sculpted volcanic sea stack
      const heightT = THREE.MathUtils.clamp((y + 1) * 0.5, 0, 1);
      const taper = 1.14 - heightT * 0.44;
      const n = fbm2D(x * 2.2 + seed, z * 2.2 + y * 1.4, 4);
      const strata = Math.sin(heightT * 14.0 + n * 2.5) * 0.045;
      const crag = 0.74 + n * 0.52 + strata;

      x = x * rx * taper * crag;
      z = z * rz * taper * crag;
      y = heightT * ry * (0.86 + n * 0.28);
      pos.setXYZ(i, x, y, z);
    }

    geo.computeVertexNormals();
    const norm = geo.attributes.normal as THREE.BufferAttribute;

    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const ny = norm.getY(i);
      const worldY = y - 1.8;

      if (worldY < 2.5) {
        tmp.copy(colWet).lerp(colRock, smoothstep(0.0, 2.5, worldY));
      } else {
        tmp.copy(colRock).lerp(colTop, smoothstep(2.5, ry * 0.85, worldY) * 0.68);
        const capMoss = smoothstep(0.62, 0.9, ny) * smoothstep(ry * 0.45, ry * 0.85, worldY);
        tmp.lerp(colLichen, capMoss * 0.48);
      }
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.06,
      })
    );

    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  // ---------------------------------------------------------------------------
  // SPOT 3: LAGOON REEF
  // ---------------------------------------------------------------------------
  private buildLagoonReef(spot: SpotConfig): void {
    const shoreZ = spot.shoreZ;
    const widthX = 1360;
    const zMin = shoreZ - 135;
    const zMax = shoreZ + 125; // Covers both the sandy spit AND the visible turquoise lagoon floor out to outer reef
    const depthZ = zMax - zMin;
    const segX = 170;
    const segZ = 84;

    const geo = this.trackGeometry(new THREE.PlaneGeometry(widthX, depthZ, segX, segZ));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const colCoralReef = new THREE.Color('#3b5f5c');
    const colLagoonSand = new THREE.Color('#c7e6d8');
    const colWetSpit = new THREE.Color('#b5a17a');
    const colWhiteSand = new THREE.Color('#f1e4c4');
    const colInlandGreen = new THREE.Color('#6f8a58');
    const tmpCol = new THREE.Color();

    const spitCurveAt = (wx: number): number =>
      Math.sin(wx * 0.0042) * 8.5 + Math.cos(wx * 0.009) * 3.2;

    const spitHeightAt = (wx: number, wz: number): number => {
      const curve = spitCurveAt(wx);
      const offshore = wz - (shoreZ + curve);

      if (offshore > 0) {
        // Match physics bathymetry curve beneath the shallow turquoise lagoon
        const physDepth = waterDepthAt(shoreZ + offshore, spot);
        const ripple = (fbm2D(wx * 0.05, wz * 0.05, 2) - 0.5) * 0.22;
        return -physDepth - 0.16 + ripple;
      }

      // Bright curving sandy spit rising gently above sea level
      const inland = -offshore;
      const berm = Math.min(inland, 16) * 0.12 + smoothstep(10, 48, inland) * 2.4;
      const gentleMound = fbm2D(wx * 0.015 + 1.3, wz * 0.02 + 2.7, 3) * 3.2 * smoothstep(12, 60, inland);
      // Slight dip toward back-lagoon far inland
      const backFade = 1.0 - smoothstep(85, 130, inland) * 0.55;
      return (berm + gentleMound) * backFade;
    };

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + (zMin + zMax) * 0.5;
      const y = spitHeightAt(lx, wz);
      pos.setXYZ(i, lx, y, wz);

      const offshore = wz - (shoreZ + spitCurveAt(lx));
      if (offshore > 0) {
        // Shallow lagoon sandy floor + coral reef patches near outer reef (offshore ~95..118m)
        const reefZone = Math.exp(-Math.pow((offshore - 108) / 16, 2));
        const coralNoise = smoothstep(0.38, 0.72, fbm2D(lx * 0.06, wz * 0.06, 3));
        const innerPatch = smoothstep(0.62, 0.85, fbm2D(lx * 0.04 + 5.0, wz * 0.04, 3)) * 0.35;
        const coralFactor = THREE.MathUtils.clamp(reefZone * (0.45 + 0.55 * coralNoise) + innerPatch, 0, 1);
        tmpCol.copy(colLagoonSand).lerp(colCoralReef, coralFactor);
      } else if (y < 0.85) {
        tmpCol.copy(colWetSpit).lerp(colWhiteSand, smoothstep(0.05, 0.85, y));
      } else {
        tmpCol.copy(colWhiteSand);
        const greenPatch = smoothstep(0.45, 0.78, fbm2D(lx * 0.032, wz * 0.032, 3)) * smoothstep(1.6, 4.2, y);
        tmpCol.lerp(colInlandGreen, greenPatch * 0.5);
      }

      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const spitMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.02,
      })
    );

    const spitMesh = new THREE.Mesh(geo, spitMat);
    spitMesh.receiveShadow = true;
    this.group.add(spitMesh);

    // Tropical palm silhouettes & coastal scrub along the sandy spit
    this.addLagoonPalmsAndScrub(shoreZ, spitHeightAt, spitCurveAt);

    // Distant dramatic volcanic island ridge on the horizon
    this.addVolcanicIslandRidge(shoreZ - 320);
  }

  private addLagoonPalmsAndScrub(
    shoreZ: number,
    heightAt: (x: number, z: number) => number,
    spitCurveAt: (x: number) => number
  ): void {
    const rng = mulberry32(90210);

    // Curved palm trunk geometry
    const trunkGeo = this.trackGeometry(new THREE.CylinderGeometry(0.14, 0.28, 7.5, 6, 5));
    trunkGeo.translate(0, 3.75, 0);
    const tPos = trunkGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tPos.count; i++) {
      const ty = tPos.getY(i);
      const bend = (ty / 7.5) * (ty / 7.5) * 1.35;
      tPos.setX(i, tPos.getX(i) + bend);
    }
    trunkGeo.computeVertexNormals();

    const trunkMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#6e5842',
        roughness: 0.94,
      })
    );

    // Stylized palm canopy crown (flattened star-like cone cluster)
    const crownGeo = this.trackGeometry(new THREE.ConeGeometry(2.6, 1.5, 7));
    crownGeo.scale(1, 0.65, 1);
    const crownMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#2e6b3a',
        roughness: 0.85,
      })
    );

    const palmCount = 52;
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, palmCount);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, palmCount);
    trunks.castShadow = true;
    crowns.castShadow = true;

    const dummy = new THREE.Object3D();
    const crownTint = new THREE.Color();
    let placed = 0;
    for (let i = 0; i < palmCount * 3 && placed < palmCount; i++) {
      const wx = (rng() * 2 - 1) * 460;
      const wz = shoreZ + spitCurveAt(wx) - (16 + rng() * 68);
      const wy = heightAt(wx, wz);
      if (wy < 1.3) continue;

      const scale = 0.78 + rng() * 0.55;
      const yaw = rng() * Math.PI * 2;

      dummy.position.set(wx, wy - 0.15, wz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(scale, scale, scale);
      dummy.updateMatrix();
      trunks.setMatrixAt(placed, dummy.matrix);

      // Position crown at tip of curved trunk
      const tipX = wx + Math.cos(yaw) * 1.35 * scale;
      const tipZ = wz - Math.sin(yaw) * 1.35 * scale;
      dummy.position.set(tipX, wy - 0.15 + 7.35 * scale, tipZ);
      dummy.rotation.set((rng() - 0.5) * 0.25, yaw + 0.5, (rng() - 0.5) * 0.25);
      dummy.scale.set(scale * (0.9 + rng() * 0.25), scale, scale * (0.9 + rng() * 0.25));
      dummy.updateMatrix();
      crowns.setMatrixAt(placed, dummy.matrix);

      crownTint.setHSL(0.32 + (rng() - 0.5) * 0.05, 0.42, 0.24 + rng() * 0.1);
      crowns.setColorAt(placed, crownTint);
      placed++;
    }
    trunks.count = placed;
    crowns.count = placed;
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;

    this.group.add(trunks);
    this.group.add(crowns);

    // Coastal tropical scrub bushes
    const bushGeo = this.trackGeometry(new THREE.DodecahedronGeometry(1.1, 1));
    const bushMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#3c7544',
        roughness: 0.9,
      })
    );
    const bushCount = 140;
    const bushes = new THREE.InstancedMesh(bushGeo, bushMat, bushCount);
    bushes.receiveShadow = true;

    let bPlaced = 0;
    for (let i = 0; i < bushCount * 3 && bPlaced < bushCount; i++) {
      const wx = (rng() * 2 - 1) * 520;
      const wz = shoreZ + spitCurveAt(wx) - (14 + rng() * 76);
      const wy = heightAt(wx, wz);
      if (wy < 1.1) continue;

      const s = 0.65 + rng() * 1.35;
      dummy.position.set(wx, wy + s * 0.2, wz);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.set(s * 1.25, s * 0.65, s * 1.15);
      dummy.updateMatrix();
      bushes.setMatrixAt(bPlaced, dummy.matrix);
      bPlaced++;
    }
    bushes.count = bPlaced;
    bushes.instanceMatrix.needsUpdate = true;
    this.group.add(bushes);
  }

  private addVolcanicIslandRidge(centerZ: number): void {
    const geo = this.trackGeometry(new THREE.PlaneGeometry(1150, 240, 120, 36));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const colBase = new THREE.Color('#2c524b');
    const colPeak = new THREE.Color('#476273');
    const colMist = new THREE.Color('#6f96ad');
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wx = lx;
      const wz = lz + centerZ;

      const xEnv = Math.exp(-Math.pow(lx / 410, 2));
      const zEnv = Math.exp(-Math.pow(lz / 95, 2));
      const ridgeNoise = fbm2D(lx * 0.0065 + 3.1, lz * 0.011 + 1.4, 4);
      const jagged = Math.abs(fbm2D(lx * 0.018, lz * 0.018, 3) - 0.5) * 2.0;

      // Iconic double-peaked tropical volcanic silhouette (like Le Morne / Bora Bora)
      const peakA = Math.exp(-Math.pow((lx + 140) / 145, 2)) * 118;
      const peakB = Math.exp(-Math.pow((lx - 185) / 170, 2)) * 96;
      const y = (peakA + peakB + 58 * xEnv) * zEnv * (0.55 + ridgeNoise * 0.65 + jagged * 0.25) - 4.0;

      pos.setXYZ(i, wx, y, wz);

      const hT = smoothstep(0, 115, y);
      tmp.copy(colBase).lerp(colPeak, hT * 0.72).lerp(colMist, 0.28 + hT * 0.2);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const ridgeMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.95,
        metalness: 0.02,
      })
    );

    const ridgeMesh = new THREE.Mesh(geo, ridgeMat);
    this.group.add(ridgeMesh);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearCurrent();
  }
}
