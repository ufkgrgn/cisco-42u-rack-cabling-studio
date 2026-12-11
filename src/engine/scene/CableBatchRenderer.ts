// ============================================================================
// CableBatchRenderer: PixiJS v8 Rack-Grouped Batched GPU Cable Renderer
// Renders up to 5,000+ routed cables from flat TypedArrays with:
//   - Per-rack (+ 'inter-rack') Graphics batches grouped by stroke color/width
//   - O(1) per-rack AABB frustum culling
//   - Zero-rebuild LOD clarity/alpha transitions
//   - O(1) hovered/selected cable glow overlay without touching base batches
// ============================================================================

import { Container, DestroyOptions, Graphics } from 'pixi.js';
import { LODTier } from './types';

/**
 * Structural binary geometry contract matching PackedCableGeometry 1:1.
 * - `vertices`: Interleaved [x0, y0, x1, y1, ...] world-space polyline vertices
 * - `vertexOffsets`: Start vertex index (multiply by 2 for `vertices[]`) per cable i
 * - `vertexCounts`: Number of vertices for cable i
 * - `colors`: Packed 0xRRGGBB uint32 stroke color per cable i
 * - `bounds`: World-space AABB [minX, minY, maxX, maxY] per cable i (length = cableCount * 4)
 * - `lengthMeters`: Physical length in meters per cable i
 * - `categoryCodes`: 0=copper, 1=fiber, 2=dac, 3=power
 * - `cableIds`: Cable IDs aligned by index i
 * - `rackIds`: Primary rackId per cable i, or 'inter-rack' for cross-rack runs
 */
export interface CableRenderBatchData {
  vertices: Float32Array;
  vertexOffsets: Uint32Array;
  vertexCounts: Uint32Array;
  colors: Uint32Array;
  bounds: Float32Array;
  lengthMeters: Float32Array;
  categoryCodes: Uint8Array;
  cableIds: string[];
  rackIds: string[];
}

export interface CableViewportBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CableBatchRenderStats {
  totalCables: number;
  visibleBatches: number;
  totalBatches: number;
  drawVertices: number;
}

interface RackCableBatch {
  rackId: string;
  graphics: Graphics;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cableCount: number;
  vertexCount: number;
  strokeBuckets: number;
}

interface RackAccumulation {
  rackId: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cableCount: number;
  vertexCount: number;
  /** Bucketed by (color * 4 + widthClass) to minimize GPU stroke draw calls */
  buckets: Map<number, number[]>;
}

const INTER_RACK_KEY = 'inter-rack';

const LOD_ALPHA: Readonly<Record<LODTier, number>> = {
  [LODTier.OVERVIEW]: 0.45,
  [LODTier.STANDARD]: 0.9,
  [LODTier.DETAILED]: 1.0,
};

function getWidthClassForCategory(categoryCode: number): number {
  switch (categoryCode) {
    case 3: // power
      return 2;
    case 2: // dac
      return 1;
    case 1: // fiber
    case 0: // copper
    default:
      return 0;
  }
}

function getStrokeWidthForClass(widthClass: number): number {
  switch (widthClass) {
    case 2:
      return 3.0;
    case 1:
      return 2.4;
    default:
      return 2.0;
  }
}

export class CableBatchRenderer extends Container {
  public readonly batchLayer: Container;
  public readonly overlayGraphics: Graphics;

  private _data: CableRenderBatchData | null = null;
  private _cableIndexById = new Map<string, number>();
  private _batches = new Map<string, RackCableBatch>();
  private _currentLOD: LODTier = LODTier.STANDARD;
  private _lastViewport: CableViewportBounds | null = null;
  private _hoveredCableId: string | null = null;
  private _selectedCableId: string | null = null;
  private _totalCables = 0;
  private _buildGeneration = 0;

  constructor() {
    super();
    this.label = 'CableBatchRenderer';

    this.batchLayer = new Container();
    this.batchLayer.label = 'CableBatchLayer';

    this.overlayGraphics = new Graphics();
    this.overlayGraphics.label = 'CableHighlightOverlay';

    this.addChild(this.batchLayer);
    this.addChild(this.overlayGraphics);

    this._applyLODVisuals(this._currentLOD);
  }

