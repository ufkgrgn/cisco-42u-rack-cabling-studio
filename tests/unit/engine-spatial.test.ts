// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { performance } from 'node:perf_hooks';
import {
  RACK_WIDTH_PX,
  RACK_GAP_PX,
  RACK_STRIDE_PX,
  RACK_HEADER_PX,
  RACK_FOOTER_PX,
  U_HEIGHT_PX,
  DEVICE_X_OFFSET_PX,
  DEVICE_WIDTH_PX,
  EAR_WIDTH_PX,
  CHASSIS_WIDTH_PX,
  LEFT_DUCT_X_OFFSET,
  RIGHT_DUCT_X_OFFSET,
  TOP_TRAY_Y_OFFSET_PX,
  makePortKey,
  computeRackWorldRect,
  computeDeviceWorldRect,
  computePortWorldPositions,
  buildWorldGeometryIndex,
  resolveEndpointWorldPoint,
  SpatialRTree,
  distanceToSegmentSq,
  hitTestPackedCables,
  type SpatialEntry,
  type CableHitResult,
} from '../../src/engine/spatial';
import { assignParametricPortCoords } from '../../src/core/catalog/faceplateLayout';
import type {
  CableEndpoint,
  DeviceCatalogItem,
  DeviceInstance,
  PortDefinition,
  RackModel,
} from '../../src/core/types';

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (Mulberry32) for Repeatable Geometry/Spatial Tests
// ---------------------------------------------------------------------------

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[idx]!;
}

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

function makeSwitchCatalog(id: string, portCount = 24, uplinkCount = 4): DeviceCatalogItem {
  const ports: PortDefinition[] = [];
  for (let i = 1; i <= portCount; i++) {
    ports.push({ id: `gi1/0/${i}`, name: `Gi1/0/${i}`, type: 'rj45', speed: '1G' });
  }
  for (let i = 1; i <= uplinkCount; i++) {
    ports.push({ id: `te1/1/${i}`, name: `Te1/1/${i}`, type: 'sfp+', speed: '10G' });
  }
  return {
    id,
    name: `Enterprise Switch ${id}`,
    category: 'switch',
    u: 1,
    manufacturer: 'Cisco',
    ports,
    rearPorts: [
      { id: 'psu_1', name: 'PSU 1', type: 'c14', facing: 'rear', xPct: 0.8, yPct: 0.5 },
      { id: 'psu_2', name: 'PSU 2', type: 'c14', facing: 'rear', xPct: 0.9, yPct: 0.5 },
    ],
  };
}

function makeCalibratedRouterCatalog(): DeviceCatalogItem {
  return {
    id: 'isr-calibrated',
    name: 'Calibrated Router 2U',
    category: 'router',
    u: 2,
    manufacturer: 'Cisco',
    ports: [
      { id: 'ge0', name: 'GE 0/0/0', type: 'rj45', xPct: 0.25, yPct: 0.5, facing: 'front' },
      { id: 'sfp0', name: 'SFP 0/0/1', type: 'sfp+', xPct: 0.75, yPct: 0.25, facing: 'front' },
    ],
    rearPorts: [
      { id: 'ac_in', name: 'AC In', type: 'c14', xPct: 0.85, yPct: 0.5, facing: 'rear' },
    ],
  };
}

function makeRack(id: string, totalU = 42, positionX = 0, devices: DeviceInstance[] = []): RackModel {
  return {
    id,
    name: `Rack ${id}`,
    totalU,
    widthMm: 600,
    depthMm: 1000,
    maxLoadKg: 1000,
    positionX,
    devices,
  };
}

// ---------------------------------------------------------------------------
// Reference Brute-Force Helpers for Differential Verification
// ---------------------------------------------------------------------------

