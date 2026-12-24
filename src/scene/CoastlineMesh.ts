import * as THREE from 'three';
import type { SpotConfig } from '../types';
import { waterDepthAt } from '../physics/waves';

// ============================================================================
// DETERMINISTIC NOISE & MATH HELPERS
// ============================================================================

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

function deriveSpotAtmosphere(spot: SpotConfig): {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  skyHorizon: THREE.Color;
  skyZenith: THREE.Color;
} {
  const elevRad = THREE.MathUtils.degToRad(spot.sunElevationDeg);
  const azimRad = THREE.MathUtils.degToRad(spot.sunAzimuthDeg);
  const sunDir = new THREE.Vector3(
    Math.cos(azimRad) * Math.cos(elevRad),
    Math.sin(elevRad),
    Math.sin(azimRad) * Math.cos(elevRad)
  ).normalize();

  if (spot.id === 'rocky-coast') {
    return {
      sunDir,
      sunColor: new THREE.Color('#ffd9a3'),
      skyHorizon: new THREE.Color('#c9b8a8'),
      skyZenith: new THREE.Color('#183c6b'),
    };
  }
  if (spot.id === 'lagoon-reef') {
    return {
      sunDir,
      sunColor: new THREE.Color('#fff9ea'),
      skyHorizon: new THREE.Color('#b8e7f2'),
      skyZenith: new THREE.Color('#0e5db8'),
    };
  }
  return {
    sunDir,
    sunColor: new THREE.Color('#ffefd1'),
    skyHorizon: new THREE.Color('#b5d6e6'),
    skyZenith: new THREE.Color('#1a5ba8'),
  };
}

// ============================================================================
// SHARED GLSL CHUNKS (MATCHING OceanMesh HORIZON FOG & LIGHTING)
// ============================================================================

const GLSL_NOISE_AND_FOG = /* glsl */ `
const float PI = 3.14159265359;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.53);
  return fract(p.x * p.y);
}

vec3 noiseGrad(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);

  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));

  float k0 = a;
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;

  float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val, grad);
}

float fbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * noiseGrad(p).x;
    p = rot * p * 2.04 + vec2(7.3, 11.9);
    a *= 0.5;
  }
  return v;
}

float ggxSpecular(vec3 N, vec3 V, vec3 L, float roughness) {
  vec3 H = normalize(V + L);
  float NdotH = max(dot(N, H), 0.0);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.001);

  float a = roughness * roughness;
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * denom * denom + 1e-5);

  float k = (roughness + 1.0);
  k = (k * k) * 0.125;
  float gV = NdotV / (NdotV * (1.0 - k) + k);
  float gL = NdotL / (NdotL * (1.0 - k) + k);

  return (D * gV * gL) / (4.0 * NdotV * NdotL + 1e-4);
}

// Identical atmospheric horizon haze curve as OceanMesh.ts for seamless horizon integration
vec3 applyOceanHorizonFog(vec3 color, float camDist, vec3 V, vec3 L, vec3 skyHorizon, vec3 sunColor) {
  float fogFactor = 1.0 - exp(-pow(camDist * 0.00142, 1.65));
  float sunHaze = pow(max(dot(-V, L), 0.0), 5.0) * 0.25;
  vec3 horizonFogColor = mix(skyHorizon, sunColor, sunHaze * (1.0 - clamp(L.y, 0.0, 1.0)));
  return mix(color, horizonFogColor, clamp(fogFactor, 0.0, 1.0));
}
`;

// ============================================================================
// 1. PHOTOREALISTIC SAND, WET-SWASH & LAGOON CAUSTICS SHADER
// ============================================================================

const SAND_VERTEX_SHADER = /* glsl */ `
attribute vec3 aSandData; // x: inlandDist, y: vegMask, z: coralMask

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vSandData;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vSandData = aSandData;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const SAND_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uShoreZ;
uniform float uIsLagoon;
uniform vec2 uWindDir;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;
uniform vec3 uDrySandColor;
uniform vec3 uBrightDuneColor;
uniform vec3 uTroughSandColor;
uniform vec3 uWetSandColor;
uniform vec3 uScrubSandColor;
uniform vec3 uSubmergedColor;
uniform vec3 uCoralColor;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vSandData;

${GLSL_NOISE_AND_FOG}

// Dual-layer animated underwater caustic shimmer for Lagoon Reef floor
float causticPattern(vec2 xz, float time) {
  vec2 p1 = xz * 0.68 + vec2(time * 0.26, -time * 0.19);
  vec2 p2 = xz * 0.94 + vec2(-time * 0.22, time * 0.29) + vec2(4.7, 9.2);
  float c1 = abs(sin(p1.x + sin(p1.y * 1.15 + time * 0.5)) * cos(p1.y + cos(p1.x * 0.95 - time * 0.4)));
  float c2 = abs(sin(p2.x - cos(p2.y * 1.1 - time * 0.45)) * cos(p2.y + sin(p2.x * 1.2 + time * 0.35)));
  float net = pow(1.0 - min(c1, c2), 3.4);
  return clamp(net, 0.0, 1.0);
}

void main() {
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);
  vec3 L = normalize(uSunDir);
  vec3 baseN = normalize(vNormal);

  float y = vWorldPos.y;
  float inland = vSandData.x;
  float vegMask = vSandData.y;
  float coralMask = vSandData.z;

  // --- Wind-aligned procedural sand ripples & fine dune micro-relief ---
  vec2 wDir = normalize(uWindDir + vec2(1e-5, 0.0));
  vec2 wPerp = vec2(-wDir.y, wDir.x);
  float uAlong = dot(vWorldPos.xz, wDir);
  float uAcross = dot(vWorldPos.xz, wPerp);

  float detailFade = 1.0 - smoothstep(22.0, 210.0, camDist);
  float macroNoise = fbm2(vWorldPos.xz * 0.032 + vec2(3.1, 7.4));
  float midNoise = fbm2(vWorldPos.xz * 0.14 - vec2(5.2, 1.8));

  // Asymmetric wind-carved sand ripples perpendicular to wind
  float rippleWarp = macroNoise * 3.8 + midNoise * 1.4;
  float ripplePhase1 = uAlong * 4.4 + rippleWarp;
  float ripplePhase2 = uAlong * 10.5 - rippleWarp * 0.6 + uAcross * 0.8;
  float dRipple1 = cos(ripplePhase1) * 0.095 + cos(ripplePhase1 * 2.0 + 0.6) * 0.035;
  float dRipple2 = cos(ripplePhase2) * 0.038;

  vec3 fineGrain = noiseGrad(vWorldPos.xz * 4.2);
  vec2 localGrad = vec2(dRipple1 + dRipple2, fineGrain.y * 0.045) + fineGrain.yz * 0.04;
  vec2 worldGrad = (wDir * localGrad.x + wPerp * localGrad.y) * detailFade;
  vec3 dryN = normalize(vec3(baseN.x - worldGrad.x, baseN.y, baseN.z - worldGrad.y));

  // --- Animated Wet-Sand Mirror Swash Zone (y = -0.35m .. 0.85m) ---
  float shoreZoneMask = 1.0 - smoothstep(14.0, 32.0, inland);
  float swashNoise = fbm2(vWorldPos.xz * 0.12 + vec2(uTime * 0.035, 0.0));
  float swashSurge = sin(uTime * 1.35 + vWorldPos.x * 0.07) * 0.55
                   + sin(uTime * 0.74 - vWorldPos.x * 0.028 + 1.2) * 0.28
                   + (swashNoise - 0.5) * 0.48;
  float swashHeight = 0.22 + 0.19 * swashSurge;

  // Active advancing/receding thin water film
  float waterSheet = (1.0 - smoothstep(swashHeight - 0.07, swashHeight + 0.06, y))
                   * smoothstep(-0.48, -0.04, y)
                   * shoreZoneMask;

  // Capillary darkened wet-sand band (stays mirror-damp between waves up to ~0.85m)
  float dampTop = 0.76 + swashSurge * 0.10 + (midNoise - 0.5) * 0.16;
  float dampSand = (1.0 - smoothstep(0.16, dampTop, y))
                 * smoothstep(-0.55, -0.05, y)
                 * shoreZoneMask;

  // Wet sand flattens micro-ripples into a smooth reflective mirror film
  float wetFlatten = clamp(dampSand * 0.68 + waterSheet * 0.30, 0.0, 0.94);
  vec3 N = normalize(mix(dryN, baseN, wetFlatten));

  float NdotL = max(dot(N, L), 0.0);
  float NdotV = clamp(dot(N, V), 0.0, 1.0);

  // --- Albedo Composition ---
  // Warm golden windward dune faces vs cooler soft-umber/peach ambient troughs
  float windwardFace = clamp(dot(baseN.xz, -wDir) * 0.5 + 0.5, 0.0, 1.0);
  float crestFactor = smoothstep(1.4, 11.0, y);

  vec3 dryAlbedo = mix(uTroughSandColor, uDrySandColor, 0.42 + 0.58 * windwardFace);
  dryAlbedo = mix(dryAlbedo, uBrightDuneColor, crestFactor * (0.45 + 0.35 * macroNoise));
  // Natural subtle micro-tonal warmth variation
  dryAlbedo *= (0.93 + 0.14 * midNoise);
  // Dune vegetation root-sand tint on high inland dunes
  dryAlbedo = mix(dryAlbedo, uScrubSandColor, vegMask * 0.58);

  // Transition dry -> darkened wet sand -> submerged seabed
  vec3 albedo = mix(dryAlbedo, uWetSandColor, dampSand * 0.92);

  if (y < 0.0) {
    float subT = smoothstep(0.0, -0.55, y);
    vec3 seabedCol = mix(uSubmergedColor, uCoralColor, coralMask);
    albedo = mix(albedo, seabedCol, subT);
  }

  // --- Physically Grounded Coastal Lighting ---
  // Soft wrap diffuse prevents harsh black terminator on golden sand
  float wrapDiff = clamp((dot(N, L) + 0.18) / 1.18, 0.0, 1.0);
  vec3 skyAmb = mix(uSkyHorizon * 0.56, uSkyZenith * 0.44, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 groundBounce = uDrySandColor * 0.24 * (1.0 - clamp(N.y, 0.0, 1.0));
  vec3 directLight = uSunColor * wrapDiff * (0.92 + 0.22 * smoothstep(0.05, 0.5, L.y));

  vec3 litColor = albedo * (skyAmb + groundBounce + directLight);

  // --- Underwater Caustics for Lagoon Reef ---
  if (uIsLagoon > 0.5 && y < -0.02) {
    float depth = max(-y, 0.0);
    float causticFade = exp(-depth * 0.26) * (1.0 - smoothstep(40.0, 260.0, camDist)) * smoothstep(0.08, 0.45, L.y);
    float caustics = causticPattern(vWorldPos.xz, uTime);
    litColor += vec3(0.45, 0.95, 0.92) * uSunColor * caustics * causticFade * (0.42 - coralMask * 0.22);
  }

  // --- Wet-Sand Schlick Fresnel Sky Reflection & Crisp Sun Specular Sheen ---
  float wetGloss = clamp(dampSand * 0.72 + waterSheet * 0.42, 0.0, 1.0);
  if (wetGloss > 0.005) {
    vec3 R = reflect(-V, N);
    vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(clamp(R.y, 0.0, 1.0), 0.55));
    float sunHalo = pow(max(dot(R, L), 0.0), 14.0);
    skyRefl += uSunColor * sunHalo * 0.36;

    float fresnel = clamp(0.025 + 0.90 * pow(1.0 - NdotV, 5.0), 0.025, 0.88) * wetGloss;
    litColor = mix(litColor, skyRefl, fresnel * 0.78);

    float wetRough = mix(0.22, 0.055, waterSheet);
    float wetSpec = ggxSpecular(N, V, L, wetRough) * wetGloss * (0.45 + 0.75 * waterSheet);
    litColor += uSunColor * wetSpec * NdotL * smoothstep(0.0, 0.14, L.y);
  }

  // --- Delicate Lacy Swash Meniscus Foam Line ---
  float swashDist = abs(y - swashHeight);
  float foamLace = fbm2(vWorldPos.xz * 1.45 - uWindDir * uTime * 0.18);
  float swashLine = smoothstep(0.065, 0.0, swashDist) * shoreZoneMask * smoothstep(-0.15, 0.05, y);
  float swashFoam = swashLine * smoothstep(0.32, 0.66, foamLace + 0.18) * (1.0 - smoothstep(80.0, 320.0, camDist));
  vec3 foamColor = mix(uSkyHorizon * 0.82, vec3(0.98, 0.98, 0.96), 0.6 + 0.4 * NdotL);
  litColor = mix(litColor, foamColor, swashFoam * 0.72);

  // --- Fine Dry Quartz Grain Micro-Sparkle ---
  float sparkleFade = (1.0 - smoothstep(6.0, 44.0, camDist)) * (1.0 - wetGloss) * smoothstep(0.15, 0.75, NdotL);
  if (sparkleFade > 0.005) {
    vec2 cell = floor(vWorldPos.xz * 28.0);
    float rnd = hash21(cell);
    vec3 grainDir = normalize(vec3((rnd - 0.5) * 1.4, 1.0, (hash21(cell + 17.3) - 0.5) * 1.4));
    vec3 H = normalize(V + L);
    float glint = pow(max(dot(grainDir, H), 0.0), 96.0);
    litColor += uSunColor * glint * sparkleFade * 0.75;
  }

  vec3 finalColor = applyOceanHorizonFog(litColor, camDist, V, L, uSkyHorizon, uSunColor);
  gl_FragColor = vec4(finalColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// 2. STRATIFIED VOLCANIC BASALT CLIFF & WET SPLASH-ZONE SHADER
// ============================================================================

const CLIFF_VERTEX_SHADER = /* glsl */ `
attribute float aInland;
varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vInland;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vInland = aInland;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const CLIFF_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vInland;

