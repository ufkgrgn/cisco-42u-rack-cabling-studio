// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  CABLE_CATEGORY_CODE,
  CableRouteSupersededError,
  CableWorkerClient,
  CableWorkerDisposedError,
  DEFAULT_CABLE_COLOR,
  getCableCategoryCode,
  getPackedGeometryTransferables,
  makeEndpointKey,
  parseHexColorToUint32,
  routeCablesPacked,
  type CableEndpointGeometry,
  type CableRouteInput,
  type CableRouteItem,
  type CableWorkerLike,
  type CableWorkerRequest,
  type CableWorkerResponse,
  type PackedCableGeometry,
} from '../../src/engine/cabling';
import { handleCableWorkerMessage } from '../../src/engine/cabling/cableRouter.worker';
import type { CableRun } from '../../src/core/types';

// Canonical EIA-310-D rack layout constants matching RackContainer & worldGeometry
const RACK_WIDTH_PX = 634;
const RACK_STRIDE_PX = 754;
const RACK_HEADER_PX = 32;
const RACK_FOOTER_PX = 32;
const U_HEIGHT_PX = 32;
const LEFT_DUCT_OFFSET = 26;
const RIGHT_DUCT_OFFSET = 608;
const TOP_TRAY_Y = -40;

function makeRackEndpoint(
  rackIndex: number,
  uSlot: number,
  xPctInChassis: number,
  totalU = 42
): CableEndpointGeometry {
  const rackX = rackIndex * RACK_STRIDE_PX;
  const rackHeight = totalU * U_HEIGHT_PX + RACK_HEADER_PX + RACK_FOOTER_PX;
  const x = rackX + 53 + 24 + xPctInChassis * 480;
  const y = RACK_HEADER_PX + (totalU - uSlot) * U_HEIGHT_PX + U_HEIGHT_PX * 0.5;
  return {
    x,
    y,
    rackId: `rack-${rackIndex}`,
    rackX,
    rackWidth: RACK_WIDTH_PX,
    rackHeight,
    topTrayY: TOP_TRAY_Y,
    leftDuctX: rackX + LEFT_DUCT_OFFSET,
    rightDuctX: rackX + RIGHT_DUCT_OFFSET,
  };
}

function getCableVertices(
  geo: PackedCableGeometry,
  index: number
): Array<{ x: number; y: number }> {
  const offset = geo.vertexOffsets[index]!;
  const count = geo.vertexCounts[index]!;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < count; i++) {
    const base = (offset + i) * 2;
    pts.push({ x: geo.vertices[base]!, y: geo.vertices[base + 1]! });
  }
  return pts;
}

/** Extract the vertical duct X coordinate (the longest vertical segment's X) */
function findVerticalDuctX(pts: Array<{ x: number; y: number }>): number {
  let maxVertLen = -1;
  let ductX = Number.NaN;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    if (dx < 0.05 && dy > maxVertLen) {
      maxVertLen = dy;
      ductX = (a.x + b.x) * 0.5;
    }
  }
  return ductX;
}

describe('parseHexColorToUint32 & category codes', () => {
  it('parses standard, shorthand, 0x-prefixed, RGBA, and named colors', () => {
    expect(parseHexColorToUint32('#3b82f6')).toBe(0x3b82f6);
    expect(parseHexColorToUint32('3B82F6')).toBe(0x3b82f6);
    expect(parseHexColorToUint32('0x22c55e')).toBe(0x22c55e);
    expect(parseHexColorToUint32('#f0a')).toBe(0xff00aa);
    expect(parseHexColorToUint32('#ef4444cc')).toBe(0xef4444);
    expect(parseHexColorToUint32('Red')).toBe(0xef4444);
    expect(parseHexColorToUint32('  yellow  ')).toBe(0xeab308);
    expect(parseHexColorToUint32('not-a-color')).toBe(DEFAULT_CABLE_COLOR);
    expect(parseHexColorToUint32('', 0x112233)).toBe(0x112233);
  });

  it('maps cable categories to exact uint8 binary codes', () => {
    expect(getCableCategoryCode('copper')).toBe(CABLE_CATEGORY_CODE.copper);
    expect(getCableCategoryCode('fiber')).toBe(CABLE_CATEGORY_CODE.fiber);
    expect(getCableCategoryCode('dac')).toBe(CABLE_CATEGORY_CODE.dac);
    expect(getCableCategoryCode('power')).toBe(CABLE_CATEGORY_CODE.power);
    expect(CABLE_CATEGORY_CODE.copper).toBe(0);
    expect(CABLE_CATEGORY_CODE.fiber).toBe(1);
    expect(CABLE_CATEGORY_CODE.dac).toBe(2);
    expect(CABLE_CATEGORY_CODE.power).toBe(3);
  });
});

