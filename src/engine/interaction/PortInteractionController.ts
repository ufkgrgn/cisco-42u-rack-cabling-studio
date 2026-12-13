// ============================================================================
// PortInteractionController: O(log N) R-Tree Port & Cable Picking Pipeline
// Connects WorldGeometryIndex + SpatialRTree + PackedCableGeometry +
// Phase 1 validatePortConnection + AddCableCommand + EngineBridge.
// ZERO DOM or PixiJS dependencies — 100% unit-testable headless.
// ============================================================================

import {cableNumbering} from '../../core/domain/cableLabels';
import {
  buildWorldGeometryIndex,
  computeRackWorldRect,
  makePortKey,
  type CatalogResolver,
  type PortLayoutCache,
  type PortWorldPosition,
  type WorldGeometryIndex,
} from '../spatial/worldGeometry';
import {
  SpatialRTree,
  hitTestPackedCables,
  type SpatialEntry,
} from '../spatial/rtree';
import type { PackedCableGeometry } from '../cabling/types';
import {
  findCatalogPort,
  getEndpointPortKey,
  normalizeCatalogResolver,
  validatePortConnection,
  type PortEndpointContext,
} from '../../core/domain/networkRules';
import { AddCableCommand } from '../../core/history/commands/AddCableCommand';
import { EngineBridge, engineBridge } from '../bridge/EngineBridge';
import { getProjectIndexes } from '../../core/state/projectStore';
import { useSelectionStore } from '../../core/state/selectionStore';
import type {
  CableCategory,
  CableEndpoint,
  CableRoutingStyle,
  CableRun,
  DeviceInstance,
  PortDefinition,
  RackModel,
} from '../../core/types';

export interface PortInteractionCallbacks {
  onCableHighlightChange?: (hoveredCableId: string | null, selectedCableId: string | null) => void;
  onDirty?: () => void;
}

export interface PortInteractionControllerOptions {
  bridge?: EngineBridge;
  callbacks?: PortInteractionCallbacks;
  /** Screen-space hit tolerance in px for cable picking (zoom-compensated). Default: 8 */
  cableHitToleranceScreenPx?: number;
  /** Screen-space padding in px around port hit boxes (zoom-compensated). Default: 3 */
  portHitPaddingScreenPx?: number;
  /** Default routing style for interactively created cables. Default: 'structured' */
  defaultRoutingStyle?: CableRoutingStyle;
  /** Strict mode for validatePortConnection. Default: true */
  strictValidation?: boolean;
}

export interface PointerMoveResult {
  hoveredPort: CableEndpoint | null;
  hoveredCableId: string | null;
}

export interface PointerDownResult {
  action: 'port-select' | 'pending' | 'connected' | 'validation-error' | 'cable-select' | 'cleared' | 'none';
  endpoint?: CableEndpoint;
  cableId?: string;
  errorReason?: string;
  errorCode?: string;
}

function defaultColorForCategory(category: CableCategory): string {
  switch (category) {
    case 'fiber':
      return '#facc15';
    case 'dac':
      return '#06b6d4';
    case 'power':
      return '#1f2937';
    case 'copper':
    default:
      return '#2563eb';
  }
}


interface RackPortIndex {
  readonly rack: RackModel;
  readonly x: number;
  readonly geometry: WorldGeometryIndex;
  readonly tree: SpatialRTree<PortWorldPosition>;
}

export class PortInteractionController {
  private readonly _bridge: EngineBridge;
  private readonly _callbacks: PortInteractionCallbacks;
  private readonly _cableHitToleranceScreenPx: number;
  private readonly _portHitPaddingScreenPx: number;
  private readonly _defaultRoutingStyle: CableRoutingStyle;
  private readonly _strictValidation: boolean;

  private readonly _portTreesByRack = new Map<string, RackPortIndex>();
  private readonly _portRackTree = new SpatialRTree<SpatialRTree<PortWorldPosition>>(8);
  private readonly _cableTree = new SpatialRTree<number>(16);
  private readonly _devicesByInstanceId = new Map<string, DeviceInstance>();

