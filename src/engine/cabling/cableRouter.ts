// ============================================================================
// Pure TypeScript Headless Cable Auto-Router
// Produces tightly packed TypedArray geometry with EIA-310-D length metrology
// ZERO DOM / PixiJS dependencies
// ============================================================================

import {allowances} from '../../core/domain/physicalCable';
import {measureRoute} from './measureRoute';
import type { CableCategory } from '../../core/types';
import {
  CABLE_CATEGORY_CODE,
  type CableCategoryCode,
  type CableEndpointGeometry,
  type CableRouteInput,
  type CableRouteItem,
  type PackedCableGeometry,
} from './types';

export const DEFAULT_CABLE_COLOR = 0x3b82f6;

// EIA-310-D physical scale constants
export const EIA_MM_PER_U = 44.45;
export const EIA_U_HEIGHT_PX = 32;
export const MM_PER_PX_Y = EIA_MM_PER_U / EIA_U_HEIGHT_PX; // ~1.3890625 mm / px
export const MM_PER_PX_X = 482.6 / 480; // 19" usable width (482.6mm) / 480px chassis
const QUADRATIC_RADIUS_SCALE=2*(MM_PER_PX_X*MM_PER_PX_Y)**2/Math.hypot(MM_PER_PX_X,MM_PER_PX_Y)**3;
const CONNECTOR_ALLOWANCE_MM = 200; // 100mm per connector & strain relief
const SLACK_FACTOR = 1.05; // 5% service & bend radius slack
const MIN_LENGTH_METERS = 0.3;

export function estimateDropMeters(dx: number, dy: number): number {
  const mm = Math.abs(dx)*MM_PER_PX_X + Math.abs(dy)*MM_PER_PX_Y;
  return Math.max(MIN_LENGTH_METERS, Math.round(mm * SLACK_FACTOR / 100) / 10);
}

const DEFAULT_CORNER_RADIUS_PX = 10;
const DEFAULT_LANE_SPACING_PX = 4;
const DEFAULT_OVERHEAD_TRAY_GAP_PX = 5;
const DEFAULT_MAX_DUCT_LANES = 9;
const DEFAULT_MAX_OVERHEAD_LANES = 16;
const DEFAULT_DIRECT_CURVE_SEGMENTS = 12;
const DEFAULT_CORNER_SEGMENTS = 4;

const NAMED_COLORS: Readonly<Record<string, number>> = {
  blue: 0x3b82f6,
  green: 0x22c55e,
  yellow: 0xeab308,
  red: 0xef4444,
  orange: 0xf97316,
  purple: 0xa855f7,
  violet: 0x8b5cf6,
  black: 0x1e293b,
  white: 0xf8fafc,
  cyan: 0x06b6d4,
  aqua: 0x22d3ee,
  gray: 0x64748b,
  grey: 0x64748b,
  pink: 0xec4899,
  magenta: 0xd946ef,
  teal: 0x14b8a6,
  amber: 0xf59e0b,
};

/**
 * Canonical port lookup key matching Spatial WorldGeometryIndex (`${deviceInstanceId}::${portId}`).
 */
export function makeEndpointKey(deviceInstanceId: string, portId: string): string {
  return `${deviceInstanceId}::${portId}`;
}

/**
 * Parse a CSS hex string (`#rgb`, `#rrggbb`, `#rrggbbaa`, `0xrrggbb`) or standard
 * telecom color name into a packed 24-bit unsigned integer `0xRRGGBB`.
 */