function bruteForceQueryRect<T>(
  entries: readonly SpatialEntry<T>[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): T[] {
  const qMinX = Math.min(minX, maxX);
  const qMaxX = Math.max(minX, maxX);
  const qMinY = Math.min(minY, maxY);
  const qMaxY = Math.max(minY, maxY);
  const hits: T[] = [];
  for (const e of entries) {
    const eMinX = Math.min(e.minX, e.maxX);
    const eMaxX = Math.max(e.minX, e.maxX);
    const eMinY = Math.min(e.minY, e.maxY);
    const eMaxY = Math.max(e.minY, e.maxY);
    if (eMinX <= qMaxX && eMaxX >= qMinX && eMinY <= qMaxY && eMaxY >= qMinY) {
      hits.push(e.item);
    }
  }
  return hits;
}

function bruteForceHitTestPackedCables(
  vertices: Float32Array,
  vertexOffsets: Uint32Array,
  vertexCounts: Uint32Array,
  worldX: number,
  worldY: number,
  tolerancePx: number
): CableHitResult | null {
  const tolSq = Math.max(0, tolerancePx) ** 2;
  let bestCableIndex = -1;
  let bestSegmentIndex = -1;
  let bestDistSq = Infinity;

  for (let c = 0; c < vertexOffsets.length; c++) {
    const start = vertexOffsets[c]!;
    const count = vertexCounts[c]!;
    if (count === 1) {
      const ex = worldX - vertices[start * 2]!;
      const ey = worldY - vertices[start * 2 + 1]!;
      const dSq = ex * ex + ey * ey;
      if (dSq <= tolSq && (dSq < bestDistSq || (dSq === bestDistSq && c < bestCableIndex))) {
        bestDistSq = dSq;
        bestCableIndex = c;
        bestSegmentIndex = 0;
      }
      continue;
    }
    for (let s = 0; s < count - 1; s++) {
      const i0 = (start + s) * 2;
      const dSq = distanceToSegmentSq(
        worldX,
        worldY,
        vertices[i0]!,
        vertices[i0 + 1]!,
        vertices[i0 + 2]!,
        vertices[i0 + 3]!
      );
      if (dSq <= tolSq && (dSq < bestDistSq || (dSq === bestDistSq && c < bestCableIndex))) {
        bestDistSq = dSq;
        bestCableIndex = c;
        bestSegmentIndex = s;
      }
    }
  }

  return bestCableIndex >= 0
    ? { cableIndex: bestCableIndex, distancePx: Math.sqrt(bestDistSq), segmentIndex: bestSegmentIndex }
    : null;
}

// ===========================================================================
// 1. World Geometry Suite
// ===========================================================================

describe('Parametric World Geometry (Headless Node)', () => {
  it('runs in pure headless Node without DOM globals', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
  });

  it('exports exact canonical EIA-310-D pixel layout constants matching RackContainer & DeviceContainer', () => {
    expect(RACK_WIDTH_PX).toBe(634);
    expect(RACK_GAP_PX).toBe(120);
    expect(RACK_STRIDE_PX).toBe(754);
    expect(RACK_HEADER_PX).toBe(32);
    expect(RACK_FOOTER_PX).toBe(32);
    expect(U_HEIGHT_PX).toBe(32);
    expect(DEVICE_X_OFFSET_PX).toBe(53);
    expect(DEVICE_WIDTH_PX).toBe(528);
    expect(EAR_WIDTH_PX).toBe(24);
    expect(CHASSIS_WIDTH_PX).toBe(480);
    expect(LEFT_DUCT_X_OFFSET).toBe(26);
    expect(RIGHT_DUCT_X_OFFSET).toBe(608);

    // Internal geometric identities
    expect(RACK_WIDTH_PX + RACK_GAP_PX).toBe(RACK_STRIDE_PX);
    expect(EAR_WIDTH_PX * 2 + CHASSIS_WIDTH_PX).toBe(DEVICE_WIDTH_PX);
    expect(DEVICE_X_OFFSET_PX * 2 + DEVICE_WIDTH_PX).toBe(RACK_WIDTH_PX);
    expect(RACK_WIDTH_PX - LEFT_DUCT_X_OFFSET).toBe(RIGHT_DUCT_X_OFFSET);
  });

  it('computes RackWorldRect matching SceneGraph & RackContainer coordinates', () => {
    const r0 = computeRackWorldRect(makeRack('rack-0', 42, 0), 0);
    expect(r0).toEqual({
      rackId: 'rack-0',
      x: 0,
      y: 0,
      width: 634,
      height: 42 * 32 + 64,
      totalU: 42,
      leftDuctX: 26,
      rightDuctX: 608,
      topTrayY: TOP_TRAY_Y_OFFSET_PX,
    });

    // Index 2 with default positionX = 0 uses stride 2 * 754 = 1508
    const r2 = computeRackWorldRect(makeRack('rack-2', 24, 0), 2);
    expect(r2.x).toBe(1508);
    expect(r2.height).toBe(24 * 32 + 64);
    expect(r2.leftDuctX).toBe(1508 + 26);
    expect(r2.rightDuctX).toBe(1508 + 608);
    expect(r2.topTrayY).toBeLessThan(r2.y);

    // Explicit non-zero positionX overrides index stride
    const customRack = computeRackWorldRect(makeRack('rack-custom', 48, 2200), 1);
    expect(customRack.x).toBe(2200);
    expect(customRack.height).toBe(48 * 32 + 64);
  });

  it('computes DeviceWorldRect matching RackContainer.getSlotBounds exactly', () => {
    const rackRect = computeRackWorldRect(makeRack('rack-1', 42, 0), 1); // x = 754

    // 1U device at top U (U42): topUnit = 42, localY = 32 + (42 - 42) * 32 = 32
    const top1U: DeviceInstance = {
      instanceId: 'dev-top',
      catalogId: 'sw-24',
      rackId: 'rack-1',
      startU: 42,
      uHeight: 1,
      face: 'front',
    };
    const topRect = computeDeviceWorldRect(rackRect, top1U);
    expect(topRect).toEqual({
      instanceId: 'dev-top',
      rackId: 'rack-1',
      x: 754 + 53,
      y: 32,
      width: 528,
      height: 32,
      chassisX: 754 + 53 + 24,
      chassisWidth: 480,
      startU: 42,
      uHeight: 1,
      face: 'front',
    });

    // 4U device at bottom U (U1..U4): topUnit = 4, localY = 32 + (42 - 4) * 32 = 1248
    const bottom4U: DeviceInstance = {
      instanceId: 'dev-bot',
      catalogId: 'chassis-4u',
      rackId: 'rack-1',
      startU: 1,
      uHeight: 4,
      face: 'rear',
    };
    const botRect = computeDeviceWorldRect(rackRect, bottom4U);
    expect(botRect.x).toBe(754 + 53);
    expect(botRect.y).toBe(32 + (42 - 4) * 32);
    expect(botRect.height).toBe(128);
    expect(botRect.chassisX).toBe(754 + 77);
    expect(botRect.chassisWidth).toBe(480);
    expect(botRect.face).toBe('rear');
  });

  it('computes deterministic PortWorldPositions via assignParametricPortCoords and calibrated xPct/yPct', () => {
    const rackRect = computeRackWorldRect(makeRack('rack-0', 42, 0), 0);

    // 1) Calibrated ports preserve exact xPct/yPct
    const routerCatalog = makeCalibratedRouterCatalog();
    const routerInst: DeviceInstance = {
      instanceId: 'dev-rtr',
      catalogId: routerCatalog.id,
      rackId: 'rack-0',
      startU: 40, // topUnit = 41 -> y = 32 + (42 - 41)*32 = 64, height = 64
      uHeight: 2,
      face: 'front',
    };
    const frontPorts = computePortWorldPositions(rackRect, routerInst, routerCatalog, 'front');
    expect(frontPorts).toHaveLength(2);
    // chassisX = 53 + 24 = 77; device.y = 64; device.height = 64
    expect(frontPorts[0]).toMatchObject({
      portId: 'ge0',
      name: 'GE 0/0/0',
      type: 'rj45',
      instanceId: 'dev-rtr',
      rackId: 'rack-0',
      face: 'front',
      x: 77 + 0.25 * 480,
      y: 64 + 0.5 * 64,
    });
    expect(frontPorts[1]).toMatchObject({
      portId: 'sfp0',
      type: 'sfp+',
      x: 77 + 0.75 * 480,
      y: 64 + 0.25 * 64,
    });

    // Rear view of front-mounted device exposes rearPorts
    const rearPorts = computePortWorldPositions(rackRect, routerInst, routerCatalog, 'rear');
    expect(rearPorts).toHaveLength(1);
    expect(rearPorts[0]).toMatchObject({
      portId: 'ac_in',
      type: 'c14',
      face: 'rear',
      x: 77 + 0.85 * 480,
      y: 64 + 0.5 * 64,
    });

    // 2) Uncalibrated 48-port switch uses Phase 1 assignParametricPortCoords deterministically
    const switchCatalog = makeSwitchCatalog('c9300-48p', 48, 4);
    const switchInst: DeviceInstance = {
      instanceId: 'dev-sw',
      catalogId: switchCatalog.id,
      rackId: 'rack-0',
      startU: 20,
      uHeight: 1,
      face: 'front',
    };
    const swRect = computeDeviceWorldRect(rackRect, switchInst);
    const expectedParametric = assignParametricPortCoords(switchCatalog.ports, 1, {
      preserveExisting: true,
      category: 'switch',
      defaultFacing: 'front',
    });
    const swPorts = computePortWorldPositions(rackRect, switchInst, switchCatalog, 'front');
    expect(swPorts).toHaveLength(52);

    for (let i = 0; i < swPorts.length; i++) {
      const actual = swPorts[i]!;
      const ref = expectedParametric[i]!;
      expect(actual.portId).toBe(ref.id);
      expect(actual.x).toBeCloseTo(swRect.chassisX + ref.xPct! * CHASSIS_WIDTH_PX, 6);
      expect(actual.y).toBeCloseTo(swRect.y + ref.yPct! * swRect.height, 6);
      expect(actual.x).toBeGreaterThanOrEqual(swRect.chassisX);
      expect(actual.x).toBeLessThanOrEqual(swRect.chassisX + CHASSIS_WIDTH_PX);
      expect(actual.y).toBeGreaterThanOrEqual(swRect.y);
      expect(actual.y).toBeLessThanOrEqual(swRect.y + swRect.height);
      expect(actual.width).toBeGreaterThan(0);
      expect(actual.height).toBeGreaterThan(0);
    }

    // Rear-mounted device is hidden on front view and shows its front ports on rear view
    const rearMounted: DeviceInstance = { ...routerInst, instanceId: 'dev-rear-pdu', face: 'rear' };
    expect(computePortWorldPositions(rackRect, rearMounted, routerCatalog, 'front')).toHaveLength(0);
    expect(computePortWorldPositions(rackRect, rearMounted, routerCatalog, 'rear')).toHaveLength(2);
  });

  it('exposes the resolved catalog category on DeviceWorldRect', () => {
    const swCat = makeSwitchCatalog('sw-cat', 24, 4);
    const orgCat: DeviceCatalogItem = {
      id: 'org-cat',
      name: 'Test Organizer',
      category: 'organizer',
      u: 1,
      manufacturer: 'TestVendor',
      ports: [],
    };
    const dringCat: DeviceCatalogItem = {
      id: 'organizer-dring-test',
      name: '1U D-Ring Organizer',
      category: 'organizer',
      u: 1,
      manufacturer: 'TestVendor',
      modelTag: '1U 5x D-RING ORGANIZER',
      ports: [],
    };
    const racks: RackModel[] = [
      makeRack('r-1', 42, 0, [
        { instanceId: 'sw', catalogId: 'sw-cat', rackId: 'r-1', startU: 20, uHeight: 1, face: 'front' },
        { instanceId: 'org', catalogId: 'org-cat', rackId: 'r-1', startU: 19, uHeight: 1, face: 'front' },
        { instanceId: 'dring', catalogId: 'organizer-dring-test', rackId: 'r-1', startU: 17, uHeight: 1, face: 'front' },
        { instanceId: 'ghost', catalogId: 'missing', rackId: 'r-1', startU: 16, uHeight: 1, face: 'front' },
      ]),
    ];
    const idx = buildWorldGeometryIndex(
      racks,
      new Map([
        [swCat.id, swCat],
        [orgCat.id, orgCat],
        [dringCat.id, dringCat],
      ]),
      'front'
    );
    expect(idx.devicesById.get('sw')!.category).toBe('switch');
    expect(idx.devicesById.get('org')!.category).toBe('organizer');
    expect(idx.devicesById.get('org')!.organizerMode).toBe('direct');
    expect(idx.devicesById.get('dring')!.organizerMode).toBe('side');
    expect(idx.devicesById.get('ghost')!.category).toBeUndefined();
    expect(idx.devicesById.get('ghost')!.organizerMode).toBeUndefined();
  });

  it('builds WorldGeometryIndex with O(1) lookups and resolves CableEndpoints', () => {
    const swCat = makeSwitchCatalog('sw-24', 24, 4);
    const rtrCat = makeCalibratedRouterCatalog();
    const catalogMap = new Map<string, DeviceCatalogItem>([
      [swCat.id, swCat],
      [rtrCat.id, rtrCat],
    ]);
    const catalogRecord: Record<string, DeviceCatalogItem> = {
      [swCat.id]: swCat,
      [rtrCat.id]: rtrCat,
    };

    const racks: RackModel[] = [
      makeRack('r-1', 42, 0, [
        { instanceId: 'd-1', catalogId: 'sw-24', rackId: 'r-1', startU: 42, uHeight: 1, face: 'front' },
      ]),
      makeRack('r-2', 42, 0, [
        { instanceId: 'd-2', catalogId: 'isr-calibrated', rackId: 'r-2', startU: 10, uHeight: 2, face: 'front' },
      ]),
    ];

    const idxFromFn = buildWorldGeometryIndex(racks, (id) => catalogMap.get(id), 'front');
    const idxFromMap = buildWorldGeometryIndex(racks, catalogMap, 'front');
    const idxFromRecord = buildWorldGeometryIndex(racks, catalogRecord, 'front');

    for (const idx of [idxFromFn, idxFromMap, idxFromRecord]) {
      expect(idx.racksById.size).toBe(2);
      expect(idx.devicesById.size).toBe(2);
      expect(idx.portsByKey.size).toBe(28 + 2);
      expect(idx.portsByKey.has(makePortKey('d-1', 'gi1/0/1'))).toBe(true);
      expect(idx.portsByKey.has('d-2::ge0')).toBe(true);
    }

    const validEp: CableEndpoint = {
      rackId: 'r-2',
      deviceInstanceId: 'd-2',
      portId: 'ge0',
      face: 'front',
    };
    const pt = resolveEndpointWorldPoint(idxFromMap, validEp);
    const expectedPort = idxFromMap.portsByKey.get('d-2::ge0')!;
    expect(pt).toEqual({ x: expectedPort.x, y: expectedPort.y });

    // Missing port falls back to device chassis center by default, or null with strictPort
    const missingPortEp: CableEndpoint = {
      rackId: 'r-2',
      deviceInstanceId: 'd-2',
      portId: 'nonexistent',
      face: 'front',
    };
    const d2Rect = idxFromMap.devicesById.get('d-2')!;
    expect(resolveEndpointWorldPoint(idxFromMap, missingPortEp)).toEqual({
      x: d2Rect.chassisX + d2Rect.chassisWidth * 0.5,
      y: d2Rect.y + d2Rect.height * 0.5,
    });
    expect(resolveEndpointWorldPoint(idxFromMap, missingPortEp, { strictPort: true })).toBeNull();

    // Missing device always returns null
    const missingDevEp: CableEndpoint = {
      rackId: 'r-999',
      deviceInstanceId: 'd-missing',
      portId: 'ge0',
      face: 'front',
    };
    expect(resolveEndpointWorldPoint(idxFromMap, missingDevEp)).toBeNull();
  });
});

