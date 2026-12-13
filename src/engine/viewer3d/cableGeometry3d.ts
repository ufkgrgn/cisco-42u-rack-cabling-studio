// ============================================================================
// Phase 4 Wave 1 — 3D Parametric Cable Curves & Active Circuit Highlighting
// Pure headless Three.js geometry builder (no DOM / WebGL context required).
// Shares exact EIA-310-D WORLD_SCALE = 10 coordinate convention with @scene3d.
// ============================================================================

import * as THREE from 'three';
import { assignParametricPortCoords } from '../../core/catalog/faceplateLayout';
import { traceCircuitFromCable, traceCircuitFromPort } from '../../core/domain/circuitTrace';
import {
  type CatalogResolver,
  type CatalogResolverInput,
  normalizeCatalogResolver,
} from '../../core/domain/networkRules';
import type {
  CableEndpoint,
  CableRoutingStyle,
  DeviceCatalogItem,
  PortDefinition,
  ProjectModel,
} from '../../core/types';
import { parseHexColorToUint32 } from '../cabling/cableRouter';

/** Shared Three.js scale convention: 1 meter = 10 Three.js world units. */
export const WORLD_SCALE = 10;
export const U_HEIGHT_M = 0.04445;
export const RACK_WIDTH_M = 0.6;
export const RACK_GAP_M = 0.35;
export const BASE_PLINTH_M = 0.08;

/** Default tube radius in Three.js units (~3.2 mm radius -> 6.4 mm Cat6A OD). */
export const DEFAULT_CABLE_TUBE_RADIUS = 0.032;
/** Default threshold above which cables switch from TubeGeometry to lightweight Line. */
export const DEFAULT_MAX_TUBE_CABLES = 1500;

const DUCT_HALF_WIDTH_RATIO = 0.46;
const PORT_EXIT_CLEARANCE = 0.22;
const OVERHEAD_TRAY_OFFSET = 0.55;
const HIGHLIGHT_EMISSIVE_INTENSITY = 0.9;
const DEFAULT_EMISSIVE_INTENSITY = 0.08;
const DIMMED_EMISSIVE_INTENSITY = 0.02;
const DIMMED_CABLE_OPACITY = 0.18;
const HIGHLIGHT_RADIUS_MULTIPLIER = 1.35;

/**
 * Structural subset of Rack3DPlacement from `src/engine/viewer3d/types.ts`.
 * Defined locally so Wave 1 compiles independently in parallel with @scene3d.
 */
export interface RackPlacementLike {
  rackId: string;
  centerX: number;
  widthM: number;
  heightM: number;
  depthM: number;
  totalU: number;
  baseY: number;
}

/**
 * Structural subset of Device3DPlacement from `src/engine/viewer3d/types.ts`.
 * Defined locally so Wave 1 compiles independently in parallel with @scene3d.
 */
export interface DevicePlacementLike {
  instanceId: string;
  rackId: string;
  centerX: number;
  centerY: number;
  frontZ: number;
  rearZ: number;
  bodyWidthM?:number;
  bodyHeightM?:number;
  chassisWidthM: number;
  chassisHeightM: number;
  chassisDepthM: number;
  face: 'front' | 'rear';
}

export interface CableBuild3DOptions {
  highlightedCableIds?: ReadonlySet<string>;
  selectedCableId?: string | null;
  tubeRadius?: number;
  maxTubeCables?: number;
}

export interface CableBuild3DResult {
  group: THREE.Group;
  cableCount: number;
  tubeCount: number;
  lineCount: number;
  usedLineFallback: boolean;
  cableObjectsById: ReadonlyMap<string, THREE.Object3D>;
}

export type CircuitSelectionType = 'rack' | 'device' | 'cable' | 'port' | null | undefined;

interface ParametricCoordLookup {
  front: Map<string, PortDefinition>;
  rear: Map<string, PortDefinition>;
}

