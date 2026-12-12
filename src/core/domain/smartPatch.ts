import type { CableRun, DeviceCatalogItem, DeviceInstance, PortDefinition } from '../types';
import type { ProjectLookupIndexes } from '../state/projectStore';
import { getPortMediaFamily, validatePortConnection } from './networkRules';

export const stockLengths=[.5,1,1.5,2,3,5,7.5,10,15,20,25,30,50,75,100] as const;
export function stockLength(meters:number) {
  if (!Number.isFinite(meters) || meters<=0) return;
  return stockLengths.find(length=>length+1e-5>=meters);
}

export interface PatchRequest {
  source:string;
  target:string;
  sourceStart:number;
  targetStart:number;
  count:number;
  reverse:boolean;
  color:string;
  media:'copper'|'fiber'|'dac';
}
export interface PatchRow {from:string;to:string;issue?:string;cable?:CableRun}

export function patchPorts(item:DeviceCatalogItem|undefined,media:PatchRequest['media']) {
  // Follow interface numbering even if the catalog stores the top row first.
  const number=(p:PortDefinition)=>Number(p.name.match(/\d+$/)?.[0] ?? Infinity);
  return (item?.ports ?? []).filter(p=>{
    const family=getPortMediaFamily(p.type);
    if (media==='copper') return p.type==='rj45';
    return family==='optical-cage' || (media==='dac' ? family==='dac' : family==='fiber-patch');
  }).sort((a,b)=>number(a)-number(b));
}

export function planPatch(request:PatchRequest,index:ProjectLookupIndexes,catalog:ReadonlyMap<string,DeviceCatalogItem>):PatchRow[] {
  const {source,target,sourceStart,targetStart,count,reverse,color,media}=request;
  const a=index.deviceById.get(source),b=index.deviceById.get(target);
  if (!a || !b || source===target || ![sourceStart,targetStart,count].every(Number.isInteger) ||
      sourceStart<0 || targetStart<0 || count<1 || count>96 || !/^#[0-9a-f]{6}$/i.test(color)) return [];
  const sourceItem=catalog.get(a.catalogId),targetItem=catalog.get(b.catalogId);
  const inputs=patchPorts(sourceItem,media),outputs=patchPorts(targetItem,media);
  const existing=[...new Set([...(index.cablesByDeviceId.get(source)??[]),...(index.cablesByDeviceId.get(target)??[])])];
  const endpoint=(device:DeviceInstance,port:PortDefinition)=>({
    transceiverConnector:media==='dac' ? 'dac' as const : undefined,
    device,port,catalogItem:catalog.get(device.catalogId),
    endpoint:{rackId:device.rackId,deviceInstanceId:device.instanceId,portId:port.id,face:device.face}
  });
  const rows:PatchRow[]=[];
  let serial=1;
  for (let i=0;i<count;i++) {
    const left=inputs[sourceStart+i],right=outputs[targetStart+(reverse?-i:i)];
    const row:PatchRow={from:left?.name??'—',to:right?.name??'—'};
    rows.push(row);
    if (!left || !right) {row.issue='Out of range';continue;}
    const from=endpoint(a,left),to=endpoint(b,right);
    const result=validatePortConnection({from,to,existingCables:existing,cableCategory:media},{strictMode:true});
    if (!result.valid || result.recommendedCategory!==media) {
      const error=result.errors[0];
      row.issue=error?.code==='PORT_ALREADY_OCCUPIED' ? 'Occupied' : error?.message ?? 'Incompatible media';
      continue;
    }
    let id:string;
    do { id='CBL-'+String(serial++).padStart(3,'0'); } while(index.cableById.has(id));
    row.cable={id,from:from.endpoint,to:to.endpoint,color,category:media,routingStyle:'structured'};
    existing.push(row.cable);
  }
  return rows;
}
