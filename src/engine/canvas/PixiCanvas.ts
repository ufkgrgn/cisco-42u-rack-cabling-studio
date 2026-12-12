import { traceCircuitFromCable } from '../../core/domain/circuitTrace';
import { Application, Container, Graphics } from 'pixi.js';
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
  type DeviceWorldRect,
  type WorldGeometryIndex,
} from '../spatial/worldGeometry';
import { engineBridge } from '../bridge/EngineBridge';
import { CanvasEngineOptions, EngineStatus, SupportedRendererType } from './types';
import { RackModel, CableRun, CableEndpoint } from '../../core/types';
import { SelectionType, useSelectionStore } from '../../core/state/selectionStore';
import { catalogRegistry } from '../../core/catalog/catalogRegistry';
import { LODTier } from '../scene/types';
import type { DeviceContainer } from '../scene/DeviceContainer';

export interface EnginePerformanceMetrics {
  lastFrameMs: number;
  visibleRacks: number;
  totalRacks: number;
  visibleCableBatches: number;
  totalCables: number;
  lodTier: string;
}

interface OrganizerAnchor {
  readonly instanceId: string;
  readonly startU: number;
  readonly topU: number;
  readonly centerY: number;
  readonly face: 'front' | 'rear';
  readonly mode: 'side' | 'direct';
}

interface OrganizerIndex {
  readonly byDeviceId: Map<string, OrganizerAnchor>;
}

const organizerIndexCache = new WeakMap<WorldGeometryIndex, OrganizerIndex>();

/**
 * Picks the organizer a device's cables should enter: directly below, then
 * directly above, then the nearest organizer within 3U. Pure geometry, no DOM.
 */
function selectOrganizer(
  device: DeviceWorldRect,
  anchors: readonly OrganizerAnchor[]
): OrganizerAnchor | null {
  const bottomU = device.startU;
  const topU = device.startU + device.uHeight - 1;
  let below: OrganizerAnchor | null = null;
  let above: OrganizerAnchor | null = null;
  let nearest: OrganizerAnchor | null = null;
  let nearestGap = Number.POSITIVE_INFINITY;

  for (const org of anchors) {
    if (org.face !== device.face) continue;
    if (!below && org.topU === bottomU - 1) below = org;
    if (!above && org.startU === topU + 1) above = org;
    const gap =
      org.startU > topU
        ? org.startU - topU - 1
        : bottomU > org.topU
          ? bottomU - org.topU - 1
          : 0;
    if (gap < nearestGap) {
      nearestGap = gap;
      nearest = org;
    }
  }

  if (below) return below;
  if (above) return above;
  return nearest && nearestGap <= 3 ? nearest : null;
}

