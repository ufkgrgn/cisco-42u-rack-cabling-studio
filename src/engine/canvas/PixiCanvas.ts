import {value} from '../../core/domain/physicalCable';
import { deviceBlock,type DeviceBlock } from '../../core/history/commands/DeviceBlock';
import { installRouteDrag } from '../interaction/CableRouteDrag';
import { BundlePlanner } from '../cabling/bundles';
import { cableAppearance } from '../scene/CableAppearance';
import {transition,runPulse} from '../interaction/Feedback';
import { disconnectTarget } from '../interaction/DisconnectTarget';
import { getEndpointPortKey } from '../../core/domain/networkRules';
import { RemoveCableCommand } from '../../core/history/commands/RemoveCableCommand';
import { getProjectIndexes } from '../../core/state/projectStore';
import { installGroupPicker } from '../interaction/GroupPicker';
import { CablePreview } from '../interaction/CablePreview';
import { traceCircuitFromCable, traceCircuitFromPort } from '../../core/domain/circuitTrace';
import { Application, Container, Graphics, Sprite } from 'pixi.js';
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
  CableViewMode,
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
    if (device.category !== 'organizer' || device.uHeight > 2 || device.face !== geometry.activeFace) continue;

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
  cables: readonly CableRun[],
  bundled = true
): CableRouteInput {
  const endpointsByKey: Record<string, CableEndpointGeometry> = {};
  const routeItems: CableRouteItem[] = [];
  const organizerIndex = getOrganizerIndex(geometry);
  const ringUsage = new Map<string,number>();
  const bundles=new BundlePlanner();

  const registerEndpoint = (ep: CableEndpoint): string => {
    const key = makePortKey(ep.deviceInstanceId, ep.portId);
    if (!Object.prototype.hasOwnProperty.call(endpointsByKey, key)) {
      const point = resolveEndpointWorldPoint(geometry, ep, {strictPort:true});
      if (point) {
        const deviceRect = geometry.devicesById.get(ep.deviceInstanceId);
        const rackId = deviceRect?.rackId ?? ep.rackId;
        const rackRect = geometry.racksById.get(rackId);
        if (rackRect) {
          const guide = organizerIndex.byDeviceId.get(ep.deviceInstanceId);
          const cabinet=rackRect.cabinet;
          const level=(y:number)=>cabinet!.height-(y-rackRect.y-32)*44.45/32;
          endpointsByKey[key] = {
            anchor:cabinet&&deviceRect?{rack:cabinet,
              x:((point.x-deviceRect.chassisX)/deviceRect.chassisWidth-.5)*(deviceRect.bodyMm??442),
              y:level(point.y),rear:ep.face==='rear',guide:guide?level(guide.centerY):undefined,
              recess:deviceRect.face!==ep.face&&deviceRect.depthMm?Math.max(0,cabinet.depth-deviceRect.depthMm):0}:undefined,
            guideY: guide?.centerY,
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
    // An endpoint on the hidden face must never fall back to the chassis center.
    if (cable.from.face !== cable.to.face) {
      const visible = cable.from.face === geometry.activeFace ? cable.from : cable.to;
      const fromKey = registerEndpoint(visible);
      if (!endpointsByKey[fromKey]) continue;
      routeItems.push({
        minimumBendMm:Number(cable.extensions?.minBend),
        id:cable.id, fromKey, continuation:true, color:cable.color,ductSide:cable.ductSide,
        category:cable.category, routingStyle:cable.routingStyle,
      });
      continue;
    }
    if (cable.from.face !== geometry.activeFace) continue;
    const fromKey = registerEndpoint(cable.from);
    const toKey = registerEndpoint(cable.to);
    if (!endpointsByKey[fromKey] || !endpointsByKey[toKey]) continue;
    // Approach the socket from its nearest chassis edge, avoiding a run over the port legends.
    const a = geometry.devicesById.get(cable.from.deviceInstanceId);
    const b = geometry.devicesById.get(cable.to.deviceInstanceId);
    const from = geometry.portsByKey.get(fromKey);
    const to = geometry.portsByKey.get(toKey);
    const override=cable.extensions?.studioOrganizer;
    const forced=typeof override==='string' ? geometry.devicesById.get(override) : undefined;
    const manual=forced?.category==='organizer' && forced.uHeight<=2 && forced.rackId===a?.rackId &&
      forced.rackId===b?.rackId && forced.face===geometry.activeFace ? forced : undefined;
    const fixedSide=cable.ductSide==='left' || cable.ductSide==='right';
    let organizerYs: number[] | undefined;
    let rowsMm:readonly [number,number]|undefined;
    let viaSideDuct = false;
    let exits:readonly [number,number]|undefined;
    if (a && b && from && to && a.rackId === b.rackId && cable.routingStyle === 'structured') {
      const lane = cable.extensions?.studioBundle===false ? (i % 3) * 2.5 : 0;
      const fromOrg = organizerIndex.byDeviceId.get(cable.from.deviceInstanceId);
      const toOrg = organizerIndex.byDeviceId.get(cable.to.deviceInstanceId);

      let entry = from.y <= a.y + a.height/2 ? a.y - 2 - lane : a.y + a.height + 2 + lane;
      let exit = to.y <= b.y + b.height/2 ? b.y - 2 - lane : b.y + b.height + 2 + lane;
      if (!manual && (!fromOrg || !toOrg)) exits=[Math.sign(entry-from.y),Math.sign(exit-to.y)];
      if (fromOrg) entry = fromOrg.centerY;
      if (toOrg) exit = toOrg.centerY;
      const anchor=endpointsByKey[fromKey]?.anchor;
      if(anchor){
        const level=(y:number)=>anchor.rack.height-(y-32)*44.45/32;
        const fixed=manual?level(manual.y+manual.height/2):undefined;
        rowsMm=[fixed??level(fromOrg?.centerY??(from.y<=a.y+a.height/2?a.y-2:a.y+a.height+2)),
          fixed??level(toOrg?.centerY??(to.y<=b.y+b.height/2?b.y-2:b.y+b.height+2))];
      }
      // A shared organizer is a single routing row; only a D-ring forces the
      // cable out to the rack side channel before it re-enters the organizer.
      const sameOrganizer =
        fromOrg !== undefined && toOrg !== undefined && fromOrg.instanceId === toOrg.instanceId;
      viaSideDuct = fromOrg?.mode === 'side' || toOrg?.mode === 'side';
      const bend = to.y <= b.y + b.height / 2 ? -6 : 6;
      if (manual) {
        const y=manual.y+manual.height/2;
        viaSideDuct=fixedSide || manual.organizerMode==='side';
        const sign=from.y<to.y ? 1 : -1;
        organizerYs=viaSideDuct ? [y-4*sign,y+4*sign] : [y,y];
      } else if (fromOrg && sameOrganizer && viaSideDuct) {
        // D-ring: keep the side trip visible instead of collapsing onto one row.
        const count = ringUsage.get(fromOrg.instanceId) ?? 0;
        ringUsage.set(fromOrg.instanceId,count+1);
        const pair = count % 3;
        const sign = from.y < to.y ? 1 : -1;
        organizerYs = [entry - sign*pair*2.5, exit + sign*(5-pair*2.5)];
      } else if (sameOrganizer && fixedSide) {
        viaSideDuct=true;
        organizerYs=[entry-4,entry+4];
      } else if (sameOrganizer || Math.abs(entry - exit) >= 5) {
        organizerYs = [entry, exit];
      } else {
        organizerYs = [entry, exit + bend];
      }
    }
    routeItems.push({
      organizerYs,rowsMm,
      allowance:cable.extensions?{plugMm:value(cable.extensions.plugMm),bootMm:value(cable.extensions.bootMm),
        serviceMm:value(cable.extensions.serviceMm),tolerancePct:value(cable.extensions.tolerancePct)}:undefined,
      trayRiseMm:value(cable.extensions?.trayRiseMm),traySpanMm:value(cable.extensions?.trayMm),
      viaSideDuct,
      ductSide:cable.ductSide,
      id: cable.id,
      minimumBendMm:Number(cable.extensions?.minBend),
      fromKey,
      toKey,
      color: cable.color,
      category: cable.category,
      routingStyle: cable.routingStyle,
    });
    if (cable.extensions?.studioBundle!==false) {
      const item=routeItems[routeItems.length-1]!;
      const sortKey=(from?.x ?? 0)+(to?.x ?? 0);
      if (a && b && from && to && a.rackId===b.rackId && cable.routingStyle==='structured') {
        bundles.add(item,cable.from.deviceInstanceId,cable.to.deviceInstanceId,manual?.instanceId ?? '',exits,sortKey);
      } else if (a && b && from && to && a.rackId!==b.rackId && cable.routingStyle==='structured') {
        bundles.add(item,cable.from.deviceInstanceId,cable.to.deviceInstanceId,'inter-rack',undefined,sortKey);
      }
    }
  }
  bundles.finish();

  return bundled
    ? { cables: routeItems, endpointsByKey, options: { bundled: true } }
    : { cables: routeItems, endpointsByKey };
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
  private portOutline?: Graphics;
  private outlined = new Set<DeviceContainer>();
  private outlineZoom = 0;
  private _cachedCanvasRect: DOMRectReadOnly | null = null;

  private _isDirty = true;
  private fade?:()=>void;
  private pulse?:()=>void;
  private pulseId?:string;
  private light?:Graphics;
  private _cableViewMode: CableViewMode = 'realistic';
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
    this.camera.smoothWheel = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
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
    if (!this._options.readOnly) {
      this.sceneGraph.setActiveFace(useSelectionStore.getState().activeFace);
      this._cableViewMode = useSelectionStore.getState().cableViewMode;
      this.sceneGraph.cableBatchRenderer.setViewMode(this._cableViewMode);
      this.portInteraction.cablesHidden = this._cableViewMode === 'hidden';
    }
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

  public readonly positionLocks = new Set<string>();
  public onContext?: (point: {x:number;y:number}) => void;
  private dragPointer?: {x:number;y:number};

  public magnifier=true;
  public canPickPorts() {
    const tier=this.sceneGraph?.lodManager.currentTier;
    return this.studioMode!=='analysis' && (tier===LODTier.MICRO || tier===LODTier.DETAILED ||
      (this.magnifier && this.studioMode==='cabling' && tier===LODTier.STANDARD));
  }
  private namesVisible=true;
  private hiddenMedia=new Set<string>();
  public isolation?:ReadonlySet<string>;

  public setLayers(hidden:ReadonlySet<string>) {
    this.magnifier=!hidden.has('lens');
    this.namesVisible=!hidden.has('names');
    const media=['copper','fiber','power','dac'];
    const changed=media.some(k=>hidden.has(k)!==this.hiddenMedia.has(k));
    this.hiddenMedia=new Set(media.filter(k=>hidden.has(k)));
    this.sceneGraph?.cableBatchRenderer.setLabels(!hidden.has('labels'));
    if (this.dragManager) {
      this.dragManager.guidesEnabled=!hidden.has('guides');
      this.dragManager.smartSnap=!hidden.has('snap');
    }
    this.applyNames();
    if(changed) this.filterCables(this.isolation);
    this.markDirty();
  }

  private applyNames() {
    if (!this.sceneGraph) return;
    for (const rack of this.sceneGraph.rackContainers.values())
      for (const device of rack.deviceMap.values()) device.showName(this.namesVisible);
  }

  public filterCables(ids?: ReadonlySet<string>,refresh=true): void {
    this.isolation=ids;
    if (this.hiddenMedia.size) {
      const visible=new Set<string>();
      for (const c of engineBridge.getProjectState().project.cables) {
        if (!this.hiddenMedia.has(c.category) && (!ids || ids.has(c.id))) visible.add(c.id);
      }
      ids=visible;
    }
    if (!this.portInteraction) return;
    this.portInteraction.clearHover();
    this.portInteraction.visibleCables = ids;
    this.sceneGraph?.cableBatchRenderer.setFilter(ids,refresh);
    this.markDirty();
  }

  public armBlock(block:DeviceBlock){
    const item=catalogRegistry.get(block.first.catalogId);
    if(!item || !this.dragManager || this.sceneGraph?.activeFace!==block.first.face)return false;
    this.dragPointer=undefined;
    this.dragManager.startDrag({block,catalogItem:item,face:block.first.face,originU:block.first.startU});
    this.dragManager.ghost.hide();
    return true;
  }

  public armPlacement(id: string, duplicate: boolean): void {
    for (const rack of this.sceneGraph?.rackContainers.values() ?? []) {
      const device = rack.deviceMap.get(id);
      if (!device || (!duplicate && this.positionLocks.has(id))) continue;
      const {instance,catalogItem} = device;
      this.dragPointer = undefined;
      this.dragManager?.startDrag({catalogItem,face:instance.face,originU:instance.startU,
        instanceId:duplicate ? undefined : id, sourceRackId:instance.rackId});
      this.dragManager?.ghost.hide();
      break;
    }
  }

  private panDrag(dt:number) {
    const p = this.dragPointer;
    const rect = this._cachedCanvasRect;
    if (!p || !rect || !this.camera || !this.dragManager?.state?.isActive) return;
    const speed = (v:number) => Math.min(1,Math.max(0,1-v/42))*Math.min(dt,2)*11;
    const dx = speed(p.x)-speed(rect.width-p.x);
    const dy = speed(p.y)-speed(rect.height-p.y);
    if (!dx && !dy) return;
    this.camera.panBy(dx,dy);
    const world = this.camera.screenToWorld(p.x,p.y);
    this.dragManager.handlePointerMove(world.x,world.y);
    this.markDirty();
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

    this.light = new Graphics().circle(0,0,5).fill({color:0x50eaff,alpha:.25})
      .circle(0,0,2.8).fill(0x86edff).circle(0,0,1.5).fill(0xffffff);
    this.light.visible=false;
    this.worldContainer?.addChild(this.light);
    this._unsubEvents.push(engineBridge.on('cabling:created',({cableId})=>{this.pulseId=cableId;}));
    const preview = new CablePreview(canvas);
    this.worldContainer?.addChild(preview.line);
    const reset = () => { preview.clear(); this.markDirty(); };
    this._unsubEvents.push(engineBridge.on('cabling:pending',()=>{ reset(); this.drawSelection(); }),engineBridge.on('viewport:change',reset),
      engineBridge.on('device:drag-end',()=>{ this.dragPointer = undefined; this.markDirty(); }),()=>preview.destroy());
    let bin: ReturnType<typeof disconnectTarget> | undefined;
    const endWire = () => {
      bin?.remove();
      bin = undefined;
      this.portInteraction?.cancelPending();
      reset();
    };
    this._unsubEvents.push(() => bin?.remove(), engineBridge.on('cabling:start',({endpoint})=>{
      if (this.studioMode === 'analysis' || !this.portInteraction) return;
      this.portInteraction.beginConnection(endpoint);
      if (!pickPorts()) this.focusActiveRack(true);
    }));
    let gesture: { wire?: boolean; id: number; x: number; y: number; device?: DeviceContainer; moved: boolean; port: boolean; lastX: number; lastY: number } | undefined;
    const pickPorts = () => this.canPickPorts();
    const deviceAt = (worldX: number, worldY: number) => {
      const rack = this.sceneGraph?.findRackAt(worldX, 0, worldY, 0);
      if (!rack) return;
      const x = worldX - rack.x;
      const y = worldY - rack.y;
      let opposite: DeviceContainer | undefined;
      for (const device of rack.deviceMap.values()) {
        if (!device.visible) continue;
        if (x >= device.x && x <= device.x + device.widthPx && y >= device.y && y < device.y + device.heightPx) {
          if (device.instance.face === rack.activeFace) return device;
          opposite = device;
        }
      }
      return opposite;
    };
    const onPointerMove = (e: PointerEvent): void => {
      if (!this.camera || !this.portInteraction) return;
      const local = resolveLocalCoords(e);
      const world = this.camera.screenToWorld(local.x, local.y);
      if (gesture?.id === e.pointerId && Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > 5) {
        if (!gesture.moved && gesture.port && e.pointerType === 'mouse' && pickPorts()) {
          gesture.wire = true;
          const start = this.camera.screenToWorld(local.x+gesture.x-e.clientX,local.y+gesture.y-e.clientY);
          this.portInteraction.cancelPending();
          const hit = this.portInteraction.handlePointerDown(start.x,start.y,this.camera.zoom,true,true);
          if (hit.action === 'port-select' && hit.endpoint && canvas.parentElement) {
            const key = getEndpointPortKey(hit.endpoint);
            const attached = getProjectIndexes(engineBridge.getProjectState().project)
              .cablesByDeviceId.get(hit.endpoint.deviceInstanceId)?.filter(c =>
                getEndpointPortKey(c.from) === key || getEndpointPortKey(c.to) === key);
            this.portInteraction.clearHover();
            if (attached?.length === 1) bin = disconnectTarget(canvas.parentElement,attached[0]!);
          }
        }
        if (!gesture.moved && gesture.device && !gesture.device.destroyed && this.dragManager && !this.dragManager.state?.isActive) {
          const { catalogItem, instance } = gesture.device;
          const s=useSelectionStore.getState();
          const ids=s.selectedType==='device' && s.group?.includes(instance.instanceId)?s.group:undefined;
          if(ids && !e.altKey && ids.some(id=>this.positionLocks.has(id))){
            gesture=undefined;
            engineBridge.emit('placement:error',{reason:'Unlock the group before moving it'});
            return;
          }
          const block=ids ? deviceBlock(engineBridge.getProjectState().project,ids,instance.instanceId,e.altKey):undefined;
          this.dragManager.startDrag({
            block,catalogItem, originU:instance.startU, instanceId:e.altKey ? undefined : instance.instanceId, sourceRackId: instance.rackId, face: instance.face,
          });
        }
        gesture.moved = true;
      }
      if (this.dragManager?.state?.isActive && (!gesture || gesture.id === e.pointerId)) {
        this.dragPointer = local;
        this.dragManager.ghost.show();
        this.dragManager.handlePointerMove(world.x, world.y);
        this.markDirty();
        return;
      }
      if (gesture?.moved && gesture.id === e.pointerId && e.pointerType === 'mouse') {
        if (gesture.wire) {
          if (bin) canvas.style.cursor = bin.hit(e) ? 'pointer' : 'grabbing';
          else if (this.portInteraction.getPendingConnection()) {
            const hover = this.portInteraction.handlePointerMove(world.x,world.y,this.camera.zoom,pickPorts());
            preview.draw(this.portInteraction,world,local,this.camera.zoom,hover.hoveredPort,this._cachedCanvasRect);
            canvas.style.cursor = hover.hoveredPort ? 'pointer' : 'crosshair';
            this.markDirty();
          }
          return;
        }
        this.camera.panBy(e.clientX - gesture.lastX, e.clientY - gesture.lastY);
        gesture.lastX = e.clientX;
        gesture.lastY = e.clientY;
        canvas.style.cursor = 'grabbing';
        return;
      }
      if (e.pointerType === 'mouse' && !e.buttons && !this.cameraController?.spacePressed) {
        const hover = this.portInteraction.handlePointerMove(world.x, world.y, this.camera.zoom, pickPorts());
        if (this.portInteraction.getPendingConnection()) {
          preview.draw(this.portInteraction,world,local,this.camera.zoom,hover.hoveredPort,this._cachedCanvasRect);
          this.markDirty();
        }
        const cursor = hover.hoveredPort || hover.hoveredCableId ? 'pointer'
          : this.studioMode === 'layout' && deviceAt(world.x,world.y) ? 'move' : 'grab';
        if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (gesture?.wire && gesture.id === e.pointerId) return;
      if (gesture && gesture.id !== e.pointerId) {
        if (gesture.wire) endWire();
        gesture = undefined;
        this.dragManager?.cancelDrag();
      }
      if (!e.isPrimary || e.defaultPrevented || e.button !== 0 || !this.camera) return;
      this.camera.stopMotion();
      const local = resolveLocalCoords(e);
      const world = this.camera.screenToWorld(local.x, local.y);
      const overPort = pickPorts() && this.portInteraction?.hasPortAt(world.x, world.y, this.camera.zoom);
      const device = this.studioMode === 'layout' && e.pointerType === 'mouse' && !overPort && !this.portInteraction?.getPendingConnection()
        ? deviceAt(world.x, world.y) : undefined;
      gesture = { id:e.pointerId, x:e.clientX, y:e.clientY, device:device && device.instance.face === this.sceneGraph?.activeFace && !this.positionLocks.has(device.instance.instanceId) ? device : undefined, moved:false, port:!!overPort,
        lastX:e.clientX, lastY:e.clientY };
      canvas.setPointerCapture(e.pointerId);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!gesture || gesture.id !== e.pointerId || !this.camera || !this.portInteraction) return;
      const { moved, port, x, y, wire } = gesture;
      if (moved) canvas.style.cursor = 'grab';
      gesture = undefined;
      const local = resolveLocalCoords(e);
      const world = this.camera.screenToWorld(local.x, local.y);
      if (wire) {
        if (bin?.hit(e) && pickPorts() &&
            getProjectIndexes(engineBridge.getProjectState().project).cableById.get(bin.cable.id) === bin.cable) {
          engineBridge.dispatchCommand(new RemoveCableCommand(bin.cable.id));
        } else if (!bin && pickPorts() && this.portInteraction.getPendingConnection() &&
            this.portInteraction.hasPortAt(world.x,world.y,this.camera.zoom)) {
          this.portInteraction.handlePointerDown(world.x,world.y,this.camera.zoom,true,true);
        }
        endWire();
        return;
      }
      if (this.dragManager?.state?.isActive) {
        this.dragManager.handlePointerUp(world.x, world.y);
      } else if (!moved) {
        // Resolve small hand jitter against the pressed socket, even on dense two-row switches.
        const at = port && e.pointerType === 'mouse'
          ? this.camera.screenToWorld(local.x+x-e.clientX,local.y+y-e.clientY) : world;
        const hit = this.portInteraction.handlePointerDown(at.x, at.y, this.camera.zoom, pickPorts(), this.studioMode === 'cabling');
        if (hit.action === 'none' || hit.action === 'cleared') {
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
      if (!gesture && !this.dragManager?.state?.isActive) return;
      if (gesture?.wire) endWire();
      gesture = undefined;
      this.dragManager?.cancelDrag();
      canvas.style.cursor = 'grab';
      this.markDirty();
    };
    const events = new AbortController();
    installRouteDrag(this,canvas,()=>this.studioMode==='cabling',events.signal);
    installGroupPicker(this,canvas,()=>this.studioMode==='layout',events.signal);
    const ring = new Graphics();
    this.portOutline = new Graphics();
    this.worldContainer?.addChild(ring,this.portOutline);
    this._unsubEvents.push(engineBridge.on('workspace:switch',()=>{
      onPointerCancel();
      this.pulseId=undefined;
      this.pulse?.();
      this.pulse=undefined;
      this.positionLocks.clear();
      this.portInteraction?.cancelPending();
      this.portInteraction?.clearHover();
    }));
    window.addEventListener('blur',onPointerCancel,{signal:events.signal});
    canvas.addEventListener('lostpointercapture',onPointerCancel,{signal:events.signal});
    this._unsubEvents.push(engineBridge.on('port:hover', ({endpoint}) => {
      this.sceneGraph?.cableBatchRenderer.blockLabel(!!endpoint);
      ring.clear();
      const point = endpoint && this.portInteraction?.getWorldGeometry()?.portsByKey.get(
        makePortKey(endpoint.deviceInstanceId, endpoint.portId));
      const color = endpoint && this.portInteraction?.connectedColor(endpoint);
      if (point) ring.roundRect(point.x-5.3,point.y-4.4,10.6,8.8,1.2)
        .fill({color:0x69dafa,alpha:.16}).stroke({color:color || 0xb8f2ff,width:color ? 2.3/(this.camera?.zoom || 1) : 1.5/(this.camera?.zoom || 1)});
      this.markDirty();
    }));
    const cancelDrag = () => {
      gesture = undefined;
      this.dragManager?.cancelDrag();
      canvas.style.cursor = 'grab';
    };
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && gesture?.wire) return onPointerCancel();
      if (e.key === 'Escape' && this.dragManager?.state?.isActive) {
        e.preventDefault();
        cancelDrag();
      }
    }, {capture:true,signal:events.signal});
    canvas.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (gesture?.wire) return onPointerCancel();
      if (this.dragManager?.state?.isActive) return cancelDrag();
      if (!this.camera || !this.portInteraction) return;
      if (this.portInteraction.getPendingConnection()) return this.portInteraction.cancelPending();
      const world = this.camera.screenToWorld(e.offsetX,e.offsetY);
      const selection=useSelectionStore.getState();
      const under=deviceAt(world.x,world.y);
      if(under && selection.selectedType==='device' && selection.group?.includes(under.instance.instanceId)){
        this.onContext?.({x:e.offsetX,y:e.offsetY});
        return;
      }
      const hit = this.portInteraction.handlePointerDown(world.x,world.y,this.camera.zoom,pickPorts(),false);
      if (hit.action === 'none' || hit.action === 'cleared') {
        const device = deviceAt(world.x,world.y);
        if (!device) return;
        useSelectionStore.getState().select('device',device.instance.instanceId);
      }
      this.portInteraction.clearHover();
      this.onContext?.({x:e.offsetX,y:e.offsetY});
    },{signal:events.signal});
    canvas.addEventListener('dblclick',e=>{
      if (!this.camera || this.portInteraction?.getPendingConnection()) return;
      const w = this.camera.screenToWorld(e.offsetX,e.offsetY);
      const device = deviceAt(w.x,w.y);
      if (device) this.focusActiveRack();
      else if (!useSelectionStore.getState().selectedType) this.fitAllRacks();
    },{signal:events.signal});
    canvas.addEventListener('pointerleave', () => { this.dragPointer = undefined; this.portInteraction?.clearHover(); reset(); }, { signal: events.signal });
    canvas.addEventListener('pointermove', onPointerMove, { signal: events.signal });
    canvas.addEventListener('pointerdown', onPointerDown, { signal: events.signal });
    canvas.addEventListener('pointerup', onPointerUp, { signal: events.signal });
    canvas.addEventListener('pointercancel', onPointerCancel, { signal: events.signal });
    this._unsubEvents.push(() => events.abort());
  }

  // Warm the nearest visible rack in small idle slices. Never prepare an entire
  // site at overview zoom, or issue an extra render to prime hidden layers.
  private *prepareZoom(): Generator<void> {
    if (!this.sceneGraph || !this.app || !this.camera || this._options.readOnly) return;
    const {renderer}=this.app;
    const {rackContainers,cableBatchRenderer}=this.sceneGraph;
    const bounds=this.camera.getVisibleWorldBounds();
    const center=bounds.left+bounds.width/2;
    const distance=(rack:{x:number;rackWidth:number})=>Math.abs(rack.x+rack.rackWidth/2-center);
    const rack=Array.from(rackContainers.values()).filter(r=>r.visible).sort((a,b)=>distance(a)-distance(b))[0];
    if (!rack) return;
    for (const dev of rack.deviceMap.values()) {
      if (!dev.visible || dev.isDetailedBuilt) continue;
      dev.ensureDetailedBuilt();
      for(const child of dev.overviewView.children) if(child instanceof Graphics) renderer.graphicsContext.updateGpuContext(child.context);
      for (const child of dev.detailedView.children) {
        if (child instanceof Sprite) renderer.texture.initSource(child.texture.source);
        else if (child instanceof Graphics) renderer.graphicsContext.updateGpuContext(child.context);
      }
      yield;
    }
    for(const child of rack.badgeContainer.children) if(child instanceof Graphics) renderer.graphicsContext.updateGpuContext(child.context);
    for (const finish of cableBatchRenderer.prepareCloseUp()) {
      if (finish) renderer.graphicsContext.updateGpuContext(finish.context);
      yield;
    }
  }

  private setupTicker(): void {
    if (!this.app) return;

    // Detach PixiJS v8 default ticker render callback to prevent redundant 60fps rendering & double rendering
    this.app.ticker.remove(this.app.render, this.app);

    let idleSince=0;
    let preparation:Generator<void> | undefined;
    this.app.ticker.add((ticker) => {
      if (this._destroyed) return;

      const dt = ticker.deltaTime;
      if (this.dragPointer) this.panDrag(dt);
      const cameraMoving = this.camera?.update(dt) ?? false;

      if (!cameraMoving && !this._isDirty) {
        if (idleSince && performance.now()-idleSince>80) {
          preparation ??= this.prepareZoom();
          if (preparation.next().done) {
            preparation=undefined;
            idleSince=0;
          }
        }
        return;
      }
      preparation=undefined;
      idleSince=performance.now();
      const frameStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let viewportStats: SceneViewportUpdateResult | null = null;

      if (this.sceneGraph && this.camera && this.app) {
        const w = this.app.renderer.width / this.app.renderer.resolution;
        const h = this.app.renderer.height / this.app.renderer.resolution;
        viewportStats = this.sceneGraph.updateViewport(w, h, this.camera.scale, (sx, sy) =>
          this.camera!.screenToWorld(sx, sy)
        );
      }
      if (this.camera && this.outlineZoom !== this.camera.zoom) this.drawSelection();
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
    if (this.camera) {
      const previous=this.camera.getVisibleWorldBounds();
      this.camera.updateScreenBounds(width,height);
      this.camera.panBy((width-previous.width*this.camera.scale)/2,(height-previous.height*this.camera.scale)/2);
    }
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
        this.fade?.();
        this.fade=undefined;
        this.syncSelection(type, id);
        const border=type==='port'?this.portOutline:type==='device' && this.outlined.size===1
          ? this.outlined.values().next().value?.selectionBorder : undefined;
        if(border)this.fade=transition(145,t=>{
          if(!border.destroyed){border.alpha=1-.65*(1-t)**2;this.markDirty();}
        });
        this.markDirty();
      },
    });

    // 2. App -> Engine camera events
    const unsubFit = engineBridge.on('camera:fit-all', () => {
      this.fitAllRacks();
    });

    // 3. View face toggling event
    const unsubToggleFace = engineBridge.on('view:toggle-face', ({ face }) => {
      if (this.sceneGraph && face !== this.sceneGraph.activeFace) {
        this.dragManager?.cancelDrag();
        this.portInteraction?.clearHover();
        this.portInteraction?.cancelPending();
        const selection = useSelectionStore.getState();
        if (selection.selectedType !== 'rack') selection.clearSelection();
        this.sceneGraph.setCableGeometry(null);
        this.portInteraction?.rebuildCableIndex(null);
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

    if (!this._options.readOnly) {
      this._unsubEvents.push(useSelectionStore.subscribe(s => s.cableViewMode, mode => {
        if (this._destroyed || mode === this._cableViewMode) return;
        this.pulse?.();
        this.pulse=undefined;
        this._cableViewMode = mode;
        this.sceneGraph?.cableBatchRenderer.setViewMode(mode);
        if (this.portInteraction) {
          this.portInteraction.cablesHidden = mode === 'hidden';
          if (mode === 'hidden') this.portInteraction.clearHover();
        }
        this.markDirty();
      }));
    }
  }

  private syncRacks(racks: RackModel[], catalogChanged: boolean): void {
    if (!this.sceneGraph) return;
    this.sceneGraph.syncRacks(racks, catalogRegistry, catalogChanged);
    if (!this.namesVisible) this.applyNames();
    if (this.studioMode === 'analysis') this.updatePowerMap();
    this.portInteraction?.rebuildPortIndex(racks, catalogRegistry, this.sceneGraph.activeFace, catalogChanged);

    const selection = useSelectionStore.getState();
    const ep = selection.selectedPort;
    if(selection.selectedType==='device' && selection.selectedId &&
        (selection.group??[selection.selectedId]).some(id=>!this.portInteraction?.getWorldGeometry()?.devicesById.has(id))){
      selection.clearSelection();
    }else if (ep && !this.portInteraction?.getWorldGeometry()?.portsByKey.has(makePortKey(ep.deviceInstanceId,ep.portId))) {
      selection.clearSelection();
    } else this.drawSelection();
    const cables = engineBridge.getProjectState().project?.cables ?? [];
    this.syncCables(cables);
    this.markDirty();
  }

  private syncCables(cables: CableRun[]): void {
    if (this._destroyed || !this.sceneGraph || !this.cableWorkerClient || !this.portInteraction) {
      return;
    }

    this.pulse?.();
    this.pulse=undefined;
    const epoch = ++this._cableSyncEpoch;
    if (!this._options.readOnly) engineBridge.setRouteLookup(undefined);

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
    if (!input.cables.length) {
      this.sceneGraph.setCableGeometry(null);
      this.portInteraction.rebuildCableIndex(null);
      this.markDirty();
      return;
    }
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
        const {cableById,deviceById}=getProjectIndexes(engineBridge.getProjectState().project);
        if (this.hiddenMedia.size) this.filterCables(this.isolation,false);
        this.sceneGraph.setCableGeometry({
          ...packed,
          diameter:id=>Number(cableById.get(id)?.extensions?.diameterMm),
          bundleEligible:id=>{
            const cable=cableById.get(id);
            return cable?.routingStyle==='structured' && cable.extensions?.studioBundle!==false && cable.from.face===cable.to.face;
          },
          appearance:id=>{
            const cable=cableById.get(id);
            return cable ? cableAppearance(geometry,cable,deviceById) : undefined;
          },
        });
        const selection = useSelectionStore.getState();
        if (selection.selectedType === 'cable' || selection.selectedType === 'port') this.syncSelection(selection.selectedType, selection.selectedId);
        this.portInteraction.rebuildCableIndex(packed);
        const id=this.pulseId;
        this.pulseId=undefined;
        this.pulse?.();
        this.pulse=undefined;
        if(id && !this.hiddenMedia.has(cableById.get(id)?.category??'') && this.light && this._cableViewMode!=='hidden' && (!this.isolation || this.isolation.has(id))) {
          this.pulse=runPulse(packed,id,this.light,()=>this.markDirty());
        }
        if (!this._options.readOnly) engineBridge.setRouteLookup(id=>this.sceneGraph?.cableBatchRenderer.routedLength(id),rackId=>{
          const rack=geometry.racksById.get(rackId);
          const sides={left:[] as string[],right:[] as string[]};
          if(!rack)return sides;
          packed.cableIds.forEach((id,i)=>{
            const c=cableById.get(id);
            if(!c || c.routingStyle!=='structured' || (c.from.rackId!==rackId && c.to.rackId!==rackId))return;
            const off=packed.vertexOffsets[i]!*2,stop=off+packed.vertexCounts[i]!*2;
            for(let j=off+2;j<stop;j+=2){
              const x=packed.vertices[j]!;
              if(Math.abs(x-packed.vertices[j-2]!)>.1 || Math.abs(packed.vertices[j+1]!-packed.vertices[j-1]!)<1)continue;
              if(Math.abs(x-rack.leftDuctX)<=26){sides.left.push(id);break;}
              if(Math.abs(x-rack.rightDuctX)<=26){sides.right.push(id);break;}
            }
          });
          return sides;
        },id=>this.sceneGraph?.cableBatchRenderer.routeMetrics(id),c=>{
          if(c.routingStyle!=='structured'||!this.sceneGraph?.cableBatchRenderer.routeMetrics(c.id))return [];
          const manual=c.extensions?.studioOrganizer;
          const guide=typeof manual==='string'?geometry.devicesById.get(manual):undefined;
          if(guide?.category==='organizer'&&guide.uHeight<=2&&guide.face===geometry.activeFace&&
            guide.rackId===c.from.rackId&&guide.rackId===c.to.rackId)return [guide.instanceId];
          const index=getOrganizerIndex(geometry).byDeviceId;
          return [c.from,c.to].flatMap(ep=>{
            const g=index.get(ep.deviceInstanceId);
            return g?[g.instanceId]:[];
          });
        });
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

  private drawSelection(): void {
    const zoom = this.camera?.zoom || 1;
    this.outlineZoom = zoom;
    this.portOutline?.clear();
    const selection = useSelectionStore.getState();
    const ep = selection.selectedPort;
    const geometry = this.portInteraction?.getWorldGeometry();
    const next = new Set<DeviceContainer>();
    if (selection.selectedType==='device' && selection.selectedId) {
      for (const id of selection.group ?? [selection.selectedId]) {
        const device = geometry?.devicesById.get(id);
        const node = device && this.sceneGraph?.rackContainers.get(device.rackId)?.deviceMap.get(id);
        if (node) {
          node.setSelected(true,zoom);
          next.add(node);
        }
      }
    }
    for (const old of this.outlined) if (!old.destroyed && !next.has(old)) old.setSelected(false);
    this.outlined = next;
    if (!ep || this.studioMode === 'analysis') return;
    const p = geometry?.portsByKey.get(makePortKey(ep.deviceInstanceId,ep.portId));
    if (!p || p.face !== ep.face) return;
    const w = Math.max(10.4,12/zoom), h = Math.max(8.6,10/zoom);
    this.portOutline?.roundRect(p.x-w/2,p.y-h/2,w,h,1.3)
      .fill({color:0x00d9ff,alpha:.16})
      .stroke({color:0x001622,width:4.5/zoom})
      .roundRect(p.x-w/2,p.y-h/2,w,h,1.3)
      .stroke({color:this.portInteraction?.getPendingConnection() ? 0x438aff : 0x00e2ff,width:2.3/zoom});
  }

  private syncSelection(type: SelectionType, id: string | null): void {
    if (!this.sceneGraph) return;
    const ep = useSelectionStore.getState().selectedPort;
    const pending = this.portInteraction?.getPendingConnection();
    if (pending && (!ep || ep.deviceInstanceId !== pending.deviceInstanceId || ep.portId !== pending.portId)) {
      this.portInteraction?.cancelPending();
    }
    this.drawSelection();
    const selectedCableId = type === 'cable' ? id : null;
    const project = engineBridge.getProjectState().project;
    const circuit = selectedCableId && useSelectionStore.getState().group || (selectedCableId
      ? traceCircuitFromCable(project, selectedCableId, key => catalogRegistry.get(key)).cableIds
      : ep && this.studioMode !== 'analysis' ? traceCircuitFromPort(project,ep,key => catalogRegistry.get(key)).cableIds : []);
    // The cable overlay needs an anchor even when the inspector owns a port selection.
    const anchor = selectedCableId ?? circuit[0] ?? null;
    this.sceneGraph.cableBatchRenderer.setCircuit(circuit);
    this.portInteraction?.setSelectedCableId(anchor);
    this.sceneGraph.setCableHighlight(this.portInteraction?.getHoveredCableId() ?? null, anchor);
    this.markDirty();
  }

  public updatePowerMap(): void {
    if (!this.sceneGraph) return;
    for (const rack of this.sceneGraph.rackContainers.values()) {
      for (const device of rack.deviceMap.values()) device.showPower(this.studioMode === 'analysis',useSelectionStore.getState().analysisLayer);
    }
  }

  public setStudioMode(mode: 'layout' | 'cabling' | 'analysis'): void {
    if (!this.sceneGraph) return;
    if (mode !== this.studioMode) {
      if (useSelectionStore.getState().group) useSelectionStore.getState().clearSelection();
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
    const {selectedType, selectedId, group} = useSelectionStore.getState();
    if (group && selectedType==='device' && this.camera && this.sceneGraph) {
      const bounds={minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};
      for (const node of this.outlined) {
        const rack=this.sceneGraph.rackContainers.get(node.instance.rackId);
        if (!rack) continue;
        const x=rack.x+node.x,y=rack.y+node.y;
        bounds.minX=Math.min(bounds.minX,x);
        bounds.minY=Math.min(bounds.minY,y);
        bounds.maxX=Math.max(bounds.maxX,x+node.widthPx);
        bounds.maxY=Math.max(bounds.maxY,y+node.heightPx);
      }
      if (Number.isFinite(bounds.minX)) return this.camera.fitBounds(bounds,68);
    }
    const ep = useSelectionStore.getState().selectedPort;
    const point = ep && this.portInteraction?.getWorldGeometry()?.portsByKey.get(makePortKey(ep.deviceInstanceId,ep.portId));
    if (point && this.camera) {
      this.camera.fitToBounds(point.x-110,point.y-65,220,130,48);
      this.markDirty();
      return;
    }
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
      .filter(d => d.visible && (d.instance.face === this.sceneGraph?.activeFace ? d.catalogItem.ports : d.catalogItem.rearPorts)?.length)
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
    this.fade?.();
    this.pulse?.();
    this._destroyed = true;
    this._cableSyncEpoch++;
    this.status = 'destroyed';

    if (!this._options.readOnly) engineBridge.setRouteLookup(undefined);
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

    if (!this._options.readOnly) this.portInteraction?.clearHover();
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
