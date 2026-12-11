// @vitest-environment node
import * as THREE from 'three';
import { describe, it, expect, vi } from 'vitest';
import type { DeviceCatalogItem, ProjectModel } from '../../src/core/types';
import {
  BASE_PLINTH_M,
  RACK_GAP_M,
  RACK_WIDTH_M,
  U_HEIGHT_M,
  WORLD_SCALE,
  build3DCablePathPoints,
  buildCables3DGroup,
  computePort3DPosition,
  disposeCables3DGroup,
  resolveActiveCircuitCableIds,
  updateCableHighlight3D,
  type DevicePlacementLike,
  type RackPlacementLike,
} from '../../src/engine/viewer3d/cableGeometry3d';

const TEST_CATALOG: Record<string, DeviceCatalogItem> = {
  'sw-48': {
    id: 'sw-48',
    name: 'Enterprise 48-Port Switch',
    category: 'switch',
    u: 1,
    manufacturer: 'Cisco',
    depthMm: 450,
    ports: Array.from({ length: 24 }, (_, idx) => ({
      id: `p${idx + 1}`,
      name: `Gi1/0/${idx + 1}`,
      type: 'rj45' as const,
      speed: '1G',
      facing: 'front' as const,
    })),
    rearPorts: [
      { id: 'psu1', name: 'PSU A', type: 'c14', facing: 'rear' },
      { id: 'psu2', name: 'PSU B', type: 'c14', facing: 'rear' },
    ],
  },
  'pp-24': {
    id: 'pp-24',
    name: 'Cat6A 24-Port Patch Panel',
    category: 'patch-panel',
    u: 1,
    manufacturer: 'Generic',
    depthMm: 150,
    ports: Array.from({ length: 12 }, (_, idx) => ({
      id: `pt_${idx + 1}`,
      name: `P ${idx + 1}`,
      type: 'rj45' as const,
      facing: 'front' as const,
    })),
    rearPorts: Array.from({ length: 12 }, (_, idx) => ({
      id: `rear_pt_${idx + 1}`,
      name: `Punchdown ${idx + 1}`,
      type: 'rj45' as const,
      facing: 'rear' as const,
    })),
  },
};

function makeRackPlacement(rackId: string, rackIndex: number, totalU = 42): RackPlacementLike {
  const stepX = (RACK_WIDTH_M + RACK_GAP_M) * WORLD_SCALE;
  return {
    rackId,
    centerX: rackIndex * stepX,
    widthM: RACK_WIDTH_M,
    heightM: totalU * U_HEIGHT_M,
    depthM: 1.0,
    totalU,
    baseY: BASE_PLINTH_M * WORLD_SCALE,
  };
}

function makeDevicePlacement(
  instanceId: string,
  rack: RackPlacementLike,
  startU: number,
  uHeight = 1,
  face: 'front' | 'rear' = 'front',
  chassisDepthM = 0.45
): DevicePlacementLike {
  const uUnits = U_HEIGHT_M * WORLD_SCALE;
  const centerY = rack.baseY + (startU - 1 + uHeight / 2) * uUnits;
  const rackHalfDepth = (rack.depthM * WORLD_SCALE) / 2;
  const chassisDepthUnits = chassisDepthM * WORLD_SCALE;
  return {
    instanceId,
    rackId: rack.rackId,
    centerX: rack.centerX,
    centerY,
    frontZ: rackHalfDepth,
    rearZ: rackHalfDepth - chassisDepthUnits,
    chassisWidthM: 0.4826,
    chassisHeightM: uHeight * U_HEIGHT_M,
    chassisDepthM,
    face,
  };
}

