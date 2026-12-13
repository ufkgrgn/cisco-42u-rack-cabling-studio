import {physicalProfile} from '../../core/catalog/physicalProfiles';
import {chassis} from '../../core/domain/hardware';
import type {RackModel as StoredRack} from '../../core/persistence/schemas';
import { organizerKind } from './organizerGeometry';
// ============================================================================
// Parametric World Geometry Engine (100% Pure Headless TypeScript)
//
// Canonical EIA-310-D pixel layout constants and deterministic world-space
// coordinate builders for racks, devices, and faceplate ports.
// ZERO DOM or PixiJS imports — safe for Node, Web Workers, Vitest, and WebGL.
// ============================================================================

import { assignParametricPortCoords } from '../../core/catalog/faceplateLayout';
import type {
  CableEndpoint,
  DeviceCatalogItem,
  DeviceInstance,
  PortDefinition,
  PortType,
  RackModel,
  WorldCoordinate,
} from '../../core/types';

// ---------------------------------------------------------------------------
// 1. Canonical EIA-310-D Pixel Layout Constants
//    Matches RackContainer & DeviceContainer 1:1.
// ---------------------------------------------------------------------------

/** Total outer width of a 19-inch cabinet including left/right cable channels (53 + 24 + 480 + 24 + 53). */
export const RACK_WIDTH_PX = 634;

/** Horizontal gap between adjacent cabinets in world space. */
export const RACK_GAP_PX = 120;

/** Center-to-center / origin-to-origin horizontal stride between adjacent cabinets (634 + 120). */
export const RACK_STRIDE_PX = 754;

/** Top header height of a cabinet frame. */
export const RACK_HEADER_PX = 32;

/** Bottom plinth / footer height of a cabinet frame. */
export const RACK_FOOTER_PX = 32;

/** Vertical height of one EIA rack unit (1U = 44.45 mm). */
export const U_HEIGHT_PX = 32;

/** Horizontal offset from rack left edge to mounted device left ear (left cable duct width). */
export const DEVICE_X_OFFSET_PX = 53;

/** Full mounted device width including both 24px rack-mount ears (24 + 480 + 24). */
export const DEVICE_WIDTH_PX = 528;

/** Width of a single EIA-310-D mounting ear. */
export const EAR_WIDTH_PX = 24;

/** Inner usable chassis faceplate width (19-inch nominal, between mounting ears). */
export const CHASSIS_WIDTH_PX = 480;

/** Horizontal offset from rack left edge to the centerline of the left vertical cable duct. */
export const LEFT_DUCT_X_OFFSET = 26;

/** Horizontal offset from rack left edge to the centerline of the right vertical cable duct. */
export const RIGHT_DUCT_X_OFFSET = 608;

/** Vertical offset above rack top (`y = 0`) for the overhead inter-rack ladder tray. */
export const TOP_TRAY_Y_OFFSET_PX = -48;

// ---------------------------------------------------------------------------
// 2. World Geometry Types
// ---------------------------------------------------------------------------

export interface RackWorldRect {
  readonly cabinet?:import('../cabling/measureRoute').Cabinet;
  readonly rackId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly totalU: number;
  readonly leftDuctX: number;
  readonly rightDuctX: number;
  readonly topTrayY: number;
}

export interface DeviceWorldRect {
  readonly bodyMm?:number;
  readonly depthMm?:number;
  readonly instanceId: string;
  readonly rackId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly chassisX: number;
  readonly chassisWidth: number;
  readonly startU: number;
  readonly uHeight: number;
  readonly face: 'front' | 'rear';
  /** Catalog category resolved during geometry build (undefined for unknown catalog IDs). */
  readonly category?: DeviceCatalogItem['category'];
  /**
   * Organizer routing style: 'side' for D-ring units (cable must reach the rack
   * side channel), 'direct' for brush / metal-ring / duct organizers.
   */
  readonly organizerMode?: 'side' | 'direct';
}

export interface PortWorldPosition {
  readonly portId: string;
  readonly name: string;
  readonly type: PortType;
  readonly instanceId: string;
  readonly rackId: string;
  readonly face: 'front' | 'rear';
  /** World X center coordinate of the port connector. */
  readonly x: number;
  /** World Y center coordinate of the port connector. */
  readonly y: number;
  /** Connector hit-box width in world pixels. */
  readonly width: number;
  /** Connector hit-box height in world pixels. */
  readonly height: number;
}

export type CatalogResolver =
  | ((catalogId: string) => DeviceCatalogItem | undefined)
  | ReadonlyMap<string, DeviceCatalogItem>
  | Readonly<Record<string, DeviceCatalogItem>>;

