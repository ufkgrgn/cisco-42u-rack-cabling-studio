import {circuitIndex} from './circuitTrace';
import {findCatalogPort,parsePortSpeedMbps,type CatalogResolver,isPassivePatchPanel} from './networkRules';
import {moduleAt} from './hardware';
import {portInfo} from './workspaceAnalysis';
import type {CableRun,DeviceInstance,ProjectV3,CableEndpoint} from '../persistence/schemas';

export type Layer='media'|'vlan'|'speed'|'aggregation';
export type Path={a:CableEndpoint;b:CableEndpoint;cables:CableRun[];vlans:number[];mbps?:number;channel:string;trunk:boolean};
export type Vertex={id:string;title:string;subtitle:string;kind:string;rack:string;level:number;device?:DeviceInstance};
export type Edge={from:string;to:string;paths:Path[];label:string;color:string};
export type Graph={nodes:Vertex[];links:Edge[];hidden:number};

export function linkSettings(c:CableRun){
  const fields=c.extensions;
  const channel=fields?.portChannel??fields?.lag;
  const rate=Number(fields?.speedMbps);
  return {channel:typeof channel==='string'||typeof channel==='number'?String(channel).trim():'',
    mbps:Number.isFinite(rate)&&rate>0?rate:undefined,trunk:typeof fields?.trunk==='boolean'?fields.trunk:c.role==='trunk',
    vlans:Array.isArray(fields?.allowedVlans)?fields.allowedVlans.filter((v):v is number=>Number.isInteger(v)&&v>=1&&v<=4094):[]};
}
export function rateLabel(mbps?:number){
  return !mbps?'Unknown':mbps>=1000?mbps/1000+'G':mbps+'M';
}
export function topology(project:ProjectV3,resolve:CatalogResolver,logical:boolean){
  const devices=new Map<string,DeviceInstance>();
  const nodes:Vertex[]=[];
  const connections=new Set<string>();
  for(const c of project.cables)if(c.category!=='power'){
    connections.add(c.from.deviceInstanceId);connections.add(c.to.deviceInstanceId);
  }
  for(const rack of project.racks)for(const d of rack.devices){
    devices.set(d.instanceId,d);
    const item=resolve(d.catalogId);
    if(!connections.has(d.instanceId)&&!item?.ports.length)continue;
    const kind=item?.category??'device';
    if(!connections.has(d.instanceId)&&['pdu','blank','organizer','fan'].includes(kind))continue;
    const passive=isPassivePatchPanel(item,d.catalogId);
    const level=kind==='router'?0:passive?3:/switch|compact/.test(kind)?1:2;
    nodes.push({id:d.instanceId,title:d.hostname||d.customLabel||item?.modelTag||item?.name||d.catalogId,
      subtitle:'U'+d.startU+' · '+rack.name,kind,rack:rack.id,level,device:d});
  }
  const trace=logical?circuitIndex(project,resolve):undefined;
  const consumed=new Set<string>(),paths:Path[]=[];
  const byId=new Map(project.cables.map(c=>[c.id,c]));
  const ends=new Set<string>();
  let hidden=0;
  for(const c of project.cables){
    if(c.category==='power'||consumed.has(c.id))continue;
    let a=c.from,b=c.to,cables=[c];
    if(trace){
      const result=trace(c.id);
      if(result.status==='complete'&&result.terminals.length===2&&result.terminals.every(t=>t.isActiveDevice)){
        a=result.terminals[0]!.endpoint;b=result.terminals[1]!.endpoint;
        cables=result.cableIds.map(id=>byId.get(id)!);
        for(const x of cables)consumed.add(x.id);
      }
    }
    if(!devices.has(a.deviceInstanceId)||!devices.has(b.deviceInstanceId)){hidden++;continue;}
    const rates:number[]=[],vlans=new Set<number>(),channels=new Set<string>();
    const overrides:number[]=[];
    let trunk=false;
    for(const x of cables){
      const cfg=linkSettings(x);
      if(cfg.mbps)overrides.push(cfg.mbps);
      if(cfg.channel)channels.add(cfg.channel);
      trunk ||= cfg.trunk;
      for(const v of cfg.vlans)vlans.add(v);
      for(const ep of [x.from,x.to]){
        const d=devices.get(ep.deviceInstanceId);
        if(!d)continue;
        const vlan=portInfo(d,ep.portId).vlan;
        if(vlan)vlans.add(vlan);
        const port=findCatalogPort(resolve(d.catalogId),ep.portId,ep.face)?.port;
        const mod=moduleAt(d,ep.portId);
        const speed=parsePortSpeedMbps(mod&&port?{...port,speed:mod.standard}:port);
        if(speed)rates.push(speed);
      }
    }
    ends.add(a.deviceInstanceId);ends.add(b.deviceInstanceId);
    const speeds=overrides.length?overrides:rates;
    paths.push({a,b,cables,vlans:[...vlans].sort((x,y)=>x-y),trunk,channel:[...channels].sort().join(' / '),
      mbps:speeds.length?Math.min(...speeds):undefined});
  }
  return {nodes:nodes.filter(n=>!logical||n.level!==3||ends.has(n.id)),paths,hidden};
}

export function graphFor(data:ReturnType<typeof topology>,layer:Layer,vlan:number,overview:boolean,project:ProjectV3):Graph{
  const grouped=new Map<string,Path[]>(),ends=new Set<string>();
  for(const path of data.paths){
    if(vlan&&!path.vlans.includes(vlan))continue;
    let from=overview?path.a.rackId:path.a.deviceInstanceId,to=overview?path.b.rackId:path.b.deviceInstanceId;
    if(overview&&from===to)continue;
    if(from>to)[from,to]=[to,from];
    const key=JSON.stringify([from,to]);
    const bucket=grouped.get(key);
    if(bucket)bucket.push(path);else grouped.set(key,[path]);
    ends.add(from);ends.add(to);
  }
  const links:Edge[]=[];
  for(const [key,paths] of grouped){
    const [from,to]=JSON.parse(key);
    const tags=new Set(paths.map(p=>layer==='vlan'?(p.vlans.length?'V'+p.vlans.join(','):'Unknown'):
      layer==='speed'?rateLabel(p.mbps):layer==='aggregation'?p.channel||(p.trunk?'Trunk':'Single'):p.cables[0]!.category));
    const label=tags.size>1?'Mixed':[...tags][0]!;
    const color=layer==='media'?({fiber:'#f7bc57',copper:'#27c4ef',dac:'#ae92f4'}[label]??'#70a0bf'):
      layer==='vlan'?'hsl('+((vlan||paths[0]!.vlans[0]||0)*137%360)+' 68% 53%)':
      layer==='speed'?'#2fc49f':paths.some(p=>p.channel)?'#b994f9':'#65a9e8';
    links.push({from,to,paths,label:(paths.length>1?paths.length+' × ':'')+label,color});
  }
  const nodes=overview?project.racks.map(r=>({id:r.id,title:r.name,subtitle:r.totalU+'U · '+r.devices.length+' devices',kind:'rack',rack:r.id,level:0})):data.nodes;
  return {nodes:vlan?nodes.filter(n=>ends.has(n.id)):nodes,links,hidden:data.hidden};
}
