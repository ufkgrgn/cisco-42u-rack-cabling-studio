import {applyFloorEdit} from '../domain/floorPlan';
import { produce } from 'immer';
import { ProjectV3, ProjectSchemaV3 } from './schemas';
import { calculateChecksum } from './export-import';
import type { WALDelta } from '../history/types';

export interface WALEntry {
  seq?: number;
  projectId: string;
  revision: number;
  action: string;
  delta: any;
  checksum: string;
  timestamp: number;
}

export interface ProjectSnapshotRecord {
  projectId: string;
  revision: number;
  lastSeq: number;
  data: ProjectV3;
  checksum: string;
  timestamp: number;
}

export interface RecoveryResult {
  recovered: boolean;
  replayedCount: number;
  lastAction?: string;
  project: ProjectV3;
}

export interface IndexedDBStorageOptions {
  /** Number of WAL delta operations before triggering an automatic full checkpoint & WAL compaction. Default: 50. */
  checkpointIntervalOps?: number;
  /** Idle debounce delay (ms) before background checkpointing. Set to 0 to disable idle timer. Default: 1500. */
  checkpointDebounceMs?: number;
  /** Optional override for database name (useful for isolated tests). */
  dbName?: string;
}

export interface StorageEngineStats {
  currentRevision: number;
  uncommittedWALCount: number;
  lastSeq: number;
  checkpointCount: number;
  checkpointIntervalOps: number;
}

export type ProjectSnapshotSource = ProjectV3 | (() => ProjectV3);

function resolveSnapshotSource(source?: ProjectSnapshotSource): ProjectV3 | undefined {
  if (!source) return undefined;
  return typeof source === 'function' ? source() : source;
}

export class IndexedDBStorageEngine {
  private static DEFAULT_DB_NAME = 'cisco-rack-studio-v3';
  private static DB_VERSION = 1;
  private static DEFAULT_CHECKPOINT_INTERVAL_OPS = 50;
  private static DEFAULT_CHECKPOINT_DEBOUNCE_MS = 1500;

  private readonly dbName: string;
  private readonly checkpointIntervalOps: number;
  private readonly checkpointDebounceMs: number;

  private dbPromise: Promise<IDBDatabase> | null = null;
  private writeQueue: Promise<unknown> = Promise.resolve();
  private checkpointTimer: ReturnType<typeof setTimeout> | null = null;
  private currentRevision = 0;
  private uncommittedWALCount = 0;
  private lastSeq = 0;
  private checkpointCount = 0;

  constructor(
    private activeProjectId: string = 'current',
    options: IndexedDBStorageOptions = {}
  ) {
    this.dbName = options.dbName ?? IndexedDBStorageEngine.DEFAULT_DB_NAME;
    this.checkpointIntervalOps = Math.max(
      1,
      options.checkpointIntervalOps ?? IndexedDBStorageEngine.DEFAULT_CHECKPOINT_INTERVAL_OPS
    );
    this.checkpointDebounceMs = Math.max(
      0,
      options.checkpointDebounceMs ?? IndexedDBStorageEngine.DEFAULT_CHECKPOINT_DEBOUNCE_MS
    );
  }

  public getStats(): StorageEngineStats {
    return {
      currentRevision: this.currentRevision,
      uncommittedWALCount: this.uncommittedWALCount,
      lastSeq: this.lastSeq,
      checkpointCount: this.checkpointCount,
      checkpointIntervalOps: this.checkpointIntervalOps
    };
  }

