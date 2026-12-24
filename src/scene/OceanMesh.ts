import * as THREE from 'three';
import type { SpotConfig } from '../types';
import { GRAVITY, MAX_WAVES } from '../physics/waves';

export interface WakePoint {
  x: number;
  z: number;
  age: number;
  intensity: number;
}

const GRID_SEGMENTS = 220;
const HORIZON_RADIUS = 1400;
const LINEAR_SCALE = 38.0; // ~0.345m triangle spacing near origin (38 / 110)
const NONLINEAR_POWER = 3.4;
const GRID_SNAP_STEP = 2.0;
const MAX_WAKE_POINTS = 48;

const OCEAN_VERTEX_SHADER = /* glsl */ `
#define MAX_WAVES 8
const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;
const float GRAVITY = ${GRAVITY.toFixed(2)};

uniform float uTime;
uniform float uShoreZ;
uniform float uSeabedSlope;
uniform float uIsLagoon;
uniform int uWaveCount;
uniform vec4 uWaveDirAmp[MAX_WAVES];       // x: dirX, y: dirZ, z: wavelength, w: amplitude
uniform vec2 uWaveSteepPhase[MAX_WAVES];   // x: steepness, y: phase
uniform vec3 uRiderPos;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vDepth;
varying float vJacobian;
varying float vWaveHeight;
varying float vAmpScale;

float safeTanh(float x) {
  float ex = exp(-2.0 * clamp(x, 0.0, 20.0));
  return (1.0 - ex) / (1.0 + ex);
}

float waterDepthAt(float z) {
  float offshore = z - uShoreZ;
  if (offshore <= 0.0) return 0.0;

  if (uIsLagoon > 0.5) {
    float beachRamp = smoothstep(0.0, 14.0, offshore);
    float lagoonFloor = beachRamp * (1.55 + 0.8 * smoothstep(10.0, 95.0, offshore));
    float reefDist = (offshore - 110.0) / 14.0;
    float reefRidge = exp(-reefDist * reefDist) * 0.95 * smoothstep(85.0, 102.0, offshore);
    float dropoff = smoothstep(108.0, 150.0, offshore) * ((offshore - 108.0) * 0.14 + 3.5);
    return max(0.0, lagoonFloor - reefRidge + dropoff);
  }

  return offshore * uSeabedSlope;
}

float waveAmplitudeScaleAt(float z, float depth) {
  float shoreDamp = smoothstep(0.05, 0.85, depth);
  if (shoreDamp <= 0.0) return 0.0;

  if (uIsLagoon > 0.5) {
    float offshore = z - uShoreZ;
    float outsideLagoon = smoothstep(82.0, 106.0, offshore);
    float reefDist = (offshore - 112.0) / 16.0;
    float reefKickerBoost = exp(-reefDist * reefDist) * 0.75;
    float lagoonFactor = 0.24 + outsideLagoon * 1.46 + reefKickerBoost;
    return shoreDamp * lagoonFactor;
  }

  return shoreDamp;
}

void main() {
  vec4 baseWorld = modelMatrix * vec4(position, 1.0);
  float wx = baseWorld.x;
  float wz = baseWorld.z;

  float depth = waterDepthAt(wz);
  float ampScale = waveAmplitudeScaleAt(wz, depth);
  float distFromRider = length(baseWorld.xz - uRiderPos.xz);

  vec3 displaced = vec3(wx, 0.0, wz);
  vec3 T = vec3(1.0, 0.0, 0.0);
  vec3 B = vec3(0.0, 0.0, 1.0);

  if (ampScale > 1e-6) {
    float steepnessScale = min(ampScale, 1.55);
    float dispersionDepth = max(depth, 0.35);

    for (int i = 0; i < MAX_WAVES; i++) {
      if (i >= uWaveCount) break;

      vec4 da = uWaveDirAmp[i];
      vec2 sp = uWaveSteepPhase[i];
      float dirX = da.x;
      float dirZ = da.y;
      float wavelength = max(da.z, 0.5);
      float baseAmp = da.w;

      // Gently attenuate sub-grid high-frequency octaves far toward the horizon to prevent aliasing
      float lodFade = 1.0 - smoothstep(wavelength * 14.0, wavelength * 38.0, distFromRider);
      float effectiveAmpScale = ampScale * lodFade;
      float effectiveSteepScale = steepnessScale * lodFade;

      float k = TWO_PI / wavelength;
      float omega = sqrt(GRAVITY * k * safeTanh(k * dispersionDepth));
      float a = baseAmp * effectiveAmpScale;
      float q = sp.x * effectiveSteepScale;

      float theta = k * (dirX * wx + dirZ * wz) - omega * uTime + sp.y;
      float sinT = sin(theta);
      float cosT = cos(theta);

      // Trochoidal Gerstner displacement matching src/physics/waves.ts partial derivatives
      float horizDisp = (q / k) * cosT;
      displaced.x += horizDisp * dirX;
      displaced.y += a * sinT;
      displaced.z += horizDisp * dirZ;

      float qSin = q * sinT;
      float kaCos = k * a * cosT;

      T.x -= qSin * dirX * dirX;
      T.y += kaCos * dirX;
      T.z -= qSin * dirX * dirZ;

      B.x -= qSin * dirX * dirZ;
      B.y += kaCos * dirZ;
      B.z -= qSin * dirZ * dirZ;
    }
  } else {
    // Gently tuck dry inland ocean vertices below the beach mesh to avoid Z-fighting
    float offshore = wz - uShoreZ;
    if (offshore < -1.5) {
      displaced.y -= smoothstep(-1.5, -12.0, offshore) * 1.6;
    }
  }

  vec3 N = normalize(cross(B, T));
  float jacobian = T.x * B.z - T.z * B.x;

  vWorldPos = displaced;
  vNormal = N;
  vDepth = depth;
  vJacobian = jacobian;
  vWaveHeight = displaced.y;
  vAmpScale = ampScale;

  gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
}
`;

