import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, it, expect } from 'vitest';
import {
  migrateToV3,
  exportToLegacyV1,
  detectProjectVersion,
  isLegacyProjectDocumentV1,
  LegacyProjectV1,
  LegacyProjectV2,
  LegacyProjectDocumentV1
} from '../../src/core/persistence/migration';

const RICH_V1_FIXTURE_PATH = path.resolve(__dirname, '../fixtures/product/project-rich-v1.json');

function loadRichV1Fixture(): LegacyProjectDocumentV1 {
  return JSON.parse(fs.readFileSync(RICH_V1_FIXTURE_PATH, 'utf8'));
}

function loadLive2DProjectDocumentApi() {
  const context = vm.createContext({
    window: {
      RackStudio: {},
      crypto: { randomUUID: () => 'project-vm-test' }
    }
  });
  vm.runInContext(
    fs.readFileSync(path.resolve(__dirname, '../../js/2d/project-records.js'), 'utf8'),
    context
  );
  vm.runInContext(
    fs.readFileSync(path.resolve(__dirname, '../../js/2d/project-document.js'), 'utf8'),
    context
  );
  return (context.window as any).RackStudio.ProjectDocument;
}

describe('Milestone M1 & Phase 0: Lossless Migration Pipeline Tests', () => {
  it('correctly detects format versions', () => {
    expect(detectProjectVersion({ schemaVersion: 3 })).toBe(3);
    expect(detectProjectVersion({ schemaVersion: 1 })).toBe(1);
    expect(detectProjectVersion({ version: '4.0-studio', racks: [] })).toBe(2);
    expect(detectProjectVersion({ version: '3.0.0', racks: [] })).toBe(2);
    expect(detectProjectVersion({ version: '2.0-enterprise', devices: [] })).toBe(1);
    expect(detectProjectVersion({ devices: [] })).toBe(1);

    expect(isLegacyProjectDocumentV1({ schemaVersion: 1 })).toBe(true);
    expect(isLegacyProjectDocumentV1({ schemaVersion: 3 })).toBe(false);
    expect(isLegacyProjectDocumentV1({ version: '2.0-enterprise', devices: [] })).toBe(false);
  });

  it('rejects unsupported schemaVersion, legacy versions, and non-object inputs', () => {
    expect(() => detectProjectVersion(null)).toThrow();
    expect(() => detectProjectVersion([])).toThrow();
    expect(() => detectProjectVersion('not-an-object')).toThrow();
    expect(() => detectProjectVersion({ schemaVersion: 99 })).toThrow(/sürümü/);
    expect(() => detectProjectVersion({ schemaVersion: 2 })).toThrow(/sürümü/);
    expect(() => detectProjectVersion({ schemaVersion: 0 })).toThrow(/sürümü/);
    expect(() => detectProjectVersion({ schemaVersion: '1' })).toThrow(/sürümü/);
    expect(() => detectProjectVersion({ schemaVersion: Number.NaN })).toThrow();
    expect(() => detectProjectVersion({ version: '99.0.0', racks: [] })).toThrow(/sürümü/);
  });

  it('correctly migrates Legacy Generation 1 (single-rack flat) to V3', () => {
    const legacyV1: LegacyProjectV1 = {
      version: '2.0-enterprise',
      timestamp: '2026-01-01T12:00:00Z',
      devices: [
        { instanceId: 'dev-1', catalogKey: 'cisco-isr-4431', topU: 40, uHeight: 1 },
        { instanceId: 'dev-2', catalogKey: 'cable-organizer-1u', topU: 38, uHeight: 2 }
      ],
      cables: [
        {
          id: 'CBL-001',
          from: { instanceId: 'dev-1', portId: 'ge0_0_0' },
          to: { instanceId: 'dev-2', portId: 'pt1' },
          color: '#06b6d4',
          lengthMeters: 1.5
        }
      ],
      customUnmappedProperty: 'legacy-data-to-preserve'
    };

    const migrated = migrateToV3(legacyV1);
    expect(migrated.schemaVersion).toBe(3);
    expect(migrated.racks.length).toBe(1);
    expect(migrated.racks[0]?.id).toBe('rack-1');
    expect(migrated.racks[0]?.totalU).toBe(42);

    // Verify coordinate transformation: topU -> startU
    const dev1 = migrated.racks[0]?.devices.find(d => d.instanceId === 'dev-1')!;
    expect(dev1.startU).toBe(40); // 40 - 1 + 1 = 40

    const dev2 = migrated.racks[0]?.devices.find(d => d.instanceId === 'dev-2')!;
    expect(dev2.startU).toBe(37); // topU 38, 2U -> 38 - 2 + 1 = 37

    // Verify cable endpoint references
    expect(migrated.cables[0]?.from.rackId).toBe('rack-1');
    expect(migrated.cables[0]?.from.deviceInstanceId).toBe('dev-1');
    expect(migrated.cables[0]?.from.face).toBe('front');

    // Verify unmapped keys preserved in legacyExtensions
    expect(migrated.legacyExtensions?.customUnmappedProperty).toBe('legacy-data-to-preserve');
  });

  it('migrates Legacy Generation 2 (multi-rack 4.0-studio) with custom catalog without data loss', () => {
    const legacyV2: LegacyProjectV2 = {
      version: '4.0-studio',
      activeRackId: 'rack-b',
      viewMode: 'multi',
      cableRoutingMode: 'direct',
      portGeometryOverrides: { 'custom-storage': { eth0: { xPct: 0.25, yPct: 0.5 } } },
      rackCounter: 2,
      customCatalog: {
        'custom-storage': {
          name: 'Custom NAS Storage 4U',
          u: 4,
          category: 'server',
          ports: [{ id: 'eth0', name: 'NIC 1', type: 'rj45' }]
        }
      },
      racks: [
        {
          id: 'rack-a',
          name: 'Core MDF',
          heightU: 48,
          devices: [
            {
              instanceId: 'storage-01',
              catalogKey: 'custom-storage',
              topU: 48,
              uHeight: 4,
              hostname: 'nas-core-01',
              ip: '10.10.0.50',
              mac: 'AA:BB:CC:DD:EE:FF',
              observed: { source: 'lldp', serial: 'NAS-9988' }
            }
          ]
        },
        {
          id: 'rack-b',
          name: 'Edge IDF',
          heightU: 24,
          devices: []
        }
      ],
      cables: []
    };

    const migrated = migrateToV3(legacyV2);
    expect(migrated.schemaVersion).toBe(3);
    expect(migrated.activeRackId).toBe('rack-b');
    expect(migrated.viewMode).toBe('multi');
    expect(migrated.cableRoutingMode).toBe('direct');
    expect(migrated.portGeometryOverrides).toEqual({ 'custom-storage': { eth0: { xPct: 0.25, yPct: 0.5 } } });
    expect(migrated.racks.length).toBe(2);
    expect(migrated.racks[0]?.totalU).toBe(48);
    expect(migrated.racks[1]?.totalU).toBe(24);

    // Verify Custom Catalog preserved and normalized
    expect(migrated.customCatalog['custom-storage']).toBeDefined();
    expect(migrated.customCatalog['custom-storage']?.manufacturer).toBe('Custom');

    // Verify device startU calculation & legacy metadata preservation
    const storage = migrated.racks[0]?.devices[0]!;
    expect(storage.instanceId).toBe('storage-01');
    expect(storage.startU).toBe(45); // 48 - 4 + 1 = 45
    expect(storage.hostname).toBe('nas-core-01');
    expect(storage.ip).toBe('10.10.0.50');
    expect(storage.mac).toBe('AA:BB:CC:DD:EE:FF');
    expect(storage.observed).toEqual({ source: 'lldp', serial: 'NAS-9988' });
  });

  it('migrates full live schemaVersion: 1 ProjectDocument with all 6 collections, multi-rack cables, and custom catalog losslessly', () => {
    const richV1: LegacyProjectDocumentV1 = {
      schemaVersion: 1,
      projectId: 'site-istanbul-dc01',
      revision: 12,
      metadata: {
        name: 'Istanbul Core MDF/IDF Rollout',
        customer: 'Acme Telecom',
        owner: 'Field Lead',
        status: 'in-progress',
        targetDate: '2026-12-31',
        createdAt: '2026-10-01T08:00:00Z',
        updatedAt: '2026-10-15T14:30:00Z'
      },
      locations: [
        { id: 'site-ist', kind: 'site', name: 'Istanbul Campus' },
        { id: 'bldg-a', kind: 'building', name: 'Block A', parentId: 'site-ist' },
        { id: 'floor-1', kind: 'floor', name: 'Ground Floor', parentId: 'bldg-a' },
        { id: 'room-mdf', kind: 'room', name: 'MDF Room', parentId: 'floor-1' },
        { id: 'room-idf', kind: 'room', name: 'IDF Closet', parentId: 'floor-1' }
      ],
      topology: {
        activeRackId: 'rack-mdf-1',
        viewMode: 'multi',
        cableRoutingMode: 'structured',
        doorOpen: true,
        portGeometryOverrides: {
          'custom-agg-2u': {
            source: 'calibrated',
            ports: { sfp1: { xPct: 0.88, yPct: 0.5 } }
          }
        },
        customCatalog: {
          'custom-agg-2u': {
            id: 'custom-agg-2u',
            name: 'Aggregation Switch 2U',
            category: 'switch',
            u: 2,
            manufacturer: 'Cisco',
            sourceVersion: 'catalog-v2',
            ports: [
              { id: 'sfp1', name: 'Te1/1/1', type: 'sfp+' },
              { id: 'p1', name: 'Gi1/0/1', type: 'rj45' }
            ]
          }
        },
        racks: [
          {
            id: 'rack-mdf-1',
            name: 'MDF Spine Rack',
            heightU: 42,
            locationId: 'room-mdf',
            vendorNote: 'Locked rear cage',
            devices: [
              {
                instanceId: 'agg-core-01',
                catalogKey: 'custom-agg-2u',
                uHeight: 2,
                topU: 40,
                name: 'AGG-CORE-01',
                hostname: 'agg-core-01.ist.local',
                ip: '10.0.0.1',
                ipAddress: '10.0.0.1',
                mac: '00:11:22:33:44:01',
                macAddress: '00:11:22:33:44:01',
                serialNumber: 'FCW2211A001',
                assetTag: 'AST-001',
                face: 'front',
                portsConfig: { sfp1: { description: 'IDF Trunk', vlan: 'trunk' } },
                observed: { source: 'snmp', hostname: 'agg-core-01-live', serialNumber: 'FCW2211A001' },
                passThroughPairs: [{ from: 'p1', to: 'sfp1' }],
                vendorNote: { audited: true }
              }
            ]
          },
          {
            id: 'rack-idf-1',
            name: 'IDF Access Rack',
            heightU: 24,
            locationId: 'room-idf',
            devices: [
              {
                instanceId: 'access-edge-02',
                catalogKey: 'custom-agg-2u',
                uHeight: 2,
                topU: 20,
                name: 'EDGE-02',
                hostname: 'edge-02.ist.local',
                ipAddress: '10.0.1.2',
                face: 'rear'
              }
            ]
          }
        ],
        cables: [
          {
            id: 'cbl-trunk-01',
            name: 'MDF-to-IDF Fiber Trunk',
            color: '#f59e0b',
            category: 'fiber',
            routingStyle: 'structured',
            role: 'uplink',
            medium: 'OM4',
            lengthMeters: 0,
            estimatedLengthMeters: 18.5,
            measuredLengthMeters: 0,
            purchaseLengthMeters: 20,
            note: 'OTDR pending',
            vendorNote: 'Tray B',
            from: { rackId: 'rack-mdf-1', instanceId: 'agg-core-01', portId: 'sfp1', face: 'front', label: 'A-END' },
            to: { rackId: 'rack-idf-1', instanceId: 'access-edge-02', portId: 'sfp1', face: 'rear', label: 'B-END' }
          }
        ]
      },
      catalogContext: {
        models: { 'custom-agg-2u': { version: 'catalog-v2', source: 'internal' } },
        verifiedAt: '2026-10-15T12:00:00Z'
      },
      observations: [
        {
          id: 'obs-1',
          projectId: 'site-istanbul-dc01',
          entityRef: { kind: 'device', id: 'agg-core-01' },
          source: { system: 'snmp', label: 'core-poll' },
          raw: { sysName: 'agg-core-01-live', uptime: 99123 },
          normalized: { hostname: 'agg-core-01-live' },
          collectedAt: '2026-10-15T10:00:00Z'
        }
      ],
      fieldEvents: [
        {
          id: 'evt-1',
          projectId: 'site-istanbul-dc01',
          fieldEventVersion: 1,
          kind: 'test',
          result: 'pass',
          technician: 'A. Yilmaz',
          expectedRevision: 12,
          evidenceIds: ['ev-otdr-1'],
          entityRef: { kind: 'cable', id: 'cbl-trunk-01' },
          scope: { rackId: 'rack-mdf-1' },
          recordedAt: '2026-10-15T11:00:00Z',
          receivedAt: '2026-10-15T11:05:00Z'
        }
      ],
      evidenceRefs: [
        {
          id: 'ev-otdr-1',
          projectId: 'site-istanbul-dc01',
          blobId: 'blob-otdr-01',
          filename: 'trunk-01-otdr.pdf',
          mime: 'application/pdf',
          bytes: 4096,
          sha256: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef'
        }
      ],
      handoverRecords: [
        {
          id: 'ho-1',
          projectId: 'site-istanbul-dc01',
          revision: 12,
          status: 'approved',
          createdAt: '2026-10-15T14:00:00Z'
        }
      ],
      integrationMappings: [
        {
          id: 'map-nb-1',
          projectId: 'site-istanbul-dc01',
          sourceSystem: 'netbox',
          sourceInstance: 'dcim.acme.local',
          externalId: 'device-7741',
          entityRef: { kind: 'device', id: 'agg-core-01' }
        }
      ],
      extensions: {
        pilotFlags: { fieldQr: true },
        customMetrics: { targetPowerKw: 14.5 }
      },
      futureRootMarker: { keepMe: 42 }
    };

    const migrated = migrateToV3(richV1);

    expect(migrated.schemaVersion).toBe(3);
    expect(migrated.id).toBe('site-istanbul-dc01');
    expect(migrated.name).toBe('Istanbul Core MDF/IDF Rollout');
    expect(migrated.revision).toBe(12);
    expect(migrated.activeRackId).toBe('rack-mdf-1');
    expect(migrated.viewMode).toBe('multi');
    expect(migrated.cableRoutingMode).toBe('structured');
    expect(migrated.metadata.customer).toBe('Acme Telecom');
    expect(migrated.metadata.owner).toBe('Field Lead');
    expect(migrated.metadata.targetDate).toBe('2026-12-31');

    // Port geometry overrides & custom catalog
    expect(migrated.portGeometryOverrides).toEqual(richV1.topology.portGeometryOverrides);
    expect(migrated.customCatalog['custom-agg-2u']?.sourceVersion).toBe('catalog-v2');

    // Multi-rack geometry & coordinate conversion (topU -> startU)
    expect(migrated.racks).toHaveLength(2);
    const mdfRack = migrated.racks[0]!;
    const idfRack = migrated.racks[1]!;
    expect(mdfRack.locationId).toBe('room-mdf');
    expect(mdfRack.extensions?.vendorNote).toBe('Locked rear cage');
    expect(idfRack.locationId).toBe('room-idf');

    const aggDev = mdfRack.devices[0]!;
    expect(aggDev.instanceId).toBe('agg-core-01');
    expect(aggDev.catalogId).toBe('custom-agg-2u');
    expect(aggDev.startU).toBe(39); // topU 40, uHeight 2 -> 40 - 2 + 1 = 39
    expect(aggDev.hostname).toBe('agg-core-01.ist.local');
    expect(aggDev.ip).toBe('10.0.0.1');
    expect(aggDev.ipAddress).toBe('10.0.0.1');
    expect(aggDev.mac).toBe('00:11:22:33:44:01');
    expect(aggDev.macAddress).toBe('00:11:22:33:44:01');
    expect(aggDev.observed).toEqual(richV1.topology.racks[0]!.devices[0]!.observed);
    expect(aggDev.passThroughPairs).toEqual([{ from: 'p1', to: 'sfp1' }]);
    expect(aggDev.extensions?.vendorNote).toEqual({ audited: true });

    const edgeDev = idfRack.devices[0]!;
    expect(edgeDev.instanceId).toBe('access-edge-02');
    expect(edgeDev.startU).toBe(19); // topU 20, uHeight 2 -> 19
    expect(edgeDev.face).toBe('rear');

    // Inter-rack cable & boundary metrology
    expect(migrated.cables).toHaveLength(1);
    const cable = migrated.cables[0]!;
    expect(cable.from.rackId).toBe('rack-mdf-1');
    expect(cable.from.deviceInstanceId).toBe('agg-core-01');
    expect(cable.from.label).toBe('A-END');
    expect(cable.to.rackId).toBe('rack-idf-1');
    expect(cable.to.deviceInstanceId).toBe('access-edge-02');
    expect(cable.to.face).toBe('rear');
    expect(cable.to.label).toBe('B-END');
    expect(cable.lengthMeters).toBe(0);
    expect(cable.estimatedLengthMeters).toBe(18.5);
    expect(cable.measuredLengthMeters).toBe(0);
    expect(cable.purchaseLengthMeters).toBe(20);
    expect(cable.medium).toBe('OM4');
    expect(cable.extensions?.vendorNote).toBe('Tray B');

    // All 6 collections + catalogContext + extensions
    expect(migrated.locations).toEqual(richV1.locations);
    expect(migrated.observations).toEqual(richV1.observations);
    expect(migrated.fieldEvents).toEqual(richV1.fieldEvents);
    expect(migrated.evidenceRefs).toEqual(richV1.evidenceRefs);
    expect(migrated.handoverRecords).toEqual(richV1.handoverRecords);
    expect(migrated.integrationMappings).toEqual(richV1.integrationMappings);
    expect(migrated.catalogContext).toEqual(richV1.catalogContext);
    expect(migrated.extensions).toEqual(richV1.extensions);
    expect(migrated.legacyExtensions?.futureRootMarker).toEqual({ keepMe: 42 });
  });

  it('performs 100% lossless round-trip v1 -> v3 -> v1 on the canonical project-rich-v1.json fixture and passes live 2D validation', () => {
    const originalV1 = loadRichV1Fixture();
    const migratedV3 = migrateToV3(originalV1);
    const roundTrippedV1 = exportToLegacyV1(migratedV3);

    // Core identity, revision, metadata, collections, context, extensions, and unknown root/topology keys
    expect(roundTrippedV1.schemaVersion).toBe(1);
    expect(roundTrippedV1.projectId).toBe(originalV1.projectId);
    expect(roundTrippedV1.revision).toBe(originalV1.revision);
    expect(roundTrippedV1.metadata).toEqual(originalV1.metadata);
    expect(roundTrippedV1.locations).toEqual(originalV1.locations);
    expect(roundTrippedV1.observations).toEqual(originalV1.observations);
    expect(roundTrippedV1.fieldEvents).toEqual(originalV1.fieldEvents);
    expect(roundTrippedV1.evidenceRefs).toEqual(originalV1.evidenceRefs);
    expect(roundTrippedV1.handoverRecords).toEqual(originalV1.handoverRecords);
    expect(roundTrippedV1.integrationMappings).toEqual(originalV1.integrationMappings);
    expect(roundTrippedV1.catalogContext).toEqual(originalV1.catalogContext);
    expect(roundTrippedV1.extensions).toEqual(originalV1.extensions);
    expect(roundTrippedV1.futureV1Hint).toEqual(originalV1.futureV1Hint);
    expect(roundTrippedV1.topology.doorOpen).toBe(originalV1.topology.doorOpen);
    expect(roundTrippedV1.topology.activeRackId).toBe(originalV1.topology.activeRackId);
    expect(roundTrippedV1.topology.viewMode).toBe(originalV1.topology.viewMode);
    expect(roundTrippedV1.topology.cableRoutingMode).toBe(originalV1.topology.cableRoutingMode);
    expect(roundTrippedV1.topology.portGeometryOverrides).toEqual(originalV1.topology.portGeometryOverrides);

    // Rack & device coordinate round-trip (topU -> startU -> topU) and device attributes
    const rtRack = roundTrippedV1.topology.racks[0]!;
    const origRack = originalV1.topology.racks[0]!;
    expect(rtRack.id).toBe(origRack.id);
    expect(rtRack.heightU).toBe(origRack.heightU);
    expect(rtRack.locationId).toBe(origRack.locationId);
    expect(rtRack.vendorNote).toBe(origRack.vendorNote);

    const rtDev1 = rtRack.devices[0]!;
    const origDev1 = origRack.devices[0]!;
    expect(rtDev1.instanceId).toBe(origDev1.instanceId);
    expect(rtDev1.catalogKey).toBe(origDev1.catalogKey);
    expect(rtDev1.topU).toBe(origDev1.topU);
    expect(rtDev1.uHeight).toBe(origDev1.uHeight);
    expect(rtDev1.hostname).toBe(origDev1.hostname);
    expect(rtDev1.ipAddress).toBe(origDev1.ipAddress);
    expect(rtDev1.macAddress).toBe(origDev1.macAddress);
    expect(rtDev1.observed).toEqual(origDev1.observed);
    expect(rtDev1.portsConfig).toEqual(origDev1.portsConfig);
    expect(rtDev1.passThroughPairs).toEqual(origDev1.passThroughPairs);
    expect(rtDev1.vendorNote).toEqual(origDev1.vendorNote);

    // Cable round-trip (including 0m boundary value and endpoint labels)
    const rtCable = roundTrippedV1.topology.cables[0]!;
    const origCable = originalV1.topology.cables[0]!;
    expect(rtCable.id).toBe(origCable.id);
    expect(rtCable.lengthMeters).toBe(0);
    expect(rtCable.estimatedLengthMeters).toBe(3);
    expect(rtCable.measuredLengthMeters).toBe(0);
    expect(rtCable.purchaseLengthMeters).toBe(4);
    expect(rtCable.vendorNote).toBe(origCable.vendorNote);
    expect(rtCable.from).toEqual(origCable.from);
    expect(rtCable.to).toEqual(origCable.to);

    // Prove live 2D `RS.ProjectDocument.normalize` accepts the exported V1 document
    const live2DApi = loadLive2DProjectDocumentApi();
    const normalizedByLive2D = live2DApi.normalize(roundTrippedV1);
    expect(normalizedByLive2D.schemaVersion).toBe(1);
    expect(normalizedByLive2D.projectId).toBe(originalV1.projectId);

    // Idempotence: v1 -> v3 -> v1 -> v3 matches v3 identically
    const secondV3 = migrateToV3(roundTrippedV1);
    expect(secondV3).toEqual(migratedV3);
  });

  it('safely normalizes invalid device instanceIds while remapping cable and collection references', () => {
    const docWithSpaces: LegacyProjectDocumentV1 = {
      schemaVersion: 1,
      projectId: 'proj-remap',
      revision: 1,
      metadata: { name: 'Remap Test', createdAt: '2026-10-06T08:00:00Z' },
      locations: [],
      topology: {
        activeRackId: 'rack-1',
        racks: [
          {
            id: 'rack-1',
            name: 'MDF',
            heightU: 42,
            devices: [
              { instanceId: 'Core Switch #1', catalogKey: 'cisco-catalyst-9300', topU: 40, uHeight: 1 },
              { instanceId: 'Patch Panel #2', catalogKey: 'patch-panel-24', topU: 38, uHeight: 1 }
            ]
          }
        ],
        cables: [
          {
            id: 'cbl-1',
            from: { rackId: 'rack-1', instanceId: 'Core Switch #1', portId: 'p1', face: 'front' },
            to: { rackId: 'rack-1', instanceId: 'Patch Panel #2', portId: 'pt1', face: 'front' }
          }
        ]
      },
      catalogContext: {},
      observations: [
        { id: 'obs-1', entityRef: { kind: 'device', id: 'Core Switch #1' }, raw: { hostname: 'sw1' } }
      ],
      fieldEvents: [],
      evidenceRefs: [],
      handoverRecords: [],
      integrationMappings: [
        { id: 'map-1', sourceSystem: 'netbox', sourceInstance: 'main', externalId: '101', entityRef: { kind: 'device', id: 'Core Switch #1' } }
      ],
      extensions: {}
    };

    const migrated = migrateToV3(docWithSpaces);
    const devIds = migrated.racks[0]!.devices.map(d => d.instanceId);
    expect(devIds).toEqual(['Core-Switch-1', 'Patch-Panel-2']);
    expect(migrated.cables[0]!.from.deviceInstanceId).toBe('Core-Switch-1');
    expect(migrated.cables[0]!.to.deviceInstanceId).toBe('Patch-Panel-2');
    expect(migrated.observations?.[0]?.entityRef?.id).toBe('Core-Switch-1');
    expect(migrated.integrationMappings?.[0]?.entityRef?.id).toBe('Core-Switch-1');
  });

  it('rejects malicious or corrupted inputs cleanly (__proto__, constructor, NaN, Infinity, cycles, deep nesting, malformed v1)', () => {
    // Prototype pollution via JSON.parse
    const protoPayload = JSON.parse('{"schemaVersion":1,"projectId":"p1","revision":0,"__proto__":{"polluted":true},"topology":{"racks":[]}}');
    expect(() => migrateToV3(protoPayload)).toThrow(/Güvenlik Uyarısı/);
    expect(({} as any).polluted).toBeUndefined();

    const nestedConstructor = JSON.parse('{"schemaVersion":1,"projectId":"p1","revision":0,"metadata":{"constructor":{"bad":1}},"topology":{"racks":[]}}');
    expect(() => migrateToV3(nestedConstructor)).toThrow(/Güvenlik Uyarısı/);

    // Non-finite numbers
    const nanV1 = loadRichV1Fixture();
    nanV1.topology.cables[0]!.lengthMeters = Number.NaN;
    expect(() => migrateToV3(nanV1)).toThrow(/sonlu olmayan/);

    const infV1 = loadRichV1Fixture();
    (infV1.extensions as any).badInfinity = Number.POSITIVE_INFINITY;
    expect(() => migrateToV3(infV1)).toThrow(/sonlu olmayan/);

    // Circular reference
    const cyclic: any = { version: '4.0-studio', racks: [] };
    cyclic.self = cyclic;
    expect(() => migrateToV3(cyclic)).toThrow(/Döngülü/);

    // Excessive nesting depth (>64)
    let deep: any = { leaf: 1 };
    for (let i = 0; i < 70; i++) deep = { nested: deep };
    expect(() => migrateToV3({ version: '4.0-studio', racks: [], deep })).toThrow(/derinliği/);

    // Malformed schemaVersion: 1 fields
    const badRevision = loadRichV1Fixture();
    badRevision.revision = -1;
    expect(() => migrateToV3(badRevision)).toThrow(/revizyon/);

    const badCollection = loadRichV1Fixture();
    (badCollection as any).fieldEvents = {};
    expect(() => migrateToV3(badCollection)).toThrow(/koleksiyon/);

    const badProjectId = loadRichV1Fixture();
    badProjectId.projectId = '../escape';
    expect(() => migrateToV3(badProjectId)).toThrow(/proje kimliği/);
  });
});
