import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { getCatalogItem } from '../../core/catalog/catalogRegistry';
import { useProjectStore } from '../../core/state/projectStore';
import { useSelectionStore, type SelectionType } from '../../core/state/selectionStore';
import type { ProjectModel } from '../../core/types';
import {
  buildCables3DGroup,
  disposeCables3DGroup,
  resolveActiveCircuitCableIds,
  updateCableHighlight3D,
} from './cableGeometry3d';
import {
  buildDatacenterEnvironment,
  buildRacksAndDevices3D,
  type BuiltRacksAndDevices3D,
  type DatacenterEnvironment3D,
} from './rackGeometry3d';
import {
  WORLD_SCALE,
  type CameraPreset3D,
  type CatalogResolver,
  type DepthOverflowIssue,
  type LightingMode3D,
  type Viewer3DEntityType,
  type Viewer3DEntityUserData,
  type Viewer3DMetrics,
  type Viewer3DOptions,
  type WebGLRendererLike,
} from './types';

interface CameraTweenState {
  startTimeMs: number;
  durationMs: number;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
}

export interface CameraPresetOptions {
  immediate?: boolean;
}

const DEFAULT_CANVAS_WIDTH = 1280;
const DEFAULT_CANVAS_HEIGHT = 720;
const CAMERA_TWEEN_DURATION_MS = 240;
const CLICK_DRAG_THRESHOLD_PX = 5;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function createDefaultWebGLRenderer(
  canvas: HTMLCanvasElement,
  width: number,
  height: number
): WebGLRendererLike {
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  if (!gl) {
    throw new Error('WebGL context could not be created on this browser or GPU.');
  }

  const renderer = new THREE.WebGLRenderer({
    canvas,
    context: gl as WebGLRenderingContext,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1);
  renderer.setSize(width, height, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  return renderer;
}

function resolveEntityFromObject(obj: THREE.Object3D): Viewer3DEntityUserData | null {
  let cursor: THREE.Object3D | null = obj;
  while (cursor) {
    const data = cursor.userData as Partial<Viewer3DEntityUserData> & {
      isDoor?: boolean;
      isDoorPivot?: boolean;
    };
    if (data.isDoor || data.isDoorPivot) {
      return null;
    }
    if (
      (data.entityType === 'rack' || data.entityType === 'device' || data.entityType === 'cable') &&
      typeof data.entityId === 'string' &&
      data.entityId.length > 0
    ) {
      return {
        entityType: data.entityType,
        entityId: data.entityId,
        rackId: typeof data.rackId === 'string' ? data.rackId : undefined,
        isDepthOverflow: Boolean(data.isDepthOverflow),
        overflowMm: typeof data.overflowMm === 'number' ? data.overflowMm : undefined,
      };
    }
    cursor = cursor.parent;
  }
  return null;
}

/**
 * Demand-driven 3D WebGL rack & cabling viewer backed directly by `useProjectStore`
 * and `useSelectionStore` with zero local mirror state.
 */
export class RackViewer3D {
  private readonly container: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ownsCanvas: boolean;
  private readonly renderer: WebGLRendererLike;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly environment: DatacenterEnvironment3D;

  private readonly onSelectEntity?: Viewer3DOptions['onSelectEntity'];
  private readonly onMetrics?: Viewer3DOptions['onMetrics'];
  private readonly onDepthOverflows?: Viewer3DOptions['onDepthOverflows'];

  private racksBuilt: BuiltRacksAndDevices3D | null = null;
  private cablesGroup: THREE.Group | null = null;

  private currentProject: ProjectModel;
  private selectedType: SelectionType;
  private selectedId: string | null;
  private lightingMode: LightingMode3D;
  private doorsOpen: boolean;
  private lastPreset: CameraPreset3D = 'iso';

  private rafId: number | null = null;
  private tweenState: CameraTweenState | null = null;
  private suppressControlsChange = false;
  private renderCount = 0;
  private cableCount = 0;
  private deviceCount = 0;
  private depthOverflowIssues: DepthOverflowIssue[] = [];
  private disposed = false;

  private pointerDownPos: { x: number; y: number; button: number } | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubProject: (() => void) | null = null;
  private unsubSelection: (() => void) | null = null;

  constructor(options: Viewer3DOptions) {
    this.container = options.container;
    this.lightingMode = options.initialLighting ?? 'studio';
    this.doorsOpen = Boolean(options.initialDoorsOpen);
    this.onSelectEntity = options.onSelectEntity;
    this.onMetrics = options.onMetrics;
    this.onDepthOverflows = options.onDepthOverflows;

    const { width, height } = this.measureContainer();

    if (options.canvas) {
      this.canvas = options.canvas;
      this.ownsCanvas = false;
    } else {
      const doc = this.container.ownerDocument ?? document;
      this.canvas = doc.createElement('canvas');
      this.canvas.className = 'block w-full h-full outline-none';
      this.canvas.setAttribute('data-testid', 'viewer3d-canvas');
      this.container.appendChild(this.canvas);
      this.ownsCanvas = true;
    }

    try {
      this.renderer = options.createRenderer
        ? options.createRenderer(this.canvas, width, height)
        : createDefaultWebGLRenderer(this.canvas, width, height);
    } catch (err) {
      if (this.ownsCanvas && this.canvas.parentElement === this.container) {
        this.container.removeChild(this.canvas);
      }
      throw err;
    }

    this.scene = new THREE.Scene();
    this.applySceneAtmosphere(this.lightingMode);

    this.camera = new THREE.PerspectiveCamera(44, Math.max(1, width) / Math.max(1, height), 0.1, 400);
    this.camera.position.set(16, 15, 22);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.14;
    this.controls.minDistance = 2.5;
    this.controls.maxDistance = 120;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.target.set(0, 9.5, 0);
    this.controls.update();

    this.environment = buildDatacenterEnvironment(this.lightingMode);
    this.scene.add(this.environment.group);

    this.currentProject = useProjectStore.getState().project;
    const selectionState = useSelectionStore.getState();
    this.selectedType = selectionState.selectedType;
    this.selectedId = selectionState.selectedId;

    this.rebuildRacksAndCables();
    this.setCameraPreset('iso', { immediate: true });

    this.bindEvents();
    this.bindStores();
    this.requestRender();
  }

  private measureContainer(): { width: number; height: number } {
    const rect =
      typeof this.container.getBoundingClientRect === 'function'
        ? this.container.getBoundingClientRect()
        : { width: 0, height: 0 };
    const width = Math.max(1, Math.round(rect.width || this.container.clientWidth || DEFAULT_CANVAS_WIDTH));
    const height = Math.max(1, Math.round(rect.height || this.container.clientHeight || DEFAULT_CANVAS_HEIGHT));
    return { width, height };
  }

  private createCatalogResolver(project: ProjectModel): CatalogResolver {
    return (catalogId: string) => getCatalogItem(catalogId) ?? project.customCatalog?.[catalogId];
  }

  private applySceneAtmosphere(mode: LightingMode3D): void {
    const bgHex = mode === 'datacenter' ? 0x050811 : 0x0b1220;
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.FogExp2(bgHex, mode === 'datacenter' ? 0.011 : 0.0075);
  }

  private rebuildRacksAndCables(): void {
    const project = this.currentProject;
    const resolver = this.createCatalogResolver(project);

    if (this.racksBuilt) {
      this.scene.remove(this.racksBuilt.group);
      this.racksBuilt.dispose();
      this.racksBuilt = null;
    }

    const selectionEntityType: Viewer3DEntityType | null =
      this.selectedType === 'rack' || this.selectedType === 'device' ? this.selectedType : null;

    const built = buildRacksAndDevices3D(project.racks, resolver, {
      selectedType: selectionEntityType,
      selectedId: this.selectedId,
      doorsOpen: this.doorsOpen,
    });
    this.racksBuilt = built;
    this.scene.add(built.group);

    this.deviceCount = built.devicePlacementsById.size;
    this.depthOverflowIssues = [...built.depthOverflowIssues];
    this.onDepthOverflows?.(this.depthOverflowIssues);

    this.rebuildCablesOnly(resolver);
  }

  private rebuildCablesOnly(resolver?: CatalogResolver): void {
    if (this.cablesGroup) {
      this.scene.remove(this.cablesGroup);
      disposeCables3DGroup(this.cablesGroup);
      this.cablesGroup = null;
    }

    if (!this.racksBuilt) {
      this.cableCount = 0;
      return;
    }

    const project = this.currentProject;
    const effectiveResolver = resolver ?? this.createCatalogResolver(project);
    const highlightedCableIds = resolveActiveCircuitCableIds(
      project,
      this.selectedType,
      this.selectedId,
      effectiveResolver
    );
    const selectedCableId = this.selectedType === 'cable' ? this.selectedId : null;

    const cableResult = buildCables3DGroup(
      project,
      this.racksBuilt.rackPlacementsById,
      this.racksBuilt.devicePlacementsById,
      effectiveResolver,
      {
        highlightedCableIds,
        selectedCableId,
      }
    );

    this.cablesGroup = cableResult.group;
    this.cableCount = cableResult.cableCount;
    this.scene.add(cableResult.group);
  }

  private applySelectionInPlace(): void {
    if (!this.racksBuilt) return;

    const selectionEntityType: Viewer3DEntityType | null =
      this.selectedType === 'rack' || this.selectedType === 'device' ? this.selectedType : null;
    this.racksBuilt.setSelection(selectionEntityType, this.selectedId);

    if (this.cablesGroup) {
      const resolver = this.createCatalogResolver(this.currentProject);
      const highlighted = resolveActiveCircuitCableIds(
        this.currentProject,
        this.selectedType,
        this.selectedId,
        resolver
      );
      const selectedCableId = this.selectedType === 'cable' ? this.selectedId : null;
      updateCableHighlight3D(this.cablesGroup, highlighted, selectedCableId);
    }

    this.requestRender();
  }

  private readonly handleControlsChange = (): void => {
    if (this.disposed || this.suppressControlsChange) return;
    this.requestRender();
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.pointerDownPos = {
      x: event.clientX,
      y: event.clientY,
      button: event.button,
    };
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.disposed) return;
    const down = this.pointerDownPos;
    this.pointerDownPos = null;
    if (!down || down.button !== 0 || event.button !== 0) return;

    const movedPx = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    if (movedPx >= CLICK_DRAG_THRESHOLD_PX) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    const targets: THREE.Object3D[] = [];
    if (this.cablesGroup) targets.push(this.cablesGroup);
    if (this.racksBuilt) targets.push(this.racksBuilt.group);
    if (targets.length === 0) return;

    const hits = this.raycaster.intersectObjects(targets, true);
    let resolved: Viewer3DEntityUserData | null = null;
    for (const hit of hits) {
      const candidate = resolveEntityFromObject(hit.object);
      if (candidate) {
        resolved = candidate;
        break;
      }
    }

    const selectionStore = useSelectionStore.getState();
    if (resolved) {
      if (resolved.rackId) {
        selectionStore.setActiveRack(resolved.rackId);
      }
      selectionStore.select(resolved.entityType, resolved.entityId);
      this.onSelectEntity?.(resolved.entityType, resolved.entityId);
    } else {
      selectionStore.clearSelection();
      this.onSelectEntity?.(null, null);
    }
  };

  private readonly handleWindowResize = (): void => {
    if (this.disposed) return;
    const { width, height } = this.measureContainer();
    this.resize(width, height);
  };

  private bindEvents(): void {
    this.controls.addEventListener('change', this.handleControlsChange);
    const domEl = this.renderer.domElement;
    domEl.addEventListener('pointerdown', this.handlePointerDown);
    domEl.addEventListener('pointerup', this.handlePointerUp);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        if (this.disposed) return;
        const entry = entries[0];
        if (entry) {
          const width = Math.max(1, Math.round(entry.contentRect.width));
          const height = Math.max(1, Math.round(entry.contentRect.height));
          this.resize(width, height);
        } else {
          this.handleWindowResize();
        }
      });
      this.resizeObserver.observe(this.container);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.handleWindowResize);
    }
  }

  private bindStores(): void {
    this.unsubProject = useProjectStore.subscribe(
      (state) => state.project,
      (nextProject, prevProject) => {
        if (this.disposed) return;
        this.currentProject = nextProject;

        const racksChanged =
          nextProject.racks !== prevProject.racks ||
          nextProject.customCatalog !== prevProject.customCatalog;
        const cablesChanged = nextProject.cables !== prevProject.cables;
        const activeRackChanged = nextProject.activeRackId !== prevProject.activeRackId;

        if (racksChanged) {
          this.rebuildRacksAndCables();
          this.requestRender();
        } else if (cablesChanged) {
          this.rebuildCablesOnly();
          this.requestRender();
        } else if (activeRackChanged) {
          this.requestRender();
        }
      }
    );

    this.unsubSelection = useSelectionStore.subscribe(
      (state) => `${state.selectedType ?? ''}:${state.selectedId ?? ''}`,
      () => {
        if (this.disposed) return;
        const sel = useSelectionStore.getState();
        this.selectedType = sel.selectedType;
        this.selectedId = sel.selectedId;
        this.applySelectionInPlace();
      }
    );
  }

  private scheduleAnimationFrame(cb: () => void): number {
    if (typeof requestAnimationFrame === 'function') {
      return requestAnimationFrame(cb);
    }
    return setTimeout(cb, 16) as unknown as number;
  }

  private cancelScheduledFrame(id: number): void {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(id);
    } else {
      clearTimeout(id);
    }
  }

  /**
   * Schedules a single demand-driven render frame on the next animation frame.
   * Multiple calls within the same frame coalesce into one render.
   */
  public requestRender(): void {
    if (this.disposed || this.rafId !== null) return;
    this.rafId = this.scheduleAnimationFrame(() => {
      this.rafId = null;
      if (this.disposed) return;
      this.executeRenderFrame();
    });
  }

  private executeRenderFrame(): void {
    let keepAnimating = false;

    if (this.tweenState) {
      const elapsed = nowMs() - this.tweenState.startTimeMs;
      const rawT =
        this.tweenState.durationMs <= 0 ? 1 : Math.min(1, Math.max(0, elapsed / this.tweenState.durationMs));
      const eased = easeOutCubic(rawT);

      this.camera.position.lerpVectors(this.tweenState.startPos, this.tweenState.endPos, eased);
      this.controls.target.lerpVectors(this.tweenState.startTarget, this.tweenState.endTarget, eased);

      this.suppressControlsChange = true;
      this.controls.update();
      this.suppressControlsChange = false;

      if (rawT >= 1) {
        this.tweenState = null;
      } else {
        keepAnimating = true;
      }
    } else {
      this.suppressControlsChange = true;
      const movedByDamping = this.controls.update();
      this.suppressControlsChange = false;
      if (movedByDamping) {
        keepAnimating = true;
      }
    }

    if (keepAnimating) {
      this.requestRender();
    }

    this.renderCount += 1;
    this.renderer.render(this.scene, this.camera);
    this.onMetrics?.(this.getMetrics());
  }

  public resize(width: number, height: number): void {
    if (this.disposed) return;
    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));
    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(safeW, safeH, false);
    this.requestRender();
  }

  public setDoorsOpen(open: boolean): void {
    if (this.disposed) return;
    const next = Boolean(open);
    if (this.doorsOpen === next) return;
    this.doorsOpen = next;
    this.racksBuilt?.setDoorsOpen(next);
    this.requestRender();
  }

  public getDoorsOpen(): boolean {
    return this.doorsOpen;
  }

  public setLightingMode(mode: LightingMode3D): void {
    if (this.disposed) return;
    if (this.lightingMode === mode) return;
    this.lightingMode = mode;
    this.applySceneAtmosphere(mode);
    this.environment.updateLighting(mode);
    this.requestRender();
  }

  public getLightingMode(): LightingMode3D {
    return this.lightingMode;
  }

  public getDepthOverflows(): readonly DepthOverflowIssue[] {
    return this.depthOverflowIssues;
  }

  public getMetrics(): Viewer3DMetrics {
    return {
      renderCount: this.renderCount,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      rackCount: this.currentProject.racks.length,
      deviceCount: this.deviceCount,
      cableCount: this.cableCount,
      depthOverflows: this.depthOverflowIssues.length,
      idle: this.rafId === null && this.tweenState === null,
    };
  }

  public getCameraState(): {
    position: [number, number, number];
    target: [number, number, number];
    lastPreset: CameraPreset3D;
  } {
    return {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
      lastPreset: this.lastPreset,
    };
  }

  private computeCameraPose(preset: CameraPreset3D): {
    position: THREE.Vector3;
    target: THREE.Vector3;
  } {
    const placements = this.racksBuilt?.rackPlacements ?? [];

    if (preset === 'focus') {
      if (this.selectedType === 'device' && this.selectedId) {
        const dev = this.racksBuilt?.devicePlacementsById.get(this.selectedId);
        if (dev) {
          const midZ = (dev.frontZ + dev.rearZ) / 2;
          const target = new THREE.Vector3(dev.centerX, dev.centerY, midZ);
          const span = Math.max(
            dev.chassisWidthM * WORLD_SCALE,
            dev.chassisHeightM * WORLD_SCALE,
            dev.chassisDepthM * WORLD_SCALE
          );
          const dist = Math.max(6.5, span * 1.45);
          const zSign = dev.face === 'rear' ? -1 : 1;
          const position = new THREE.Vector3(
            dev.centerX + dist * 0.35,
            dev.centerY + dist * 0.25,
            target.z + zSign * dist
          );
          return { position, target };
        }
      }

      const targetRackId =
        this.selectedType === 'rack' && this.selectedId
          ? this.selectedId
          : this.currentProject.activeRackId;
      const activeRackPlacement =
        this.racksBuilt?.rackPlacementsById.get(targetRackId) ?? placements[0];

      if (activeRackPlacement) {
        const rackH = activeRackPlacement.heightM * WORLD_SCALE;
        const target = new THREE.Vector3(
          activeRackPlacement.centerX,
          activeRackPlacement.baseY + rackH * 0.5,
          0
        );
        const dist = Math.max(18, rackH * 1.3);
        const position = new THREE.Vector3(
          activeRackPlacement.centerX + dist * 0.45,
          target.y + rackH * 0.16,
          dist
        );
        return { position, target };
      }
    }

    if (placements.length === 0) {
      return {
        position: new THREE.Vector3(16, 15, 22),
        target: new THREE.Vector3(0, 9.5, 0),
      };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let maxDepthWorld = 10;

    for (const rp of placements) {
      const halfW = (rp.widthM * WORLD_SCALE) / 2;
      const rackH = rp.heightM * WORLD_SCALE;
      minX = Math.min(minX, rp.centerX - halfW);
      maxX = Math.max(maxX, rp.centerX + halfW);
      minY = Math.min(minY, rp.baseY);
      maxY = Math.max(maxY, rp.baseY + rackH);
      maxDepthWorld = Math.max(maxDepthWorld, rp.depthM * WORLD_SCALE);
    }

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const spanX = Math.max(6, maxX - minX);
    const spanY = Math.max(12, maxY - minY);
    const boundingSpan = Math.max(spanX, spanY, maxDepthWorld);
    const target = new THREE.Vector3(centerX, centerY, 0);

    switch (preset) {
      case 'front':
        return {
          position: new THREE.Vector3(centerX, centerY + spanY * 0.04, boundingSpan * 1.45),
          target,
        };
      case 'rear':
        return {
          position: new THREE.Vector3(centerX, centerY + spanY * 0.04, -boundingSpan * 1.45),
          target,
        };
      case 'top':
        return {
          position: new THREE.Vector3(centerX, maxY + boundingSpan * 1.35, 0.05),
          target,
        };
      case 'focus':
      case 'iso':
      default:
        return {
          position: new THREE.Vector3(
            centerX + boundingSpan * 1.07,
            centerY + spanY * 0.35,
            boundingSpan * 1.46
          ),
          target,
        };
    }
  }

  public setCameraPreset(preset: CameraPreset3D, options?: CameraPresetOptions): void {
    if (this.disposed) return;
    this.lastPreset = preset;
    const pose = this.computeCameraPose(preset);

    if (options?.immediate) {
      this.tweenState = null;
      this.camera.position.copy(pose.position);
      this.controls.target.copy(pose.target);
      this.suppressControlsChange = true;
      this.controls.update();
      this.suppressControlsChange = false;
      this.requestRender();
      return;
    }

    this.tweenState = {
      startTimeMs: nowMs(),
      durationMs: CAMERA_TWEEN_DURATION_MS,
      startPos: this.camera.position.clone(),
      endPos: pose.position,
      startTarget: this.controls.target.clone(),
      endTarget: pose.target,
    };
    this.requestRender();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      this.cancelScheduledFrame(this.rafId);
      this.rafId = null;
    }
    this.tweenState = null;

    this.unsubProject?.();
    this.unsubProject = null;
    this.unsubSelection?.();
    this.unsubSelection = null;

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    } else if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleWindowResize);
    }

    this.controls.removeEventListener('change', this.handleControlsChange);
    const domEl = this.renderer.domElement;
    domEl.removeEventListener('pointerdown', this.handlePointerDown);
    domEl.removeEventListener('pointerup', this.handlePointerUp);
    this.controls.dispose();

    if (this.cablesGroup) {
      this.scene.remove(this.cablesGroup);
      disposeCables3DGroup(this.cablesGroup);
      this.cablesGroup = null;
    }

    if (this.racksBuilt) {
      this.scene.remove(this.racksBuilt.group);
      this.racksBuilt.dispose();
      this.racksBuilt = null;
    }

    this.scene.remove(this.environment.group);
    this.environment.dispose();

    this.renderer.dispose();
    if (this.ownsCanvas && this.canvas.parentElement === this.container) {
      this.container.removeChild(this.canvas);
    }
  }
}