  public get currentLOD(): LODTier {
    return this._currentLOD;
  }

  public get hoveredCableId(): string | null {
    return this._hoveredCableId;
  }

  public get selectedCableId(): string | null {
    return this._selectedCableId;
  }

  /**
   * Monotonic counter incremented strictly when base batches are rebuilt in `setGeometry()`.
   * Useful for asserting zero base-batch rebuilds during hover/selection or LOD/pan updates.
   */
  public getBuildGeneration(): number {
    return this._buildGeneration;
  }

  /**
   * Returns the batched Graphics instance for a specific rackId (or 'inter-rack').
   */
  public getRackBatch(rackId: string): Graphics | undefined {
    return this._batches.get(rackId)?.graphics;
  }

  /**
   * Returns the stored world-space AABB for a specific rack cable batch.
   */
  public getRackBatchBounds(rackId: string): CableViewportBounds | null {
    const batch = this._batches.get(rackId);
    if (!batch) return null;
    return {
      minX: batch.minX,
      minY: batch.minY,
      maxX: batch.maxX,
      maxY: batch.maxY,
    };
  }

  /**
   * Rebuilds rack-grouped GPU cable batches from flat packed TypedArray geometry.
   * Each rack (+ 'inter-rack') produces one Graphics node with polylines grouped
   * by stroke color & width class to minimize WebGL/WebGPU draw calls.
   */
  public setGeometry(data: CableRenderBatchData | null): void {
    this._clearBatches();
    this._data = data;
    this._buildGeneration += 1;

    if (!data) {
      this.overlayGraphics.clear();
      return;
    }

    const cableCount = Math.min(
      data.cableIds.length,
      data.rackIds.length,
      data.vertexOffsets.length,
      data.vertexCounts.length,
      data.colors.length,
      Math.floor(data.bounds.length / 4)
    );

    if (cableCount <= 0) {
      this.overlayGraphics.clear();
      return;
    }

    const { vertices, vertexOffsets, vertexCounts, colors, bounds, categoryCodes, cableIds, rackIds } = data;
    const totalFloatCount = vertices.length;
    const accumulators = new Map<string, RackAccumulation>();

    for (let i = 0; i < cableCount; i++) {
      const cableId = cableIds[i];
      if (!cableId) continue;

      const vOffset = vertexOffsets[i] ?? 0;
      const vCount = vertexCounts[i] ?? 0;
      if (vCount < 2 || (vOffset + vCount) * 2 > totalFloatCount) {
        continue;
      }

      this._cableIndexById.set(cableId, i);
      this._totalCables += 1;

      const rackId = rackIds[i] || INTER_RACK_KEY;
      let acc = accumulators.get(rackId);
      if (!acc) {
        acc = {
          rackId,
          minX: Infinity,
          minY: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          cableCount: 0,
          vertexCount: 0,
          buckets: new Map<number, number[]>(),
        };
        accumulators.set(rackId, acc);
      }

      // Accumulate exact per-rack AABB from packed cable bounds (fallback to vertices if non-finite)
      const bIdx = i * 4;
      let cMinX = bounds[bIdx]!;
      let cMinY = bounds[bIdx + 1]!;
      let cMaxX = bounds[bIdx + 2]!;
      let cMaxY = bounds[bIdx + 3]!;

      if (
        !Number.isFinite(cMinX) ||
        !Number.isFinite(cMinY) ||
        !Number.isFinite(cMaxX) ||
        !Number.isFinite(cMaxY)
      ) {
        cMinX = Infinity;
        cMinY = Infinity;
        cMaxX = -Infinity;
        cMaxY = -Infinity;
        const startFloat = vOffset * 2;
        for (let k = 0; k < vCount; k++) {
          const x = vertices[startFloat + k * 2]!;
          const y = vertices[startFloat + k * 2 + 1]!;
          if (x < cMinX) cMinX = x;
          if (y < cMinY) cMinY = y;
          if (x > cMaxX) cMaxX = x;
          if (y > cMaxY) cMaxY = y;
        }
      }

      if (cMinX < acc.minX) acc.minX = cMinX;
      if (cMinY < acc.minY) acc.minY = cMinY;
      if (cMaxX > acc.maxX) acc.maxX = cMaxX;
      if (cMaxY > acc.maxY) acc.maxY = cMaxY;

      acc.cableCount += 1;
      acc.vertexCount += vCount;

      const color = (colors[i] ?? 0x38bdf8) & 0xffffff;
      const categoryCode = i < categoryCodes.length ? (categoryCodes[i] ?? 0) : 0;
      const widthClass = getWidthClassForCategory(categoryCode);
      const bucketKey = color * 4 + widthClass;

      let bucket = acc.buckets.get(bucketKey);
      if (!bucket) {
        bucket = [];
        acc.buckets.set(bucketKey, bucket);
      }
      bucket.push(i);
    }

    // Order 'inter-rack' first (behind intra-rack patch cables) for crisp layering
    const orderedKeys: string[] = [];
    if (accumulators.has(INTER_RACK_KEY)) {
      orderedKeys.push(INTER_RACK_KEY);
    }
    for (const key of accumulators.keys()) {
      if (key !== INTER_RACK_KEY) {
        orderedKeys.push(key);
      }
    }

    for (const rackId of orderedKeys) {
      const acc = accumulators.get(rackId)!;
      const g = new Graphics();
      g.label = `CableBatch:${rackId}`;

      for (const [bucketKey, indices] of acc.buckets.entries()) {
        const widthClass = bucketKey % 4;
        const color = Math.floor(bucketKey / 4);
        const width = getStrokeWidthForClass(widthClass);

        for (let m = 0; m < indices.length; m++) {
          const cableIdx = indices[m]!;
          const vOffset = vertexOffsets[cableIdx]!;
          const vCount = vertexCounts[cableIdx]!;
          const startFloat = vOffset * 2;

          g.moveTo(vertices[startFloat]!, vertices[startFloat + 1]!);
          for (let k = 1; k < vCount; k++) {
            g.lineTo(vertices[startFloat + k * 2]!, vertices[startFloat + k * 2 + 1]!);
          }
        }

        // Single batched stroke call per (color, widthClass) bucket inside the rack
        g.stroke({
          color,
          width,
          cap: 'round',
          join: 'round',
        });
      }

      this.batchLayer.addChild(g);
      this._batches.set(rackId, {
        rackId,
        graphics: g,
        minX: acc.minX,
        minY: acc.minY,
        maxX: acc.maxX,
        maxY: acc.maxY,
        cableCount: acc.cableCount,
        vertexCount: acc.vertexCount,
        strokeBuckets: acc.buckets.size,
      });
    }

    this._applyLODVisuals(this._currentLOD);

    if (this._lastViewport) {
      this._cullBatches(this._lastViewport);
    }

    this._renderHighlightOverlay();
  }