describe('routeCablesPacked — Intra-rack structured routing', () => {
  it('selects left vs right vertical duct by midpoint proximity and honors ductSide overrides', () => {
    const endpointsByKey: Record<string, CableEndpointGeometry> = {
      'sw1::p1': makeRackEndpoint(0, 40, 0.1), // left side
      'sw2::p1': makeRackEndpoint(0, 30, 0.15), // left side
      'sw1::p48': makeRackEndpoint(0, 40, 0.9), // right side
      'sw2::p48': makeRackEndpoint(0, 30, 0.85), // right side
    };

    const cables: CableRouteItem[] = [
      {
        id: 'c-left-auto',
        fromKey: 'sw1::p1',
        toKey: 'sw2::p1',
        color: '#3b82f6',
        category: 'copper',
        routingStyle: 'structured',
      },
      {
        id: 'c-right-auto',
        fromKey: 'sw1::p48',
        toKey: 'sw2::p48',
        color: '#22c55e',
        category: 'fiber',
        routingStyle: 'structured',
      },
      {
        id: 'c-left-forced-right',
        fromKey: 'sw1::p1',
        toKey: 'sw2::p1',
        color: '#f97316',
        category: 'dac',
        routingStyle: 'structured',
        ductSide: 'right',
      },
      {
        id: 'c-right-forced-left',
        fromKey: 'sw1::p48',
        toKey: 'sw2::p48',
        color: '#ef4444',
        category: 'power',
        routingStyle: 'structured',
        ductSide: 'left',
      },
    ];

    const geo = routeCablesPacked({ cables, endpointsByKey });
    expect(geo.cableIds).toEqual([
      'c-left-auto',
      'c-right-auto',
      'c-left-forced-right',
      'c-right-forced-left',
    ]);
    expect(geo.rackIds).toEqual(['rack-0', 'rack-0', 'rack-0', 'rack-0']);
    expect(Array.from(geo.categoryCodes)).toEqual([0, 1, 2, 3]);

    const ductLeftAuto = findVerticalDuctX(getCableVertices(geo, 0));
    const ductRightAuto = findVerticalDuctX(getCableVertices(geo, 1));
    const ductForcedRight = findVerticalDuctX(getCableVertices(geo, 2));
    const ductForcedLeft = findVerticalDuctX(getCableVertices(geo, 3));

    expect(ductLeftAuto).toBeLessThan(60); // near leftDuctX = 26
    expect(ductRightAuto).toBeGreaterThan(580); // near rightDuctX = 608
    expect(ductForcedRight).toBeGreaterThan(580);
    expect(ductForcedLeft).toBeLessThan(60);

    // Every cable starts and ends at its exact endpoints and has filleted corners (> 4 pts)
    const pts0 = getCableVertices(geo, 0);
    expect(pts0.length).toBeGreaterThan(6);
    expect(pts0[0]!.x).toBeCloseTo(endpointsByKey['sw1::p1']!.x, 2);
    expect(pts0[0]!.y).toBeCloseTo(endpointsByKey['sw1::p1']!.y, 2);
    expect(pts0[pts0.length - 1]!.x).toBeCloseTo(endpointsByKey['sw2::p1']!.x, 2);
    expect(pts0[pts0.length - 1]!.y).toBeCloseTo(endpointsByKey['sw2::p1']!.y, 2);
  });

  it('spreads overlapping parallel cables into distinct duct X lanes without stacking', () => {
    const endpointsByKey: Record<string, CableEndpointGeometry> = {};
    const cables: CableRouteItem[] = [];

    for (let i = 0; i < 6; i++) {
      const fromKey = `swA::p${i}`;
      const toKey = `swB::p${i}`;
      endpointsByKey[fromKey] = makeRackEndpoint(0, 40 - i, 0.12);
      endpointsByKey[toKey] = makeRackEndpoint(0, 15 - i, 0.12);
      cables.push({
        id: `parallel-${i}`,
        fromKey,
        toKey,
        color: '#38bdf8',
        category: 'copper',
        routingStyle: 'structured',
        ductSide: 'left',
      });
    }

    const geo = routeCablesPacked({
      cables,
      endpointsByKey,
      options: { laneSpacingPx: 4 },
    });

    const ductXs = cables.map((_, idx) => findVerticalDuctX(getCableVertices(geo, idx)));
    const uniqueDuctXs = new Set(ductXs.map((x) => Math.round(x * 100) / 100));
    expect(uniqueDuctXs.size).toBe(6);

    // All lanes stay safely inside the rack's left vertical channel [0, 53]
    for (const dx of ductXs) {
      expect(dx).toBeGreaterThan(0);
      expect(dx).toBeLessThan(53);
    }
  });

  it('reuses lane 0 for vertically non-overlapping cables in the same duct', () => {
    const endpointsByKey: Record<string, CableEndpointGeometry> = {
      'topA::p1': makeRackEndpoint(0, 42, 0.1),
      'topB::p1': makeRackEndpoint(0, 38, 0.1),
      'botA::p1': makeRackEndpoint(0, 6, 0.1),
      'botB::p1': makeRackEndpoint(0, 2, 0.1),
    };

    const geo = routeCablesPacked({
      cables: [
        {
          id: 'top-run',
          fromKey: 'topA::p1',
          toKey: 'topB::p1',
          color: '#3b82f6',
          category: 'copper',
          routingStyle: 'structured',
          ductSide: 'left',
        },
        {
          id: 'bot-run',
          fromKey: 'botA::p1',
          toKey: 'botB::p1',
          color: '#3b82f6',
          category: 'copper',
          routingStyle: 'structured',
          ductSide: 'left',
        },
      ],
      endpointsByKey,
    });

    const xTop = findVerticalDuctX(getCableVertices(geo, 0));
    const xBot = findVerticalDuctX(getCableVertices(geo, 1));
    expect(xTop).toBeCloseTo(LEFT_DUCT_OFFSET, 2);
    expect(xBot).toBeCloseTo(LEFT_DUCT_OFFSET, 2);
  });

  it('supports Core CableRun endpoint references directly and skips dangling cables cleanly', () => {
    const endpointsByKey: Record<string, CableEndpointGeometry> = {
      [makeEndpointKey('dev-1', 'gi1/0/1')]: makeRackEndpoint(0, 35, 0.2),
      [makeEndpointKey('dev-2', 'gi1/0/2')]: makeRackEndpoint(0, 25, 0.25),
    };

    const validRun: CableRun = {
      id: 'run-valid',
      from: { rackId: 'rack-0', deviceInstanceId: 'dev-1', portId: 'gi1/0/1', face: 'front' },
      to: { rackId: 'rack-0', deviceInstanceId: 'dev-2', portId: 'gi1/0/2', face: 'front' },
      color: '#10b981',
      category: 'copper',
      routingStyle: 'structured',
    };

    const danglingRun: CableRun = {
      id: 'run-dangling',
      from: { rackId: 'rack-0', deviceInstanceId: 'dev-1', portId: 'gi1/0/1', face: 'front' },
      to: { rackId: 'rack-0', deviceInstanceId: 'dev-missing', portId: 'gi1/0/9', face: 'front' },
      color: '#ef4444',
      category: 'fiber',
      routingStyle: 'structured',
    };

    const geo = routeCablesPacked({
      cables: [danglingRun, validRun],
      endpointsByKey,
    });

    expect(geo.cableIds).toEqual(['run-valid']);
    expect(geo.vertexOffsets.length).toBe(1);
    expect(geo.vertexCounts.length).toBe(1);
    expect(geo.colors.length).toBe(1);
    expect(geo.bounds.length).toBe(4);
    expect(geo.lengthMeters.length).toBe(1);
    expect(geo.categoryCodes.length).toBe(1);
    // Tightly packed buffers for Transferable zero-copy
    expect(geo.vertices.byteLength).toBe(geo.vertices.buffer.byteLength);
    expect(geo.vertexOffsets.byteLength).toBe(geo.vertexOffsets.buffer.byteLength);
  });

  it('keeps D-ring leads vertical until the single bend into the channel', () => {
    const a = makeRackEndpoint(0, 25, 0.4);
    const b = makeRackEndpoint(0, 23, 0.6);
    const row = a.y + 32;
    const points = getCableVertices(routeCablesPacked({
      endpointsByKey: {a,b},
      cables: [{id:'vertical',fromKey:'a',toKey:'b',category:'copper',color:'#00ff00',
        routingStyle:'structured',organizerYs:[row,row+5],viaSideDuct:true}],
    }),0);
    for (const p of points) {
      if (p.y < row-10) expect(p.x).toBe(a.x);
      if (p.y > row+15) expect(p.x).toBe(b.x);
    }
  });

  it('crosses both guide rows before rising to the inter-rack tray', () => {
    const a = makeRackEndpoint(0, 25, 0.4);
    const b = makeRackEndpoint(1, 18, 0.6);
    a.guideY = a.y + 32;
    b.guideY = b.y - 32;
    const points = getCableVertices(routeCablesPacked({
      endpointsByKey: {a,b},
      cables: [{id:'guided',fromKey:'a',toKey:'b',category:'copper',color:'#00ff00',routingStyle:'structured'}],
    }),0);
    for (const ep of [a,b]) {
      expect(points.some((p,i) => p.y === ep.guideY && points[i+1]?.y === ep.guideY &&
        Math.abs(points[i+1]!.x-p.x)>100)).toBe(true);
    }
    expect(points[0]).toEqual({x:a.x,y:a.y});
    expect(points.at(-1)).toEqual({x:b.x,y:b.y});
  });

  it('handles same-U structured routing, organizer channels, and non-finite coordinates safely', () => {
    const epA = makeRackEndpoint(0, 20, 0.15);
    const epB = makeRackEndpoint(0, 20, 0.35);
    const epOrgStart = makeRackEndpoint(0, 32, 0.2);
    const epOrgEnd = makeRackEndpoint(0, 18, 0.25);
    const organizerY = epOrgStart.y + 32; // 1U organizer directly below U32

    const geo = routeCablesPacked({
      cables: [
        {
          id: 'same-u',
          fromKey: 'a',
          toKey: 'b',
          color: '#38bdf8',
          category: 'copper',
          routingStyle: 'structured',
          ductSide: 'left',
        },
        {
          id: 'with-org',
          fromKey: 'orgA',
          toKey: 'orgB',
          color: '#22c55e',
          category: 'copper',
          routingStyle: 'structured',
          ductSide: 'left',
          organizerYs: [organizerY, epOrgEnd.y + 32],
        },
        {
          id: 'nan-cable',
          fromKey: 'bad',
          toKey: 'b',
          color: '#ef4444',
          category: 'copper',
          routingStyle: 'structured',
        },
      ],
      endpointsByKey: {
        a: epA,
        b: epB,
        orgA: epOrgStart,
        orgB: epOrgEnd,
        bad: { ...epA, x: Number.NaN, y: Number.POSITIVE_INFINITY },
      },
    });

    expect(geo.cableIds).toEqual(['same-u', 'with-org']);
    const sameUPts = getCableVertices(geo, 0);
    expect(sameUPts.length).toBeGreaterThan(4);
    expect(Math.min(...sameUPts.map((p) => p.x))).toBeCloseTo(LEFT_DUCT_OFFSET, 1);
    expect(sameUPts[0]!.x).toBeCloseTo(epA.x, 2);
    expect(sameUPts[sameUPts.length - 1]!.x).toBeCloseTo(epB.x, 2);

    const orgPts = getCableVertices(geo, 1);
    expect(orgPts.some((p) => Math.abs(p.y - organizerY) < 0.5)).toBe(true);
  });

  it('routes a shared-organizer cable across the organizer row without a duct detour', () => {
    const epA = makeRackEndpoint(0, 20, 0.15);
    const epB = makeRackEndpoint(0, 22, 0.35);
    const organizerY = makeRackEndpoint(0, 21, 0.25).y;

    const geo = routeCablesPacked({
      cables: [
        {
          id: 'shared-org',
          fromKey: 'a',
          toKey: 'b',
          color: '#22c55e',
          category: 'copper',
          routingStyle: 'structured',
          ductSide: 'left',
          organizerYs: [organizerY, organizerY],
        },
      ],
      endpointsByKey: { a: epA, b: epB },
    });

    const pts = getCableVertices(geo, 0);
    expect(Math.min(...pts.map((p) => p.x))).toBeGreaterThan(LEFT_DUCT_OFFSET + 20);
    expect(pts.some((p) => Math.abs(p.y - organizerY) < 0.5)).toBe(true);
    expect(pts[0]!.x).toBeCloseTo(epA.x, 2);
    expect(pts[pts.length - 1]!.x).toBeCloseTo(epB.x, 2);
  });

  it('sends a D-ring shared-organizer cable out to the side channel', () => {
    const epA = makeRackEndpoint(0, 20, 0.15);
    const epB = makeRackEndpoint(0, 22, 0.35);
    const organizerY = makeRackEndpoint(0, 21, 0.25).y;

    const geo = routeCablesPacked({
      cables: [
        {
          id: 'dring-org',
          fromKey: 'a',
          toKey: 'b',
          color: '#22c55e',
          category: 'copper',
          routingStyle: 'structured',
          ductSide: 'left',
          organizerYs: [organizerY, organizerY + 6],
          viaSideDuct: true,
        },
      ],
      endpointsByKey: { a: epA, b: epB },
    });

    const pts = getCableVertices(geo, 0);
    expect(Math.min(...pts.map((p) => p.x))).toBeLessThan(LEFT_DUCT_OFFSET + 20);
    expect(pts.some((p) => Math.abs(p.y - organizerY) < 0.5)).toBe(true);
    expect(pts[0]!.x).toBeCloseTo(epA.x, 2);
    expect(pts[pts.length - 1]!.x).toBeCloseTo(epB.x, 2);
  });
});

