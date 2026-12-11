import { ICommand, CommandContext, CommandExecutionResult, WALDelta } from '../types';
import { CableRun, RackModel, DeviceInstance } from '../../types';

export class AddCableCommand implements ICommand {
  readonly id: string;
  readonly name = 'Add Cable';
  readonly timestamp: number;
  readonly description: string;

  private _cable: CableRun;
  private _executed = false;

  constructor(cable: CableRun) {
    this.id = `cmd-add-cable-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    this.timestamp = Date.now();
    this._cable = {
      ...cable,
      from: { ...cable.from },
      to: { ...cable.to }
    };
    this.description = `Add ${cable.category} cable ${cable.id} from ${cable.from.deviceInstanceId}:${cable.from.portId} to ${cable.to.deviceInstanceId}:${cable.to.portId}`;
  }

  get cable(): CableRun {
    return this._cable;
  }

  execute(context: CommandContext): CommandExecutionResult {
    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();

    // 0. Validate not connecting a port to itself
    if (
      this._cable.from.rackId === this._cable.to.rackId &&
      this._cable.from.deviceInstanceId === this._cable.to.deviceInstanceId &&
      this._cable.from.portId === this._cable.to.portId
    ) {
      return { success: false, error: 'A cable cannot connect a port to itself.' };
    }

    // 1. Validate endpoints exist in O(1) via derived index
    const fromId = this._cable.from.deviceInstanceId;
    const toId = this._cable.to.deviceInstanceId;

    const fromDev = indexes
      ? indexes.deviceById.get(fromId)
      : project.racks.flatMap((r: RackModel) => r.devices).find((d: DeviceInstance) => d.instanceId === fromId);
    const toDev = indexes
      ? indexes.deviceById.get(toId)
      : project.racks.flatMap((r: RackModel) => r.devices).find((d: DeviceInstance) => d.instanceId === toId);

    if (!fromDev || !toDev) {
      return { success: false, error: 'One or both endpoint devices do not exist.' };
    }

    // 2. Validate port vacancy in O(degree) via cablesByDeviceId index (fallback to linear scan)
    let isOccupied = false;
    if (indexes) {
      const fromCables = indexes.cablesByDeviceId.get(fromId);
      if (fromCables) {
        for (let i = 0; i < fromCables.length; i++) {
          const c = fromCables[i]!;
          if (
            (c.from.deviceInstanceId === fromId && c.from.portId === this._cable.from.portId) ||
            (c.to.deviceInstanceId === fromId && c.to.portId === this._cable.from.portId)
          ) {
            isOccupied = true;
            break;
          }
        }
      }
      if (!isOccupied) {
        const toCables = indexes.cablesByDeviceId.get(toId);
        if (toCables) {
          for (let i = 0; i < toCables.length; i++) {
            const c = toCables[i]!;
            if (
              (c.from.deviceInstanceId === toId && c.from.portId === this._cable.to.portId) ||
              (c.to.deviceInstanceId === toId && c.to.portId === this._cable.to.portId)
            ) {
              isOccupied = true;
              break;
            }
          }
        }
      }
    } else {
      isOccupied = (project.cables || []).some((c: CableRun) =>
        (c.from.deviceInstanceId === fromId && c.from.portId === this._cable.from.portId) ||
        (c.to.deviceInstanceId === fromId && c.to.portId === this._cable.from.portId) ||
        (c.from.deviceInstanceId === toId && c.from.portId === this._cable.to.portId) ||
        (c.to.deviceInstanceId === toId && c.to.portId === this._cable.to.portId)
      );
    }

    if (isOccupied) {
      return { success: false, error: 'One or both ports already have an attached cable.' };
    }

    const cableCopy: CableRun = {
      ...this._cable,
      from: { ...this._cable.from },
      to: { ...this._cable.to }
    };

    // Forward Delta: Append cable (leaves racks untouched)
    context.projectStore.setState((state: any) => {
      if (!state.cables) state.cables = [];
      state.cables.push(cableCopy);
    });

    if (context.selectionStore?.setState) {
      context.selectionStore.setState((s: any) => {
        s.selectedType = 'cable';
        s.selectedId = this._cable.id;
        s.pendingConnection = null;
      });
    }

    this._executed = true;
    const walDeltas: WALDelta[] = [
      {
        action: 'CABLE_ADD',
        delta: {
          cable: { ...cableCopy, from: { ...cableCopy.from }, to: { ...cableCopy.to } }
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: [this._cable.from.rackId, this._cable.to.rackId],
      affectedCableIds: [this._cable.id],
      walDeltas
    };
  }

  undo(context: CommandContext): CommandExecutionResult {
    if (!this._executed) return { success: false, error: 'Command not executed.' };

    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();
    const origCables: readonly CableRun[] = project.cables || [];

    const cableRef = indexes?.cableById.get(this._cable.id);
    const cableIdx = cableRef
      ? origCables.indexOf(cableRef)
      : origCables.findIndex((c: CableRun) => c.id === this._cable.id);

    // Invert Delta: Remove cable without creating Immer proxies for untouched cables
    if (cableIdx !== -1) {
      if (cableIdx === origCables.length - 1) {
        context.projectStore.setState((state: any) => {
          state.cables.pop();
        });
      } else {
        const nextCables = origCables.slice();
        nextCables.splice(cableIdx, 1);
        context.projectStore.setState((state: any) => {
          state.cables = nextCables;
        });
      }
    }

    if (context.selectionStore?.setState) {
      context.selectionStore.setState((s: any) => {
        if (s.selectedId === this._cable.id) {
          s.selectedId = null;
          s.selectedType = null;
        }
      });
    }

    this._executed = false;
    const walDeltas: WALDelta[] = [
      {
        action: 'CABLE_REMOVE',
        delta: {
          cableId: this._cable.id
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: [this._cable.from.rackId, this._cable.to.rackId],
      affectedCableIds: [this._cable.id],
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
