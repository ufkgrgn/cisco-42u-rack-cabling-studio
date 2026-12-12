// ============================================================================
// 2D Spatial R-Tree Index (STR Bulk-Loaded) & Packed Polyline Hit-Testing
//
// Zero-dependency pure TypeScript spatial index for sub-millisecond viewport
// queries, port picking, and O(log N) hit-testing over packed Float32Array
// cable polylines.
// ============================================================================

// ---------------------------------------------------------------------------
// 1. Types
// ---------------------------------------------------------------------------

export interface SpatialEntry<T> {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  item: T;
}

export interface CableHitResult {
  readonly cableIndex: number;
  readonly distancePx: number;
  readonly segmentIndex: number;
}

export type IndexArray = Uint32Array | Int32Array | readonly number[];

interface RTreeLeafNode<T> {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  readonly isLeaf: true;
  height: 1;
  children: SpatialEntry<T>[];
}

interface RTreeBranchNode<T> {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  readonly isLeaf: false;
  height: number; // >= 2
  children: RTreeNode<T>[];
}

type RTreeNode<T> = RTreeLeafNode<T> | RTreeBranchNode<T>;

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// ---------------------------------------------------------------------------
// 2. Internal Bounding-Box Helpers
// ---------------------------------------------------------------------------

function normalizeEntry<T>(entry: SpatialEntry<T>): SpatialEntry<T> {
  const minX = entry.minX <= entry.maxX ? entry.minX : entry.maxX;
  const maxX = entry.minX <= entry.maxX ? entry.maxX : entry.minX;
  const minY = entry.minY <= entry.maxY ? entry.minY : entry.maxY;
  const maxY = entry.minY <= entry.maxY ? entry.maxY : entry.minY;
  return { minX, minY, maxX, maxY, item: entry.item };
}

function createEmptyLeaf<T>(): RTreeLeafNode<T> {
  return {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    isLeaf: true,
    height: 1,
    children: [],
  };
}

function recomputeNodeBBox<T>(node: RTreeNode<T>): void {
  const children = node.children;
  const len = children.length;
  if (len === 0) {
    node.minX = Infinity;
    node.minY = Infinity;
    node.maxX = -Infinity;
    node.maxY = -Infinity;
    return;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < len; i++) {
    const c = children[i]!;
    if (c.minX < minX) minX = c.minX;
    if (c.minY < minY) minY = c.minY;
    if (c.maxX > maxX) maxX = c.maxX;
    if (c.maxY > maxY) maxY = c.maxY;
  }

  node.minX = minX;
  node.minY = minY;
  node.maxX = maxX;
  node.maxY = maxY;
}

function extendBBox(target: BBox, other: BBox): void {
  if (other.minX < target.minX) target.minX = other.minX;
  if (other.minY < target.minY) target.minY = other.minY;
  if (other.maxX > target.maxX) target.maxX = other.maxX;
  if (other.maxY > target.maxY) target.maxY = other.maxY;
}

function bboxArea(b: BBox): number {
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  return w > 0 && h > 0 ? w * h : 0;
}

function enlargedArea(a: BBox, b: BBox): number {
  const minX = a.minX < b.minX ? a.minX : b.minX;
  const minY = a.minY < b.minY ? a.minY : b.minY;
  const maxX = a.maxX > b.maxX ? a.maxX : b.maxX;
  const maxY = a.maxY > b.maxY ? a.maxY : b.maxY;
  return (maxX - minX) * (maxY - minY);
}

function intersectionArea(a: BBox, b: BBox): number {
  const minX = a.minX > b.minX ? a.minX : b.minX;
  const minY = a.minY > b.minY ? a.minY : b.minY;
  const maxX = a.maxX < b.maxX ? a.maxX : b.maxX;
  const maxY = a.maxY < b.maxY ? a.maxY : b.maxY;
  if (maxX <= minX || maxY <= minY) return 0;
  return (maxX - minX) * (maxY - minY);
}

function bboxMargin(b: BBox): number {
  return (b.maxX - b.minX) + (b.maxY - b.minY);
}

