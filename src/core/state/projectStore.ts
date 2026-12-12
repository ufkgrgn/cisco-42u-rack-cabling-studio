import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { produce } from 'immer';
import { ProjectV3, ProjectSchemaV3, DeviceCatalogItem } from '../persistence/schemas';
import { migrateToV3 } from '../persistence/migration';
import { RackModel, DeviceInstance, CableRun } from '../types';
import { syncCustomCatalog } from '../catalog/catalogRegistry';

export interface ProjectLookupIndexes {
  readonly rackById: ReadonlyMap<string, RackModel>;
  readonly rackIndexById: ReadonlyMap<string, number>;
  readonly deviceById: ReadonlyMap<string, DeviceInstance>;
  readonly deviceRackIdById: ReadonlyMap<string, string>;
  readonly cableById: ReadonlyMap<string, CableRun>;
  readonly cablesByDeviceId: ReadonlyMap<string, readonly CableRun[]>;
}

const DELETED = Symbol('DELETED');
type DeltaSlot<V> = V | typeof DELETED;

/**
 * Immutable 2-level ReadonlyMap that shares a large base Map across revisions
 * and records incremental mutations in a tiny delta Map (compacted every 64 ops).
 * Avoids O(N) Map cloning on 5,000-cable / 1,000-device mutations while keeping
 * every revision's lookup index 100% immutable and time-travel safe.
 */
class LayeredReadonlyMap<K, V> implements ReadonlyMap<K, V> {
  private readonly base: ReadonlyMap<K, V>;
  private readonly delta: ReadonlyMap<K, DeltaSlot<V>>;
  public readonly size: number;

  constructor(base: ReadonlyMap<K, V>, delta: ReadonlyMap<K, DeltaSlot<V>>, size?: number) {
    this.base = base;
    this.delta = delta;
    if (size !== undefined) {
      this.size = size;
    } else {
      let computed = base.size;
      delta.forEach((val, key) => {
        const inBase = base.has(key);
        if (val === DELETED) {
          if (inBase) computed--;
        } else if (!inBase) {
          computed++;
        }
      });
      this.size = computed;
    }
  }

  public get(key: K): V | undefined {
    if (this.delta.has(key)) {
      const v = this.delta.get(key);
      return v === DELETED ? undefined : (v as V);
    }
    return this.base.get(key);
  }

  public has(key: K): boolean {
    if (this.delta.has(key)) {
      return this.delta.get(key) !== DELETED;
    }
    return this.base.has(key);
  }

  public withMutations(
    mutations: (set: (k: K, v: V) => void, del: (k: K) => void, get: (k: K) => V | undefined) => void
  ): LayeredReadonlyMap<K, V> {
    // Compact into a fresh base map only once every 64 accumulated delta keys
    if (this.delta.size >= 64) {
      const compacted = new Map<K, V>(this.entries());
      const setFn = (k: K, v: V) => {
        compacted.set(k, v);
      };
      const delFn = (k: K) => {
        compacted.delete(k);
      };
      const getFn = (k: K) => compacted.get(k);
      mutations(setFn, delFn, getFn);
      return new LayeredReadonlyMap<K, V>(compacted, new Map<K, DeltaSlot<V>>(), compacted.size);
    }

    const nextDelta = new Map<K, DeltaSlot<V>>(this.delta);
    let nextSize = this.size;

    const getFn = (k: K): V | undefined => {
      if (nextDelta.has(k)) {
        const v = nextDelta.get(k);
        return v === DELETED ? undefined : (v as V);
      }
      return this.base.get(k);
    };

    const setFn = (k: K, v: V): void => {
      const existed = getFn(k) !== undefined || (nextDelta.has(k) ? nextDelta.get(k) !== DELETED : this.base.has(k));
      if (!existed) nextSize++;
      nextDelta.set(k, v);
    };

    const delFn = (k: K): void => {
      const existed = nextDelta.has(k) ? nextDelta.get(k) !== DELETED : this.base.has(k);
      if (existed) {
        nextSize--;
        if (this.base.has(k)) {
          nextDelta.set(k, DELETED);
        } else {
          nextDelta.delete(k);
        }
      }
    };

    mutations(setFn, delFn, getFn);
    return new LayeredReadonlyMap<K, V>(this.base, nextDelta, nextSize);
  }

  public *entries(): MapIterator<[K, V]> {
    for (const [k, v] of this.base.entries()) {
      if (!this.delta.has(k)) {
        yield [k, v];
      }
    }
    for (const [k, v] of this.delta.entries()) {
      if (v !== DELETED) {
        yield [k, v as V];
      }
    }
  }

