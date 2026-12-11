import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useProjectStore, getProjectIndexes } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { engineBridge } from '../../src/engine/bridge/EngineBridge';
import { PlaceDeviceCommand } from '../../src/core/history/commands/PlaceDeviceCommand';
import { MoveDeviceCommand } from '../../src/core/history/commands/MoveDeviceCommand';
import { AddCableCommand } from '../../src/core/history/commands/AddCableCommand';
import { ResizeRackCommand } from '../../src/core/history/commands/ResizeRackCommand';
import { RemoveCableCommand } from '../../src/core/history/commands/RemoveCableCommand';
import { IndexedDBStorageEngine } from '../../src/core/persistence/indexeddb';
import { ProjectV3 } from '../../src/core/persistence/schemas';

function createSyntheticProject(rackCount: number, devicesPerRack: number, totalCables: number): ProjectV3 {
  const now = '2026-01-01T00:00:00.000Z';
  const racks: ProjectV3['racks'] = [];
  const cables: ProjectV3['cables'] = [];

  for (let r = 0; r < rackCount; r++) {
    const rackId = `rack-${r + 1}`;
    const devices: ProjectV3['racks'][number]['devices'] = [];
    for (let d = 0; d < devicesPerRack; d++) {
      devices.push({
        instanceId: `dev-r${r + 1}-d${d + 1}`,
        catalogId: d % 2 === 0 ? 'cisco-catalyst-9300' : 'patch-panel-24',
        rackId,
        startU: d * 2 + 1, // U1, U3, U5, ... (leaves plenty of open slots)
        uHeight: 1,
        face: 'front'
      });
    }
    racks.push({
      id: rackId,
      name: `Cabinet ${r + 1}`,
      totalU: 42,
      widthMm: 600,
      depthMm: 1000,
      maxLoadKg: 1000,
      positionX: r * 750,
      devices
    });
  }

  let cableIdx = 0;
  for (let r = 0; r < rackCount && cableIdx < totalCables; r++) {
    const rackId = `rack-${r + 1}`;
    const pairs = Math.floor(devicesPerRack / 2);
    const cablesPerRack = Math.ceil(totalCables / rackCount);
    for (let c = 0; c < cablesPerRack && cableIdx < totalCables; c++) {
      const pairIdx = c % pairs;
      const portNum = Math.floor(c / pairs) + 1;
      const fromDev = `dev-r${r + 1}-d${pairIdx * 2 + 1}`;
      const toDev = `dev-r${r + 1}-d${pairIdx * 2 + 2}`;
      cables.push({
        id: `cbl-${cableIdx + 1}`,
        from: { rackId, deviceInstanceId: fromDev, portId: `p${portNum}`, face: 'front' },
        to: { rackId, deviceInstanceId: toDev, portId: `pt${portNum}`, face: 'front' },
        color: '#2563eb',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5
      });
      cableIdx++;
    }
  }

  return {
    schemaVersion: 3,
    id: `proj-synth-${rackCount}r-${totalCables}c`,
    name: `Synthetic ${rackCount}-Rack Topology`,
    metadata: {
      createdAt: now,
      updatedAt: now,
      author: 'Benchmark Engineer',
      generator: 'Test Suite'
    },
    activeRackId: 'rack-1',
    racks,
    cables,
    customCatalog: {}
  };
}