  /**
   * Initializes or returns the open IndexedDB instance.
   */
  public async getDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    if (typeof indexedDB === 'undefined') {
      throw new Error('IndexedDB is not available in the current environment.');
    }

    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, IndexedDBStorageEngine.DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('snapshots')) {
          db.createObjectStore('snapshots', { keyPath: 'projectId' });
        }
        if (!db.objectStoreNames.contains('wal')) {
          const walStore = db.createObjectStore('wal', { keyPath: 'seq', autoIncrement: true });
          walStore.createIndex('by_project_seq', ['projectId', 'seq']);
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB could not be opened.'));
    });

    return this.dbPromise;
  }

  /**
   * Enqueues an operation into the sequential async write queue (Mutex).
   */
  private runExclusive<T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const nextInQueue = this.writeQueue.then(async () => {
      const db = await this.getDB();
      return operation(db);
    });
    this.writeQueue = nextInQueue.catch(() => {});
    return nextInQueue;
  }

  private cancelPendingTimer(): void {
    if (this.checkpointTimer) {
      clearTimeout(this.checkpointTimer);
      this.checkpointTimer = null;
    }
  }

  /**
   * Appends a single compact WAL delta entry without serializing the full project document.
   * Automatically checkpoints and compacts the WAL once every `checkpointIntervalOps` (default 50).
   */
  public async logAction(
    action: string,
    delta: any,
    projectSnapshot?: ProjectSnapshotSource
  ): Promise<number> {
    this.currentRevision++;
    this.uncommittedWALCount++;

    const revision = this.currentRevision;
    const timestamp = Date.now();
    const payloadStr = JSON.stringify({ action, delta, rev: revision, timestamp });
    const checksum = await calculateChecksum(payloadStr);

    const entry: WALEntry = {
      projectId: this.activeProjectId,
      revision,
      action,
      delta,
      checksum,
      timestamp
    };

    const seq = await this.runExclusive(
      (db) =>
        new Promise<number>((resolve, reject) => {
          const tx = db.transaction(['wal'], 'readwrite');
          const store = tx.objectStore('wal');
          const req = store.add(entry);

          tx.oncomplete = () => resolve(req.result as number);
          tx.onerror = () => reject(tx.error);
        })
    );

    if (seq > this.lastSeq) {
      this.lastSeq = seq;
    }

    if (projectSnapshot) {
      if (this.uncommittedWALCount >= this.checkpointIntervalOps) {
        const snapshot = resolveSnapshotSource(projectSnapshot);
        if (snapshot) {
          await this.forceCheckpoint(snapshot);
        }
      } else if (this.checkpointDebounceMs > 0) {
        this.scheduleCheckpoint(projectSnapshot);
      }
    }

    return seq;
  }

  /**
   * Appends a batch of compact WAL deltas in a single IndexedDB transaction.
   * Triggers periodic checkpointing only when `uncommittedWALCount >= checkpointIntervalOps`.
   */
  public async logDeltas(
    deltas: readonly WALDelta[],
    projectSnapshot?: ProjectSnapshotSource
  ): Promise<number[]> {
    if (deltas.length === 0) return [];

    const timestamp = Date.now();
    const entries: WALEntry[] = [];

    for (let i = 0; i < deltas.length; i++) {
      const item = deltas[i]!;
      this.currentRevision++;
      this.uncommittedWALCount++;
      const revision = this.currentRevision;
      const payloadStr = JSON.stringify({
        action: item.action,
        delta: item.delta,
        rev: revision,
        timestamp
      });
      const checksum = await calculateChecksum(payloadStr);
      entries.push({
        projectId: this.activeProjectId,
        revision,
        action: item.action,
        delta: item.delta,
        checksum,
        timestamp
      });
    }

    const seqs = await this.runExclusive(
      (db) =>
        new Promise<number[]>((resolve, reject) => {
          const tx = db.transaction(['wal'], 'readwrite');
          const store = tx.objectStore('wal');
          const resultSeqs: number[] = new Array(entries.length);

          for (let i = 0; i < entries.length; i++) {
            const idx = i;
            const req = store.add(entries[idx]!);
            req.onsuccess = () => {
              resultSeqs[idx] = req.result as number;
            };
          }

          tx.oncomplete = () => resolve(resultSeqs);
          tx.onerror = () => reject(tx.error);
        })
    );

    const maxSeq = seqs[seqs.length - 1] ?? 0;
    if (maxSeq > this.lastSeq) {
      this.lastSeq = maxSeq;
    }

    if (projectSnapshot) {
      if (this.uncommittedWALCount >= this.checkpointIntervalOps) {
        const snapshot = resolveSnapshotSource(projectSnapshot);
        if (snapshot) {
          await this.forceCheckpoint(snapshot);
        }
      } else if (this.checkpointDebounceMs > 0) {
        this.scheduleCheckpoint(projectSnapshot);
      }
    }

    return seqs;
  }

  /**
   * Returns the number of currently uncompacted WAL entries persisted for this project.
   */
  public async getPendingWALCount(): Promise<number> {
    return this.runExclusive(
      (db) =>
        new Promise<number>((resolve, reject) => {
          const tx = db.transaction(['wal'], 'readonly');
          const index = tx.objectStore('wal').index('by_project_seq');
          const range = IDBKeyRange.bound([this.activeProjectId, 0], [this.activeProjectId, Number.MAX_SAFE_INTEGER]);
          const req = index.count(range);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        })
    );
  }

  /**
   * Schedules a debounced full snapshot checkpoint after inactivity.
   */
  private scheduleCheckpoint(projectSource: ProjectSnapshotSource): void {
    this.cancelPendingTimer();
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null;
      const snapshot = resolveSnapshotSource(projectSource);
      if (snapshot) {
        this.forceCheckpoint(snapshot).catch(console.error);
      }
    }, this.checkpointDebounceMs);
  }

  /**
   * Internal checkpoint implementation executed within an active runExclusive transaction.
   */
  private async _doCheckpoint(db: IDBDatabase, project: ProjectV3, upToSeq?: number): Promise<void> {
    const projectJson = JSON.stringify(project);
    const checksum = await calculateChecksum(projectJson);
    const pruneBound = upToSeq !== undefined ? upToSeq : (this.lastSeq > 0 ? this.lastSeq : Number.MAX_SAFE_INTEGER);
    const committedSeq = upToSeq !== undefined ? upToSeq : this.lastSeq;

    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['snapshots', 'wal', 'meta'], 'readwrite');
      const snapStore = tx.objectStore('snapshots');
      const walStore = tx.objectStore('wal');
      const metaStore = tx.objectStore('meta');

      const record: ProjectSnapshotRecord = {
        projectId: this.activeProjectId,
        revision: this.currentRevision,
        lastSeq: committedSeq,
        data: project,
        checksum,
        timestamp: Date.now()
      };

      snapStore.put(record);
      metaStore.put({
        key: `last_checkpoint:${this.activeProjectId}`,
        revision: this.currentRevision,
        lastSeq: committedSeq,
        timestamp: Date.now()
      });

      // Compaction: Delete committed WAL entries for this project up to committedSeq
      const index = walStore.index('by_project_seq');
      const range = IDBKeyRange.bound([this.activeProjectId, 0], [this.activeProjectId, pruneBound]);
      const cursorReq = index.openCursor(range);

      cursorReq.onsuccess = (e: Event) => {
        const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };

      tx.oncomplete = () => {
        this.uncommittedWALCount = 0;
        this.checkpointCount++;
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * Commits a full ProjectSchemaV3 snapshot and compacts (prunes) committed WAL entries.
   */
  public forceCheckpoint(project: ProjectV3): Promise<void> {
    this.cancelPendingTimer();
    return this.runExclusive((db) => this._doCheckpoint(db, project));
  }

  /**
   * Crash Recovery: Loads the latest valid snapshot and deterministically replays any
   * outstanding WAL delta entries using structural sharing, validating once at the boundary.
   */
  public async recoverOnStartup(fallbackDefaultProject: ProjectV3): Promise<RecoveryResult> {
    this.cancelPendingTimer();

    return this.runExclusive(async (db) => {
      // 1. Fetch latest snapshot
      const snapshot: ProjectSnapshotRecord | null = await new Promise((res) => {
        const tx = db.transaction(['snapshots'], 'readonly');
        const req = tx.objectStore('snapshots').get(this.activeProjectId);
        req.onsuccess = () => res(req.result || null);
        req.onerror = () => res(null);
      });

      let currentProject: ProjectV3 = fallbackDefaultProject;
      let snapshotLastSeq = 0;

      if (snapshot && snapshot.data) {
        currentProject = snapshot.data;
        this.currentRevision = snapshot.revision;
        snapshotLastSeq = snapshot.lastSeq || 0;
        this.lastSeq = snapshotLastSeq;
      }

      // 2. Fetch pending WAL entries newer than the snapshot's committed lastSeq
      const pendingWAL: WALEntry[] = await new Promise((res) => {
        const tx = db.transaction(['wal'], 'readonly');
        const index = tx.objectStore('wal').index('by_project_seq');
        const lowerBound = snapshotLastSeq > 0 ? snapshotLastSeq + 1 : 0;
        const range = IDBKeyRange.bound(
          [this.activeProjectId, lowerBound],
          [this.activeProjectId, Number.MAX_SAFE_INTEGER]
        );
        const req = index.getAll(range);
        req.onsuccess = () => res(req.result || []);
        req.onerror = () => res([]);
      });

      if (pendingWAL.length === 0) {
        return {
          recovered: false,
          replayedCount: 0,
          project: currentProject
        };
      }

      // 3. Verify checksums & replay WAL entries sequentially via Immer structural sharing
      let replayedCount = 0;
      let lastAction = '';
      let lastReplayedSeq = snapshotLastSeq;
      const verifiedEntries: WALEntry[] = [];

      for (let i = 0; i < pendingWAL.length; i++) {
        const entry = pendingWAL[i]!;
        const payloadStr = JSON.stringify({
          action: entry.action,
          delta: entry.delta,
          rev: entry.revision,
          timestamp: entry.timestamp
        });
        const calcCheck = await calculateChecksum(payloadStr);
        if (calcCheck !== entry.checksum) {
          console.warn(`WAL integrity violation detected (Seq: ${entry.seq}). Aborting replay.`);
          break;
        }
        verifiedEntries.push(entry);
      }

      if (verifiedEntries.length === 0) {
        return {
          recovered: false,
          replayedCount: 0,
          project: currentProject
        };
      }

      let candidateProject = currentProject;
      for (let i = 0; i < verifiedEntries.length; i++) {
        const entry = verifiedEntries[i]!;
        candidateProject = this.applyDelta(candidateProject, entry.action, entry.delta);
        replayedCount++;
        lastAction = entry.action;
        this.currentRevision = entry.revision;
        if (typeof entry.seq === 'number' && entry.seq > lastReplayedSeq) {
          lastReplayedSeq = entry.seq;
        }
      }

      // 4. Validate once at the trust boundary; fall back to step-by-step prefix validation if needed
      const parsed = ProjectSchemaV3.safeParse(candidateProject);
      if (parsed.success) {
        currentProject = parsed.data;
      } else {
        // Isolate exact valid prefix deterministically
        let safeProject = currentProject;
        replayedCount = 0;
        lastAction = '';
        lastReplayedSeq = snapshotLastSeq;
        for (let i = 0; i < verifiedEntries.length; i++) {
          const entry = verifiedEntries[i]!;
          const nextStep = this.applyDelta(safeProject, entry.action, entry.delta);
          const stepParsed = ProjectSchemaV3.safeParse(nextStep);
          if (!stepParsed.success) {
            console.warn(`WAL schema invariant violation at Seq: ${entry.seq}. Stopping replay at last valid state.`);
            break;
          }
          safeProject = stepParsed.data;
          replayedCount++;
          lastAction = entry.action;
          this.currentRevision = entry.revision;
          if (typeof entry.seq === 'number' && entry.seq > lastReplayedSeq) {
            lastReplayedSeq = entry.seq;
          }
        }
        currentProject = safeProject;
      }

      this.lastSeq = lastReplayedSeq;

      // 5. Checkpoint the recovered state and truncate replayed WAL without re-entrant deadlock
      await this._doCheckpoint(db, currentProject, lastReplayedSeq);

      return {
        recovered: replayedCount > 0,
        replayedCount,
        lastAction: replayedCount > 0 ? lastAction : undefined,
        project: currentProject
      };
    });
  }

  /**
   * Deterministic structural-sharing reducer to apply replayed WAL actions to the project.
   * Uses Immer `produce` (zero full-project deep clones).
   */
  private applyDelta(state: ProjectV3, action: string, delta: any): ProjectV3 {
    if (action === 'SNAPSHOT_SYNC') {
      return ProjectSchemaV3.parse(delta.project);
    }

    if (action === 'BATCH' && Array.isArray(delta?.deltas)) {
      let acc = state;
      for (let i = 0; i < delta.deltas.length; i++) {
        const sub = delta.deltas[i]!;
        acc = this.applyDelta(acc, sub.action, sub.delta);
      }
      return acc;
    }

    return produce(state, (draft) => {
      switch (action) {
        case 'FLOOR_EDIT':
          applyFloorEdit(draft,delta);
          break;
        case 'ENGINEERING_UPDATE': {
          const rack=draft.racks.find(r=>r.id===delta.rackId);
          const device=rack?.devices.find(d=>d.instanceId===delta.deviceId);
          if(!rack || (delta.deviceId && !device) || !delta.config) break;
          const node=device??rack;
          if(delta.config.extensions)node.extensions=delta.config.extensions;
          else delete node.extensions;
          if(device){
            if(delta.config.portsConfig)device.portsConfig=delta.config.portsConfig;
            else delete device.portsConfig;
          }
          break;
        }
        case 'DEVICE_MOUNT': {
          const rackIdx = state.racks.findIndex((r) => r.id === delta.rackId);
          if (rackIdx !== -1 && delta.device) {
            const exists = state.racks[rackIdx]!.devices.some((d) => d.instanceId === delta.device.instanceId);
            if (!exists) {
              draft.racks[rackIdx]!.devices.push({ ...delta.device });
            }
          }
          break;
        }
        case 'DEVICE_REMOVE': {
          const rackIdx = delta.rackId
            ? state.racks.findIndex((r) => r.id === delta.rackId)
            : state.racks.findIndex((r) => r.devices.some((d) => d.instanceId === delta.instanceId));
          if (rackIdx !== -1) {
            const idx = state.racks[rackIdx]!.devices.findIndex((d) => d.instanceId === delta.instanceId);
            if (idx !== -1) {
              draft.racks[rackIdx]!.devices.splice(idx, 1);
            }
          }
          const origCables = state.cables || [];
          let hasAttached = false;
          for (let i = 0; i < origCables.length; i++) {
            const c = origCables[i]!;
            if (c.from.deviceInstanceId === delta.instanceId || c.to.deviceInstanceId === delta.instanceId) {
              hasAttached = true;
              break;
            }
          }
          if (hasAttached) {
            draft.cables = origCables.filter(
              (c) => c.from.deviceInstanceId !== delta.instanceId && c.to.deviceInstanceId !== delta.instanceId
            );
          }
          break;
        }
        case 'DEVICE_MOVE': {
          const targetRackIdx = state.racks.findIndex((r) => r.id === delta.targetRackId);
          if (targetRackIdx === -1) break;

          let sourceRackIdx = -1;
          let devIdx = -1;
          for (let rIdx = 0; rIdx < state.racks.length; rIdx++) {
            const idx = state.racks[rIdx]!.devices.findIndex((d) => d.instanceId === delta.instanceId);
            if (idx !== -1) {
              sourceRackIdx = rIdx;
              devIdx = idx;
              break;
            }
          }

          if (sourceRackIdx !== -1 && devIdx !== -1) {
            const origDev = state.racks[sourceRackIdx]!.devices[devIdx]!;
            const nextFace = delta.face ?? origDev.face;
            const movedDev = {
              ...origDev,
              rackId: delta.targetRackId,
              startU: delta.newStartU,
              face: nextFace
            };

            if (sourceRackIdx === targetRackIdx) {
              draft.racks[sourceRackIdx]!.devices[devIdx] = movedDev;
            } else {
              draft.racks[sourceRackIdx]!.devices.splice(devIdx, 1);
              draft.racks[targetRackIdx]!.devices.push(movedDev);
            }

            // Keep attached cable endpoints synchronized with moved device's rackId & face
            const origCables = state.cables || [];
            for (let i = 0; i < origCables.length; i++) {
              const c = origCables[i]!;
              const matchFrom = c.from.deviceInstanceId === delta.instanceId;
              const matchTo = c.to.deviceInstanceId === delta.instanceId;
              if (matchFrom || matchTo) {
                draft.cables[i] = {
                  ...c,
                  from: matchFrom ? { ...c.from, rackId: delta.targetRackId, face: nextFace } : c.from,
                  to: matchTo ? { ...c.to, rackId: delta.targetRackId, face: nextFace } : c.to
                };
              }
            }
          }
          break;
        }
        case 'CABLE_ADD': {
          if (delta.cable) {
            const exists = state.cables.some((c) => c.id === delta.cable.id);
            if (!exists) {
              draft.cables.push({
                ...delta.cable,
                from: { ...delta.cable.from },
                to: { ...delta.cable.to }
              });
            }
          }
          break;
        }
        case 'CABLE_UPDATE': {
          const idx=state.cables.findIndex(c=>c.id===delta.cable?.id);
          if (idx>=0) draft.cables[idx]=delta.cable;
          break;
        }
        case 'CABLE_REMOVE': {
          const idx = state.cables.findIndex((c) => c.id === delta.cableId);
          if (idx !== -1) {
            draft.cables.splice(idx, 1);
          }
          break;
        }
        case 'RACK_RESIZE': {
          const rackIdx = state.racks.findIndex((r) => r.id === delta.rackId);
          if (rackIdx !== -1) {
            draft.racks[rackIdx]!.totalU = delta.newTotalU;
          }
          break;
        }
        case 'RACK_ADD': {
          if (delta.rack && !state.racks.some((r) => r.id === delta.rack.id)) {
            draft.racks.push({
              ...delta.rack,
              devices: Array.isArray(delta.rack.devices) ? [...delta.rack.devices] : []
            });
          }
          break;
        }
        case 'RACK_REMOVE': {
          const idx = state.racks.findIndex((r) => r.id === delta.rackId);
          if (idx !== -1 && state.racks.length > 1) {
            draft.racks.splice(idx, 1);
            if (draft.activeRackId === delta.rackId) {
              draft.activeRackId = draft.racks[0]!.id;
            }
          }
          break;
        }
        case 'RACK_UPDATE': {
          const rackIdx = state.racks.findIndex((r) => r.id === delta.rackId);
          if (rackIdx !== -1 && delta.patch) {
            Object.assign(draft.racks[rackIdx]!, delta.patch);
          }
          break;
        }
        case 'METADATA_UPDATE': {
          if (delta.updates) {
            Object.assign(draft.metadata, delta.updates);
          }
          break;
        }
        case 'ACTIVE_RACK_SET': {
          if (delta.rackId && state.racks.some((r) => r.id === delta.rackId)) {
            draft.activeRackId = delta.rackId;
          }
          break;
        }
        default:
          console.warn(`Unknown WAL action skipped: ${action}`);
      }
    });
  }

  /** Remove just this closed workspace tab and its recovery records. */
  public discardTab():Promise<void>{
    return this.runExclusive(db=>new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['snapshots','wal','meta'],'readwrite');
      tx.objectStore('snapshots').delete(this.activeProjectId);
      tx.objectStore('meta').delete('last_checkpoint:'+this.activeProjectId);
      const range=IDBKeyRange.bound([this.activeProjectId,0],[this.activeProjectId,Number.MAX_SAFE_INTEGER]);
      const req=tx.objectStore('wal').index('by_project_seq').openCursor(range);
      req.onsuccess=()=>{
        const cursor=req.result;
        if(cursor){cursor.delete();cursor.continue();}
      };
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error);
    }));
  }

  public close(): void {
    this.cancelPendingTimer();
    if (this.dbPromise) {
      this.dbPromise.then((db) => db.close()).catch(() => {});
      this.dbPromise = null;
    }
  }
}
