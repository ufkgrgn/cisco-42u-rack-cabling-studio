import { ICommand, CommandContext, CommandExecutionResult, WALDelta } from '../types';
import { CableRun } from '../../types';

export class RemoveCableCommand implements ICommand {
  readonly id: string;
  readonly name = 'Remove Cable';
  readonly timestamp: number;
  readonly description: string;

  private _cableId: string;
  private _removedCable!: CableRun;
  private _executed = false;

  constructor(cableId: string) {
    this.id = `cmd-rem-cable-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    this.timestamp = Date.now();
    this._cableId = cableId;
    this.description = `Remove cable ${cableId}`;
  }

  execute(context: CommandContext): CommandExecutionResult {
    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();
    const origCables: readonly CableRun[] = project.cables || [];

    const cable = indexes
      ? indexes.cableById.get(this._cableId)
      : origCables.find((c: CableRun) => c.id === this._cableId);
    if (!cable) return { success: false, error: `Cable '${this._cableId}' not found.` };

    this._removedCable = {
      ...cable,
      from: { ...cable.from },
      to: { ...cable.to }
    };

    const cableIdx = origCables.indexOf(cable);

    // Forward Delta: Remove cable without allocating Immer proxies for untouched cables
    if (cableIdx === origCables.length - 1) {
      context.projectStore.setState((state: any) => {
        state.cables.pop();
      });
    } else if (cableIdx !== -1) {
      const nextCables = origCables.slice();
      nextCables.splice(cableIdx, 1);
      context.projectStore.setState((state: any) => {
        state.cables = nextCables;
      });
    }

    if (context.selectionStore?.setState) {
      context.selectionStore.setState((s: any) => {
        if (s.selectedId === this._cableId) {
          s.selectedId = null;
          s.selectedType = null;
        }
      });
    }

    this._executed = true;
    const walDeltas: WALDelta[] = [
      {
        action: 'CABLE_REMOVE',
        delta: {
          cableId: this._cableId
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: [this._removedCable.from.rackId, this._removedCable.to.rackId],
      affectedCableIds: [this._cableId],
      walDeltas
    };
  }

  undo(context: CommandContext): CommandExecutionResult {
    if (!this._executed) return { success: false, error: 'Command not executed.' };

    const cableCopy: CableRun = {
      ...this._removedCable,
      from: { ...this._removedCable.from },
      to: { ...this._removedCable.to }
    };

    // Invert Delta: Re-insert cable
    context.projectStore.setState((state: any) => {
      if (!state.cables) state.cables = [];
      state.cables.push(cableCopy);
    });

    if (context.selectionStore?.setState) {
      context.selectionStore.setState((s: any) => {
        s.selectedType = 'cable';
        s.selectedId = this._cableId;
      });
    }

    this._executed = false;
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
      affectedRackIds: [this._removedCable.from.rackId, this._removedCable.to.rackId],
      affectedCableIds: [this._cableId],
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