// ===========================================================================
// 2. SpatialRTree & Packed Polyline Hit-Testing Suite
// ===========================================================================

describe('SpatialRTree<T> & Packed Polyline Hit-Testing', () => {
  it('handles empty, single, clear, inverted coordinates, and zero-area points', () => {
    const tree = new SpatialRTree<string>();
    expect(tree.size).toBe(0);
    expect(tree.queryRect(0, 0, 100, 100)).toEqual([]);
    expect(tree.queryPoint(10, 10, 5)).toEqual([]);

    tree.load([{ minX: 50, minY: 40, maxX: 10, maxY: 20, item: 'inverted' }]);
    expect(tree.size).toBe(1);
    expect(tree.queryPoint(30, 30)).toEqual(['inverted']);
    expect(tree.queryPoint(5, 30, 5)).toEqual(['inverted']);
    expect(tree.queryPoint(4, 30, 5)).toEqual([]);

    // Zero-area point entry
    tree.insert({ minX: -100, minY: -50, maxX: -100, maxY: -50, item: 'pt' });
    expect(tree.size).toBe(2);
    expect(tree.queryPoint(-100, -50, 0)).toEqual(['pt']);
    expect(tree.queryRect(-105, -55, -95, -45)).toEqual(['pt']);

    tree.clear();
    expect(tree.size).toBe(0);
    expect(tree.queryRect(-1000, -1000, 1000, 1000)).toEqual([]);
  });

  it('matches brute-force reference 100% for STR bulk load, rect queries, and point queries', () => {
    const rng = createRng(1337);
    const entries: SpatialEntry<number>[] = [];
    for (let i = 0; i < 600; i++) {
      const x = (rng() - 0.2) * 10000;
      const y = (rng() - 0.2) * 2000;
      const w = rng() * 300;
      const h = rng() * 200;
      entries.push({ minX: x, minY: y, maxX: x + w, maxY: y + h, item: i });
    }

    const tree = new SpatialRTree<number>(16);
    tree.load(entries);
    expect(tree.size).toBe(entries.length);

    // 200 randomized rectangle queries
    for (let q = 0; q < 200; q++) {
      const x1 = (rng() - 0.2) * 10000;
      const y1 = (rng() - 0.2) * 2000;
      const x2 = x1 + rng() * 1200;
      const y2 = y1 + rng() * 600;

      const got = tree.queryRect(x1, y1, x2, y2).sort((a, b) => a - b);
      const expected = bruteForceQueryRect(entries, x1, y1, x2, y2).sort((a, b) => a - b);
      expect(got).toEqual(expected);
    }

    // 200 randomized point queries with varying tolerances
    for (let q = 0; q < 200; q++) {
      const px = (rng() - 0.2) * 10000;
      const py = (rng() - 0.2) * 2000;
      const tol = q % 2 === 0 ? 0 : rng() * 25;

      const got = tree.queryPoint(px, py, tol).sort((a, b) => a - b);
      const expected = bruteForceQueryRect(
        entries,
        px - tol,
        py - tol,
        px + tol,
        py + tol
      ).sort((a, b) => a - b);
      expect(got).toEqual(expected);
    }
  });

  it('maintains 100% accuracy under incremental inserts and node splits', () => {
    const rng = createRng(2026);
    const tree = new SpatialRTree<number>(8);
    const entries: SpatialEntry<number>[] = [];

    // Initial STR bulk load of 120 items
    for (let i = 0; i < 120; i++) {
      const x = rng() * 4000;
      const y = rng() * 1500;
      entries.push({ minX: x, minY: y, maxX: x + 80, maxY: y + 60, item: i });
    }
    tree.load(entries);

    // Incrementally insert 180 more items (triggering multiple leaf & branch splits)
    for (let i = 120; i < 300; i++) {
      const x = rng() * 4000;
      const y = rng() * 1500;
      const entry: SpatialEntry<number> = { minX: x, minY: y, maxX: x + 90, maxY: y + 50, item: i };
      entries.push(entry);
      tree.insert(entry);
    }

    expect(tree.size).toBe(300);

    for (let q = 0; q < 100; q++) {
      const x1 = rng() * 4000;
      const y1 = rng() * 1500;
      const x2 = x1 + 500;
      const y2 = y1 + 400;
      const got = tree.queryRect(x1, y1, x2, y2).sort((a, b) => a - b);
      const expected = bruteForceQueryRect(entries, x1, y1, x2, y2).sort((a, b) => a - b);
      expect(got).toEqual(expected);
    }
  });

  it('computes exact distanceToSegmentSq across endpoints, interior, outside projections, and degenerate segments', () => {
    // Horizontal segment (0,0) -> (10,0)
    expect(distanceToSegmentSq(5, 0, 0, 0, 10, 0)).toBe(0);
    expect(distanceToSegmentSq(5, 3, 0, 0, 10, 0)).toBe(9);
    expect(distanceToSegmentSq(-4, 3, 0, 0, 10, 0)).toBe(25); // clamped to (0,0)
    expect(distanceToSegmentSq(13, 4, 0, 0, 10, 0)).toBe(25); // clamped to (10,0)

    // Diagonal segment (0,0) -> (10,10)
    expect(distanceToSegmentSq(0, 10, 0, 0, 10, 10)).toBeCloseTo(50, 8);

    // Zero-length degenerate segment
    expect(distanceToSegmentSq(3, 4, 0, 0, 0, 0)).toBe(25);
  });

  it('matches brute-force reference 100% for hitTestPackedCables over multi-segment polylines', () => {
    const rng = createRng(9001);
    const cableCount = 250;
    const vertsPerCable = 5;
    const vertices = new Float32Array(cableCount * vertsPerCable * 2);
    const offsets = new Uint32Array(cableCount);
    const counts = new Uint32Array(cableCount);
    const entries: SpatialEntry<number>[] = new Array(cableCount);

    for (let c = 0; c < cableCount; c++) {
      const startV = c * vertsPerCable;
      offsets[c] = startV;
      counts[c] = vertsPerCable;

      const xStart = rng() * 6000;
      const yStart = rng() * 1400;
      const ductX = xStart + (rng() > 0.5 ? 250 : -250);
      const yEnd = rng() * 1400;
      const xEnd = ductX + (rng() > 0.5 ? 220 : -220);

      const pts: [number, number][] = [
        [xStart, yStart],
        [ductX, yStart],
        [ductX, (yStart + yEnd) * 0.5],
        [ductX, yEnd],
        [xEnd, yEnd],
      ];

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (let v = 0; v < vertsPerCable; v++) {
        const [px, py] = pts[v]!;
        const f = (startV + v) * 2;
        vertices[f] = px;
        vertices[f + 1] = py;
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }

      entries[c] = { minX, minY, maxX, maxY, item: c };
    }

    const tree = new SpatialRTree<number>(16);
    tree.load(entries);

    // 200 probes: half near actual segments (guaranteed hits), half random across world
    for (let q = 0; q < 200; q++) {
      let px: number;
      let py: number;
      if (q < 100) {
        const targetCable = q % cableCount;
        const seg = q % (vertsPerCable - 1);
        const f0 = (offsets[targetCable]! + seg) * 2;
        const t = rng();
        px = vertices[f0]! + (vertices[f0 + 2]! - vertices[f0]!) * t + (rng() - 0.5) * 8;
        py = vertices[f0 + 1]! + (vertices[f0 + 3]! - vertices[f0 + 1]!) * t + (rng() - 0.5) * 8;
      } else {
        px = rng() * 6000;
        py = rng() * 1400;
      }

      const tol = 8;
      const actual = hitTestPackedCables(tree, vertices, offsets, counts, px, py, tol);
      const expected = bruteForceHitTestPackedCables(vertices, offsets, counts, px, py, tol);

      if (expected === null) {
        expect(actual).toBeNull();
      } else {
        expect(actual).not.toBeNull();
        expect(actual!.cableIndex).toBe(expected.cableIndex);
        expect(actual!.segmentIndex).toBe(expected.segmentIndex);
        expect(actual!.distancePx).toBeCloseTo(expected.distancePx, 5);
      }
    }

    // Crossing cables: verify closest wins and non-finite coords return null
    expect(hitTestPackedCables(tree, vertices, offsets, counts, Number.NaN, 0, 8)).toBeNull();
  });
});