  public *keys(): MapIterator<K> {
    for (const [k] of this.entries()) {
      yield k;
    }
  }

  public *values(): MapIterator<V> {
    for (const [, v] of this.entries()) {
      yield v;
    }
  }

  public forEach(callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [k, v] of this.entries()) {
      callbackfn.call(thisArg, v, k, this);
    }
  }

  public [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }
}

function asLayered<K, V>(map: ReadonlyMap<K, V>): LayeredReadonlyMap<K, V> {
  if (map instanceof LayeredReadonlyMap) return map;
  return new LayeredReadonlyMap<K, V>(map, new Map());
}

interface RackSubIndex {
  readonly rackById: LayeredReadonlyMap<string, RackModel>;
  readonly rackIndexById: ReadonlyMap<string, number>;
  readonly deviceById: LayeredReadonlyMap<string, DeviceInstance>;
  readonly deviceRackIdById: LayeredReadonlyMap<string, string>;
}

interface CableSubIndex {
  readonly cableById: LayeredReadonlyMap<string, CableRun>;
  readonly cablesByDeviceId: LayeredReadonlyMap<string, readonly CableRun[]>;
}

const EMPTY_CABLES: readonly CableRun[] = Object.freeze([]);
const EMPTY_DELTA: ReadonlyMap<never, never> = new Map<never, never>();
const INCREMENTAL_RACK_DIFF_LIMIT = 4;
const INCREMENTAL_CABLE_DIFF_LIMIT = 64;

const rackSubIndexCache = new WeakMap<readonly RackModel[], RackSubIndex>();
const cableSubIndexCache = new WeakMap<readonly CableRun[], CableSubIndex>();
const projectIndexCache = new WeakMap<ProjectV3, ProjectLookupIndexes>();

let lastRacksRef: readonly RackModel[] | null = null;
let lastRackSubIndex: RackSubIndex | null = null;
let lastCablesRef: readonly CableRun[] | null = null;
let lastCableSubIndex: CableSubIndex | null = null;

function buildFullRackSubIndex(racks: readonly RackModel[]): RackSubIndex {
  const rackById = new Map<string, RackModel>();
  const rackIndexById = new Map<string, number>();
  const deviceById = new Map<string, DeviceInstance>();
  const deviceRackIdById = new Map<string, string>();

  for (let i = 0; i < racks.length; i++) {
    const rack = racks[i]!;
    rackById.set(rack.id, rack);
    rackIndexById.set(rack.id, i);
    const devices = rack.devices;
    for (let j = 0; j < devices.length; j++) {
      const dev = devices[j]!;
      deviceById.set(dev.instanceId, dev);
      deviceRackIdById.set(dev.instanceId, rack.id);
    }
  }

  return {
    rackById: new LayeredReadonlyMap(rackById, EMPTY_DELTA, rackById.size),
    rackIndexById,
    deviceById: new LayeredReadonlyMap(deviceById, EMPTY_DELTA, deviceById.size),
    deviceRackIdById: new LayeredReadonlyMap(deviceRackIdById, EMPTY_DELTA, deviceRackIdById.size)
  };
}

