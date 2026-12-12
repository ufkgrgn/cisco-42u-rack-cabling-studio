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
export interface CableEditEntry { readonly cableId: string; readonly changes: CableChanges; }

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

export class BulkEditCablesCommand extends CableChange {
  private before = new Map<string, CableChanges>();
  constructor(private edits: readonly CableEditEntry[], readonly name = 'Edit cables') {super();}

  execute(ctx:CommandContext):CommandExecutionResult {
    if (!this.edits.length) return {success:false,error:'No cable edits'};
    const cables:readonly CableRun[]=ctx.projectStore.getState().cables;
    const indexById=new Map(cables.map((c,i)=>[c.id,i]));
    const updates:Array<{at:number;next:CableRun}>=[];
    const nextBefore=new Map<string,CableChanges>();
    for (const {cableId,changes} of this.edits) {
      const at=indexById.get(cableId);
      const current=at!==undefined ? cables[at] : undefined;
      if (!current || at===undefined || nextBefore.has(cableId)) {
        return {success:false,error:'Cable selection changed or contains duplicate IDs'};
      }
      const keys=Object.keys(changes) as (keyof CableChanges)[];
      if (!keys.length) continue;
      nextBefore.set(cableId,Object.fromEntries(keys.map(key=>[key,current[key]])));
      const next={...current,...changes};
      for (const key of keys) if (next[key]===undefined) delete next[key];
      updates.push({at,next});
    }
    if (!updates.length) return {success:false,error:'Cables unavailable'};
    this.before=nextBefore;
    ctx.projectStore.setState(draft=>{
      for (const {at,next} of updates) draft.cables[at]=next;
    });
    this.applied=true;
    return {
      success:true,
      affectedCableIds:updates.map(u=>u.next.id),
      walDeltas:updates.map(u=>({action:'CABLE_UPDATE',delta:{cable:u.next}})),
    };
  }

  undo(ctx:CommandContext):CommandExecutionResult {
    if (!this.applied || !this.before.size) return {success:false,error:'Edits are not applied'};
    const cables:readonly CableRun[]=ctx.projectStore.getState().cables;
    const indexById=new Map(cables.map((c,i)=>[c.id,i]));
    const restored:Array<{at:number;next:CableRun}>=[];
    for (const [cableId,prev] of this.before) {
      const at=indexById.get(cableId);
      const current=at!==undefined ? cables[at] : undefined;
      if (!current || at===undefined) return {success:false,error:'Cable selection changed'};
      const keys=Object.keys(prev) as (keyof CableChanges)[];
      const next={...current,...prev};
      for (const key of keys) if (next[key]===undefined) delete next[key];
      restored.push({at,next});
    }
    if (!restored.length) return {success:false,error:'Cables unavailable'};
    ctx.projectStore.setState(draft=>{
      for (const {at,next} of restored) draft.cables[at]=next;
    });
    this.applied=false;
    return {
      success:true,
      affectedCableIds:restored.map(u=>u.next.id),
      walDeltas:restored.map(u=>({action:'CABLE_UPDATE',delta:{cable:u.next}})),
    };
  }
}
