// @vitest-environment node
import {graphFor,topology} from '../../src/core/domain/topology';
import type {ProjectV3} from '../../src/core/persistence/schemas';
import { describe, it, expect } from 'vitest';
import {
  traceCircuitFromPort,
  traceCircuitFromCable,
} from '../../src/core/domain';
import type {
  DeviceCatalogItem,
  ProjectModel,
} from '../../src/core/types';

const CATALOG: Record<string, DeviceCatalogItem> = {
  'cisco-sw': {
    id: 'cisco-sw',
    name: 'Cisco Catalyst 9300',
    category: 'switch',
    u: 1,
    manufacturer: 'Cisco',
    ports: [
      { id: 'p1', name: 'Gi1/0/1', type: 'rj45', speed: '1G', facing: 'front' },
      { id: 'p2', name: 'Gi1/0/2', type: 'rj45', speed: '1G', facing: 'front' },
    ],
  },
  'patch-24': {
    id: 'patch-24',
    name: 'Cat6A 24-Port Patch Panel',
    category: 'patch-panel',
    u: 1,
    manufacturer: 'Generic',
    ports: [
      { id: 'pt_1', name: 'P 1', type: 'rj45', facing: 'front' },
      { id: 'pt_2', name: 'P 2', type: 'rj45', facing: 'front' },
    ],
    rearPorts: [
      { id: 'rear_pt_1', name: 'Punchdown 1', type: 'rj45', facing: 'rear' },
      { id: 'rear_pt_2', name: 'Punchdown 2', type: 'rj45', facing: 'rear' },
    ],
  },
  'fiber-odf': {
    id: 'fiber-odf',
    name: '24-Port Fiber ODF',
    category: 'fiber',
    u: 1,
    manufacturer: 'Generic',
    ports: [
      { id: 'lc_1', name: 'LC 1', type: 'lc', facing: 'front' },
      { id: 'lc_2', name: 'LC 2', type: 'lc', facing: 'front' },
    ],
  },
};

function createInterRackProject(): ProjectModel {
  return {
    schemaVersion: 3,
    id: 'proj-trace',
    name: 'MDF-IDF Circuit',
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
          { instanceId: 'dev-sw-mdf', catalogId: 'cisco-sw', rackId: 'rack-mdf', startU: 20, uHeight: 1, face: 'front', customLabel: 'CORE-SW-01' },
          { instanceId: 'dev-pp-mdf', catalogId: 'patch-24', rackId: 'rack-mdf', startU: 22, uHeight: 1, face: 'front', customLabel: 'PP-MDF-01' },
        ],
      },
      {
        id: 'rack-idf',
        name: 'IDF Rack',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 800,
        devices: [
          { instanceId: 'dev-pp-idf', catalogId: 'patch-24', rackId: 'rack-idf', startU: 22, uHeight: 1, face: 'front', customLabel: 'PP-IDF-01' },
          { instanceId: 'dev-sw-idf', catalogId: 'cisco-sw', rackId: 'rack-idf', startU: 20, uHeight: 1, face: 'front', customLabel: 'ACCESS-SW-01' },
        ],
      },
    ],
    cables: [
      // Hop 1: MDF Switch -> MDF Patch Panel Front
      {
        id: 'cbl-mdf-patch',
        from: { rackId: 'rack-mdf', deviceInstanceId: 'dev-sw-mdf', portId: 'p1', face: 'front' },
        to: { rackId: 'rack-mdf', deviceInstanceId: 'dev-pp-mdf', portId: 'pt_1', face: 'front' },
        color: 'Blue',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5,
      },
      // Hop 2: MDF Patch Panel Rear -> IDF Patch Panel Rear (Inter-rack tie!)
      {
        id: 'cbl-inter-rack-tie',
        from: { rackId: 'rack-mdf', deviceInstanceId: 'dev-pp-mdf', portId: 'rear_pt_1', face: 'rear' },
        to: { rackId: 'rack-idf', deviceInstanceId: 'dev-pp-idf', portId: 'rear_pt_1', face: 'rear' },
        color: 'Orange',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 25.0,
      },
      // Hop 3: IDF Patch Panel Front -> IDF Switch
      {
        id: 'cbl-idf-patch',
        from: { rackId: 'rack-idf', deviceInstanceId: 'dev-pp-idf', portId: 'pt_1', face: 'front' },
        to: { rackId: 'rack-idf', deviceInstanceId: 'dev-sw-idf', portId: 'p1', face: 'front' },
        color: 'Blue',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 2.0,
      },
    ],
    customCatalog: {},
  };
}

