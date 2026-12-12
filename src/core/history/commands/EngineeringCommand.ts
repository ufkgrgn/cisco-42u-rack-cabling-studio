import type {ProjectV3,DeviceInstance} from '../../persistence/schemas';
import type {CommandContext,CommandExecutionResult,ICommand} from '../types';

type Config=Pick<DeviceInstance,'extensions'|'portsConfig'>;
export class EngineeringCommand implements ICommand {
  readonly timestamp=Date.now();
  readonly id='engineering-'+this.timestamp+'-'+Math.random().toString(36).slice(2);
  readonly name='Update engineering data';
  private before?:Config;
  private applied=false;
  constructor(private rackId:string,private deviceId:string|null,private next:Config) {}
  canUndo(){return this.applied;}
  canRedo(){return !this.applied;}
  execute(ctx:CommandContext){return this.write(ctx,false);}
  redo(ctx:CommandContext){return this.execute(ctx);}
  undo(ctx:CommandContext){return this.write(ctx,true);}
  private write(ctx:CommandContext,undo:boolean):CommandExecutionResult {
    const {rackId,deviceId}=this;
    const project:ProjectV3=ctx.projectStore.getState();
    const rack=project.racks.find(r=>r.id===rackId);
    const device=rack?.devices.find(d=>d.instanceId===deviceId);
    if(!rack || (deviceId && !device) || undo!==this.applied)return {success:false,error:'Engineering target unavailable'};
    if(!undo)this.before={extensions:(device??rack).extensions,portsConfig:device?.portsConfig};
    const config=undo?this.before!:this.next;
    ctx.projectStore.setState((draft:ProjectV3)=>{
      const target=draft.racks.find(r=>r.id===rackId)!;
      const d=target.devices.find(t=>t.instanceId===deviceId);
      if(d) {
        if(config.portsConfig)d.portsConfig=config.portsConfig;
        else delete d.portsConfig;
      }
      const node=d??target;
      if(config.extensions)node.extensions=config.extensions;
      else delete node.extensions;
    });
    this.applied=!undo;
    return {success:true,affectedRackIds:[rackId],affectedDeviceIds:deviceId?[deviceId]:[],
      walDeltas:[{action:'ENGINEERING_UPDATE',delta:{rackId,deviceId,config}}]};
  }
}