  private _worldGeometry: WorldGeometryIndex | null = null;
  private _packedCables: PackedCableGeometry | null = null;
  private _catalog: CatalogResolver | null = null;

  private _hoveredPortKey: string | null = null;
  private _hoveredEndpoint: CableEndpoint | null = null;
  private _hoveredCableId: string | null = null;
  private _selectedCableId: string | null = null;
  private _pendingConnection: CableEndpoint | null = null;


  public beginConnection(clickedEndpoint: CableEndpoint, connect = true): PointerDownResult {
    if (this._disposed) return {action:'none'};
    this.cancelPending();
    const selection = useSelectionStore.getState();
    selection.selectPort(clickedEndpoint);
    const project = this._bridge.getProjectState().project;
    const key = getEndpointPortKey(clickedEndpoint);
    const occupied = getProjectIndexes(project).cablesByDeviceId.get(clickedEndpoint.deviceInstanceId)?.some(c =>
      getEndpointPortKey(c.from) === key || getEndpointPortKey(c.to) === key);
    if (!connect || occupied) return { action:'port-select', endpoint:clickedEndpoint };
    this._pendingConnection = clickedEndpoint;
    useSelectionStore.getState().startConnection(clickedEndpoint);
    this._bridge.emit('cabling:pending', { from: clickedEndpoint });
    this._callbacks.onDirty?.();
    return { action: 'pending', endpoint: clickedEndpoint };
  }
  private _disposed = false;

  constructor(options: PortInteractionControllerOptions = {}) {
    this._bridge = options.bridge ?? engineBridge;
    this._callbacks = options.callbacks ?? {};
    this._cableHitToleranceScreenPx = options.cableHitToleranceScreenPx ?? 8;
    this._portHitPaddingScreenPx = options.portHitPaddingScreenPx ?? 3;
    this._defaultRoutingStyle = options.defaultRoutingStyle ?? 'structured';
    this._strictValidation = options.strictValidation ?? true;
  }

  /**
   * Updates the active world's port index. Unchanged racks keep their own R-trees
   * and world coordinates when another rack's devices move.
   */
  public rebuildPortIndex(
    racks: readonly RackModel[],
    catalog: CatalogResolver,
    activeFace: 'front' | 'rear' = 'front',
    catalogChanged = false
  ): WorldGeometryIndex {
    const previous = this._worldGeometry;
    if (activeFace !== previous?.activeFace || catalog !== this._catalog || catalogChanged) {
      this._portTreesByRack.clear();
      this._devicesByInstanceId.clear();
      this._worldGeometry = {
        activeFace,
        racksById: new Map(),
        devicesById: new Map(),
        portsByKey: new Map(),
        rackOrder: [],
      };
    }
    this._catalog = catalog;
    const geometry = this._worldGeometry!;
    const layouts = racks.map((rack, index) => ({ rack, index, rect: computeRackWorldRect(rack, index) }));
    const current = new Map(layouts.map((layout) => [layout.rack.id, layout]));
    // Remove all stale rack data before inserting it at new positions. A device
    // may move into a rack that is processed before its previous rack.
    for (const [id, cached] of this._portTreesByRack) {
      const next = current.get(id);
      if (next && next.rack === cached.rack && next.rect.x === cached.x) continue;
      this._portTreesByRack.delete(id);
      geometry.racksById.delete(id);
      for (const instanceId of cached.geometry.devicesById.keys()) {
        geometry.devicesById.delete(instanceId);
        this._devicesByInstanceId.delete(instanceId);
      }
      for (const key of cached.geometry.portsByKey.keys()) geometry.portsByKey.delete(key);
    }

    const rackEntries: SpatialEntry<SpatialRTree<PortWorldPosition>>[] = [];
    const layoutsByDevice: PortLayoutCache = new WeakMap();
    let rowStart=0;
    for (const { rack, index, rect } of layouts) {
      let cached = this._portTreesByRack.get(rack.id);
      if (!cached) {
        const local = buildWorldGeometryIndex([rack], catalog, activeFace, index, layoutsByDevice);
        const entries: SpatialEntry<PortWorldPosition>[] = [];
        for (const [key, port] of local.portsByKey) {
          const halfW = port.width / 2;
          const halfH = port.height / 2;
          entries.push({
            minX: port.x - halfW, minY: port.y - halfH,
            maxX: port.x + halfW, maxY: port.y + halfH,
            item: port,
          });
          geometry.portsByKey.set(key, port);
        }
        const tree = new SpatialRTree<PortWorldPosition>(16);
        tree.load(entries);
        cached = { rack, x: rect.x, geometry: local, tree };
        this._portTreesByRack.set(rack.id, cached);
        for (const [key, device] of local.devicesById) geometry.devicesById.set(key, device);
        for (const device of rack.devices) this._devicesByInstanceId.set(device.instanceId, device);
      }
      // Local trees are cached independently. Rebase physical centres even when
      // only the width or ordering of an earlier rack changed.
      const cabinet=cached.geometry.racksById.get(rack.id)!.cabinet!;
      geometry.racksById.set(rack.id,{...rect,cabinet:{...cabinet,rowCenter:rowStart+cabinet.width/2}});
      rowStart+=cabinet.width;
      if (cached.tree.size) {
        rackEntries.push({
          minX: rect.x, minY: rect.y, maxX: rect.x + rect.width, maxY: rect.y + rect.height,
          item: cached.tree,
        });
      }
    }
    this._portRackTree.load(rackEntries);
    this._worldGeometry = { ...geometry, rackOrder: racks.map((rack) => rack.id) };
    return this._worldGeometry;
  }

