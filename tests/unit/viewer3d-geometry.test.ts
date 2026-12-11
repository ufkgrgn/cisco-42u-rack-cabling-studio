// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { DeviceCatalogItem, DeviceInstance, PortDefinition, RackModel } from '../../src/core/types';
import {
  BASE_PLINTH_M,
  RACK_GAP_M,
  RACK_WIDTH_M,
  U_HEIGHT_M,
  WORLD_SCALE,
  computeDevice3DPlacement,
  computeRack3DPlacements,
} from '../../src/engine/viewer3d/types';
import {
  buildDatacenterEnvironment,
  buildRacksAndDevices3D,
  disposeObjectTree,
} from '../../src/engine/viewer3d/rackGeometry3d';

function makePorts(count: number, type: PortDefinition['type'] = 'rj45'): PortDefinition[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: `Gi1/0/${idx + 1}`,
    type,
  }));
}

function makeCatalogMap(): Record<string, DeviceCatalogItem> {
  return {
    'sw-48p': {
      id: 'sw-48p',
      name: 'Access Switch 48P',
      category: 'switch',
      u: 1,
      manufacturer: 'Cisco',
      depthMm: 450,
      ports: makePorts(48, 'rj45'),
    },
    'srv-deep': {
      id: 'srv-deep',
      name: 'Deep Storage Server 2U',
      category: 'server',
      u: 2,
      manufacturer: 'Dell',
      depthMm: 1100,
      ports: makePorts(4, 'sfp+'),
    },
    'blank-1u': {
      id: 'blank-1u',
      name: '1U Blanking Panel',
      category: 'blank',
      u: 1,
      manufacturer: 'Generic',
      depthMm: 30,
      ports: [],
    },
  };
}

function makeRack(id: string, name: string, devices: DeviceInstance[], depthMm = 1000, totalU = 42): RackModel {
  return {
    id,
    name,
    totalU,
    widthMm: 600,
    depthMm,
    maxLoadKg: 1000,
    positionX: 0,
    devices,
  };
}

describe('viewer3d types & coordinate math', () => {
  it('uses exact EIA-310-D constants and computes multi-rack centered spacing', () => {
    expect(U_HEIGHT_M).toBeCloseTo(0.04445, 6);
    expect(RACK_WIDTH_M).toBe(0.6);
    expect(RACK_GAP_M).toBe(0.35);
    expect(BASE_PLINTH_M).toBe(0.08);
    expect(WORLD_SCALE).toBe(10);

    const racks = [
      makeRack('r1', 'Rack 1', []),
      makeRack('r2', 'Rack 2', []),
      makeRack('r3', 'Rack 3', []),
    ];

    const placements = computeRack3DPlacements(racks);
    expect(placements).toHaveLength(3);

    const expectedPitch = (RACK_WIDTH_M + RACK_GAP_M) * WORLD_SCALE; // 9.5 units
    expect(placements[0]!.centerX).toBeCloseTo(-expectedPitch, 5);
    expect(placements[1]!.centerX).toBeCloseTo(0, 5);
    expect(placements[2]!.centerX).toBeCloseTo(expectedPitch, 5);
    expect(placements[0]!.baseY).toBeCloseTo(BASE_PLINTH_M * WORLD_SCALE, 5);
    expect(placements[0]!.heightM).toBeCloseTo(42 * U_HEIGHT_M, 6);
  });

  it('computes exact EIA-310-D device elevation and front/rear Z coordinates', () => {
    const rack = makeRack('r1', 'Rack 1', []);
    const [rackPlacement] = computeRack3DPlacements([rack]);
    const catalog = makeCatalogMap();

    const devU1: DeviceInstance = {
      instanceId: 'd1',
      catalogId: 'sw-48p',
      rackId: 'r1',
      startU: 1,
      uHeight: 1,
      face: 'front',
    };
    const devU2: DeviceInstance = {
      instanceId: 'd2',
      catalogId: 'sw-48p',
      rackId: 'r1',
      startU: 2,
      uHeight: 1,
      face: 'front',
    };

    const p1 = computeDevice3DPlacement(rackPlacement!, devU1, catalog['sw-48p']);
    const p2 = computeDevice3DPlacement(rackPlacement!, devU2, catalog['sw-48p']);

    expect(p2.centerY - p1.centerY).toBeCloseTo(U_HEIGHT_M * WORLD_SCALE, 5);
    expect(p1.chassisHeightM).toBeCloseTo(U_HEIGHT_M, 6);
    expect(p1.chassisDepthM).toBeCloseTo(0.45, 6);
    expect(p1.frontZ - p1.rearZ).toBeCloseTo(0.45 * WORLD_SCALE, 5);
  });
});