  /**
   * Performs O(1)-per-rack AABB frustum culling and updates LOD stroke clarity/alpha
   * without rebuilding or re-tessellating base geometry batches.
   */
  public updateViewport(bounds: CableViewportBounds, lodTier: LODTier): void {
    this._lastViewport = bounds;
    if (this._currentLOD !== lodTier) {
      this._currentLOD = lodTier;
      this._applyLODVisuals(lodTier);
    }
    this._cullBatches(bounds);
  }

  /**
   * Updates hovered and/or selected cable highlight on the dedicated top overlayGraphics
   * in O(1) without touching or rebuilding any rack cable batch.
   */
  public setHighlight(hoveredCableId: string | null, selectedCableId: string | null): void {
    if (this._hoveredCableId === hoveredCableId && this._selectedCableId === selectedCableId) {
      return;
    }
    this._hoveredCableId = hoveredCableId;
    this._selectedCableId = selectedCableId;
    this._renderHighlightOverlay();
  }

  /**
   * Returns current batching, frustum culling, and active draw-vertex telemetry.
   */
  public getStats(): CableBatchRenderStats {
    let visibleBatches = 0;
    let drawVertices = 0;

    for (const batch of this._batches.values()) {
      if (batch.graphics.visible) {
        visibleBatches += 1;
        drawVertices += batch.vertexCount;
      }
    }

    return {
      totalCables: this._totalCables,
      visibleBatches,
      totalBatches: this._batches.size,
      drawVertices,
    };
  }

