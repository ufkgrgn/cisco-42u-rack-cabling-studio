import { Application, Container } from 'pixi.js';
import { Camera } from '../camera/Camera';
import { CameraController } from '../camera/CameraController';
import { SceneGraph, SceneViewportUpdateResult } from '../scene/SceneGraph';
import { DragManager } from '../interaction/DragManager';
import { PortInteractionController } from '../interaction/PortInteractionController';
import {
  CableWorkerClient,
  CableRouteSupersededError,
  CableWorkerDisposedError,
} from '../cabling/cableWorkerClient';
import type {
  CableEndpointGeometry,
  CableRouteInput,
  CableRouteItem,
} from '../cabling/types';
import {
  makePortKey,
  resolveEndpointWorldPoint,
  type WorldGeometryIndex,
} from '../spatial/worldGeometry';
import { engineBridge } from '../bridge/EngineBridge';
import { CanvasEngineOptions, EngineStatus, SupportedRendererType } from './types';
import { RackModel, CableRun, CableEndpoint } from '../../core/types';
import { SelectionType } from '../../core/state/selectionStore';
import { catalogRegistry } from '../../core/catalog/catalogRegistry';

export interface EnginePerformanceMetrics {
  lastFrameMs: number;
  visibleRacks: number;
  totalRacks: number;
  visibleCableBatches: number;
  totalCables: number;
  lodTier: string;
}

/**
 * Converts a WorldGeometryIndex and CableRun array into a compact,
 * structured-clone-friendly CableRouteInput for the off-main-thread worker.
 */
export function buildCableRouteInput(
  geometry: WorldGeometryIndex,
  cables: readonly CableRun[]
): CableRouteInput {
  const endpointsByKey: Record<string, CableEndpointGeometry> = {};
  const routeItems: CableRouteItem[] = new Array<CableRouteItem>(cables.length);

  const registerEndpoint = (ep: CableEndpoint): string => {
    const key = makePortKey(ep.deviceInstanceId, ep.portId);
    if (!Object.prototype.hasOwnProperty.call(endpointsByKey, key)) {
      const point = resolveEndpointWorldPoint(geometry, ep);
      if (point) {
        const deviceRect = geometry.devicesById.get(ep.deviceInstanceId);
        const rackId = deviceRect?.rackId ?? ep.rackId;
        const rackRect = geometry.racksById.get(rackId);
        if (rackRect) {
          endpointsByKey[key] = {
            x: point.x,
            y: point.y,
            rackId: rackRect.rackId,
            rackX: rackRect.x,
            rackWidth: rackRect.width,
            rackHeight: rackRect.height,
            topTrayY: rackRect.topTrayY,
            leftDuctX: rackRect.leftDuctX,
            rightDuctX: rackRect.rightDuctX,
          };
        }
      }
    }
    return key;
  };

  for (let i = 0; i < cables.length; i++) {
    const cable = cables[i]!;
    const fromKey = registerEndpoint(cable.from);
    const toKey = registerEndpoint(cable.to);
    routeItems[i] = {
      id: cable.id,
      fromKey,
      toKey,
      color: cable.color,
      category: cable.category,
      routingStyle: cable.routingStyle,
    };
  }

  return {
    cables: routeItems,
    endpointsByKey,
  };
}

/**
 * Core PixiJS v8 Canvas Host & Lifecycle Manager.
 * Handles WebGPU / WebGL fallback, ResizeObserver, DevicePixelRatio updates,
 * decoupled 60 FPS ticker loop, off-main-thread cable routing, R-Tree port/cable
 * picking, and isolated RenderGroups for multi-rack rendering.
 */
export class PixiCanvas {
  public app: Application | null = null;
  public status: EngineStatus = 'uninitialized';
  public camera: Camera | null = null;
  public cameraController: CameraController | null = null;
  public sceneGraph: SceneGraph | null = null;
  public dragManager: DragManager | null = null;
  public cableWorkerClient: CableWorkerClient | null = null;
  public portInteraction: PortInteractionController | null = null;

  // Scene graph container hierarchy
  public stage: Container | null = null;
  public worldContainer: Container | null = null;
  public uiContainer: Container | null = null;

  private _options: CanvasEngineOptions;
  private _resizeObserver: ResizeObserver | null = null;
  private _dprMediaQuery: MediaQueryList | null = null;
  private _dprListener: (() => void) | null = null;
  private _disconnectBridge: (() => void) | null = null;
  private _unsubEvents: Array<() => void> = [];
  private _canvasPointerMove: ((e: PointerEvent) => void) | null = null;
  private _canvasPointerDown: ((e: PointerEvent) => void) | null = null;
  private _cachedCanvasRect: DOMRectReadOnly | null = null;