function getRackSubIndex(racks: readonly RackModel[]): RackSubIndex {
  const cached = rackSubIndexCache.get(racks);
  if (cached) {
    lastRacksRef = racks;
    lastRackSubIndex = cached;
    return cached;
  }

  if (lastRacksRef && lastRackSubIndex && racks.length === lastRacksRef.length) {
    const changedIndices: number[] = [];
    let sameIds = true;
    for (let i = 0; i < racks.length; i++) {
      if (racks[i] !== lastRacksRef[i]) {
        changedIndices.push(i);
        if (changedIndices.length > INCREMENTAL_RACK_DIFF_LIMIT || racks[i]!.id !== lastRacksRef[i]!.id) {
          sameIds = false;
          break;
        }
      }
    }

    if (changedIndices.length === 0) {
      rackSubIndexCache.set(racks, lastRackSubIndex);
      lastRacksRef = racks;
      return lastRackSubIndex;
    }

    if (sameIds && changedIndices.length <= INCREMENTAL_RACK_DIFF_LIMIT) {
      let devicesChanged = false;
      const prevRacks = lastRacksRef;

      const rackById = asLayered(lastRackSubIndex.rackById).withMutations((set) => {
        for (let k = 0; k < changedIndices.length; k++) {
          const idx = changedIndices[k]!;
          const nextRack = racks[idx]!;
          const prevRack = prevRacks[idx]!;
          set(nextRack.id, nextRack);
          if (nextRack.devices !== prevRack.devices) {
            devicesChanged = true;
          }
        }
      });

      let deviceById = lastRackSubIndex.deviceById;
      let deviceRackIdById = lastRackSubIndex.deviceRackIdById;

      if (devicesChanged) {
        deviceById = asLayered(lastRackSubIndex.deviceById).withMutations((set, del) => {
          for (let k = 0; k < changedIndices.length; k++) {
            const idx = changedIndices[k]!;
            const prevRack = prevRacks[idx]!;
            const nextRack = racks[idx]!;
            if (nextRack.devices === prevRack.devices) continue;
            for (let j = 0; j < prevRack.devices.length; j++) {
              del(prevRack.devices[j]!.instanceId);
            }
          }
          for (let k = 0; k < changedIndices.length; k++) {
            const idx = changedIndices[k]!;
            const prevRack = prevRacks[idx]!;
            const nextRack = racks[idx]!;
            if (nextRack.devices === prevRack.devices) continue;
            for (let j = 0; j < nextRack.devices.length; j++) {
              const dev = nextRack.devices[j]!;
              set(dev.instanceId, dev);
            }
          }
        });

        deviceRackIdById = asLayered(lastRackSubIndex.deviceRackIdById).withMutations((set, del) => {
          for (let k = 0; k < changedIndices.length; k++) {
            const idx = changedIndices[k]!;
            const prevRack = prevRacks[idx]!;
            const nextRack = racks[idx]!;
            if (nextRack.devices === prevRack.devices) continue;
            for (let j = 0; j < prevRack.devices.length; j++) {
              del(prevRack.devices[j]!.instanceId);
            }
          }
          for (let k = 0; k < changedIndices.length; k++) {
            const idx = changedIndices[k]!;
            const prevRack = prevRacks[idx]!;
            const nextRack = racks[idx]!;
            if (nextRack.devices === prevRack.devices) continue;
            for (let j = 0; j < nextRack.devices.length; j++) {
              set(nextRack.devices[j]!.instanceId, nextRack.id);
            }
          }
        });
      }

      const subIndex: RackSubIndex = {
        rackById,
        rackIndexById: lastRackSubIndex.rackIndexById,
        deviceById,
        deviceRackIdById
      };
      rackSubIndexCache.set(racks, subIndex);
      lastRacksRef = racks;
      lastRackSubIndex = subIndex;
      return subIndex;
    }
  }

  const full = buildFullRackSubIndex(racks);
  rackSubIndexCache.set(racks, full);
  lastRacksRef = racks;
  lastRackSubIndex = full;
  return full;
}

function buildFullCableSubIndex(cables: readonly CableRun[]): CableSubIndex {
  const cableById = new Map<string, CableRun>();
  const mutableByDevice = new Map<string, CableRun[]>();

  for (let i = 0; i < cables.length; i++) {
    const cable = cables[i]!;
    cableById.set(cable.id, cable);

    const fromId = cable.from.deviceInstanceId;
    let fromList = mutableByDevice.get(fromId);
    if (!fromList) {
      fromList = [];
      mutableByDevice.set(fromId, fromList);
    }
    fromList.push(cable);

    const toId = cable.to.deviceInstanceId;
    if (toId !== fromId) {
      let toList = mutableByDevice.get(toId);
      if (!toList) {
        toList = [];
        mutableByDevice.set(toId, toList);
      }
      toList.push(cable);
    }
  }

  return {
    cableById: new LayeredReadonlyMap<string, CableRun>(cableById, EMPTY_DELTA, cableById.size),
    cablesByDeviceId: new LayeredReadonlyMap<string, readonly CableRun[]>(mutableByDevice, EMPTY_DELTA, mutableByDevice.size)
  };
}

