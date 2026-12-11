import { ICommand, CommandContext, CommandExecutionResult, WALDelta } from '../types';
import { RackModel } from '../../types';
import { canResizeRack } from '../../placement';

export class ResizeRackCommand implements ICommand {
  readonly id: string;
  readonly name = 'Resize Rack';
  readonly timestamp: number;
  readonly description: string;

  private _rackId: string;
  private _newTotalU: number;
  private _oldTotalU!: number;
  private _executed = false;

  constructor(rackId: string, newTotalU: number) {
    this.id = `cmd-resize-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    this.timestamp = Date.now();
    this._rackId = rackId;
    this._newTotalU = newTotalU;
    this.description = `Resize rack ${rackId} to ${newTotalU}U`;
  }

  execute(context: CommandContext): CommandExecutionResult {
    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();

    const rackIndex = indexes
      ? (indexes.rackIndexById.get(this._rackId) ?? -1)
      : project.racks.findIndex((r: RackModel) => r.id === this._rackId);
    const rack: RackModel | undefined = rackIndex !== -1 ? project.racks[rackIndex] : undefined;
    if (!rack) return { success: false, error: `Rack '${this._rackId}' not found.` };

    // Delegate validation to centralized placement domain
    const resizeCheck = canResizeRack(rack, this._newTotalU);
    if (!resizeCheck.allowed) {
      return {
        success: false,
        error: resizeCheck.message || resizeCheck.reason || `Cannot resize rack to ${this._newTotalU}U.`
      };
    }

    this._oldTotalU = rack.totalU;

    // Forward Delta: Update totalU directly at O(1) rackIndex (structural sharing preserves all other racks)
    context.projectStore.setState((state: any) => {
      const targetRack = state.racks[rackIndex];
      if (targetRack && targetRack.id === this._rackId) {
        targetRack.totalU = this._newTotalU;
      }
    });

    this._executed = true;
    const walDeltas: WALDelta[] = [
      {
        action: 'RACK_RESIZE',
        delta: {
          rackId: this._rackId,
          newTotalU: this._newTotalU
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: [this._rackId],
      walDeltas
    };
  }

  undo(context: CommandContext): CommandExecutionResult {
    if (!this._executed) return { success: false, error: 'Command not executed.' };

    const project = context.projectStore.getState();
    const indexes = context.projectStore.getIndexes?.();
    const rackIndex = indexes
      ? (indexes.rackIndexById.get(this._rackId) ?? -1)
      : project.racks.findIndex((r: RackModel) => r.id === this._rackId);

    // Invert Delta: Restore old totalU at O(1) rackIndex
    if (rackIndex !== -1) {
      context.projectStore.setState((state: any) => {
        const targetRack = state.racks[rackIndex];
        if (targetRack && targetRack.id === this._rackId) {
          targetRack.totalU = this._oldTotalU;
        }
      });
    }

    this._executed = false;
    const walDeltas: WALDelta[] = [
      {
        action: 'RACK_RESIZE',
        delta: {
          rackId: this._rackId,
          newTotalU: this._oldTotalU
        }
      }
    ];
    return {
      success: true,
      affectedRackIds: [this._rackId],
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