  /**
   * STR bulk-loads all routed cable world-space AABBs into the cable R-Tree
   * for O(log N) exact polyline picking via `hitTestPackedCables`.
   */
  public rebuildCableIndex(packed: PackedCableGeometry | null): void {
    this._packedCables = packed;

    if (!packed || packed.cableIds.length === 0) {
      this._cableTree.clear();
      if (this._hoveredCableId !== null) {
        this._hoveredCableId = null;
        this._bridge.emit('cable:hover', { cableId: null });
        this._callbacks.onCableHighlightChange?.(null, this._selectedCableId);
        this._callbacks.onDirty?.();
      }
      return;
    }

    const cableCount = Math.min(
      packed.cableIds.length,
      packed.vertexOffsets.length,
      packed.vertexCounts.length,
      Math.floor(packed.bounds.length / 4)
    );

    const entries: SpatialEntry<number>[] = [];
    for (let i = 0; i < cableCount; i++) {
      const vCount = packed.vertexCounts[i] ?? 0;
      if (vCount < 2) continue;

      const bIdx = i * 4;
      const minX = packed.bounds[bIdx]!;
      const minY = packed.bounds[bIdx + 1]!;
      const maxX = packed.bounds[bIdx + 2]!;
      const maxY = packed.bounds[bIdx + 3]!;
      if (
        !Number.isFinite(minX) ||
        !Number.isFinite(minY) ||
        !Number.isFinite(maxX) ||
        !Number.isFinite(maxY)
      ) {
        continue;
      }

      entries.push({ minX, minY, maxX, maxY, item: i });
    }

    this._cableTree.load(entries);

    if (this._hoveredCableId !== null && !packed.cableIds.includes(this._hoveredCableId)) {
      this._hoveredCableId = null;
      this._bridge.emit('cable:hover', { cableId: null });
      this._callbacks.onCableHighlightChange?.(null, this._selectedCableId);
      this._callbacks.onDirty?.();
    }
  }

  /**
   * Synchronizes external selection changes (e.g. from store) so highlight
   * overlays always preserve both hovered and selected cable states.
   */
  public setSelectedCableId(cableId: string | null): void {
    if (this._selectedCableId === cableId) return;
    this._selectedCableId = cableId;
    this._callbacks.onCableHighlightChange?.(this._hoveredCableId, this._selectedCableId);
  }