function applyCableListDiff(
  prevSub: CableSubIndex,
  removed: readonly CableRun[],
  added: readonly CableRun[]
): CableSubIndex {
  const cableById = asLayered(prevSub.cableById).withMutations((set, del) => {
    for (let i = 0; i < removed.length; i++) {
      del(removed[i]!.id);
    }
    for (let i = 0; i < added.length; i++) {
      const c = added[i]!;
      set(c.id, c);
    }
  });

  const cablesByDeviceId = asLayered(prevSub.cablesByDeviceId).withMutations((set, del, get) => {
    const removeFromDev = (devId: string, cableId: string) => {
      const existing = get(devId);
      if (!existing) return;
      const filtered = existing.filter((c) => c.id !== cableId);
      if (filtered.length > 0) {
        set(devId, filtered);
      } else {
        del(devId);
      }
    };

    const addToDev = (devId: string, cable: CableRun) => {
      const existing = get(devId);
      set(devId, existing ? [...existing, cable] : [cable]);
    };

    for (let i = 0; i < removed.length; i++) {
      const rem = removed[i]!;
      removeFromDev(rem.from.deviceInstanceId, rem.id);
      if (rem.to.deviceInstanceId !== rem.from.deviceInstanceId) {
        removeFromDev(rem.to.deviceInstanceId, rem.id);
      }
    }

    for (let i = 0; i < added.length; i++) {
      const add = added[i]!;
      addToDev(add.from.deviceInstanceId, add);
      if (add.to.deviceInstanceId !== add.from.deviceInstanceId) {
        addToDev(add.to.deviceInstanceId, add);
      }
    }
  });

  return { cableById, cablesByDeviceId };
}

function getCableSubIndex(cables: readonly CableRun[]): CableSubIndex {
  const cached = cableSubIndexCache.get(cables);
  if (cached) {
    lastCablesRef = cables;
    lastCableSubIndex = cached;
    return cached;
  }

  if (lastCablesRef && lastCableSubIndex) {
    const prev = lastCablesRef;
    const prevLen = prev.length;
    const nextLen = cables.length;

    // Case A: Same length (e.g. MoveDeviceCommand updating K attached cables in place)
    if (nextLen === prevLen) {
      const removed: CableRun[] = [];
      const added: CableRun[] = [];
      for (let i = 0; i < nextLen; i++) {
        if (cables[i] !== prev[i]) {
          removed.push(prev[i]!);
          added.push(cables[i]!);
          if (removed.length > INCREMENTAL_CABLE_DIFF_LIMIT) break;
        }
      }
      if (removed.length === 0) {
        cableSubIndexCache.set(cables, lastCableSubIndex);
        lastCablesRef = cables;
        return lastCableSubIndex;
      }
      if (removed.length <= INCREMENTAL_CABLE_DIFF_LIMIT) {
        const subIndex = applyCableListDiff(lastCableSubIndex, removed, added);
        cableSubIndexCache.set(cables, subIndex);
        lastCablesRef = cables;
        lastCableSubIndex = subIndex;
        return subIndex;
      }
    }

    // Case B: Appended 1..K cables (e.g. AddCableCommand.execute, RemoveCableCommand.undo, RemoveDeviceCommand.undo)
    if (nextLen > prevLen && nextLen - prevLen <= INCREMENTAL_CABLE_DIFF_LIMIT) {
      let prefixMatches = true;
      for (let i = 0; i < prevLen; i++) {
        if (cables[i] !== prev[i]) {
          prefixMatches = false;
          break;
        }
      }
      if (prefixMatches) {
        const added: CableRun[] = [];
        for (let i = prevLen; i < nextLen; i++) {
          added.push(cables[i]!);
        }
        const subIndex = applyCableListDiff(lastCableSubIndex, EMPTY_CABLES, added);
        cableSubIndexCache.set(cables, subIndex);
        lastCablesRef = cables;
        lastCableSubIndex = subIndex;
        return subIndex;
      }
    }

    // Case C: Removed 1..K cables in order (e.g. RemoveCableCommand, AddCableCommand.undo, RemoveDeviceCommand)
    if (nextLen < prevLen && prevLen - nextLen <= INCREMENTAL_CABLE_DIFF_LIMIT) {
      const removed: CableRun[] = [];
      let i = 0;
      let j = 0;
      while (i < prevLen && j < nextLen) {
        if (prev[i] === cables[j]) {
          i++;
          j++;
        } else {
          removed.push(prev[i]!);
          i++;
          if (removed.length > INCREMENTAL_CABLE_DIFF_LIMIT) break;
        }
      }
      while (i < prevLen && removed.length <= INCREMENTAL_CABLE_DIFF_LIMIT) {
        removed.push(prev[i]!);
        i++;
      }
      if (j === nextLen && removed.length <= INCREMENTAL_CABLE_DIFF_LIMIT) {
        const subIndex = applyCableListDiff(lastCableSubIndex, removed, EMPTY_CABLES);
        cableSubIndexCache.set(cables, subIndex);
        lastCablesRef = cables;
        lastCableSubIndex = subIndex;
        return subIndex;
      }
    }
  }

  const full = buildFullCableSubIndex(cables);
  cableSubIndexCache.set(cables, full);
  lastCablesRef = cables;
  lastCableSubIndex = full;
  return full;
}

