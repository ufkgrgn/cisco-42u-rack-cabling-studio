// ============================================================================
// CableBatchRenderer: PixiJS v8 Rack-Grouped Batched GPU Cable Renderer
// Renders up to 5,000+ routed cables from flat TypedArrays with:
//   - Per-rack (+ 'inter-rack') Graphics batches grouped by stroke color/width
//   - O(1) per-rack AABB frustum culling
//   - Zero-rebuild LOD clarity/alpha transitions
//   - O(1) hovered/selected cable glow overlay without touching base batches
// ============================================================================

import {readMetrics} from '../../core/domain/physicalCable';
import { Container, DestroyOptions, Graphics } from 'pixi.js';
import type { CableViewMode } from '../cabling/types';
import { CableSleeve } from './CableSleeve';
import type { CableAppearance } from './CableAppearance';
import { drawCableJackets, drawCablePlugs } from './CableFinish';
import {sharedRuns,type SharedRun} from '../cabling/sharedRuns';
import {drawBundle} from './BundleArtwork';
import { LODTier, detailed as isDetail } from './types';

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
  physical?:Float32Array;
  categoryCodes: Uint8Array;
  cableIds: string[];
  rackIds: string[];
  diameter?:(id:string)=>number;
  bundleEligible?: (id:string)=>boolean;
  continuations?: Set<number>;
  appearance?: (id:string)=>CableAppearance|undefined;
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
  buckets: Map<number, number[]>;
  sleeves?: Graphics;
  finish?: Graphics;
  building?: Generator<void>;
}

interface RackAccumulation {
  rackId: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cableCount: number;
  vertexCount: number;
  /** Bucketed by (color * 128 + widthClass) to minimize GPU stroke draw calls */
  buckets: Map<number, number[]>;
}

const INTER_RACK_KEY = 'inter-rack';

