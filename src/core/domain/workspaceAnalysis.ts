import type {CableRun,DeviceCatalogItem} from '../types';
import type {DeviceInstance,RackModel} from '../persistence/schemas';

export function numeric(v:unknown,allowZero=false) {
  const n=typeof v==='string' && v.trim()?Number(v):v;
  return typeof n==='number' && Number.isFinite(n) && (allowZero?n>=0:n>0)?n:undefined;
}
export const vlanColor=(id:number)=>[0x36d2ff,0xfdab45,0x39db94,0xb58cff,0xff6c91,0xe0de54,0x769eff][id%7]!;
export function portInfo(d:DeviceInstance,id:string) {
  const cfg=d.portsConfig?.[id];
  const vlan=numeric(cfg?.vlan);
  return {vlan:vlan && vlan<=4094 && Number.isInteger(vlan)?vlan:undefined,
    watts:cfg?.poeState==='off'?0:numeric(cfg?.poeWatts,true)};
}
export function poeLoad(d:DeviceInstance,item?:DeviceCatalogItem) {
  const budget=numeric(d.extensions?.poeBudgetWatts)??numeric(item?.power?.poeBudgetWatts);
  let used=0,known=0;
  for(const id of Object.keys(d.portsConfig??{})) {
    const watts=portInfo(d,id).watts;
    if(watts!==undefined){used+=watts;known++;}
  }
  return {used,known,budget,ratio:budget && known?used/budget:undefined};
}

export function weightCenter(rack:RackModel,catalog:ReadonlyMap<string,DeviceCatalogItem>) {
  let mass=0,moment=0,missing=0;
  for(const d of rack.devices) {
    const kg=numeric(d.extensions?.weightKg)??numeric(catalog.get(d.catalogId)?.weightKg);
    if(!kg){missing++;continue;}
    mass+=kg;
    // Height from the mounting datum. A 1U device at U1 is centered at 0.5U.
    moment+=kg*(d.startU-1+d.uHeight/2);
  }
  return {mass,missing,heightU:mass?moment/mass:undefined};
}
export function polarity(c:CableRun) {
  const a=c.extensions?.fromSignal,b=c.extensions?.toSignal;
  if(c.category!=='fiber'||(a!=='TX'&&a!=='RX')||(b!=='TX'&&b!=='RX'))return 'Unknown';
  return a===b?'Mismatch':'Matched';
}
export function ductLoad(cables:readonly CableRun[],capacity:unknown) {
  let area=0,missing=0;
  for(const c of cables) {
    const mm=numeric(c.extensions?.diameterMm);
    if(mm) area+=Math.PI*mm*mm/4; else missing++;
  }
  const limit=numeric(capacity);
  return {area,missing,ratio:limit?area/limit:undefined};
}

export function feedStatus(dev:DeviceInstance,devices:ReadonlyMap<string,DeviceInstance>,
  cables:readonly CableRun[],catalog:ReadonlyMap<string,DeviceCatalogItem>) {
  const inputs=new Set<string>(),pdus=new Set<string>(),feeds=new Set<string>();
  let count=0;
  for(const c of cables) {
    if(c.category!=='power')continue;
    const [local,remote]=c.from.deviceInstanceId===dev.instanceId?[c.from,c.to]:[c.to,c.from];
    if(local.deviceInstanceId!==dev.instanceId)continue;
    const pdu=devices.get(remote.deviceInstanceId);
    if(!pdu || catalog.get(pdu.catalogId)?.category!=='pdu') continue;
    count++;
    inputs.add(local.face+':'+local.portId);
    pdus.add(pdu.instanceId);
    const feed=pdu.extensions?.powerFeed;
    if(feed==='A'||feed==='B') feeds.add(feed);
  }
  if(!count)return 'No PDU link';
  if(inputs.size<2)return 'Single input';
  if(pdus.size<2)return 'Shared PDU';
  if(feeds.size===2)return 'A + B';
  if([...pdus].some(id=>!['A','B'].includes(String(devices.get(id)?.extensions?.powerFeed))))return 'Unknown feed';
  return 'Shared feed';
}

// Iterative low-link traversal of the physical data graph. Track the parent
// edge by ID so parallel links cannot be reported as single points of failure.
export function failurePoints(cables:readonly CableRun[]) {
  type Edge={to:string;id:string};
  const adj=new Map<string,Edge[]>();
  function add(a:string,b:string,id:string) {
    let edges=adj.get(a);
    if(!edges)adj.set(a,edges=[]);
    edges.push({to:b,id});
  }
  for(const c of cables) {
    if(c.category==='power')continue;
    const a=c.from.deviceInstanceId,b=c.to.deviceInstanceId;
    if(a===b)continue;
    add(a,b,c.id);add(b,a,c.id);
  }
  const bridges=new Set<string>(),cuts=new Set<string>();
  const seen=new Map<string,number>();
  let time=0;
  const visit=(id:string,edge?:string)=>{
    seen.set(id,++time);
    return {id,edge,low:time,at:0,children:0};
  };
  for(const id of adj.keys()){
    if(seen.has(id))continue;
    const stack=[visit(id)];
    while(stack.length) {
      const node=stack[stack.length-1]!;
      const e=adj.get(node.id)![node.at++];
      if(e) {
        if(e.id===node.edge)continue;
        const stamp=seen.get(e.to);
        if(stamp)node.low=Math.min(node.low,stamp);
        else {node.children++;stack.push(visit(e.to,e.id));}
        continue;
      }
      stack.pop();
      const parent=stack[stack.length-1];
      if(!parent){if(node.children>1)cuts.add(node.id);continue;}
      parent.low=Math.min(parent.low,node.low);
      const stamp=seen.get(parent.id)!;
      if(node.low>stamp)bridges.add(node.edge!);
      if(parent.edge && node.low>=stamp)cuts.add(parent.id);
    }
  }
  return {bridges,cuts};
}