/**
 * Returns O(1) lookup indexes for a ProjectV3, memoized by object identity and
 * incrementally maintained across Immer structural-sharing transitions.
 */
export function getProjectIndexes(project: ProjectV3): ProjectLookupIndexes {
  const cached = projectIndexCache.get(project);
  if (cached) return cached;

  const rackSub = getRackSubIndex(project.racks);
  const cableSub = getCableSubIndex(project.cables || EMPTY_CABLES);

  const combined: ProjectLookupIndexes = {
    rackById: rackSub.rackById,
    rackIndexById: rackSub.rackIndexById,
    deviceById: rackSub.deviceById,
    deviceRackIdById: rackSub.deviceRackIdById,
    cableById: cableSub.cableById,
    cablesByDeviceId: cableSub.cablesByDeviceId
  };

  projectIndexCache.set(project, combined);
  return combined;
}

export interface ProjectState {
  project: ProjectV3;
  isDirty: boolean;
  revision: number;

  // Derived O(1) lookup helpers (memoized by immutable project revision)
  getIndexes: () => ProjectLookupIndexes;
  getRackById: (rackId: string) => RackModel | undefined;
  getDeviceById: (instanceId: string) => DeviceInstance | undefined;
  getDeviceRackId: (instanceId: string) => string | undefined;
  getCableById: (cableId: string) => CableRun | undefined;
  getCablesByDeviceId: (instanceId: string) => readonly CableRun[];

  // Actions
  setProject: (project: ProjectV3) => void;
  loadProjectFromData: (data: unknown) => void;
  setActiveRack: (rackId: string) => void;
  updateMetadata: (updates: Partial<ProjectV3['metadata']>) => void;
  mutate: (updater: (draft: ProjectV3) => void) => void;
  markSaved: () => void;
  reset: () => void;

  // Custom Device Catalog Actions
  addCustomDevice: (device: DeviceCatalogItem) => void;
  updateCustomDevice: (id: string, updates: Partial<DeviceCatalogItem>) => void;
  removeCustomDevice: (id: string) => void;
  importCustomDevices: (devices: DeviceCatalogItem[]) => void;
}

function createFreshDefaultProject(id = 'proj-default'): ProjectV3 {
  const now = new Date().toISOString();
  return {
    schemaVersion: 3,
    id,
    name: 'MDF - 42U Ana Veri Merkezi',
    metadata: {
      createdAt: now,
      updatedAt: now,
      author: 'Network Engineer',
      generator: 'Cisco 42U Rack & Cabling Studio v3'
    },
    activeRackId: 'rack-1',
    racks: [
      {
        id: 'rack-1',
        name: 'MDF - 42U Omurga Kabini',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 0,
        devices: []
      }
    ],
    cables: [],
    customCatalog: {}
  };
}

export const DEFAULT_INITIAL_PROJECT: ProjectV3 = createFreshDefaultProject('proj-default');

function normalizeCustomItem(
  device: Partial<DeviceCatalogItem> & {
    id: string;
    name: string;
    category: DeviceCatalogItem['category'];
    u: number;
  }
): DeviceCatalogItem {
  return {
    ...device,
    manufacturer: device.manufacturer || 'Custom',
    depthMm: device.depthMm ?? 400,
    powerWatts: device.powerWatts ?? 0,
    ports: Array.isArray(device.ports) ? device.ports : [],
    rearPorts: Array.isArray(device.rearPorts) ? device.rearPorts : [],
    isCustom: true
  };
}