function buildParametricLookup(
  catalogItem: DeviceCatalogItem,
  fallbackUHeight: number
): ParametricCoordLookup {
  const uHeight = Math.max(1, Math.round(catalogItem.u || fallbackUHeight || 1));

  const frontDefs = assignParametricPortCoords(catalogItem.ports ?? [], uHeight, {
    preserveExisting: true,
    category: catalogItem.category,
    defaultFacing: 'front',
  });
  const rearDefs = assignParametricPortCoords(catalogItem.rearPorts ?? [], uHeight, {
    preserveExisting: true,
    category: catalogItem.category,
    defaultFacing: 'rear',
  });

  const front = new Map<string, PortDefinition>();
  const rear = new Map<string, PortDefinition>();

  for (const p of frontDefs) {
    if (p.facing === 'rear') {
      rear.set(p.id, p);
    } else {
      front.set(p.id, p);
    }
  }
  for (const p of rearDefs) {
    if (p.facing === 'front') {
      front.set(p.id, p);
    } else {
      rear.set(p.id, p);
    }
  }

  return { front, rear };
}

function resolvePortCoordsFromLookup(
  lookup: ParametricCoordLookup,
  portId: string,
  preferredFace: 'front' | 'rear'
): { xPct: number; yPct: number; face: 'front' | 'rear' } | null {
  const primary = preferredFace === 'rear' ? lookup.rear : lookup.front;
  const secondary = preferredFace === 'rear' ? lookup.front : lookup.rear;

  const direct = primary.get(portId);
  if (direct && typeof direct.xPct === 'number' && typeof direct.yPct === 'number') {
    return { xPct: direct.xPct, yPct: direct.yPct, face: direct.facing ?? preferredFace };
  }

  const fallback = secondary.get(portId);
  if (fallback && typeof fallback.xPct === 'number' && typeof fallback.yPct === 'number') {
    return {
      xPct: fallback.xPct,
      yPct: fallback.yPct,
      face: fallback.facing ?? (preferredFace === 'rear' ? 'front' : 'rear'),
    };
  }

  return null;
}

function computePort3DPositionWithLookup(
  devicePlacement: DevicePlacementLike,
  lookup: ParametricCoordLookup | undefined,
  portId: string,
  activeFaceOverride?: 'front' | 'rear'
): THREE.Vector3 {
  const preferredFace = activeFaceOverride ?? devicePlacement.face;
  const resolved = lookup ? resolvePortCoordsFromLookup(lookup, portId, preferredFace) : null;

  const xPct = resolved ? resolved.xPct : 0.5;
  const yPct = resolved ? resolved.yPct : 0.5;
  const effectiveFace = devicePlacement.bodyWidthM && resolved
    ? (resolved.face==='rear')!==(devicePlacement.face==='rear')?'rear':'front'
    : activeFaceOverride ?? resolved?.face ?? devicePlacement.face;

  const chassisWidth = (devicePlacement.bodyWidthM??devicePlacement.chassisWidthM) * WORLD_SCALE;
  const chassisHeight = (devicePlacement.bodyHeightM??devicePlacement.chassisHeightM) * WORLD_SCALE;
  const localX = (xPct - 0.5) * chassisWidth * (devicePlacement.bodyWidthM&&effectiveFace==='rear'?-1:1);
  const localY = (0.5 - yPct) * chassisHeight;
  const z = effectiveFace === 'rear' ? devicePlacement.rearZ : devicePlacement.frontZ;

  return new THREE.Vector3(
    devicePlacement.centerX + localX,
    devicePlacement.centerY + localY,
    z
  );
}

/**
 * Computes the exact 3D world-space position of a port on a placed device
 * using Phase 1's deterministic `assignParametricPortCoords`.
 */
export function computePort3DPosition(
  devicePlacement: DevicePlacementLike,
  catalogItem: DeviceCatalogItem | undefined,
  portId: string,
  activeFaceOverride?: 'front' | 'rear'
): THREE.Vector3 {
  const fallbackU = Math.max(1, Math.round(devicePlacement.chassisHeightM / U_HEIGHT_M));
  const lookup = catalogItem ? buildParametricLookup(catalogItem, fallbackU) : undefined;
  return computePort3DPositionWithLookup(devicePlacement, lookup, portId, activeFaceOverride);
}

function getPortExitSign(posZ: number, rack: RackPlacementLike): number {
  const rackMidZ = 0;
  if (Math.abs(posZ - rackMidZ) > 1e-4) {
    return posZ >= rackMidZ ? 1 : -1;
  }
  return rack.depthM >= 0 ? 1 : -1;
}