  private _isDirty = true;
  private _rafResizeId: number | null = null;
  private _destroyed = false;
  private _cableSyncEpoch = 0;
  private _lastFrameMs = 0;
  private _metrics: EnginePerformanceMetrics = {
    lastFrameMs: 0,
    visibleRacks: 0,
    totalRacks: 0,
    visibleCableBatches: 0,
    totalCables: 0,
    lodTier: 'standard',
  };

  constructor(options: CanvasEngineOptions) {
    this._options = options;
  }

  public async init(): Promise<void> {
    if (this._destroyed) return;
    this.status = 'initializing';

    const container = this._options.container;
    const initialWidth = Math.max(container.clientWidth || 800, 100);
    const initialHeight = Math.max(container.clientHeight || 600, 100);
    const dpr = this._options.resolution ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

    let app = new Application();
    let detectedRenderer: SupportedRendererType = 'webgl';

    // Tier 1: Asynchronous WebGPU initialization with auto-detect WebGL fallback
    try {
      await app.init({
        preference: this._options.preference ?? 'webgpu',
        powerPreference: 'high-performance',
        canvas: this._options.canvas,
        width: initialWidth,
        height: initialHeight,
        resolution: dpr,
        autoDensity: this._options.autoDensity ?? true,
        antialias: this._options.antialias ?? true,
        backgroundColor: this._options.backgroundColor ?? 0x070a10,
        sharedTicker: false,
        autoStart: true,
        resizeTo: undefined, // Managed explicitly via ResizeObserver
      });

      detectedRenderer = app.renderer.name === 'webgpu' ? 'webgpu' : 'webgl';
    } catch (primaryErr) {
      console.warn('[PixiCanvas] WebGPU initialization failed, retrying with WebGL fallback:', primaryErr);
      if (this._destroyed) return;

      // Tier 2: Hard fallback retry with a clean Application instance
      app = new Application();
      await app.init({
        preference: 'webgl',
        canvas: this._options.canvas,
        width: initialWidth,
        height: initialHeight,
        resolution: dpr,
        autoDensity: this._options.autoDensity ?? true,
        antialias: this._options.antialias ?? true,
        backgroundColor: this._options.backgroundColor ?? 0x070a10,
        sharedTicker: false,
        autoStart: true,
        resizeTo: undefined,
      });
      detectedRenderer = 'webgl';
    }

    // Cancellation guard: if component unmounted while awaiting init
    if (this._destroyed) {
      app.destroy(false, { children: true, texture: false });
      return;
    }

    this.app = app;
    this.stage = app.stage;
    this.stage.eventMode = 'static';

    // Initialize SceneGraph with isolated RenderGroup
    this.sceneGraph = new SceneGraph();
    this.worldContainer = this.sceneGraph.worldContainer;
    this.stage.addChild(this.worldContainer);

    this.uiContainer = new Container();
    this.stage.addChild(this.uiContainer);

    // Initialize Camera
    this.camera = new Camera(this.worldContainer, {
      width: initialWidth,
      height: initialHeight,
    });

    // Initialize CameraController on canvas
    this.cameraController = new CameraController(this.camera, engineBridge);
    this.cameraController.attach(this._options.canvas);

    // Initialize DragManager
    this.dragManager = new DragManager(this.sceneGraph, engineBridge);

    // Initialize Off-Main-Thread Cable Router Client & R-Tree Port/Cable Interaction Controller
    this.cableWorkerClient = new CableWorkerClient();
    this.portInteraction = new PortInteractionController({
      bridge: engineBridge,
      callbacks: {
        onCableHighlightChange: (hoveredCableId, selectedCableId) => {
          this.sceneGraph?.setCableHighlight(hoveredCableId, selectedCableId);
        },
        onDirty: () => {
          this.markDirty();
        },
      },
    });

    // Synchronize current project state (racks -> geometry -> cables)
    const currentProject = engineBridge.getProjectState().project;
    if (currentProject?.racks) {
      this.sceneGraph.syncRacks(currentProject.racks, catalogRegistry);
      this.portInteraction.rebuildPortIndex(
        currentProject.racks,
        catalogRegistry,
        this.sceneGraph.activeFace
      );
    }
    if (currentProject?.cables?.length) {
      this.syncCables(currentProject.cables);
    }

    // Attach Canvas Pointer Listeners for R-Tree Port & Cable Interaction
    this.setupPointerListeners();

    // Setup ResizeObserver for responsive layout changes
    this.setupResizeObserver();

    // Setup DevicePixelRatio watcher
    this.setupDprWatcher();

    // Connect EngineBridge transient subscriptions (Zero-React renders)
    this.setupBridge();

    // Setup Decoupled Ticker Loop
    this.setupTicker();

    this.status = 'ready';
    this.markDirty();

    // Initial fit if racks exist
    if (currentProject?.racks?.length) {
      this.fitAllRacks();
    }

    // Emit readiness
    engineBridge.emit('engine:ready', { renderer: detectedRenderer, fps: 60 });
    this._options.onReady?.({ renderer: detectedRenderer, fps: 60 });
  }