  /**
   * Handles pointer motion in world space.
   * Priority: Port R-Tree > Cable R-Tree.
   * Emits hover events strictly on target transition (zero duplicate spam).
   */
  public handlePointerMove(worldX: number, worldY: number, zoom: number, pickPorts = true): PointerMoveResult {
    if (this._disposed || !Number.isFinite(worldX) || !Number.isFinite(worldY)) {
      return {
        hoveredPort: this._hoveredEndpoint,
        hoveredCableId: this._hoveredCableId,
      };
    }

    // 1. Port hit-test takes priority over cables
    const hitPort = pickPorts ? this._hitTestPort(worldX, worldY, zoom) : null;
    if (hitPort) {
      const endpoint: CableEndpoint = {
        rackId: hitPort.rackId,
        deviceInstanceId: hitPort.instanceId,
        portId: hitPort.portId,
        face: hitPort.face,
      };
      const key = getEndpointPortKey(endpoint);

      // Clear cable hover if a cable was previously hovered
      if (this._hoveredCableId !== null) {
        this._hoveredCableId = null;
        this._bridge.emit('cable:hover', { cableId: null });
        this._callbacks.onCableHighlightChange?.(null, this._selectedCableId);
        this._callbacks.onDirty?.();
      }

      if (key !== this._hoveredPortKey) {
        this._hoveredPortKey = key;
        this._hoveredEndpoint = endpoint;
        useSelectionStore.getState().setHoveredPort(endpoint);
        this._bridge.emit('port:hover', { endpoint });
      }

      return {
        hoveredPort: this._hoveredEndpoint,
        hoveredCableId: null,
      };
    }

    // 2. Clear port hover if leaving a port
    if (this._hoveredPortKey !== null) {
      this._hoveredPortKey = null;
      this._hoveredEndpoint = null;
      useSelectionStore.getState().setHoveredPort(null);
      this._bridge.emit('port:hover', { endpoint: null });
    }

    // 3. Cable polyline hit-test via R-Tree + exact segment distance
    const hitCableId = this._hitTestCable(worldX, worldY, zoom);
    if (hitCableId !== this._hoveredCableId) {
      this._hoveredCableId = hitCableId;
      this._bridge.emit('cable:hover', { cableId: hitCableId });
      this._callbacks.onCableHighlightChange?.(hitCableId, this._selectedCableId);
      this._callbacks.onDirty?.();
    }

    return {
      hoveredPort: null,
      hoveredCableId: this._hoveredCableId,
    };
  }

  /**
   * Handles primary pointer click in world space:
   * - Port hit -> starts or completes a validated 2-click cable run (`AddCableCommand`).
   * - Cable hit -> selects cable in `useSelectionStore` and emits `'cable:select'`.
   * - Empty space -> clears active `pendingConnection` if present.
   */
  public visibleCables?: ReadonlySet<string>;
  public cablesHidden = false;

  public connectedColor(ep: CableEndpoint) {
    const key = getEndpointPortKey(ep);
    return getProjectIndexes(this._bridge.getProjectState().project).cablesByDeviceId.get(ep.deviceInstanceId)
      ?.find(c=>getEndpointPortKey(c.from) === key || getEndpointPortKey(c.to) === key)?.color;
  }

  public previewTarget(to: CableEndpoint) {
    const from = this._pendingConnection;
    if (!from || getEndpointPortKey(from) === getEndpointPortKey(to)) return;
    const index = getProjectIndexes(this._bridge.getProjectState().project).cablesByDeviceId;
    const existingCables = [...new Set([...(index.get(from.deviceInstanceId) ?? []), ...(index.get(to.deviceInstanceId) ?? [])])];
    return validatePortConnection({from:this._buildEndpointContext(from), to:this._buildEndpointContext(to), existingCables},
      {strictMode:this._strictValidation});
  }

  public hasPortAt(worldX: number, worldY: number, zoom: number): boolean {
    return this._hitTestPort(worldX, worldY, zoom) !== null;
  }