const OCEAN_FRAGMENT_SHADER = /* glsl */ `
#define MAX_WAKE_POINTS ${MAX_WAKE_POINTS}
const float PI = 3.14159265359;

uniform float uTime;
uniform float uShoreZ;
uniform float uIsLagoon;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;
uniform vec3 uReflectTint;   // per-spot colour grade of the reflected sky (1,1,1 = untouched)
uniform vec2 uReflectAmt;    // x: fresnel scale, y: sun-glint scale
uniform vec2 uWindDir;
uniform float uWindKnots;
uniform vec3 uRiderPos;
uniform int uWakeCount;
uniform vec4 uWakePoints[MAX_WAKE_POINTS]; // x, z, age, intensity

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vDepth;
varying float vJacobian;
varying float vWaveHeight;
varying float vAmpScale;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.53);
  return fract(p.x * p.y);
}

// Value noise + analytical 2D gradient for crisp, alias-free micro-ripple normals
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

float capLifeCorner(vec2 id, float t, float chance) {
  float h2 = hash21(id + 17.3);
  float period = 5.0 + h2 * 5.0;
  float cyc = t / period + h2 * 11.0;
  float ph = fract(cyc);
  float roll = hash21(id + floor(cyc) * 3.17);
  float on = step(roll, chance);
  // Birth in ~6 % of the cycle, then long decay
  return on * smoothstep(0.0, 0.06, ph) * pow(1.0 - ph, 2.2);
}

float capLife(vec2 q, float t, float chance) {
  vec2 i = floor(q);
  vec2 f = fract(q);
  f = f * f * (3.0 - 2.0 * f);
  float a = capLifeCorner(i, t, chance);
  float b = capLifeCorner(i + vec2(1.0, 0.0), t, chance);
  float c = capLifeCorner(i + vec2(0.0, 1.0), t, chance);
  float d = capLifeCorner(i + vec2(1.0, 1.0), t, chance);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbmFoam(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * noiseGrad(p).x;
    p = rot * p * 2.07 + vec2(9.2, 13.7);
    a *= 0.5;
  }
  return v;
}

// fBM whose octaves fade out once their wavelength approaches the pixel footprint (in the same units as p),
// so thresholded foam never shimmers or turns into 1-pixel speckle at distance. Re-centred around 0.5.
float fbmLod(vec2 p, float footprint) {
  float v = 0.0;
  float a = 0.5;
  float wsum = 0.0;
  float freq = 1.0;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    float w = 1.0 - smoothstep(0.18, 0.5, footprint * freq);
    v += a * w * noiseGrad(p).x;
    wsum += a * w;
    p = rot * p * 2.07 + vec2(9.2, 13.7);
    freq *= 2.07;
    a *= 0.5;
  }
  // octaves that dropped out contribute their mean (0.5) so the thresholds stay put
  return v + (0.9375 - wsum) * 0.5;
}

// Multi-octave scrolling normal-map style ripples (chop -> capillary). Four rotated, only mildly
// wind-stretched layers moving in slightly different directions; each octave fades by pixel footprint
// so the sky reflection breaks up into fine detail near the camera and averages out cleanly far away.
vec3 computeMicroRippleNormal(vec2 xz, float footprint) {
  vec2 wDir = normalize(uWindDir + vec2(1e-5, 0.0));
  vec2 wPerp = vec2(-wDir.y, wDir.x);
  // Layer directions fan around the wind (+-28 deg) so the pattern never reads as straight combed lines
  vec2 d1 = normalize(wDir * 0.88 + wPerp * 0.47);
  vec2 d2 = normalize(wDir * 0.88 - wPerp * 0.47);
  vec2 d3 = wDir;

  vec2 p1 = vec2(dot(xz, d1), dot(xz, vec2(-d1.y, d1.x)) * 1.25) * 0.85 - vec2(uTime * 0.55, 0.0);
  vec2 p2 = vec2(dot(xz, d2), dot(xz, vec2(-d2.y, d2.x)) * 1.30) * 1.9 - vec2(uTime * 0.95, 0.0);
  vec2 p3 = vec2(dot(xz, d3), dot(xz, wPerp) * 1.35) * 4.3 - vec2(uTime * 1.55, uTime * 0.2);
  vec2 p4 = vec2(dot(xz, d1 + d2), dot(xz, wPerp) * 1.4) * 8.6 - vec2(uTime * 2.3, -uTime * 0.4);

  // fraction of a ripple period covered by one pixel (>0.5 would alias)
  float f1 = 1.0 - smoothstep(0.16, 0.5, footprint * 0.85);
  float f2 = 1.0 - smoothstep(0.16, 0.5, footprint * 1.9);
  float f3 = 1.0 - smoothstep(0.16, 0.5, footprint * 4.3);
  float f4 = 1.0 - smoothstep(0.16, 0.5, footprint * 8.6);

  vec2 g = vec2(0.0);
  g += (d1 * noiseGrad(p1).y + vec2(-d1.y, d1.x) * noiseGrad(p1).z * 1.25) * 0.12 * f1;
  g += (d2 * noiseGrad(p2).y + vec2(-d2.y, d2.x) * noiseGrad(p2).z * 1.30) * 0.085 * f2;
  vec3 n3 = noiseGrad(p3);
  g += (d3 * n3.y + wPerp * n3.z * 1.35) * 0.058 * f3;
  vec3 n4 = noiseGrad(p4);
  g += (wDir * n4.y + wPerp * n4.z * 1.4) * 0.036 * f4;

  float lagoonCalm = mix(1.0, 0.65, uIsLagoon * (1.0 - smoothstep(70.0, 108.0, xz.y - uShoreZ)));
  g *= lagoonCalm * (0.55 + 0.45 * smoothstep(5.0, 25.0, uWindKnots));
  return vec3(-g.x, 1.0, -g.y);
}

// GGX microfacet specular distribution + Smith visibility approximation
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

void main() {
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);
  vec3 L = normalize(uSunDir);

  // Combine analytical Gerstner normal with 3-octave scrolling micro-ripple normal
  vec3 baseN = normalize(vNormal);
  float footprint = max(length(fwidth(vWorldPos.xz)), 1e-3); // metres per pixel
  vec3 microN = computeMicroRippleNormal(vWorldPos.xz, footprint);
  vec3 N = normalize(vec3(baseN.x + microN.x, baseN.y, baseN.z + microN.z));
  if (dot(N, V) < 0.0) {
    N = normalize(N - V * (dot(N, V) - 0.02));
  }

  float NdotV = clamp(dot(N, V), 0.0, 1.0);
  float NdotL = clamp(dot(N, L), 0.0, 1.0);

  // Beer-Lambert depth-based underwater color absorption + wave-trough ambient occlusion
  float depth = max(vDepth, 0.0);
  vec3 beerTransmit = exp(-vec3(0.42, 0.14, 0.06) * depth);
  float shallowFactor = exp(-depth * 0.26);
  float troughAO = smoothstep(-0.85, 0.55, vWaveHeight);
  vec3 deepTrough = uDeepColor * vec3(0.56, 0.68, 0.90);
  vec3 deepBody = mix(deepTrough, uDeepColor * 1.08, troughAO);
  vec3 waterBody = mix(deepBody, uShallowColor, clamp(shallowFactor, 0.0, 1.0));
  // Subtle sandy seabed brightness bounce in very shallow water (< 2.5m)
  vec3 seabedBounce = uShallowColor * vec3(1.18, 1.15, 0.98) * beerTransmit * smoothstep(3.2, 0.0, depth);
  vec3 refractedColor = waterBody * (0.30 + 0.70 * NdotL) * (0.72 + 0.28 * troughAO) + seabedBounce * (0.28 + 0.45 * L.y);

  // Subsurface Scattering (SSS): luminous emerald-turquoise glow through backlit / pinched crests
  vec3 sssHalf = normalize(-L + N * 0.42);
  float backLight = pow(clamp(dot(V, sssHalf), 0.0, 1.0), 3.0);
  float crestPinch = smoothstep(0.95, 0.30, vJacobian);
  float thinCrest = smoothstep(-0.08, 0.95, vWaveHeight) * (0.42 + 0.45 * (1.0 - baseN.y) + 0.38 * crestPinch);
  float sssMask = (backLight * 0.88 + 0.24 * NdotL) * thinCrest * smoothstep(0.02, 0.45, L.y);
  vec3 sssTint = mix(uShallowColor, vec3(0.05, 0.95, 0.74), 0.62);
  refractedColor += sssTint * uSunColor * sssMask * 0.62;

  // Analytical sky reflection via Schlick Fresnel (clamped for grazing wave micro-masking)
  vec3 R = reflect(-V, N);
  float reflUp = clamp(R.y, 0.0, 1.0);
  vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(reflUp, 0.55));
  float sunReflGlow = pow(max(dot(R, L), 0.0), 12.0);
  skyRefl += uSunColor * sunReflGlow * 0.35;

  skyRefl *= uReflectTint;
  float fresnel = clamp(0.02 + 0.94 * pow(1.0 - NdotV, 5.0), 0.02, 0.86) * uReflectAmt.x;
  // Tame the cyan: pull the refracted body slightly toward its luma, more so with distance
  float bodyLuma = dot(refractedColor, vec3(0.299, 0.587, 0.114));
  float farDesat = smoothstep(60.0, 900.0, camDist);
  refractedColor = mix(vec3(bodyLuma), refractedColor, mix(0.70, 0.5, farDesat));
  vec3 surfaceColor = mix(refractedColor, skyRefl, fresnel);

  // Tri-lobe GGX sun specular glints (crisp capillary diamonds + tight sparkle + soft sun path)
  float glintFade = 1.0 - smoothstep(25.0, 260.0, camDist);
  float specGlint = ggxSpecular(N, V, L, 0.026) * 1.35 * glintFade;
  float specTight = ggxSpecular(N, V, L, 0.052) * 1.35;
  float specBroad = ggxSpecular(N, V, L, 0.19) * 0.36;
  float sunVis = smoothstep(0.0, 0.12, L.y);
  surfaceColor += uSunColor * (specGlint + specTight + specBroad) * uReflectAmt.y * NdotL * sunVis * (0.38 + 0.62 * fresnel);

  // --- Organic lacy whitewater foam ---
  vec2 foamDrift = uWindDir * (uTime * 0.28);
  float foamNoise = fbmFoam(vWorldPos.xz * 0.42 - foamDrift);
  float fineLace = fbmFoam(vWorldPos.xz * 1.35 + foamDrift * 0.65 + vec2(3.7, 7.1));
  float lacyPattern = foamNoise * 0.62 + fineLace * 0.38;

  // 1. Steep wave crests (Jacobian pinching + crest height)
  float crestTrigger = smoothstep(0.66, 0.22, vJacobian) * smoothstep(0.12, 0.75, vWaveHeight + 0.25);
  float crestFoam = smoothstep(0.36, 0.68, lacyPattern + crestTrigger * 0.58) * crestTrigger;

  // 2. Shorebreak surf lines restricted to true beach proximity (never striping shallow lagoons)
  float offshore = vWorldPos.z - uShoreZ;
  float beachProximity = 1.0 - smoothstep(10.0, 24.0, offshore);
  float shoreZone = smoothstep(-0.3, 0.55, offshore) * (1.0 - smoothstep(1.6, 3.2, depth)) * beachProximity;
  float warpedOffshore = offshore + (foamNoise - 0.5) * 4.5 + sin(vWorldPos.x * 0.045) * 1.4;
  float surfWave = 0.5 + 0.5 * sin(warpedOffshore * 0.85 + uTime * 1.9);
  float shoreRibbon = pow(surfWave, 2.6) * shoreZone;
  float swashEdge = smoothstep(0.95, 0.0, abs(offshore - 0.65 - 0.55 * sin(uTime * 1.35 + vWorldPos.x * 0.07))) * smoothstep(-0.5, 0.1, offshore);
  float shoreFoam = clamp(
    smoothstep(0.36, 0.70, lacyPattern + shoreRibbon * 0.52) * (0.35 + 0.65 * shoreRibbon) * shoreZone +
    swashEdge * smoothstep(0.28, 0.62, fineLace + 0.32) * 0.82,
    0.0,
    1.0
  );

  // 3. Outer reef breaker line when uIsLagoon > 0.5
  float reefFoam = 0.0;
  if (uIsLagoon > 0.5) {
    float reefWarp = (foamNoise - 0.5) * 14.0 + sin(vWorldPos.x * 0.028) * 4.5;
    float reefDist = (offshore + reefWarp - 110.0) / 11.0;
    float reefBand = exp(-reefDist * reefDist);
    float reefTrigger = reefBand * (0.35 + 0.65 * smoothstep(0.05, 0.45, vWaveHeight));
    reefFoam = smoothstep(0.38, 0.72, lacyPattern + reefTrigger * 0.55) * reefTrigger;
  }

  // 4. Board wake: semi-transparent aerated trail. Bright and dense right at the board, then it
  //    tears into lacy streaks (threshold rises with age) and is gone after ~5 s.
  float wakeFoam = 0.0;
  float wakeTurq = 0.0;
  float riderFlat = length(vWorldPos.xz - uRiderPos.xz);
  if (riderFlat < 70.0) {
    float sumW = 0.0;
    float sumWAge = 0.0;
    for (int i = 0; i < MAX_WAKE_POINTS; i++) {
      if (i >= uWakeCount) break;
      vec4 wp = uWakePoints[i];
      float age = wp.z;
      vec2 dv = vWorldPos.xz - wp.xy;
      float radius = 0.55 + age * 0.30;
      float d2 = dot(dv, dv);
      if (d2 > radius * radius * 2.4 || wp.w <= 0.001) continue;
      float radial = exp(-d2 / (radius * radius) * 1.7);
      float life = 1.0 - smoothstep(0.8, 4.9, age);
      sumW += radial * life * wp.w * (0.55 + 0.75 * exp(-age * 2.2));
      sumWAge += radial * life * wp.w * age;
    }
    // Board contact patch while planing on the water
    float riderOnWater = 1.0 - smoothstep(0.35, 1.5, uRiderPos.y);
    float contact = exp(-riderFlat * riderFlat * 2.2) * riderOnWater;
    sumW += contact * 0.35;
    float meanAge = sumWAge / max(sumW, 1e-3) / 4.9;
    float wakeMask = clamp(sumW, 0.0, 1.4);

    float wakeLace = fbmLod(vWorldPos.xz * 1.7 - foamDrift * 0.3, footprint * 1.7) * 0.65
                   + fbmLod(vWorldPos.xz * 4.6 + vec2(5.3, 1.7), footprint * 4.6) * 0.35;
    wakeLace = clamp((wakeLace - 0.47) * 2.0 + 0.5, 0.0, 1.0);
    float thr = 0.40 + meanAge * 0.26;
    float v = wakeLace * 0.62 + min(wakeMask, 1.0) * 0.40;
    wakeFoam = smoothstep(thr, thr + 0.26 + footprint * 0.1, v) * smoothstep(0.04, 0.34, wakeMask) * 0.82;
    wakeTurq = smoothstep(thr - 0.20, thr + 0.05, v) * smoothstep(0.02, 0.2, wakeMask);
  }

  // 5. Wind-driven whitecaps: absent below ~10 kt, scattered at 20 kt, widespread by 30+ kt.
  //    Mid-scale breaking clusters locked to wave crests. Each lattice cell has a birth -> decay
  //    lifecycle and re-rolls whether it breaks every cycle. Soft lacy texture comes from LOD-faded fBM
  //    pushed through a wide smoothstep band, so there are no hard 1-pixel speckles and detail fades
  //    out with the pixel footprint instead of shimmering.
  float capCover = pow(clamp((uWindKnots - 10.0) / 24.0, 0.0, 1.0), 1.15);
  float whitecap = 0.0;
  if (capCover > 0.001 && vAmpScale > 0.35) {
    vec2 wD = normalize(uWindDir + vec2(1e-5, 0.0));
    float cellSize = 7.5 * (1.0 + smoothstep(80.0, 500.0, camDist) * 1.2);
    float chance = 0.42 + capCover * 0.58;
    vec2 cq = (vWorldPos.xz - wD * (uTime * 2.2)) / cellSize;
    float breakLife = capLife(cq, uTime, chance);
    float trailLife = capLife((vWorldPos.xz - wD * (uTime * 2.2 + 7.0)) / cellSize, uTime, chance);
    float edgeN = fbmLod(vWorldPos.xz * 0.55 + wD * uTime * 0.4, footprint * 0.55);
    float crestMask = smoothstep(-0.12, 0.32, vWaveHeight + (edgeN - 0.5) * 0.8 + (0.6 - vJacobian) * 0.45);
    float density = clamp((breakLife * 1.9 + 0.5 * trailLife) * (0.75 + 0.6 * capCover), 0.0, 1.0) * crestMask;
    // Streaky lace: noise is stretched along the wind (low frequency downwind, high across) so foam breaks
    // into fine downwind-trailing filaments instead of round blobs; a second finer layer erodes the edges.
    vec2 wP = vec2(-wD.y, wD.x);
    vec2 capUV = vec2(dot(vWorldPos.xz, wD) * 0.30 - uTime * 0.35, dot(vWorldPos.xz, wP) * 3.2);
    vec2 capUV2 = vec2(dot(vWorldPos.xz, wD) * 0.62 - uTime * 0.5 + 4.3, dot(vWorldPos.xz, wP) * 7.5 + 2.9);
    float streakFp = footprint * 1.9;
    float lace = fbmLod(capUV, streakFp) * 0.58 + fbmLod(capUV2, streakFp * 2.4) * 0.42;
    lace = clamp((lace - 0.47) * 2.2 + 0.5, 0.0, 1.0);
    // thin the foam toward the lee side of each crest so it trails off downwind and fades softly
    float crestTrail = smoothstep(-0.1, 0.4, vWaveHeight) * (1.0 - 0.45 * smoothstep(0.5, 1.0, vJacobian));
    float band = 0.22 + footprint * 0.1;
    float thrCap = 0.60 - density * 0.26;
    whitecap = smoothstep(thrCap, thrCap + band, lace) * smoothstep(0.02, 0.18, density) * crestTrail * 0.9;
    whitecap *= 1.0 - smoothstep(450.0, 1000.0, camDist);
  }

  // Fade micro-foam gracefully toward the distant horizon to avoid harsh noise
  float foamDistFade = 1.0 - smoothstep(260.0, 950.0, camDist);
  float totalFoam = clamp((crestFoam * 0.9 + shoreFoam * 0.92 + reefFoam * 0.88 + wakeFoam) * foamDistFade + whitecap * 0.9, 0.0, 1.0);

  // Submerged aerated turquoise-bubble underlayer for organic foam transitions
  float bubbleUnder = smoothstep(0.06, 0.42, totalFoam) * (1.0 - smoothstep(0.52, 0.88, totalFoam));
  vec3 aeratedColor = mix(uShallowColor, vec3(0.45, 0.92, 0.90), 0.45) * (0.55 + 0.45 * NdotL);
  surfaceColor = mix(surfaceColor, aeratedColor, max(bubbleUnder * 0.48, wakeTurq * 0.34 * (1.0 - totalFoam)));

  vec3 foamLit = mix(uSkyHorizon * 0.78, vec3(0.97, 0.98, 1.0) * (0.72 + 0.35 * uSunColor), 0.45 + 0.55 * NdotL);
  surfaceColor = mix(surfaceColor, foamLit, smoothstep(0.14, 0.86, totalFoam));

  // Smooth atmospheric horizon haze matching the sky horizon
  float fogFactor = 1.0 - exp(-pow(camDist * 0.0024, 1.3));
  fogFactor = max(fogFactor, smoothstep(500.0, 1200.0, camDist));
  float sunHaze = pow(max(dot(-V, L), 0.0), 5.0) * 0.25;
  vec3 horizonFogColor = mix(uSkyHorizon, uSunColor, sunHaze * (1.0 - clamp(L.y, 0.0, 1.0)));
  vec3 finalColor = mix(surfaceColor, horizonFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(finalColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function mapRadialCoord(normalized: number): number {
  const sign = normalized < 0 ? -1 : 1;
  const absU = Math.abs(normalized);
  const nonlinearScale = HORIZON_RADIUS - LINEAR_SCALE;
  return sign * (LINEAR_SCALE * absU + nonlinearScale * Math.pow(absU, NONLINEAR_POWER));
}

function buildRadialOceanGeometry(): THREE.BufferGeometry {
  const vertsPerSide = GRID_SEGMENTS + 1;
  const vertexCount = vertsPerSide * vertsPerSide;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  let ptr = 0;
  let uvPtr = 0;
  for (let iz = 0; iz < vertsPerSide; iz++) {
    const vz = (iz / GRID_SEGMENTS) * 2 - 1;
    const z = mapRadialCoord(vz);
    for (let ix = 0; ix < vertsPerSide; ix++) {
      const vx = (ix / GRID_SEGMENTS) * 2 - 1;
      const x = mapRadialCoord(vx);

      positions[ptr++] = x;
      positions[ptr++] = 0;
      positions[ptr++] = z;

      uvs[uvPtr++] = ix / GRID_SEGMENTS;
      uvs[uvPtr++] = iz / GRID_SEGMENTS;
    }
  }

  const indexCount = GRID_SEGMENTS * GRID_SEGMENTS * 6;
  const indices = new Uint32Array(indexCount);
  let iPtr = 0;
  for (let iz = 0; iz < GRID_SEGMENTS; iz++) {
    for (let ix = 0; ix < GRID_SEGMENTS; ix++) {
      const a = iz * vertsPerSide + ix;
      const b = a + 1;
      const c = a + vertsPerSide;
      const d = c + 1;

      indices[iPtr++] = a;
      indices[iPtr++] = c;
      indices[iPtr++] = b;

      indices[iPtr++] = b;
      indices[iPtr++] = c;
      indices[iPtr++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

export class OceanMesh {
  public readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly waveDirAmp: THREE.Vector4[];
  private readonly waveSteepPhase: THREE.Vector2[];
  private readonly wakeUniforms: THREE.Vector4[];
  private disposed = false;

  constructor(initialSpot?: SpotConfig) {
    this.waveDirAmp = Array.from({ length: MAX_WAVES }, () => new THREE.Vector4(0, -1, 20, 0));
    this.waveSteepPhase = Array.from({ length: MAX_WAVES }, () => new THREE.Vector2(0, 0));
    this.wakeUniforms = Array.from({ length: MAX_WAKE_POINTS }, () => new THREE.Vector4(0, 0, 99, 0));

    const geometry = buildRadialOceanGeometry();
    const material = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERTEX_SHADER,
      fragmentShader: OCEAN_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uShoreZ: { value: -45 },
        uSeabedSlope: { value: 0.045 },
        uIsLagoon: { value: 0 },
        uWaveCount: { value: 0 },
        uWaveDirAmp: { value: this.waveDirAmp },
        uWaveSteepPhase: { value: this.waveSteepPhase },
        uShallowColor: { value: new THREE.Color('#19b5b8') },
        uDeepColor: { value: new THREE.Color('#052744') },
        uSunDir: { value: new THREE.Vector3(0.4, 0.5, -0.75).normalize() },
        uSunColor: { value: new THREE.Color('#fff1d4') },
        uReflectTint: { value: new THREE.Vector3(1, 1, 1) },
        uReflectAmt: { value: new THREE.Vector2(1, 1) },
        uSkyHorizon: { value: new THREE.Color('#b5d6e6') },
        uSkyZenith: { value: new THREE.Color('#1a5ba8') },
        uWindDir: { value: new THREE.Vector2(1, 0) },
        uWindKnots: { value: 15 },
        uRiderPos: { value: new THREE.Vector3(0, 0, 0) },
        uWakeCount: { value: 0 },
        uWakePoints: { value: this.wakeUniforms },
      },
      side: THREE.FrontSide,
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'OceanMesh';
    this.mesh.frustumCulled = false;

    if (initialSpot) {
      this.updateSpot(initialSpot);
    }
  }

  public updateSpot(spot: SpotConfig): void {
    if (this.disposed) return;

    const uniforms = this.mesh.material.uniforms;
    if (uniforms.uShoreZ) uniforms.uShoreZ.value = spot.shoreZ;
    if (uniforms.uSeabedSlope) uniforms.uSeabedSlope.value = spot.seabedSlope;
    if (uniforms.uIsLagoon) uniforms.uIsLagoon.value = spot.id === 'lagoon-reef' ? 1.0 : 0.0;
    if (uniforms.uShallowColor) (uniforms.uShallowColor.value as THREE.Color).set(spot.shallowColor);
    if (uniforms.uDeepColor) (uniforms.uDeepColor.value as THREE.Color).set(spot.deepColor);

    const count = Math.min(spot.waves.length, MAX_WAVES);
    if (uniforms.uWaveCount) uniforms.uWaveCount.value = count;

    for (let i = 0; i < MAX_WAVES; i++) {
      const wave = spot.waves[i];
      const da = this.waveDirAmp[i];
      const sp = this.waveSteepPhase[i];
      if (!da || !sp) continue;

      if (wave) {
        da.set(wave.dirX, wave.dirZ, wave.wavelength, wave.amplitude);
        sp.set(wave.steepness, wave.phase);
      } else {
        da.set(0, -1, 20, 0);
        sp.set(0, 0);
      }
    }

    // Overcast spots: darker, colder reflection so the sea reads as deep green-blue rather than silver
    const rocky = spot.id === 'rocky-coast';
    if (uniforms.uReflectTint) (uniforms.uReflectTint.value as THREE.Vector3).set(...(rocky ? [0.46, 0.6, 0.66] : [1, 1, 1]) as [number, number, number]);
    if (uniforms.uReflectAmt) (uniforms.uReflectAmt.value as THREE.Vector2).set(rocky ? 0.62 : 1, rocky ? 0.4 : 1);

    // Match warm sun glint tint to spot elevation
    if (uniforms.uSunColor) {
      const sunCol = uniforms.uSunColor.value as THREE.Color;
      if (spot.id === 'rocky-coast') {
        sunCol.set('#ffd9a3');
      } else if (spot.id === 'lagoon-reef') {
        sunCol.set('#fff9ea');
      } else {
        sunCol.set('#ffefd1');
      }
    }
  }

  public update(
    time: number,
    riderPos: THREE.Vector3,
    windDirRad: number,
    sunDir: THREE.Vector3,
    skyHorizon: THREE.Color,
    skyZenith: THREE.Color,
    wakePoints: readonly WakePoint[],
    windKnots = 15,
  ): void {
    if (this.disposed) return;

    // Snap ocean grid XZ in discrete steps following rider to prevent vertex swimming
    const snappedX = Math.round(riderPos.x / GRID_SNAP_STEP) * GRID_SNAP_STEP;
    const snappedZ = Math.round(riderPos.z / GRID_SNAP_STEP) * GRID_SNAP_STEP;
    this.mesh.position.set(snappedX, 0, snappedZ);

    const uniforms = this.mesh.material.uniforms;
    if (uniforms.uTime) uniforms.uTime.value = time;
    if (uniforms.uWindDir) {
      (uniforms.uWindDir.value as THREE.Vector2).set(
        Math.cos(windDirRad),
        Math.sin(windDirRad)
      );
    }
    if (uniforms.uWindKnots) uniforms.uWindKnots.value = windKnots;
    if (uniforms.uSunDir) (uniforms.uSunDir.value as THREE.Vector3).copy(sunDir).normalize();
    if (uniforms.uSkyHorizon) (uniforms.uSkyHorizon.value as THREE.Color).copy(skyHorizon);
    if (uniforms.uSkyZenith) (uniforms.uSkyZenith.value as THREE.Color).copy(skyZenith);
    if (uniforms.uRiderPos) (uniforms.uRiderPos.value as THREE.Vector3).copy(riderPos);

    const count = Math.min(wakePoints.length, MAX_WAKE_POINTS);
    const startIdx = wakePoints.length - count;
    if (uniforms.uWakeCount) uniforms.uWakeCount.value = count;
    for (let i = 0; i < count; i++) {
      const src = wakePoints[startIdx + i];
      const dst = this.wakeUniforms[i];
      if (src && dst) {
        dst.set(src.x, src.z, src.age, src.intensity);
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