${GLSL_NOISE_AND_FOG}

void main() {
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);
  vec3 L = normalize(uSunDir);
  vec3 baseN = normalize(vNormal);

  float y = vWorldPos.y;
  float detailFade = 1.0 - smoothstep(35.0, 320.0, camDist);

  // Procedural stratified rock normal detail
  vec3 strataN = noiseGrad(vec2(vWorldPos.x * 0.16 + vWorldPos.z * 0.12, y * 0.55));
  vec3 crackN = noiseGrad(vWorldPos.xz * 0.45 + vec2(y * 0.25, -y * 0.18));
  vec3 pertN = normalize(baseN + vec3(strataN.y * 0.22 + crackN.y * 0.14, strataN.z * 0.18, crackN.z * 0.18) * detailFade);

  // Animated wet splash zone at the cliff base (y < 3.4m)
  float surge = sin(uTime * 1.15 + vWorldPos.x * 0.06) * 0.45 + 0.5;
  float wetMask = 1.0 - smoothstep(0.6, 3.2 + surge * 0.55, y);

  vec3 N = normalize(mix(pertN, baseN, wetMask * 0.45));
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = clamp(dot(N, V), 0.0, 1.0);

  // Basalt strata palette
  vec3 colWetBasalt = vec3(0.028, 0.034, 0.044);
  vec3 colDarkBasalt = vec3(0.068, 0.076, 0.092);
  vec3 colStrataLight = vec3(0.175, 0.182, 0.198);
  vec3 colWarmMineral = vec3(0.195, 0.148, 0.118);
  vec3 colMoss = vec3(0.095, 0.148, 0.068);
  vec3 colHeather = vec3(0.145, 0.165, 0.085);

  float strataNoise = fbm2(vec2(vWorldPos.x * 0.025 + vWorldPos.z * 0.02, y * 0.05));
  float strataBand = 0.5 + 0.5 * sin(y * 0.92 + strataNoise * 4.2);
  float steepness = 1.0 - smoothstep(0.42, 0.84, baseN.y);

  vec3 rock = mix(colDarkBasalt, colStrataLight, strataBand * (0.45 + 0.25 * (1.0 - steepness)));
  float warmStreak = smoothstep(0.48, 0.82, fbm2(vec2(vWorldPos.x * 0.018 + 6.3, y * 0.085)));
  rock = mix(rock, colWarmMineral, warmStreak * (0.28 + 0.24 * steepness));

  // Coastal moss & hardy heather on flatter ledges and plateaus
  float ledgeFlat = smoothstep(0.56, 0.86, baseN.y);
  float mossPatch = fbm2(vWorldPos.xz * 0.055 + vec2(2.1, 4.7));
  float mossMask = ledgeFlat * smoothstep(10.0, 28.0, y) * smoothstep(12.0, 38.0, vInland) * (0.55 + 0.45 * mossPatch);
  vec3 vegCol = mix(colMoss, colHeather, smoothstep(0.45, 0.78, mossPatch));
  rock = mix(rock, vegCol, clamp(mossMask * 0.82, 0.0, 0.88));

  // Darken wet surf-splashed basalt base
  vec3 albedo = mix(rock, colWetBasalt, wetMask * 0.88);

  vec3 skyAmb = mix(uSkyHorizon * 0.42, uSkyZenith * 0.36, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 litColor = albedo * (skyAmb + uSunColor * NdotL * 1.12);

  // Glossy wet-rock Fresnel reflection & ocean-spray specular sheen
  if (wetMask > 0.01) {
    vec3 R = reflect(-V, N);
    vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(clamp(R.y, 0.0, 1.0), 0.55));
    float fresnel = (0.04 + 0.84 * pow(1.0 - NdotV, 5.0)) * wetMask;
    litColor = mix(litColor, skyRefl, fresnel * 0.62);
    float wetSpec = ggxSpecular(N, V, L, 0.14) * wetMask * 0.85;
    litColor += uSunColor * wetSpec * NdotL * smoothstep(0.0, 0.12, L.y);
  }

  vec3 finalColor = applyOceanHorizonFog(litColor, camDist, V, L, uSkyHorizon, uSunColor);
  gl_FragColor = vec4(finalColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// 3. DISTANT COASTAL MOUNTAINS / HEADLANDS AERIAL-PERSPECTIVE SHADER
// ============================================================================

const MOUNTAIN_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  #ifdef USE_COLOR
    vColor = color;
  #else
    vColor = vec3(0.32, 0.36, 0.38);
  #endif
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const MOUNTAIN_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;
uniform float uHazeBoost;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;

${GLSL_NOISE_AND_FOG}

void main() {
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);
  vec3 L = normalize(uSunDir);
  vec3 N = normalize(vNormal);

  float NdotL = max(dot(N, L), 0.0);
  vec3 skyAmb = mix(uSkyHorizon * 0.50, uSkyZenith * 0.42, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 lit = vColor * (skyAmb + uSunColor * NdotL * 0.95);

  // Extra gentle aerial perspective for distant silhouettes so they sit softly in marine haze
  float aerial = clamp(1.0 - exp(-pow(camDist * (0.00142 * uHazeBoost), 1.55)), 0.0, 0.94);
  float sunHaze = pow(max(dot(-V, L), 0.0), 5.0) * 0.25;
  vec3 hazeColor = mix(uSkyHorizon, uSunColor, sunHaze * (1.0 - clamp(L.y, 0.0, 1.0)));
  vec3 finalColor = mix(lit, hazeColor, aerial);

  gl_FragColor = vec4(finalColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// 4. WIND-SWAYING MARRAM DUNE GRASS & PALM FROND INSTANCED SHADER
// ============================================================================

const FOLIAGE_SWAY_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindKnots;
uniform float uSwayAmp;
uniform float uMaxHeight;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;
varying float vTipMask;

void main() {
  vec3 pos = position;
  vec3 norm = normal;

  #ifdef USE_INSTANCING
    vec4 instOrigin = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(pos, 1.0);
    vec3 worldNorm = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * norm);
  #else
    vec4 instOrigin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    vec3 worldNorm = normalize(mat3(modelMatrix) * norm);
  #endif

  float heightRatio = clamp(pos.y / max(uMaxHeight, 0.01), 0.0, 1.15);
  float bend = heightRatio * heightRatio;

  float windStrength = clamp(uWindKnots / 20.0, 0.25, 2.2);
  float phase = instOrigin.x * 0.19 + instOrigin.z * 0.23;
  float gust = sin(uTime * (2.1 + windStrength * 0.85) + phase) * 0.55
             + sin(uTime * 4.3 + phase * 1.9) * 0.25;

  // Steady downwind lean + dynamic wind-gust flutter
  vec2 wDir = normalize(uWindDir + vec2(1e-5, 0.0));
  vec2 wPerp = vec2(-wDir.y, wDir.x);
  float leanAmt = (0.38 + 0.62 * gust) * uSwayAmp * windStrength * bend;
  float crossFlutter = sin(uTime * 3.2 + phase * 2.3) * 0.22 * uSwayAmp * windStrength * bend;

  worldPos.x += wDir.x * leanAmt + wPerp.x * crossFlutter;
  worldPos.z += wDir.y * leanAmt + wPerp.y * crossFlutter;
  worldPos.y -= abs(leanAmt) * 0.22;

  vWorldPos = worldPos.xyz;
  vNormal = worldNorm;
  vTipMask = heightRatio;

  vec3 col = vec3(1.0);
  #ifdef USE_COLOR
    col *= color;
  #endif
  #ifdef USE_INSTANCING_COLOR
    col *= instanceColor;
  #endif
  vColor = col;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const FOLIAGE_SWAY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;
varying float vTipMask;

${GLSL_NOISE_AND_FOG}

void main() {
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);
  vec3 L = normalize(uSunDir);
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;

  float NdotL = max(dot(N, L), 0.0);
  // Warm backlit foliage translucency when sunlight filters through grass & palm fronds
  float backLight = pow(clamp(dot(-V, L), 0.0, 1.0), 3.0) * (0.35 + 0.65 * vTipMask);

  vec3 skyAmb = mix(uSkyHorizon * 0.45, uSkyZenith * 0.35, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 lit = vColor * (skyAmb + uSunColor * (0.28 + 0.85 * NdotL))
           + vColor * uSunColor * backLight * 0.55;

  vec3 finalColor = applyOceanHorizonFog(lit, camDist, V, L, uSkyHorizon, uSunColor);
  gl_FragColor = vec4(finalColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// 5. DYNAMIC FLUTTERING BEACH FEATHER-FLAG SHADER
// ============================================================================

const FLAG_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform float uWindKnots;
uniform float uPhase;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormal;

void main() {
  vUv = uv;
  vec3 pos = position;

  // uv.x = 0 along pole sleeve (anchored), uv.x = 1 at free fluttering trailing edge
  float flutterMask = smoothstep(0.04, 1.0, uv.x);
  float windFactor = clamp(uWindKnots / 18.0, 0.3, 2.4);
  float speed = 6.5 + windFactor * 4.8;

  float wave1 = sin(uv.x * 7.2 - uTime * speed + uPhase + uv.y * 1.8);
  float wave2 = sin(uv.x * 13.5 - uTime * (speed * 1.45) + uPhase * 1.7 - uv.y * 2.4) * 0.38;
  float amp = (0.09 + 0.09 * windFactor) * flutterMask * (0.55 + 0.45 * uv.x);

  pos.z += (wave1 + wave2) * amp;
  // Subtle chord shortening as fabric ripples
  pos.x -= abs(wave1) * amp * 0.16;

  // Approximate rippled normal for crisp sunlight highlights across fabric folds
  float dWaveDx = cos(uv.x * 7.2 - uTime * speed + uPhase + uv.y * 1.8) * 7.2 * amp * 0.35;
  vec3 localN = normalize(vec3(-dWaveDx, 0.0, 1.0));

  vec4 worldPos = modelMatrix * vec4(pos, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(mat3(modelMatrix) * localN);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const FLAG_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uPrimaryColor;
uniform vec3 uAccentColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormal;

${GLSL_NOISE_AND_FOG}

void main() {
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);
  vec3 L = normalize(uSunDir);
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;

  // Crisp kite-school diagonal graphic stripe
  float diag = vUv.y - vUv.x * 0.42;
  float stripe = smoothstep(0.36, 0.38, diag) * (1.0 - smoothstep(0.56, 0.58, diag));
  float sleeve = 1.0 - smoothstep(0.05, 0.08, vUv.x);

  vec3 fabric = mix(uPrimaryColor, uAccentColor, stripe);
  fabric = mix(fabric, vec3(0.05, 0.06, 0.08), sleeve * 0.85);

  float NdotL = max(dot(N, L), 0.0);
  float backLight = pow(clamp(dot(-V, L), 0.0, 1.0), 2.2) * 0.45 + 0.18;
  vec3 skyAmb = mix(uSkyHorizon * 0.52, uSkyZenith * 0.40, 0.4);
  vec3 lit = fabric * (skyAmb + uSunColor * (0.28 + 0.82 * NdotL + backLight * 0.55));

  vec3 finalColor = applyOceanHorizonFog(lit, camDist, V, L, uSkyHorizon, uSunColor);
  gl_FragColor = vec4(finalColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// COASTLINE MESH CLASS
// ============================================================================

interface DynamicFlagPivot {
  pivot: THREE.Object3D;
  yawOffset: number;
  wobblePhase: number;
}

interface ParkedKitePalette {
  canopy: string;
  accent: string;
  leadingEdge: string;
}

const PARKED_KITE_PALETTES: ParkedKitePalette[] = [
  // Stealth Black
  { canopy: '#1b1f26', accent: '#22d3ee', leadingEdge: '#111419' },
  // Core Yellow
  { canopy: '#facc15', accent: '#f8fafc', leadingEdge: '#1e293b' },
  // Sunset Coral
  { canopy: '#f97352', accent: '#fde68a', leadingEdge: '#27232a' },
  // Glacier Ice
  { canopy: '#7dd3fc', accent: '#f8fafc', leadingEdge: '#0f2942' },
];

export class CoastlineMesh {
  public readonly group: THREE.Group = new THREE.Group();

  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private shaderMaterials: THREE.ShaderMaterial[] = [];
  private windFlagPivots: DynamicFlagPivot[] = [];
  private lighthouseBeaconMat: THREE.MeshBasicMaterial | null = null;
  private disposed = false;

  // Cached atmosphere state so rebuildForSpot() immediately inherits the latest sky/wind if available
  private currentTime = 0;
  private currentWindDirRad = -0.22;
  private currentWindKnots = 20;
  private readonly currentSunDir = new THREE.Vector3(0.4, 0.5, -0.75).normalize();
  private readonly currentSunColor = new THREE.Color('#ffefd1');
  private readonly currentSkyHorizon = new THREE.Color('#b5d6e6');
  private readonly currentSkyZenith = new THREE.Color('#1a5ba8');

  constructor(initialSpot?: SpotConfig) {
    this.group.name = 'CoastlineGroup';
    if (initialSpot) {
      this.rebuildForSpot(initialSpot);
    }
  }

  public rebuildForSpot(spot: SpotConfig): void {
    if (this.disposed) return;
    this.clearCurrent();

    const atmo = deriveSpotAtmosphere(spot);
    this.currentSunDir.copy(atmo.sunDir);
    this.currentSunColor.copy(atmo.sunColor);
    this.currentSkyHorizon.copy(atmo.skyHorizon);
    this.currentSkyZenith.copy(atmo.skyZenith);
    this.currentWindDirRad = spot.windDirectionRad;
    this.currentWindKnots = spot.defaultWindKnots;

    if (spot.id === 'sandy-beach') {
      this.buildSandyBeach(spot);
    } else if (spot.id === 'rocky-coast') {
      this.buildRockyCoast(spot);
    } else {
      this.buildLagoonReef(spot);
    }

    // Orient flags & sync all shader uniforms immediately for frame 0
    this.syncDynamicState();
  }

  public update(
    time: number,
    windDirRad: number,
    windKnots: number,
    sunDir: THREE.Vector3,
    skyHorizon: THREE.Color,
    skyZenith: THREE.Color
  ): void {
    if (this.disposed) return;

    this.currentTime = time;
    this.currentWindDirRad = windDirRad;
    this.currentWindKnots = windKnots;
    this.currentSunDir.copy(sunDir).normalize();
    this.currentSkyHorizon.copy(skyHorizon);
    this.currentSkyZenith.copy(skyZenith);

    this.syncDynamicState();
  }

  private syncDynamicState(): void {
    const wx = Math.cos(this.currentWindDirRad);
    const wz = Math.sin(this.currentWindDirRad);

    for (const mat of this.shaderMaterials) {
      const u = mat.uniforms;
      if (u.uTime) u.uTime.value = this.currentTime;
      if (u.uWindKnots) u.uWindKnots.value = this.currentWindKnots;
      if (u.uWindDir) (u.uWindDir.value as THREE.Vector2).set(wx, wz);
      if (u.uSunDir) (u.uSunDir.value as THREE.Vector3).copy(this.currentSunDir);
      if (u.uSunColor) (u.uSunColor.value as THREE.Color).copy(this.currentSunColor);
      if (u.uSkyHorizon) (u.uSkyHorizon.value as THREE.Color).copy(this.currentSkyHorizon);
      if (u.uSkyZenith) (u.uSkyZenith.value as THREE.Color).copy(this.currentSkyZenith);
    }

    // Stream beach flags & windsock dynamically along windDirectionRad
    // Local +X rotated by rotation.y = -windDirRad aligns with (cos(windDirRad), 0, sin(windDirRad))
    const gustAmt = THREE.MathUtils.clamp(this.currentWindKnots / 25, 0.2, 1.4) * 0.085;
    for (const item of this.windFlagPivots) {
      const wobble = Math.sin(this.currentTime * 2.6 + item.wobblePhase) * gustAmt;
      item.pivot.rotation.y = -this.currentWindDirRad + item.yawOffset + wobble;
    }

    // Subtle warm rotating-beam pulse for the Rocky Coast lighthouse beacon
    if (this.lighthouseBeaconMat) {
      const pulse = 0.72 + 0.28 * Math.pow(0.5 + 0.5 * Math.sin(this.currentTime * 1.45), 3.0);
      this.lighthouseBeaconMat.color.setRGB(1.0 * pulse, 0.91 * pulse, 0.62 * pulse);
    }
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    if (mat instanceof THREE.ShaderMaterial) {
      this.shaderMaterials.push(mat);
    }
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
    this.shaderMaterials = [];
    this.windFlagPivots = [];
    this.lighthouseBeaconMat = null;
  }

  // ==========================================================================
  // SPOT 1: SANDY BEACH (FLAGSHIP COASTAL ENVIRONMENT)
  // ==========================================================================
  private buildSandyBeach(spot: SpotConfig): void {
    const shoreZ = spot.shoreZ;
    const widthX = 3200; // ±1600m so rider never runs out of beach
    const zMin = shoreZ - 260;
    const zMax = shoreZ + 20;
    const depthZ = zMax - zMin;
    const segX = 180;
    const segZ = 56;

    const geo = this.trackGeometry(new THREE.PlaneGeometry(widthX, depthZ, segX, segZ));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const sandData = new Float32Array(pos.count * 3);

    const shoreCurveAt = (wx: number): number => {
      // Gentle natural bay curve with coves further out, aligned tightly near center
      const centerCalm = 0.45 + 0.55 * smoothstep(90, 420, Math.abs(wx));
      return (
        (Math.sin(wx * 0.0034) * 5.2 +
          Math.cos(wx * 0.0085 + 0.5) * 2.1 +
          Math.sin(wx * 0.019) * 0.65) *
        centerCalm
      );
    };

    const heightAt = (wx: number, wz: number): number => {
      const shoreCurve = shoreCurveAt(wx);
      const inland = shoreZ + shoreCurve - wz; // positive inland, negative offshore

      if (inland <= 0) {
        return inland * spot.seabedSlope * 1.15;
      }

      // Smooth wet foreshore swash slope -> dry kite-launch beach berm -> sculpted rolling dunes
      const foreshore = Math.min(inland, 14) * 0.092;
      const berm = smoothstep(8, 28, inland) * 1.15;

      // Rolling wind-carved multi-octave coastal dunes
      const duneMask = smoothstep(20, 82, inland);
      const primaryDunes = fbm2D(wx * 0.0105 + 4.1, wz * 0.019 + 1.7, 4);
      // Wind-sculpted asymmetric dune crests
      const crestWave = Math.pow(
        Math.max(0, 1.0 - Math.abs(fbm2D(wx * 0.0055 - 2.3, wz * 0.011 + 5.2, 3) - 0.5) * 2.1),
        1.5
      );
      const backRise = smoothstep(75, 240, inland) * 7.5;
      const duneHeight = duneMask * (primaryDunes * 12.8 + crestWave * 8.2 + backRise);

      return foreshore + berm + duneHeight;
    };

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + (zMin + zMax) * 0.5;
      const y = heightAt(lx, wz);
      pos.setXYZ(i, lx, y, wz);

      const inland = shoreZ + shoreCurveAt(lx) - wz;
      const vegNoise = fbm2D(lx * 0.028 + 1.7, wz * 0.028 - 3.2, 3);
      const vegMask = smoothstep(0.46, 0.76, vegNoise) * smoothstep(2.4, 7.2, y);

      sandData[i * 3] = inland;
      sandData[i * 3 + 1] = vegMask;
      sandData[i * 3 + 2] = 0;
    }

    geo.setAttribute('aSandData', new THREE.BufferAttribute(sandData, 3));
    geo.computeVertexNormals();

    const sandMat = this.createSandMaterial(spot, {
      isLagoon: false,
      drySand: '#e2c48c',
      brightDune: '#f0dab0',
      troughSand: '#b99c74',
      wetSand: '#755c3c',
      scrubSand: '#a59a6e',
      submerged: '#617a6c',
      coral: '#3b5f5c',
    });

    const beachMesh = new THREE.Mesh(geo, sandMat);
    beachMesh.receiveShadow = true;
    this.group.add(beachMesh);

    // 1. Lush Wind-Swaying Marram Dune Grass (Instanced multi-blade tufts)
    this.addMarramDuneGrass(shoreZ, shoreCurveAt, heightAt);

    // 2. 4 Parked LEI Kites resting on the dry kite beach (Tarifa / Cape Town vibe)
    this.addParkedBeachKites(shoreZ, shoreCurveAt, heightAt, [
      { x: -72, inland: 18.5, palette: PARKED_KITE_PALETTES[0]!, yawBias: 0.14 },
      { x: -16, inland: 16.5, palette: PARKED_KITE_PALETTES[1]!, yawBias: -0.08 },
      { x: 46, inland: 19.0, palette: PARKED_KITE_PALETTES[2]!, yawBias: 0.10 },
      { x: 112, inland: 17.5, palette: PARKED_KITE_PALETTES[3]!, yawBias: -0.15 },
    ]);

    // 3. Dynamic Fluttering Beach Feather-Flags along the upper kite beach
    this.addBeachWindFlags(shoreZ, shoreCurveAt, heightAt);

    // 4. Weathered Wooden Dune Fence Posts + Sun-Bleached Driftwood Logs
    this.addDuneFenceAndDriftwood(shoreZ, shoreCurveAt, heightAt);

    // 5. Sleek Minimalist Wooden Kite-Club Beach Shack / Lifeguard Tower on the upper dune
    this.addKiteClubBeachShack(26, shoreZ + shoreCurveAt(26) - 31, heightAt);

    // 6. Layered Coastal Mountain Silhouette + Sweeping Far Headlands
    this.addCoastalMountainRange(shoreZ - 470, '#5a6168', '#747269', '#4c5b4b', 1.15);
    this.addAtmosphericHeadland(-780, shoreZ - 26, 260, 56, 165, '#4b5560');
    this.addAtmosphericHeadland(810, shoreZ - 18, 285, 64, 175, '#46505c');
  }

  private createSandMaterial(
    spot: SpotConfig,
    palette: {
      isLagoon: boolean;
      drySand: string;
      brightDune: string;
      troughSand: string;
      wetSand: string;
      scrubSand: string;
      submerged: string;
      coral: string;
    }
  ): THREE.ShaderMaterial {
    return this.trackMaterial(
      new THREE.ShaderMaterial({
        vertexShader: SAND_VERTEX_SHADER,
        fragmentShader: SAND_FRAGMENT_SHADER,
        uniforms: {
          uTime: { value: this.currentTime },
          uShoreZ: { value: spot.shoreZ },
          uIsLagoon: { value: palette.isLagoon ? 1.0 : 0.0 },
          uWindDir: { value: new THREE.Vector2(Math.cos(this.currentWindDirRad), Math.sin(this.currentWindDirRad)) },
          uSunDir: { value: this.currentSunDir.clone() },
          uSunColor: { value: this.currentSunColor.clone() },
          uSkyHorizon: { value: this.currentSkyHorizon.clone() },
          uSkyZenith: { value: this.currentSkyZenith.clone() },
          uDrySandColor: { value: new THREE.Color(palette.drySand) },
          uBrightDuneColor: { value: new THREE.Color(palette.brightDune) },
          uTroughSandColor: { value: new THREE.Color(palette.troughSand) },
          uWetSandColor: { value: new THREE.Color(palette.wetSand) },
          uScrubSandColor: { value: new THREE.Color(palette.scrubSand) },
          uSubmergedColor: { value: new THREE.Color(palette.submerged) },
          uCoralColor: { value: new THREE.Color(palette.coral) },
        },
        side: THREE.FrontSide,
      })
    );
  }

  /**
   * Builds a multi-blade curved marram dune grass tuft geometry (11 tapered arching blades)
   * and instances ~460 natural botanical clumps along the dune crests with wind-sway vertex shader.
   */
  private addMarramDuneGrass(
    shoreZ: number,
    shoreCurveAt: (x: number) => number,
    heightAt: (x: number, z: number) => number
  ): void {
    const tuftGeo = this.createMarramTuftGeometry();
    const grassMat = this.trackMaterial(
      new THREE.ShaderMaterial({
        vertexShader: FOLIAGE_SWAY_VERTEX_SHADER,
        fragmentShader: FOLIAGE_SWAY_FRAGMENT_SHADER,
        uniforms: {
          uTime: { value: this.currentTime },
          uWindDir: { value: new THREE.Vector2(Math.cos(this.currentWindDirRad), Math.sin(this.currentWindDirRad)) },
          uWindKnots: { value: this.currentWindKnots },
          uSwayAmp: { value: 0.24 },
          uMaxHeight: { value: 1.05 },
          uSunDir: { value: this.currentSunDir.clone() },
          uSunColor: { value: this.currentSunColor.clone() },
          uSkyHorizon: { value: this.currentSkyHorizon.clone() },
          uSkyZenith: { value: this.currentSkyZenith.clone() },
        },
        vertexColors: true,
        side: THREE.DoubleSide,
      })
    );

    const rng = mulberry32(42107);
    const tuftCount = 460;
    const tufts = new THREE.InstancedMesh(tuftGeo, grassMat, tuftCount);

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    let placed = 0;
    let attempts = 0;

    while (placed < tuftCount && attempts < tuftCount * 8) {
      attempts++;
      // Concentrate denser detail within ±380m of kite beach, sparser out to ±820m
      const nearZone = rng() < 0.72;
      const wx = (rng() * 2 - 1) * (nearZone ? 380 : 820);
      const inland = 24 + rng() * 145;
      const wz = shoreZ + shoreCurveAt(wx) - inland;
      const wy = heightAt(wx, wz);

      // Keep clear of the beach shack footprint
      if (Math.abs(wx - 26) < 9 && Math.abs(inland - 31) < 9) continue;
      if (wy < 2.2) continue;

      // Cluster naturally along dune ridges & grass patches
      const patch = fbm2D(wx * 0.032 + 2.4, wz * 0.032 - 1.1, 3);
      if (patch < 0.36 && rng() < 0.75) continue;

      const scaleXZ = 0.75 + rng() * 1.25;
      const scaleY = 0.65 + rng() * 0.95;
      dummy.position.set(wx, wy - 0.08, wz);
      dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      dummy.updateMatrix();
      tufts.setMatrixAt(placed, dummy.matrix);

      // Natural golden-olive / sage coastal marram variation
      tint.setHSL(0.18 + rng() * 0.08, 0.28 + rng() * 0.16, 0.36 + rng() * 0.16);
      tufts.setColorAt(placed, tint);
      placed++;
    }

    tufts.count = placed;
    tufts.instanceMatrix.needsUpdate = true;
    if (tufts.instanceColor) tufts.instanceColor.needsUpdate = true;
    this.group.add(tufts);
  }

  private createMarramTuftGeometry(): THREE.BufferGeometry {
    const blades = 11;
    const segs = 3; // 3 vertical segments per arching blade
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const rootCol = new THREE.Color('#5a5836');
    const midCol = new THREE.Color('#6f8048');
    const tipCol = new THREE.Color('#b8ab69');
    const tmpCol = new THREE.Color();

    const rng = mulberry32(8831);
    let vertOffset = 0;

    for (let b = 0; b < blades; b++) {
      const angle = (b / blades) * Math.PI * 2 + (rng() - 0.5) * 0.45;
      const dirX = Math.cos(angle);
      const dirZ = Math.sin(angle);
      const perpX = -dirZ;
      const perpZ = dirX;

      const rootR = 0.04 + rng() * 0.16;
      const bladeH = 0.68 + rng() * 0.42;
      const archOut = 0.24 + rng() * 0.36;
      const baseHalfW = 0.045 + rng() * 0.025;

      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const y = t * bladeH - t * t * t * 0.12;
        const r = rootR + t * t * archOut;
        const halfW = baseHalfW * (1.0 - t * 0.92);

        const cx = dirX * r;
        const cz = dirZ * r;

        tmpCol.copy(rootCol).lerp(midCol, smoothstep(0.0, 0.55, t)).lerp(tipCol, smoothstep(0.55, 1.0, t));

        // Left & right vertex of blade ribbon
        for (const side of [-1, 1]) {
          positions.push(cx + perpX * halfW * side, y, cz + perpZ * halfW * side);
          normals.push(dirX * 0.35, 0.9, dirZ * 0.35);
          colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
        }
      }

      for (let s = 0; s < segs; s++) {
        const i0 = vertOffset + s * 2;
        const i1 = i0 + 1;
        const i2 = i0 + 2;
        const i3 = i0 + 3;
        indices.push(i0, i2, i1, i1, i2, i3);
      }
      vertOffset += (segs + 1) * 2;
    }

    const geo = this.trackGeometry(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Places authentic parked inflatable LEI kites resting leading-edge-down on the dry sand.
   */
  private addParkedBeachKites(
    shoreZ: number,
    shoreCurveAt: (x: number) => number,
    heightAt: (x: number, z: number) => number,
    placements: Array<{ x: number; inland: number; palette: ParkedKitePalette; yawBias: number }>
  ): void {
    // Shared LEI kite geometries across all parked kites
    const { canopyGeo, leTubeGeo, strutsGeo } = this.createParkedLeiKiteGeometries();

    for (const p of placements) {
      const wz = shoreZ + shoreCurveAt(p.x) - p.inland;
      const wy = heightAt(p.x, wz);

      // Estimate local beach slope pitch so kite sits flush on the sand
      const hFront = heightAt(p.x, wz + 1.2);
      const hBack = heightAt(p.x, wz - 1.2);
      const slopePitch = Math.atan2(hBack - hFront, 2.4);

      const kiteGroup = new THREE.Group();
      kiteGroup.position.set(p.x, wy + 0.03, wz);
      // Park kite facing roughly into the prevailing wind (+ slight natural variance)
      kiteGroup.rotation.set(-slopePitch * 0.5, -this.currentWindDirRad + Math.PI * 0.5 + p.yawBias, 0);

      // Canopy with two-tone vertex accent
      const canopyMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: p.palette.canopy,
          roughness: 0.52,
          metalness: 0.04,
          side: THREE.DoubleSide,
        })
      );
      const leMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: p.palette.leadingEdge,
          roughness: 0.44,
          metalness: 0.08,
        })
      );
      const accentMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: p.palette.accent,
          roughness: 0.50,
          metalness: 0.04,
          side: THREE.DoubleSide,
        })
      );

      const canopy = new THREE.Mesh(canopyGeo, canopyMat);
      canopy.castShadow = true;
      canopy.receiveShadow = true;
      kiteGroup.add(canopy);

      // Center racing stripe accent overlay slightly offset above canopy
      const accentStripe = new THREE.Mesh(canopyGeo, accentMat);
      accentStripe.scale.set(0.36, 1.008, 0.96);
      accentStripe.position.set(0, 0.008, 0.02);
      kiteGroup.add(accentStripe);

      const leTube = new THREE.Mesh(leTubeGeo, leMat);
      leTube.castShadow = true;
      leTube.receiveShadow = true;
      kiteGroup.add(leTube);

      const struts = new THREE.Mesh(strutsGeo, leMat);
      struts.castShadow = true;
      kiteGroup.add(struts);

      // Small mound of sand weighting down the center leading edge (real kiter touch!)
      const sandWeightGeo = this.trackGeometry(new THREE.SphereGeometry(0.22, 8, 6));
      sandWeightGeo.scale(1.5, 0.42, 1.1);
      const sandWeightMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({ color: '#d8bc86', roughness: 0.95 })
      );
      const sandWeight = new THREE.Mesh(sandWeightGeo, sandWeightMat);
      sandWeight.position.set(0, 0.04, -0.18);
      kiteGroup.add(sandWeight);

      this.group.add(kiteGroup);
    }
  }

  private createParkedLeiKiteGeometries(): {
    canopyGeo: THREE.BufferGeometry;
    leTubeGeo: THREE.BufferGeometry;
    strutsGeo: THREE.BufferGeometry;
  } {
    // Parametric C-arch kite resting leading-edge-down (crown up, wingtips curled on sand)
    const spanSegs = 20;
    const chordSegs = 8;
    const halfSpan = 2.05;
    const archHeight = 1.22;

    const lePoint = (u: number): THREE.Vector3 => {
      // u in [-1, 1]
      const theta = u * Math.PI * 0.48;
      const x = Math.sin(theta) * halfSpan;
      const y = Math.max(0.08, Math.cos(theta) * archHeight);
      const z = (u * u) * 0.62; // swept back wingtips
      return new THREE.Vector3(x, y, z);
    };

    const tePoint = (u: number): THREE.Vector3 => {
      const le = lePoint(u);
      const chord = 1.48 * (1.0 - 0.56 * u * u);
      // Trailing edge drapes backward toward the sand
      const y = Math.max(0.04, le.y * 0.66 - 0.08);
      return new THREE.Vector3(le.x * 0.97, y, le.z + chord);
    };

    // 1. Curved Canopy Surface
    const positions: number[] = [];
    const indices: number[] = [];
    for (let iv = 0; iv <= chordSegs; iv++) {
      const v = iv / chordSegs;
      for (let iu = 0; iu <= spanSegs; iu++) {
        const u = (iu / spanSegs) * 2 - 1;
        const le = lePoint(u);
        const te = tePoint(u);
        const camber = Math.sin(v * Math.PI) * 0.14 * (1.0 - 0.45 * u * u);
        const px = THREE.MathUtils.lerp(le.x, te.x, v);
        const py = THREE.MathUtils.lerp(le.y, te.y, v) + camber;
        const pz = THREE.MathUtils.lerp(le.z, te.z, v);
        positions.push(px, py, pz);
      }
    }

    const row = spanSegs + 1;
    for (let iv = 0; iv < chordSegs; iv++) {
      for (let iu = 0; iu < spanSegs; iu++) {
        const a = iv * row + iu;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const canopyGeo = this.trackGeometry(new THREE.BufferGeometry());
    canopyGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    canopyGeo.setIndex(indices);
    canopyGeo.computeVertexNormals();

    // 2. Inflatable Leading Edge Tube
    const lePts: THREE.Vector3[] = [];
    for (let i = 0; i <= 18; i++) {
      lePts.push(lePoint((i / 18) * 2 - 1));
    }
    const leCurve = new THREE.CatmullRomCurve3(lePts);
    const leTubeGeo = this.trackGeometry(new THREE.TubeGeometry(leCurve, 22, 0.115, 8, false));

    // 3. 3 Inflatable Struts merged into one BufferGeometry
    const strutUs = [-0.52, 0.0, 0.52];
    const sPos: number[] = [];
    const sIdx: number[] = [];
    let sOffset = 0;
    for (const u of strutUs) {
      const p0 = lePoint(u);
      const p2 = tePoint(u);
      const p1 = p0.clone().lerp(p2, 0.5);
      p1.y += 0.10;
      const strutCurve = new THREE.CatmullRomCurve3([p0, p1, p2]);
      const tGeo = new THREE.TubeGeometry(strutCurve, 8, 0.055, 6, false);
      const tp = tGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < tp.count; i++) {
        sPos.push(tp.getX(i), tp.getY(i), tp.getZ(i));
      }
      const ti = tGeo.index;
      if (ti) {
        for (let i = 0; i < ti.count; i++) {
          sIdx.push(ti.getX(i) + sOffset);
        }
      }
      sOffset += tp.count;
      tGeo.dispose();
    }

    const strutsGeo = this.trackGeometry(new THREE.BufferGeometry());
    strutsGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
    strutsGeo.setIndex(sIdx);
    strutsGeo.computeVertexNormals();

    return { canopyGeo, leTubeGeo, strutsGeo };
  }

  /**
   * Builds 6 tall curved kite-school feather flags along the beach that stream dynamically
   * along windDirectionRad and flutter with windKnots & time.
   */
  private addBeachWindFlags(
    shoreZ: number,
    shoreCurveAt: (x: number) => number,
    heightAt: (x: number, z: number) => number
  ): void {
    // Sleek curved fiberglass pole (arches gracefully downwind along +X)
    const poleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.02, 2.2, 0),
      new THREE.Vector3(0.20, 3.7, 0),
      new THREE.Vector3(0.74, 4.45, 0),
      new THREE.Vector3(1.12, 4.35, 0),
    ]);
    const poleGeo = this.trackGeometry(new THREE.TubeGeometry(poleCurve, 18, 0.026, 6, false));
    const poleMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#1b2028', roughness: 0.45, metalness: 0.3 })
    );

    // Tapered feather-flag fabric silhouette hanging from the curved pole
    const flagGeo = this.trackGeometry(new THREE.PlaneGeometry(1.02, 3.15, 12, 16));
    const fp = flagGeo.attributes.position as THREE.BufferAttribute;
    const fuv = flagGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < fp.count; i++) {
      const u = fuv.getX(i); // 0 along pole, 1 at trailing edge
      const v = fuv.getY(i); // 0 bottom, 1 top
      const poleY = 1.15 + v * 3.25;
      const topArchX = Math.pow(Math.max(0, v - 0.55) / 0.45, 2.0) * 0.85;
      const widthProfile = Math.sin(Math.pow(v, 0.72) * Math.PI * 0.92) * 0.92 + 0.16;
      const x = topArchX + u * widthProfile * (1.0 - Math.pow(Math.max(0, v - 0.75) / 0.25, 1.8) * 0.78);
      const y = poleY - u * 0.18 * (1.0 - v);
      fp.setXYZ(i, x, y, 0);
    }
    flagGeo.computeVertexNormals();

    const flagSpecs = [
      { x: -102, inland: 22.0, primary: '#f97352', accent: '#fff7ed', phase: 0.4 },
      { x: -42, inland: 21.0, primary: '#0ea5e9', accent: '#f8fafc', phase: 1.9 },
      { x: 6, inland: 23.0, primary: '#eab308', accent: '#1e293b', phase: 3.1 },
      { x: 64, inland: 22.5, primary: '#14b8a6', accent: '#f8fafc', phase: 4.5 },
      { x: 132, inland: 21.5, primary: '#f43f5e', accent: '#fef3c7', phase: 5.7 },
      { x: -168, inland: 23.5, primary: '#0284c7', accent: '#fde047', phase: 2.6 },
    ];

    for (const spec of flagSpecs) {
      const wz = shoreZ + shoreCurveAt(spec.x) - spec.inland;
      const wy = heightAt(spec.x, wz);

      const pivot = new THREE.Group();
      pivot.position.set(spec.x, wy - 0.08, wz);

      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.castShadow = true;
      pivot.add(pole);

      const flagMat = this.trackMaterial(
        new THREE.ShaderMaterial({
          vertexShader: FLAG_VERTEX_SHADER,
          fragmentShader: FLAG_FRAGMENT_SHADER,
          uniforms: {
            uTime: { value: this.currentTime },
            uWindKnots: { value: this.currentWindKnots },
            uPhase: { value: spec.phase },
            uPrimaryColor: { value: new THREE.Color(spec.primary) },
            uAccentColor: { value: new THREE.Color(spec.accent) },
            uSunDir: { value: this.currentSunDir.clone() },
            uSunColor: { value: this.currentSunColor.clone() },
            uSkyHorizon: { value: this.currentSkyHorizon.clone() },
            uSkyZenith: { value: this.currentSkyZenith.clone() },
          },
          side: THREE.DoubleSide,
        })
      );

      const banner = new THREE.Mesh(flagGeo, flagMat);
      pivot.add(banner);

      this.group.add(pivot);
      this.windFlagPivots.push({
        pivot,
        yawOffset: (spec.phase % 0.14) - 0.07,
        wobblePhase: spec.phase,
      });
    }
  }

  /**
   * Weathered wooden dune conservation fence posts + rope rails + sun-bleached driftwood logs.
   */
  private addDuneFenceAndDriftwood(
    shoreZ: number,
    shoreCurveAt: (x: number) => number,
    heightAt: (x: number, z: number) => number
  ): void {
    const rng = mulberry32(73912);

    // 1. Instanced weathered driftwood-grey wooden fence posts along the dune toe
    const postGeo = this.trackGeometry(new THREE.CylinderGeometry(0.065, 0.082, 1.38, 6));
    postGeo.translate(0, 0.58, 0);
    const woodMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#8e806e',
        roughness: 0.94,
        metalness: 0.0,
      })
    );

    const postPositions: THREE.Vector3[] = [];
    // Two natural fence runs flanking the main beach access opening near x = -4..14
    const fenceRanges: Array<[number, number]> = [
      [-155, -8],
      [44, 165],
    ];
    for (const [xStart, xEnd] of fenceRanges) {
      for (let x = xStart; x <= xEnd; x += 4.6) {
        const jitterX = x + (rng() - 0.5) * 0.45;
        const inland = 26.5 + Math.sin(jitterX * 0.025) * 2.2;
        const wz = shoreZ + shoreCurveAt(jitterX) - inland;
        const wy = heightAt(jitterX, wz);
        postPositions.push(new THREE.Vector3(jitterX, wy, wz));
      }
    }

    const posts = new THREE.InstancedMesh(postGeo, woodMat, postPositions.length);
    posts.castShadow = true;
    posts.receiveShadow = true;
    const dummy = new THREE.Object3D();
    const postTint = new THREE.Color();

    for (let i = 0; i < postPositions.length; i++) {
      const p = postPositions[i]!;
      dummy.position.set(p.x, p.y - 0.12, p.z);
      dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.16);
      const s = 0.88 + rng() * 0.24;
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      posts.setMatrixAt(i, dummy.matrix);

      postTint.setHSL(0.08 + (rng() - 0.5) * 0.03, 0.12 + rng() * 0.08, 0.44 + rng() * 0.14);
      posts.setColorAt(i, postTint);
    }
    posts.instanceMatrix.needsUpdate = true;
    if (posts.instanceColor) posts.instanceColor.needsUpdate = true;
    this.group.add(posts);

    // 2. Natural coastal rope rail connecting each fence section
    const ropeMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#b4a282', roughness: 0.95 })
    );
    let idx = 0;
    for (const [xStart, xEnd] of fenceRanges) {
      const segPts: THREE.Vector3[] = [];
      for (let x = xStart; x <= xEnd; x += 4.6) {
        const p = postPositions[idx++];
        if (p) segPts.push(new THREE.Vector3(p.x, p.y + 0.92, p.z));
      }
      if (segPts.length >= 2) {
        const ropeCurve = new THREE.CatmullRomCurve3(segPts);
        const ropeGeo = this.trackGeometry(new THREE.TubeGeometry(ropeCurve, segPts.length * 4, 0.022, 5, false));
        const ropeMesh = new THREE.Mesh(ropeGeo, ropeMat);
        this.group.add(ropeMesh);
      }
    }

    // 3. Sun-bleached driftwood logs resting half-buried along the upper wrack line
    const logGeo = this.trackGeometry(new THREE.CylinderGeometry(0.14, 0.21, 3.6, 7, 5));
    logGeo.rotateZ(Math.PI * 0.5);
    const lp = logGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < lp.count; i++) {
      const lx = lp.getX(i);
      const ly = lp.getY(i);
      const lz = lp.getZ(i);
      const bend = Math.sin(lx * 0.85) * 0.16;
      const gnarl = (fbm2D(lx * 1.4, lz * 2.1, 2) - 0.5) * 0.09;
      lp.setXYZ(i, lx, ly + bend + gnarl, lz + Math.cos(lx * 0.6) * 0.11);
    }
    logGeo.computeVertexNormals();

    const driftwoodMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#b8ac98', roughness: 0.94, metalness: 0.0 })
    );
    const logCount = 16;
    const logs = new THREE.InstancedMesh(logGeo, driftwoodMat, logCount);
    logs.castShadow = true;
    logs.receiveShadow = true;

    for (let i = 0; i < logCount; i++) {
      const wx = (rng() * 2 - 1) * 260;
      const inland = 10.5 + rng() * 14.0;
      const wz = shoreZ + shoreCurveAt(wx) - inland;
      const wy = heightAt(wx, wz);

      dummy.position.set(wx, wy + 0.04, wz);
      dummy.rotation.set((rng() - 0.5) * 0.12, (rng() - 0.5) * 0.85, (rng() - 0.5) * 0.08);
      dummy.scale.set(0.7 + rng() * 0.95, 0.75 + rng() * 0.55, 0.75 + rng() * 0.55);
      dummy.updateMatrix();
      logs.setMatrixAt(i, dummy.matrix);
    }
    logs.instanceMatrix.needsUpdate = true;
    this.group.add(logs);
  }

  /**
   * Sleek minimalist wooden Kite-Club Beach Shack / Lifeguard Tower perched on the upper dune,
   * complete with timber stilts, deck railing, stairs, leaned kiteboards, and roof windsock.
   */
  private addKiteClubBeachShack(
    wx: number,
    wz: number,
    heightAt: (x: number, z: number) => number
  ): void {
    const wy = heightAt(wx, wz);
    const shack = new THREE.Group();
    shack.position.set(wx, wy, wz);
    shack.rotation.y = -0.14; // Angled slightly toward the main riding zone

    const cedarMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#a88760', roughness: 0.88, metalness: 0.02 })
    );
    const darkTimberMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#5c4938', roughness: 0.90, metalness: 0.02 })
    );
    const whiteTrimMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#ede7dc', roughness: 0.82, metalness: 0.02 })
    );
    const roofMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#38414a', roughness: 0.62, metalness: 0.25 })
    );
    const glassMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#1b3447', roughness: 0.16, metalness: 0.65 })
    );

    const deckY = 2.15;

    // 1. 4 Sturdy Timber Stilts anchored deep into the dune
    const stiltGeo = this.trackGeometry(new THREE.BoxGeometry(0.22, 3.6, 0.22));
    for (const sx of [-2.1, 2.1]) {
      for (const sz of [-1.65, 1.65]) {
        const stilt = new THREE.Mesh(stiltGeo, darkTimberMat);
        stilt.position.set(sx, deckY - 1.75, sz);
        stilt.castShadow = true;
        stilt.receiveShadow = true;
        shack.add(stilt);
      }
    }

    // Cross-bracing struts beneath the deck
    const braceGeo = this.trackGeometry(new THREE.BoxGeometry(4.4, 0.12, 0.12));
    const braceFront = new THREE.Mesh(braceGeo, darkTimberMat);
    braceFront.position.set(0, 1.05, 1.62);
    braceFront.rotation.z = 0.26;
    shack.add(braceFront);
    const braceBack = new THREE.Mesh(braceGeo, darkTimberMat);
    braceBack.position.set(0, 1.05, 1.62);
    braceBack.rotation.z = -0.26;
    shack.add(braceBack);

    // 2. Raised Timber Deck Platform
    const deckGeo = this.trackGeometry(new THREE.BoxGeometry(5.2, 0.22, 4.2));
    const deck = new THREE.Mesh(deckGeo, cedarMat);
    deck.position.set(0, deckY, 0.25);
    deck.castShadow = true;
    deck.receiveShadow = true;
    shack.add(deck);

    // Deck Railings (left, right, and front corners leaving stair gap)
    const railPostGeo = this.trackGeometry(new THREE.BoxGeometry(0.1, 1.02, 0.1));
    const sideRailGeo = this.trackGeometry(new THREE.BoxGeometry(0.08, 0.08, 4.1));
    for (const side of [-2.5, 2.5]) {
      const topRail = new THREE.Mesh(sideRailGeo, whiteTrimMat);
      topRail.position.set(side, deckY + 1.02, 0.25);
      shack.add(topRail);
      const midRail = new THREE.Mesh(sideRailGeo, whiteTrimMat);
      midRail.position.set(side, deckY + 0.56, 0.25);
      shack.add(midRail);
      for (const pz of [-1.7, 0.25, 2.2]) {
        const post = new THREE.Mesh(railPostGeo, darkTimberMat);
        post.position.set(side, deckY + 0.52, pz);
        shack.add(post);
      }
    }
    // Front railing (left portion, leaving stair opening on right)
    const frontRailGeo = this.trackGeometry(new THREE.BoxGeometry(3.4, 0.08, 0.08));
    const frontTopRail = new THREE.Mesh(frontRailGeo, whiteTrimMat);
    frontTopRail.position.set(-0.85, deckY + 1.02, 2.25);
    shack.add(frontTopRail);
    const frontMidRail = new THREE.Mesh(frontRailGeo, whiteTrimMat);
    frontMidRail.position.set(-0.85, deckY + 0.56, 2.25);
    shack.add(frontMidRail);

    // 3. Ocean-facing Wooden Access Stairs
    const stepGeo = this.trackGeometry(new THREE.BoxGeometry(1.35, 0.09, 0.34));
    for (let s = 0; s < 7; s++) {
      const t = s / 6;
      const step = new THREE.Mesh(stepGeo, cedarMat);
      step.position.set(1.65, deckY - 0.18 - t * 2.05, 2.45 + t * 2.2);
      step.castShadow = true;
      shack.add(step);
    }

    // 4. Minimalist Cabin Body + Panoramic Ocean Window + Propped Sun Shutter
    const cabinGeo = this.trackGeometry(new THREE.BoxGeometry(3.8, 2.45, 2.55));
    const cabin = new THREE.Mesh(cabinGeo, cedarMat);
    cabin.position.set(-0.25, deckY + 1.32, -0.45);
    cabin.castShadow = true;
    cabin.receiveShadow = true;
    shack.add(cabin);

    // Dark recessed ocean-facing lookout window
    const winGeo = this.trackGeometry(new THREE.BoxGeometry(2.75, 1.12, 0.08));
    const win = new THREE.Mesh(winGeo, glassMat);
    win.position.set(-0.25, deckY + 1.62, 0.84);
    shack.add(win);

    // Whitewashed coastal window trim frame & propped-open sun awning shutter
    const shutterGeo = this.trackGeometry(new THREE.BoxGeometry(2.85, 0.08, 0.98));
    const shutter = new THREE.Mesh(shutterGeo, whiteTrimMat);
    shutter.position.set(-0.25, deckY + 2.30, 1.28);
    shutter.rotation.x = 0.24;
    shutter.castShadow = true;
    shack.add(shutter);

    // 5. Sleek Cantilevered Mono-Pitch Shade Roof
    const roofGeo = this.trackGeometry(new THREE.BoxGeometry(5.6, 0.16, 4.4));
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.position.set(-0.15, deckY + 2.86, 0.05);
    roof.rotation.x = -0.14; // Slopes gracefully down toward the back
    roof.castShadow = true;
    roof.receiveShadow = true;
    shack.add(roof);

    // 6. Two colorful Twin-Tip Kiteboards leaned casually against the front deck railing
    const boardGeo = this.trackGeometry(new THREE.BoxGeometry(0.42, 1.38, 0.04));
    const boardColors = ['#f97352', '#14b8a6'];
    for (let i = 0; i < 2; i++) {
      const bMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({ color: boardColors[i], roughness: 0.35, metalness: 0.1 })
      );
      const board = new THREE.Mesh(boardGeo, bMat);
      board.position.set(-1.55 + i * 0.56, deckY + 0.68, 2.12);
      board.rotation.set(-0.18, i === 0 ? 0.12 : -0.15, i === 0 ? -0.06 : 0.08);
      board.castShadow = true;
      shack.add(board);
    }

    // 7. Roof Anemometer / Windsock Mast that streams dynamically along windDirRad
    const mastGeo = this.trackGeometry(new THREE.CylinderGeometry(0.032, 0.042, 2.3, 6));
    const mastMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#d6dce2', roughness: 0.4, metalness: 0.6 })
    );
    const mast = new THREE.Mesh(mastGeo, mastMat);
    mast.position.set(2.15, deckY + 3.9, 1.45);
    shack.add(mast);

    const sockPivot = new THREE.Group();
    sockPivot.position.set(2.15, deckY + 4.95, 1.45);
    // Tapered windsock cone pointing downwind along +X
    const sockGeo = this.trackGeometry(new THREE.CylinderGeometry(0.08, 0.22, 1.25, 10, 1, true));
    sockGeo.rotateZ(-Math.PI * 0.5);
    sockGeo.translate(0.68, 0, 0);
    const sockMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: '#f97316',
        roughness: 0.65,
        side: THREE.DoubleSide,
      })
    );
    const sock = new THREE.Mesh(sockGeo, sockMat);
    sockPivot.add(sock);
    shack.add(sockPivot);

    this.windFlagPivots.push({
      pivot: sockPivot,
      yawOffset: 0.14, // Compensate for shack's own Y rotation (-0.14)
      wobblePhase: 1.1,
    });

    this.group.add(shack);
  }

  /**
   * Smooth layered coastal mountain silhouette far behind the beach with atmospheric aerial perspective.
   */
  private addCoastalMountainRange(
    centerZ: number,
    baseHex: string,
    ridgeHex: string,
    scrubHex: string,
    hazeBoost: number
  ): void {
    const geo = this.trackGeometry(new THREE.PlaneGeometry(3400, 420, 150, 26));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const colBase = new THREE.Color(baseHex);
    const colRidge = new THREE.Color(ridgeHex);
    const colScrub = new THREE.Color(scrubHex);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + centerZ;

      const xEnv = Math.exp(-Math.pow(lx / 1280, 2));
      const zEnv = Math.exp(-Math.pow(lz / 155, 2));
      const macro = fbm2D(lx * 0.0022 + 3.7, lz * 0.006 + 1.2, 4);
      const ridge = 1.0 - Math.abs(fbm2D(lx * 0.0052 - 1.9, lz * 0.009 + 4.4, 3) - 0.5) * 2.0;

      // Sweeping natural coastal sierra silhouette
      const peakLeft = Math.exp(-Math.pow((lx + 520) / 360, 2)) * 92;
      const peakMid = Math.exp(-Math.pow((lx - 90) / 420, 2)) * 68;
      const peakRight = Math.exp(-Math.pow((lx - 680) / 340, 2)) * 108;

      const y = (peakLeft + peakMid + peakRight + 32 * xEnv) * zEnv * (0.58 + macro * 0.52 + ridge * 0.22) - 4.0;
      pos.setXYZ(i, lx, y, wz);

      const hT = smoothstep(4, 95, y);
      tmp.copy(colBase).lerp(colScrub, smoothstep(0.35, 0.72, macro) * (1.0 - hT * 0.5) * 0.55);
      tmp.lerp(colRidge, hT * 0.62);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = this.createMountainMaterial(hazeBoost);
    const mesh = new THREE.Mesh(geo, mat);
    this.group.add(mesh);
  }

  private addAtmosphericHeadland(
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
      const n = fbm2D(x * 2.1 + cx * 0.01, z * 2.1 + cz * 0.01, 4);
      const strata = Math.sin(y * 10.0 + n * 3.2) * 0.035;
      const ridge = 0.70 + n * 0.58 + strata;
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
    const colWarmRock = new THREE.Color('#6b6256');
    const colHeathTop = new THREE.Color('#516244');
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const ly = pos.getY(i);
      const lz = pos.getZ(i);
      const ny = norm.getY(i);
      const worldY = ly - 2.5;
      const rockNoise = fbm2D(lx * 0.02 + cx * 0.01, lz * 0.02 + cz * 0.01, 3);
      const strataBand = 0.5 + 0.5 * Math.sin(worldY * 0.48 + rockNoise * 2.6);

      if (worldY < 2.2) {
        tmp.copy(colWetBase).lerp(colRockBase, smoothstep(-0.6, 2.2, worldY));
      } else {
        tmp.copy(colRockBase).lerp(colWarmRock, strataBand * 0.35);
        const flatTop = smoothstep(0.54, 0.85, ny) * smoothstep(heightY * 0.30, heightY * 0.65, worldY);
        tmp.lerp(colHeathTop, flatTop * (0.45 + 0.35 * rockNoise));
      }

      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = this.createMountainMaterial(1.05);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, -2.5, cz);
    this.group.add(mesh);
  }

  private createMountainMaterial(hazeBoost: number): THREE.ShaderMaterial {
    return this.trackMaterial(
      new THREE.ShaderMaterial({
        vertexShader: MOUNTAIN_VERTEX_SHADER,
        fragmentShader: MOUNTAIN_FRAGMENT_SHADER,
        uniforms: {
          uSunDir: { value: this.currentSunDir.clone() },
          uSunColor: { value: this.currentSunColor.clone() },
          uSkyHorizon: { value: this.currentSkyHorizon.clone() },
          uSkyZenith: { value: this.currentSkyZenith.clone() },
          uHazeBoost: { value: hazeBoost },
        },
        vertexColors: true,
        side: THREE.FrontSide,
      })
    );
  }

  // ==========================================================================
  // SPOT 2: ROCKY COAST (VOLCANIC BASALT CLIFFS, SEA STACKS & LIGHTHOUSE)
  // ==========================================================================
  private buildRockyCoast(spot: SpotConfig): void {
    const shoreZ = spot.shoreZ;
    const widthX = 3200; // ±1600m
    const zMin = shoreZ - 280;
    const zMax = shoreZ + 18;
    const depthZ = zMax - zMin;
    const segX = 180;
    const segZ = 60;

    const geo = this.trackGeometry(new THREE.PlaneGeometry(widthX, depthZ, segX, segZ));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const inlandArr = new Float32Array(pos.count);

    const cliffHeightAt = (wx: number, wz: number): { y: number; inland: number } => {
      const coastIndent =
        Math.sin(wx * 0.011) * 7.5 +
        Math.cos(wx * 0.027 + 1.1) * 3.8 +
        (fbm2D(wx * 0.02, 2.3, 3) - 0.5) * 9.0;
      const inland = shoreZ + coastIndent - wz;

      if (inland <= 0) {
        return { y: inland * spot.seabedSlope * 1.4 - 0.35, inland };
      }

      const cliffRamp = smoothstep(0, 26, inland);
      const secondTier = smoothstep(42, 115, inland);
      const macroHeight = 28 + fbm2D(wx * 0.0085 + 2.1, wz * 0.0085, 3) * 20;
      const crag = (fbm2D(wx * 0.045, wz * 0.045, 4) - 0.45) * 9.5;
      const rawH = cliffRamp * macroHeight + secondTier * 14.0 + crag * cliffRamp;
      const strataStep = Math.sin(rawH * 0.85) * 0.65;
      return { y: Math.max(-1.5, rawH + strataStep), inland };
    };

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + (zMin + zMax) * 0.5;
      const sample = cliffHeightAt(lx, wz);
      pos.setXYZ(i, lx, sample.y, wz);
      inlandArr[i] = sample.inland;
    }

    geo.setAttribute('aInland', new THREE.BufferAttribute(inlandArr, 1));
    geo.computeVertexNormals();

    const cliffMat = this.trackMaterial(
      new THREE.ShaderMaterial({
        vertexShader: CLIFF_VERTEX_SHADER,
        fragmentShader: CLIFF_FRAGMENT_SHADER,
        uniforms: {
          uTime: { value: this.currentTime },
          uSunDir: { value: this.currentSunDir.clone() },
          uSunColor: { value: this.currentSunColor.clone() },
          uSkyHorizon: { value: this.currentSkyHorizon.clone() },
          uSkyZenith: { value: this.currentSkyZenith.clone() },
        },
        side: THREE.FrontSide,
      })
    );

    const cliffMesh = new THREE.Mesh(geo, cliffMat);
    cliffMesh.castShadow = true;
    cliffMesh.receiveShadow = true;
    this.group.add(cliffMesh);

    // 12 Dramatic Offshore Basalt Sea Stacks with surf-wet glossy bases
    const stackSpecs: Array<{ x: number; zOff: number; rx: number; ry: number; rz: number; seed: number }> = [
      { x: -320, zOff: 26, rx: 16, ry: 25, rz: 13, seed: 7 },
      { x: -240, zOff: 22, rx: 14, ry: 22, rz: 12, seed: 11 },
      { x: -165, zOff: 14, rx: 10, ry: 16, rz: 9, seed: 23 },
      { x: -108, zOff: 28, rx: 12, ry: 19, rz: 10, seed: 37 },
      { x: -58, zOff: 12, rx: 7.5, ry: 11, rz: 6.5, seed: 41 },
      { x: 18, zOff: 16, rx: 8.5, ry: 13.5, rz: 7.5, seed: 53 },
      { x: 84, zOff: 26, rx: 13, ry: 24, rz: 11, seed: 67 },
      { x: 148, zOff: 15, rx: 9.5, ry: 14, rz: 8.5, seed: 79 },
      { x: 215, zOff: 32, rx: 15, ry: 26, rz: 12, seed: 89 },
      { x: 310, zOff: 24, rx: 14, ry: 21, rz: 12, seed: 97 },
      { x: -195, zOff: 36, rx: 6.5, ry: 7.5, rz: 6.0, seed: 101 },
      { x: 118, zOff: 38, rx: 6.0, ry: 6.8, rz: 5.5, seed: 113 },
    ];

    for (const s of stackSpecs) {
      const stackMesh = this.createSeaStack(s.rx, s.ry, s.rz, s.seed, cliffMat);
      stackMesh.position.set(s.x, -1.8, shoreZ + s.zOff);
      this.group.add(stackMesh);
    }

    // Coastal cliff-top scrub & heather bushes
    this.addRockyCoastScrub(shoreZ, cliffHeightAt);

    // Crisp White Coastal Lighthouse perched high on the headland!
    const lhX = -112;
    const lhZ = shoreZ - 48;
    const lhY = cliffHeightAt(lhX, lhZ).y;
    this.addCoastalLighthouse(lhX, lhY - 0.6, lhZ);
  }

  private createSeaStack(
    rx: number,
    ry: number,
    rz: number,
    seed: number,
    cliffMat: THREE.ShaderMaterial
  ): THREE.Mesh {
    const geo = this.trackGeometry(new THREE.IcosahedronGeometry(1, 3));
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const inlandArr = new Float32Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);

      const heightT = THREE.MathUtils.clamp((y + 1) * 0.5, 0, 1);
      const taper = 1.14 - heightT * 0.44;
      const n = fbm2D(x * 2.2 + seed, z * 2.2 + y * 1.4, 4);
      const strata = Math.sin(heightT * 14.0 + n * 2.5) * 0.045;
      const crag = 0.74 + n * 0.52 + strata;

      x = x * rx * taper * crag;
      z = z * rz * taper * crag;
      y = heightT * ry * (0.86 + n * 0.28);
      pos.setXYZ(i, x, y, z);
      // Slight moss allowed only on the very highest stack caps
      inlandArr[i] = heightT > 0.78 ? 22 : 0;
    }

    geo.setAttribute('aInland', new THREE.BufferAttribute(inlandArr, 1));
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, cliffMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  private addRockyCoastScrub(
    shoreZ: number,
    cliffHeightAt: (x: number, z: number) => { y: number; inland: number }
  ): void {
    const rng = mulberry32(55109);
    const scrubGeo = this.trackGeometry(new THREE.DodecahedronGeometry(0.95, 1));
    const scrubMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#3b4e31', roughness: 0.94, metalness: 0.0 })
    );

    const count = 190;
    const bushes = new THREE.InstancedMesh(scrubGeo, scrubMat, count);
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    let placed = 0;

    for (let i = 0; i < count * 4 && placed < count; i++) {
      const wx = (rng() * 2 - 1) * 540;
      const wz = shoreZ - (30 + rng() * 145);
      // Keep clear of lighthouse compound
      if (Math.hypot(wx + 112, wz - (shoreZ - 48)) < 18) continue;

      const sample = cliffHeightAt(wx, wz);
      if (sample.y < 18 || sample.inland < 26) continue;

      const s = 0.75 + rng() * 1.45;
      dummy.position.set(wx, sample.y + s * 0.12, wz);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.set(s * 1.35, s * 0.55, s * 1.25);
      dummy.updateMatrix();
      bushes.setMatrixAt(placed, dummy.matrix);

      tint.setHSL(0.24 + (rng() - 0.5) * 0.07, 0.25 + rng() * 0.12, 0.20 + rng() * 0.10);
      bushes.setColorAt(placed, tint);
      placed++;
    }

    bushes.count = placed;
    bushes.instanceMatrix.needsUpdate = true;
    if (bushes.instanceColor) bushes.instanceColor.needsUpdate = true;
    this.group.add(bushes);
  }

  private addCoastalLighthouse(wx: number, wy: number, wz: number): void {
    const lh = new THREE.Group();
    lh.position.set(wx, wy, wz);

    const whiteMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#f2f0ea', roughness: 0.82, metalness: 0.02 })
    );
    const redMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#c4312b', roughness: 0.68, metalness: 0.06 })
    );
    const ironMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#222831', roughness: 0.52, metalness: 0.65 })
    );
    const slateMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#39434d', roughness: 0.85, metalness: 0.08 })
    );
    const beaconMat = this.trackMaterial(
      new THREE.MeshBasicMaterial({ color: '#ffe89e' })
    );
    this.lighthouseBeaconMat = beaconMat;

    // Stone foundation plinth
    const plinth = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(3.4, 3.8, 2.2, 16)),
      slateMat
    );
    plinth.position.y = 0.6;
    plinth.castShadow = true;
    lh.add(plinth);

    // Tapered whitewashed lighthouse tower (lower + upper white, classic crimson mid-band)
    const lowerTower = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(2.35, 2.9, 6.2, 18)),
      whiteMat
    );
    lowerTower.position.y = 4.6;
    lowerTower.castShadow = true;
    lh.add(lowerTower);

    const redBand = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(2.05, 2.35, 3.6, 18)),
      redMat
    );
    redBand.position.y = 9.5;
    redBand.castShadow = true;
    lh.add(redBand);

    const upperTower = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(1.75, 2.05, 3.8, 18)),
      whiteMat
    );
    upperTower.position.y = 13.2;
    upperTower.castShadow = true;
    lh.add(upperTower);

    // Dark iron gallery deck & railing
    const gallery = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(2.45, 2.15, 0.42, 18)),
      ironMat
    );
    gallery.position.y = 15.25;
    lh.add(gallery);

    const railing = new THREE.Mesh(
      this.trackGeometry(new THREE.TorusGeometry(2.36, 0.06, 6, 20)),
      ironMat
    );
    railing.rotation.x = Math.PI * 0.5;
    railing.position.y = 16.05;
    lh.add(railing);

    // Glazed lantern room with glowing warm golden Fresnel beacon
    const lantern = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(1.38, 1.44, 2.1, 14)),
      beaconMat
    );
    lantern.position.y = 16.5;
    lh.add(lantern);

    // Lantern mullions (4 vertical dark iron ribs)
    const ribGeo = this.trackGeometry(new THREE.BoxGeometry(0.09, 2.15, 0.09));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const rib = new THREE.Mesh(ribGeo, ironMat);
      rib.position.set(Math.cos(a) * 1.44, 16.5, Math.sin(a) * 1.44);
      lh.add(rib);
    }

    // Domed crimson roof + lightning finial
    const dome = new THREE.Mesh(
      this.trackGeometry(new THREE.SphereGeometry(1.52, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.52)),
      redMat
    );
    dome.position.y = 17.5;
    lh.add(dome);

    const spire = new THREE.Mesh(
      this.trackGeometry(new THREE.CylinderGeometry(0.04, 0.10, 1.4, 8)),
      ironMat
    );
    spire.position.y = 19.35;
    lh.add(spire);

    // Adjacent whitewashed Keeper's Cottage with pitched slate roof
    const cottage = new THREE.Mesh(
      this.trackGeometry(new THREE.BoxGeometry(6.8, 3.6, 4.6)),
      whiteMat
    );
    cottage.position.set(6.2, 2.2, -0.8);
    cottage.castShadow = true;
    lh.add(cottage);

    const roofGeo = this.trackGeometry(new THREE.ConeGeometry(4.9, 2.1, 4));
    roofGeo.rotateY(Math.PI * 0.25);
    roofGeo.scale(1.18, 1.0, 0.85);
    const cottageRoof = new THREE.Mesh(roofGeo, slateMat);
    cottageRoof.position.set(6.2, 5.0, -0.8);
    cottageRoof.castShadow = true;
    lh.add(cottageRoof);

    this.group.add(lh);
  }

  // ==========================================================================
  // SPOT 3: LAGOON REEF (WHITE SANDBANK, CAUSTIC FLOOR, ARCHED PALMS & PEAKS)
  // ==========================================================================
  private buildLagoonReef(spot: SpotConfig): void {
    const shoreZ = spot.shoreZ;
    const widthX = 3200; // ±1600m
    const zMin = shoreZ - 145;
    const zMax = shoreZ + 128; // Covers white sandy spit + turquoise lagoon floor out to outer reef
    const depthZ = zMax - zMin;
    const segX = 180;
    const segZ = 68;

    const geo = this.trackGeometry(new THREE.PlaneGeometry(widthX, depthZ, segX, segZ));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const sandData = new Float32Array(pos.count * 3);

    const spitCurveAt = (wx: number): number =>
      Math.sin(wx * 0.0038) * 7.8 + Math.cos(wx * 0.0085) * 2.8;

    const spitHeightAt = (wx: number, wz: number): number => {
      const curve = spitCurveAt(wx);
      const offshore = wz - (shoreZ + curve);

      if (offshore > 0) {
        const physDepth = waterDepthAt(shoreZ + offshore, spot);
        const ripple = (fbm2D(wx * 0.05, wz * 0.05, 2) - 0.5) * 0.20;
        return -physDepth - 0.16 + ripple;
      }

      const inland = -offshore;
      const berm = Math.min(inland, 16) * 0.115 + smoothstep(10, 48, inland) * 2.3;
      const gentleMound = fbm2D(wx * 0.014 + 1.3, wz * 0.019 + 2.7, 3) * 3.1 * smoothstep(12, 58, inland);
      const backFade = 1.0 - smoothstep(88, 138, inland) * 0.55;
      return (berm + gentleMound) * backFade;
    };

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + (zMin + zMax) * 0.5;
      const y = spitHeightAt(lx, wz);
      pos.setXYZ(i, lx, y, wz);

      const offshore = wz - (shoreZ + spitCurveAt(lx));
      const inland = -offshore;

      let vegMask = 0;
      let coralMask = 0;
      if (offshore > 0) {
        const reefZone = Math.exp(-Math.pow((offshore - 108) / 16, 2));
        const coralNoise = smoothstep(0.36, 0.72, fbm2D(lx * 0.058, wz * 0.058, 3));
        const innerPatch = smoothstep(0.62, 0.85, fbm2D(lx * 0.04 + 5.0, wz * 0.04, 3)) * 0.35;
        coralMask = THREE.MathUtils.clamp(reefZone * (0.45 + 0.55 * coralNoise) + innerPatch, 0, 1);
      } else {
        vegMask = smoothstep(0.45, 0.78, fbm2D(lx * 0.032, wz * 0.032, 3)) * smoothstep(1.5, 4.0, y);
      }

      sandData[i * 3] = inland;
      sandData[i * 3 + 1] = vegMask;
      sandData[i * 3 + 2] = coralMask;
    }

    geo.setAttribute('aSandData', new THREE.BufferAttribute(sandData, 3));
    geo.computeVertexNormals();

    const spitMat = this.createSandMaterial(spot, {
      isLagoon: true,
      drySand: '#f4e9cf',
      brightDune: '#faf4e6',
      troughSand: '#dfd0b0',
      wetSand: '#ab9977',
      scrubSand: '#8aa072',
      submerged: '#bce4d8',
      coral: '#2e5d59',
    });

    const spitMesh = new THREE.Mesh(geo, spitMat);
    spitMesh.receiveShadow = true;
    this.group.add(spitMesh);

    // Realistic Curved Swaying Coconut Palms with Layered Arched Fronds + Tropical Scrub
    this.addLagoonPalmsAndScrub(shoreZ, spitHeightAt, spitCurveAt);

    // 2 Parked Kites on the white sandbank spit
    this.addParkedBeachKites(shoreZ, spitCurveAt, spitHeightAt, [
      { x: -34, inland: 13.5, palette: PARKED_KITE_PALETTES[3]!, yawBias: 0.12 },
      { x: 48, inland: 14.5, palette: PARKED_KITE_PALETTES[2]!, yawBias: -0.10 },
    ]);

    // Iconic Misty Volcanic Island Peaks on the distant horizon (Le Morne / Bora Bora)
    this.addVolcanicIslandRidge(shoreZ - 340);
  }

  private addLagoonPalmsAndScrub(
    shoreZ: number,
    heightAt: (x: number, z: number) => number,
    spitCurveAt: (x: number) => number
  ): void {
    const rng = mulberry32(90210);

    // 1. Curved segmented coconut palm trunk with subtle bark rings
    const trunkH = 7.8;
    const trunkBend = 1.65;
    const trunkGeo = this.trackGeometry(new THREE.CylinderGeometry(0.13, 0.30, trunkH, 7, 10));
    trunkGeo.translate(0, trunkH * 0.5, 0);
    const tPos = trunkGeo.attributes.position as THREE.BufferAttribute;
    const tCol = new Float32Array(tPos.count * 3);
    const barkDark = new THREE.Color('#5a4635');
    const barkLight = new THREE.Color('#86715b');
    const tmpCol = new THREE.Color();

    for (let i = 0; i < tPos.count; i++) {
      const ty = tPos.getY(i);
      const t = ty / trunkH;
      const bend = t * t * trunkBend;
      const ring = 1.0 + Math.sin(ty * 6.5) * 0.055;
      tPos.setXYZ(i, tPos.getX(i) * ring + bend, ty, tPos.getZ(i) * ring);

      tmpCol.copy(barkDark).lerp(barkLight, 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(ty * 6.5)));
      tCol[i * 3] = tmpCol.r;
      tCol[i * 3 + 1] = tmpCol.g;
      tCol[i * 3 + 2] = tmpCol.b;
    }
    trunkGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
    trunkGeo.computeVertexNormals();

    // 2. Layered Arched Multi-Frond Palm Crown Geometry (10 arched fronds in 2 tiers + coconuts)
    const crownGeo = this.createPalmCrownGeometry();

    const palmTrunkMat = this.trackMaterial(
      new THREE.ShaderMaterial({
        vertexShader: FOLIAGE_SWAY_VERTEX_SHADER,
        fragmentShader: FOLIAGE_SWAY_FRAGMENT_SHADER,
        uniforms: {
          uTime: { value: this.currentTime },
          uWindDir: { value: new THREE.Vector2(Math.cos(this.currentWindDirRad), Math.sin(this.currentWindDirRad)) },
          uWindKnots: { value: this.currentWindKnots },
          uSwayAmp: { value: 0.44 },
          uMaxHeight: { value: trunkH },
          uSunDir: { value: this.currentSunDir.clone() },
          uSunColor: { value: this.currentSunColor.clone() },
          uSkyHorizon: { value: this.currentSkyHorizon.clone() },
          uSkyZenith: { value: this.currentSkyZenith.clone() },
        },
        vertexColors: true,
        side: THREE.FrontSide,
      })
    );

    const palmCrownMat = this.trackMaterial(
      new THREE.ShaderMaterial({
        vertexShader: FOLIAGE_SWAY_VERTEX_SHADER,
        fragmentShader: FOLIAGE_SWAY_FRAGMENT_SHADER,
        uniforms: {
          uTime: { value: this.currentTime },
          uWindDir: { value: new THREE.Vector2(Math.cos(this.currentWindDirRad), Math.sin(this.currentWindDirRad)) },
          uWindKnots: { value: this.currentWindKnots },
          uSwayAmp: { value: 0.44 },
          uMaxHeight: { value: trunkH },
          uSunDir: { value: this.currentSunDir.clone() },
          uSunColor: { value: this.currentSunColor.clone() },
          uSkyHorizon: { value: this.currentSkyHorizon.clone() },
          uSkyZenith: { value: this.currentSkyZenith.clone() },
        },
        vertexColors: true,
        side: THREE.DoubleSide,
      })
    );

    // Offset crown geometry to the exact tip of the curved trunk so trunk & crown share 1 transform
    // and sway in perfect lockstep!
    crownGeo.translate(trunkBend, trunkH - 0.12, 0);

    const palmCount = 62;
    const trunks = new THREE.InstancedMesh(trunkGeo, palmTrunkMat, palmCount);
    const crowns = new THREE.InstancedMesh(crownGeo, palmCrownMat, palmCount);

    const dummy = new THREE.Object3D();
    const crownTint = new THREE.Color();
    let placed = 0;

    for (let i = 0; i < palmCount * 4 && placed < palmCount; i++) {
      const wx = (rng() * 2 - 1) * 560;
      const wz = shoreZ + spitCurveAt(wx) - (16 + rng() * 72);
      const wy = heightAt(wx, wz);
      if (wy < 1.35) continue;

      const scale = 0.78 + rng() * 0.56;
      const yaw = rng() * Math.PI * 2;

      dummy.position.set(wx, wy - 0.16, wz);
      dummy.rotation.set((rng() - 0.5) * 0.08, yaw, (rng() - 0.5) * 0.08);
      dummy.scale.set(scale, scale, scale);
      dummy.updateMatrix();

      trunks.setMatrixAt(placed, dummy.matrix);
      crowns.setMatrixAt(placed, dummy.matrix);

      crownTint.setHSL(0.30 + (rng() - 0.5) * 0.05, 0.44 + rng() * 0.12, 0.30 + rng() * 0.12);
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

    // Tropical coastal scrub bushes
    const bushGeo = this.trackGeometry(new THREE.DodecahedronGeometry(1.05, 1));
    const bushMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: '#397442', roughness: 0.9 })
    );
    const bushCount = 150;
    const bushes = new THREE.InstancedMesh(bushGeo, bushMat, bushCount);
    bushes.receiveShadow = true;

    let bPlaced = 0;
    for (let i = 0; i < bushCount * 3 && bPlaced < bushCount; i++) {
      const wx = (rng() * 2 - 1) * 580;
      const wz = shoreZ + spitCurveAt(wx) - (14 + rng() * 78);
      const wy = heightAt(wx, wz);
      if (wy < 1.1) continue;

      const s = 0.65 + rng() * 1.35;
      dummy.position.set(wx, wy + s * 0.18, wz);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.set(s * 1.25, s * 0.62, s * 1.15);
      dummy.updateMatrix();
      bushes.setMatrixAt(bPlaced, dummy.matrix);
      bPlaced++;
    }
    bushes.count = bPlaced;
    bushes.instanceMatrix.needsUpdate = true;
    this.group.add(bushes);
  }

  /**
   * Builds a realistic layered coconut palm crown (11 arched V-folded fronds in two tiers + 3 coconuts).
   */
  private createPalmCrownGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const stemCol = new THREE.Color('#4c7a34');
    const midCol = new THREE.Color('#2d7238');
    const tipCol = new THREE.Color('#699c42');
    const tmpCol = new THREE.Color();

    let vertOffset = 0;

    // 2 natural tiers: 6 lower sweeping fronds + 5 upper arching fronds
    const tiers = [
      { count: 6, len: 3.35, rise: 0.95, droop: 2.05, width: 0.56, angleOffset: 0.0 },
      { count: 5, len: 2.65, rise: 1.48, droop: 1.25, width: 0.46, angleOffset: 0.52 },
    ];

    const segs = 5;
    for (const tier of tiers) {
      for (let f = 0; f < tier.count; f++) {
        const yaw = (f / tier.count) * Math.PI * 2 + tier.angleOffset;
        const dirX = Math.cos(yaw);
        const dirZ = Math.sin(yaw);
        const perpX = -dirZ;
        const perpZ = dirX;

        for (let s = 0; s <= segs; s++) {
          const t = s / segs;
          const dist = t * tier.len;
          const y = Math.sin(t * Math.PI * 0.62) * tier.rise - t * t * tier.droop;
          const halfW = tier.width * Math.sin(Math.pow(t, 0.68) * Math.PI) * (1.0 - t * 0.15);
          const vFoldDrop = halfW * 0.34; // Natural V-fold along palm frond midrib

          const cx = dirX * dist;
          const cz = dirZ * dist;

          tmpCol.copy(stemCol).lerp(midCol, smoothstep(0.0, 0.45, t)).lerp(tipCol, smoothstep(0.55, 1.0, t));

          // 3 vertices across each frond cross-section: left edge, center midrib, right edge
          positions.push(cx - perpX * halfW, y - vFoldDrop, cz - perpZ * halfW);
          normals.push(-perpX * 0.4, 0.85, -perpZ * 0.4);
          colors.push(tmpCol.r, tmpCol.g, tmpCol.b);

          positions.push(cx, y, cz);
          normals.push(0, 1, 0);
          colors.push(tmpCol.r * 1.08, tmpCol.g * 1.08, tmpCol.b * 1.04);

          positions.push(cx + perpX * halfW, y - vFoldDrop, cz + perpZ * halfW);
          normals.push(perpX * 0.4, 0.85, perpZ * 0.4);
          colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
        }

        for (let s = 0; s < segs; s++) {
          const r0 = vertOffset + s * 3;
          const r1 = r0 + 3;
          // Left half of frond
          indices.push(r0, r1, r0 + 1, r0 + 1, r1, r1 + 1);
          // Right half of frond
          indices.push(r0 + 1, r1 + 1, r0 + 2, r0 + 2, r1 + 1, r1 + 2);
        }
        vertOffset += (segs + 1) * 3;
      }
    }

    const geo = this.trackGeometry(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private addVolcanicIslandRidge(centerZ: number): void {
    const geo = this.trackGeometry(new THREE.PlaneGeometry(1450, 280, 130, 36));
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    const colBase = new THREE.Color('#27544b');
    const colPeak = new THREE.Color('#466575');
    const colMist = new THREE.Color('#7ca3b8');
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const wz = lz + centerZ;

      const xEnv = Math.exp(-Math.pow(lx / 460, 2));
      const zEnv = Math.exp(-Math.pow(lz / 105, 2));
      const ridgeNoise = fbm2D(lx * 0.0065 + 3.1, lz * 0.011 + 1.4, 4);
      const jagged = Math.abs(fbm2D(lx * 0.018, lz * 0.018, 3) - 0.5) * 2.0;

      // Iconic double-peaked tropical volcanic silhouette (Le Morne / Bora Bora)
      const peakA = Math.exp(-Math.pow((lx + 150) / 155, 2)) * 124;
      const peakB = Math.exp(-Math.pow((lx - 195) / 175, 2)) * 102;
      const y = (peakA + peakB + 58 * xEnv) * zEnv * (0.55 + ridgeNoise * 0.65 + jagged * 0.25) - 4.0;

      pos.setXYZ(i, lx, y, wz);

      const hT = smoothstep(0, 118, y);
      tmp.copy(colBase).lerp(colPeak, hT * 0.72).lerp(colMist, 0.22 + hT * 0.24);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const ridgeMat = this.createMountainMaterial(1.18);
    const ridgeMesh = new THREE.Mesh(geo, ridgeMat);
    this.group.add(ridgeMesh);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearCurrent();
  }
}