it('keeps the physical hops and collapses only complete panel circuits in logical mode',()=>{
  const project=createInterRackProject() as ProjectV3;
  project.cables[1]!.extensions={allowedVlans:[22,44],trunk:true,portChannel:'Po1',speedMbps:100};
  const physical=topology(project,k=>CATALOG[k],false);
  expect(physical.paths).toHaveLength(3);
  const data=topology(project,k=>CATALOG[k],true);
  expect(data.nodes).toHaveLength(2);
  expect(data.paths).toHaveLength(1);
  expect(data.paths[0]).toMatchObject({vlans:[22,44],trunk:true,channel:'Po1',mbps:100});
  expect(graphFor(data,'speed',22,true,project).links[0]?.label).toBe('100M');
  expect(graphFor(data,'aggregation',44,false,project).links[0]?.label).toBe('Po1');
  expect(graphFor(data,'vlan',55,false,project).nodes).toEqual([]);
  project.cables.pop();
  expect(topology(project,k=>CATALOG[k],true).paths).toHaveLength(2);
});

describe('Domain Engine: Graph-Based Multi-Hop Circuit Tracing (Headless)', () => {
  it('runs without DOM globals', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
  });

  it('traces end-to-end across switch -> front/rear patch panel -> inter-rack tie -> patch panel -> switch from port', () => {
    const project = createInterRackProject();

    const trace = traceCircuitFromPort(
      project,
      { rackId: 'rack-mdf', deviceInstanceId: 'dev-sw-mdf', portId: 'p1', face: 'front' },
      CATALOG
    );

    expect(trace.status).toBe('complete');
    expect(trace.hasCycle).toBe(false);
    expect(trace.isInterRack).toBe(true);
    expect(trace.rackIds).toEqual(['rack-mdf', 'rack-idf']);
    expect(trace.cableIds).toEqual(['cbl-mdf-patch', 'cbl-inter-rack-tie', 'cbl-idf-patch']);
    expect(trace.totalLengthMeters).toBe(28.5);
    expect(trace.hops).toHaveLength(5); // cable -> pass-through -> cable -> pass-through -> cable
    expect(trace.hops.map((h) => h.type)).toEqual([
      'cable',
      'pass-through',
      'cable',
      'pass-through',
      'cable',
    ]);
    expect(trace.terminals).toHaveLength(2);
    expect(trace.terminals[0]?.deviceInstanceId).toBe('dev-sw-mdf');
    expect(trace.terminals[1]?.deviceInstanceId).toBe('dev-sw-idf');
  });

  it('traces symmetrically in both directions starting from the middle inter-rack tie cable', () => {
    const project = createInterRackProject();

    const trace = traceCircuitFromCable(project, 'cbl-inter-rack-tie', CATALOG);

    expect(trace.status).toBe('complete');
    expect(trace.isInterRack).toBe(true);
    expect(trace.cableIds).toEqual(['cbl-mdf-patch', 'cbl-inter-rack-tie', 'cbl-idf-patch']);
    expect(trace.totalLengthMeters).toBe(28.5);
    expect(trace.terminals.map((t) => t.deviceInstanceId)).toEqual(['dev-sw-mdf', 'dev-sw-idf']);
  });

  it('protects against physical patch-panel cycles without infinite recursion', () => {
    const cyclicProject: ProjectModel = {
      schemaVersion: 3,
      id: 'proj-cycle',
      name: 'Cyclic ODFs',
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
          devices: [
            { instanceId: 'dev-odf-1', catalogId: 'fiber-odf', rackId: 'rack-1', startU: 10, uHeight: 1, face: 'front' },
            { instanceId: 'dev-odf-2', catalogId: 'fiber-odf', rackId: 'rack-1', startU: 12, uHeight: 1, face: 'front' },
          ],
        },
      ],
      cables: [
        {
          id: 'cbl-ring-1',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-odf-1', portId: 'lc_1', face: 'front' },
          to: { rackId: 'rack-1', deviceInstanceId: 'dev-odf-2', portId: 'lc_1', face: 'front' },
          color: 'Yellow',
          category: 'fiber',
          routingStyle: 'structured',
          lengthMeters: 2,
        },
        {
          id: 'cbl-ring-2',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-odf-2', portId: 'lc_2', face: 'front' },
          to: { rackId: 'rack-1', deviceInstanceId: 'dev-odf-1', portId: 'lc_2', face: 'front' },
          color: 'Yellow',
          category: 'fiber',
          routingStyle: 'structured',
          lengthMeters: 2,
        },
      ],
      customCatalog: {},
    };

    const trace = traceCircuitFromCable(cyclicProject, 'cbl-ring-1', CATALOG, {
      passThroughMappings: {
        'dev-odf-1': [{ fromPortId: 'lc_1', fromFace: 'front', toPortId: 'lc_2', toFace: 'front' }],
        'dev-odf-2': [{ fromPortId: 'lc_1', fromFace: 'front', toPortId: 'lc_2', toFace: 'front' }],
      },
    });

    expect(trace.status).toBe('cycle');
    expect(trace.hasCycle).toBe(true);
    expect(trace.stops.some((s) => s.code === 'CYCLE_DETECTED')).toBe(true);
    expect(trace.cableIds).toContain('cbl-ring-1');
    expect(trace.cableIds).toContain('cbl-ring-2');
  });

  it('reports open termination, missing cable, and dangling device cleanly', () => {
    const project = createInterRackProject();
    // Remove final IDF patch cord so IDF patch panel front port is open
    project.cables = project.cables.filter((c) => c.id !== 'cbl-idf-patch');

    const openTrace = traceCircuitFromPort(
      project,
      { rackId: 'rack-mdf', deviceInstanceId: 'dev-sw-mdf', portId: 'p1', face: 'front' },
      CATALOG
    );
    expect(openTrace.status).toBe('open');
    expect(openTrace.stops.some((s) => s.code === 'OPEN_PORT')).toBe(true);
    expect(openTrace.terminals).toHaveLength(2);
    expect(openTrace.terminals[1]?.isActiveDevice).toBe(false);

    // Unconnected switch port -> not-found
    const missingPortTrace = traceCircuitFromPort(
      project,
      { rackId: 'rack-mdf', deviceInstanceId: 'dev-sw-mdf', portId: 'p2', face: 'front' },
      CATALOG
    );
    expect(missingPortTrace.status).toBe('not-found');
    expect(missingPortTrace.stops[0]?.code).toBe('NO_CABLE_ON_PORT');

    // Nonexistent cable -> not-found
    const missingCableTrace = traceCircuitFromCable(project, 'cbl-nonexistent', CATALOG);
    expect(missingCableTrace.status).toBe('not-found');
    expect(missingCableTrace.stops[0]?.code).toBe('CABLE_NOT_FOUND');
  });

  it('traces full circuit from a middle passive panel port and detects broken/dangling or ambiguous ports', () => {
    const project = createInterRackProject();

    // Starting at MDF patch panel rear port traces backward through MDF panel to MDF switch AND forward to IDF switch
    const midTrace = traceCircuitFromPort(
      project,
      { rackId: 'rack-mdf', deviceInstanceId: 'dev-pp-mdf', portId: 'rear_pt_1', face: 'rear' },
      CATALOG
    );
    expect(midTrace.status).toBe('complete');
    expect(midTrace.cableIds).toEqual(['cbl-mdf-patch', 'cbl-inter-rack-tie', 'cbl-idf-patch']);
    expect(midTrace.terminals.map((t) => t.deviceInstanceId)).toEqual(['dev-sw-mdf', 'dev-sw-idf']);

    // Dangling target device -> broken
    const brokenProject = createInterRackProject();
    brokenProject.cables[2]!.to.deviceInstanceId = 'dev-ghost';
    const brokenTrace = traceCircuitFromCable(brokenProject, 'cbl-mdf-patch', CATALOG);
    expect(brokenTrace.status).toBe('broken');
    expect(brokenTrace.stops.some((s) => s.code === 'MISSING_DEVICE')).toBe(true);

    // Ambiguous double-patched passive port -> broken
    const ambiguousProject = createInterRackProject();
    ambiguousProject.cables.push({
      id: 'cbl-duplicate-on-idf',
      from: { rackId: 'rack-idf', deviceInstanceId: 'dev-pp-idf', portId: 'pt_1', face: 'front' },
      to: { rackId: 'rack-idf', deviceInstanceId: 'dev-sw-idf', portId: 'p2', face: 'front' },
      color: 'Red',
      category: 'copper',
      routingStyle: 'structured',
      lengthMeters: 1,
    });
    const ambTrace = traceCircuitFromCable(ambiguousProject, 'cbl-mdf-patch', CATALOG);
    expect(ambTrace.status).toBe('broken');
    expect(ambTrace.stops.some((s) => s.code === 'AMBIGUOUS_PORT')).toBe(true);
  });
});