  /**
   * Releases all GPU Graphics resources and clears internal buffers cleanly.
   */
  public override destroy(options?: DestroyOptions): void {
    this._clearBatches();
    this._data = null;
    this._lastViewport = null;
    this._hoveredCableId = null;
    this._selectedCableId = null;
    if (!this.overlayGraphics.destroyed) {
      this.overlayGraphics.clear();
    }
    super.destroy(options ?? { children: true });
  }

  private _clearBatches(): void {
    for (const batch of this._batches.values()) {
      if (batch.graphics.parent) {
        batch.graphics.parent.removeChild(batch.graphics);
      }
      if (!batch.graphics.destroyed) {
        batch.graphics.destroy();
      }
    }
    this._batches.clear();
    this._cableIndexById.clear();
    this._totalCables = 0;
  }

  private _applyLODVisuals(lodTier: LODTier): void {
    const alpha = LOD_ALPHA[lodTier];
    this.batchLayer.alpha = alpha;
    // Keep highlight overlay crisp at all zoom levels
    this.overlayGraphics.alpha = 1.0;
  }

  private _cullBatches(bounds: CableViewportBounds): void {
    for (const batch of this._batches.values()) {
      const intersects =
        batch.maxX >= bounds.minX &&
        batch.minX <= bounds.maxX &&
        batch.maxY >= bounds.minY &&
        batch.minY <= bounds.maxY;

      batch.graphics.visible = intersects;
      batch.graphics.culled = !intersects;
    }
  }

  private _renderHighlightOverlay(): void {
    const overlay = this.overlayGraphics;
    if (overlay.destroyed) return;
    overlay.clear();

    if (!this._data) return;

    const hoveredId = this._hoveredCableId;
    const selectedId = this._selectedCableId;

    if (hoveredId && hoveredId !== selectedId) {
      this._drawOverlayCable(hoveredId, false);
    }
    if (selectedId) {
      this._drawOverlayCable(selectedId, true);
    }
  }

  private _drawOverlayCable(cableId: string, isSelected: boolean): void {
    const data = this._data;
    if (!data) return;

    const idx = this._cableIndexById.get(cableId);
    if (idx === undefined) return;

    const vOffset = data.vertexOffsets[idx] ?? 0;
    const vCount = data.vertexCounts[idx] ?? 0;
    if (vCount < 2 || (vOffset + vCount) * 2 > data.vertices.length) {
      return;
    }

    const { vertices, colors, categoryCodes } = data;
    const color = (colors[idx] ?? 0x38bdf8) & 0xffffff;
    const categoryCode = idx < categoryCodes.length ? (categoryCodes[idx] ?? 0) : 0;
    const baseWidth = getStrokeWidthForClass(getWidthClassForCategory(categoryCode));
    const startFloat = vOffset * 2;
    const overlay = this.overlayGraphics;

    const tracePolyline = (): void => {
      overlay.moveTo(vertices[startFloat]!, vertices[startFloat + 1]!);
      for (let k = 1; k < vCount; k++) {
        overlay.lineTo(vertices[startFloat + k * 2]!, vertices[startFloat + k * 2 + 1]!);
      }
    };

    if (isSelected) {
      // Outer cyan selection glow
      tracePolyline();
      overlay.stroke({
        color: 0x38bdf8,
        width: baseWidth + 5.5,
        alpha: 0.45,
        cap: 'round',
        join: 'round',
      });

      // High-contrast dark casing
      tracePolyline();
      overlay.stroke({
        color: 0x0f172a,
        width: baseWidth + 2.6,
        alpha: 0.85,
        cap: 'round',
        join: 'round',
      });

      // Crisp illuminated cable core
      tracePolyline();
      overlay.stroke({
        color,
        width: baseWidth + 1.0,
        alpha: 1.0,
        cap: 'round',
        join: 'round',
      });
    } else {
      // Subtle hover halo
      tracePolyline();
      overlay.stroke({
        color: 0xffffff,
        width: baseWidth + 4.0,
        alpha: 0.35,
        cap: 'round',
        join: 'round',
      });

      // Crisp hover core
      tracePolyline();
      overlay.stroke({
        color,
        width: baseWidth + 0.8,
        alpha: 1.0,
        cap: 'round',
        join: 'round',
      });
    }
  }
}
