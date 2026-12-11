// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  diffProjects,
  runEngineeringChecks,
} from '../../src/core/domain';
import { ProjectSchemaV3 } from '../../src/core/persistence/schemas';
import { getCatalogItem } from '../../src/core/catalog/catalogRegistry';
import type {
  DeviceCatalogItem,
  ProjectModel,
} from '../../src/core/types';

const CATALOG: Record<string, DeviceCatalogItem> = {
  'cisco-sw': {
    id: 'cisco-sw',
    name: 'Cisco Catalyst 9300-48P',
    category: 'switch',
    u: 1,
    manufacturer: 'Cisco',
    depthMm: 450,
    weightKg: 7.4,
    powerWatts: 400,
    dualPsu: true,
    ports: [
      { id: 'p1', name: 'Gi1/0/1', type: 'rj45', speed: '1G', facing: 'front' },
      { id: 'p2', name: 'Gi1/0/2', type: 'rj45', speed: '1G', facing: 'front' },
      { id: 'up1', name: 'Te1/1/1', type: 'sfp+', speed: '10G', facing: 'front' },
    ],
    rearPorts: [
      { id: 'psu_1', name: 'PSU 1', type: 'c14', facing: 'rear' },
      { id: 'psu_2', name: 'PSU 2', type: 'c14', facing: 'rear' },
    ],
  },
  'deep-heavy-server': {
    id: 'deep-heavy-server',
    name: 'Deep Storage Server 4U',
    category: 'server',
    u: 4,
    manufacturer: 'Dell',
    depthMm: 950,
    weightKg: 650,
    powerWatts: 2500,
    dualPsu: true,
    ports: [{ id: 'nic1', name: 'NIC 1', type: 'rj45', speed: '10G', facing: 'front' }],
    rearPorts: [
      { id: 'psu_1', name: 'PSU 1', type: 'c14', facing: 'rear' },
      { id: 'psu_2', name: 'PSU 2', type: 'c14', facing: 'rear' },
    ],
  },
  'fiber-odf': {
    id: 'fiber-odf',
    name: 'Fiber ODF 24LC',
    category: 'patch-panel',
    u: 1,
    manufacturer: 'Generic',
    depthMm: 240,
    weightKg: 2.5,
    powerWatts: 0,
    ports: [{ id: 'lc_1', name: 'LC 1', type: 'lc', facing: 'front' }],
  },
  'pdu-basic': {
    id: 'pdu-basic',
    name: '1U Basic PDU',
    category: 'pdu',
    u: 1,
    manufacturer: 'Estap',
    depthMm: 90,
    weightKg: 2.0,
    powerWatts: 3680,
    ports: [],
    rearPorts: [
      { id: 'out_1', name: 'C13 #1', type: 'c13', facing: 'rear' },
      { id: 'out_2', name: 'C13 #2', type: 'c13', facing: 'rear' },
    ],
  },
};

function makeBaseProject(): ProjectModel {
  return {
    schemaVersion: 3,
    id: 'proj-1',
    name: 'Campus MDF',
    metadata: {
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      author: 'Engineer A',
    },
    activeRackId: 'rack-1',
    racks: [
      {
        id: 'rack-1',
        name: 'MDF-01',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 0,
        devices: [
          {
            instanceId: 'dev-pdu-1',
            catalogId: 'pdu-basic',
            rackId: 'rack-1',
            startU: 1,
            uHeight: 1,
            face: 'rear',
          },
          {
            instanceId: 'dev-sw-1',
            catalogId: 'cisco-sw',
            rackId: 'rack-1',
            startU: 20,
            uHeight: 1,
            face: 'front',
            customLabel: 'SW-CORE-1',
            serialNumber: 'SN-1001',
          },
          {
            instanceId: 'dev-sw-2',
            catalogId: 'cisco-sw',
            rackId: 'rack-1',
            startU: 18,
            uHeight: 1,
            face: 'front',
            customLabel: 'SW-ACCESS-1',
            serialNumber: 'SN-1002',
          },
        ],
      },
    ],
    cables: [
      {
        id: 'cbl-1',
        from: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-1', portId: 'p1', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-2', portId: 'p1', face: 'front' },
        color: 'Blue',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5,
      },
    ],
    customCatalog: {},
  };
}