function createCircuitProject(): ProjectModel {
  return {
    schemaVersion: 3,
    id: 'proj-3d-cables',
    name: '3D Circuit Test',
    metadata: { createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    activeRackId: 'rack-mdf',
    racks: [
      {
        id: 'rack-mdf',
        name: 'MDF Rack',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 0,
        devices: [
          { instanceId: 'sw-mdf', catalogId: 'sw-48', rackId: 'rack-mdf', startU: 20, uHeight: 1, face: 'front' },
          { instanceId: 'pp-mdf', catalogId: 'pp-24', rackId: 'rack-mdf', startU: 24, uHeight: 1, face: 'front' },
        ],
      },
      {
        id: 'rack-idf',
        name: 'IDF Rack',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 950,
        devices: [
          { instanceId: 'pp-idf', catalogId: 'pp-24', rackId: 'rack-idf', startU: 24, uHeight: 1, face: 'front' },
          { instanceId: 'sw-idf', catalogId: 'sw-48', rackId: 'rack-idf', startU: 10, uHeight: 1, face: 'front' },
        ],
      },
    ],
    cables: [
      // Circuit A (3 hops across passive patch panels)
      {
        id: 'cbl-a1',
        from: { rackId: 'rack-mdf', deviceInstanceId: 'sw-mdf', portId: 'p1', face: 'front' },
        to: { rackId: 'rack-mdf', deviceInstanceId: 'pp-mdf', portId: 'pt_1', face: 'front' },
        color: 'Blue',
        category: 'copper',
        routingStyle: 'structured',
      },
      {
        id: 'cbl-a2',
        from: { rackId: 'rack-mdf', deviceInstanceId: 'pp-mdf', portId: 'rear_pt_1', face: 'rear' },
        to: { rackId: 'rack-idf', deviceInstanceId: 'pp-idf', portId: 'rear_pt_1', face: 'rear' },
        color: '#facc15',
        category: 'copper',
        routingStyle: 'structured',
      },
      {
        id: 'cbl-a3',
        from: { rackId: 'rack-idf', deviceInstanceId: 'pp-idf', portId: 'pt_1', face: 'front' },
        to: { rackId: 'rack-idf', deviceInstanceId: 'sw-idf', portId: 'p1', face: 'front' },
        color: 'Blue',
        category: 'copper',
        routingStyle: 'structured',
      },
      // Unrelated direct cable on different ports
      {
        id: 'cbl-unrelated',
        from: { rackId: 'rack-mdf', deviceInstanceId: 'sw-mdf', portId: 'p20', face: 'front' },
        to: { rackId: 'rack-mdf', deviceInstanceId: 'pp-mdf', portId: 'pt_12', face: 'front' },
        color: 'Red',
        category: 'copper',
        routingStyle: 'direct',
      },
    ],
    customCatalog: {},
  };
}

describe('viewer3d cableGeometry3d', () => {
  it('computes parametric 3D port coordinates left-to-right and top-to-bottom', () => {
    const rack = makeRackPlacement('rack-mdf', 0, 42);
    const dev = makeDevicePlacement('sw-mdf', rack, 20, 1, 'front', 0.45);
    const swCatalog = TEST_CATALOG['sw-48']!;

    // 24 RJ45 ports on a switch are laid out dual-row, column-major:
    // p1 = col 0, row 0 (top-left); p2 = col 0, row 1 (bottom-left);
    // p3 = col 1, row 0 (top, to the right of p1); p23 = col 11, row 0 (top-right).
    const p1 = computePort3DPosition(dev, swCatalog, 'p1');
    const p2 = computePort3DPosition(dev, swCatalog, 'p2');
    const p3 = computePort3DPosition(dev, swCatalog, 'p3');
    const p23 = computePort3DPosition(dev, swCatalog, 'p23');

    // Left-to-right alignment
    expect(p1.x).toBeLessThan(p3.x);
    expect(p3.x).toBeLessThan(p23.x);
    expect(p1.x).toBeCloseTo(p2.x, 4);

    // Top-to-bottom alignment (Three.js +Y is up, so row 0 has higher Y than row 1)
    expect(p1.y).toBeGreaterThan(p2.y);
    expect(p1.y).toBeCloseTo(p3.y, 4);

    // Front vs rear Z placement
    expect(p1.z).toBeCloseTo(dev.frontZ, 5);
    const psu1 = computePort3DPosition(dev, swCatalog, 'psu1');
    expect(psu1.z).toBeCloseTo(dev.rearZ, 5);

    // activeFaceOverride forces rearZ even for front-defined port
    const p1RearOverride = computePort3DPosition(dev, swCatalog, 'p1', 'rear');
    expect(p1RearOverride.z).toBeCloseTo(dev.rearZ, 5);
  });

  it('routes intra-rack structured, inter-rack overhead ladder-tray, and direct catenary sag curves', () => {
    const rackA = makeRackPlacement('rack-mdf', 0, 42);
    const rackB = makeRackPlacement('rack-idf', 1, 42);
    const devA1 = makeDevicePlacement('sw-mdf', rackA, 10, 1, 'front');
    const devA2 = makeDevicePlacement('pp-mdf', rackA, 30, 1, 'front');
    const devB1 = makeDevicePlacement('sw-idf', rackB, 12, 1, 'front');

    const rackATopY = rackA.baseY + rackA.heightM * WORLD_SCALE;
    const rackBTopY = rackB.baseY + rackB.heightM * WORLD_SCALE;
    const maxRackTopY = Math.max(rackATopY, rackBTopY);

    const pFromIntra = computePort3DPosition(devA1, TEST_CATALOG['sw-48'], 'p2');
    const pToIntra = computePort3DPosition(devA2, TEST_CATALOG['pp-24'], 'pt_1');

    // 1. Intra-rack structured: exits forward (+Z), routes via side vertical duct (centerX ± width * 0.46), stays below rack top
    const intraPts = build3DCablePathPoints(pFromIntra, pToIntra, rackA, rackA, 'structured', 0);
    expect(intraPts.length).toBeGreaterThanOrEqual(5);
    expect(intraPts[0]!.distanceTo(pFromIntra)).toBeLessThan(1e-5);
    expect(intraPts[intraPts.length - 1]!.distanceTo(pToIntra)).toBeLessThan(1e-5);
    expect(intraPts[1]!.z).toBeGreaterThan(pFromIntra.z);

    const leftDuctX = rackA.centerX - rackA.widthM * WORLD_SCALE * 0.46;
    const rightDuctX = rackA.centerX + rackA.widthM * WORLD_SCALE * 0.46;
    const touchesSideDuct = intraPts.some(
      (pt) => Math.abs(pt.x - leftDuctX) < 0.05 || Math.abs(pt.x - rightDuctX) < 0.05
    );
    expect(touchesSideDuct).toBe(true);
    expect(intraPts.every((pt) => pt.y < maxRackTopY)).toBe(true);

    // 2. Inter-rack structured: climbs source duct above maxRackTopY onto overhead ladder tray, spans to rackB, descends
    const pToInter = computePort3DPosition(devB1, TEST_CATALOG['sw-48'], 'p20');
    const interPts = build3DCablePathPoints(pFromIntra, pToInter, rackA, rackB, 'structured', 2);
    expect(interPts.some((pt) => pt.y > maxRackTopY)).toBe(true);
    const maxInterY = Math.max(...interPts.map((pt) => pt.y));
    expect(maxInterY).toBeGreaterThan(maxRackTopY + 0.4);
    expect(interPts[0]!.distanceTo(pFromIntra)).toBeLessThan(1e-5);
    expect(interPts[interPts.length - 1]!.distanceTo(pToInter)).toBeLessThan(1e-5);

    // 3. Direct catenary sag curve: midpoint dips strictly below endpoints
    const pSameULeft = computePort3DPosition(devA1, TEST_CATALOG['sw-48'], 'p1');
    const pSameURight = computePort3DPosition(devA1, TEST_CATALOG['sw-48'], 'p23');
    const directPts = build3DCablePathPoints(pSameULeft, pSameURight, rackA, rackA, 'direct', 0);
    expect(directPts.length).toBeGreaterThanOrEqual(9);
    const midPt = directPts[Math.floor(directPts.length / 2)]!;
    expect(midPt.y).toBeLessThan(Math.min(pSameULeft.y, pSameURight.y));
    expect(midPt.z).toBeGreaterThan(Math.max(pSameULeft.z, pSameURight.z));
  });

  it('resolves multi-hop active circuits and highlights/dims in-place without rebuilding TubeGeometry', () => {
    const project = createCircuitProject();
    const rackMdf = makeRackPlacement('rack-mdf', 0, 42);
    const rackIdf = makeRackPlacement('rack-idf', 1, 42);
    const rackMap = new Map<string, RackPlacementLike>([
      ['rack-mdf', rackMdf],
      ['rack-idf', rackIdf],
    ]);
    const devMap = new Map<string, DevicePlacementLike>([
      ['sw-mdf', makeDevicePlacement('sw-mdf', rackMdf, 20, 1, 'front')],
      ['pp-mdf', makeDevicePlacement('pp-mdf', rackMdf, 24, 1, 'front')],
      ['pp-idf', makeDevicePlacement('pp-idf', rackIdf, 24, 1, 'front')],
      ['sw-idf', makeDevicePlacement('sw-idf', rackIdf, 10, 1, 'front')],
    ]);

    // Trace full 3-hop circuit from port on MDF switch
    const tracedFromPort = resolveActiveCircuitCableIds(
      project,
      'port',
      'rack-mdf:sw-mdf:front:p1',
      TEST_CATALOG
    );
    expect(tracedFromPort).toEqual(new Set(['cbl-a1', 'cbl-a2', 'cbl-a3']));

    // Trace full 3-hop circuit from middle inter-rack tie cable
    const tracedFromCable = resolveActiveCircuitCableIds(
      project,
      'cable',
      'cbl-a2',
      TEST_CATALOG
    );
    expect(tracedFromCable).toEqual(new Set(['cbl-a1', 'cbl-a2', 'cbl-a3']));

    // Build initial cables group with no active highlight
    const buildResult = buildCables3DGroup(project, rackMap, devMap, TEST_CATALOG);
    expect(buildResult.cableCount).toBe(4);
    expect(buildResult.tubeCount).toBe(4);
    expect(buildResult.usedLineFallback).toBe(false);

    // Record exact geometry instances and UUIDs before highlight update
    const geoSnapshot = new Map<string, { geo: THREE.BufferGeometry; uuid: string }>();
    for (const [id, obj] of buildResult.cableObjectsById) {
      expect(obj).toBeInstanceOf(THREE.Mesh);
      expect(obj.userData).toEqual({ entityType: 'cable', entityId: id });
      const mesh = obj as THREE.Mesh;
      geoSnapshot.set(id, { geo: mesh.geometry, uuid: mesh.geometry.uuid });
    }

    // Apply circuit highlight in-place
    updateCableHighlight3D(buildResult.group, tracedFromPort, 'cbl-a1');

    for (const cid of ['cbl-a1', 'cbl-a2', 'cbl-a3']) {
      const mesh = buildResult.cableObjectsById.get(cid) as THREE.Mesh;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      expect(mat.opacity).toBe(1);
      expect(mat.transparent).toBe(false);
      expect(mat.emissiveIntensity).toBeCloseTo(0.9, 4);
      // Geometry reference & UUID must be untouched (no rebuild!)
      expect(mesh.geometry).toBe(geoSnapshot.get(cid)!.geo);
      expect(mesh.geometry.uuid).toBe(geoSnapshot.get(cid)!.uuid);
    }

    const unrelatedMesh = buildResult.cableObjectsById.get('cbl-unrelated') as THREE.Mesh;
    const unrelatedMat = unrelatedMesh.material as THREE.MeshStandardMaterial;
    expect(unrelatedMat.opacity).toBeLessThan(0.3);
    expect(unrelatedMat.opacity).toBeCloseTo(0.18, 4);
    expect(unrelatedMat.transparent).toBe(true);
    expect(unrelatedMesh.geometry).toBe(geoSnapshot.get('cbl-unrelated')!.geo);

    // Clearing highlight restores full opacity on all cables without geometry rebuild
    updateCableHighlight3D(buildResult.group, new Set<string>(), null);
    expect(unrelatedMat.opacity).toBe(1);
    expect(unrelatedMat.transparent).toBe(false);
    expect(unrelatedMesh.geometry.uuid).toBe(geoSnapshot.get('cbl-unrelated')!.uuid);

    disposeCables3DGroup(buildResult.group);
    expect(buildResult.group.children.length).toBe(0);
  });

  it('resolves device/rack/null selections and builds highlighted tubes with thicker radius', () => {
    const project = createCircuitProject();
    const rackMdf = makeRackPlacement('rack-mdf', 0, 42);
    const rackIdf = makeRackPlacement('rack-idf', 1, 42);
    const rackMap = new Map<string, RackPlacementLike>([
      ['rack-mdf', rackMdf],
      ['rack-idf', rackIdf],
    ]);
    const devMap = new Map<string, DevicePlacementLike>([
      ['sw-mdf', makeDevicePlacement('sw-mdf', rackMdf, 20, 1, 'front')],
      ['pp-mdf', makeDevicePlacement('pp-mdf', rackMdf, 24, 1, 'front')],
      ['pp-idf', makeDevicePlacement('pp-idf', rackIdf, 24, 1, 'front')],
      ['sw-idf', makeDevicePlacement('sw-idf', rackIdf, 10, 1, 'front')],
    ]);

    expect(resolveActiveCircuitCableIds(project, null, null, TEST_CATALOG).size).toBe(0);

    // Selecting sw-idf traces its connected 3-hop circuit across racks
    const fromIdfSwitch = resolveActiveCircuitCableIds(project, 'device', 'sw-idf', TEST_CATALOG);
    expect(fromIdfSwitch).toEqual(new Set(['cbl-a1', 'cbl-a2', 'cbl-a3']));

    // Selecting rack-idf includes all circuits touching rack-idf
    const fromRack = resolveActiveCircuitCableIds(project, 'rack', 'rack-idf', TEST_CATALOG);
    expect(fromRack).toEqual(new Set(['cbl-a1', 'cbl-a2', 'cbl-a3']));

    // Initial build with active circuit gives highlighted cables thicker radius and dims others
    const built = buildCables3DGroup(project, rackMap, devMap, TEST_CATALOG, {
      highlightedCableIds: fromIdfSwitch,
      tubeRadius: 0.03,
    });
    const highlightedMesh = built.cableObjectsById.get('cbl-a1') as THREE.Mesh;
    const dimmedMesh = built.cableObjectsById.get('cbl-unrelated') as THREE.Mesh;

    const highlightedGeo = highlightedMesh.geometry as THREE.TubeGeometry;
    const dimmedGeo = dimmedMesh.geometry as THREE.TubeGeometry;
    expect(highlightedGeo.parameters.radius).toBeGreaterThan(dimmedGeo.parameters.radius);
    expect((highlightedMesh.material as THREE.MeshStandardMaterial).emissiveIntensity).toBeCloseTo(0.9, 4);
    expect((dimmedMesh.material as THREE.MeshStandardMaterial).opacity).toBeCloseTo(0.18, 4);

    disposeCables3DGroup(built.group);
  });

  it('uses lightweight THREE.Line fallback for 2,000 cables and disposes all geometries & materials', () => {
    const rackA = makeRackPlacement('rack-1', 0, 42);
    const rackB = makeRackPlacement('rack-2', 1, 42);
    const devA = makeDevicePlacement('dev-1', rackA, 15, 1, 'front');
    const devB = makeDevicePlacement('dev-2', rackB, 25, 1, 'front');

    const cables: ProjectModel['cables'] = Array.from({ length: 2000 }, (_, i) => ({
      id: `bulk-cbl-${i}`,
      from: { rackId: 'rack-1', deviceInstanceId: 'dev-1', portId: `p${(i % 24) + 1}`, face: 'front' as const },
      to: { rackId: 'rack-2', deviceInstanceId: 'dev-2', portId: `p${((i + 5) % 24) + 1}`, face: 'front' as const },
      color: i % 2 === 0 ? 'Blue' : 'Yellow',
      category: 'copper' as const,
      routingStyle: i % 3 === 0 ? ('direct' as const) : ('structured' as const),
    }));

    const project: ProjectModel = {
      schemaVersion: 3,
      id: 'proj-2000',
      name: 'Scale 2000',
      metadata: { createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      activeRackId: 'rack-1',
      racks: [
        {
          id: 'rack-1',
          name: 'Rack 1',
          totalU: 42,
          widthMm: 600,
          depthMm: 1000,
          maxLoadKg: 1000,
          positionX: 0,
          devices: [{ instanceId: 'dev-1', catalogId: 'sw-48', rackId: 'rack-1', startU: 15, uHeight: 1, face: 'front' }],
        },
        {
          id: 'rack-2',
          name: 'Rack 2',
          totalU: 42,
          widthMm: 600,
          depthMm: 1000,
          maxLoadKg: 1000,
          positionX: 950,
          devices: [{ instanceId: 'dev-2', catalogId: 'sw-48', rackId: 'rack-2', startU: 25, uHeight: 1, face: 'front' }],
        },
      ],
      cables,
      customCatalog: {},
    };

    const result = buildCables3DGroup(
      project,
      { 'rack-1': rackA, 'rack-2': rackB },
      { 'dev-1': devA, 'dev-2': devB },
      TEST_CATALOG
    );

    expect(result.usedLineFallback).toBe(true);
    expect(result.cableCount).toBe(2000);
    expect(result.lineCount).toBe(2000);
    expect(result.tubeCount).toBe(0);
    expect(result.group.children.length).toBe(2000);

    const firstLine = result.cableObjectsById.get('bulk-cbl-0') as THREE.Line;
    const secondLine = result.cableObjectsById.get('bulk-cbl-1') as THREE.Line;
    expect(firstLine).toBeInstanceOf(THREE.Line);
    expect(firstLine.userData).toEqual({ entityType: 'cable', entityId: 'bulk-cbl-0' });

    // Highlight in line fallback mode dims unrelated cables without rebuilding
    updateCableHighlight3D(result.group, new Set(['bulk-cbl-0']));
    expect((firstLine.material as THREE.LineBasicMaterial).opacity).toBe(1);
    expect((secondLine.material as THREE.LineBasicMaterial).opacity).toBeLessThan(0.3);
    expect((secondLine.material as THREE.LineBasicMaterial).transparent).toBe(true);

    // Spy on geometry & material disposal for a sample and verify complete cleanup
    const geoSpy = vi.spyOn(firstLine.geometry, 'dispose');
    const matSpy = vi.spyOn(firstLine.material as THREE.Material, 'dispose');
    const geoSpyLast = vi.spyOn(secondLine.geometry, 'dispose');
    const matSpyLast = vi.spyOn(secondLine.material as THREE.Material, 'dispose');

    disposeCables3DGroup(result.group);

    expect(geoSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
    expect(geoSpyLast).toHaveBeenCalledTimes(1);
    expect(matSpyLast).toHaveBeenCalledTimes(1);
    expect(result.group.children.length).toBe(0);
  });
});
