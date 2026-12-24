import * as THREE from 'three';
import type { CameraMode, KiteThemeId, SimulationState, SpotConfig, Vec3 } from '../types';
import { sampleOcean } from '../physics/waves';
import { solveLineSet } from '../physics/lines';
import { SkyAndLighting } from './SkyAndLighting';
import { OceanMesh } from './OceanMesh';
import { CoastlineMesh } from './CoastlineMesh';
import { KiteMesh } from './KiteMesh';
import { DEFAULT_KITE_THEME } from './KiteThemes';
import { RiderMesh } from './RiderMesh';
import { SpraySystem } from './SpraySystem';
import { CameraRig, type PovMount } from './CameraRig';

export type QualityLevel = 'low' | 'high';

export class SceneController {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;

  private readonly container: HTMLElement;
  private readonly sky: SkyAndLighting;
  private readonly ocean: OceanMesh;
  private readonly coastline: CoastlineMesh;
  private readonly kiteMesh: KiteMesh;
  private readonly riderMesh: RiderMesh;
  private readonly spray: SpraySystem;
  private readonly cameraRig: CameraRig;
  private readonly riderVec = new THREE.Vector3();
  private readonly visualHarnessVec = new THREE.Vector3();
  private readonly toKiteVec = new THREE.Vector3();
  private readonly barRightVec = new THREE.Vector3();
  private readonly worldUpVec = new THREE.Vector3(0, 1, 0);
  private readonly povMount: PovMount = {
    pos: new THREE.Vector3(),
    up: new THREE.Vector3(0, 1, 0),
    lookHint: new THREE.Vector3(),
  };
  private readonly resizeObserver: ResizeObserver;
  private quality: QualityLevel = 'high';

  constructor(
    container: HTMLElement,
    initialSpot: SpotConfig,
    initialKiteTheme: KiteThemeId = DEFAULT_KITE_THEME,
  ) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(58, aspect, 0.07, 2800);

    this.sky = new SkyAndLighting(this.scene);
    this.sky.updateSpot(initialSpot, this.renderer);

    this.ocean = new OceanMesh(initialSpot);
    this.scene.add(this.ocean.mesh);

    this.coastline = new CoastlineMesh(initialSpot);
    this.scene.add(this.coastline.group);

    this.kiteMesh = new KiteMesh(undefined, initialKiteTheme);
    this.scene.add(this.kiteMesh.group);

    this.riderMesh = new RiderMesh();
    this.scene.add(this.riderMesh.group);

    this.spray = new SpraySystem();
    this.scene.add(this.spray.group);

