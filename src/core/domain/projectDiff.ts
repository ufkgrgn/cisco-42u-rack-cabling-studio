// ============================================================================
// Pure Headless Deterministic Structural Project Diff Engine
// Compares two ProjectModel snapshots and reports added, removed, and modified
// racks, devices (including U moves, rack moves, face flips, metadata changes),
// and cables in a deterministic, sorted order.
// Zero DOM / browser / global references.
// ============================================================================

import type {
  CableRun,
  DeviceInstance,
  ProjectModel,
  RackModel,
} from '../types';

export interface DiffProjectsOptions {
  /** Include metadata.updatedAt timestamp differences (default: false) */
  includeUpdatedAt?: boolean;
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface RackDiffEntry {
  rackId: string;
  before: Omit<RackModel, 'devices'>;
  after: Omit<RackModel, 'devices'>;
  changes: FieldChange[];
}

export interface DeviceDiffEntry {
  instanceId: string;
  before: DeviceInstance;
  after: DeviceInstance;
  movedRack: boolean;
  movedU: boolean;
  flippedFace: boolean;
  metadataChanged: boolean;
  changes: FieldChange[];
}

export interface CableDiffEntry {
  cableId: string;
  before: CableRun;
  after: CableRun;
  endpointsChanged: boolean;
  changes: FieldChange[];
}

export interface ProjectDiffSummary {
  hasChanges: boolean;
  totalChanges: number;
  metadataChanged: boolean;
  racks: {
    added: number;
    removed: number;
    modified: number;
  };
  devices: {
    added: number;
    removed: number;
    modified: number;
    moved: number;
  };
  cables: {
    added: number;
    removed: number;
    modified: number;
  };
}

export interface ProjectDiffResult {
  metadataChanges: FieldChange[];
  racks: {
    added: RackModel[];
    removed: RackModel[];
    modified: RackDiffEntry[];
  };
  devices: {
    added: DeviceInstance[];
    removed: DeviceInstance[];
    modified: DeviceDiffEntry[];
  };
  cables: {
    added: CableRun[];
    removed: CableRun[];
    modified: CableDiffEntry[];
  };
  summary: ProjectDiffSummary;
}

function stableStringify(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return (
    '{' +
    keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',') +
    '}'
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function diffObjectFields(
  before: unknown,
  after: unknown,
  prefix = '',
  out: FieldChange[] = []
): FieldChange[] {
  if (stableStringify(before) === stableStringify(after)) {
    return out;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
    for (const key of keys) {
      const nextPath = prefix ? `${prefix}.${key}` : key;
      diffObjectFields(before[key], after[key], nextPath, out);
    }
    return out;
  }

  out.push({
    field: prefix || 'value',
    before,
    after,
  });
  return out;
}

function stripRackDevices(rack: RackModel): Omit<RackModel, 'devices'> {
  const { devices: _devices, ...rest } = rack;
  return rest;
}

function collectDevicesById(project: ProjectModel): Map<string, DeviceInstance> {
  const map = new Map<string, DeviceInstance>();
  for (const rack of project.racks) {
    for (const device of rack.devices) {
      map.set(device.instanceId, {
        ...device,
        rackId: device.rackId || rack.id,
      });
    }
  }
  return map;
}

const PLACEMENT_FIELDS = new Set<string>(['rackId', 'startU', 'uHeight', 'face']);

/**
 * Computes a deterministic structural diff between two ProjectModel snapshots.
 */
export function diffProjects(
  before: ProjectModel,
  after: ProjectModel,
  options: DiffProjectsOptions = {}
): ProjectDiffResult {
  const includeUpdatedAt = options.includeUpdatedAt ?? false;

  // 1. Project & metadata-level diff
  const beforeMeta: Record<string, unknown> = {
    name: before.name,
    activeRackId: before.activeRackId,
    metadata: { ...before.metadata },
  };
  const afterMeta: Record<string, unknown> = {
    name: after.name,
    activeRackId: after.activeRackId,
    metadata: { ...after.metadata },
  };
  if (!includeUpdatedAt) {
    delete (beforeMeta['metadata'] as Record<string, unknown>)['updatedAt'];
    delete (afterMeta['metadata'] as Record<string, unknown>)['updatedAt'];
  }
  const metadataChanges = diffObjectFields(beforeMeta, afterMeta);

  // 2. Rack diff
  const beforeRacks = new Map(before.racks.map((r) => [r.id, r]));
  const afterRacks = new Map(after.racks.map((r) => [r.id, r]));
  const allRackIds = Array.from(new Set([...beforeRacks.keys(), ...afterRacks.keys()])).sort();

  const addedRacks: RackModel[] = [];
  const removedRacks: RackModel[] = [];
  const modifiedRacks: RackDiffEntry[] = [];

  for (const rackId of allRackIds) {
    const rBefore = beforeRacks.get(rackId);
    const rAfter = afterRacks.get(rackId);
    if (!rBefore && rAfter) {
      addedRacks.push(rAfter);
    } else if (rBefore && !rAfter) {
      removedRacks.push(rBefore);
    } else if (rBefore && rAfter) {
      const strippedBefore = stripRackDevices(rBefore);
      const strippedAfter = stripRackDevices(rAfter);
      const changes = diffObjectFields(strippedBefore, strippedAfter);
      if (changes.length > 0) {
        modifiedRacks.push({
          rackId,
          before: strippedBefore,
          after: strippedAfter,
          changes,
        });
      }
    }
  }

  // 3. Global device diff (tracks cross-rack moves, U moves, face flips, and metadata edits)
  const beforeDevices = collectDevicesById(before);
  const afterDevices = collectDevicesById(after);
  const allDeviceIds = Array.from(
    new Set([...beforeDevices.keys(), ...afterDevices.keys()])
  ).sort();

  const addedDevices: DeviceInstance[] = [];
  const removedDevices: DeviceInstance[] = [];
  const modifiedDevices: DeviceDiffEntry[] = [];

  for (const instanceId of allDeviceIds) {
    const dBefore = beforeDevices.get(instanceId);
    const dAfter = afterDevices.get(instanceId);
    if (!dBefore && dAfter) {
      addedDevices.push(dAfter);
    } else if (dBefore && !dAfter) {
      removedDevices.push(dBefore);
    } else if (dBefore && dAfter) {
      const changes = diffObjectFields(dBefore, dAfter);
      if (changes.length > 0) {
        const movedRack = dBefore.rackId !== dAfter.rackId;
        const movedU = dBefore.startU !== dAfter.startU || dBefore.uHeight !== dAfter.uHeight;
        const flippedFace = dBefore.face !== dAfter.face;
        const metadataChanged = changes.some((c) => {
          const topKey = c.field.split('.')[0] ?? c.field;
          return !PLACEMENT_FIELDS.has(topKey);
        });

        modifiedDevices.push({
          instanceId,
          before: dBefore,
          after: dAfter,
          movedRack,
          movedU,
          flippedFace,
          metadataChanged,
          changes,
        });
      }
    }
  }

  // 4. Cable diff
  const beforeCables = new Map(before.cables.map((c) => [c.id, c]));
  const afterCables = new Map(after.cables.map((c) => [c.id, c]));
  const allCableIds = Array.from(
    new Set([...beforeCables.keys(), ...afterCables.keys()])
  ).sort();

  const addedCables: CableRun[] = [];
  const removedCables: CableRun[] = [];
  const modifiedCables: CableDiffEntry[] = [];

  for (const cableId of allCableIds) {
    const cBefore = beforeCables.get(cableId);
    const cAfter = afterCables.get(cableId);
    if (!cBefore && cAfter) {
      addedCables.push(cAfter);
    } else if (cBefore && !cAfter) {
      removedCables.push(cBefore);
    } else if (cBefore && cAfter) {
      const changes = diffObjectFields(cBefore, cAfter);
      if (changes.length > 0) {
        const endpointsChanged = changes.some(
          (c) => c.field === 'from' || c.field.startsWith('from.') || c.field === 'to' || c.field.startsWith('to.')
        );
        modifiedCables.push({
          cableId,
          before: cBefore,
          after: cAfter,
          endpointsChanged,
          changes,
        });
      }
    }
  }

  const movedDevicesCount = modifiedDevices.filter(
    (d) => d.movedRack || d.movedU || d.flippedFace
  ).length;

  const totalChanges =
    metadataChanges.length +
    addedRacks.length +
    removedRacks.length +
    modifiedRacks.length +
    addedDevices.length +
    removedDevices.length +
    modifiedDevices.length +
    addedCables.length +
    removedCables.length +
    modifiedCables.length;

  return {
    metadataChanges,
    racks: {
      added: addedRacks,
      removed: removedRacks,
      modified: modifiedRacks,
    },
    devices: {
      added: addedDevices,
      removed: removedDevices,
      modified: modifiedDevices,
    },
    cables: {
      added: addedCables,
      removed: removedCables,
      modified: modifiedCables,
    },
    summary: {
      hasChanges: totalChanges > 0,
      totalChanges,
      metadataChanged: metadataChanges.length > 0,
      racks: {
        added: addedRacks.length,
        removed: removedRacks.length,
        modified: modifiedRacks.length,
      },
      devices: {
        added: addedDevices.length,
        removed: removedDevices.length,
        modified: modifiedDevices.length,
        moved: movedDevicesCount,
      },
      cables: {
        added: addedCables.length,
        removed: removedCables.length,
        modified: modifiedCables.length,
      },
    },
  };
}