function getNearestDuctX(portX: number, rack: RackPlacementLike, peerX: number): number {
  const halfDuct = rack.widthM * WORLD_SCALE * DUCT_HALF_WIDTH_RATIO;
  const delta = portX - rack.centerX;
  let sideSign: number;
  if (Math.abs(delta) > 1e-4) {
    sideSign = delta < 0 ? -1 : 1;
  } else {
    sideSign = peerX <= rack.centerX ? -1 : 1;
  }
  return rack.centerX + sideSign * halfDuct;
}

function filletCornerPoints(rawPoints: readonly THREE.Vector3[], radius: number): THREE.Vector3[] {
  if (rawPoints.length <= 2) {
    return rawPoints.map((pt) => pt.clone());
  }

  const first = rawPoints[0];
  const last = rawPoints[rawPoints.length - 1];
  if (!first || !last) return [];

  const result: THREE.Vector3[] = [first.clone()];

  for (let i = 1; i < rawPoints.length - 1; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    const next = rawPoints[i + 1];
    if (!prev || !curr || !next) continue;

    const vIn = new THREE.Vector3().subVectors(prev, curr);
    const vOut = new THREE.Vector3().subVectors(next, curr);
    const lenIn = vIn.length();
    const lenOut = vOut.length();

    if (lenIn < 1e-4 || lenOut < 1e-4) {
      continue;
    }

    vIn.divideScalar(lenIn);
    vOut.divideScalar(lenOut);
    const dot = Math.max(-1, Math.min(1, vIn.dot(vOut)));

    if (dot < -0.995 || dot > 0.995) {
      result.push(curr.clone());
      continue;
    }

    const effectiveRadius = Math.min(radius, lenIn * 0.42, lenOut * 0.42);
    const entry = curr.clone().addScaledVector(vIn, effectiveRadius);
    const exit = curr.clone().addScaledVector(vOut, effectiveRadius);

    const bisector = new THREE.Vector3().addVectors(vIn, vOut);
    if (bisector.lengthSq() > 1e-6) {
      bisector.normalize();
      const halfAngle = Math.acos(dot) * 0.5;
      const sinHalf = Math.max(0.1, Math.sin(halfAngle));
      const arcMidDist = effectiveRadius * (1 / sinHalf - 1);
      const arcMid = curr
        .clone()
        .addScaledVector(bisector, Math.max(0, Math.min(effectiveRadius * 0.42, arcMidDist)));
      result.push(entry, arcMid, exit);
    } else {
      result.push(entry, exit);
    }
  }

  result.push(last.clone());

  // Deduplicate adjacent near-identical points so CatmullRomCurve3 never sees zero-length spans
  const deduped: THREE.Vector3[] = [result[0]!];
  for (let i = 1; i < result.length; i++) {
    const pt = result[i]!;
    const prev = deduped[deduped.length - 1]!;
    if (pt.distanceToSquared(prev) > 1e-8) {
      deduped.push(pt);
    }
  }
  if (deduped.length === 1) {
    deduped.push(last.clone().add(new THREE.Vector3(0, 0, 1e-3)));
  }

  return deduped;
}

function buildDirectCatenaryPoints(
  fromPos: THREE.Vector3,
  toPos: THREE.Vector3,
  fromRack: RackPlacementLike,
  toRack: RackPlacementLike,
  laneIndex: number
): THREE.Vector3[] {
  const safeLane = Math.max(0, Math.trunc(laneIndex));
  const dist = fromPos.distanceTo(toPos);

  if (dist < 1e-4) {
    return [
      fromPos.clone(),
      fromPos.clone().add(new THREE.Vector3(0, -0.1, 0.2)),
      toPos.clone(),
    ];
  }

  const segmentCount = 16;
  const sag = Math.min(2.2, Math.max(0.22, dist * 0.14)) + (safeLane % 5) * 0.025;
  const exitFrom = getPortExitSign(fromPos.z, fromRack);
  const exitTo = getPortExitSign(toPos.z, toRack);
  const zDirection = exitFrom === exitTo ? exitFrom : 0;
  const zBulge =
    zDirection * (0.28 + Math.min(0.65, dist * 0.08) + ((safeLane % 7) - 3) * 0.02);

  // Normalized catenary factor: 0 at t=0,1 and 1 at t=0.5
  const coshEnd = Math.cosh(1);
  const coshDenom = coshEnd - 1;

  const points: THREE.Vector3[] = [];
  for (let i = 0; i <= segmentCount; i++) {
    const t = i / segmentCount;
    const x = THREE.MathUtils.lerp(fromPos.x, toPos.x, t);
    const linearY = THREE.MathUtils.lerp(fromPos.y, toPos.y, t);
    const catenaryWeight = (coshEnd - Math.cosh((t - 0.5) * 2)) / coshDenom;
    const y = linearY - sag * catenaryWeight;
    const z = THREE.MathUtils.lerp(fromPos.z, toPos.z, t) + zBulge * Math.sin(Math.PI * t);
    points.push(new THREE.Vector3(x, y, z));
  }

  return points;
}