describe('routeCablesPacked — Inter-rack overhead ladder-tray routing', () => {
  it('routes inter-rack cables up into distinct overhead ladder-tray lanes above cabinets', () => {
    const endpointsByKey: Record<string, CableEndpointGeometry> = {
      'r0-sw::p1': makeRackEndpoint(0, 30, 0.8),
      'r2-sw::p1': makeRackEndpoint(2, 20, 0.2),
      'r0-sw::p2': makeRackEndpoint(0, 28, 0.82),
      'r2-sw::p2': makeRackEndpoint(2, 18, 0.22),
      'r0-sw::p3': makeRackEndpoint(0, 26, 0.84),
      'r2-sw::p3': makeRackEndpoint(2, 16, 0.24),
    };

    const cables: CableRouteItem[] = [
      {
        id: 'trunk-1',
        fromKey: 'r0-sw::p1',
        toKey: 'r2-sw::p1',
        color: '#f59e0b',
        category: 'fiber',
        routingStyle: 'structured',
      },
      {
        id: 'trunk-2',
        fromKey: 'r0-sw::p2',
        toKey: 'r2-sw::p2',
        color: '#f59e0b',
        category: 'fiber',
        routingStyle: 'structured',
      },
      {
        id: 'trunk-3',
        fromKey: 'r0-sw::p3',
        toKey: 'r2-sw::p3',
        color: '#f59e0b',
        category: 'fiber',
        routingStyle: 'structured',
      },
    ];

    const geo = routeCablesPacked({
      cables,
      endpointsByKey,
      options: { overheadTrayGapPx: 6 },
    });

    expect(geo.rackIds).toEqual(['inter-rack', 'inter-rack', 'inter-rack']);

    const minYs = [0, 1, 2].map((i) => geo.bounds[i * 4 + 1]!);
    // All 3 climb above cabinets (<= TOP_TRAY_Y = -40) and stack in distinct overhead tray lanes
    expect(minYs[0]).toBeCloseTo(TOP_TRAY_Y, 1);
    expect(minYs[1]).toBeCloseTo(TOP_TRAY_Y - 6, 1);
    expect(minYs[2]).toBeCloseTo(TOP_TRAY_Y - 12, 1);
    expect(new Set(minYs.map((y) => Math.round(y))).size).toBe(3);

    // Check endpoints & horizontal span
    const pts0 = getCableVertices(geo, 0);
    expect(pts0[0]!.x).toBeCloseTo(endpointsByKey['r0-sw::p1']!.x, 2);
    expect(pts0[pts0.length - 1]!.x).toBeCloseTo(endpointsByKey['r2-sw::p1']!.x, 2);
  });

  it('tags inter-rack direct cables with rackIds[i] === "inter-rack"', () => {
    const geo = routeCablesPacked({
      cables: [
        {
          id: 'inter-direct',
          fromKey: 'a',
          toKey: 'b',
          color: '#06b6d4',
          category: 'dac',
          routingStyle: 'direct',
        },
      ],
      endpointsByKey: {
        a: makeRackEndpoint(0, 20, 0.8),
        b: makeRackEndpoint(1, 20, 0.2),
      },
    });

    expect(geo.rackIds).toEqual(['inter-rack']);
    expect(geo.categoryCodes[0]).toBe(CABLE_CATEGORY_CODE.dac);
  });
});

