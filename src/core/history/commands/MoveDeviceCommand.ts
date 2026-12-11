import { ICommand, CommandContext, CommandExecutionResult, WALDelta } from '../types';
import { DeviceInstance, RackModel, CableRun } from '../../types';
import { validatePlacement } from '../../placement';

export interface MoveDevicePayload {
  instanceId: string;
  targetRackId: string;
  targetStartU: number;
  targetFace?: 'front' | 'rear';
}

export class MoveDeviceCommand implements ICommand {
  readonly id: string;
  readonly name = 'Move Device';
  readonly timestamp: number;
  readonly description: string;

  private _instanceId: string;
  private _targetRackId: string;
  private _targetStartU: number;
  private _targetFace?: 'front' | 'rear';

  // Snapshot deltas captured during initial execution
  private _sourceRackId!: string;
  private _sourceStartU!: number;
  private _sourceFace!: 'front' | 'rear';
  private _uHeight!: number;
  private _affectedCableIds: string[] = [];
  private _executed = false;

  constructor(payload: MoveDevicePayload) {
    this.id = `cmd-move-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    this.timestamp = Date.now();
    this._instanceId = payload.instanceId;
    this._targetRackId = payload.targetRackId;
    this._targetStartU = payload.targetStartU;
    this._targetFace = payload.targetFace;
    this.description = `Move device ${payload.instanceId} to rack ${payload.targetRackId} U${payload.targetStartU}`;
  }

  private _buildCablePatches(
    origCables: readonly CableRun[],
    attachedCables: readonly CableRun[],
    nextRackId: string,
    nextFace: 'front' | 'rear'
  ): { patches: Array<[number, CableRun]>; ids: string[] } {
    const patches: Array<[number, CableRun]> = [];
    const ids: string[] = [];
    if (attachedCables.length === 0 || origCables.length === 0) {
      return { patches, ids };
    }

    for (let i = 0; i < attachedCables.length; i++) {
      const cable = attachedCables[i]!;
      const matchFrom = cable.from.deviceInstanceId === this._instanceId;
      const matchTo = cable.to.deviceInstanceId === this._instanceId;
      if (!matchFrom && !matchTo) continue;

      ids.push(cable.id);

      const fromNeedsUpdate = matchFrom && (cable.from.rackId !== nextRackId || cable.from.face !== nextFace);
      const toNeedsUpdate = matchTo && (cable.to.rackId !== nextRackId || cable.to.face !== nextFace);
      if (!fromNeedsUpdate && !toNeedsUpdate) continue;

      const idx = origCables.indexOf(cable);
      if (idx === -1) continue;

      const nextFrom = fromNeedsUpdate
        ? { ...cable.from, rackId: nextRackId, face: nextFace }
        : cable.from;
      const nextTo = toNeedsUpdate
        ? { ...cable.to, rackId: nextRackId, face: nextFace }
        : cable.to;

      patches.push([idx, { ...cable, from: nextFrom, to: nextTo }]);
    }

    return { patches, ids };
  }

  execute(context: CommandContext): CommandExecutionResult {
    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();

    // 1. Locate source rack and device in O(1) via derived index (fallback to scan)
    let sourceRackIndex = -1;
    let sourceRack: RackModel | undefined;
    let device: DeviceInstance | undefined;

    if (indexes) {
      const srcId = indexes.deviceRackIdById.get(this._instanceId);
      if (srcId !== undefined) {
        sourceRackIndex = indexes.rackIndexById.get(srcId) ?? -1;
        sourceRack = sourceRackIndex !== -1 ? project.racks[sourceRackIndex] : undefined;
        device = indexes.deviceById.get(this._instanceId);
      }
    } else {
      sourceRackIndex = project.racks.findIndex((r: RackModel) =>
        r.devices.some((d: DeviceInstance) => d.instanceId === this._instanceId)
      );
      sourceRack = sourceRackIndex !== -1 ? project.racks[sourceRackIndex] : undefined;
      device = sourceRack?.devices.find((d: DeviceInstance) => d.instanceId === this._instanceId);
    }

    if (!sourceRack || !device || sourceRackIndex === -1) {
      return { success: false, error: `Device '${this._instanceId}' not found in any rack.` };
    }

    // Cache source state for inversion
    this._sourceRackId = sourceRack.id;
    this._sourceStartU = device.startU;
    this._sourceFace = device.face;
    this._uHeight = device.uHeight;
    const finalFace = this._targetFace || device.face;

    // 2. Validate target rack in O(1)
    const targetRackIndex = indexes
      ? (indexes.rackIndexById.get(this._targetRackId) ?? -1)
      : project.racks.findIndex((r: RackModel) => r.id === this._targetRackId);
    const targetRack: RackModel | undefined = targetRackIndex !== -1 ? project.racks[targetRackIndex] : undefined;
    if (!targetRack) return { success: false, error: `Target rack '${this._targetRackId}' not found.` };

    // 3. Centralized placement validation (bounds, collision with self-exemption and face isolation)
    const validation = validatePlacement(
      targetRack,
      {
        instanceId: this._instanceId,
        catalogId: device.catalogId,
        startU: this._targetStartU,
        uHeight: this._uHeight,
        face: finalFace,
      },
      this._targetStartU,
      finalFace
    );

    if (!validation.valid) {
      if (validation.reason === 'COLLISION') {
        return { success: false, error: `Collision at U${this._targetStartU} with '${validation.conflictingInstanceId}'.` };
      }
      const endU = this._targetStartU + this._uHeight - 1;
      return { success: false, error: `Target position U${this._targetStartU}-U${endU} out of bounds for rack ${targetRack.id} (total U: ${targetRack.totalU}).` };
    }

    // 4. Precompute exact indices & updated plain objects outside Immer produce (zero unnecessary proxies)
    const devIdx = sourceRack.devices.indexOf(device);
    const updatedDevice: DeviceInstance = {
      ...device,
      rackId: this._targetRackId,
      startU: this._targetStartU,
      face: finalFace
    };

    const origCables: readonly CableRun[] = project.cables || [];
    const attachedCables: readonly CableRun[] = indexes
      ? (indexes.cablesByDeviceId.get(this._instanceId) ?? [])
      : origCables.filter(
          (c: CableRun) => c.from.deviceInstanceId === this._instanceId || c.to.deviceInstanceId === this._instanceId
        );

    const { patches: cablePatches, ids: affectedCableIds } = this._buildCablePatches(
      origCables,
      attachedCables,
      this._targetRackId,
      finalFace
    );
    this._affectedCableIds = affectedCableIds;

    context.projectStore.setState((state: any) => {
      if (sourceRackIndex === targetRackIndex) {
        if (devIdx !== -1) {
          state.racks[sourceRackIndex].devices[devIdx] = updatedDevice;
        }
      } else {
        if (devIdx !== -1) {
          state.racks[sourceRackIndex].devices.splice(devIdx, 1);
        }
        state.racks[targetRackIndex].devices.push(updatedDevice);
      }

      // Only touch the exact K attached cable slots; untouched cables keep === identity
      if (cablePatches.length > 0 && state.cables) {
        for (let i = 0; i < cablePatches.length; i++) {
          const [idx, patchedCable] = cablePatches[i]!;
          state.cables[idx] = patchedCable;
        }
      }
    });

    if (context.selectionStore?.setState) {
      context.selectionStore.setState((s: any) => {
        s.selectedType = 'device';
        s.selectedId = this._instanceId;
        s.activeRackId = this._targetRackId;
      });
    }

    this._executed = true;
    const walDeltas: WALDelta[] = [
      {
        action: 'DEVICE_MOVE',
        delta: {
          instanceId: this._instanceId,
          targetRackId: this._targetRackId,
          newStartU: this._targetStartU,
          face: finalFace
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: this._sourceRackId === this._targetRackId
        ? [this._sourceRackId]
        : [this._sourceRackId, this._targetRackId],
      affectedDeviceIds: [this._instanceId],
      affectedCableIds: this._affectedCableIds,
      walDeltas
    };
  }

  undo(context: CommandContext): CommandExecutionResult {
    if (!this._executed) return { success: false, error: 'Command not executed.' };

    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();

    const targetRackIndex = indexes
      ? (indexes.rackIndexById.get(this._targetRackId) ?? -1)
      : project.racks.findIndex((r: RackModel) => r.id === this._targetRackId);
    const sourceRackIndex = indexes
      ? (indexes.rackIndexById.get(this._sourceRackId) ?? -1)
      : project.racks.findIndex((r: RackModel) => r.id === this._sourceRackId);

    const targetRack: RackModel | undefined = targetRackIndex !== -1 ? project.racks[targetRackIndex] : undefined;
    const device = indexes
      ? indexes.deviceById.get(this._instanceId)
      : targetRack?.devices.find((d: DeviceInstance) => d.instanceId === this._instanceId);

    if (!targetRack || sourceRackIndex === -1 || !device) {
      return { success: false, error: `Cannot undo move for device '${this._instanceId}'.` };
    }

    const devIdx = targetRack.devices.indexOf(device);
    const restoredDevice: DeviceInstance = {
      ...device,
      rackId: this._sourceRackId,
      startU: this._sourceStartU,
      face: this._sourceFace
    };

    const origCables: readonly CableRun[] = project.cables || [];
    const attachedCables: readonly CableRun[] = indexes
      ? (indexes.cablesByDeviceId.get(this._instanceId) ?? [])
      : origCables.filter(
          (c: CableRun) => c.from.deviceInstanceId === this._instanceId || c.to.deviceInstanceId === this._instanceId
        );

    const { patches: cablePatches } = this._buildCablePatches(
      origCables,
      attachedCables,
      this._sourceRackId,
      this._sourceFace
    );

    context.projectStore.setState((state: any) => {
      if (targetRackIndex === sourceRackIndex) {
        if (devIdx !== -1) {
          state.racks[targetRackIndex].devices[devIdx] = restoredDevice;
        }
      } else {
        if (devIdx !== -1) {
          state.racks[targetRackIndex].devices.splice(devIdx, 1);
        }
        state.racks[sourceRackIndex].devices.push(restoredDevice);
      }

      if (cablePatches.length > 0 && state.cables) {
        for (let i = 0; i < cablePatches.length; i++) {
          const [idx, patchedCable] = cablePatches[i]!;
          state.cables[idx] = patchedCable;
        }
      }
    });

    if (context.selectionStore?.setState) {
      context.selectionStore.setState((s: any) => {
        s.selectedType = 'device';
        s.selectedId = this._instanceId;
        s.activeRackId = this._sourceRackId;
      });
    }

    this._executed = false;
    const walDeltas: WALDelta[] = [
      {
        action: 'DEVICE_MOVE',
        delta: {
          instanceId: this._instanceId,
          targetRackId: this._sourceRackId,
          newStartU: this._sourceStartU,
          face: this._sourceFace
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: this._sourceRackId === this._targetRackId
        ? [this._sourceRackId]
        : [this._sourceRackId, this._targetRackId],
      affectedDeviceIds: [this._instanceId],
      affectedCableIds: this._affectedCableIds,
      walDeltas
    };
  }

  redo(context: CommandContext): CommandExecutionResult {
    return this.execute(context);
  }

  canUndo(): boolean {
    return this._executed;
  }

  canRedo(): boolean {
    return !this._executed;
  }
}
