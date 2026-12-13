// ============================================================================
// Pure TypeScript Cable Routing & Packed Geometry Contracts
// ZERO DOM / PixiJS dependencies — safe for Web Workers & Node tests
// ============================================================================

import type { CableCategory, CableRoutingStyle } from '../../core/types';

/**
 * Packed binary cable geometry contract shared 1:1 with CableBatchRenderer
 * and SpatialRTree polyline hit-testing.
 *
 * Every typed array is tightly packed (byteOffset === 0, exact byteLength)
 * so all buffers can be transferred zero-copy across a Web Worker boundary.
 */
export interface PackedCableGeometry {
  /** Interleaved [x0, y0, x1, y1, ...] world-space polyline vertices */
  vertices: Float32Array;
  /** Start vertex index (multiply by 2 for vertices[]) for cable i */
  vertexOffsets: Uint32Array;
  /** Number of vertices for cable i */
  vertexCounts: Uint32Array;
  /** Packed 0xRRGGBB uint32 stroke color per cable i */
  colors: Uint32Array;
  /** World-space AABB [minX, minY, maxX, maxY] per cable i (length = cableCount * 4) */
  bounds: Float32Array;
  /** Physical length in meters per cable i */
  lengthMeters: Float32Array;
  /** Seven values per run, see readMetrics, in physical millimetres in mm. Infinity = straight. */
  physical?: Float32Array;
  /** 0=copper, 1=fiber, 2=dac, 3=power */
  categoryCodes: Uint8Array;
  /** Cable IDs aligned by index i */
  cableIds: string[];
  /** Primary rackId for rack-level frustum grouping, or 'inter-rack' if endpoints are in different racks */
  rackIds: string[];
  /** Indices that end at a side duct on this face. */
  continuations?: Set<number>;
}

export const CABLE_CATEGORY_CODE = {
  copper: 0,
  fiber: 1,
  dac: 2,
  power: 3,
} as const;

export type CableCategoryCode =
  (typeof CABLE_CATEGORY_CODE)[keyof typeof CABLE_CATEGORY_CODE];

export type CableDuctSide = 'auto' | 'left' | 'right';
export type CableViewMode = 'realistic' | 'schematic' | 'bundled' | 'hidden';

/** Plain serializable world-space geometry for a single port endpoint */
export interface CableEndpointGeometry {
  anchor?:import('./measureRoute').Anchor;
  /** Horizontal guide before the inter-rack riser. */
  guideY?: number;
  x: number;
  y: number;
  rackId: string;
  rackX: number;
  rackWidth: number;
  rackHeight: number;
  topTrayY: number;
  leftDuctX: number;
  rightDuctX: number;
}

/** Endpoint reference compatible with Core CableEndpoint */
export interface CableRouteEndpointRef {
  rackId?: string;
  deviceInstanceId: string;
  portId: string;
  face?: 'front' | 'rear';
}

/**
 * Plain serializable cable routing descriptor.
 * Accepts either explicit `fromKey`/`toKey` (`${deviceInstanceId}::${portId}`)
 * or Core `CableRun`-compatible `from`/`to` endpoint objects.
 */
export interface CableRouteItem {
  minimumBendMm?:number;
  rowsMm?:readonly [number,number];
  allowance?:Record<string,number|undefined>;
  trayRiseMm?:number;
  traySpanMm?:number;
  id: string;
  continuation?: boolean;
  fromKey?: string;
  toKey?: string;
  from?: CableRouteEndpointRef;
  to?: CableRouteEndpointRef;
  color: string;
  category: CableCategory;
  routingStyle: CableRoutingStyle;
  ductSide?: CableDuctSide;
  /** Optional world-space Y coordinates of horizontal organizers to route through */
  organizerYs?: readonly number[];
  /**
   * D-ring organizers must reach the rack side channel even when both organizer
   * rows are identical. Brush / metal-ring / duct organizers route directly.
   */
  viaSideDuct?: boolean;
  bundleKey?: string;
}

export interface CableRouteOptions {
  /** Polyline segments per curved arc (direct sag curve or corner fillets) */
  curveSegments?: number;
  /** Horizontal spacing in world px between parallel vertical duct lanes */
  laneSpacingPx?: number;
  /** Vertical spacing in world px between parallel overhead ladder-tray lanes */
  overheadTrayGapPx?: number;
  /** Corner fillet radius in world px for orthogonal structured turns */
  cornerRadiusPx?: number;
  /** Maximum distinct parallel lanes per vertical duct */
  maxDuctLanes?: number;
  /** Maximum distinct parallel lanes on the overhead ladder tray */
  maxOverheadLanes?: number;
  /** Collapse bundled runs onto shared duct/tray lanes and organizer centerlines */
  bundled?: boolean;
}

/** Compact, structured-clone-friendly routing payload for main thread or Web Worker */
export interface CableRouteInput {
  cables: readonly CableRouteItem[];
  endpointsByKey: Record<string, CableEndpointGeometry>;
  options?: CableRouteOptions;
}

export interface CableWorkerRequest {
  type: 'ROUTE_CABLES';
  requestId: number;
  input: CableRouteInput;
}

export interface CableWorkerSuccessResponse {
  type: 'ROUTE_RESULT';
  requestId: number;
  geometry: PackedCableGeometry;
  elapsedMs: number;
}

export interface CableWorkerErrorResponse {
  type: 'ROUTE_ERROR';
  requestId: number;
  error: string;
}

export type CableWorkerResponse =
  | CableWorkerSuccessResponse
  | CableWorkerErrorResponse;