describe('routeCablesPacked — Direct sag routing & EIA-310-D length metrology', () => {
  it('generates a smooth downward sag curve dipping strictly below the straight chord', () => {
    const epA = makeRackEndpoint(0, 30, 0.15);
    const epB = makeRackEndpoint(0, 26, 0.85);
    const geo = routeCablesPacked({
      cables: [
        {
          id: 'direct-1',
          fromKey: 'a',
          toKey: 'b',
          color: '#a855f7',
          category: 'copper',
          routingStyle: 'direct',
        },
      ],
      endpointsByKey: { a: epA, b: epB },
      options: { curveSegments: 16 },
    });

    expect(geo.vertexCounts[0]).toBe(17);
    const pts = getCableVertices(geo, 0);
    expect(pts[0]!.x).toBeCloseTo(epA.x, 2);
    expect(pts[0]!.y).toBeCloseTo(epA.y, 2);
    expect(pts[16]!.x).toBeCloseTo(epB.x, 2);
    expect(pts[16]!.y).toBeCloseTo(epB.y, 2);

    // Every interior point must dip strictly below (+Y) the linear chord
    for (let i = 1; i < pts.length - 1; i++) {
      const t = i / (pts.length - 1);
      const chordY = epA.y + (epB.y - epA.y) * t;
      expect(pts[i]!.y).toBeGreaterThan(chordY);
    }

    // Midpoint dip is the maximum sag relative to chord
    const midChordY = (epA.y + epB.y) * 0.5;
    expect(pts[8]!.y - midChordY).toBeGreaterThan(10);
  });

  it('computes physically monotonic EIA-310-D lengths (1U neighbor < 40U span < inter-rack)', () => {
    const endpointsByKey: Record<string, CableEndpointGeometry> = {
      'r0-u41': makeRackEndpoint(0, 41, 0.2),
      'r0-u40': makeRackEndpoint(0, 40, 0.22),
      'r0-u1': makeRackEndpoint(0, 1, 0.2),
      'r3-u20': makeRackEndpoint(3, 20, 0.2),
      'r0-u20': makeRackEndpoint(0, 20, 0.8),
    };

    const geo = routeCablesPacked({
      cables: [
        {
          id: 'neighbor-1u-direct',
          fromKey: 'r0-u41',
          toKey: 'r0-u40',
          color: '#3b82f6',
          category: 'copper',
          routingStyle: 'direct',
        },
        {
          id: 'neighbor-1u-structured',
          fromKey: 'r0-u41',
          toKey: 'r0-u40',
          color: '#3b82f6',
          category: 'copper',
          routingStyle: 'structured',
        },
        {
          id: 'span-40u-structured',
          fromKey: 'r0-u41',
          toKey: 'r0-u1',
          color: '#22c55e',
          category: 'copper',
          routingStyle: 'structured',
        },
        {
          id: 'inter-rack-3hops',
          fromKey: 'r0-u20',
          toKey: 'r3-u20',
          color: '#eab308',
          category: 'fiber',
          routingStyle: 'structured',
        },
      ],
      endpointsByKey,
    });

    const len1uDirect = geo.lengthMeters[0]!;
    const len1uStructured = geo.lengthMeters[1]!;
    const len40u = geo.lengthMeters[2]!;
    const lenInterRack = geo.lengthMeters[3]!;

    // Minimum floor of 0.3m and 0.1m rounding precision
    expect(len1uDirect).toBeGreaterThanOrEqual(0.3);
    expect(len1uDirect).toBeLessThanOrEqual(0.6);
    expect(len1uStructured).toBeGreaterThanOrEqual(0.4);
    expect(len1uStructured).toBeLessThan(1.0);

    // 40U vertical span (40 * 44.45mm = 1.778m + horizontal duct runs + connectors + slack)
    expect(len40u).toBeGreaterThan(2.0);
    expect(len40u).toBeLessThan(3.2);

    // 3-rack overhead ladder-tray run (~2.2m horizontal + ~2m vertical rise/drop + slack)
    expect(lenInterRack).toBeGreaterThan(4.0);
    expect(lenInterRack).toBeGreaterThan(len40u);
    expect(len40u).toBeGreaterThan(len1uStructured);
    expect(len1uStructured).toBeGreaterThanOrEqual(len1uDirect);

    // Verify 0.1m rounding increments
    for (const len of [len1uDirect, len1uStructured, len40u, lenInterRack]) {
      expect(Math.abs(len * 10 - Math.round(len * 10))).toBeLessThan(1e-4);
    }
  });
});