export function parseHexColorToUint32(
  hex: string,
  fallback: number = DEFAULT_CABLE_COLOR
): number {
  const safeFallback = Number.isFinite(fallback)
    ? (Math.trunc(fallback) & 0xffffff) >>> 0
    : DEFAULT_CABLE_COLOR;

  if (typeof hex !== 'string') return safeFallback;
  const trimmed = hex.trim();
  if (trimmed.length === 0) return safeFallback;

  const lower = trimmed.toLowerCase();
  const named = NAMED_COLORS[lower];
  if (named !== undefined) return named;

  let raw = lower;
  if (raw.startsWith('#')) {
    raw = raw.slice(1);
  } else if (raw.startsWith('0x')) {
    raw = raw.slice(2);
  }

  // Expand 3-digit or 4-digit hex shorthand (#rgb / #rgba)
  if (raw.length === 3 || raw.length === 4) {
    const r = raw[0]!;
    const g = raw[1]!;
    const b = raw[2]!;
    raw = `${r}${r}${g}${g}${b}${b}`;
  } else if (raw.length === 8) {
    // Strip alpha channel from #rrggbbaa
    raw = raw.slice(0, 6);
  }

  if (raw.length !== 6) return safeFallback;

  let value = 0;
  for (let i = 0; i < 6; i++) {
    const code = raw.charCodeAt(i);
    let digit: number;
    if (code >= 48 && code <= 57) {
      digit = code - 48; // 0-9
    } else if (code >= 97 && code <= 102) {
      digit = code - 87; // a-f
    } else {
      return safeFallback;
    }
    value = (value << 4) | digit;
  }

  return (value & 0xffffff) >>> 0;
}

/**
 * Convert a CableCategory string into the binary uint8 category code:
 * 0=copper, 1=fiber, 2=dac, 3=power
 */
export function getCableCategoryCode(category: CableCategory | string): CableCategoryCode {
  switch (category) {
    case 'fiber':
      return CABLE_CATEGORY_CODE.fiber;
    case 'dac':
      return CABLE_CATEGORY_CODE.dac;
    case 'power':
      return CABLE_CATEGORY_CODE.power;
    case 'copper':
    default:
      return CABLE_CATEGORY_CODE.copper;
  }
}

/**
 * Extract the underlying ArrayBuffers of a PackedCableGeometry for zero-copy
 * Web Worker `postMessage(..., transfer)` transfer.
 */
export function getPackedGeometryTransferables(
  geometry: PackedCableGeometry
): Transferable[] {
  const candidates: ArrayBufferLike[] = [
    geometry.vertices.buffer,
    geometry.vertexOffsets.buffer,
    geometry.vertexCounts.buffer,
    geometry.colors.buffer,
    geometry.bounds.buffer,
    geometry.lengthMeters.buffer,
    geometry.categoryCodes.buffer,
    ...(geometry.physical?[geometry.physical.buffer]:[]),
  ];
  const transferables: Transferable[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const buf = candidates[i];
    if (buf instanceof ArrayBuffer) {
      transferables.push(buf);
    }
  }
  return transferables;
}

interface LaneInterval {
  min: number;
  max: number;
}

/**
 * Lightweight greedy interval-coloring lane allocator.
 * Guarantees overlapping parallel cables in the same duct or overhead tray receive
 * distinct lane indices, while non-overlapping spans cleanly reuse lane 0.
 */
class LaneAllocator {
  private readonly lanesByChannel = new Map<string, LaneInterval[][]>();
  private readonly maxLanes: number;
  private readonly padding: number;

  constructor(maxLanes: number, padding: number) {
    this.maxLanes = Math.max(1, maxLanes);
    this.padding = padding;
  }

  public allocate(channelKey: string, a: number, b: number): number {
    const min = Math.min(a, b) - this.padding;
    const max = Math.max(a, b) + this.padding;

    let lanes = this.lanesByChannel.get(channelKey);
    if (!lanes) {
      lanes = [];
      this.lanesByChannel.set(channelKey, lanes);
    }

    let bestLane = 0;
    let bestOverlap = Number.POSITIVE_INFINITY;

    for (let laneIdx = 0; laneIdx < lanes.length; laneIdx++) {
      const intervals = lanes[laneIdx]!;
      let overlaps = 0;
      for (let j = 0; j < intervals.length; j++) {
        const iv = intervals[j]!;
        if (min <= iv.max && max >= iv.min) {
          overlaps++;
          if (overlaps >= bestOverlap) break;
        }
      }
      if (overlaps === 0) {
        intervals.push({ min, max });
        return laneIdx;
      }
      if (overlaps < bestOverlap) {
        bestOverlap = overlaps;
        bestLane = laneIdx;
      }
    }

    if (lanes.length < this.maxLanes) {
      const newLane = lanes.length;
      lanes.push([{ min, max }]);
      return newLane;
    }

    lanes[bestLane]!.push({ min, max });
    return bestLane;
  }
}

/**
 * Centered alternating duct lane offsets: 0, +s, -s, +2s, -2s, +3s, -3s, ...
 */