export interface WorldGeometryIndex {
  readonly activeFace: 'front' | 'rear';
  readonly racksById: Map<string, RackWorldRect>;
  readonly devicesById: Map<string, DeviceWorldRect>;
  readonly portsByKey: Map<string, PortWorldPosition>;
  readonly rackOrder: readonly string[];
}

export type PortLayoutCache = WeakMap<DeviceCatalogItem, Map<string, PortDefinition[]>>;

export interface ResolveEndpointOptions {
  /**
   * When true, returns null if the exact port is not in `portsByKey` instead of
   * falling back to the parent device's chassis center. Default: false.
   */
  readonly strictPort?: boolean;
}

// ---------------------------------------------------------------------------
// 3. Key & Dimension Helpers
// ---------------------------------------------------------------------------

/** Canonical O(1) lookup key for `WorldGeometryIndex.portsByKey`. */
export function makePortKey(instanceId: string, portId: string): string {
  return `${instanceId}::${portId}`;
}

function getPortPixelDimensions(type: PortType): { width: number; height: number } {
  switch (type) {
    case 'rj45':
      return { width: 10, height: 10 };
    case 'sfp':
    case 'sfp+':
    case 'sfp28':
    case 'dac':
      return { width: 10, height: 12 };
    case 'qsfp+':
    case 'qsfp28':
      return { width: 14, height: 12 };
    case 'c13':
    case 'c14':
      return { width: 12, height: 10 };
    case 'c19':
    case 'c20':
      return { width: 14, height: 12 };
    case 'lc':
    case 'sc':
    case 'mpo':
    case 'terminal':
      return { width: 10, height: 10 };
  }
}

function resolveCatalogItem(
  resolver: CatalogResolver,
  catalogId: string
): DeviceCatalogItem | undefined {
  if (typeof resolver === 'function') {
    return resolver(catalogId);
  }
  if (resolver instanceof Map) {
    return resolver.get(catalogId);
  }
  return (resolver as Readonly<Record<string, DeviceCatalogItem>>)[catalogId];
}

/** D-ring organizers force a side-channel detour; other organizer types route directly. */
function resolveOrganizerMode(item: DeviceCatalogItem): 'side' | 'direct' | undefined {
  if (item.category !== 'organizer') return undefined;
  return organizerKind(item) === 'dring' ? 'side' : 'direct';
}

export function selectVisiblePorts(
  device: DeviceInstance,
  catalogItem: DeviceCatalogItem | undefined | null,
  activeFace: 'front' | 'rear'
): { ports: readonly PortDefinition[]; defaultFacing: 'front' | 'rear' } {
  if (!catalogItem) {
    return { ports: [], defaultFacing: activeFace };
  }

  const deviceFace = device.face ?? 'front';

  if (activeFace === 'rear') {
    if (deviceFace === 'front') {
      return {
        ports: catalogItem.rearPorts ?? [],
        defaultFacing: 'rear',
      };
    }
    return {
      ports: catalogItem.ports ?? [],
      defaultFacing: 'front',
    };
  }

  // activeFace === 'front'
  if (deviceFace === 'rear') {
    return {
      ports: [],
      defaultFacing: 'front',
    };
  }

  return {
    ports: catalogItem.ports ?? [],
    defaultFacing: 'front',
  };
}

// ---------------------------------------------------------------------------
// 4. Parametric World Geometry Builders
// ---------------------------------------------------------------------------

/**
 * Computes the canonical world-space bounding rectangle and cable pathway
 * anchors for a single EIA-310-D rack cabinet.
 *
 * Matches `SceneGraph.syncRacks` & `RackContainer` positioning 1:1.
 */
export function computeRackWorldRect(rack: RackModel, index: number): RackWorldRect {
  const totalU = Math.max(1, Math.round(rack.totalU || 42));
  const x =
    typeof rack.positionX === 'number' && Number.isFinite(rack.positionX) && rack.positionX !== 0
      ? rack.positionX
      : index * RACK_STRIDE_PX;
  const y = 0;
  const height = totalU * U_HEIGHT_PX + RACK_HEADER_PX + RACK_FOOTER_PX;

  return {
    rackId: rack.id,
    x,
    y,
    width: RACK_WIDTH_PX,
    height,
    totalU,
    leftDuctX: x + LEFT_DUCT_X_OFFSET,
    rightDuctX: x + RIGHT_DUCT_X_OFFSET,
    topTrayY: y + TOP_TRAY_Y_OFFSET_PX,
  };
}

