import { DeviceCatalogItem } from '../types';
import type { ProjectLookupIndexes } from '../state/projectStore';

export type WALActionType =
  | 'FLOOR_EDIT'
  | 'ENGINEERING_UPDATE'
  | 'DEVICE_MOUNT'
  | 'DEVICE_REMOVE'
  | 'DEVICE_MOVE'
  | 'CABLE_ADD'
  | 'CABLE_REMOVE'
  | 'CABLE_UPDATE'
  | 'RACK_RESIZE'
  | 'RACK_ADD'
  | 'RACK_REMOVE'
  | 'RACK_UPDATE'
  | 'METADATA_UPDATE'
  | 'ACTIVE_RACK_SET'
  | 'SNAPSHOT_SYNC'
  | 'BATCH';

export interface WALDelta {
  action: WALActionType;
  delta: Record<string, unknown>;
}

export interface CommandDeltaEvent {
  phase: 'execute' | 'undo' | 'redo' | 'commit';
  commandId: string;
  commandName: string;
  deltas: WALDelta[];
}

export type CommandDeltaListener = (event: CommandDeltaEvent) => void;

export interface CommandExecutionResult {
  success: boolean;
  error?: string;
  affectedRackIds?: string[];
  affectedDeviceIds?: string[];
  affectedCableIds?: string[];
  walDeltas?: WALDelta[];
}

export interface CommandContext {
  projectStore: {
    getState: () => any;
    setState: (fn: (state: any) => void) => void;
    getIndexes?: () => ProjectLookupIndexes;
  };
  selectionStore: {
    getState: () => any;
    setState: (fn: (state: any) => void) => void;
  };
  catalogRegistry: Map<string, DeviceCatalogItem>;
}

export interface ICommand {
  readonly id: string;
  readonly name: string;
  readonly timestamp: number;
  readonly description?: string;

  /**
   * Executes the command forward, applying the delta to project state.
   */
  execute(context: CommandContext): CommandExecutionResult;

  /**
   * Reverses the command, restoring the exact previous state.
   */
  undo(context: CommandContext): CommandExecutionResult;

  /**
   * Reapplies the command forward after an undo.
   */
  redo(context: CommandContext): CommandExecutionResult;

  /**
   * Pre-condition guards checking whether the command can safely execute/undo.
   */
  canUndo(context: CommandContext): boolean;
  canRedo(context: CommandContext): boolean;

  /**
   * Optional command coalescing (e.g. merging continuous arrow-key nudges within 500ms).
   */
  mergeWith?(nextCommand: ICommand): boolean;
}