const LOD_ALPHA: Readonly<Record<LODTier, number>> = {
  [LODTier.OVERVIEW]: 0.45,
  [LODTier.STANDARD]: 0.9,
  [LODTier.DETAILED]: 1.0,
  [LODTier.MICRO]: 1.0,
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

// Quantize diameters to half pixels. Keep the low two bits for connector style.
function widthKey(data:CableRenderBatchData,i:number,category:number){
  const base=getWidthClassForCategory(category);
  const mm=data.diameter?.(data.cableIds[i]!);
  return mm && Number.isFinite(mm) && mm>0 ? base+4*Math.min(16,Math.max(2,Math.round(mm*2))):base;
}
function getStrokeWidthForClass(widthClass: number): number {
  if(widthClass>=4)return Math.floor(widthClass/4)/2;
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

  private sleeve?:CableSleeve;
  private sleeveTarget?:{index:number;caption:string};
  private pendingFinish = false;

  public hasPendingFinish(): boolean {
    return this.pendingFinish;
  }

  private filter?: ReadonlySet<string>;

  private showLabels=true;
  private labelBlocked=false;
  public blockLabel(value:boolean) {
    if(value===this.labelBlocked)return;
    this.labelBlocked=value;
    if(value && this.sleeve)this.sleeve.visible=false;
    else if(this.sleeveTarget && this._data)this.sleeve?.place(this._data,this.sleeveTarget.index,this.sleeveTarget.caption,this._lastViewport);
  }
  public setLabels(show:boolean) {
    this.showLabels=show;
    this._renderHighlightOverlay();
  }

  public setFilter(ids?: ReadonlySet<string>,refresh=true): void {
    if (this.filter === ids) return;
    this.filter = ids;
    if (refresh && this._data) this.setGeometry(this._data);
  }

  private _data: CableRenderBatchData | null = null;
  private _cableIndexById = new Map<string, number>();
  private _batches = new Map<string, RackCableBatch>();
  public routeMetrics(id:string){
    const idx=this._cableIndexById.get(id),data=this._data;
    if(idx===undefined||!data?.physical||data.continuations?.has(idx))return;
    return readMetrics(data.physical,idx);
  }
  public routedLength(id: string): number | undefined {
    const idx = this._cableIndexById.get(id);
    return idx === undefined || this._data?.continuations?.has(idx) ? undefined : this._data?.lengthMeters[idx];
  }

  private circuit: readonly string[] = [];
  private density = 1;

  public setCircuit(ids: readonly string[]): void {
    this.circuit = ids;
    this._applyLODVisuals(this._currentLOD);
    this._renderHighlightOverlay();
  }

  public setDensity(value: number): void {
    this.density = value;
    this._applyLODVisuals(this._currentLOD);
  }

  private _currentLOD: LODTier = LODTier.STANDARD;
  private _viewMode: CableViewMode = 'realistic';
  private bundleLayer?: Container;
  private runs:readonly SharedRun[]=[];
  private bundleListeners=new Set<()=>void>();
  public getBundles=()=>this.runs;
  public subscribeBundles=(notify:()=>void)=>{
    this.bundleListeners.add(notify);
    return ()=>{this.bundleListeners.delete(notify);};
  };
  private publishRuns(runs:readonly SharedRun[]) {
    if (!runs.length && !this.runs.length) return;
    this.runs=runs;
    for(const notify of this.bundleListeners) notify();
  }
  private _lastViewport: CableViewportBounds | null = null;
  private _hoveredCableId: string | null = null;
  private _selectedCableId: string | null = null;
  private _totalCables = 0;
  private _buildGeneration = 0;

  constructor(private readonly markerLayer?: Container) {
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

  public get viewMode(): CableViewMode {
    return this._viewMode;
  }

  public setViewMode(mode: CableViewMode): void {
    if (mode === this._viewMode) return;
    this._viewMode = mode;
    if (mode!=='bundled') this.publishRuns([]);
    this.visible = mode !== 'hidden';
    if (!this.visible) this.hideSleeve();
    if (mode !== 'bundled' && this.bundleLayer) {
      for(const batch of this._batches.values()) batch.sleeves=undefined;
      this.bundleLayer.destroy({children:true});
      this.bundleLayer = undefined;
    }
    // Display changes never move endpoints, invalidate the route index or discard detailed finishes.
    if (mode === 'bundled' && !this.bundleLayer && this._data) this._buildBundleTies(this._data);
    this._applyLODVisuals(this._currentLOD);
    if(this._lastViewport)this._cullBatches(this._lastViewport,0);
    this._renderHighlightOverlay();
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
    this.hideSleeve();
    this._clearBatches();
    this.publishRuns([]);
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
      if (this.filter && !this.filter.has(cableId)) continue;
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
      const widthClass = widthKey(data,i,categoryCode);
      const bucketKey = color * 128 + widthClass;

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
        const widthClass = bucketKey % 128;
        const color = Math.floor(bucketKey / 128);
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

        // Preserve a single stroke path per bucket. Batch connector boots by color too.
        g.stroke({
          color,
          width,
          cap: 'round',
          join: 'round',
        });
        if (widthClass%4 === 0) {
          let hasBoots = false;
          for (const idx of indices) {
            const start = vertexOffsets[idx]! * 2;
            const end = start + (vertexCounts[idx]! - 1) * 2;
            for (const offset of [start, end]) {
              const x = vertices[offset]!, y = vertices[offset+1]!;
              const next = offset === start ? offset+2 : offset-2;
              const dy = vertices[next+1]! - y;
              if (Math.abs(dy) < .1) continue;
              hasBoots = true;
              const sign = Math.sign(dy);
              g.rect(x-3.25, y-2.6, 6.5, 5.2);
              g.rect(x-2, sign>0 ? y+2 : y-5, 4, 3);
            }
          }
          // An empty fill reuses the last stroke path in Pixi.
          if (hasBoots) g.fill({color});
        }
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
        buckets: acc.buckets,
      });
    }

    if (this._viewMode === 'bundled') {
      this._buildBundleTies(data);
    }

    this._applyLODVisuals(this._currentLOD);

    if (this._lastViewport) {
      this._cullBatches(this._lastViewport, 0);
    }

    this._renderHighlightOverlay();
  }

  /**
   * Performs O(1)-per-rack AABB frustum culling and updates LOD stroke clarity/alpha
   * without rebuilding or re-tessellating base geometry batches.
   */
  public updateViewport(bounds: CableViewportBounds, lodTier: LODTier, budgetMs = 2): void {
    this._lastViewport = bounds;
    if (!this.labelBlocked && this.sleeveTarget && this._data) this.sleeve?.place(this._data,this.sleeveTarget.index,this.sleeveTarget.caption,bounds);
    if (this._currentLOD !== lodTier) {
      this._currentLOD = lodTier;
      this._applyLODVisuals(lodTier);
      this._renderHighlightOverlay();
    }
    this._cullBatches(bounds, budgetMs);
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
    this._applyLODVisuals(this._currentLOD);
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
    this.bundleListeners.clear();
    this.runs=[];
    this.sleeve?.destroy({children:true});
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
    this.pendingFinish = false;
    if (this.bundleLayer) {
      if (this.bundleLayer.parent) this.bundleLayer.parent.removeChild(this.bundleLayer);
      if (!this.bundleLayer.destroyed) this.bundleLayer.destroy({ children: true });
      this.bundleLayer = undefined;
    }
    for (const batch of this._batches.values()) {
      batch.finish?.destroy();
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
    this.batchLayer.alpha = alpha * this.density * (this._selectedCableId && !this.filter ? 0.18 : 1);
    if (this.bundleLayer) {
      this.bundleLayer.alpha = this.batchLayer.alpha;
      this.bundleLayer.visible = this._viewMode === 'bundled' && lodTier !== LODTier.OVERVIEW;
    }
    // Keep highlight overlay crisp at all zoom levels
    this.overlayGraphics.alpha = 1.0;
  }

  private _buildBundleTies(data: CableRenderBatchData): void {
    const runs=sharedRuns(data,id=>this._cableIndexById.has(id) &&
      (!this.filter || this.filter.has(id)) && (data.bundleEligible?.(id) ?? true));
    this.publishRuns(runs);
    if (!runs.length) return;
    const layer=new Container();
    layer.label='CableBundleLayer';
    layer.eventMode='none';
    const graphics=new Map<string,Graphics>();
    for (const run of runs) {
      const batch=this._batches.get(run.rack);
      if (!batch) continue;
      let g=graphics.get(run.rack);
      if (!g) {
        g=layer.addChild(new Graphics());
        batch.sleeves=g;
        g.visible=batch.graphics.visible;
        graphics.set(run.rack,g);
      }
      drawBundle(g,run);
    }
    this.bundleLayer = layer;
    this.addChildAt(layer, this.getChildIndex(this.overlayGraphics));
  }

  private *buildFinish(batch: RackCableBatch, finish: Graphics, data: CableRenderBatchData): Generator<void> {
    // Crossing jackets must not paint over plugs on a neighboring row.
    let remaining = batch.cableCount*2;
    for (const draw of [drawCableJackets,drawCablePlugs]) {
      for (const [key, ids] of batch.buckets) {
        for (let i=0; i<ids.length; i+=8) {
          const group = ids.length <= 8 ? ids : ids.slice(i,i+8);
          draw(finish, data, group, Math.floor(key / 128), getStrokeWidthForClass(key % 128));
          remaining -= group.length;
          if (remaining > 0) yield;
        }
      }
    }
  }

  // Compile one visible rack's jackets ahead of the first zoom. The base layer
  // stays in use until DETAILED, including when input interrupts preparation.
  public *prepareCloseUp(): Generator<Graphics | undefined> {
    if (!this._data || this._viewMode==='hidden') return;
    for (const batch of this._batches.values()) {
      if (!batch.graphics.visible || batch.cableCount>160 || batch.vertexCount>5000) continue;
      if (!batch.finish) {
        batch.finish=this.batchLayer.addChild(new Graphics());
        batch.finish.visible=false;
        batch.building=this.buildFinish(batch,batch.finish,this._data);
      }
      while (batch.building) {
        if (batch.building.next().done) {
          batch.building=undefined;
          yield batch.finish;
        } else yield undefined;
      }
      return;
    }
  }

  private _cullBatches(bounds: CableViewportBounds, budgetMs: number): void {
    this.pendingFinish = false;
    const deadline = performance.now() + budgetMs;
    for (const batch of this._batches.values()) {
      const intersects =
        batch.maxX >= bounds.minX &&
        batch.minX <= bounds.maxX &&
        batch.maxY >= bounds.minY &&
        batch.minY <= bounds.maxY;

      if (batch.sleeves) batch.sleeves.visible=intersects;
      batch.graphics.visible = intersects;
      batch.graphics.culled = !intersects;
      // Cache detail only on racks that actually reach close zoom. Dense trunks keep
      // their original geometry, with individual detail available on hover/selection.
      const close = this._viewMode !== 'hidden' && this._viewMode!=='schematic' && intersects && isDetail(this._currentLOD);
      if (close && this._data && batch.cableCount <= 160 && batch.vertexCount <= 5000) {
        if (!batch.finish) {
          batch.finish = this.batchLayer.addChild(new Graphics());
          batch.building = this.buildFinish(batch, batch.finish, this._data);
        }
        while (batch.building && performance.now() < deadline) {
          if (batch.building.next().done) batch.building = undefined;
        }
        if (batch.building) this.pendingFinish = true;
      }
      if (batch.finish) {
        batch.finish.visible = close && !batch.building;
        batch.graphics.renderable = !batch.finish.visible;
      }
    }
  }

  private hideSleeve() {
    if (this.sleeve) this.sleeve.visible=false;
    this.sleeveTarget=undefined;
  }

  private _renderHighlightOverlay(): void {
    this.hideSleeve();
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
      for (const id of this.circuit) {
        if (id !== selectedId) this._drawOverlayCable(id, true);
      }
      this._drawOverlayCable(selectedId, true);
    }
    const target=hoveredId ?? selectedId;
    if (this.showLabels && target && this._viewMode !== 'hidden' && isDetail(this._currentLOD) && (!this.filter || this.filter.has(target))) {
      const index=this._cableIndexById.get(target);
      if (index===undefined) return;
      const caption=this._data.appearance?.(target)?.caption ?? target;
      this.sleeveTarget={index,caption};
      this.sleeve ??= (this.markerLayer ?? this).addChild(new CableSleeve());
      if(!this.labelBlocked)this.sleeve.place(this._data,index,caption,this._lastViewport);
    }
  }

  private _drawOverlayCable(cableId: string, isSelected: boolean): void {
    const data = this._data;
    if (!data) return;

    if (this.filter && !this.filter.has(cableId)) return;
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
    const baseWidth = getStrokeWidthForClass(widthKey(data,idx,categoryCode));
    const startFloat = vOffset * 2;
    const overlay = this.overlayGraphics;
    const ends = data.continuations?.has(idx) ? [startFloat] : [startFloat,startFloat+(vCount-1)*2];

    if (isDetail(this._currentLOD) && this._viewMode !== 'hidden' && this._viewMode!=='schematic') {
      // Keep the plug and adjacent row visible at inspection zoom.
      drawCableJackets(overlay,data,[idx],color,baseWidth + (isSelected ? .65 : .3));
      drawCablePlugs(overlay,data,[idx],color);
      for (const offset of ends) {
        overlay.roundRect(vertices[offset]!-4.9,vertices[offset+1]!-4.1,9.8,8.2,1.1)
          .stroke({color:isSelected ? 0x42ddff : 0xc6f2ff,width:.7});
      }
      return;
    }

    const overview = this._currentLOD === LODTier.OVERVIEW;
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
        width: overview ? 12 : baseWidth + 5.5,
        alpha: 0.45,
        cap: 'round',
        join: 'round',
      });

      // High-contrast dark casing
      tracePolyline();
      overlay.stroke({
        color: 0x0f172a,
        width: overview ? 9 : baseWidth + 2.6,
        alpha: 0.85,
        cap: 'round',
        join: 'round',
      });

      // Crisp illuminated cable core
      tracePolyline();
      overlay.stroke({
        color,
        width: overview ? 6 : baseWidth + 1.0,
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
    for (const offset of ends) {
      overlay.circle(vertices[offset]!, vertices[offset + 1]!, overview ? 10 : 6)
        .fill({ color: 0x101318 }).stroke({ color: 0x77ddff, width: overview ? 3 : 1.6 });
      overlay.circle(vertices[offset]!, vertices[offset + 1]!, overview ? 5 : 3).fill({ color });
    }
  }
}