// ===========================================================================
// 3. 100-Rack / 3,000-Device / 5,000-Cable Performance Benchmark
// ===========================================================================

describe('100-Rack / 3,000-Device / 5,000-Cable Spatial Performance', () => {
  it('bulk-loads 5,000 cables in <25 ms and executes 1,000 point queries with median <0.5 ms', () => {
    const rng = createRng(424242);

    // 1. Build 100 racks x 30 devices = 3,000 devices
    const sw24 = makeSwitchCatalog('sw-24p', 24, 4);
    const catalog = new Map<string, DeviceCatalogItem>([[sw24.id, sw24]]);

    const racks: RackModel[] = new Array(100);
    for (let r = 0; r < 100; r++) {
      const devices: DeviceInstance[] = new Array(30);
      for (let d = 0; d < 30; d++) {
        devices[d] = {
          instanceId: `r${r}-d${d}`,
          catalogId: sw24.id,
          rackId: `rack-${r}`,
          startU: d + 1,
          uHeight: 1,
          face: 'front',
        };
      }
      racks[r] = makeRack(`rack-${r}`, 42, 0, devices);
    }

    const tGeoStart = performance.now();
    const worldIndex = buildWorldGeometryIndex(racks, catalog, 'front');
    const geoBuildMs = performance.now() - tGeoStart;

    expect(worldIndex.racksById.size).toBe(100);
    expect(worldIndex.devicesById.size).toBe(3000);
    expect(worldIndex.portsByKey.size).toBe(3000 * 28); // 84,000 ports

    // 2. Pack 5,000 structured multi-segment cables (6 vertices each = 30,000 vertices)
    const cableCount = 5000;
    const vertsPerCable = 6;
    const vertices = new Float32Array(cableCount * vertsPerCable * 2);
    const offsets = new Uint32Array(cableCount);
    const counts = new Uint32Array(cableCount);
    const cableEntries: SpatialEntry<number>[] = new Array(cableCount);

    for (let c = 0; c < cableCount; c++) {
      const rA = Math.floor(rng() * 100);
      const rB = rng() < 0.75 ? rA : Math.min(99, Math.max(0, rA + Math.floor(rng() * 5) - 2));
      const dA = Math.floor(rng() * 30);
      const dB = (dA + 1 + Math.floor(rng() * 29)) % 30;
      const pIdxA = (c % 24) + 1;
      const pIdxB = ((c + 7) % 24) + 1;

      const ptA = resolveEndpointWorldPoint(worldIndex, {
        rackId: `rack-${rA}`,
        deviceInstanceId: `r${rA}-d${dA}`,
        portId: `gi1/0/${pIdxA}`,
        face: 'front',
      })!;
      const ptB = resolveEndpointWorldPoint(worldIndex, {
        rackId: `rack-${rB}`,
        deviceInstanceId: `r${rB}-d${dB}`,
        portId: `gi1/0/${pIdxB}`,
        face: 'front',
      })!;

      const rackA = worldIndex.racksById.get(`rack-${rA}`)!;
      const rackB = worldIndex.racksById.get(`rack-${rB}`)!;
      const ductA = c % 2 === 0 ? rackA.leftDuctX : rackA.rightDuctX;
      const ductB = c % 2 === 0 ? rackB.leftDuctX : rackB.rightDuctX;
      const trayY = rA === rB ? (ptA.y + ptB.y) * 0.5 : rackA.topTrayY;

      const startV = c * vertsPerCable;
      offsets[c] = startV;
      counts[c] = vertsPerCable;

      const pts: [number, number][] = [
        [ptA.x, ptA.y],
        [ductA, ptA.y],
        [ductA, trayY],
        [ductB, trayY],
        [ductB, ptB.y],
        [ptB.x, ptB.y],
      ];

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (let v = 0; v < vertsPerCable; v++) {
        const [x, y] = pts[v]!;
        const f = (startV + v) * 2;
        vertices[f] = x;
        vertices[f + 1] = y;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }

      cableEntries[c] = { minX, minY, maxX, maxY, item: c };
    }

    // 3. Benchmark STR bulk load of 5,000 cable bounding boxes
    const tree = new SpatialRTree<number>(16);
    const tLoadStart = performance.now();
    tree.load(cableEntries);
    const bulkLoadMs = performance.now() - tLoadStart;

    expect(tree.size).toBe(cableCount);
    expect(bulkLoadMs).toBeLessThan(25);

    // 4. Benchmark 1,000 point queries & 1,000 exact polyline hit-tests
    const worldMaxX = 100 * RACK_STRIDE_PX;
    const worldMaxY = 42 * U_HEIGHT_PX + RACK_HEADER_PX + RACK_FOOTER_PX;
    const queryPoints: [number, number][] = new Array(1000);
    for (let i = 0; i < 1000; i++) {
      if (i % 2 === 0) {
        // Probe directly near an existing cable segment
        const c = (i * 5) % cableCount;
        const f = (offsets[c]! + 1) * 2;
        queryPoints[i] = [vertices[f]! + 1.5, vertices[f + 1]! + 1.5];
      } else {
        queryPoints[i] = [rng() * worldMaxX, rng() * worldMaxY];
      }
    }

    const pointQuerySamples: number[] = new Array(1000);
    let totalCandidates = 0;
    for (let i = 0; i < 1000; i++) {
      const [qx, qy] = queryPoints[i]!;
      const t0 = performance.now();
      const hits = tree.queryPoint(qx, qy, 6);
      pointQuerySamples[i] = performance.now() - t0;
      totalCandidates += hits.length;
    }

    const hitTestSamples: number[] = new Array(1000);
    let hitCount = 0;
    for (let i = 0; i < 1000; i++) {
      const [qx, qy] = queryPoints[i]!;
      const t0 = performance.now();
      const hit = hitTestPackedCables(tree, vertices, offsets, counts, qx, qy, 6);
      hitTestSamples[i] = performance.now() - t0;
      if (hit !== null) hitCount++;
    }

    pointQuerySamples.sort((a, b) => a - b);
    hitTestSamples.sort((a, b) => a - b);

    const pointP50 = percentile(pointQuerySamples, 50);
    const pointP95 = percentile(pointQuerySamples, 95);
    const hitP50 = percentile(hitTestSamples, 50);
    const hitP95 = percentile(hitTestSamples, 95);

    expect(totalCandidates).toBeGreaterThan(0);
    expect(hitCount).toBeGreaterThanOrEqual(500);
    expect(pointP50).toBeLessThan(0.5);
    expect(hitP50).toBeLessThan(0.5);

    console.info(
      `[engine-spatial perf] 100 racks / 3,000 devices / 84,000 ports index=${geoBuildMs.toFixed(2)}ms | ` +
        `5,000-cable STR load=${bulkLoadMs.toFixed(2)}ms | ` +
        `queryPoint p50=${pointP50.toFixed(4)}ms p95=${pointP95.toFixed(4)}ms | ` +
        `hitTestPackedCables p50=${hitP50.toFixed(4)}ms p95=${hitP95.toFixed(4)}ms`
    );
  });
});