function centeredLaneOffset(laneIdx: number, spacingPx: number): number {
  if (laneIdx <= 0) return 0;
  const step = Math.ceil(laneIdx / 2);
  return (laneIdx % 2 === 1 ? step : -step) * spacingPx;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function resolveEndpoint(
  endpointsByKey: Record<string, CableEndpointGeometry>,
  explicitKey: string | undefined,
  ref: CableRouteItem['from']
): CableEndpointGeometry | undefined {
  if (explicitKey) {
    const direct = endpointsByKey[explicitKey];
    if (direct) return direct;
  }
  if (ref) {
    const canonicalKey = makeEndpointKey(ref.deviceInstanceId, ref.portId);
    const byCanonical = endpointsByKey[canonicalKey];
    if (byCanonical) return byCanonical;
    if (ref.rackId) {
      const byRackKey = endpointsByKey[`${ref.rackId}::${canonicalKey}`];
      if (byRackKey) return byRackKey;
    }
  }
  return undefined;
}

/**
 * Dynamic float32 vertex accumulator with inline AABB & EIA-310-D length metrology.
 */
class PackedVertexWriter {
  public buffer: Float32Array;
  public floatLength = 0;

  // Per-cable active state
  public cableStartVertex = 0;
  public cableVertexCount = 0;
  public minX = 0;
  public minY = 0;
  public maxX = 0;
  public maxY = 0;
  public totalMm = 0;
  public trayMm = 0;
  public minimumRadius = Infinity;
  public designRadius = 0;

  private lastX = 0;
  private lastY = 0;

  constructor(initialFloats: number) {
    this.buffer = new Float32Array(Math.max(256, initialFloats));
  }

  public beginCable(target?:number): void {
    this.trayMm=0;
    this.minimumRadius=Infinity;
    this.designRadius=target && Number.isFinite(target) && target>0 ? target : 0;
    this.cableStartVertex = this.floatLength >>> 1;
    this.cableVertexCount = 0;
    this.minX = Number.POSITIVE_INFINITY;
    this.minY = Number.POSITIVE_INFINITY;
    this.maxX = Number.NEGATIVE_INFINITY;
    this.maxY = Number.NEGATIVE_INFINITY;
    this.totalMm = CONNECTOR_ALLOWANCE_MM;
    this.lastX = 0;
    this.lastY = 0;
  }

  public pushPoint(rawX: number, rawY: number): void {
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return;
    const x = Math.fround(rawX);
    const y = Math.fround(rawY);

    if (this.cableVertexCount > 0) {
      const dx = x - this.lastX;
      const dy = y - this.lastY;
      if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) {
        return;
      }
      const dxMm = dx * MM_PER_PX_X;
      const dyMm = dy * MM_PER_PX_Y;
      this.totalMm += Math.sqrt(dxMm * dxMm + dyMm * dyMm);
    }

    if (this.floatLength + 2 > this.buffer.length) {
      const next = new Float32Array(this.buffer.length * 2);
      next.set(this.buffer);
      this.buffer = next;
    }

    this.buffer[this.floatLength] = x;
    this.buffer[this.floatLength + 1] = y;
    this.floatLength += 2;
    this.cableVertexCount++;

    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;

    this.lastX = x;
    this.lastY = y;
  }

  /**
   * Append a polyline defined by `pointCount` (x, y) pairs stored in `waypoints`,
   * applying smooth quadratic Bézier corner fillets at every interior turn.
   */
  public pushFilletedPolyline(
    waypoints: Float64Array,
    pointCount: number,
    cornerRadiusPx: number,
    cornerSegments: number,
    trayLeg = -1
  ): void {
    if (pointCount <= 0) return;

    this.pushPoint(waypoints[0]!, waypoints[1]!);
    if (pointCount === 1) return;

    for (let i = 1; i < pointCount - 1; i++) {
      const prevX = waypoints[(i - 1) * 2]!;
      const prevY = waypoints[(i - 1) * 2 + 1]!;
      const currX = waypoints[i * 2]!;
      const currY = waypoints[i * 2 + 1]!;
      const nextX = waypoints[(i + 1) * 2]!;
      const nextY = waypoints[(i + 1) * 2 + 1]!;

      if(i===trayLeg)this.trayMm=Math.abs(nextX-currX)*MM_PER_PX_X;
      const v1x = currX - prevX;
      const v1y = currY - prevY;
      const len1 = Math.sqrt(v1x * v1x + v1y * v1y);

      const v2x = nextX - currX;
      const v2y = nextY - currY;
      const len2 = Math.sqrt(v2x * v2x + v2y * v2y);

      if (len1 < 1e-3 || len2 < 1e-3) {
        continue;
      }

      const u1x = v1x / len1;
      const u1y = v1y / len1;
      const u2x = v2x / len2;
      const u2y = v2y / len2;

      // Skip fillet if segments are collinear
      const dot = u1x * u2x + u1y * u2y;
      // Orthogonal corners with a specified limit use true circular arcs in mm.
      // A shared leg reserves half for each turn. An end leg can use its full length.
      if(this.designRadius && Math.abs(dot)<1e-8){
        const sx=u1x?MM_PER_PX_X:MM_PER_PX_Y,sy=u2x?MM_PER_PX_X:MM_PER_PX_Y;
        const r=Math.min(Math.max(this.designRadius,cornerRadiusPx*MM_PER_PX_X),
          len1*sx*(i===1?1:.5),len2*sy*(i===pointCount-2?1:.5));
        if(trayLeg>0&&(i===trayLeg||i===trayLeg+1))this.trayMm-=r;
        this.minimumRadius=Math.min(this.minimumRadius,r);
        const px=currX-u1x*r/sx,py=currY-u1y*r/sx;
        this.pushPoint(px,py);
        const entry=this.totalMm;
        for(let s=1;s<=cornerSegments;s++){
          const angle=s*Math.PI/(2*cornerSegments);
          const a=Math.sin(angle)*r/sx,b=(1-Math.cos(angle))*r/sy;
          this.pushPoint(px+u1x*a+u2x*b,py+u1y*a+u2y*b);
        }
        this.totalMm=entry+Math.PI*r/2;
        continue;
      }
      const radius = Math.min(cornerRadiusPx, len1 * 0.45, len2 * 0.45);
      if (radius < 0.75 || dot > 0.999) {
        if(dot<=.999)this.minimumRadius=0;
        this.pushPoint(currX, currY);
        continue;
      }

      if(trayLeg>0&&(i===trayLeg||i===trayLeg+1))this.trayMm-=radius*MM_PER_PX_X;
      // For quadratic legs A and B the radius is 2 |A+t(B-A)|³ / |A×B|.
      // The routing skeleton is axis-aligned, so the minimum has a constant scale.
      this.minimumRadius=Math.min(this.minimumRadius,dot<-.999?0:radius*QUADRATIC_RADIUS_SCALE);
      const startX = currX - u1x * radius;
      const startY = currY - u1y * radius;
      const endX = currX + u2x * radius;
      const endY = currY + u2y * radius;

      for (let s = 0; s <= cornerSegments; s++) {
        const t = s / cornerSegments;
        const mt = 1 - t;
        const qx = mt * mt * startX + 2 * mt * t * currX + t * t * endX;
        const qy = mt * mt * startY + 2 * mt * t * currY + t * t * endY;
        this.pushPoint(qx, qy);
      }
    }

    const lastIdx = (pointCount - 1) * 2;
    this.pushPoint(waypoints[lastIdx]!, waypoints[lastIdx + 1]!);
  }

  /**
   * Append a smooth quadratic sag curve dipping downward (+Y) below the chord.
   */
  public pushDirectSagCurve(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    segments: number
  ): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const midX = (x1 + x2) * 0.5;
    const midY = (y1 + y2) * 0.5;
    const sag = Math.min(140, Math.max(18, dist * 0.18 + Math.abs(dx) * 0.12));
    const ctrlX = midX;
    const ctrlY = midY + sag;
    const horizontal=Math.abs(dx)*MM_PER_PX_X;
    const vertical=Math.max(0,Math.abs(dy)-2*sag)*MM_PER_PX_Y;
    if(horizontal>0)this.minimumRadius=Math.hypot(horizontal,vertical)**3/(4*sag*MM_PER_PX_Y*horizontal);
    else if(!vertical)this.minimumRadius=0;

    for (let s = 0; s <= segments; s++) {
      const t = s / segments;
      const mt = 1 - t;
      const px = mt * mt * x1 + 2 * mt * t * ctrlX + t * t * x2;
      const py = mt * mt * y1 + 2 * mt * t * ctrlY + t * t * y2;
      this.pushPoint(px, py);
    }
  }

  public finalizeLengthMeters(): number {
    const rawMeters = (this.totalMm / 1000) * SLACK_FACTOR;
    const rounded = Math.round(rawMeters * 10) / 10;
    return Math.max(MIN_LENGTH_METERS, rounded);
  }

  public toTrimmedFloat32Array(): Float32Array {
    if (this.floatLength === this.buffer.length) {
      return this.buffer;
    }
    return this.buffer.slice(0, this.floatLength);
  }
}