/**
 * Generates smooth 3D routing waypoints for a cable between two 3D port positions.
 * - `'structured'`: routes via port clearance -> vertical cable manager (`centerX ± width*0.46`)
 *   and, when inter-rack, climbs to the overhead ladder tray above the tallest rack.
 * - `'direct'`: smooth 3D catenary sag curve between `fromPos` and `toPos`.
 */
export function build3DCablePathPoints(
  fromPos: THREE.Vector3,
  toPos: THREE.Vector3,
  fromRack: RackPlacementLike,
  toRack: RackPlacementLike,
  routingStyle: CableRoutingStyle,
  laneIndex = 0,
  minimumBendMm = 0
): THREE.Vector3[] {
  const safeLane = Math.max(0, Math.trunc(laneIndex));

  if (routingStyle === 'direct') {
    return buildDirectCatenaryPoints(fromPos, toPos, fromRack, toRack, safeLane);
  }

  const exitFromSign = getPortExitSign(fromPos.z, fromRack);
  const exitToSign = getPortExitSign(toPos.z, toRack);

  const laneExitOffset = (safeLane % 5) * 0.025;
  const laneDuctZOffset = ((safeLane % 7) - 3) * 0.025;

  const fromExitZ = fromPos.z + exitFromSign * (PORT_EXIT_CLEARANCE + laneExitOffset);
  const toExitZ = toPos.z + exitToSign * (PORT_EXIT_CLEARANCE + laneExitOffset);

  const fromDuctX = getNearestDuctX(fromPos.x, fromRack, toPos.x);
  const toDuctX = getNearestDuctX(toPos.x, toRack, fromPos.x);

  const isInterRack = fromRack.rackId !== toRack.rackId;

  if (!isInterRack) {
    // Intra-rack: exit port -> nearest vertical cable manager -> travel vertically -> target port
    const sameFace = exitFromSign === exitToSign;
    const sharedDuctX = fromDuctX;
    const fromDuctZ =
      (sameFace
        ? exitFromSign >= 0
          ? Math.max(fromExitZ, toExitZ)
          : Math.min(fromExitZ, toExitZ)
        : fromExitZ) +
      exitFromSign * (0.14 + Math.abs(laneDuctZOffset));
    const toDuctZ = sameFace
      ? fromDuctZ
      : toExitZ + exitToSign * (0.14 + Math.abs(laneDuctZOffset));

    const rawPoints: THREE.Vector3[] = [
      fromPos.clone(),
      new THREE.Vector3(fromPos.x, fromPos.y, fromExitZ),
      new THREE.Vector3(sharedDuctX, fromPos.y, fromDuctZ),
    ];

    if (!sameFace || Math.abs(fromPos.y - toPos.y) > 0.02) {
      rawPoints.push(new THREE.Vector3(sharedDuctX, toPos.y, toDuctZ));
    }

    rawPoints.push(
      new THREE.Vector3(toPos.x, toPos.y, toExitZ),
      toPos.clone()
    );

    return filletCornerPoints(rawPoints, Math.max(0.14,minimumBendMm*WORLD_SCALE/1000));
  }

  // Inter-rack: climb source side duct -> overhead ladder tray -> span -> descend target side duct
  const fromTopY = fromRack.baseY + fromRack.heightM * WORLD_SCALE;
  const toTopY = toRack.baseY + toRack.heightM * WORLD_SCALE;
  const maxRackTopY = Math.max(fromTopY, toTopY);
  const trayY = maxRackTopY + OVERHEAD_TRAY_OFFSET + (safeLane % 12) * 0.045;
  const trayZ = ((safeLane % 7) - 3) * 0.05;

  const fromDuctZ = fromExitZ + exitFromSign * (0.16 + Math.abs(laneDuctZOffset));
  const toDuctZ = toExitZ + exitToSign * (0.16 + Math.abs(laneDuctZOffset));

  const rawPoints: THREE.Vector3[] = [
    fromPos.clone(),
    new THREE.Vector3(fromPos.x, fromPos.y, fromExitZ),
    new THREE.Vector3(fromDuctX, fromPos.y, fromDuctZ),
    new THREE.Vector3(fromDuctX, trayY, fromDuctZ),
    new THREE.Vector3(fromDuctX, trayY, trayZ),
    new THREE.Vector3(toDuctX, trayY, trayZ),
    new THREE.Vector3(toDuctX, trayY, toDuctZ),
    new THREE.Vector3(toDuctX, toPos.y, toDuctZ),
    new THREE.Vector3(toPos.x, toPos.y, toExitZ),
    toPos.clone(),
  ];

  return filletCornerPoints(rawPoints, Math.max(0.18,minimumBendMm*WORLD_SCALE/1000));
}