describe('Web Worker handler & CableWorkerClient', () => {
  it('worker handler packages all 8 distinct ArrayBuffers as Transferables', () => {
    const input: CableRouteInput = {
      cables: [
        {
          id: 'w-1',
          fromKey: 'a',
          toKey: 'b',
          color: '#38bdf8',
          category: 'fiber',
          routingStyle: 'structured',
        },
      ],
      endpointsByKey: {
        a: makeRackEndpoint(0, 35, 0.2),
        b: makeRackEndpoint(0, 20, 0.25),
      },
    };

    const { response, transfer } = handleCableWorkerMessage({
      type: 'ROUTE_CABLES',
      requestId: 7,
      input,
    });

    expect(response.type).toBe('ROUTE_RESULT');
    if (response.type !== 'ROUTE_RESULT') return;
    expect(response.requestId).toBe(7);
    expect(response.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(transfer).toHaveLength(8);
    expect(new Set(transfer).size).toBe(8);
    expect(getPackedGeometryTransferables(response.geometry)).toEqual(transfer);
  });

  it('automatically falls back to synchronous execution in Node (Worker undefined)', async () => {
    const client = new CableWorkerClient();
    expect(client.getMode()).toBe('sync');
    expect(client.isDisposed()).toBe(false);

    const geo = await client.route({
      cables: [
        {
          id: 'sync-1',
          fromKey: 'a',
          toKey: 'b',
          color: '#22c55e',
          category: 'copper',
          routingStyle: 'direct',
        },
      ],
      endpointsByKey: {
        a: makeRackEndpoint(0, 10, 0.3),
        b: makeRackEndpoint(0, 12, 0.7),
      },
    });

    expect(geo.cableIds).toEqual(['sync-1']);
    expect(geo.vertexCounts[0]).toBeGreaterThan(2);
    expect(client.getLatestRequestId()).toBe(1);

    client.dispose();
    expect(client.isDisposed()).toBe(true);
    await expect(
      client.route({ cables: [], endpointsByKey: {} })
    ).rejects.toBeInstanceOf(CableWorkerDisposedError);
  });

  it('enforces latest-wins request sequencing, drops stale responses, and cleans up on dispose', async () => {
    const receivedRequests: CableWorkerRequest[] = [];
    const terminateSpy = vi.fn();

    const mockWorker: CableWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(msg: CableWorkerRequest) {
        receivedRequests.push(msg);
      },
      terminate: terminateSpy,
    };

    const client = new CableWorkerClient({
      workerFactory: () => mockWorker,
    });
    expect(client.getMode()).toBe('worker');

    const input1: CableRouteInput = {
      cables: [
        {
          id: 'stale-cable',
          fromKey: 'a',
          toKey: 'b',
          color: '#ef4444',
          category: 'copper',
          routingStyle: 'direct',
        },
      ],
      endpointsByKey: {
        a: makeRackEndpoint(0, 10, 0.2),
        b: makeRackEndpoint(0, 12, 0.8),
      },
    };
    const input2: CableRouteInput = {
      cables: [
        {
          id: 'latest-cable',
          fromKey: 'a',
          toKey: 'b',
          color: '#22c55e',
          category: 'fiber',
          routingStyle: 'structured',
        },
      ],
      endpointsByKey: {
        a: makeRackEndpoint(0, 30, 0.2),
        b: makeRackEndpoint(0, 20, 0.25),
      },
    };

    const p1 = client.route(input1);
    const p2 = client.route(input2);

    // Request #1 is immediately superseded by #2
    await expect(p1).rejects.toBeInstanceOf(CableRouteSupersededError);
    expect(receivedRequests).toHaveLength(2);
    expect(receivedRequests[0]!.requestId).toBe(1);
    expect(receivedRequests[1]!.requestId).toBe(2);

    // Deliver STALE response #1 first -> must be dropped silently!
    const staleResult = handleCableWorkerMessage(receivedRequests[0]!);
    mockWorker.onmessage?.({ data: staleResult.response });

    // Deliver LATEST response #2 -> resolves p2 with latest geometry!
    const latestResult = handleCableWorkerMessage(receivedRequests[1]!);
    mockWorker.onmessage?.({ data: latestResult.response });

    const resolvedGeo = await p2;
    expect(resolvedGeo.cableIds).toEqual(['latest-cable']);
    expect(resolvedGeo.categoryCodes[0]).toBe(CABLE_CATEGORY_CODE.fiber);

    // Test worker error response handling
    const p3 = client.route(input2);
    const errResp: CableWorkerResponse = {
      type: 'ROUTE_ERROR',
      requestId: 3,
      error: 'Simulated worker failure',
    };
    mockWorker.onmessage?.({ data: errResp });
    await expect(p3).rejects.toThrow('Simulated worker failure');

    // Test dispose() rejects pending request and terminates worker cleanly
    const p4 = client.route(input2);
    client.dispose();
    await expect(p4).rejects.toBeInstanceOf(CableWorkerDisposedError);
    expect(terminateSpy).toHaveBeenCalledTimes(1);
    expect(mockWorker.onmessage).toBeNull();
    expect(mockWorker.onerror).toBeNull();

    // Calling dispose() again is a safe no-op
    client.dispose();
    expect(terminateSpy).toHaveBeenCalledTimes(1);
  });
});

