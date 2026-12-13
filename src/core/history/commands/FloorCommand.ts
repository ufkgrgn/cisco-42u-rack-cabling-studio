import {applyFloorEdit,conflict,dimensions,footprints,rooms,type FloorEdit,type Pose,type Room} from '../../domain/floorPlan';
import type {CommandContext,ICommand,CommandExecutionResult} from '../types';
import type {ProjectV3} from '../../persistence/schemas';

type Input={rackId:string;room:string;pose:Pose}|{room:Room;add?:boolean;parent?:string};
export class FloorCommand implements ICommand{
  readonly name='Edit floor plan';
  readonly timestamp=Date.now();
  readonly id='plan-'+this.timestamp+'-'+Math.random().toString(36).slice(2);
  private before?:FloorEdit;
  private applied=false;
  constructor(private input:Input){}
  canUndo(){return this.applied;}
  canRedo(){return !this.applied;}
  redo(ctx:CommandContext){return this.execute(ctx);}
  undo(ctx:CommandContext):CommandExecutionResult{
    if(!this.before||!this.applied)return {success:false,error:'No floor edit'};
    return this.commit(ctx,this.before,false);
  }
  private commit(ctx:CommandContext,delta:FloorEdit,forward:boolean):CommandExecutionResult{
    ctx.projectStore.setState((draft:ProjectV3)=>applyFloorEdit(draft,delta));
    this.applied=forward;
    return {success:true,walDeltas:[{action:'FLOOR_EDIT',delta:{...delta}}]};
  }
  execute(ctx:CommandContext):CommandExecutionResult{
    const project:ProjectV3=ctx.projectStore.getState();
    const next=this.input;
    if('rackId' in next){
      const rack=project.racks.find(r=>r.id===next.rackId);
      const room=rooms(project).find(r=>r.id===next.room);
      const {x,y,turn}=next.pose;
      if(!rack||!room||![x,y,turn].every(Number.isSafeInteger)||turn<0||turn>3)return {success:false,error:'Invalid rack or coordinates'};
      const error=conflict({x,y,turn,rack,automatic:false,...dimensions(rack,turn)},footprints(project,room),room);
      if(error)return {success:false,error};
      this.before={rackId:rack.id,location:rack.locationId,plan:rack.extensions?.studioFloor};
      return this.commit(ctx,{rackId:rack.id,location:room.id||null,plan:{x,y,turn}},true);
    }
    const {id,name,width,height}=next.room;
    if(![width,height].every(n=>Number.isSafeInteger(n)&&n>=1000&&n<=1000000))return {success:false,error:'Room size must be 1–1000 m'};
    const location=project.locations?.find(l=>l.id===id);
    if(next.add){
      if(location||!id||!name.trim()||name.length>100||next.parent&&!project.locations?.some(l=>l.id===next.parent&&l.kind==='floor'))return {success:false,error:'Invalid room'};
      this.before={remove:id};
      return this.commit(ctx,{add:{id,kind:'room',name,parentId:next.parent||null,studioFloor:{width,height}}},true);
    }
    if(id&&!location)return {success:false,error:'Room missing'};
    const outside=footprints(project,next.room).some(b=>b.x+b.w>width||b.y+b.h>height);
    if(outside)return {success:false,error:'Move cabinets inside the proposed bounds first'};
    this.before={roomId:id,plan:id?location?.studioFloor:project.extensions?.studioFloor};
    return this.commit(ctx,{roomId:id,plan:{width,height}},true);
  }
}
