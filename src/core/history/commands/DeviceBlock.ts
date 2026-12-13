import {cableNumbering} from '../../domain/cableLabels';
import type { DeviceInstance, CableRun, CableEndpoint } from '../../types';
import type { ProjectV3 } from '../../persistence/schemas';
import { getProjectIndexes } from '../../state/projectStore';
import { GroupCommand } from './GroupCommand';
import { PlaceDeviceCommand } from './PlaceDeviceCommand';
import { MoveDeviceCommand } from './MoveDeviceCommand';
import { AddCableCommand } from './AddCableCommand';

// Keep immutable source references. Offsets are relative to the grabbed unit.
export function deviceBlock(project:ProjectV3, ids:readonly string[], anchor:string, copy:boolean) {
  const index=getProjectIndexes(project);
  const keys=new Set([anchor,...ids]);
  const devices:DeviceInstance[]=[];
  const cables=new Map<string,CableRun>();
  for(const id of keys){
    const d=index.deviceById.get(id);
    if(!d) return;
    devices.push(d);
    if(copy) for(const cable of index.cablesByDeviceId.get(id)??[]){
      if(keys.has(cable.from.deviceInstanceId)&&keys.has(cable.to.deviceInstanceId)) cables.set(cable.id,cable);
    }
  }
  const first=devices[0]!;
  const column=index.rackIndexById.get(first.rackId)!;
  return {copy,keys,cables,first,entries:devices.map(device=>({
    device,du:device.startU-first.startU,dx:index.rackIndexById.get(device.rackId)!-column
  }))};
}
export type DeviceBlock=NonNullable<ReturnType<typeof deviceBlock>>;

export function blockCommand(block:DeviceBlock,project:ProjectV3,rackId:string,u:number) {
  const {copy,entries,first}=block;
  const index=getProjectIndexes(project);
  const column=index.rackIndexById.get(rackId);
  if(column===undefined)return;
  const dx=copy?0:column-index.rackIndexById.get(first.rackId)!;
  const du=u-first.startU;
  if(!copy && !dx && !du)return;
  const cmd=new GroupCommand(copy?'paste':'move',[...block.keys]);
  const targets=new Map<string,DeviceInstance>();
  // Vacate the leading edge first for both vertical and horizontal translations.
  for(const entry of [...entries].sort((a,b)=>dx ? dx*(b.dx-a.dx) : du*(b.du-a.du))){
    const d=entry.device;
    const rack=project.racks[column+entry.dx];
    if(!rack)return;
    if(copy){
      const mount=new PlaceDeviceCommand({catalogId:d.catalogId,rackId:rack.id,startU:u+entry.du,
        face:d.face,customLabel:d.customLabel && d.customLabel.slice(0,95)+' copy'});
      mount.deviceInstance.uHeight=d.uHeight;
      if(d.powerWatts!==undefined)mount.deviceInstance.powerWatts=d.powerWatts;
      const source=d as import('../../persistence/schemas').DeviceInstance;
      const replica=mount.deviceInstance as import('../../persistence/schemas').DeviceInstance;
      if(source.portsConfig)replica.portsConfig=source.portsConfig;
      const hardware=source.extensions?.studioChassis;
      if(hardware && typeof hardware==='object')replica.extensions={studioChassis:{...hardware,stack:'',peers:[]}};
      targets.set(d.instanceId,mount.deviceInstance);
      cmd.add(mount);
    }else{
      if(index.deviceById.get(d.instanceId)!==d)return;
      targets.set(d.instanceId,d);
      cmd.add(new MoveDeviceCommand({instanceId:d.instanceId,targetRackId:rack.id,targetStartU:u+entry.du,targetFace:d.face}));
    }
  }
  const endpoint=(ep:CableEndpoint)=>{
    const target=targets.get(ep.deviceInstanceId)!;
    return {...ep,deviceInstanceId:target.instanceId,rackId:target.rackId};
  };
  const nextId=cableNumbering(index.cableById);
  if(copy)for(const c of block.cables.values()){
    cmd.add(new AddCableCommand({id:nextId(),from:endpoint(c.from),to:endpoint(c.to),
      ...(c.extensions?{extensions:Object.fromEntries(Object.entries(c.extensions).filter(([k])=>
        ['diameterMm','minBend','maxReach','studioBundle','plugMm','bootMm','massPerM','pullLimitN','serviceMm','tolerancePct'].includes(k)))}:{}),
      lengthMeters:c.lengthMeters,color:c.color,category:c.category,routingStyle:c.routingStyle,ductSide:c.ductSide}));
  }
  return {cmd,ids:entries.map(e=>targets.get(e.device.instanceId)!.instanceId)};
}