/**
 * Computes the canonical world-space rectangle for a mounted device inside a rack.
 *
 * Matches `RackContainer.syncDevices` / `RackContainer.getSlotBounds` 1:1:
 *   `x = rackRect.x + 53`
 *   `y = rackRect.y + 32 + (totalU - (startU + uHeight - 1)) * 32`
 */
export function computeDeviceWorldRect(
  rackRect: RackWorldRect,
  device: DeviceInstance
): DeviceWorldRect {
  const uHeight = Math.max(1, Math.round(device.uHeight || 1));
  const topUnit = device.startU + uHeight - 1;
  const x = rackRect.x + DEVICE_X_OFFSET_PX;
  const y = rackRect.y + RACK_HEADER_PX + (rackRect.totalU - topUnit) * U_HEIGHT_PX;
  const height = uHeight * U_HEIGHT_PX;

  return {
    instanceId: device.instanceId,
    rackId: rackRect.rackId,
    x,
    y,
    width: DEVICE_WIDTH_PX,
    height,
    chassisX: x + EAR_WIDTH_PX,
    chassisWidth: CHASSIS_WIDTH_PX,
    startU: device.startU,
    uHeight,
    face: device.face ?? 'front',
  };
}

/**
 * Internal helper that projects already-normalized parametric ports onto a
 * device's world rectangle.
 */
function projectPortsToWorld(
  deviceRect: DeviceWorldRect,
  normalizedPorts: readonly PortDefinition[],
  activeFace: 'front' | 'rear'
): PortWorldPosition[] {
  const result = new Array<PortWorldPosition>(normalizedPorts.length);

  for (let i = 0; i < normalizedPorts.length; i++) {
    const port = normalizedPorts[i]!;
    const xPct = typeof port.xPct === 'number' && Number.isFinite(port.xPct) ? port.xPct : 0.5;
    const yPct = typeof port.yPct === 'number' && Number.isFinite(port.yPct) ? port.yPct : 0.5;
    const dims = getPortPixelDimensions(port.type);

    result[i] = {
      portId: port.id,
      name: port.name,
      type: port.type,
      instanceId: deviceRect.instanceId,
      rackId: deviceRect.rackId,
      face: activeFace,
      x: deviceRect.chassisX + xPct * deviceRect.chassisWidth,
      y: deviceRect.y + yPct * deviceRect.height,
      width: dims.width,
      height: dims.height,
    };
  }

  return result;
}

/**
 * Computes deterministic world-space positions for all visible ports on a
 * device using Phase 1's `assignParametricPortCoords` with ZERO DOM access.
 */
export function computePortWorldPositions(
  rackRect: RackWorldRect,
  device: DeviceInstance,
  catalogItem: DeviceCatalogItem | undefined | null,
  activeFace: 'front' | 'rear' = 'front'
): PortWorldPosition[] {
  const { ports, defaultFacing } = selectVisiblePorts(device, catalogItem, activeFace);
  if (ports.length === 0) {
    return [];
  }

  const deviceRect = computeDeviceWorldRect(rackRect, device);
  const normalized = assignParametricPortCoords(ports, deviceRect.uHeight, {
    preserveExisting: true,
    category: catalogItem?.category,
    defaultFacing,
  });

  return projectPortsToWorld(deviceRect, normalized, activeFace);
}

/**
 * Builds a complete O(1) world-space geometry index across all racks, devices,
 * and visible ports. Caches parametric port layouts per `(catalogItem, uHeight,
 * deviceFace)` within the build call so 100-rack / 3,000-device topologies
 * compute in a few milliseconds.
 */
