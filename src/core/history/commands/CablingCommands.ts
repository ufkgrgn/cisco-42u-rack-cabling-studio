import { getProjectIndexes } from '../../state/projectStore';
import { planPatch, type PatchRequest } from '../../domain/smartPatch';
import type { CableRun } from '../../types';
import type { CommandContext,CommandExecutionResult,ICommand } from '../types';

abstract class CableChange implements ICommand {
  abstract readonly name:string;
  readonly timestamp=Date.now();
  readonly id='cable-edit-'+this.timestamp+'-'+Math.random().toString(36).slice(2);
  protected applied=false;
  abstract execute(ctx:CommandContext):CommandExecutionResult;
  abstract undo(ctx:CommandContext):CommandExecutionResult;
  redo(ctx:CommandContext) {return this.execute(ctx);}
  canUndo() {return this.applied;}
  canRedo() {return !this.applied;}
}

export class SmartPatchCommand extends CableChange {
  readonly name='Smart Patch';
  constructor(private request:PatchRequest,private expected:readonly CableRun[]) {super();}

  execute(ctx:CommandContext):CommandExecutionResult {
    const project=ctx.projectStore.getState();
    const index=ctx.projectStore.getIndexes?.() ?? getProjectIndexes(project);
    const batch=planPatch(this.request,index,ctx.catalogRegistry).flatMap(r=>r.cable?[r.cable]:[]);
    if (!batch.length || JSON.stringify(batch)!==JSON.stringify(this.expected))
      return {success:false,error:'Mapping changed. Review the preview again.'};
    ctx.projectStore.setState(draft=>{draft.cables.push(...batch);});
    this.applied=true;
    return {success:true,affectedCableIds:batch.map(c=>c.id),
      walDeltas:batch.map(cable=>({action:'CABLE_ADD',delta:{cable}}))};
  }

  undo(ctx:CommandContext):CommandExecutionResult {
    if (!this.applied) return {success:false,error:'Patch is not applied'};
    const ids=new Set(this.expected.map(c=>c.id));
    const original:readonly CableRun[]=ctx.projectStore.getState().cables;
    const kept=original.filter(c=>!ids.has(c.id));
    if (original.length-kept.length!==ids.size) return {success:false,error:'Patch cables changed'};
    ctx.projectStore.setState(draft=>{draft.cables=kept;});
    ctx.selectionStore.setState(s=>{
      if (s.selectedType==='cable' && ids.has(s.selectedId)) {
        s.selectedType=null;
        s.selectedId=null;
      }
    });
    this.applied=false;
    return {success:true,affectedCableIds:[...ids],
      walDeltas:[...ids].map(cableId=>({action:'CABLE_REMOVE',delta:{cableId}}))};
  }
}

export type CableChanges=Partial<Pick<CableRun,'color'|'routingStyle'|'ductSide'|'purchaseLengthMeters'|'extensions'>>;
export class EditCableCommand extends CableChange {
  readonly name='Edit cable';
  private before?:CableChanges;
  constructor(private cableId:string,private changes:CableChanges) {super();}
  execute(ctx:CommandContext) {return this.write(ctx,false);}
  undo(ctx:CommandContext) {return this.write(ctx,true);}
  private write(ctx:CommandContext,reverse:boolean):CommandExecutionResult {
    const cables:readonly CableRun[]=ctx.projectStore.getState().cables;
    const at=cables.findIndex(c=>c.id===this.cableId);
    const current=cables[at];
    if (!current || (reverse && !this.before)) return {success:false,error:'Cable unavailable'};
    const keys=Object.keys(this.changes) as (keyof CableChanges)[];
    if (!reverse) this.before=Object.fromEntries(keys.map(key=>[key,current[key]]));
    const next={...current,...(reverse?this.before:this.changes)};
    for (const key of keys) if (next[key]===undefined) delete next[key];
    ctx.projectStore.setState(draft=>{draft.cables[at]=next;});
    this.applied=!reverse;
    return {success:true,affectedCableIds:[this.cableId],walDeltas:[{action:'CABLE_UPDATE',delta:{cable:next}}]};
  }
}