  public markDirty(): void {
    this._isDirty = true;
  }

  public getPerformanceMetrics(): EnginePerformanceMetrics {
    return { ...this._metrics };
  }

  private setupPointerListeners(): void {
    const canvas = this._options.canvas;
    if (!canvas || typeof canvas.addEventListener !== 'function') return;

    if (typeof canvas.getBoundingClientRect === 'function') {
      this._cachedCanvasRect = canvas.getBoundingClientRect();
    }

    const resolveLocalCoords = (e: PointerEvent): { x: number; y: number } => {
      if (e.target === canvas && Number.isFinite(e.offsetX) && Number.isFinite(e.offsetY)) {
        return { x: e.offsetX, y: e.offsetY };
      }
      const rect = this._cachedCanvasRect;
      return {
        x: rect ? e.clientX - rect.left : e.clientX,
        y: rect ? e.clientY - rect.top : e.clientY,
      };
    };

    this._canvasPointerMove = (e: PointerEvent): void => {
      if (
        this._destroyed ||
        !this.camera ||
        !this.portInteraction ||
        this.dragManager?.state?.isActive
      ) {
        return;
      }
      const local = resolveLocalCoords(e);
      if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return;
      const world = this.camera.screenToWorld(local.x, local.y);
      this.portInteraction.handlePointerMove(world.x, world.y, this.camera.zoom);
    };

    this._canvasPointerDown = (e: PointerEvent): void => {
      if (
        this._destroyed ||
        e.button !== 0 ||
        !this.camera ||
        !this.portInteraction ||
        this.dragManager?.state?.isActive
      ) {
        return;
      }
      const local = resolveLocalCoords(e);
      if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return;
      const world = this.camera.screenToWorld(local.x, local.y);
      this.portInteraction.handlePointerDown(world.x, world.y, this.camera.zoom);
      this.markDirty();
    };

    canvas.addEventListener('pointermove', this._canvasPointerMove);
    canvas.addEventListener('pointerdown', this._canvasPointerDown);
  }

  private setupTicker(): void {
    if (!this.app) return;

    // Detach PixiJS v8 default ticker render callback to prevent redundant 60fps rendering & double rendering
    this.app.ticker.remove(this.app.render, this.app);

    this.app.ticker.add((ticker) => {
      if (this._destroyed) return;

      const dt = ticker.deltaTime;
      const cameraMoving = this.camera?.update(dt) ?? false;

      if (cameraMoving || this._isDirty) {
        const frameStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
        let viewportStats: SceneViewportUpdateResult | null = null;

        if (this.sceneGraph && this.camera && this.app) {
          const w = this.app.renderer.width / this.app.renderer.resolution;
          const h = this.app.renderer.height / this.app.renderer.resolution;
          viewportStats = this.sceneGraph.updateViewport(w, h, this.camera.scale, (sx, sy) =>
            this.camera!.screenToWorld(sx, sy)
          );
        }
        this.app?.render();
        // Keep ticker active across frames while time-sliced DETAILED port builds remain queued
        this._isDirty = this.sceneGraph?.hasPendingDetailBuilds() ?? false;

        const frameEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this._lastFrameMs = Math.max(0, frameEnd - frameStart);

        if (viewportStats && this.sceneGraph) {
          this._metrics = {
            lastFrameMs: this._lastFrameMs,
            visibleRacks: viewportStats.culling.visibleRacks,
            totalRacks: viewportStats.culling.totalRacks,
            visibleCableBatches: viewportStats.cables.visibleBatches,
            totalCables: viewportStats.cables.totalCables,
            lodTier: this.sceneGraph.lodManager.currentTier,
          };
          engineBridge.emit('engine:metrics', { ...this._metrics });
        }
      }
    });
  }

  private setupResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return;