    this.cameraRig = new CameraRig();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    window.addEventListener('resize', this.handleResize);
    if (import.meta.env.DEV) {
      (window as unknown as { __upwindScene?: SceneController }).__upwindScene = this;
    }
  }

  /**
   * Quality preset. 'high' (default): shadows on, pixel ratio cap 2, full instanced detail.
   * 'low': shadows off, pixel ratio 1, half of the instanced grass/props.
   */
  public setQuality(level: QualityLevel): void {
    this.quality = level;
    const high = level === 'high';
    this.renderer.setPixelRatio(high ? Math.min(window.devicePixelRatio || 1, 2) : 1);
    this.renderer.setSize(
      this.container.clientWidth || window.innerWidth,
      Math.max(1, this.container.clientHeight || window.innerHeight),
    );
    this.renderer.shadowMap.enabled = high;
    this.applyQualityToScene(true);
  }

  public getQuality(): QualityLevel {
    return this.quality;
  }

  private applyQualityToScene(recompile = false): void {
    const high = this.quality === 'high';
    this.scene.traverse((obj) => {
      const light = obj as THREE.Light & { castShadow?: boolean };
      if (light.isLight && 'castShadow' in light) {
        if (light.userData.baseCastShadow === undefined) light.userData.baseCastShadow = light.castShadow;
        light.castShadow = high && light.userData.baseCastShadow === true;
      }
      const inst = obj as THREE.InstancedMesh;
      if (inst.isInstancedMesh) {
        if (inst.userData.baseCount === undefined || inst.userData.baseCount < inst.count) {
          inst.userData.baseCount = inst.count;
        }
        inst.count = high ? inst.userData.baseCount : Math.ceil(inst.userData.baseCount * 0.5);
      }
      const mesh = obj as THREE.Mesh;
      if (recompile && mesh.isMesh && !Array.isArray(mesh.material)) {
        (mesh.material as THREE.Material).needsUpdate = true;
      }
    });
  }

  private readonly handleResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  public applySpot(spot: SpotConfig): void {
    this.sky.updateSpot(spot, this.renderer);
    this.ocean.updateSpot(spot);
    this.coastline.rebuildForSpot(spot);
    if (this.quality !== 'high') this.applyQualityToScene();
    this.resetView();
  }

  public resetView(): void {
    this.spray.reset();
    this.cameraRig.reset();
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraRig.setMode(mode);
  }

  /** Slow-mo replay orbit camera: clip progress 0..1, or null to leave it. */
  public setReplayOrbit(progress: number | null): void {
    this.cameraRig.setReplayOrbit(progress);
  }

  public getCameraMode(): CameraMode {
    return this.cameraRig.getMode();
  }

  public setKiteTheme(themeId: KiteThemeId): void {
    this.kiteMesh.applyTheme(themeId);
  }

  public getKiteTheme(): KiteThemeId {
    return this.kiteMesh.getTheme();
  }

  public triggerSplash(pos: Vec3, intensity: number): void {
    this.spray.triggerSplash(pos, intensity);
  }

  public render(state: SimulationState, spot: SpotConfig, dt: number): void {
    this.riderVec.set(state.board.position.x, state.board.position.y, state.board.position.z);

    this.sky.update(state.time, this.riderVec);
    this.spray.update(state.board, state.rider, state.windDirectionRad, state.windKnots, dt);

    const skyColors = this.sky.getSkyColors();
    const sunDir = this.sky.getSunDirection();
    this.ocean.update(
      state.time,
      this.riderVec,
      state.windDirectionRad,
      sunDir,
      skyColors.horizon,
      skyColors.zenith,
      this.spray.getWakePoints(),
      state.windKnots,
    );
    this.coastline.update(
      state.time,
      state.windDirectionRad,
      state.windKnots,
      sunDir,
      skyColors.horizon,
      skyColors.zenith,
    );

    // 1. Update rider body/legs first so we get the exact visual harness hook position in world space
    this.riderMesh.update(state.board, state.rider, state.lines, state.time);
    this.riderMesh.getVisualHarnessPos(this.visualHarnessVec);

    // 2. Anchor the visual control bar cleanly within arm's reach of the rider's actual visual harness hook
    //    so both hands ALWAYS grip the carbon bar physically (in Chase, Cinematic, AND first-person POV!)
    this.toKiteVec.set(
      state.kite.position.x - this.visualHarnessVec.x,
      state.kite.position.y - this.visualHarnessVec.y,
      state.kite.position.z - this.visualHarnessVec.z,
    );
    if (this.toKiteVec.lengthSq() > 1e-4) {
      this.toKiteVec.normalize();
    } else {
      this.toKiteVec.set(1, 0.5, 0).normalize();
    }
    const visualBarReach = 0.40 - state.rider.barSheeting * 0.16; // 0.40m depowered -> 0.24m sheeted in
    const visualBarCenter: Vec3 = {
      x: this.visualHarnessVec.x + this.toKiteVec.x * visualBarReach,
      y: this.visualHarnessVec.y + this.toKiteVec.y * visualBarReach + 0.14,
      z: this.visualHarnessVec.z + this.toKiteVec.z * visualBarReach,
    };
    this.barRightVec.crossVectors(this.toKiteVec, this.worldUpVec);
    if (this.barRightVec.lengthSq() > 1e-4) {
      this.barRightVec.normalize();
    } else {
      this.barRightVec.set(state.kite.right.x, state.kite.right.y, state.kite.right.z).normalize();
    }
    const visualLines = solveLineSet(
      visualBarCenter,
      { x: this.barRightVec.x, y: this.barRightVec.y, z: this.barRightVec.z },
      state.rider.barSteer,
      state.kite,
    );
    const visualHarness: Vec3 = {
      x: this.visualHarnessVec.x,
      y: this.visualHarnessVec.y,
      z: this.visualHarnessVec.z,
    };

    // 3. Re-solve rider arm IK onto the exact visual bar & update kite/bar/depower rope to match 1:1
    this.riderMesh.update(state.board, state.rider, visualLines, state.time);
    this.kiteMesh.update(state.kite, visualLines, state.time, visualHarness, sunDir);

    const isPov = this.cameraRig.getMode() === 'pov' && !this.cameraRig.isReplayOrbit();
    this.riderMesh.setHeadVisible(!isPov);
    if (isPov) {
      this.riderMesh.getPovMount(this.povMount.pos, this.povMount.up, this.povMount.lookHint);
    }

    const waveAtCam = sampleOcean(this.camera.position.x, this.camera.position.z, state.time, spot);
    const povState = isPov
      ? { ...state, rider: { ...state.rider, barPos: visualBarCenter, harnessPos: visualHarness } }
      : state;
    this.cameraRig.update(this.camera, povState, waveAtCam.height, dt, isPov ? this.povMount : undefined);

    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.resizeObserver.disconnect();
    this.sky.dispose();
    this.ocean.dispose();
    this.coastline.dispose();
    this.kiteMesh.dispose();
    this.riderMesh.dispose();
    this.spray.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
