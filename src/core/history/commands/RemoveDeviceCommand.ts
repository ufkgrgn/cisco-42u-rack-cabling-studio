import { ICommand, CommandContext, CommandExecutionResult, WALDelta } from '../types';
import { DeviceInstance, RackModel, CableRun } from '../../types';

export class RemoveDeviceCommand implements ICommand {
  readonly id: string;
  readonly name = 'Remove Device';
  readonly timestamp: number;
  readonly description: string;

  private _instanceId: string;
  private _removedDevice!: DeviceInstance;
  private _sourceRackId!: string;
  private _detachedCables: CableRun[] = [];
  private _executed = false;

  constructor(instanceId: string) {
    this.id = `cmd-remove-dev-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    this.timestamp = Date.now();
    this._instanceId = instanceId;
    this.description = `Remove device ${instanceId}`;
  }

  execute(context: CommandContext): CommandExecutionResult {
    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();

    let sourceRackIndex = -1;
    let foundRack: RackModel | undefined;
    let device: DeviceInstance | undefined;

    if (indexes) {
      const rackId = indexes.deviceRackIdById.get(this._instanceId);
      if (rackId !== undefined) {
        sourceRackIndex = indexes.rackIndexById.get(rackId) ?? -1;
        foundRack = sourceRackIndex !== -1 ? project.racks[sourceRackIndex] : undefined;
        device = indexes.deviceById.get(this._instanceId);
      }
    } else {
      sourceRackIndex = project.racks.findIndex((r: RackModel) =>
        r.devices.some((d: DeviceInstance) => d.instanceId === this._instanceId)
      );
      foundRack = sourceRackIndex !== -1 ? project.racks[sourceRackIndex] : undefined;
      device = foundRack?.devices.find((d: DeviceInstance) => d.instanceId === this._instanceId);
    }

    if (!foundRack || !device || sourceRackIndex === -1) {
      return { success: false, error: `Device '${this._instanceId}' not found.` };
    }

    this._sourceRackId = foundRack.id;
    this._removedDevice = { ...device };

    const origCables: readonly CableRun[] = project.cables || [];
    const attachedCables: readonly CableRun[] = indexes
      ? (indexes.cablesByDeviceId.get(this._instanceId) ?? [])
      : origCables.filter(
          (c: CableRun) => c.from.deviceInstanceId === this._instanceId || c.to.deviceInstanceId === this._instanceId
        );

    // Capture attached cables for lossless undo
    this._detachedCables = attachedCables.map((c) => ({
      ...c,
      from: { ...c.from },
      to: { ...c.to }
    }));

    const devIdx = foundRack.devices.indexOf(device);
    let nextCables: CableRun[] | null = null;
    if (attachedCables.length > 0) {
      const removeSet = new Set(attachedCables);
      nextCables = origCables.filter((c) => !removeSet.has(c));
    }

    // Forward Delta: Remove device at O(1) rackIndex and filter cables only if attached cables exist
    context.projectStore.setState((state: any) => {
      if (devIdx !== -1) {
        state.racks[sourceRackIndex].devices.splice(devIdx, 1);
      }
      if (nextCables !== null) {
        state.cables = nextCables;
      }
    });

    if (context.selectionStore?.setState) {
      context.selectionStore.setState((s: any) => {
        if (s.selectedId === this._instanceId) {
          s.selectedId = null;
          s.selectedType = null;
        }
      });
    }

    this._executed = true;
    const walDeltas: WALDelta[] = [
      {
        action: 'DEVICE_REMOVE',
        delta: {
          rackId: this._sourceRackId,
          instanceId: this._instanceId
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: [this._sourceRackId],
      affectedDeviceIds: [this._instanceId],
      affectedCableIds: this._detachedCables.map((c) => c.id),
      walDeltas
    };
  }

  undo(context: CommandContext): CommandExecutionResult {
    if (!this._executed) return { success: false, error: 'Command not executed.' };

    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();
    const sourceRackIndex = indexes
      ? (indexes.rackIndexById.get(this._sourceRackId) ?? -1)
      : project.racks.findIndex((r: RackModel) => r.id === this._sourceRackId);

    const origCables: readonly CableRun[] = project.cables || [];
    const cablesToRestore: CableRun[] = [];
    for (let i = 0; i < this._detachedCables.length; i++) {
      const cable = this._detachedCables[i]!;
      const exists = indexes
        ? indexes.cableById.has(cable.id)
        : origCables.some((c: CableRun) => c.id === cable.id);
      if (!exists) {
        cablesToRestore.push({
          ...cable,
          from: { ...cable.from },
          to: { ...cable.to }
        });
      }
    }

    const restoredDevice: DeviceInstance = { ...this._removedDevice };

    // Invert Delta: Re-insert device and detached cables without scanning untouched state
    context.projectStore.setState((state: any) => {
      if (sourceRackIndex !== -1 && state.racks[sourceRackIndex]) {
        state.racks[sourceRackIndex].devices.push(restoredDevice);
      }
      if (cablesToRestore.length > 0) {
        if (!state.cables) {
          state.cables = [];
        }
        for (let i = 0; i < cablesToRestore.length; i++) {
          state.cables.push(cablesToRestore[i]);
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
        action: 'DEVICE_MOUNT',
        delta: {
          rackId: this._sourceRackId,
          device: { ...restoredDevice }
        }
      },
      ...cablesToRestore.map((cable): WALDelta => ({
        action: 'CABLE_ADD',
        delta: {
          cable: { ...cable, from: { ...cable.from }, to: { ...cable.to } }
        }
      }))
    ];
    return {
      success: true,
      affectedRackIds: [this._sourceRackId],
      affectedDeviceIds: [this._instanceId],
      affectedCableIds: this._detachedCables.map((c) => c.id),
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