describe('Milestone M1: State Management & EngineBridge Suite', () => {
  beforeEach(() => {
    useProjectStore.getState().reset();
    useSelectionStore.getState().clearSelection();
    useHistoryStore.getState().clearHistory();
    engineBridge.clear?.();
  });

  describe('ProjectStore', () => {
    it('initializes with default project and mutates immutably', () => {
      const state = useProjectStore.getState();
      expect(state.project.racks.length).toBe(1);
      expect(state.project.activeRackId).toBe('rack-1');

      // Mutate
      state.mutate((draft) => {
        draft.racks[0]!.name = 'Updated MDF Frame';
      });

      const updated = useProjectStore.getState();
      expect(updated.project.racks[0]?.name).toBe('Updated MDF Frame');
      expect(updated.isDirty).toBe(true);
      expect(updated.revision).toBe(state.revision + 1);
    });

    it('handles loadProjectFromData with automatic legacy migration', () => {
      const legacyData = {
        version: '2.0-enterprise',
        devices: [{ instanceId: 'legacy-sw', catalogKey: 'cisco-catalyst-9300', topU: 24, uHeight: 1 }]
      };

      useProjectStore.getState().loadProjectFromData(legacyData);

      const state = useProjectStore.getState();
      expect(state.project.schemaVersion).toBe(3);
      expect(state.project.racks[0]?.devices[0]?.catalogId).toBe('cisco-catalyst-9300');
      expect(state.project.racks[0]?.devices[0]?.startU).toBe(24);
    });
  });

  describe('SelectionStore', () => {
    it('manages transient UI selection and connection staging', () => {
      const selection = useSelectionStore.getState();

      selection.select('device', 'dev-1');
      expect(useSelectionStore.getState().selectedId).toBe('dev-1');
      expect(useSelectionStore.getState().selectedType).toBe('device');

      selection.startConnection({
        rackId: 'rack-1',
        deviceInstanceId: 'dev-1',
        portId: 'port-1',
        face: 'front'
      }, '#10b981');

      const pending = useSelectionStore.getState().pendingConnection;
      expect(pending?.fromEndpoint.portId).toBe('port-1');
      expect(pending?.tempCableColor).toBe('#10b981');

      selection.cancelConnection();
      expect(useSelectionStore.getState().pendingConnection).toBeNull();
    });
  });

  describe('EngineBridge', () => {
    it('routes engine events and allows listeners to unsubscribe', () => {
      const callback = vi.fn();
      const unsub = engineBridge.on('viewport:change', callback);

      engineBridge.emit('viewport:change', { zoom: 1.5, panX: 100, panY: 200 });
      expect(callback).toHaveBeenCalledWith({ zoom: 1.5, panX: 100, panY: 200 });

      unsub();
      engineBridge.emit('viewport:change', { zoom: 2.0, panX: 0, panY: 0 });
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('connects fine-grained store updates directly to canvas engine without React renders', () => {
      const onRacksChanged = vi.fn();
      const onCablesChanged = vi.fn();
      const onSelectionChanged = vi.fn();

      const disconnect = engineBridge.connectEngine({
        onRacksChanged,
        onCablesChanged,
        onSelectionChanged
      });

      // Dispatch command through engineBridge
      engineBridge.dispatchCommand(new PlaceDeviceCommand({
        rackId: 'rack-1',
        catalogId: 'cisco-catalyst-9300',
        startU: 1,
        instanceId: 'dev-bridge-test'
      }));

      expect(onRacksChanged).toHaveBeenCalled();

      disconnect();
    });
  });

  describe('Phase 1: Immer Structural Sharing & O(1) Derived Indexes', () => {
    it('preserves object identity of racks #2..#100 and all cables when mutating rack #1', () => {
      const bigProject = createSyntheticProject(100, 10, 5000);
      useProjectStore.getState().setProject(bigProject);

      const before = useProjectStore.getState().project;
      expect(before.racks.length).toBe(100);
      expect(before.cables.length).toBe(5000);

      // Mutate only rack #1 (index 0)
      useProjectStore.getState().mutate((draft) => {
        draft.racks[0]!.name = 'MDF Rack #1 Renamed';
        draft.racks[0]!.devices.push({
          instanceId: 'dev-r1-extra',
          catalogId: 'cisco-catalyst-9300',
          rackId: 'rack-1',
          startU: 40,
          uHeight: 1,
          face: 'front'
        });
      });

      const after = useProjectStore.getState().project;
      expect(after).not.toBe(before);
      expect(after.racks).not.toBe(before.racks);
      expect(after.racks[0]).not.toBe(before.racks[0]);
      expect(after.racks[0]?.name).toBe('MDF Rack #1 Renamed');

      // Structural sharing: racks #2..#100 MUST keep exact === object identity
      for (let i = 1; i < 100; i++) {
        expect(after.racks[i]).toBe(before.racks[i]);
      }

      // Untouched cables array MUST keep exact === object identity
      expect(after.cables).toBe(before.cables);

      // Mutate 1 cable and verify racks array + 4,999 untouched cables preserve identity
      const beforeCableMut = useProjectStore.getState().project;
      useProjectStore.getState().mutate((draft) => {
        draft.cables[0]!.color = '#ef4444';
      });
      const afterCableMut = useProjectStore.getState().project;
      expect(afterCableMut.racks).toBe(beforeCableMut.racks);
      expect(afterCableMut.cables[0]).not.toBe(beforeCableMut.cables[0]);
      expect(afterCableMut.cables[0]?.color).toBe('#ef4444');
      for (let i = 1; i < 5000; i++) {
        expect(afterCableMut.cables[i]).toBe(beforeCableMut.cables[i]);
      }
    });

    it('maintains memoized O(1) lookup indexes (rackById, deviceById, cablesByDeviceId) incrementally', () => {
      const bigProject = createSyntheticProject(100, 10, 5000);
      useProjectStore.getState().setProject(bigProject);

      const store = useProjectStore.getState();
      const idx1 = store.getIndexes();
      const idx2 = store.getIndexes();
      expect(idx1).toBe(idx2); // Memoized per immutable project revision

      expect(store.getRackById('rack-50')?.id).toBe('rack-50');
      expect(store.getDeviceById('dev-r75-d3')?.rackId).toBe('rack-75');
      expect(store.getDeviceRackId('dev-r75-d3')).toBe('rack-75');
      expect(store.getCableById('cbl-2500')?.id).toBe('cbl-2500');
      expect(store.getCablesByDeviceId('dev-r1-d1').length).toBeGreaterThan(0);

      // Mutating rack #1 only: cable sub-indexes MUST be reused with === identity
      useProjectStore.getState().mutate((draft) => {
        draft.racks[0]!.totalU = 48;
      });
      const idxAfterResize = getProjectIndexes(useProjectStore.getState().project);
      expect(idxAfterResize.rackById.get('rack-1')?.totalU).toBe(48);
      expect(idxAfterResize.deviceById).toBe(idx1.deviceById); // Devices untouched -> map reused!
      expect(idxAfterResize.cableById).toBe(idx1.cableById); // Cables untouched -> map reused!
      expect(idxAfterResize.cablesByDeviceId).toBe(idx1.cablesByDeviceId);

      // Adding 1 cable: rack & device sub-indexes MUST be reused with === identity
      useProjectStore.getState().mutate((draft) => {
        draft.cables.push({
          id: 'cbl-extra-1',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-r1-d1', portId: 'p99', face: 'front' },
          to: { rackId: 'rack-2', deviceInstanceId: 'dev-r2-d1', portId: 'p99', face: 'front' },
          color: '#10b981',
          category: 'fiber',
          routingStyle: 'structured',
          lengthMeters: 3.0
        });
      });
      const idxAfterCable = getProjectIndexes(useProjectStore.getState().project);
      expect(idxAfterCable.rackById).toBe(idxAfterResize.rackById);
      expect(idxAfterCable.deviceById).toBe(idxAfterResize.deviceById);
      expect(idxAfterCable.cableById.get('cbl-extra-1')?.color).toBe('#10b981');
      expect(idxAfterCable.cablesByDeviceId.get('dev-r1-d1')?.some((c) => c.id === 'cbl-extra-1')).toBe(true);
      expect(idxAfterCable.cablesByDeviceId.get('dev-r2-d1')?.some((c) => c.id === 'cbl-extra-1')).toBe(true);

      // 1,000 O(1) lookups across 100 racks / 5,000 cables must be blazing fast
      const t0 = performance.now();
      const s = useProjectStore.getState();
      for (let i = 0; i < 1000; i++) {
        const rNum = (i % 100) + 1;
        const dNum = (i % 10) + 1;
        s.getRackById(`rack-${rNum}`);
        s.getDeviceById(`dev-r${rNum}-d${dNum}`);
        s.getCablesByDeviceId(`dev-r${rNum}-d${dNum}`);
      }
      const lookupMs = performance.now() - t0;
      expect(lookupMs).toBeLessThan(20);
    });
  });

  describe('Phase 1: IndexedDB Compact Delta WAL, Periodic Checkpointing & Crash Recovery', () => {
    it('appends compact WAL deltas, auto-checkpoints every 50 ops, and recovers deterministically after crash', async () => {
      const dbName = `wal-phase1-test-${Math.random().toString(36).slice(2, 8)}`;
      const projectId = 'proj-wal-50ops';
      const baseProject = createSyntheticProject(2, 0, 0);
      baseProject.id = projectId;

      useProjectStore.getState().setProject(baseProject);

      const storage = new IndexedDBStorageEngine(projectId, {
        checkpointIntervalOps: 50,
        checkpointDebounceMs: 0,
        dbName
      });

      // Seed initial checkpoint
      await storage.forceCheckpoint(useProjectStore.getState().project);
      expect(storage.getStats().checkpointCount).toBe(1);
      expect(await storage.getPendingWALCount()).toBe(0);

      // Log 49 incremental operations (35 mounts in rack-1 + 14 mounts in rack-2 = 49 ops)
      for (let i = 0; i < 49; i++) {
        const rackId = i < 35 ? 'rack-1' : 'rack-2';
        const startU = i < 35 ? i + 1 : i - 35 + 1;
        const instanceId = `dev-wal-${i + 1}`;
        const res = useHistoryStore.getState().executeCommand(
          new PlaceDeviceCommand({
            rackId,
            catalogId: 'cisco-catalyst-9300',
            startU,
            instanceId
          })
        );
        expect(res.success).toBe(true);
        await storage.logDeltas(res.walDeltas!, () => useProjectStore.getState().project);
      }

      // After 49 ops: NO automatic checkpoint yet, all 49 compact deltas in WAL
      expect(storage.getStats().checkpointCount).toBe(1);
      expect(await storage.getPendingWALCount()).toBe(49);

      // Op #50 triggers automatic checkpoint & WAL compaction!
      const res50 = useHistoryStore.getState().executeCommand(
        new PlaceDeviceCommand({
          rackId: 'rack-2',
          catalogId: 'cisco-catalyst-9300',
          startU: 15,
          instanceId: 'dev-wal-50'
        })
      );
      expect(res50.success).toBe(true);
      await storage.logDeltas(res50.walDeltas!, () => useProjectStore.getState().project);

      expect(storage.getStats().checkpointCount).toBe(2);
      expect(await storage.getPendingWALCount()).toBe(0);

      // Log 5 more diverse ops AFTER checkpoint (without triggering next checkpoint)
      const postOps = [
        new AddCableCommand({
          id: 'cbl-wal-1',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-wal-1', portId: 'p1', face: 'front' },
          to: { rackId: 'rack-2', deviceInstanceId: 'dev-wal-36', portId: 'p1', face: 'front' },
          color: '#2563eb',
          category: 'copper',
          routingStyle: 'structured'
        }),
        new AddCableCommand({
          id: 'cbl-wal-2',
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-wal-2', portId: 'p1', face: 'front' },
          to: { rackId: 'rack-2', deviceInstanceId: 'dev-wal-37', portId: 'p1', face: 'front' },
          color: '#10b981',
          category: 'copper',
          routingStyle: 'structured'
        }),
        // Move dev-wal-1 from rack-1 to rack-2 U30 (must also update cbl-wal-1.from.rackId!)
        new MoveDeviceCommand({
          instanceId: 'dev-wal-1',
          targetRackId: 'rack-2',
          targetStartU: 30
        }),
        new ResizeRackCommand('rack-1', 48),
        new RemoveCableCommand('cbl-wal-2')
      ];

      for (const cmd of postOps) {
        const res = useHistoryStore.getState().executeCommand(cmd);
        expect(res.success).toBe(true);
        await storage.logDeltas(res.walDeltas!, () => useProjectStore.getState().project);
      }

      expect(storage.getStats().checkpointCount).toBe(2);
      expect(await storage.getPendingWALCount()).toBe(5);
      storage.close();

      // Simulate cold restart / crash recovery with a brand-new engine instance
      const recoveredStorage = new IndexedDBStorageEngine(projectId, {
        checkpointIntervalOps: 50,
        checkpointDebounceMs: 0,
        dbName
      });

      const recovery = await recoveredStorage.recoverOnStartup(baseProject);
      expect(recovery.recovered).toBe(true);
      expect(recovery.replayedCount).toBe(5);
      expect(recovery.lastAction).toBe('CABLE_REMOVE');

      // Verify full state consistency against live in-memory project
      const live = useProjectStore.getState().project;
      const rec = recovery.project;
      expect(rec.racks[0]?.totalU).toBe(48);
      expect(rec.racks[0]?.devices.length).toBe(live.racks[0]?.devices.length);
      expect(rec.racks[1]?.devices.length).toBe(live.racks[1]?.devices.length);
      expect(rec.racks[1]?.devices.some((d) => d.instanceId === 'dev-wal-1' && d.startU === 30)).toBe(true);
      expect(rec.cables.length).toBe(1);
      expect(rec.cables[0]?.id).toBe('cbl-wal-1');
      expect(rec.cables[0]?.from.rackId).toBe('rack-2'); // Synced during DEVICE_MOVE replay!

      // WAL must be compacted after recovery checkpoint
      expect(await recoveredStorage.getPendingWALCount()).toBe(0);

      // Subsequent startup with no new edits is idempotent
      const secondBoot = await recoveredStorage.recoverOnStartup(baseProject);
      expect(secondBoot.recovered).toBe(false);
      expect(secondBoot.replayedCount).toBe(0);
      expect(secondBoot.project.racks[0]?.totalU).toBe(48);

      recoveredStorage.close();
    });

    it('stops WAL replay deterministically on corrupted checksum without losing valid prefix', async () => {
      const dbName = `wal-corrupt-test-${Math.random().toString(36).slice(2, 8)}`;
      const projectId = 'proj-corrupt-test';
      const baseProject = createSyntheticProject(1, 0, 0);
      baseProject.id = projectId;

      const storage = new IndexedDBStorageEngine(projectId, {
        checkpointIntervalOps: 50,
        checkpointDebounceMs: 0,
        dbName
      });

      await storage.forceCheckpoint(baseProject);
      await storage.logAction('RACK_RESIZE', { rackId: 'rack-1', newTotalU: 48 }, baseProject);

      // Inject a tampered WAL entry directly into IndexedDB with a bad checksum
      const db = await storage.getDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['wal'], 'readwrite');
        tx.objectStore('wal').add({
          projectId,
          revision: 99,
          action: 'RACK_RESIZE',
          delta: { rackId: 'rack-1', newTotalU: 24 },
          checksum: 'deadbeef-tampered',
          timestamp: Date.now()
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

      const recovery = await storage.recoverOnStartup(baseProject);
      expect(recovery.recovered).toBe(true);
      expect(recovery.replayedCount).toBe(1); // Only the valid prefix entry was replayed
      expect(recovery.project.racks[0]?.totalU).toBe(48); // Tampered 24U resize rejected

      storage.close();
    });
  });
});