    this._resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          if (this._rafResizeId && typeof cancelAnimationFrame !== 'undefined') {
            cancelAnimationFrame(this._rafResizeId);
          }
          if (typeof requestAnimationFrame !== 'undefined') {
            this._rafResizeId = requestAnimationFrame(() => {
              this.handleResize(width, height);
            });
          } else {
            this.handleResize(width, height);
          }
        }
      }
    });

    this._resizeObserver.observe(this._options.container);
  }

  private handleResize(width: number, height: number): void {
    if (!this.app || this._destroyed) return;

    this.app.renderer.resize(width, height);
    this.camera?.updateScreenBounds(width, height);
    if (typeof this._options.canvas.getBoundingClientRect === 'function') {
      this._cachedCanvasRect = this._options.canvas.getBoundingClientRect();
    }
    this.markDirty();

    engineBridge.emit('viewport:resize', {
      width,
      height,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    });
  }

  private setupDprWatcher(): void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const updateDpr = () => {
      if (!this.app || this._destroyed) return;
      const newDpr = window.devicePixelRatio || 1;
      this.app.renderer.resolution = newDpr;
      const { clientWidth, clientHeight } = this._options.container;
      this.app.renderer.resize(clientWidth, clientHeight);
      this.markDirty();

      // Re-arm media query listener for next DPR change
      if (this._dprMediaQuery && this._dprListener) {
        this._dprMediaQuery.removeEventListener('change', this._dprListener);
        this._dprMediaQuery = window.matchMedia(`(resolution: ${newDpr}dppx)`);
        this._dprMediaQuery.addEventListener('change', this._dprListener);
      }
    };

    this._dprListener = updateDpr;
    this._dprMediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this._dprMediaQuery.addEventListener('change', this._dprListener);
  }

  private setupBridge(): void {
    // 1. Transient store subscriptions (Zero-React re-renders)
    this._disconnectBridge = engineBridge.connectEngine({
      onRacksChanged: (racks: RackModel[]) => {
        this.syncRacks(racks);
        this.markDirty();
      },
      onCablesChanged: (cables: CableRun[]) => {
        this.syncCables(cables);
        this.markDirty();
      },
      onSelectionChanged: (type: SelectionType, id: string | null) => {
        this.syncSelection(type, id);
        this.markDirty();
      },
    });

    // 2. App -> Engine camera events
    const unsubFit = engineBridge.on('camera:fit-all', () => {
      this.fitAllRacks();
    });

    // 3. View face toggling event
    const unsubToggleFace = engineBridge.on('view:toggle-face', ({ rackId, face }) => {
      if (this.sceneGraph) {
        if (rackId) {
          const rackContainer = this.sceneGraph.rackContainers.get(rackId);
          if (rackContainer) {
            rackContainer.setActiveFace(face);
          }
        } else {
          this.sceneGraph.setActiveFace(face);
        }

        const project = engineBridge.getProjectState().project;
        if (this.portInteraction && project?.racks) {
          this.portInteraction.rebuildPortIndex(
            project.racks,
            catalogRegistry,
            this.sceneGraph.activeFace
          );
          this.syncCables(project.cables ?? []);
        }
        this.markDirty();
      }
    });

    // 4. App -> Engine device drag events
    const unsubDragMove = engineBridge.on('device:drag-move', (data) => {
      if (this.dragManager && this.camera && data.screenX !== undefined && data.screenY !== undefined) {
        const world = this.camera.screenToWorld(data.screenX, data.screenY);
        this.dragManager.handlePointerMove(world.x, world.y);
        this.markDirty();
      }
    });

    const unsubDragEnd = engineBridge.on('device:drag-end', (data) => {
      if (this.dragManager && this.camera && data.screenX !== undefined && data.screenY !== undefined) {
        const world = this.camera.screenToWorld(data.screenX, data.screenY);
        this.dragManager.handlePointerUp(world.x, world.y);
        this.markDirty();
      }
    });

    // 5. Viewport transform changes (Camera pan/zoom triggers re-render)
    const unsubViewportChange = engineBridge.on('viewport:change', () => {
      this.markDirty();
    });

    this._unsubEvents.push(unsubFit, unsubToggleFace, unsubDragMove, unsubDragEnd, unsubViewportChange);
  }

  private syncRacks(racks: RackModel[]): void {
    if (!this.sceneGraph) return;
    this.sceneGraph.syncRacks(racks, catalogRegistry);
    this.portInteraction?.rebuildPortIndex(racks, catalogRegistry, this.sceneGraph.activeFace);

    const cables = engineBridge.getProjectState().project?.cables ?? [];
    this.syncCables(cables);
    this.markDirty();
  }

  private syncCables(cables: CableRun[]): void {
    if (this._destroyed || !this.sceneGraph || !this.cableWorkerClient || !this.portInteraction) {
      return;
    }

    const epoch = ++this._cableSyncEpoch;

    if (!cables || cables.length === 0) {
      this.sceneGraph.setCableGeometry(null);
      this.portInteraction.rebuildCableIndex(null);
      this.markDirty();
      return;
    }

    let geometry = this.portInteraction.getWorldGeometry();
    if (!geometry) {
      const racks = engineBridge.getProjectState().project?.racks ?? [];
      geometry = this.portInteraction.rebuildPortIndex(
        racks,
        catalogRegistry,
        this.sceneGraph.activeFace
      );
    }

    const input = buildCableRouteInput(geometry, cables);
    void this.cableWorkerClient
      .route(input)
      .then((packed) => {
        if (
          epoch !== this._cableSyncEpoch ||
          this._destroyed ||
          !this.sceneGraph ||
          !this.portInteraction
        ) {
          return;
        }
        this.sceneGraph.setCableGeometry(packed);
        this.portInteraction.rebuildCableIndex(packed);
        this.markDirty();
      })
      .catch((err: unknown) => {
        if (
          err instanceof CableRouteSupersededError ||
          err instanceof CableWorkerDisposedError
        ) {
          return;
        }
        if (epoch !== this._cableSyncEpoch || this._destroyed) {
          return;
        }
        console.warn('[PixiCanvas] Cable routing error:', err);
      });
  }

  private syncSelection(type: SelectionType, id: string | null): void {
    if (!this.sceneGraph) return;
    for (const rack of this.sceneGraph.rackContainers.values()) {
      for (const dev of rack.deviceMap.values()) {
        dev.setSelected(type === 'device' && dev.instance.instanceId === id);
      }
    }

    const selectedCableId = type === 'cable' ? id : null;
    this.portInteraction?.setSelectedCableId(selectedCableId);
    this.sceneGraph.setCableHighlight(
      this.portInteraction?.getHoveredCableId() ?? null,
      selectedCableId
    );
    this.markDirty();
  }

  public fitAllRacks(): void {
    const state = engineBridge.getProjectState();
    const racks = state.project?.racks || [];
    if (racks.length === 0 || !this.camera) return;

    const RACK_WIDTH = 634;
    const RACK_GAP = 120;
    const totalW = racks.length * (RACK_WIDTH + RACK_GAP) - RACK_GAP;
    const maxU = Math.max(...racks.map((r) => r.totalU), 42);
    const totalH = maxU * 32 + 64;

    this.camera.fitToBounds(0, 0, totalW, totalH, 60);
    this.markDirty();
  }

  public destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this._cableSyncEpoch++;
    this.status = 'destroyed';

    // Cancel pending animation frames
    if (this._rafResizeId && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this._rafResizeId);
      this._rafResizeId = null;
    }

    // Remove canvas pointer listeners
    const canvas = this._options.canvas;
    if (canvas && typeof canvas.removeEventListener === 'function') {
      if (this._canvasPointerMove) {
        canvas.removeEventListener('pointermove', this._canvasPointerMove);
      }
      if (this._canvasPointerDown) {
        canvas.removeEventListener('pointerdown', this._canvasPointerDown);
      }
    }
    this._canvasPointerMove = null;
    this._canvasPointerDown = null;
    this._cachedCanvasRect = null;

    // Disconnect observers & listeners
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;

    if (this._dprMediaQuery && this._dprListener) {
      this._dprMediaQuery.removeEventListener('change', this._dprListener);
      this._dprMediaQuery = null;
      this._dprListener = null;
    }

    this._unsubEvents.forEach((unsub) => unsub());
    this._unsubEvents = [];

    this._disconnectBridge?.();
    this._disconnectBridge = null;

    this.cameraController?.detach();
    this.cameraController = null;

    this.cableWorkerClient?.dispose();
    this.cableWorkerClient = null;

    this.portInteraction?.dispose();
    this.portInteraction = null;

    this.dragManager?.destroy();
    this.dragManager = null;

    this.sceneGraph?.destroy();
    this.sceneGraph = null;

    // Destroy Pixi Application without removing canvas from DOM (React owns canvas node)
    if (this.app) {
      try {
        this.app.destroy(false, { children: true, texture: false });
      } catch (err) {
        console.warn('[PixiCanvas] Error during app.destroy:', err);
      }
      this.app = null;
    }

    this.stage = null;
    this.worldContainer = null;
    this.uiContainer = null;
    this.camera = null;
  }
}