describe('viewer3d rackGeometry3d', () => {
  it('consolidates rail holes, ports, and LEDs across multiple racks into single InstancedMeshes', () => {
    const catalog = makeCatalogMap();
    const racks: RackModel[] = [
      makeRack('r1', 'MDF-1', [
        { instanceId: 'd1', catalogId: 'sw-48p', rackId: 'r1', startU: 1, uHeight: 1, face: 'front' },
        { instanceId: 'd2', catalogId: 'sw-48p', rackId: 'r1', startU: 3, uHeight: 1, face: 'front' },
      ]),
      makeRack('r2', 'MDF-2', [
        { instanceId: 'd3', catalogId: 'sw-48p', rackId: 'r2', startU: 1, uHeight: 1, face: 'front' },
        { instanceId: 'd4', catalogId: 'blank-1u', rackId: 'r2', startU: 2, uHeight: 1, face: 'front' },
      ]),
      makeRack('r3', 'IDF-1', [
        { instanceId: 'd5', catalogId: 'sw-48p', rackId: 'r3', startU: 5, uHeight: 1, face: 'front' },
      ]),
    ];

    const built = buildRacksAndDevices3D(racks, (id) => catalog[id], { doorsOpen: false });

    const instancedMeshes: THREE.InstancedMesh[] = [];
    built.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        instancedMeshes.push(obj);
      }
    });

    // Exactly 3 InstancedMeshes total across all 3 racks & 5 devices
    expect(instancedMeshes).toHaveLength(3);
    expect(built.railHolesMesh).not.toBeNull();
    expect(built.portsMesh).not.toBeNull();
    expect(built.ledsMesh).not.toBeNull();

    // 3 racks * 42U * 4 rails * 3 holes per U = 1,512 rail holes in ONE draw call
    expect(built.railHolesMesh!.count).toBe(3 * 42 * 12);

    // 4 switches * 48 ports = 192 ports in ONE InstancedMesh (blank panel adds 0)
    expect(built.portsMesh!.count).toBe(4 * 48);

    // 4 switches * (48 port LEDs + 2 bezel LEDs) = 200 LEDs in ONE InstancedMesh
    expect(built.ledsMesh!.count).toBe(4 * 50);

    // Multi-rack overhead cable tray is created
    const tray = built.group.getObjectByName('overhead_cable_tray');
    expect(tray).toBeDefined();

    built.dispose();
  });

  it('toggles hinged front and rear door pivots open and closed without rebuilding', () => {
    const catalog = makeCatalogMap();
    const racks = [makeRack('r1', 'MDF-1', [])];

    const built = buildRacksAndDevices3D(racks, (id) => catalog[id], { doorsOpen: false });
    expect(built.doorPivots).toHaveLength(2);
    expect(built.getDoorsOpen()).toBe(false);
    for (const pivot of built.doorPivots) {
      expect(pivot.rotation.y).toBe(0);
    }

    built.setDoorsOpen(true);
    expect(built.getDoorsOpen()).toBe(true);
    for (const pivot of built.doorPivots) {
      expect(pivot.rotation.y).toBeCloseTo(-Math.PI * 0.65, 5);
    }

    built.setDoorsOpen(false);
    expect(built.getDoorsOpen()).toBe(false);
    for (const pivot of built.doorPivots) {
      expect(pivot.rotation.y).toBe(0);
    }

    built.dispose();
  });

  it('detects depth overflow and adds translucent crimson rear warning volume', () => {
    const catalog = makeCatalogMap();
    const racks = [
      makeRack(
        'r1',
        'Cabinet-1000',
        [
          { instanceId: 'd-ok', catalogId: 'sw-48p', rackId: 'r1', startU: 1, uHeight: 1, face: 'front' },
          { instanceId: 'd-deep', catalogId: 'srv-deep', rackId: 'r1', startU: 5, uHeight: 2, face: 'front' },
        ],
        1000
      ),
    ];

    const built = buildRacksAndDevices3D(racks, (id) => catalog[id]);

    expect(built.depthOverflowIssues).toEqual([
      {
        rackId: 'r1',
        rackName: 'Cabinet-1000',
        deviceInstanceId: 'd-deep',
        deviceLabel: 'Deep Storage Server 2U',
        deviceDepthMm: 1100,
        rackDepthMm: 1000,
        overflowMm: 100,
      },
    ]);

    const overflowMeshes: THREE.Mesh[] = [];
    built.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.userData.isDepthOverflow === true) {
        overflowMeshes.push(obj);
      }
    });

    expect(overflowMeshes).toHaveLength(1);
    const warningMesh = overflowMeshes[0]!;
    const mat = warningMesh.material as THREE.MeshBasicMaterial;
    expect(mat.color.getHex()).toBe(0xef4444);
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.35, 5);

    // Extends past rear of 1000mm rack (rear wall at z = -5.0) by 100mm (1.0 world unit)
    const boxGeo = warningMesh.geometry as THREE.BoxGeometry;
    expect(boxGeo.parameters.depth).toBeCloseTo(1.0, 5);
    expect(warningMesh.position.z).toBeCloseTo(-5.5, 5);

    built.dispose();
  });

  it('updates selection outline and emissive highlight without rebuilding scene', () => {
    const catalog = makeCatalogMap();
    const racks = [
      makeRack('r1', 'MDF-1', [
        { instanceId: 'd1', catalogId: 'sw-48p', rackId: 'r1', startU: 1, uHeight: 1, face: 'front' },
      ]),
    ];

    const built = buildRacksAndDevices3D(racks, (id) => catalog[id], {
      selectedType: 'device',
      selectedId: 'd1',
    });

    const chassis1 = built.group.getObjectByName('chassis_d1') as THREE.Mesh;
    expect((chassis1.material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0x38bdf8);
    expect(built.group.getObjectByName('__selection_outline__')).toBeDefined();

    built.setSelection('rack', 'r1');
    expect((chassis1.material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0x000000);
    const rackGroup = built.group.getObjectByName('rack_r1');
    expect(rackGroup?.getObjectByName('__selection_outline__')).toBeDefined();

    built.setSelection(null, null);
    expect(built.group.getObjectByName('__selection_outline__')).toBeUndefined();

    built.dispose();
  });

  it('builds datacenter environment and disposes all geometries, materials, and textures cleanly', () => {
    const env = buildDatacenterEnvironment('studio');
    expect(env.lights.ambient.intensity).toBeGreaterThan(1);

    env.updateLighting('datacenter');
    expect(env.lights.ambient.intensity).toBeLessThan(1.1);

    // Create a textured test mesh to verify texture disposal as well
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({ map: tex });
    const spyGeo = vi.spyOn(geo, 'dispose');
    const spyMat = vi.spyOn(mat, 'dispose');
    const spyTex = vi.spyOn(tex, 'dispose');

    const testMeshA = new THREE.Mesh(geo, mat);
    const testMeshB = new THREE.Mesh(geo, mat); // Shared geo/mat should only dispose once
    env.group.add(testMeshA, testMeshB);

    expect(() => disposeObjectTree(env.group)).not.toThrow();
    expect(spyGeo).toHaveBeenCalledTimes(1);
    expect(spyMat).toHaveBeenCalledTimes(1);
    expect(spyTex).toHaveBeenCalledTimes(1);

    env.dispose();
  });
});