function parsePortSelectionId(
  project: ProjectModel,
  selectedId: string
): CableEndpoint | null {
  // Format 1: Canonical getEndpointPortKey -> `${rackId}:${deviceInstanceId}:${face}:${portId}`
  const colonParts = selectedId.split(':');
  if (colonParts.length >= 4 && (colonParts[2] === 'front' || colonParts[2] === 'rear')) {
    return {
      rackId: colonParts[0]!,
      deviceInstanceId: colonParts[1]!,
      face: colonParts[2],
      portId: colonParts.slice(3).join(':'),
    };
  }

  // Format 2: CableRouter makeEndpointKey -> `${deviceInstanceId}::${portId}`
  const doubleColonIdx = selectedId.indexOf('::');
  let deviceInstanceId: string | undefined;
  let portId: string | undefined;

  if (doubleColonIdx > 0) {
    deviceInstanceId = selectedId.slice(0, doubleColonIdx);
    portId = selectedId.slice(doubleColonIdx + 2);
  } else if (colonParts.length === 2) {
    deviceInstanceId = colonParts[0];
    portId = colonParts[1];
  } else if (colonParts.length === 3 && (colonParts[1] === 'front' || colonParts[1] === 'rear')) {
    deviceInstanceId = colonParts[0];
    const face = colonParts[1];
    portId = colonParts[2]!;
    for (const rack of project.racks) {
      const dev = rack.devices.find((d) => d.instanceId === deviceInstanceId);
      if (dev) {
        return { rackId: rack.id, deviceInstanceId: dev.instanceId, face, portId };
      }
    }
  }

  if (!deviceInstanceId || !portId) return null;

  // Prefer matching an attached cable endpoint face if present
  for (const cable of project.cables) {
    if (cable.from.deviceInstanceId === deviceInstanceId && cable.from.portId === portId) {
      return { ...cable.from };
    }
    if (cable.to.deviceInstanceId === deviceInstanceId && cable.to.portId === portId) {
      return { ...cable.to };
    }
  }

  for (const rack of project.racks) {
    const dev = rack.devices.find((d) => d.instanceId === deviceInstanceId);
    if (dev) {
      return {
        rackId: rack.id,
        deviceInstanceId: dev.instanceId,
        portId,
        face: dev.face,
      };
    }
  }

  return null;
}

/**
 * Resolves the set of cable IDs belonging to the active traced circuit for a
 * given selection (`cable`, `port`, `device`, or `rack`) using Phase 1's
 * `traceCircuitFromPort` and `traceCircuitFromCable`.
 */
