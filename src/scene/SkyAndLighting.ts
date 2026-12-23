import * as THREE from 'three';
import type { SpotConfig } from '../types';

export interface SkyColorPalette {
  zenith: THREE.Color;
  horizon: THREE.Color;
  sun: THREE.Color;
}

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDir;

void main() {
  vWorldDir = normalize(position);
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uSunColor;
uniform vec3 uGroundColor;
uniform float uTime;
uniform vec2 uWindDir;
uniform float uCloudCoverage;

varying vec3 vWorldDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);

  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));

  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    value += amp * valueNoise(p);
    p = rot * p * 2.04 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return value;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);

  float y = dir.y;
  float up = max(y, 0.0);
  float sunCos = dot(dir, sunDir);
  float sunElevation = clamp(sunDir.y, 0.0, 1.0);

  // Rayleigh vertical scattering gradient from horizon to zenith
  float zenithBlend = pow(up, 0.52);
  vec3 sky = mix(uHorizonColor, uZenithColor, zenithBlend);

  // Dense lower-atmosphere horizon airmass band
  float horizonBand = pow(1.0 - up, 5.5);
  vec3 warmHorizon = mix(uHorizonColor, uSunColor * 0.95 + vec3(0.18, 0.14, 0.10), (1.0 - sunElevation) * 0.45);
  sky = mix(sky, warmHorizon, horizonBand * 0.55);

  // Mie forward scattering halo around the sun
  float mieWide = pow(max(sunCos, 0.0), 6.0);
  float mieTight = pow(max(sunCos, 0.0), 48.0);
  float mieCorona = pow(max(sunCos, 0.0), 420.0);

  float lowSunBoost = mix(1.45, 0.72, smoothstep(0.15, 0.75, sunElevation));
  sky += uSunColor * mieWide * 0.24 * lowSunBoost * (0.45 + 0.55 * horizonBand);
  sky += uSunColor * mieTight * 0.48 * lowSunBoost;
  sky += uSunColor * mieCorona * 1.65;

  // Crisp solar disc
  float sunDisc = smoothstep(0.99945, 0.99982, sunCos);
  sky += uSunColor * sunDisc * 5.5;

  // Layered procedural fBM clouds projected onto a curved sky dome
  if (y > 0.008) {
    float domeDist = 1.0 / (y + 0.13);
    vec2 cloudUV = dir.xz * domeDist * 0.48;
    vec2 drift = uWindDir * (uTime * 0.0065);

    // High wispy cirrus layer
    float cirrus = fbm(cloudUV * 2.1 + drift * 1.45);
    float cirrusMask = smoothstep(0.56, 0.84, cirrus) * 0.28;

    // Mid-altitude coastal cumulus layer
    float baseCloud = fbm(cloudUV * 1.05 + drift);
    float detailCloud = fbm(cloudUV * 2.6 - drift * 0.55 + vec2(4.2, 8.7));
    float density = baseCloud * 0.74 + detailCloud * 0.26;

    float threshold = mix(0.62, 0.46, uCloudCoverage);
    float cumulusMask = smoothstep(threshold, threshold + 0.24, density);

    // Directional sun-side cloud illumination (silver lining + shaded belly)
    vec2 sunStep = sunDir.xz * 0.09;
    float towardSunDensity = fbm((cloudUV + sunStep) * 1.05 + drift);
    float cloudLight = clamp(0.68 + (density - towardSunDensity) * 2.6, 0.25, 1.25);

    vec3 cloudShadowCol = mix(uZenithColor * 0.58, uHorizonColor * 0.76, 0.55);
    vec3 cloudLitCol = mix(vec3(0.96, 0.97, 1.0), uSunColor, 0.28 + (1.0 - sunElevation) * 0.22);
    vec3 cloudColor = mix(cloudShadowCol, cloudLitCol, clamp(cloudLight, 0.0, 1.0));

    // Silver-lining forward scatter on cloud edges near the sun
    float silverLining = pow(max(sunCos, 0.0), 10.0) * (1.0 - cumulusMask * 0.55) * cumulusMask;
    cloudColor += uSunColor * silverLining * 0.75;

    // Fade clouds smoothly near the horizon to prevent aliasing
    float horizonFade = smoothstep(0.012, 0.16, y);
    float totalCloud = clamp((cumulusMask * 0.78 + cirrusMask) * horizonFade, 0.0, 0.92);
    sky = mix(sky, cloudColor, totalCloud);
  }

  // Below horizon: ocean/ground reflection bounce (important for PMREM envMap)
  if (y < 0.0) {
    float belowBlend = smoothstep(0.0, -0.32, y);
    sky = mix(uHorizonColor, uGroundColor, belowBlend);
  }

  gl_FragColor = vec4(sky, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class SkyAndLighting {
  public readonly skyMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;

  private readonly scene: THREE.Scene;
  private readonly sunDirection = new THREE.Vector3(0.4, 0.5, -0.75).normalize();
  private readonly skyColors: SkyColorPalette = {
    zenith: new THREE.Color('#1d5ea8'),
    horizon: new THREE.Color('#a6d2e8'),
    sun: new THREE.Color('#fff1d4'),
  };
  private readonly groundColor = new THREE.Color('#0c3852');

  private readonly pmremScene: THREE.Scene;
  private readonly pmremSkyMesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    const skyUniforms = {
      uSunDir: { value: this.sunDirection.clone() },
      uZenithColor: { value: this.skyColors.zenith.clone() },
      uHorizonColor: { value: this.skyColors.horizon.clone() },
      uSunColor: { value: this.skyColors.sun.clone() },
      uGroundColor: { value: this.groundColor.clone() },
      uTime: { value: 0 },
      uWindDir: { value: new THREE.Vector2(1, 0) },
      uCloudCoverage: { value: 0.45 },
    };

    const skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      uniforms: skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    const skyGeometry = new THREE.SphereGeometry(1800, 48, 32);
    this.skyMesh = new THREE.Mesh(skyGeometry, skyMaterial);
    this.skyMesh.name = 'SkyDome';
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -100;
    this.scene.add(this.skyMesh);

    // Offscreen sky scene for fast PMREM environment map generation
    this.pmremScene = new THREE.Scene();
    const pmremGeo = new THREE.SphereGeometry(40, 32, 20);
    this.pmremSkyMesh = new THREE.Mesh(pmremGeo, skyMaterial);
    this.pmremScene.add(this.pmremSkyMesh);

    // Primary sun directional light with 2048x2048 PCFSoftShadowMap following the rider
    this.sunLight = new THREE.DirectionalLight('#fff4de', 2.9);
    this.sunLight.name = 'SunLight';
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 360;
    this.sunLight.shadow.camera.left = -55;
    this.sunLight.shadow.camera.right = 55;
    this.sunLight.shadow.camera.top = 55;
    this.sunLight.shadow.camera.bottom = -55;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.03;
    this.sunLight.shadow.radius = 2.5;
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(140);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Sky blue / ocean teal bounce hemisphere light
    this.hemiLight = new THREE.HemisphereLight('#87c5f0', '#125a6c', 0.85);
    this.hemiLight.name = 'SkyOceanHemisphereLight';
    this.scene.add(this.hemiLight);
  }

  public updateSpot(spot: SpotConfig, renderer: THREE.WebGLRenderer): void {
    if (this.disposed) return;

    const elevRad = THREE.MathUtils.degToRad(spot.sunElevationDeg);
    const azimRad = THREE.MathUtils.degToRad(spot.sunAzimuthDeg);
    this.sunDirection
      .set(
        Math.cos(azimRad) * Math.cos(elevRad),
        Math.sin(elevRad),
        Math.sin(azimRad) * Math.cos(elevRad)
      )
      .normalize();

    // Derive physically grounded sky palette from spot sun angle and coastal atmosphere
    const shallow = new THREE.Color(spot.shallowColor);
    const deep = new THREE.Color(spot.deepColor);
    this.groundColor.copy(deep).lerp(shallow, 0.32);

    let cloudCoverage = 0.42;
    let sunIntensity = 2.9;
    let hemiIntensity = 0.85;

    if (spot.id === 'rocky-coast') {
      // Dramatic low-sun Atlantic/Pacific golden-slate coastal light
      this.skyColors.zenith.set('#183c6b');
      this.skyColors.horizon.set('#c9b8a8');
      this.skyColors.sun.set('#ffd9a3');
      cloudCoverage = 0.58;
      sunIntensity = 2.75;
      hemiIntensity = 0.78;
    } else if (spot.id === 'lagoon-reef') {
      // High tropical sun, crisp cerulean zenith, luminous aqua-tinted horizon
      this.skyColors.zenith.set('#0e5db8');
      this.skyColors.horizon.set('#b8e7f2');
      this.skyColors.sun.set('#fff9ea');
      cloudCoverage = 0.34;
      sunIntensity = 3.25;
      hemiIntensity = 0.98;
    } else {
      // Sandy Beach: balanced warm coastal afternoon
      this.skyColors.zenith.set('#1a5ba8');
      this.skyColors.horizon.set('#b5d6e6');
      this.skyColors.sun.set('#ffefd1');
      cloudCoverage = 0.44;
      sunIntensity = 3.0;
      hemiIntensity = 0.88;
    }

    const uniforms = this.skyMesh.material.uniforms;
    if (uniforms.uSunDir) (uniforms.uSunDir.value as THREE.Vector3).copy(this.sunDirection);
    if (uniforms.uZenithColor) (uniforms.uZenithColor.value as THREE.Color).copy(this.skyColors.zenith);
    if (uniforms.uHorizonColor) (uniforms.uHorizonColor.value as THREE.Color).copy(this.skyColors.horizon);
    if (uniforms.uSunColor) (uniforms.uSunColor.value as THREE.Color).copy(this.skyColors.sun);
    if (uniforms.uGroundColor) (uniforms.uGroundColor.value as THREE.Color).copy(this.groundColor);
    if (uniforms.uWindDir) {
      (uniforms.uWindDir.value as THREE.Vector2).set(
        Math.cos(spot.windDirectionRad),
        Math.sin(spot.windDirectionRad)
      );
    }
    if (uniforms.uCloudCoverage) uniforms.uCloudCoverage.value = cloudCoverage;

    this.sunLight.color.copy(this.skyColors.sun);
    this.sunLight.intensity = sunIntensity;
    this.sunLight.position
      .copy(this.sunLight.target.position)
      .addScaledVector(this.sunDirection, 140);

    this.hemiLight.color.copy(this.skyColors.zenith).lerp(this.skyColors.horizon, 0.45);
    this.hemiLight.groundColor.copy(this.groundColor);
    this.hemiLight.intensity = hemiIntensity;

    // Ensure PCFSoftShadowMap is enabled when shadows are active
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // Rebuild PMREM environment map from the physical sky dome
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    pmremGenerator.compileEquirectangularShader();
    const nextEnvTarget = pmremGenerator.fromScene(this.pmremScene, 0.03);
    pmremGenerator.dispose();

    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
    }
    this.envRenderTarget = nextEnvTarget;
    this.scene.environment = nextEnvTarget.texture;
  }

  public update(time: number, riderPos: THREE.Vector3): void {
    if (this.disposed) return;

    const uTime = this.skyMesh.material.uniforms.uTime;
    if (uTime) {
      uTime.value = time;
    }

    // Keep sky dome centered on rider XZ so horizon stays infinitely distant
    this.skyMesh.position.set(riderPos.x, 0, riderPos.z);

    // Follow rider with shadow frustum so rider, board, and kite stay sharply shadowed
    this.sunLight.target.position.set(riderPos.x, Math.max(riderPos.y, 0), riderPos.z);
    this.sunLight.position
      .copy(this.sunLight.target.position)
      .addScaledVector(this.sunDirection, 140);
    this.sunLight.target.updateMatrixWorld();
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDirection.clone();
  }

  public getSkyColors(): SkyColorPalette {
    return {
      zenith: this.skyColors.zenith.clone(),
      horizon: this.skyColors.horizon.clone(),
      sun: this.skyColors.sun.clone(),
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.scene.remove(this.skyMesh);
    this.scene.remove(this.sunLight);
    this.scene.remove(this.sunLight.target);
    this.scene.remove(this.hemiLight);

    if (this.envRenderTarget) {
      if (this.scene.environment === this.envRenderTarget.texture) {
        this.scene.environment = null;
      }
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }

    this.skyMesh.geometry.dispose();
    this.pmremSkyMesh.geometry.dispose();
    this.skyMesh.material.dispose();
  }
}