function distBBox(items: readonly BBox[], from: number, to: number): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = from; i < to; i++) {
    const b = items[i]!;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

function compareCenterX(a: BBox, b: BBox): number {
  return (a.minX + a.maxX) - (b.minX + b.maxX);
}

function compareCenterY(a: BBox, b: BBox): number {
  return (a.minY + a.maxY) - (b.minY + b.maxY);
}

function compareMinX(a: BBox, b: BBox): number {
  return a.minX - b.minX;
}

function compareMinY(a: BBox, b: BBox): number {
  return a.minY - b.minY;
}

// ---------------------------------------------------------------------------
// 3. SpatialRTree<T> (STR Bulk-Loaded + Incremental Insert)
// ---------------------------------------------------------------------------

export class SpatialRTree<T> {
  private readonly maxEntries: number;
  private readonly minEntries: number;
  private root: RTreeNode<T>;
  private _size = 0;

  constructor(maxEntries = 16) {
    this.maxEntries = Math.max(4, Math.floor(maxEntries));
    this.minEntries = Math.max(2, Math.ceil(this.maxEntries * 0.4));
    this.root = createEmptyLeaf<T>();
  }

  /** Total number of entries currently indexed in the tree. */
  public get size(): number {
    return this._size;
  }

  /** Removes all entries from the tree. */
  public clear(): void {
    this.root = createEmptyLeaf<T>();
    this._size = 0;
  }

  /**
   * Bulk-loads entries using **STR (Sort-Tile-Recursive)** packing.
   * Replaces any existing contents of the tree.
   */
  public load(items: readonly SpatialEntry<T>[]): void {
    const count = items.length;
    if (count === 0) {
      this.clear();
      return;
    }

    const normalized = new Array<SpatialEntry<T>>(count);
    for (let i = 0; i < count; i++) {
      normalized[i] = normalizeEntry(items[i]!);
    }

    this._size = count;

    if (count <= this.maxEntries) {
      const leaf: RTreeLeafNode<T> = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        isLeaf: true,
        height: 1,
        children: normalized,
      };
      recomputeNodeBBox(leaf);
      this.root = leaf;
      return;
    }

    // Build leaf level via STR
    const leafNodes = this.packLeafLevel(normalized);
    // Pack branch levels bottom-up until a single root remains
    this.root = this.packBranchLevels(leafNodes, 2);
  }

  /**
   * Incrementally inserts a single entry while keeping the R-Tree balanced.
   */
  public insert(entry: SpatialEntry<T>): void {
    const norm = normalizeEntry(entry);
    const insertPath: RTreeNode<T>[] = [];
    const targetLeaf = this.chooseSubtree(norm, this.root, insertPath);

    targetLeaf.children.push(norm);
    extendBBox(targetLeaf, norm);
    this._size++;

    // Propagate splits and bbox extensions back up to the root
    let level = insertPath.length - 1;
    while (level >= 0) {
      const node = insertPath[level]!;
      if (node.children.length > this.maxEntries) {
        this.splitNode(insertPath, level);
        level--;
      } else {
        extendBBox(node, norm);
        level--;
      }
    }
  }

  /**
   * Returns all items whose bounding box intersects `[minX, minY, maxX, maxY]`.
   */
  public queryRect(minX: number, minY: number, maxX: number, maxY: number): T[] {
    if (this._size === 0) return [];

    const qMinX = minX <= maxX ? minX : maxX;
    const qMaxX = minX <= maxX ? maxX : minX;
    const qMinY = minY <= maxY ? minY : maxY;
    const qMaxY = minY <= maxY ? maxY : minY;

    const root = this.root;
    if (
      root.maxX < qMinX ||
      root.minX > qMaxX ||
      root.maxY < qMinY ||
      root.minY > qMaxY
    ) {
      return [];
    }

    const result: T[] = [];
    const stack: RTreeNode<T>[] = [root];

    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.isLeaf) {
        const children = node.children;
        for (let i = 0; i < children.length; i++) {
          const entry = children[i]!;
          if (
            entry.minX <= qMaxX &&
            entry.maxX >= qMinX &&
            entry.minY <= qMaxY &&
            entry.maxY >= qMinY
          ) {
            result.push(entry.item);
          }
        }
      } else {
        const children = node.children;
        for (let i = 0; i < children.length; i++) {
          const child = children[i]!;
          if (
            child.minX <= qMaxX &&
            child.maxX >= qMinX &&
            child.minY <= qMaxY &&
            child.maxY >= qMinY
          ) {
            stack.push(child);
          }
        }
      }
    }

    return result;
  }

  /**
   * Returns all `SpatialEntry<T>` records whose bounding box intersects `[minX, minY, maxX, maxY]`.
   */
  public queryRectEntries(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number
  ): SpatialEntry<T>[] {
    if (this._size === 0) return [];

    const qMinX = minX <= maxX ? minX : maxX;
    const qMaxX = minX <= maxX ? maxX : minX;
    const qMinY = minY <= maxY ? minY : maxY;
    const qMaxY = minY <= maxY ? maxY : minY;

    const root = this.root;
    if (
      root.maxX < qMinX ||
      root.minX > qMaxX ||
      root.maxY < qMinY ||
      root.minY > qMaxY
    ) {
      return [];
    }

    const result: SpatialEntry<T>[] = [];
    const stack: RTreeNode<T>[] = [root];

    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.isLeaf) {
        const children = node.children;
        for (let i = 0; i < children.length; i++) {
          const entry = children[i]!;
          if (
            entry.minX <= qMaxX &&
            entry.maxX >= qMinX &&
            entry.minY <= qMaxY &&
            entry.maxY >= qMinY
          ) {
            result.push(entry);
          }
        }
      } else {
        const children = node.children;
        for (let i = 0; i < children.length; i++) {
          const child = children[i]!;
          if (
            child.minX <= qMaxX &&
            child.maxX >= qMinX &&
            child.minY <= qMaxY &&
            child.maxY >= qMinY
          ) {
            stack.push(child);
          }
        }
      }
    }

    return result;
  }

  /**
   * Returns all items whose bounding box contains `(x, y)` expanded by `tolerance`.
   */
  public queryPoint(x: number, y: number, tolerance = 0): T[] {
    const tol = tolerance > 0 ? tolerance : 0;
    return this.queryRect(x - tol, y - tol, x + tol, y + tol);
  }

  // -------------------------------------------------------------------------
  // STR Bulk-Loading Internals
  // -------------------------------------------------------------------------

  private packLeafLevel(entries: SpatialEntry<T>[]): RTreeLeafNode<T>[] {
    const M = this.maxEntries;
    const numLeaves = Math.ceil(entries.length / M);
    const numSlices = Math.ceil(Math.sqrt(numLeaves));
    const sliceCapacity = numSlices * M;

    // 1. Sort all entries along X axis
    entries.sort(compareCenterX);

    const leaves: RTreeLeafNode<T>[] = [];

    // 2. Partition into vertical X-slices, sort each slice along Y, and pack chunks of M
    for (let start = 0; start < entries.length; start += sliceCapacity) {
      const end = Math.min(start + sliceCapacity, entries.length);
      const slice = entries.slice(start, end);
      slice.sort(compareCenterY);

      for (let i = 0; i < slice.length; i += M) {
        const groupEnd = Math.min(i + M, slice.length);
        const children = slice.slice(i, groupEnd);
        const leaf: RTreeLeafNode<T> = {
          minX: Infinity,
          minY: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          isLeaf: true,
          height: 1,
          children,
        };
        recomputeNodeBBox(leaf);
        leaves.push(leaf);
      }
    }

    return leaves;
  }

  private packBranchLevels(nodes: RTreeNode<T>[], height: number): RTreeNode<T> {
    const M = this.maxEntries;
    if (nodes.length === 1) {
      return nodes[0]!;
    }

    if (nodes.length <= M) {
      const root: RTreeBranchNode<T> = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        isLeaf: false,
        height,
        children: nodes,
      };
      recomputeNodeBBox(root);
      return root;
    }

    const numParents = Math.ceil(nodes.length / M);
    const numSlices = Math.ceil(Math.sqrt(numParents));
    const sliceCapacity = numSlices * M;

    nodes.sort(compareCenterX);

    const parents: RTreeNode<T>[] = [];

    for (let start = 0; start < nodes.length; start += sliceCapacity) {
      const end = Math.min(start + sliceCapacity, nodes.length);
      const slice = nodes.slice(start, end);
      slice.sort(compareCenterY);

      for (let i = 0; i < slice.length; i += M) {
        const groupEnd = Math.min(i + M, slice.length);
        const children = slice.slice(i, groupEnd);
        const parent: RTreeBranchNode<T> = {
          minX: Infinity,
          minY: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          isLeaf: false,
          height,
          children,
        };
        recomputeNodeBBox(parent);
        parents.push(parent);
      }
    }

    return this.packBranchLevels(parents, height + 1);
  }

  // -------------------------------------------------------------------------
  // Incremental Insert & Node-Split Internals
  // -------------------------------------------------------------------------

  private chooseSubtree(
    bbox: BBox,
    startNode: RTreeNode<T>,
    path: RTreeNode<T>[]
  ): RTreeLeafNode<T> {
    let node: RTreeNode<T> = startNode;

    while (!node.isLeaf) {
      path.push(node);
      const children = node.children;

      let bestChild = children[0]!;
      let minEnlargement = Infinity;
      let minArea = Infinity;

      for (let i = 0; i < children.length; i++) {
        const child = children[i]!;
        const area = bboxArea(child);
        const enlargement = enlargedArea(bbox, child) - area;
        if (
          enlargement < minEnlargement ||
          (enlargement === minEnlargement && area < minArea)
        ) {
          minEnlargement = enlargement;
          minArea = area;
          bestChild = child;
        }
      }

      node = bestChild;
    }

    path.push(node);
    return node;
  }

  private splitNode(insertPath: RTreeNode<T>[], level: number): void {
    const node = insertPath[level]!;
    const m = this.minEntries;

    if (node.isLeaf) {
      const splitIndex = this.chooseSplitIndex(node.children, m);
      const rightChildren = node.children.splice(splitIndex);
      recomputeNodeBBox(node);

      const rightNode: RTreeLeafNode<T> = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        isLeaf: true,
        height: 1,
        children: rightChildren,
      };
      recomputeNodeBBox(rightNode);

      this.attachSplitSibling(insertPath, level, node, rightNode);
    } else {
      const splitIndex = this.chooseSplitIndex(node.children, m);
      const rightChildren = node.children.splice(splitIndex);
      recomputeNodeBBox(node);

      const rightNode: RTreeBranchNode<T> = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        isLeaf: false,
        height: node.height,
        children: rightChildren,
      };
      recomputeNodeBBox(rightNode);

      this.attachSplitSibling(insertPath, level, node, rightNode);
    }
  }

  private attachSplitSibling(
    insertPath: RTreeNode<T>[],
    level: number,
    leftNode: RTreeNode<T>,
    rightNode: RTreeNode<T>
  ): void {
    if (level > 0) {
      const parent = insertPath[level - 1]!;
      if (!parent.isLeaf) {
        parent.children.push(rightNode);
        extendBBox(parent, rightNode);
      }
    } else {
      const newRoot: RTreeBranchNode<T> = {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        isLeaf: false,
        height: leftNode.height + 1,
        children: [leftNode, rightNode],
      };
      recomputeNodeBBox(newRoot);
      this.root = newRoot;
    }
  }

  private chooseSplitIndex<C extends BBox>(children: C[], minEntries: number): number {
    const len = children.length;
    const xMargin = this.computeAxisMargin(children, minEntries, compareMinX);
    const yMargin = this.computeAxisMargin(children, minEntries, compareMinY);

    // Sort along the winning axis (minimal total perimeter)
    children.sort(xMargin < yMargin ? compareMinX : compareMinY);

    let bestIndex = minEntries;
    let minOverlap = Infinity;
    let minArea = Infinity;

    for (let i = minEntries; i <= len - minEntries; i++) {
      const leftBox = distBBox(children, 0, i);
      const rightBox = distBBox(children, i, len);
      const overlap = intersectionArea(leftBox, rightBox);
      const area = bboxArea(leftBox) + bboxArea(rightBox);

      if (overlap < minOverlap || (overlap === minOverlap && area < minArea)) {
        minOverlap = overlap;
        minArea = area;
        bestIndex = i;
      }
    }

    return bestIndex;
  }

  private computeAxisMargin<C extends BBox>(
    children: C[],
    minEntries: number,
    comparator: (a: BBox, b: BBox) => number
  ): number {
    const len = children.length;
    children.sort(comparator);

    let totalMargin = 0;
    const leftBox = distBBox(children, 0, minEntries);
    const rightBox = distBBox(children, len - minEntries, len);
    totalMargin += bboxMargin(leftBox) + bboxMargin(rightBox);

    for (let i = minEntries; i < len - minEntries; i++) {
      extendBBox(leftBox, children[i]!);
      totalMargin += bboxMargin(leftBox);
    }

    for (let i = len - minEntries - 1; i >= minEntries; i--) {
      extendBBox(rightBox, children[i]!);
      totalMargin += bboxMargin(rightBox);
    }

    return totalMargin;
  }
}

