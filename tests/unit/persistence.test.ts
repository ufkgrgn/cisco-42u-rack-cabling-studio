import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  ProjectSchemaV3,
  MAX_PROJECT_BYTES
} from '../../src/core/persistence/schemas';
import {
  exportProjectToJson,
  exportProjectToLegacyV1Json,
  importProjectFromJson
} from '../../src/core/persistence/export-import';
import { IndexedDBStorageEngine } from '../../src/core/persistence/indexeddb';

describe('Milestone M1 & Phase 0: Persistence & Schema Invariant Tests', () => {

  describe('Zod ProjectSchemaV3 Validation Rules', () => {
    it('validates a correct 42U rack project with dual-sided mounting and cables', () => {
      const validProject = {
        schemaVersion: 3,
        id: 'proj-enterprise-01',
        name: 'Datacenter Room A - Spine Rack',
        metadata: {
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          generator: 'Cisco 42U Studio'
        },
        activeRackId: 'rack-01',
        racks: [
          {
            id: 'rack-01',
            name: 'MDF Spine',
            totalU: 42,
            widthMm: 600,
            depthMm: 1000,
            maxLoadKg: 1200,
            positionX: 0,
            devices: [
              {
                instanceId: 'dev-leaf-1',
                catalogId: 'cisco-catalyst-9300',
                rackId: 'rack-01',
                startU: 40,
                uHeight: 1,
                face: 'front'
              },
              {
                instanceId: 'dev-pdu-1',
                catalogId: 'cable-organizer-1u',
                rackId: 'rack-01',
                startU: 40,
                uHeight: 1,
                face: 'rear' // Dual-sided rear mount shares same U without collision
              }
            ]
          }
        ],
        cables: [],
        customCatalog: {}
      };

      const result = ProjectSchemaV3.safeParse(validProject);
      expect(result.success).toBe(true);
    });

    it('validates canonical V3 project with full product collections, legacy device fields, and 0m cable boundary', () => {
      const fullProject = {
        schemaVersion: 3,
        id: 'proj-full-product',
        name: 'Full Product Canonical Project',
        revision: 4,
        viewMode: 'multi',
        cableRoutingMode: 'structured',
        portGeometryOverrides: { 'cisco-catalyst-9300': { p1: { xPct: 0.1, yPct: 0.5 } } },
        metadata: {
          createdAt: '2026-10-06T08:00:00Z',
          updatedAt: '2026-10-06T09:00:00Z',
          customer: 'Enterprise Corp',
          owner: 'Lead Architect',
          targetDate: '2026-12-01',
          generator: 'Cisco 42U Studio'
        },
        activeRackId: 'rack-01',
        locations: [
          { id: 'site-1', kind: 'site', name: 'HQ' },
          { id: 'room-1', kind: 'room', name: 'Server Room', parentId: 'site-1' }
        ],
        racks: [
          {
            id: 'rack-01',
            name: 'MDF-01',
            totalU: 42,
            locationId: 'room-1',
            devices: [
              {
                instanceId: 'switch-core-1',
                catalogId: 'cisco-catalyst-9300',
                rackId: 'rack-01',
                startU: 40,
                uHeight: 1,
                face: 'front',
                hostname: 'sw-core-01',
                ip: '10.0.0.10',
                mac: '00:11:22:33:44:55',
                observed: { source: 'csv', hostname: 'sw-core-01-obs' }
              },
              {
                instanceId: 'patch-01',
                catalogId: 'patch-panel-24',
                rackId: 'rack-01',
                startU: 38,
                uHeight: 1,
                face: 'front'
              }
            ]
          }
        ],
        cables: [
          {
            id: 'cbl-01',
            from: { rackId: 'rack-01', deviceInstanceId: 'switch-core-1', portId: 'p1', face: 'front', label: 'A1' },
            to: { rackId: 'rack-01', deviceInstanceId: 'patch-01', portId: 'pt1', face: 'front' },
            color: '#2563eb',
            category: 'copper',
            routingStyle: 'structured',
            lengthMeters: 0,
            estimatedLengthMeters: 2.0,
            measuredLengthMeters: 0,
            purchaseLengthMeters: 3.0
          }
        ],
        customCatalog: {},
        observations: [
          {
            id: 'obs-1',
            projectId: 'proj-full-product',
            entityRef: { kind: 'device', id: 'switch-core-1' },
            source: { system: 'csv', filename: 'inv.csv' },
            raw: { hostname: 'sw-core-01-obs' },
            collectedAt: '2026-10-06T08:00:00Z'
          }
        ],
        fieldEvents: [
          {
            id: 'fe-1',
            projectId: 'proj-full-product',
            kind: 'test',
            result: 'pass',
            expectedRevision: 4,
            evidenceIds: ['ev-1'],
            entityRef: { kind: 'cable', id: 'cbl-01' },
            recordedAt: '2026-10-06T08:30:00Z'
          }
        ],
        evidenceRefs: [
          {
            id: 'ev-1',
            projectId: 'proj-full-product',
            blobId: 'blob-1',
            filename: 'fluke-report.pdf',
            mime: 'application/pdf',
            bytes: 1024,
            sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
          }
        ],
        handoverRecords: [{ id: 'ho-1', revision: 4, status: 'draft' }],
        integrationMappings: [
          {
            id: 'im-1',
            sourceSystem: 'netbox',
            sourceInstance: 'prod',
            externalId: '42',
            entityRef: { kind: 'device', id: 'switch-core-1' }
          }
        ],
        catalogContext: { models: { 'cisco-catalyst-9300': { version: '1.0' } } },
        extensions: { customVendor: { enabled: true } }
      };

      const result = ProjectSchemaV3.safeParse(fullProject);
      expect(result.success).toBe(true);
    });

    it('enforces product record relational invariants (location cycles/hierarchy, evidenceRefs, revision bounds, integration uniqueness)', () => {
      const base: any = {
        schemaVersion: 3,
        id: 'proj-inv',
        name: 'Invariant Test',
        revision: 3,
        metadata: { createdAt: '2026-10-06T08:00:00Z', updatedAt: '2026-10-06T08:00:00Z', generator: 'Test' },
        activeRackId: 'rack-1',
        locations: [
          { id: 'site-1', kind: 'site', name: 'Site' },
          { id: 'room-1', kind: 'room', name: 'Room', parentId: 'site-1' }
        ],
        racks: [{ id: 'rack-1', name: 'Rack 1', totalU: 42, locationId: 'room-1', devices: [] }],
        cables: [],
        customCatalog: {},
        observations: [],
        fieldEvents: [{ id: 'fe-1', kind: 'test', result: 'unknown', expectedRevision: 3, evidenceIds: ['ev-1'] }],
        evidenceRefs: [{ id: 'ev-1', projectId: 'proj-inv', bytes: 100, sha256: 'a'.repeat(64) }],
        handoverRecords: [{ id: 'ho-1', revision: 3, status: 'draft' }],
        integrationMappings: [{ id: 'im-1', sourceSystem: 'netbox', sourceInstance: 'main', externalId: '10' }]
      };

      expect(ProjectSchemaV3.safeParse(base).success).toBe(true);

      const mutations: Array<[string, (doc: any) => void]> = [
        ['location cycle', doc => { doc.locations[0].parentId = 'room-1'; }],
        ['rack non-room location', doc => { doc.racks[0].locationId = 'site-1'; }],
        ['missing evidence reference', doc => { doc.fieldEvents[0].evidenceIds = ['missing-ev']; }],
        ['cross-project evidence projectId', doc => { doc.evidenceRefs[0].projectId = 'other-proj'; }],
        ['evidence bytes over 20MB', doc => { doc.evidenceRefs[0].bytes = 21 * 1024 * 1024; }],
        ['invalid evidence sha256', doc => { doc.evidenceRefs[0].sha256 = 'not-sha256'; }],
        ['fieldEvent expectedRevision > project revision', doc => { doc.fieldEvents[0].expectedRevision = 99; }],
        ['handover revision > project revision', doc => { doc.handoverRecords[0].revision = 99; }],
        ['duplicate external integration mapping', doc => {
          doc.integrationMappings.push({ id: 'im-2', sourceSystem: 'netbox', sourceInstance: 'main', externalId: '10' });
        }],
        ['duplicate record ID in collection', doc => {
          doc.locations.push({ id: 'site-1', kind: 'site', name: 'Dup Site' });
        }]
      ];

      for (const [label, mutate] of mutations) {
        const bad = structuredClone(base);
        mutate(bad);
        const res = ProjectSchemaV3.safeParse(bad);
        expect(res.success, `Expected schema rejection for: ${label}`).toBe(false);
      }
    });

    it('rejects prototype pollution keys and non-finite numbers on direct ProjectSchemaV3.safeParse', () => {
      const validBase = {
        schemaVersion: 3,
        id: 'proj-sec',
        name: 'Sec Test',
        metadata: { createdAt: '2026-10-06T08:00:00Z', updatedAt: '2026-10-06T08:00:00Z', generator: 'Test' },
        activeRackId: 'rack-1',
        racks: [{ id: 'rack-1', name: 'Rack 1', totalU: 42, devices: [] }],
        cables: [],
        customCatalog: {}
      };

      const withProto = JSON.parse(JSON.stringify(validBase).replace('"customCatalog":{}', '"customCatalog":{},"__proto__":{"evil":true}'));
      expect(ProjectSchemaV3.safeParse(withProto).success).toBe(false);

      const withNaN = { ...validBase, extensions: { badNum: Number.NaN } };
      expect(ProjectSchemaV3.safeParse(withNaN).success).toBe(false);

      const withInf = { ...validBase, extensions: { badInf: Number.NEGATIVE_INFINITY } };
      expect(ProjectSchemaV3.safeParse(withInf).success).toBe(false);
    });

    it('rejects physical collision on the same mounting face', () => {
      const collisionProject = {
        schemaVersion: 3,
        id: 'proj-collision',
        name: 'Collision Test',
        metadata: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), generator: 'Test' },
        activeRackId: 'rack-01',
        racks: [
          {
            id: 'rack-01',
            name: 'Cabinet 1',
            totalU: 42,
            devices: [
              { instanceId: 'dev-sw-1', catalogId: 'cisco-catalyst-3850-24s', rackId: 'rack-01', startU: 20, uHeight: 2, face: 'front' },
              { instanceId: 'dev-sw-2', catalogId: 'cisco-catalyst-9300', rackId: 'rack-01', startU: 21, uHeight: 1, face: 'front' }
            ]
          }
        ],
        cables: [],
        customCatalog: {}
      };

      const result = ProjectSchemaV3.safeParse(collisionProject);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toContain('overlapping devices');
    });

    it('rejects devices mounted beyond rack totalU boundary', () => {
      const outOfBoundsProject = {
        schemaVersion: 3,
        id: 'proj-oob',
        name: 'OOB Test',
        metadata: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), generator: 'Test' },
        activeRackId: 'rack-01',
        racks: [
          {
            id: 'rack-01',
            name: 'Cabinet 1',
            totalU: 24, // 24U rack
            devices: [
              { instanceId: 'dev-sw-1', catalogId: 'server-dell-r740', rackId: 'rack-01', startU: 24, uHeight: 2, face: 'front' } // spans 24..25
            ]
          }
        ],
        cables: [],
        customCatalog: {}
      };

      const result = ProjectSchemaV3.safeParse(outOfBoundsProject);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toContain('beyond total height');
    });

    it('rejects duplicate port cable connections (Mutual Exclusion)', () => {
      const portConflictProject = {
        schemaVersion: 3,
        id: 'proj-cable-conflict',
        name: 'Cable Conflict Test',
        metadata: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), generator: 'Test' },
        activeRackId: 'rack-01',
        racks: [
          {
            id: 'rack-01',
            name: 'Cabinet 1',
            totalU: 42,
            devices: [
              { instanceId: 'dev-sw-1', catalogId: 'cisco-catalyst-9300', rackId: 'rack-01', startU: 10, uHeight: 1, face: 'front' },
              { instanceId: 'dev-patch-1', catalogId: 'patch-panel-24', rackId: 'rack-01', startU: 12, uHeight: 1, face: 'front' }
            ]
          }
        ],
        cables: [
          {
            id: 'cbl-1',
            from: { rackId: 'rack-01', deviceInstanceId: 'dev-sw-1', portId: 'p1', face: 'front' },
            to: { rackId: 'rack-01', deviceInstanceId: 'dev-patch-1', portId: 'pt1', face: 'front' },
            color: '#2563eb',
            category: 'copper',
            routingStyle: 'structured',
            lengthMeters: 1.0
          },
          {
            id: 'cbl-2',
            from: { rackId: 'rack-01', deviceInstanceId: 'dev-sw-1', portId: 'p1', face: 'front' }, // Duplicate p1!
            to: { rackId: 'rack-01', deviceInstanceId: 'dev-patch-1', portId: 'pt2', face: 'front' },
            color: '#ef4444',
            category: 'copper',
            routingStyle: 'structured',
            lengthMeters: 1.0
          }
        ],
        customCatalog: {}
      };

      const result = ProjectSchemaV3.safeParse(portConflictProject);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toContain('connected to multiple cables');
    });
  });

  describe('Export / Import Pipeline & Integrity Tests', () => {
    it('produces deterministic checksums on project export and re-imports losslessly', async () => {
      const project: any = {
        schemaVersion: 3,
        id: 'proj-01',
        name: 'Export Test',
        metadata: { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', generator: 'Test' },
        activeRackId: 'rack-1',
        racks: [{ id: 'rack-1', name: 'Test Rack', totalU: 42, widthMm: 600, depthMm: 1000, maxLoadKg: 1000, positionX: 0, devices: [] }],
        cables: [],
        customCatalog: {}
      };

      const exportedJson = await exportProjectToJson(project);
      expect(exportedJson).toContain('"checksum":');

      const parsed = JSON.parse(exportedJson);
      expect(parsed.checksum.length).toBeGreaterThan(0);

      // Verify round-trip import
      const imported = await importProjectFromJson(exportedJson);
      expect(imported.success).toBe(true);
      expect(imported.project?.name).toBe('Export Test');
    });

    it('imports live schemaVersion: 1 JSON losslessly and exports back to legacy V1 JSON', async () => {
      const fixtureJson = fs.readFileSync(
        path.resolve(__dirname, '../fixtures/product/project-rich-v1.json'),
        'utf8'
      );

      const imported = await importProjectFromJson(fixtureJson);
      expect(imported.success).toBe(true);
      expect(imported.project?.schemaVersion).toBe(3);
      expect(imported.project?.revision).toBe(7);
      expect(imported.project?.locations).toHaveLength(2);
      expect(imported.project?.observations).toHaveLength(1);
      expect(imported.project?.fieldEvents).toHaveLength(1);
      expect(imported.project?.evidenceRefs).toHaveLength(1);
      expect(imported.project?.handoverRecords).toHaveLength(1);
      expect(imported.project?.integrationMappings).toHaveLength(1);

      const legacyV1Json = exportProjectToLegacyV1Json(imported.project!);
      const parsedV1 = JSON.parse(legacyV1Json);
      expect(parsedV1.schemaVersion).toBe(1);
      expect(parsedV1.projectId).toBe('d99a4320-5bde-4b31-a076-e7231f43a821');
      expect(parsedV1.revision).toBe(7);
      expect(parsedV1.topology.racks[0].devices[0].topU).toBe(16);

      const reimported = await importProjectFromJson(legacyV1Json);
      expect(reimported.success).toBe(true);
      expect(reimported.project?.id).toBe('d99a4320-5bde-4b31-a076-e7231f43a821');
      expect(reimported.project?.cables[0]?.lengthMeters).toBe(0);
    });

    it('rejects corrupted JSON with clean error diagnostics', async () => {
      const result = await importProjectFromJson('{ "schemaVersion": 3, "racks": [ invalid json ...');
      expect(result.success).toBe(false);
      expect(result.errors?.[0]?.code).toBe('JSON_SYNTAX_ERROR');
    });

    it('rejects prototype pollution payloads cleanly (__proto__, constructor, prototype)', async () => {
      const protoPayload = '{"schemaVersion":3,"id":"hack","name":"Malicious Project","__proto__":{"isAdmin":true},"racks":[]}';
      const protoRes = await importProjectFromJson(protoPayload);
      expect(protoRes.success).toBe(false);
      expect(protoRes.errors?.[0]?.code).toBe('SECURITY_VIOLATION');

      const ctorPayload = '{"schemaVersion":3,"id":"hack","name":"Malicious Project","extensions":{"constructor":{"evil":1}},"racks":[]}';
      const ctorRes = await importProjectFromJson(ctorPayload);
      expect(ctorRes.success).toBe(false);
      expect(ctorRes.errors?.[0]?.code).toBe('SECURITY_VIOLATION');

      const prototypePayload = '{"schemaVersion":3,"id":"hack","name":"Malicious Project","extensions":{"prototype":{"evil":1}},"racks":[]}';
      const prototypeRes = await importProjectFromJson(prototypePayload);
      expect(prototypeRes.success).toBe(false);
      expect(prototypeRes.errors?.[0]?.code).toBe('SECURITY_VIOLATION');
    });

    it('rejects invalid schemaVersion cleanly via importProjectFromJson', async () => {
      const result = await importProjectFromJson(JSON.stringify({ schemaVersion: 99, racks: [] }));
      expect(result.success).toBe(false);
      expect(result.errors?.[0]?.code).toBe('MIGRATION_FAILED');
    });

    it('rejects exportProjectToJson when payload contains non-finite numbers', async () => {
      const badProject: any = {
        schemaVersion: 3,
        id: 'proj-nan',
        name: 'NaN Export',
        metadata: { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', generator: 'Test' },
        activeRackId: 'rack-1',
        racks: [{ id: 'rack-1', name: 'Test Rack', totalU: 42, devices: [] }],
        cables: [],
        customCatalog: {},
        extensions: { broken: Number.NaN }
      };

      await expect(exportProjectToJson(badProject)).rejects.toThrow(/sonlu olmayan/);
    });

    it('rejects oversized files exceeding 32MB', async () => {
      const oversized32 = ' '.repeat(MAX_PROJECT_BYTES + 1);
      const res32 = await importProjectFromJson(oversized32);
      expect(res32.success).toBe(false);
      expect(res32.errors?.[0]?.code).toBe('FILE_TOO_LARGE');

      const hugeString = ' '.repeat(51 * 1024 * 1024);
      const result = await importProjectFromJson(hugeString);
      expect(result.success).toBe(false);
      expect(result.errors?.[0]?.code).toBe('FILE_TOO_LARGE');
    });
  });

  describe('IndexedDBStorageEngine with WAL and Crash Recovery', () => {
    let storage: IndexedDBStorageEngine;

    const baseProject: any = {
      schemaVersion: 3,
      id: 'proj-wal-test',
      name: 'WAL Test Studio',
      metadata: { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', generator: 'Test' },
      activeRackId: 'rack-1',
      racks: [{ id: 'rack-1', name: 'MDF Rack', totalU: 42, widthMm: 600, depthMm: 1000, maxLoadKg: 1000, positionX: 0, devices: [] }],
      cables: [],
      customCatalog: {}
    };

    beforeEach(() => {
      storage = new IndexedDBStorageEngine(`proj-${Math.random().toString(36).substring(2, 7)}`);
    });

    it('replays the manual duct, organizer and purchase length after a cable edit',async()=>{
      const cable={id:'test-route',category:'copper',routingStyle:'structured',color:'#00aaaa',
        from:{rackId:'rack-1',deviceInstanceId:'a',portId:'p1',face:'front'},
        to:{rackId:'rack-1',deviceInstanceId:'b',portId:'p2',face:'front'}};
      await storage.forceCheckpoint(baseProject);
      await storage.logAction('CABLE_ADD',{cable},baseProject);
      await storage.logAction('CABLE_UPDATE',{cable:{...cable,ductSide:'left',
        extensions:{studioOrganizer:'org'},purchaseLengthMeters:2}},baseProject);
      const {project}=await storage.recoverOnStartup(baseProject);
      expect(project.cables.find(c=>c.id===cable.id)).toMatchObject({
        ductSide:'left',extensions:{studioOrganizer:'org'},purchaseLengthMeters:2});
    });

    it('replays device and rack ENGINEERING_UPDATE deltas on startup recovery', async () => {
      const seededProject = {
        ...baseProject,
        racks: [{
          ...baseProject.racks[0],
          devices: [{
            instanceId: 'sw-eng-1',
            catalogId: 'cisco-catalyst-9300',
            rackId: 'rack-1',
            startU: 10,
            uHeight: 1,
            face: 'front' as const,
          }],
        }],
      };
      await storage.forceCheckpoint(seededProject);
      await storage.logAction('ENGINEERING_UPDATE', {
        rackId: 'rack-1',
        deviceId: 'sw-eng-1',
        config: {
          extensions: { weightKg: 6.5, poeBudgetWatts: 740 },
          portsConfig: { p1: { vlan: 100, poeWatts: 15.4, poeState: 'on' } },
        },
      }, seededProject);
      await storage.logAction('ENGINEERING_UPDATE', {
        rackId: 'rack-1',
        deviceId: null,
        config: {
          extensions: { leftArea: 1200, rightArea: 1400 },
        },
      }, seededProject);

      const { project } = await storage.recoverOnStartup(seededProject);
      expect(project.racks[0]?.extensions).toEqual({ leftArea: 1200, rightArea: 1400 });
      expect(project.racks[0]?.devices[0]?.extensions).toEqual({ weightKg: 6.5, poeBudgetWatts: 740 });
      expect(project.racks[0]?.devices[0]?.portsConfig).toEqual({ p1: { vlan: 100, poeWatts: 15.4, poeState: 'on' } });
    });

    it('logs actions to WAL and performs crash recovery on startup', async () => {
      // 1. Initial checkpoint
      await storage.forceCheckpoint(baseProject);

      // 2. Append WAL mutations without committing snapshot (simulating crash before checkpoint)
      await storage.logAction('DEVICE_MOUNT', {
        rackId: 'rack-1',
        device: {
          instanceId: 'dev-crash-1',
          catalogId: 'cisco-catalyst-9300',
          rackId: 'rack-1',
          startU: 10,
          uHeight: 1,
          face: 'front'
        }
      }, baseProject);

      await storage.logAction('RACK_RESIZE', {
        rackId: 'rack-1',
        newTotalU: 48
      }, baseProject);

      // 3. Crash recovery simulation on startup
      const recovery = await storage.recoverOnStartup(baseProject);

      expect(recovery.recovered).toBe(true);
      expect(recovery.replayedCount).toBe(2);
      expect(recovery.project.racks[0]?.totalU).toBe(48);
      expect(recovery.project.racks[0]?.devices.some(d => d.instanceId === 'dev-crash-1')).toBe(true);

      storage.close();
    });
  });
});