/** Builds (and caches per geometry revision) the organizer lookup for all racks. */
function getOrganizerIndex(geometry: WorldGeometryIndex): OrganizerIndex {
  const cached = organizerIndexCache.get(geometry);
  if (cached) return cached;

  const byRack = new Map<string, OrganizerAnchor[]>();
  const devicesByRack = new Map<string, DeviceWorldRect[]>();

  for (const device of geometry.devicesById.values()) {
    let devices = devicesByRack.get(device.rackId);
    if (!devices) {
      devices = [];
      devicesByRack.set(device.rackId, devices);
    }
    devices.push(device);
    if (device.category !== 'organizer') continue;

    let anchors = byRack.get(device.rackId);
    if (!anchors) {
      anchors = [];
      byRack.set(device.rackId, anchors);
    }
    anchors.push({
      instanceId: device.instanceId,
      startU: device.startU,
      topU: device.startU + device.uHeight - 1,
      centerY: device.y + device.height / 2,
      face: device.face,
      mode: device.organizerMode ?? 'direct',
    });
  }

  const byDeviceId = new Map<string, OrganizerAnchor>();
  for (const [rackId, devices] of devicesByRack) {
    const anchors = byRack.get(rackId);
    if (!anchors || anchors.length === 0) continue;
    for (const device of devices) {
      if (device.category === 'organizer') continue;
      const organizer = selectOrganizer(device, anchors);
      if (organizer) byDeviceId.set(device.instanceId, organizer);
    }
  }

  const index: OrganizerIndex = { byDeviceId };
  organizerIndexCache.set(geometry, index);
  return index;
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
  const organizerIndex = getOrganizerIndex(geometry);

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
    // Approach the socket from its nearest chassis edge, avoiding a run over the port legends.
    const a = geometry.devicesById.get(cable.from.deviceInstanceId);
    const b = geometry.devicesById.get(cable.to.deviceInstanceId);
    const from = geometry.portsByKey.get(fromKey);
    const to = geometry.portsByKey.get(toKey);
    let organizerYs: number[] | undefined;
    let viaSideDuct = false;
    if (a && b && from && to && a.rackId === b.rackId && cable.routingStyle === 'structured') {
      const lane = (i % 3) * 2.5;
      const fromOrg = organizerIndex.byDeviceId.get(cable.from.deviceInstanceId);
      const toOrg = organizerIndex.byDeviceId.get(cable.to.deviceInstanceId);
      let entry = from.y <= a.y + a.height/2 ? a.y - 2 - lane : a.y + a.height + 2 + lane;
      let exit = to.y <= b.y + b.height/2 ? b.y - 2 - lane : b.y + b.height + 2 + lane;
      if (fromOrg) entry = fromOrg.centerY;
      if (toOrg) exit = toOrg.centerY;
      // shortcut: a 2-3U organizer offset routes straight through the intervening
      // rows; upgrade to duct-assisted waypoints if that reads badly on dense racks.
      // A shared organizer is a single routing row; only a D-ring forces the
      // cable out to the rack side channel before it re-enters the organizer.
      const sameOrganizer =
        fromOrg !== undefined && toOrg !== undefined && fromOrg.instanceId === toOrg.instanceId;
      viaSideDuct = fromOrg?.mode === 'side' || toOrg?.mode === 'side';
      const bend = to.y <= b.y + b.height / 2 ? -6 : 6;
      if (sameOrganizer && viaSideDuct) {
        // D-ring: keep the side trip visible instead of collapsing onto one row.
        organizerYs = [entry, exit + bend];
      } else if (sameOrganizer || Math.abs(entry - exit) >= 5) {
        organizerYs = [entry, exit];
      } else {
        organizerYs = [entry, exit + bend];
      }
    }
    routeItems[i] = {
      organizerYs,
      viaSideDuct,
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
  private studioMode: 'layout' | 'cabling' | 'analysis' = 'layout';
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
        backgroundAlpha: this._options.backgroundAlpha ?? 1,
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
        backgroundAlpha: this._options.backgroundAlpha ?? 1,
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
    this.camera = new Camera({ maxZoom: 7 });
    this.camera.attachContainer(this.worldContainer);
    this.camera.setViewportSize(initialWidth, initialHeight);

    // Initialize CameraController on canvas
    this.cameraController = new CameraController(this.camera, engineBridge);
    this.cameraController.attach(this._options.canvas);

    // Initialize DragManager
    if (!this._options.readOnly) this.dragManager = new DragManager(this.sceneGraph, engineBridge);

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
    if (!this._options.readOnly) this.setupPointerListeners();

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

    let gesture: { id: number; x: number; y: number; device?: DeviceContainer; moved: boolean } | undefined;
    const pickPorts = () => this.studioMode !== 'analysis' && this.sceneGraph?.lodManager.currentTier === LODTier.DETAILED;
    const deviceAt = (worldX: number, worldY: number) => {
      const rack = this.sceneGraph?.findRackAt(worldX, 0, worldY, 0);
      if (!rack) return;
      const x = worldX - rack.x;
      const y = worldY - rack.y;
      for (const device of rack.deviceMap.values()) {
        if (x >= device.x && x <= device.x + device.widthPx && y >= device.y && y < device.y + device.heightPx) {
          if (device.instance.face === rack.activeFace) return device;
        }
      }
    };
    const onPointerMove = (e: PointerEvent): void => {
      if (!this.camera || !this.portInteraction) return;
      const local = resolveLocalCoords(e);
      const world = this.camera.screenToWorld(local.x, local.y);
      if (gesture?.id === e.pointerId && Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > 5) {
        if (!gesture.moved && gesture.device && !gesture.device.destroyed && this.dragManager) {
          const { catalogItem, instance } = gesture.device;
          this.dragManager.startDrag({
            catalogItem, instanceId: instance.instanceId, sourceRackId: instance.rackId, face: instance.face,
          });
        }
        gesture.moved = true;
      }
      if (gesture?.id === e.pointerId && this.dragManager?.state?.isActive) {
        this.dragManager.handlePointerMove(world.x, world.y);
        this.markDirty();
        return;
      }
      if (e.pointerType === 'mouse') this.portInteraction.handlePointerMove(world.x, world.y, this.camera.zoom, pickPorts());
    };
    const onPointerDown = (e: PointerEvent) => {
      if (gesture && gesture.id !== e.pointerId) {
        gesture = undefined;
        this.dragManager?.cancelDrag();
      }
      if (!e.isPrimary || e.defaultPrevented || e.button !== 0 || !this.camera || this.dragManager?.state?.isActive) return;
      const local = resolveLocalCoords(e);
      const world = this.camera.screenToWorld(local.x, local.y);
      const overPort = pickPorts() && this.portInteraction?.hasPortAt(world.x, world.y, this.camera.zoom);
      const device = this.studioMode === 'layout' && e.pointerType === 'mouse' && !overPort && !this.portInteraction?.getPendingConnection()
        ? deviceAt(world.x, world.y) : undefined;
      gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, device, moved: false };
      if (device) canvas.setPointerCapture(e.pointerId);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!gesture || gesture.id !== e.pointerId || !this.camera || !this.portInteraction) return;
      const { moved } = gesture;
      gesture = undefined;
      const local = resolveLocalCoords(e);
      const world = this.camera.screenToWorld(local.x, local.y);
      if (this.dragManager?.state?.isActive) {
        this.dragManager.handlePointerUp(world.x, world.y);
      } else if (!moved) {
        const hit = this.portInteraction.handlePointerDown(world.x, world.y, this.camera.zoom, pickPorts());
        if (hit.action === 'none') {
          const device = deviceAt(world.x, world.y);
          const selection = useSelectionStore.getState();
          if (device) {
            selection.setActiveRack(device.instance.rackId);
            selection.select('device', device.instance.instanceId);
          } else selection.clearSelection();
        }
      }
      this.markDirty();
    };
    const onPointerCancel = () => {
      if (!gesture) return;
      gesture = undefined;
      this.dragManager?.cancelDrag();
      this.markDirty();
    };
    const events = new AbortController();
    const ring = new Graphics();
    this.worldContainer?.addChild(ring);
    this._unsubEvents.push(engineBridge.on('port:hover', ({endpoint}) => {
      ring.clear();
      const point = endpoint && this.portInteraction?.getWorldGeometry()?.portsByKey.get(
        makePortKey(endpoint.deviceInstanceId, endpoint.portId));
      if (point) ring.roundRect(point.x-6,point.y-5,12,10,1.5)
        .stroke({color:0x00d6ff,width:1.1});
      this.markDirty();
    }));
    canvas.addEventListener('pointerleave', () => this.portInteraction?.clearHover(), { signal: events.signal });
    canvas.addEventListener('pointermove', onPointerMove, { signal: events.signal });
    canvas.addEventListener('pointerdown', onPointerDown, { signal: events.signal });
    canvas.addEventListener('pointerup', onPointerUp, { signal: events.signal });
    canvas.addEventListener('pointercancel', onPointerCancel, { signal: events.signal });
    this._unsubEvents.push(() => events.abort());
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
      onRacksChanged: (racks, catalogChanged) => {
        this.syncRacks(racks, catalogChanged);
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
    const unsubToggleFace = engineBridge.on('view:toggle-face', ({ face }) => {
      if (this.sceneGraph) {
        this.sceneGraph.setActiveFace(face);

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
      if (!this._options.readOnly) this.portInteraction?.clearHover();
      this.markDirty();
    });

    this._unsubEvents.push(unsubFit, unsubToggleFace, unsubDragMove, unsubDragEnd, unsubViewportChange);
  }

  private syncRacks(racks: RackModel[], catalogChanged: boolean): void {
    if (!this.sceneGraph) return;
    this.sceneGraph.syncRacks(racks, catalogRegistry, catalogChanged);
    if (this.studioMode === 'analysis') this.updatePowerMap();
    this.portInteraction?.rebuildPortIndex(racks, catalogRegistry, this.sceneGraph.activeFace, catalogChanged);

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
        const selection = useSelectionStore.getState();
        if (selection.selectedType === 'cable') this.syncSelection('cable', selection.selectedId);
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
    const project = engineBridge.getProjectState().project;
    this.sceneGraph.cableBatchRenderer.setCircuit(selectedCableId
      ? traceCircuitFromCable(project, selectedCableId, id => catalogRegistry.get(id)).cableIds
      : []);
    this.portInteraction?.setSelectedCableId(selectedCableId);
    this.sceneGraph.setCableHighlight(
      this.portInteraction?.getHoveredCableId() ?? null,
      selectedCableId
    );
    this.markDirty();
  }

  private updatePowerMap(): void {
    if (!this.sceneGraph) return;
    for (const rack of this.sceneGraph.rackContainers.values()) {
      for (const device of rack.deviceMap.values()) device.showPower(this.studioMode === 'analysis');
    }
  }

  public setStudioMode(mode: 'layout' | 'cabling' | 'analysis'): void {
    if (!this.sceneGraph) return;
    if (mode !== this.studioMode) {
      this.portInteraction?.clearHover();
      this.portInteraction?.cancelPending();
      if (mode === 'cabling' && this.camera && this.camera.scale < 1.02) this.focusActiveRack(true);
    }
    this.studioMode = mode;
    this.updatePowerMap();
    this.sceneGraph.cableBatchRenderer.setDensity(mode === 'analysis' ? .12 : 1);
    const {selectedType, selectedId} = useSelectionStore.getState();
    this.syncSelection(selectedType, selectedId);
    this.markDirty();
  }

  public focusActiveRack(preferPorts = false): void {
    const {selectedType, selectedId} = useSelectionStore.getState();
    if (this.camera && this.sceneGraph && selectedType === 'device' && selectedId) {
      for (const rack of this.sceneGraph.rackContainers.values()) {
        const device = rack.deviceMap.get(selectedId);
        if (!device) continue;
        this.camera.fitToBounds(rack.x + device.x, rack.y + device.y, device.widthPx, device.heightPx, 58);
        this.markDirty();
        return;
      }
    }
    const id = engineBridge.getProjectState().project.activeRackId;
    const rack = this.sceneGraph?.rackContainers.get(id);
    if (!rack || !this.camera) return;
    const first = preferPorts && Array.from(rack.deviceMap.values())
      .filter(d => d.instance.face === this.sceneGraph?.activeFace && d.catalogItem.ports.length)
      .sort((a,b) => a.y - b.y)[0];
    if (first) this.camera.fitToBounds(rack.x + first.x, rack.y + first.y, first.widthPx, first.heightPx, 58);
    else this.camera.fitToBounds(rack.x, rack.y, rack.rackWidth, rack.rackHeight, 68);
    this.markDirty();
  }

  public fitAllRacks(): void {
    if (!this.sceneGraph || !this.camera || !this.sceneGraph.rackContainers.size) return;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const rack of this.sceneGraph.rackContainers.values()) {
      left = Math.min(left, rack.x);
      top = Math.min(top, rack.y);
      right = Math.max(right, rack.x + rack.rackWidth);
      bottom = Math.max(bottom, rack.y + rack.rackHeight);
    }
    this.camera.fitToBounds(left, top, right - left, bottom - top, 68);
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