describe('Performance benchmark — 5,000 cables across 100 racks', () => {
  it('routes and packs 5,000 mixed cables cleanly with zero NaN/Infinity and fast runtime', () => {
    const RACK_COUNT = 100;
    const TOTAL_CABLES = 5000;
    const endpointsByKey: Record<string, CableEndpointGeometry> = {};
    const cables: CableRouteItem[] = [];

    const palette = ['#3b82f6', '#22c55e', '#eab308', '#ef4444', '#f97316', '#a855f7'];
    const categories = ['copper', 'fiber', 'dac', 'power'] as const;

    // Populate 20 endpoints per rack (2,000 ports across 100 racks)
    for (let r = 0; r < RACK_COUNT; r++) {
      for (let p = 0; p < 20; p++) {
        const u = 2 + p * 2; // U2..U40
        const xPct = ((p % 10) + 0.5) / 10;
        endpointsByKey[`r${r}-d${p}::p1`] = makeRackEndpoint(r, u, xPct);
      }
    }

    // 80% intra-rack structured, 10% inter-rack structured, 10% direct sag
    for (let i = 0; i < TOTAL_CABLES; i++) {
      const rackIdx = i % RACK_COUNT;
      const pA = i % 10;
      const pB = 10 + ((i * 7) % 10);
      const modeRoll = i % 10;

      let fromKey = `r${rackIdx}-d${pA}::p1`;
      let toKey = `r${rackIdx}-d${pB}::p1`;
      let routingStyle: 'structured' | 'direct' = 'structured';

      if (modeRoll === 8) {
        // Inter-rack structured trunk spanning 1..4 racks
        const targetRack = (rackIdx + 1 + (i % 4)) % RACK_COUNT;
        toKey = `r${targetRack}-d${pB}::p1`;
      } else if (modeRoll === 9) {
        routingStyle = 'direct';
      }

      cables.push({
        id: `bench-cable-${i}`,
        fromKey,
        toKey,
        color: palette[i % palette.length]!,
        category: categories[i % categories.length]!,
        routingStyle,
      });
    }

    const input: CableRouteInput = { cables, endpointsByKey };

    // Warmup one tiny pass, then measure full 5,000-cable batch
    const t0 = performance.now();
    const geo = routeCablesPacked(input);
    const elapsedMs = performance.now() - t0;

    console.log(
      `[CableRouter Benchmark] 5,000 cables (100 racks): ${elapsedMs.toFixed(2)} ms | ` +
        `${geo.vertices.length / 2} vertices (${(geo.vertices.byteLength / 1024).toFixed(1)} KB)`
    );

    expect(geo.cableIds.length).toBe(TOTAL_CABLES);
    expect(geo.rackIds.length).toBe(TOTAL_CABLES);
    expect(geo.vertexOffsets.length).toBe(TOTAL_CABLES);
    expect(geo.vertexCounts.length).toBe(TOTAL_CABLES);
    expect(geo.colors.length).toBe(TOTAL_CABLES);
    expect(geo.bounds.length).toBe(TOTAL_CABLES * 4);
    expect(geo.lengthMeters.length).toBe(TOTAL_CABLES);
    expect(geo.categoryCodes.length).toBe(TOTAL_CABLES);

    // Verify zero NaN/Infinity, tight offset continuity, and exact AABB invariants across all 5,000 cables
    let expectedOffset = 0;
    let interRackCount = 0;
    let invalidMetaCount = 0;
    let invalidAabbCount = 0;
    for (let i = 0; i < TOTAL_CABLES; i++) {
      const offset = geo.vertexOffsets[i]!;
      const count = geo.vertexCounts[i]!;
      if (offset !== expectedOffset || count < 2) invalidMetaCount++;
      expectedOffset += count;

      const bMinX = geo.bounds[i * 4]!;
      const bMinY = geo.bounds[i * 4 + 1]!;
      const bMaxX = geo.bounds[i * 4 + 2]!;
      const bMaxY = geo.bounds[i * 4 + 3]!;
      const len = geo.lengthMeters[i]!;
      if (
        !Number.isFinite(bMinX) ||
        !Number.isFinite(bMinY) ||
        !Number.isFinite(bMaxX) ||
        !Number.isFinite(bMaxY) ||
        bMinX > bMaxX ||
        bMinY > bMaxY ||
        !Number.isFinite(len) ||
        len < 0.3
      ) {
        invalidMetaCount++;
      }

      if (geo.rackIds[i] === 'inter-rack') interRackCount++;

      // Exact vertex-by-vertex AABB check across every single cable
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (let v = 0; v < count; v++) {
        const vx = geo.vertices[(offset + v) * 2]!;
        const vy = geo.vertices[(offset + v) * 2 + 1]!;
        if (vx < minX) minX = vx;
        if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy;
        if (vy > maxY) maxY = vy;
      }
      if (
        Math.abs(bMinX - minX) > 1e-3 ||
        Math.abs(bMinY - minY) > 1e-3 ||
        Math.abs(bMaxX - maxX) > 1e-3 ||
        Math.abs(bMaxY - maxY) > 1e-3
      ) {
        invalidAabbCount++;
      }
    }

    expect(invalidMetaCount).toBe(0);
    expect(invalidAabbCount).toBe(0);
    expect(expectedOffset * 2).toBe(geo.vertices.length);
    expect(interRackCount).toBe(500);

    // Full finite verification across every single float in vertices[]
    let nonFiniteVertices = 0;
    for (let f = 0; f < geo.vertices.length; f++) {
      if (!Number.isFinite(geo.vertices[f]!)) nonFiniteVertices++;
    }
    expect(nonFiniteVertices).toBe(0);

    // Tight ArrayBuffer check (zero wasted tail for zero-copy transfer)
    expect(geo.vertices.byteLength).toBe(geo.vertices.buffer.byteLength);
    expect(geo.physical?.length).toBe(TOTAL_CABLES*7);
    expect(getPackedGeometryTransferables(geo)).toHaveLength(8);

    // Performance guard: 5,000 cables should route well under 500ms even under heavy CI contention
    expect(elapsedMs).toBeLessThan(500);
  });

  it('combs same-bundleKey cables tightly side-by-side in ducts and overhead trays without collapsing onto one line', () => {
    const endpointsByKey: Record<string, CableEndpointGeometry> = {
      'r0-sw::p1': makeRackEndpoint(0, 36, 0.15),
      'r0-sw::p2': makeRackEndpoint(0, 36, 0.2),
      'r0-pp::p1': makeRackEndpoint(0, 18, 0.15),
      'r0-pp::p2': makeRackEndpoint(0, 18, 0.2),
      'r1-sw::p1': makeRackEndpoint(1, 30, 0.2),
      'r1-sw::p2': makeRackEndpoint(1, 30, 0.25),
      'r0-core::p1': makeRackEndpoint(0, 40, 0.8),
      'r0-core::p2': makeRackEndpoint(0, 40, 0.85),
    };
    const cables: CableRouteItem[] = [
      { id: 'b1-a', fromKey: 'r0-sw::p1', toKey: 'r0-pp::p1', color: '#2563eb', category: 'copper', routingStyle: 'structured', ductSide: 'left', bundleKey: 'bundle-intra-1' },
      { id: 'b1-b', fromKey: 'r0-sw::p2', toKey: 'r0-pp::p2', color: '#2563eb', category: 'copper', routingStyle: 'structured', ductSide: 'left', bundleKey: 'bundle-intra-1' },
      { id: 'b2-a', fromKey: 'r0-core::p1', toKey: 'r1-sw::p1', color: '#facc15', category: 'fiber', routingStyle: 'structured', bundleKey: 'bundle-inter-1' },
      { id: 'b2-b', fromKey: 'r0-core::p2', toKey: 'r1-sw::p2', color: '#facc15', category: 'fiber', routingStyle: 'structured', bundleKey: 'bundle-inter-1' },
      { id: 'b3-a', fromKey: 'r0-core::p1', toKey: 'r1-sw::p2', color: '#06b6d4', category: 'dac', routingStyle: 'structured', bundleKey: 'bundle-inter-2' },
    ];

    const geo = routeCablesPacked({ cables, endpointsByKey, options: { bundled: true } });
    // Intra-rack bundle stays visibly distinct (~2.2px pitch, tighter than standard 4px, never collapsed to 0)
    const ductX0 = findVerticalDuctX(getCableVertices(geo, 0));
    const ductX1 = findVerticalDuctX(getCableVertices(geo, 1));
    expect(Math.abs(ductX1 - ductX0)).toBeCloseTo(2.2, 1);
    expect(ductX0).toBeGreaterThan(0);
    expect(ductX1).toBeLessThan(53);

    // Inter-rack bundle stays visibly distinct (~2.2px pitch) on the overhead tray
    const trayY0 = geo.bounds[2 * 4 + 1]!;
    const trayY1 = geo.bounds[3 * 4 + 1]!;
    expect(Math.abs(trayY1 - trayY0)).toBeCloseTo(2.2, 1);

    // Distinct bundleKey gets its own separated band on the overhead tray
    expect(Math.abs(geo.bounds[4 * 4 + 1]! - trayY0)).toBeGreaterThanOrEqual(10);
  });
});
