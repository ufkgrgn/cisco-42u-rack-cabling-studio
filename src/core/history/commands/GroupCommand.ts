import { produce } from 'immer';
import { MacroCommand } from '../MacroCommand';
import type { CommandContext } from '../types';
import type { ProjectV3 } from '../../persistence/schemas';
import { getProjectIndexes } from '../../state/projectStore';
import { MoveDeviceCommand } from './MoveDeviceCommand';
import { RemoveDeviceCommand } from './RemoveDeviceCommand';
import { RemoveCableCommand } from './RemoveCableCommand';

type Action = 'move' | 'paste' | 'up' | 'down' | 'remove' | 'disconnect';

// Run existing placement checks and WAL generation against private immutable
// revisions. Publish only the completed group, including on undo and redo.
export class GroupCommand extends MacroCommand {
  constructor(private action:Action, private ids:readonly string[]) {
    super('Group edit', ({move:'Move',paste:'Paste',up:'Raise',down:'Lower',remove:'Remove',disconnect:'Disconnect'})[action]
      + ' ' + ids.length + (action==='disconnect' ? ' cables' : ' devices'));
  }

  override execute(context:CommandContext) {
    if (!this.length && (this.action==='move'||this.action==='paste')) return {success:false,error:'Empty selection'};
    if (!this.length) {
      const index = getProjectIndexes(context.projectStore.getState());
      const delta = this.action==='up' ? 1 : -1;
      const ids = [...new Set(this.ids)];
      if (this.action==='up' || this.action==='down') {
        if (ids.some(id=>!index.deviceById.has(id))) return {success:false,error:'Selection changed'};
        // Move the leading edge first so adjacent units can move together.
        ids.sort((a,b)=>delta*(index.deviceById.get(b)!.startU-index.deviceById.get(a)!.startU));
      }
      for (const id of ids) {
        if (this.action==='disconnect') this.add(new RemoveCableCommand(id));
        else if (this.action==='remove') this.add(new RemoveDeviceCommand(id));
        else {
          const device = index.deviceById.get(id)!;
          this.add(new MoveDeviceCommand({instanceId:id,targetRackId:device.rackId,
            targetFace:device.face,targetStartU:device.startU+delta}));
        }
      }
    }
    return this.applyGroup(context,false);
  }

  override undo(context:CommandContext) { return this.applyGroup(context,true); }
  override redo(context:CommandContext) { return this.execute(context); }

  private applyGroup(context:CommandContext, reverse:boolean) {
    let project: ProjectV3 = context.projectStore.getState();
    const local:CommandContext = {
      catalogRegistry:context.catalogRegistry,
      projectStore:{
        getState:()=>project,
        getIndexes:()=>getProjectIndexes(project),
        setState:update=>{project=produce(project,draft=>{update(draft);});}
      },
      selectionStore:{getState:context.selectionStore.getState,setState:()=>{}}
    };
    const result = reverse ? super.undo(local) : super.execute(local);
    if (result.success) {
      context.projectStore.setState((draft:ProjectV3)=>{
        draft.racks=project.racks;
        draft.cables=project.cables;
      });
      if (this.action==='disconnect' || this.action==='remove') context.selectionStore.setState(s=>{
        s.selectedId=null;
        s.selectedType=null;
      });
    }
    return result;
  }
}