  public handlePointerDown(worldX: number, worldY: number, zoom: number, pickPorts = true, connect = true): PointerDownResult {
    if (this._disposed || !Number.isFinite(worldX) || !Number.isFinite(worldY)) {
      return { action: 'none' };
    }

    // 1. Port picking takes priority
    const hitPort = pickPorts ? this._hitTestPort(worldX, worldY, zoom) : null;
    if (hitPort) {
      const clickedEndpoint: CableEndpoint = {
        rackId: hitPort.rackId,
        deviceInstanceId: hitPort.instanceId,
        portId: hitPort.portId,
        face: hitPort.face,
      };

      this._bridge.emit('port:click', { endpoint: clickedEndpoint });

      // First click: begin pending connection
      if (!this._pendingConnection) {
        return this.beginConnection(clickedEndpoint, connect);
      }

      if (getEndpointPortKey(this._pendingConnection) === getEndpointPortKey(clickedEndpoint)) {
        return { action:'pending', endpoint:clickedEndpoint };
      }

      // Second click: validate and dispatch AddCableCommand
      const fromEndpoint = this._pendingConnection;
      const fromCtx = this._buildEndpointContext(fromEndpoint);
      const toCtx = this._buildEndpointContext(clickedEndpoint);
      const existingCables = this._bridge.getProjectState().project?.cables ?? [];

      const validation = validatePortConnection(
        {
          from: fromCtx,
          to: toCtx,
          existingCables,
        },
        { strictMode: this._strictValidation }
      );

      if (!validation.valid) {
        const primaryError = validation.errors[0];
        const reason = primaryError?.message ?? 'Incompatible port connection';
        const code = primaryError?.code;

        this._bridge.emit('cabling:validation-error', {
          reason,
          code,
          from: fromEndpoint,
          to: clickedEndpoint,
        });
        this.cancelPending();

        return {
          action: 'validation-error',
          endpoint: clickedEndpoint,
          errorReason: reason,
          errorCode: code,
        };
      }

      const category = validation.recommendedCategory;
      const color = validation.recommendedColor ?? defaultColorForCategory(category);
      const ids = getProjectIndexes(this._bridge.getProjectState().project).cableById;
      const cableId = cableNumbering(ids)();
      const newCable: CableRun = {
        id: cableId,
        from: { ...fromEndpoint },
        to: { ...clickedEndpoint },
        color,
        category,
        routingStyle: this._defaultRoutingStyle,
      };

      const cmdResult = this._bridge.dispatchCommand(new AddCableCommand(newCable));
      if (!cmdResult.success) {
        const reason = cmdResult.error ?? 'Failed to create cable connection';
        this._bridge.emit('cabling:validation-error', {
          reason,
          from: fromEndpoint,
          to: clickedEndpoint,
        });
        this.cancelPending();

        return {
          action: 'validation-error',
          endpoint: clickedEndpoint,
          errorReason: reason,
        };
      }

      this._bridge.emit('cabling:created',{cableId});
      // Connection succeeded — clear pending state cleanly
      this.cancelPending();
      useSelectionStore.getState().select('cable', cableId);
      this._selectedCableId = cableId;
      this._callbacks.onCableHighlightChange?.(this._hoveredCableId, cableId);
      this._callbacks.onDirty?.();

      return {
        action: 'connected',
        endpoint: clickedEndpoint,
        cableId,
      };
    }

    // 2. Cable hit-testing
    const hitCableId = this._hitTestCable(worldX, worldY, zoom);
    if (hitCableId) {
      this.cancelPending();
      this._selectedCableId = hitCableId;
      useSelectionStore.getState().select('cable', hitCableId);
      this._bridge.emit('cable:select', { cableId: hitCableId });
      this._callbacks.onCableHighlightChange?.(this._hoveredCableId, hitCableId);
      this._callbacks.onDirty?.();
      return { action: 'cable-select', cableId: hitCableId };
    }

    // 3. Empty space click clears any active pending connection
    if (this._pendingConnection !== null) {
      this.cancelPending();
      useSelectionStore.getState().clearSelection();
      return { action: 'cleared' };
    }

    return { action: 'none' };
  }

  public clearHover(): void {
    if (this._hoveredPortKey !== null) {
      this._hoveredEndpoint = null;
      this._hoveredPortKey = null;
      useSelectionStore.getState().setHoveredPort(null);
      this._bridge.emit('port:hover', { endpoint: null });
    }
    if (this._hoveredCableId !== null) {
      this._hoveredCableId = null;
      this._bridge.emit('cable:hover', { cableId: null });
      this._callbacks.onCableHighlightChange?.(null, this._selectedCableId);
      this._callbacks.onDirty?.();
    }
  }