export function resolveActiveCircuitCableIds(
  project: ProjectModel,
  selectedType: CircuitSelectionType,
  selectedId: string | null | undefined,
  catalogResolver?: CatalogResolverInput
): Set<string> {
  const highlighted = new Set<string>();
  if (!selectedType || !selectedId) {
    return highlighted;
  }

  const resolve = normalizeCatalogResolver(catalogResolver, project.customCatalog);

  if (selectedType === 'cable') {
    const trace = traceCircuitFromCable(project, selectedId, resolve);
    for (const cid of trace.cableIds) {
      highlighted.add(cid);
    }
    if (highlighted.size === 0 && project.cables.some((c) => c.id === selectedId)) {
      highlighted.add(selectedId);
    }
    return highlighted;
  }

  if (selectedType === 'port') {
    const endpoint = parsePortSelectionId(project, selectedId);
    if (!endpoint) return highlighted;
    const trace = traceCircuitFromPort(project, endpoint, resolve);
    for (const cid of trace.cableIds) {
      highlighted.add(cid);
    }
    return highlighted;
  }

  if (selectedType === 'device') {
    for (const cable of project.cables) {
      if (
        cable.from.deviceInstanceId !== selectedId &&
        cable.to.deviceInstanceId !== selectedId
      ) {
        continue;
      }
      if (highlighted.has(cable.id)) continue;
      const trace = traceCircuitFromCable(project, cable.id, resolve);
      for (const cid of trace.cableIds) {
        highlighted.add(cid);
      }
      highlighted.add(cable.id);
    }
    return highlighted;
  }

  if (selectedType === 'rack') {
    for (const cable of project.cables) {
      if (cable.from.rackId !== selectedId && cable.to.rackId !== selectedId) {
        continue;
      }
      if (highlighted.has(cable.id)) continue;
      const trace = traceCircuitFromCable(project, cable.id, resolve);
      for (const cid of trace.cableIds) {
        highlighted.add(cid);
      }
      highlighted.add(cable.id);
    }
    return highlighted;
  }

  return highlighted;
}

function toRackPlacementMap(
  input: ReadonlyMap<string, RackPlacementLike> | Readonly<Record<string, RackPlacementLike>>
): ReadonlyMap<string, RackPlacementLike> {
  if (input instanceof Map) {
    return input as ReadonlyMap<string, RackPlacementLike>;
  }
  return new Map(Object.entries(input as Readonly<Record<string, RackPlacementLike>>));
}

function toDevicePlacementMap(
  input: ReadonlyMap<string, DevicePlacementLike> | Readonly<Record<string, DevicePlacementLike>>
): ReadonlyMap<string, DevicePlacementLike> {
  if (input instanceof Map) {
    return input as ReadonlyMap<string, DevicePlacementLike>;
  }
  return new Map(Object.entries(input as Readonly<Record<string, DevicePlacementLike>>));
}

function synthesizeFallbackRack(rackId: string, devicePlacement: DevicePlacementLike): RackPlacementLike {
  const totalU = 42;
  return {
    rackId,
    centerX: devicePlacement.centerX,
    widthM: RACK_WIDTH_M,
    heightM: totalU * U_HEIGHT_M,
    depthM: 1.0,
    totalU,
    baseY: BASE_PLINTH_M * WORLD_SCALE,
  };
}

function isCableHighlighted(
  cableId: string,
  highlightedCableIds?: ReadonlySet<string> | null,
  selectedCableId?: string | null
): boolean {
  if (selectedCableId && cableId === selectedCableId) return true;
  if (highlightedCableIds && highlightedCableIds.has(cableId)) return true;
  return false;
}

function hasAnyActiveHighlight(
  highlightedCableIds?: ReadonlySet<string> | null,
  selectedCableId?: string | null
): boolean {
  return Boolean(
    (highlightedCableIds && highlightedCableIds.size > 0) ||
      (selectedCableId !== null && selectedCableId !== undefined && selectedCableId.length > 0)
  );
}

function applyMaterialHighlightState(
  obj: THREE.Object3D,
  activeFilter: boolean,
  highlighted: boolean
): void {
  const dimmed = activeFilter && !highlighted;
  const targetOpacity = dimmed ? DIMMED_CABLE_OPACITY : 1.0;
  const targetTransparent = dimmed;

  if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
    const mat = obj.material;
    const transparentChanged = mat.transparent !== targetTransparent;
    mat.opacity = targetOpacity;
    mat.transparent = targetTransparent;
    mat.depthWrite = !dimmed;
    mat.emissiveIntensity = !activeFilter
      ? DEFAULT_EMISSIVE_INTENSITY
      : highlighted
        ? HIGHLIGHT_EMISSIVE_INTENSITY
        : DIMMED_EMISSIVE_INTENSITY;
    obj.renderOrder = highlighted ? 2 : 0;
    if (transparentChanged) {
      mat.needsUpdate = true;
    }
    return;
  }

  if (obj instanceof THREE.Line && obj.material instanceof THREE.LineBasicMaterial) {
    const mat = obj.material;
    const transparentChanged = mat.transparent !== targetTransparent;
    mat.opacity = targetOpacity;
    mat.transparent = targetTransparent;
    mat.depthWrite = !dimmed;
    obj.renderOrder = highlighted ? 2 : 0;
    if (transparentChanged) {
      mat.needsUpdate = true;
    }
  }
}