export function buildWorldGeometryIndex(
  racks: readonly RackModel[],
  catalogResolver: CatalogResolver,
  activeFace: 'front' | 'rear' = 'front',
  firstRackIndex = 0,
  normalizedCache: PortLayoutCache = new WeakMap()
): WorldGeometryIndex {
  const racksById = new Map<string, RackWorldRect>();
  const devicesById = new Map<string, DeviceWorldRect>();
  const portsByKey = new Map<string, PortWorldPosition>();
  const rackOrder: string[] = new Array<string>(racks.length);

  let rowStart=0;
  for (let rIdx = 0; rIdx < racks.length; rIdx++) {
    const rack = racks[rIdx]!;
    const stored=rack as StoredRack;
    const pos=stored.extensions?.studioFloor as {x:number;y:number;turn:number}|undefined;
    const pose=pos&&[pos.x,pos.y,pos.turn].every(Number.isFinite)?{...pos,room:stored.locationId??''}:undefined;
    const width=rack.widthMm||600;
    const leftInset=stored.extensions?.leftInset,rightInset=stored.extensions?.rightInset;
    const cabinet={id:rack.id,width,leftInset:typeof leftInset==='number'?leftInset:undefined,
      rightInset:typeof rightInset==='number'?rightInset:undefined,depth:rack.depthMm||1000,height:rack.totalU*44.45,rowCenter:rowStart+width/2,pose};
    rowStart+=width;
    const rackRect = {...computeRackWorldRect(rack, firstRackIndex + rIdx),cabinet};
    racksById.set(rack.id, rackRect);
    rackOrder[rIdx] = rack.id;

    const devices = rack.devices;
    if (!devices || devices.length === 0) continue;
    // The near mounting plane covers the far panel only in occupied U slots.
    const covered = new Set<number>();
    if (activeFace === 'rear') for (const d of devices) {
      if (d.face !== activeFace) continue;
      for (let u=d.startU;u<d.startU+d.uHeight;u++) covered.add(u);
    }

    for (let dIdx = 0; dIdx < devices.length; dIdx++) {
      const device = devices[dIdx]!;
      const deviceRect = computeDeviceWorldRect(rackRect, device);
      const catalogItem = resolveCatalogItem(catalogResolver, device.catalogId);
      devicesById.set(
        device.instanceId,
        catalogItem
          ? {
              ...deviceRect,
              bodyMm:physicalProfile(catalogItem)?.widthMm??442,
              depthMm:chassis(device).depth??catalogItem.depthMm,
              category: catalogItem.category,
              organizerMode: resolveOrganizerMode(catalogItem),
            }
          : deviceRect
      );
      if (!catalogItem) continue;

      const { ports, defaultFacing } = selectVisiblePorts(device, catalogItem, activeFace);
      if (ports.length === 0) continue;

      let itemCache = normalizedCache.get(catalogItem);
      if (!itemCache) {
        itemCache = new Map<string, PortDefinition[]>();
        normalizedCache.set(catalogItem, itemCache);
      }

      const cacheKey = `${deviceRect.uHeight}:${deviceRect.face}:${defaultFacing}`;
      let normalized = itemCache.get(cacheKey);
      if (!normalized) {
        normalized = assignParametricPortCoords(ports, deviceRect.uHeight, {
          preserveExisting: true,
          category: catalogItem.category,
          defaultFacing,
        });
        itemCache.set(cacheKey, normalized);
      }

      for (let pIdx = 0; pIdx < normalized.length; pIdx++) {
        const port = normalized[pIdx]!;
        const xPct = typeof port.xPct === 'number' && Number.isFinite(port.xPct) ? port.xPct : 0.5;
        const yPct = typeof port.yPct === 'number' && Number.isFinite(port.yPct) ? port.yPct : 0.5;
        if (covered.size && deviceRect.face !== activeFace) {
          const slot = deviceRect.startU + deviceRect.uHeight - 1 - Math.min(deviceRect.uHeight-1,Math.floor(yPct*deviceRect.uHeight));
          if (covered.has(slot)) continue;
        }
        const dims = getPortPixelDimensions(port.type);

        const worldPort: PortWorldPosition = {
          portId: port.id,
          name: port.name,
          type: port.type,
          instanceId: deviceRect.instanceId,
          rackId: deviceRect.rackId,
          face: activeFace,
          x: deviceRect.chassisX + xPct * deviceRect.chassisWidth,
          y: deviceRect.y + yPct * deviceRect.height,
          width: dims.width,
          height: dims.height,
        };

        portsByKey.set(makePortKey(deviceRect.instanceId, port.id), worldPort);
      }
    }
  }

  return {
    activeFace,
    racksById,
    devicesById,
    portsByKey,
    rackOrder,
  };
}

/**
 * Resolves a `CableEndpoint` to its exact world-space `(x, y)` coordinates in O(1).
 *
 * Looks up `${deviceInstanceId}::${portId}` in `index.portsByKey` first; if the
 * specific port is unavailable (e.g., stub catalog or opposite face) and
 * `options.strictPort` is not set, falls back to the parent device's chassis center.
 * Returns `null` if the endpoint cannot be resolved.
 */
export function resolveEndpointWorldPoint(
  index: WorldGeometryIndex,
  endpoint: CableEndpoint,
  options?: ResolveEndpointOptions
): WorldCoordinate | null {
  const port = index.portsByKey.get(makePortKey(endpoint.deviceInstanceId, endpoint.portId));
  if (port) {
    return { x: port.x, y: port.y };
  }

  if (options?.strictPort) {
    return null;
  }

  const device = index.devicesById.get(endpoint.deviceInstanceId);
  if (device) {
    return {
      x: device.chassisX + device.chassisWidth * 0.5,
      y: device.y + device.height * 0.5,
    };
  }

  return null;
}