export const useProjectStore = create<ProjectState>()(
  subscribeWithSelector((set, get) => ({
    project: DEFAULT_INITIAL_PROJECT,
    isDirty: false,
    revision: 0,

    getIndexes: () => getProjectIndexes(get().project),
    getRackById: (rackId) => getProjectIndexes(get().project).rackById.get(rackId),
    getDeviceById: (instanceId) => getProjectIndexes(get().project).deviceById.get(instanceId),
    getDeviceRackId: (instanceId) => getProjectIndexes(get().project).deviceRackIdById.get(instanceId),
    getCableById: (cableId) => getProjectIndexes(get().project).cableById.get(cableId),
    getCablesByDeviceId: (instanceId) =>
      getProjectIndexes(get().project).cablesByDeviceId.get(instanceId) ?? EMPTY_CABLES,

    // Trust boundary: full Zod schema validation on explicit project set
    setProject: (project) => {
      const parsed = ProjectSchemaV3.parse(project);
      syncCustomCatalog(parsed.customCatalog, Object.hasOwn(parsed.legacyExtensions ?? {}, '__v1MetaPresent'));
      set((state) => ({
        project: parsed,
        isDirty: false,
        revision: state.revision + 1
      }));
    },

    // Trust boundary: migration + full Zod validation on untrusted external data
    loadProjectFromData: (data) => {
      const migrated = migrateToV3(data);
      syncCustomCatalog(migrated.customCatalog, Object.hasOwn(migrated.legacyExtensions ?? {}, '__v1MetaPresent'));
      set((state) => ({
        project: migrated,
        isDirty: false,
        revision: state.revision + 1
      }));
    },

    setActiveRack: (rackId) =>
      set((state) => {
        if (state.project.activeRackId === rackId) return state;
        if (!getProjectIndexes(state.project).rackById.has(rackId)) {
          return state;
        }
        const nextProject = produce(state.project, (draft) => {
          draft.activeRackId = rackId;
          draft.metadata.updatedAt = new Date().toISOString();
        });
        return {
          project: nextProject,
          isDirty: true,
          revision: state.revision + 1
        };
      }),

    updateMetadata: (updates) =>
      set((state) => {
        const nextProject = produce(state.project, (draft) => {
          Object.assign(draft.metadata, updates);
          draft.metadata.updatedAt = new Date().toISOString();
        });
        return {
          project: nextProject,
          isDirty: true,
          revision: state.revision + 1
        };
      }),

    // Zero-jank structural sharing via Immer: untouched racks/devices/cables keep === identity
    mutate: (updater) =>
      set((state) => {
        const nextProject = produce(state.project, (draft) => {
          updater(draft);
          draft.metadata.updatedAt = new Date().toISOString();
        });
        if (nextProject.customCatalog !== state.project.customCatalog && nextProject.customCatalog) {
          syncCustomCatalog(nextProject.customCatalog);
        }
        return {
          project: nextProject,
          isDirty: true,
          revision: state.revision + 1
        };
      }),

    markSaved: () => set({ isDirty: false }),

    reset: () => {
      syncCustomCatalog({}, false);
      set((state) => ({
        project: createFreshDefaultProject(`proj-${Date.now()}`),
        isDirty: false,
        revision: state.revision + 1
      }));
    },

    addCustomDevice: (device) =>
      set((state) => {
        const customItem = normalizeCustomItem(device);
        const nextProject = produce(state.project, (draft) => {
          draft.customCatalog[device.id] = customItem;
          draft.metadata.updatedAt = new Date().toISOString();
        });
        syncCustomCatalog(nextProject.customCatalog);
        return {
          project: nextProject,
          isDirty: true,
          revision: state.revision + 1
        };
      }),

    updateCustomDevice: (id, updates) =>
      set((state) => {
        const existing = state.project.customCatalog[id];
        if (!existing) return state;
        const updatedItem = normalizeCustomItem({
          ...existing,
          ...updates,
          id
        });
        const nextProject = produce(state.project, (draft) => {
          draft.customCatalog[id] = updatedItem;
          draft.metadata.updatedAt = new Date().toISOString();
        });
        syncCustomCatalog(nextProject.customCatalog);
        return {
          project: nextProject,
          isDirty: true,
          revision: state.revision + 1
        };
      }),

    removeCustomDevice: (id) =>
      set((state) => {
        if (!(id in state.project.customCatalog)) return state;
        const nextProject = produce(state.project, (draft) => {
          delete draft.customCatalog[id];
          draft.metadata.updatedAt = new Date().toISOString();
        });
        syncCustomCatalog(nextProject.customCatalog);
        return {
          project: nextProject,
          isDirty: true,
          revision: state.revision + 1
        };
      }),

    importCustomDevices: (devices) =>
      set((state) => {
        if (devices.length === 0) return state;
        const nextProject = produce(state.project, (draft) => {
          for (let i = 0; i < devices.length; i++) {
            const d = devices[i]!;
            draft.customCatalog[d.id] = normalizeCustomItem(d);
          }
          draft.metadata.updatedAt = new Date().toISOString();
        });
        syncCustomCatalog(nextProject.customCatalog);
        return {
          project: nextProject,
          isDirty: true,
          revision: state.revision + 1
        };
      })
  }))
);