// ---------------------------------------------------------------------------
// 4. Exact Polyline Distance & Packed Cable Hit-Testing
// ---------------------------------------------------------------------------

/**
 * Computes the exact squared Euclidean distance from point `(px, py)` to the
 * closed line segment `(x1, y1) -> (x2, y2)`.
 */
export function distanceToSegmentSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;

  if (lenSq === 0) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }

  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;

  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

/**
 * Performs exact O(log N) polyline hit-testing over packed `Float32Array`
 * cable geometry using an R-Tree broad phase.
 *
 * Vertex packing layout:
 * - `vertices` stores flat interleaved 2D coordinates `[x0, y0, x1, y1, ...]`.
 * - `vertexOffsets[cableIndex]` is the starting **vertex** index (float index = `offset * 2`).
 * - `vertexCounts[cableIndex]` is the number of 2D vertices in that cable polyline.
 * - `tree` maps each cable's world AABB to its `cableIndex` (`0..cableCount - 1`).
 *
 * Returns the closest hit cable within `tolerancePx` (breaking ties by lowest
 * `cableIndex`), or `null` if no cable segment lies within tolerance.
 */
export function hitTestPackedCables(
  tree: SpatialRTree<number>,
  vertices: Float32Array,
  vertexOffsets: IndexArray,
  vertexCounts: IndexArray,
  worldX: number,
  worldY: number,
  tolerancePx: number,
  accepts?: (index: number) => boolean
): CableHitResult | null {
  if (
    tree.size === 0 ||
    vertices.length < 2 ||
    !Number.isFinite(worldX) ||
    !Number.isFinite(worldY)
  ) {
    return null;
  }

  const tol = Number.isFinite(tolerancePx) && tolerancePx > 0 ? tolerancePx : 0;
  const tolSq = tol * tol;

  const candidates = tree.queryPoint(worldX, worldY, tol);
  if (candidates.length === 0) {
    return null;
  }

  const maxVertexCapacity = vertices.length >> 1;
  const offsetsLen = vertexOffsets.length;
  const countsLen = vertexCounts.length;

  let bestCableIndex = -1;
  let bestSegmentIndex = -1;
  let bestDistSq = Infinity;

  for (let c = 0; c < candidates.length; c++) {
    const cableIndex = candidates[c]!;
    if (accepts && !accepts(cableIndex)) continue;
    if (cableIndex < 0 || cableIndex >= offsetsLen || cableIndex >= countsLen) {
      continue;
    }

    const startVertex = vertexOffsets[cableIndex]!;
    const rawCount = vertexCounts[cableIndex]!;
    if (startVertex < 0 || rawCount <= 0 || startVertex >= maxVertexCapacity) {
      continue;
    }

    const count = Math.min(rawCount, maxVertexCapacity - startVertex);
    if (count === 1) {
      const fIdx = startVertex * 2;
      const ex = worldX - vertices[fIdx]!;
      const ey = worldY - vertices[fIdx + 1]!;
      const dSq = ex * ex + ey * ey;
      if (
        dSq <= tolSq &&
        (dSq < bestDistSq || (dSq === bestDistSq && cableIndex < bestCableIndex))
      ) {
        bestDistSq = dSq;
        bestCableIndex = cableIndex;
        bestSegmentIndex = 0;
      }
      continue;
    }

    const segCount = count - 1;
    let fIdx = startVertex * 2;
    let x1 = vertices[fIdx]!;
    let y1 = vertices[fIdx + 1]!;

    for (let s = 0; s < segCount; s++) {
      fIdx += 2;
      const x2 = vertices[fIdx]!;
      const y2 = vertices[fIdx + 1]!;

      const dSq = distanceToSegmentSq(worldX, worldY, x1, y1, x2, y2);
      if (
        dSq <= tolSq &&
        (dSq < bestDistSq || (dSq === bestDistSq && cableIndex < bestCableIndex))
      ) {
        bestDistSq = dSq;
        bestCableIndex = cableIndex;
        bestSegmentIndex = s;
      }

      x1 = x2;
      y1 = y2;
    }
  }

  if (bestCableIndex < 0) {
    return null;
  }

  return {
    cableIndex: bestCableIndex,
    distancePx: Math.sqrt(bestDistSq),
    segmentIndex: bestSegmentIndex,
  };
}