/**
 * Updates cable highlight and dimming materials in-place on an existing cable
 * group without rebuilding any `TubeGeometry` or `BufferGeometry`.
 */
export function updateCableHighlight3D(
  cableGroup: THREE.Group,
  highlightedCableIds?: ReadonlySet<string> | null,
  selectedCableId?: string | null
): void {
  const activeFilter = hasAnyActiveHighlight(highlightedCableIds, selectedCableId);

  for (const child of cableGroup.children) {
    const userData = child.userData as { entityType?: unknown; entityId?: unknown };
    if (userData.entityType !== 'cable' || typeof userData.entityId !== 'string') {
      continue;
    }
    const highlighted = isCableHighlighted(
      userData.entityId,
      highlightedCableIds,
      selectedCableId
    );
    applyMaterialHighlightState(child, activeFilter, highlighted);
  }
}

/**
 * Builds the Three.js `Group` containing all 3D cables for a `ProjectModel`.
 * Uses smooth `TubeGeometry` up to `maxTubeCables` (default 1,500) and automatically
 * switches to lightweight `THREE.Line` geometry above the threshold for 5,000+ cable performance.
 */
export function buildCables3DGroup(
  project: ProjectModel,
  rackPlacementsById: ReadonlyMap<string, RackPlacementLike> | Readonly<Record<string, RackPlacementLike>>,
  devicePlacementsById: ReadonlyMap<string, DevicePlacementLike> | Readonly<Record<string, DevicePlacementLike>>,
  catalogResolver?: CatalogResolverInput,
  options: CableBuild3DOptions = {}
): CableBuild3DResult {
  const group = new THREE.Group();
  group.name = 'cables_3d_group';

  const rackMap = toRackPlacementMap(rackPlacementsById);
  const deviceMap = toDevicePlacementMap(devicePlacementsById);
  const resolve: CatalogResolver = normalizeCatalogResolver(catalogResolver, project.customCatalog);

  const baseTubeRadius = options.tubeRadius ?? DEFAULT_CABLE_TUBE_RADIUS;
  const maxTubeCables = options.maxTubeCables ?? DEFAULT_MAX_TUBE_CABLES;
  const highlightedCableIds = options.highlightedCableIds;
  const selectedCableId = options.selectedCableId ?? null;
  const activeFilter = hasAnyActiveHighlight(highlightedCableIds, selectedCableId);

  const deviceCatalogIdByInstance = new Map<string, string>();
  for (const rack of project.racks) {
    for (const dev of rack.devices) {
      deviceCatalogIdByInstance.set(dev.instanceId, dev.catalogId);
    }
  }

  const lookupCache = new Map<DeviceCatalogItem, ParametricCoordLookup>();
  const getCachedLookup = (
    catalogItem: DeviceCatalogItem | undefined,
    devicePlacement: DevicePlacementLike
  ): ParametricCoordLookup | undefined => {
    if (!catalogItem) return undefined;
    let cached = lookupCache.get(catalogItem);
    if (!cached) {
      const fallbackU = Math.max(1, Math.round(devicePlacement.chassisHeightM / U_HEIGHT_M));
      cached = buildParametricLookup(catalogItem, fallbackU);
      lookupCache.set(catalogItem, cached);
    }
    return cached;
  };

  const usedLineFallback = project.cables.length > maxTubeCables;
  const cableObjectsById = new Map<string, THREE.Object3D>();
  const intraLaneCounters = new Map<string, number>();
  let interLaneCounter = 0;
  let tubeCount = 0;
  let lineCount = 0;

  for (const cable of project.cables) {
    const fromDev = deviceMap.get(cable.from.deviceInstanceId);
    const toDev = deviceMap.get(cable.to.deviceInstanceId);
    if (!fromDev || !toDev) continue;

    const fromRack = rackMap.get(cable.from.rackId) ?? synthesizeFallbackRack(cable.from.rackId, fromDev);
    const toRack = rackMap.get(cable.to.rackId) ?? synthesizeFallbackRack(cable.to.rackId, toDev);

    const fromCatalogId = deviceCatalogIdByInstance.get(cable.from.deviceInstanceId);
    const toCatalogId = deviceCatalogIdByInstance.get(cable.to.deviceInstanceId);
    const fromCatalog = fromCatalogId ? resolve(fromCatalogId) : undefined;
    const toCatalog = toCatalogId ? resolve(toCatalogId) : undefined;

    const fromPos = computePort3DPositionWithLookup(
      fromDev,
      getCachedLookup(fromCatalog, fromDev),
      cable.from.portId,
      cable.from.face
    );
    const toPos = computePort3DPositionWithLookup(
      toDev,
      getCachedLookup(toCatalog, toDev),
      cable.to.portId,
      cable.to.face
    );

    const isInterRack = fromRack.rackId !== toRack.rackId;
    let laneIndex: number;
    if (isInterRack) {
      laneIndex = interLaneCounter++;
    } else {
      laneIndex = intraLaneCounters.get(fromRack.rackId) ?? 0;
      intraLaneCounters.set(fromRack.rackId, laneIndex + 1);
    }

    const pathPoints = build3DCablePathPoints(
      fromPos,
      toPos,
      fromRack,
      toRack,
      cable.routingStyle,
      laneIndex,
      Number(cable.extensions?.minBend)||0
    );

    const colorInt = parseHexColorToUint32(cable.color);
    const color = new THREE.Color(colorInt);
    const highlighted = isCableHighlighted(cable.id, highlightedCableIds, selectedCableId);

    let obj: THREE.Object3D;

    if (usedLineFallback) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pathPoints);
      const lineMat = new THREE.LineBasicMaterial({
        color,
      });
      const line = new THREE.Line(lineGeo, lineMat);
      line.name = cable.id;
      line.userData = { entityType: 'cable', entityId: cable.id };
      applyMaterialHighlightState(line, activeFilter, highlighted);
      obj = line;
      lineCount++;
    } else {
      const curve = new THREE.CatmullRomCurve3(pathPoints, false, 'centripetal', 0.35);
      const curveLength = curve.getLength();
      const tubularSegments = Math.max(16, Math.min(48, Math.round(curveLength * 4)));
      const mm=Number(cable.extensions?.diameterMm);
      const jacket=Number.isFinite(mm)&&mm>0?mm*WORLD_SCALE/2000:baseTubeRadius;
      const radius=activeFilter && highlighted?jacket*HIGHLIGHT_RADIUS_MULTIPLIER:jacket;

      const tubeGeo = new THREE.TubeGeometry(curve, tubularSegments, radius, 8, false);
      const tubeMat = new THREE.MeshStandardMaterial({
        color,
        emissive: color.clone(),
        roughness: 0.52,
        metalness: 0.12,
      });
      const mesh = new THREE.Mesh(tubeGeo, tubeMat);
      mesh.name = cable.id;
      mesh.castShadow = true;
      mesh.userData = { entityType: 'cable', entityId: cable.id };
      applyMaterialHighlightState(mesh, activeFilter, highlighted);
      obj = mesh;
      tubeCount++;
    }

    group.add(obj);
    cableObjectsById.set(cable.id, obj);
  }

  return {
    group,
    cableCount: cableObjectsById.size,
    tubeCount,
    lineCount,
    usedLineFallback,
    cableObjectsById,
  };
}

/**
 * Cleanly disposes all `BufferGeometry` and `Material` instances inside a cable
 * group and clears all children.
 */
export function disposeCables3DGroup(group: THREE.Group): void {
  group.traverse((obj: THREE.Object3D) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
      obj.geometry?.dispose();
      const mat = obj.material;
      if (Array.isArray(mat)) {
        for (const entry of mat) {
          entry.dispose();
        }
      } else if (mat) {
        mat.dispose();
      }
    }
  });
  group.clear();
}