/**
 * Route all valid cables into tightly packed typed arrays for GPU batching
 * and O(log N) spatial R-tree hit-testing.
 *
 * - Dangling cables with missing or non-finite endpoints are skipped cleanly.
 * - Pure deterministic computation with zero DOM / PixiJS dependencies.
 */
export function routeCablesPacked(input: CableRouteInput): PackedCableGeometry {
  const cables = input.cables;
  const endpointsByKey = input.endpointsByKey;
  const opts = input.options;

  const directSegments = clampInt(
    opts?.curveSegments ?? DEFAULT_DIRECT_CURVE_SEGMENTS,
    2,
    64
  );
  const cornerSegments = clampInt(
    opts?.curveSegments !== undefined
      ? Math.min(opts.curveSegments, 8)
      : DEFAULT_CORNER_SEGMENTS,
    2,
    16
  );
  const laneSpacingPx = Math.max(
    1,
    finiteOr(opts?.laneSpacingPx ?? DEFAULT_LANE_SPACING_PX, DEFAULT_LANE_SPACING_PX)
  );
  const overheadTrayGapPx = Math.max(
    1,
    finiteOr(
      opts?.overheadTrayGapPx ?? DEFAULT_OVERHEAD_TRAY_GAP_PX,
      DEFAULT_OVERHEAD_TRAY_GAP_PX
    )
  );
  const defaultRadius = Math.max(
    0,
    finiteOr(opts?.cornerRadiusPx ?? DEFAULT_CORNER_RADIUS_PX, DEFAULT_CORNER_RADIUS_PX)
  );
  const maxDuctLanes = clampInt(opts?.maxDuctLanes ?? DEFAULT_MAX_DUCT_LANES, 1, 32);
  const maxOverheadLanes = clampInt(
    opts?.maxOverheadLanes ?? DEFAULT_MAX_OVERHEAD_LANES,
    1,
    64
  );
  const bundled = Boolean(opts?.bundled);

  const maxCount = cables.length;
  const vertexOffsets = new Uint32Array(maxCount);
  const vertexCounts = new Uint32Array(maxCount);
  const colors = new Uint32Array(maxCount);
  const bounds = new Float32Array(maxCount * 4);
  const lengthMeters = new Float32Array(maxCount);
  const physical = new Float32Array(maxCount*7);
  const categoryCodes = new Uint8Array(maxCount);
  const cableIds: string[] = [];
  const rackIds: string[] = [];
  const continuations = new Set<number>();

  // Pre-allocate ~16 vertices (32 floats) per cable
  const writer = new PackedVertexWriter(maxCount * 32);
  const ductLanes = new LaneAllocator(maxDuctLanes, 4);
  const overheadLanes = new LaneAllocator(maxOverheadLanes, 6);
  const channelBundleSlots = new Map<string, Map<string, { slot: number; count: number }>>();
  const nextBundleSlot = (channelKey: string, bundleKey: string, maxSlots: number) => {
    let slots = channelBundleSlots.get(channelKey);
    if (!slots) {
      slots = new Map();
      channelBundleSlots.set(channelKey, slots);
    }
    let entry = slots.get(bundleKey);
    if (!entry) {
      entry = { slot: maxSlots > 0 ? slots.size % maxSlots : slots.size, count: 0 };
      slots.set(bundleKey, entry);
    }
    const memberIdx = entry.count++;
    return { slot: entry.slot, memberIdx };
  };
  const allocateDuctX = (channelKey: string, baseDuctX: number, a: number, b: number, bundleKey?: string): number => {
    if (bundled && bundleKey) {
      const { slot, memberIdx } = nextBundleSlot(channelKey, bundleKey, 3);
      return baseDuctX + centeredLaneOffset(slot, 12) + centeredLaneOffset(memberIdx % 5, 2.2);
    }
    return baseDuctX + centeredLaneOffset(ductLanes.allocate(channelKey, a, b), laneSpacingPx);
  };
  const allocateTrayY = (channelKey: string, baseTrayY: number, a: number, b: number, bundleKey?: string): number => {
    if (bundled && bundleKey) {
      const { slot, memberIdx } = nextBundleSlot(channelKey, bundleKey, 0);
      return baseTrayY - slot * 14 - (memberIdx % 5) * 2.2;
    }
    return baseTrayY - overheadLanes.allocate(channelKey, a, b) * overheadTrayGapPx;
  };

  // Reusable scratch buffer for up to 8 (x, y) waypoints
  const waypoints = new Float64Array(16);
  // Keep the lead vertical at the socket X until it reaches the guide row.
  function appendGuide(n: number, x: number, y: number, row: number, reverse: boolean) {
    waypoints[n++] = x;
    waypoints[n++] = reverse ? row : y;
    if (row !== y) {
      waypoints[n++] = x;
      waypoints[n++] = reverse ? y : row;
    }
    return n;
  }

  let routedCount = 0;

  for (let i = 0; i < maxCount; i++) {
    const cable = cables[i];
    if (!cable) continue;

    const cornerRadiusPx=Math.max(defaultRadius,finiteOr(cable.minimumBendMm??0,0)/MM_PER_PX_X);
    const epA = resolveEndpoint(endpointsByKey, cable.fromKey, cable.from);
    const epB = cable.continuation ? epA : resolveEndpoint(endpointsByKey, cable.toKey, cable.to);
    if (!epA || !epB) continue;

    const x1 = epA.x;
    const y1 = epA.y;
    const x2 = epB.x;
    const y2 = epB.y;
    if (
      !Number.isFinite(x1) ||
      !Number.isFinite(y1) ||
      !Number.isFinite(x2) ||
      !Number.isFinite(y2)
    ) {
      continue;
    }

    const isInterRack = epA.rackId !== epB.rackId;
    writer.beginCable(cable.minimumBendMm);
    let signA=0,signB=0;

    if (cable.continuation) {
      // Only the visible leg belongs to this projection. Do not synthesize a hidden port.
      const row = epA.guideY ?? y1;
      const n = appendGuide(0,x1,y1,row,false);
      waypoints[n] = cable.ductSide==='left' || (cable.ductSide!=='right' && x1 < epA.rackX + epA.rackWidth/2)
        ? epA.leftDuctX : epA.rightDuctX;
      waypoints[n+1] = row;
      writer.pushFilletedPolyline(waypoints,n/2+1,cornerRadiusPx,cornerSegments);
      continuations.add(routedCount);
    } else if (cable.routingStyle === 'direct') {
      writer.pushDirectSagCurve(x1, y1, x2, y2, directSegments);
    } else if (isInterRack) {
      // Inter-rack structured overhead ladder-tray routing
      const rackWidthA = finiteOr(epA.rackWidth, 634);
      const rackXA = finiteOr(epA.rackX, x1 - rackWidthA * 0.5);
      const leftDuctXA = finiteOr(epA.leftDuctX, rackXA + 26);
      const rightDuctXA = finiteOr(epA.rightDuctX, rackXA + rackWidthA - 26);
      const topTrayYA = finiteOr(epA.topTrayY, -40);

      const rackWidthB = finiteOr(epB.rackWidth, 634);
      const rackXB = finiteOr(epB.rackX, x2 - rackWidthB * 0.5);
      const leftDuctXB = finiteOr(epB.leftDuctX, rackXB + 26);
      const rightDuctXB = finiteOr(epB.rightDuctX, rackXB + rackWidthB - 26);
      const topTrayYB = finiteOr(epB.topTrayY, -40);

      let sideA: 'left' | 'right';
      let sideB: 'left' | 'right';
      if (cable.ductSide === 'left') {
        sideA = 'left';
        sideB = 'left';
      } else if (cable.ductSide === 'right') {
        sideA = 'right';
        sideB = 'right';
      } else if (rackXB > rackXA) {
        sideA = 'right';
        sideB = 'left';
      } else if (rackXB < rackXA) {
        sideA = 'left';
        sideB = 'right';
      } else {
        sideA = Math.abs(x1 - leftDuctXA) <= Math.abs(x1 - rightDuctXA) ? 'left' : 'right';
        sideB = Math.abs(x2 - leftDuctXB) <= Math.abs(x2 - rightDuctXB) ? 'left' : 'right';
      }

      signA=sideA==='left'?-1:1;signB=sideB==='left'?-1:1;
      const baseDuctXA = sideA === 'left' ? leftDuctXA : rightDuctXA;
      const baseDuctXB = sideB === 'left' ? leftDuctXB : rightDuctXB;
      const baseTrayY = Math.min(topTrayYA, topTrayYB);

      const rowA = finiteOr(epA.guideY ?? y1, y1);
      const rowB = finiteOr(epB.guideY ?? y2, y2);
      const ductXA = allocateDuctX(`${epA.rackId}:${sideA}`, baseDuctXA, rowA, baseTrayY, cable.bundleKey);
      const ductXB = allocateDuctX(`${epB.rackId}:${sideB}`, baseDuctXB, rowB, baseTrayY, cable.bundleKey);

      const trayY = allocateTrayY('overhead-tray', baseTrayY, ductXA, ductXB, cable.bundleKey);

      // Optional guide rows lead into the risers without changing either port.
      let n = appendGuide(0,x1,y1,rowA,false);
      waypoints[n++] = ductXA;
      waypoints[n++] = rowA;
      const trayLeg=n/2;
      waypoints[n++] = ductXA;
      waypoints[n++] = trayY;
      waypoints[n++] = ductXB;
      waypoints[n++] = trayY;
      waypoints[n++] = ductXB;
      waypoints[n++] = rowB;
      n = appendGuide(n,x2,y2,rowB,true);
      writer.pushFilletedPolyline(waypoints, n / 2, cornerRadiusPx, cornerSegments,trayLeg);
    } else {
      // Intra-rack structured routing via left or right vertical duct
      const rackWidth = finiteOr(epA.rackWidth, 634);
      const rackX = finiteOr(epA.rackX, (x1 + x2) * 0.5 - rackWidth * 0.5);
      const leftDuctX = finiteOr(epA.leftDuctX, rackX + 26);
      const rightDuctX = finiteOr(epA.rightDuctX, rackX + rackWidth - 26);

      let side: 'left' | 'right';
      if (cable.ductSide === 'left') {
        side = 'left';
      } else if (cable.ductSide === 'right') {
        side = 'right';
      } else {
        const midX = (x1 + x2) * 0.5;
        side = Math.abs(midX - leftDuctX) <= Math.abs(midX - rightDuctX) ? 'left' : 'right';
      }

      signA=signB=side==='left'?-1:1;
      const baseDuctX = side === 'left' ? leftDuctX : rightDuctX;
      const ductX = allocateDuctX(`${epA.rackId}:${side}`, baseDuctX, y1, y2, cable.bundleKey);
      const laneIdx = bundled && cable.bundleKey ? 0 : Math.abs(Math.round((ductX - baseDuctX) / laneSpacingPx));

      const orgYs = cable.organizerYs;
      if (orgYs && orgYs.length > 0 && Number.isFinite(orgYs[0]) && Number.isFinite(orgYs[orgYs.length - 1])) {
        const entryY = orgYs[0]!;
        const exitY = orgYs[orgYs.length - 1]!;
        if (!cable.viaSideDuct && Math.abs(entryY - exitY) < 0.5) {
          // Direct-type organizer (brush / metal ring / duct): port -> row -> port.
          waypoints[0] = x1;
          waypoints[1] = y1;
          waypoints[2] = x1;
          waypoints[3] = entryY;
          waypoints[4] = x2;
          waypoints[5] = entryY;
          waypoints[6] = x2;
          waypoints[7] = y2;
          writer.pushFilletedPolyline(waypoints, 4, cornerRadiusPx, cornerSegments);
        } else {
          let n = appendGuide(0,x1,y1,entryY,false);
          waypoints[n++] = ductX;
          waypoints[n++] = entryY;
          waypoints[n++] = ductX;
          waypoints[n++] = exitY;
          n = appendGuide(n,x2,y2,exitY,true);
          writer.pushFilletedPolyline(waypoints,n/2,cornerRadiusPx,cornerSegments);
        }
      } else if (Math.abs(y1 - y2) < 1) {
        // Same-U structured loop via side duct without collinear overlap
        const loopOffset = 8 + (laneIdx % 4) * 3;
        const returnY = y2 + loopOffset;
        waypoints[0] = x1;
        waypoints[1] = y1;
        waypoints[2] = ductX;
        waypoints[3] = y1;
        waypoints[4] = ductX;
        waypoints[5] = returnY;
        waypoints[6] = x2;
        waypoints[7] = returnY;
        waypoints[8] = x2;
        waypoints[9] = y2;
        writer.pushFilletedPolyline(waypoints, 5, Math.min(cornerRadiusPx, loopOffset * 0.45), cornerSegments);
      } else {
        // Standard 4-waypoint port -> vertical duct -> target U -> port
        waypoints[0] = x1;
        waypoints[1] = y1;
        waypoints[2] = ductX;
        waypoints[3] = y1;
        waypoints[4] = ductX;
        waypoints[5] = y2;
        waypoints[6] = x2;
        waypoints[7] = y2;
        writer.pushFilletedPolyline(waypoints, 4, cornerRadiusPx, cornerSegments);
      }
    }

    // Ensure degenerate single-point cables still emit a valid 2-vertex segment
    if (writer.cableVertexCount === 1) {
      writer.pushPoint(x2 + 0.01, y2);
    }

    if (writer.cableVertexCount < 2) {
      continue;
    }

    vertexOffsets[routedCount] = writer.cableStartVertex;
    vertexCounts[routedCount] = writer.cableVertexCount;
    colors[routedCount] = parseHexColorToUint32(cable.color);

    const bIdx = routedCount * 4;
    bounds[bIdx] = writer.minX;
    bounds[bIdx + 1] = writer.minY;
    bounds[bIdx + 2] = writer.maxX;
    bounds[bIdx + 3] = writer.maxY;

    const m=epA.anchor&&epB.anchor&&!cable.continuation?
      measureRoute(epA.anchor,epB.anchor,cable,signA,signB):undefined;
    const j=routedCount*7;
    physical[j]=m?.pathMm??writer.totalMm-CONNECTOR_ALLOWANCE_MM;
    lengthMeters[routedCount]=m?allowances(physical[j]!,cable.allowance).meters:writer.finalizeLengthMeters();
    physical[j+1]=m?(cable.routingStyle==='direct'?NaN:m.radiusMm):writer.minimumRadius;
    physical[j+2]=m?.trayMm??Math.max(0,writer.trayMm);
    physical[j+3]=m?.horizontalMm??0;
    physical[j+4]=m?.verticalMm??0;
    physical[j+5]=m?.depthMm??0;
    physical[j+6]=m?.trimMm??0;
    categoryCodes[routedCount] = getCableCategoryCode(cable.category);
    cableIds.push(cable.id);
    rackIds.push(isInterRack ? 'inter-rack' : epA.rackId);

    routedCount++;
  }

  const trimmedVertices = writer.toTrimmedFloat32Array();

  if (routedCount === maxCount) {
    return {
      vertices: trimmedVertices,
      continuations,
      vertexOffsets,
      vertexCounts,
      colors,
      bounds,
      lengthMeters,
      physical,
      categoryCodes,
      cableIds,
      rackIds,
    };
  }

  // Tightly slice metadata buffers when dangling cables were skipped
  return {
    vertices: trimmedVertices,
    continuations,
    vertexOffsets: vertexOffsets.slice(0, routedCount),
    vertexCounts: vertexCounts.slice(0, routedCount),
    colors: colors.slice(0, routedCount),
    bounds: bounds.slice(0, routedCount * 4),
    physical: physical.slice(0,routedCount*7),
    lengthMeters: lengthMeters.slice(0, routedCount),
    categoryCodes: categoryCodes.slice(0, routedCount),
    cableIds,
    rackIds,
  };
}