describe('Domain Engine: Structural Project Diff (Headless)', () => {
  it('runs without DOM globals', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
  });

  it('reports zero changes when snapshots are structurally identical (ignoring updatedAt by default)', () => {
    const before = makeBaseProject();
    const after = structuredClone(before);
    after.metadata.updatedAt = '2026-06-01T12:00:00Z';

    const diff = diffProjects(before, after);
    expect(diff.summary.hasChanges).toBe(false);
    expect(diff.summary.totalChanges).toBe(0);

    const diffWithTimestamp = diffProjects(before, after, { includeUpdatedAt: true });
    expect(diffWithTimestamp.summary.hasChanges).toBe(true);
    expect(diffWithTimestamp.metadataChanges.some((c) => c.field === 'metadata.updatedAt')).toBe(true);
  });

  it('deterministically detects added/removed/modified racks, U moves, cross-rack moves, metadata edits, and cable changes', () => {
    const before = makeBaseProject();
    const after = structuredClone(before);

    // 1. Add a second rack and modify rack-1 name
    after.racks[0]!.name = 'MDF-01-RENAMED';
    after.racks.push({
      id: 'rack-2',
      name: 'IDF-01',
      totalU: 42,
      widthMm: 600,
      depthMm: 800,
      maxLoadKg: 800,
      positionX: 800,
      devices: [],
    });

    // 2. Move dev-sw-1 U20 -> U25 and update customLabel/assetTag
    const sw1 = after.racks[0]!.devices.find((d) => d.instanceId === 'dev-sw-1')!;
    sw1.startU = 25;
    sw1.customLabel = 'SW-CORE-1-NEW';
    sw1.assetTag = 'AST-900';

    // 3. Cross-rack move dev-sw-2 from rack-1 to rack-2
    after.racks[0]!.devices = after.racks[0]!.devices.filter((d) => d.instanceId !== 'dev-sw-2');
    after.racks[1]!.devices.push({
      instanceId: 'dev-sw-2',
      catalogId: 'cisco-sw',
      rackId: 'rack-2',
      startU: 10,
      uHeight: 1,
      face: 'front',
      customLabel: 'SW-ACCESS-1',
      serialNumber: 'SN-1002',
    });

    // 4. Add a new ODF device
    after.racks[1]!.devices.push({
      instanceId: 'dev-odf-new',
      catalogId: 'fiber-odf',
      rackId: 'rack-2',
      startU: 15,
      uHeight: 1,
      face: 'front',
    });

    // 5. Modify existing cable and add a new cable
    after.cables[0]!.to.rackId = 'rack-2';
    after.cables[0]!.color = 'Purple';
    after.cables.push({
      id: 'cbl-2',
      from: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-1', portId: 'up1', face: 'front' },
      to: { rackId: 'rack-2', deviceInstanceId: 'dev-odf-new', portId: 'lc_1', face: 'front' },
      color: 'Yellow',
      category: 'fiber',
      routingStyle: 'structured',
      lengthMeters: 15,
    });

    const diff = diffProjects(before, after);
    expect(diff.summary.hasChanges).toBe(true);
    expect(diff.racks.added.map((r) => r.id)).toEqual(['rack-2']);
    expect(diff.racks.modified).toHaveLength(1);
    expect(diff.racks.modified[0]?.rackId).toBe('rack-1');

    expect(diff.devices.added.map((d) => d.instanceId)).toEqual(['dev-odf-new']);
    expect(diff.devices.removed).toHaveLength(0);
    expect(diff.devices.modified.map((d) => d.instanceId)).toEqual(['dev-sw-1', 'dev-sw-2']);

    const sw1Diff = diff.devices.modified.find((d) => d.instanceId === 'dev-sw-1')!;
    expect(sw1Diff.movedU).toBe(true);
    expect(sw1Diff.movedRack).toBe(false);
    expect(sw1Diff.metadataChanged).toBe(true);
    expect(sw1Diff.changes.map((c) => c.field)).toEqual(['assetTag', 'customLabel', 'startU']);

    const sw2Diff = diff.devices.modified.find((d) => d.instanceId === 'dev-sw-2')!;
    expect(sw2Diff.movedRack).toBe(true);
    expect(sw2Diff.movedU).toBe(true);

    expect(diff.cables.added.map((c) => c.id)).toEqual(['cbl-2']);
    expect(diff.cables.modified).toHaveLength(1);
    expect(diff.cables.modified[0]?.endpointsChanged).toBe(true);

    // Verify determinism regardless of input array order
    const reorderedAfter = structuredClone(after);
    reorderedAfter.racks.reverse();
    reorderedAfter.cables.reverse();
    const diff2 = diffProjects(before, reorderedAfter);
    expect(diff2).toEqual(diff);
  });
});