  public cancelPending(): void {
    if (this._pendingConnection === null) return;
    this._pendingConnection = null;
    useSelectionStore.getState().cancelConnection();
    this._bridge.emit('cabling:pending', { from: null });
    this._callbacks.onDirty?.();
  }

  public getPendingConnection(): CableEndpoint | null {
    return this._pendingConnection ? { ...this._pendingConnection } : null;
  }

  public getWorldGeometry(): WorldGeometryIndex | null {
    return this._worldGeometry;
  }

  public getHoveredCableId(): string | null {
    return this._hoveredCableId;
  }

  public getHoveredPort(): CableEndpoint | null {
    return this._hoveredEndpoint ? { ...this._hoveredEndpoint } : null;
  }

  public getIndexedPortCount(): number {
    return this._worldGeometry?.portsByKey.size ?? 0;
  }

  public getIndexedCableCount(): number {
    return this._cableTree.size;
  }

  public dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._portRackTree.clear();
    this._portTreesByRack.clear();
    this._cableTree.clear();
    this._devicesByInstanceId.clear();
    this._worldGeometry = null;
    this._packedCables = null;
    this._catalog = null;
    this._hoveredPortKey = null;
    this._hoveredEndpoint = null;
    this._hoveredCableId = null;
    this._selectedCableId = null;
    if (this._pendingConnection) useSelectionStore.getState().cancelConnection();
    this._pendingConnection = null;
  }

  private _hitTestPort(worldX: number, worldY: number, zoom: number): PortWorldPosition | null {
    if (this._portRackTree.size === 0) return null;
    const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const pad = Math.min(12, Math.max(1, (this._pendingConnection ? 10 : this._portHitPaddingScreenPx) / safeZoom));

    const racks = this._portRackTree.queryPoint(worldX, worldY, pad);
    const candidates = racks.flatMap((tree) => tree.queryPoint(worldX, worldY, pad));
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0] ?? null;

    let bestPort: PortWorldPosition | null = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      const dx = worldX - candidate.x;
      const dy = worldY - candidate.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestPort = candidate;
      }
    }
    return bestPort;
  }

  private _hitTestCable(worldX: number, worldY: number, zoom: number): string | null {
    if (this.cablesHidden) return null;
    const packed = this._packedCables;
    if (!packed || this._cableTree.size === 0) return null;

    const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const toleranceWorldPx = Math.min(24, Math.max(3, this._cableHitToleranceScreenPx / safeZoom));

    const hit = hitTestPackedCables(
      this._cableTree,
      packed.vertices,
      packed.vertexOffsets,
      packed.vertexCounts,
      worldX,
      worldY,
      toleranceWorldPx,
      this.visibleCables ? i => this.visibleCables!.has(packed.cableIds[i]!) : undefined
    );

    if (!hit) return null;
    return packed.cableIds[hit.cableIndex] ?? null;
  }

  private _buildEndpointContext(endpoint: CableEndpoint): PortEndpointContext {
    const project = this._bridge.getProjectState().project;
    let device = this._devicesByInstanceId.get(endpoint.deviceInstanceId);
    if (!device && project?.racks) {
      for (const rack of project.racks) {
        const found = rack.devices.find((d) => d.instanceId === endpoint.deviceInstanceId);
        if (found) {
          device = found;
          break;
        }
      }
    }

    const resolveCatalog = normalizeCatalogResolver(
      this._catalog ?? undefined,
      project?.customCatalog
    );
    const catalogItem = device ? resolveCatalog(device.catalogId) : undefined;
    const catalogMatch = findCatalogPort(catalogItem, endpoint.portId, endpoint.face);

    let port: PortDefinition;
    if (catalogMatch) {
      port = catalogMatch.port;
    } else {
      const worldPort = this._worldGeometry?.portsByKey.get(
        makePortKey(endpoint.deviceInstanceId, endpoint.portId)
      );
      port = {
        id: endpoint.portId,
        name: worldPort?.name ?? endpoint.portId,
        type: worldPort?.type ?? 'rj45',
        facing: endpoint.face,
      };
    }

    return {
      endpoint,
      port,
      device,
      catalogItem,
    };
  }
}