describe('Domain Engine: Automated Engineering Rule Checker (Headless)', () => {
  it('passes cleanly on a compliant project', () => {
    const project = makeBaseProject();
    const report = runEngineeringChecks(project, (id) => CATALOG[id]);

    expect(report.passed).toBe(true);
    expect(report.summary.errors).toBe(0);
    expect(report.powerBudget.totalWatts).toBe(800);
  });

  it('detects depth overflow, weight capacity exceeded, PDU overload, incompatible cable endpoints, and dangling cable references', () => {
    const project = makeBaseProject();
    // Shallow, lower-load rack (depth 800mm, maxLoadKg 1000kg)
    project.racks[0]!.depthMm = 800;
    project.racks[0]!.maxLoadKg = 1000;

    // Add two 950mm-deep, 650kg, 2500W servers ->
    // Depth overflow: 950mm > 800mm (error on both servers)
    // Weight exceeded: 650 + 650 + 7.4 + 7.4 + 2.0 = 1316.8kg > 1000kg (error on rack)
    // Power overload: 2500 + 2500 + 400 + 400 = 5800W > 3680W PDU (error on rack)
    project.racks[0]!.devices.push(
      { instanceId: 'dev-srv-1', catalogId: 'deep-heavy-server', rackId: 'rack-1', startU: 4, uHeight: 4, face: 'front' },
      { instanceId: 'dev-srv-2', catalogId: 'deep-heavy-server', rackId: 'rack-1', startU: 9, uHeight: 4, face: 'front' },
      { instanceId: 'dev-odf-1', catalogId: 'fiber-odf', rackId: 'rack-1', startU: 30, uHeight: 1, face: 'front' }
    );

    // Incompatible cable: copper RJ45 -> optical LC
    project.cables.push({
      id: 'cbl-bad-media',
      from: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-1', portId: 'p2', face: 'front' },
      to: { rackId: 'rack-1', deviceInstanceId: 'dev-odf-1', portId: 'lc_1', face: 'front' },
      color: 'Red',
      category: 'copper',
      routingStyle: 'structured',
    });

    // Dangling cable: missing device & missing port
    project.cables.push({
      id: 'cbl-dangling-dev',
      from: { rackId: 'rack-1', deviceInstanceId: 'dev-ghost', portId: 'p1', face: 'front' },
      to: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-2', portId: 'p2', face: 'front' },
      color: 'Blue',
      category: 'copper',
      routingStyle: 'structured',
    });

    project.cables.push({
      id: 'cbl-dangling-port',
      from: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-1', portId: 'p999', face: 'front' },
      to: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-2', portId: 'p2', face: 'front' },
      color: 'Blue',
      category: 'copper',
      routingStyle: 'structured',
    });

    const report = runEngineeringChecks(project, (id) => CATALOG[id]);

    expect(report.passed).toBe(false);
    expect(report.summary.errors).toBeGreaterThanOrEqual(6);

    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain('DEPTH_OVERFLOW');
    expect(codes).toContain('WEIGHT_CAPACITY_EXCEEDED');
    expect(codes).toContain('PDU_OVERLOAD');
    expect(codes).toContain('INCOMPATIBLE_CABLE_ENDPOINTS');
    expect(codes).toContain('DANGLING_CABLE_DEVICE');
    expect(codes).toContain('DANGLING_CABLE_PORT');

    const depthIssue = report.issues.find((i) => i.code === 'DEPTH_OVERFLOW')!;
    expect(depthIssue.severity).toBe('error');
    expect(depthIssue.entityRef.kind).toBe('device');
    expect(depthIssue.details?.['overflowMm']).toBe(150);

    const weightIssue = report.issues.find((i) => i.code === 'WEIGHT_CAPACITY_EXCEEDED')!;
    expect(weightIssue.severity).toBe('error');
    expect(weightIssue.entityRef).toEqual({ kind: 'rack', id: 'rack-1', rackId: 'rack-1' });

    const pduIssue = report.issues.find((i) => i.code === 'PDU_OVERLOAD')!;
    expect(pduIssue.severity).toBe('error');
    expect(pduIssue.entityRef.kind).toBe('rack');

    const mediaIssue = report.issues.find((i) => i.code === 'INCOMPATIBLE_CABLE_ENDPOINTS')!;
    expect(mediaIssue.entityRef).toEqual({ kind: 'cable', id: 'cbl-bad-media' });
    expect(mediaIssue.details?.['ruleCode']).toBe('MEDIA_MISMATCH');
  });

  it('detects removed entities & face flips in diff, duplicate metadata/U-collisions in checks, works with ProjectSchemaV3 + built-in catalog, and guarantees zero DOM references', () => {
    // 1. Diff removed rack/device/cable + face flip
    const before = makeBaseProject();
    before.racks.push({
      id: 'rack-old',
      name: 'Old Rack',
      totalU: 42,
      widthMm: 600,
      depthMm: 1000,
      maxLoadKg: 1000,
      positionX: 800,
      devices: [{ instanceId: 'dev-old', catalogId: 'cisco-sw', rackId: 'rack-old', startU: 5, uHeight: 1, face: 'front' }],
    });
    const after = makeBaseProject();
    after.racks[0]!.devices[1]!.face = 'rear';
    after.cables = [];

    const diff = diffProjects(before, after);
    expect(diff.racks.removed.map((r) => r.id)).toEqual(['rack-old']);
    expect(diff.devices.removed.map((d) => d.instanceId)).toEqual(['dev-old']);
    expect(diff.cables.removed.map((c) => c.id)).toEqual(['cbl-1']);
    expect(diff.devices.modified[0]?.flippedFace).toBe(true);

    // 2. Checks: duplicate serial/assetTag, U collision, out-of-bounds, dangling rack, no PDU
    const badProj = makeBaseProject();
    badProj.racks[0]!.devices = [
      { instanceId: 'dev-a', catalogId: 'cisco-sw', rackId: 'rack-1', startU: 10, uHeight: 2, face: 'front', serialNumber: 'DUP-SN', assetTag: 'DUP-TAG' },
      { instanceId: 'dev-b', catalogId: 'cisco-sw', rackId: 'rack-1', startU: 11, uHeight: 1, face: 'front', serialNumber: 'dup-sn', assetTag: 'dup-tag' },
      { instanceId: 'dev-oob', catalogId: 'cisco-sw', rackId: 'rack-1', startU: 42, uHeight: 2, face: 'rear' },
    ];
    badProj.cables = [
      {
        id: 'cbl-bad-rack',
        from: { rackId: 'rack-ghost', deviceInstanceId: 'dev-a', portId: 'p1', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'dev-a', portId: 'p2', face: 'front' },
        color: 'Blue',
        category: 'copper',
        routingStyle: 'structured',
      },
    ];
    const badReport = runEngineeringChecks(badProj, CATALOG);
    const badCodes = badReport.issues.map((i) => i.code);
    expect(badCodes).toContain('DEVICE_U_COLLISION');
    expect(badCodes).toContain('DEVICE_OUT_OF_BOUNDS');
    expect(badCodes).toContain('DANGLING_CABLE_RACK');
    expect(badCodes).toContain('RACK_NO_PDU');
    expect(badCodes).toContain('DUPLICATE_SERIAL_NUMBER');
    expect(badCodes).toContain('DUPLICATE_ASSET_TAG');

    // 3. Canonical ProjectSchemaV3 + built-in catalogRegistry compatibility
    const parsedV3 = ProjectSchemaV3.parse({
      schemaVersion: 3,
      id: 'proj-v3-check',
      name: 'V3 Verified Project',
      metadata: { createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      activeRackId: 'rack-1',
      racks: [
        {
          id: 'rack-1',
          name: 'MDF-1',
          totalU: 42,
          widthMm: 600,
          depthMm: 1000,
          maxLoadKg: 1000,
          positionX: 0,
          devices: [
            { instanceId: 'dev-pdu-1', catalogId: 'pdu-1u-basic-8c13', rackId: 'rack-1', startU: 1, uHeight: 1, face: 'rear' },
            { instanceId: 'dev-rtr-1', catalogId: 'cisco-isr-4431', rackId: 'rack-1', startU: 10, uHeight: 1, face: 'front' },
            { instanceId: 'dev-srv-1', catalogId: 'server-dell-r650', rackId: 'rack-1', startU: 5, uHeight: 1, face: 'front' },
          ],
        },
      ],
      cables: [
        {
          id: 'cbl-pwr-1',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-pdu-1', portId: 'out_c13_1', face: 'rear' },
          to: { rackId: 'rack-1', deviceInstanceId: 'dev-rtr-1', portId: 'psu_1', face: 'rear' },
          color: 'Black',
          category: 'power',
          routingStyle: 'structured',
          lengthMeters: 1.5,
        },
      ],
      customCatalog: {},
    });
    const v3Report = runEngineeringChecks(parsedV3, getCatalogItem);
    expect(v3Report.passed).toBe(true);
    expect(v3Report.powerBudget.totalWatts).toBe(1050); // 250W ISR + 800W R650

    // 4. Static zero-DOM verification across all src/core/domain/*.ts source files
    const domainDir = resolve(__dirname, '../../src/core/domain');
    const files = readdirSync(domainDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const file of files) {
      const content = readFileSync(resolve(domainDir, file), 'utf8');
      expect(content).not.toMatch(/\b(window|document|localStorage|sessionStorage|HTMLElement)\b/);
    }
  });
});
