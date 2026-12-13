import {physicalRun,guideLoads,type RouteMetrics} from './physicalCable';
import {mechanics,accessChecks} from '../catalog/mechanics';
import type {DeviceInstance,ProjectV3,CableRun} from '../persistence/schemas';
import type {CatalogResolver} from './networkRules';
import {findCatalogPort,isPowerPortType,isSfpCageType} from './networkRules';
import {chassis,moduleAt,fitsModule,emptySlot} from './hardware';
import {numeric,poeLoad,polarity} from './workspaceAnalysis';
import type {EngineeringIssue} from './engineeringChecks';

export function opticalBudget(c:CableRun,meters:number){
  const e=c.extensions;
  const budget=numeric(e?.budgetDb,true),rate=numeric(e?.dbPerKm,true),fixed=numeric(e?.fixedDb,true);
  if(!meters||budget===undefined||rate===undefined||fixed===undefined)return;
  const loss=meters*rate/1000+fixed;
  return {loss,margin:budget-loss};
}

export function reviewDesign(project:ProjectV3,resolve:CatalogResolver,routed?:(id:string)=>number|undefined,
  metrics?:(id:string)=>RouteMetrics|undefined,guides?:(c:CableRun)=>readonly string[]){
  const issues:EngineeringIssue[]=[];
  const parts=new Map<string,number>(),used=new Map<string,Set<string>>();
  const count=(key:string)=>parts.set(key,(parts.get(key)??0)+1);
  const devices=new Map<string,DeviceInstance>(),identity=new Map<string,DeviceInstance>();
  const stacks=new Map<string,DeviceInstance[]>(),dacEnds=new Set<string>();
  let total=0,free=0,unknownDepth=0,checkedFiber=0,fiberCount=0,emptyCages=0;
  function flag(target:DeviceInstance|CableRun,message:string,severity:EngineeringIssue['severity']='warning'){
    const entityRef:EngineeringIssue['entityRef']='instanceId' in target?
      {kind:'device',id:target.instanceId,rackId:target.rackId}:{kind:'cable',id:target.id};
    issues.push({id:'review-'+issues.length,entityRef,code:'DESIGN_REVIEW',severity,message});
  }
  for(const c of project.cables)for(const ep of [c.from,c.to]){
    let ports=used.get(ep.deviceInstanceId);
    if(!ports)used.set(ep.deviceInstanceId,ports=new Set());
    ports.add(ep.portId);
  }
  const depth=(d:DeviceInstance)=>chassis(d).depth??resolve(d.catalogId)?.depthMm;
  for(const rack of project.racks){
    const rear=rack.devices.filter(d=>d.face==='rear');
    for(const d of rack.devices){
      devices.set(d.instanceId,d);
      const item=resolve(d.catalogId),hw=chassis(d);
      count(item?.modelTag||item?.name||d.catalogId);
      const title=d.customLabel||d.hostname||d.instanceId;
      for(const [kind,value] of [['IP',d.ipAddress||d.ip],['MAC',d.macAddress||d.mac],['Hostname',d.hostname]] as const){
        if(!value?.trim())continue;
        let normal=value.trim().toLowerCase();
        if(kind==='MAC')normal=normal.replace(/[-.: ]/g,'');
        const key=kind+' '+normal;
        const first=identity.get(key);
        if(first)flag(d,'Duplicate '+kind+' '+value+' · '+first.instanceId+' / '+title,'error');
        else identity.set(key,d);
      }
      const mm=depth(d);
      if(!mm)unknownDepth++;

      if(mm && d.face==='front')for(const other of rear){
        if(d.startU>=other.startU+other.uHeight||other.startU>=d.startU+d.uHeight)continue;
        const back=depth(other);
        if(back && back+mm>rack.depthMm)flag(d,title+' / '+other.instanceId+' · opposing chassis overlap '+(mm+back-rack.depthMm)+' mm','error');
      }
      const profile=mechanics(item);
      if(profile&&hw.access)for(const check of accessChecks(profile,hw.access)){
        if(check.status==='Short')flag(d,title+' · '+check.label+' '+check.actual+' mm < '+check.target+' mm');
      }
      const intake=hw.airflow||profile?.intake;
      if(intake && intake!=='passive' && (intake==='front')!==(d.face==='front'))
        flag(d,title+' · intake faces the rack rear. Verify cold aisle orientation.');
      if(hw.demand && hw.uplink && hw.maxRatio && hw.demand/hw.uplink>hw.maxRatio)
        flag(d,title+' · oversubscription '+(hw.demand/hw.uplink).toFixed(2)+':1 exceeds '+hw.maxRatio+':1');
      if(hw.stack){
        const members=stacks.get(hw.stack)??[];
        members.push(d);stacks.set(hw.stack,members);
      }
      const load=poeLoad(d,item);
      if((load.ratio??0)>1)flag(d,title+' · PoE demand exceeds budget','error');
      for(const p of hw.parts){
        if(p.model)count(p.kind+' · '+p.model);
        if(!p.model && p.ports.some(id=>used.get(d.instanceId)?.has(id)))
          flag(d,title+' · connected port in empty slot '+p.slot,'error');
      }
      for(const port of item?.ports??[]){
        if(isPowerPortType(port.type)||emptySlot(d,port.id))continue;
        total++;
        if(!used.get(d.instanceId)?.has(port.id))free++;
        else if(isSfpCageType(port.type)&&!moduleAt(d,port.id))emptyCages++;
      }
      for(const key of Object.keys(d.portsConfig??{})){
        if(!d.portsConfig?.[key]?.studioModule)continue;
        const mod=moduleAt(d,key),port=findCatalogPort(item,key)?.port;
        if(!mod||!port||!fitsModule(item,port,mod))flag(d,title+' · unsupported module at '+key,'error');
        if(mod&&!mod.isDac)count(mod.partNumber);
        if(mod?.isDac&&!used.get(d.instanceId)?.has(key))count(mod.partNumber);
      }
    }
  }
  for(const [stack,members] of stacks){
    const byId=new Map(members.map(d=>[d.instanceId,d]));
    const visited=new Set<string>(),todo=[members[0]!];
    let ring=members.length>=2;
    while(todo.length){
      const d=todo.pop()!;
      if(visited.has(d.instanceId))continue;
      visited.add(d.instanceId);
      const peers=chassis(d).peers;
      if(peers.length!==2)ring=false;
      for(const id of peers){
        const other=byId.get(id);
        if(!other||other===d||chassis(other).peers.filter(x=>x===d.instanceId).length!==peers.filter(x=>x===id).length)ring=false;
        else todo.push(other);
      }
    }
    if(!ring||visited.size!==members.length)flag(members[0]!,'Stack '+stack+' · open or disconnected ring. Verify both peer links on every member.');
    else parts.set('Stack link · '+stack,members.length);
  }
  for(const c of project.cables){
    const a=moduleAt(devices.get(c.from.deviceInstanceId),c.from.portId);
    const b=moduleAt(devices.get(c.to.deviceInstanceId),c.to.portId);
    for(const mod of [a,b])if(mod?.isDac && !dacEnds.has(c.id)){
      count(mod.partNumber);dacEnds.add(c.id);
    }
    if(!dacEnds.has(c.id))count(c.category+' cable');
    const route=metrics?.(c.id);
    if(route)for(const message of physicalRun(c,route).warnings)flag(c,c.id+' · '+message);
    const length=c.measuredLengthMeters || routed?.(c.id) || c.lengthMeters;
    const limit=Math.min(a?.maxReachMeters??Infinity,b?.maxReachMeters??Infinity,
      numeric(c.extensions?.maxReach)??(c.category==='copper'?100:Infinity));
    if(length>limit)flag(c,c.id+' · '+length.toFixed(2)+' m exceeds design limit '+limit+' m','error');
    const bend=numeric(c.extensions?.minBend),actual=numeric(c.extensions?.actualBend);
    if(bend && actual && actual<bend)flag(c,c.id+' · bend '+actual+' mm below '+bend+' mm minimum','error');
    if(c.category==='fiber'){
      fiberCount++;
      if(polarity(c)==='Mismatch')flag(c,c.id+' · TX/RX mismatch','error');
      const budget=opticalBudget(c,length);
      if(budget){
        checkedFiber++;
        if(budget.margin<0)flag(c,c.id+' · optical deficit '+(-budget.margin).toFixed(2)+' dB','error');
      }
    }
  }
  if(guides)for(const [id,load] of guideLoads(project.cables,guides)){
    const guide=devices.get(id),area=numeric(guide?.extensions?.usableAreaMm2);
    if(guide&&area&&load.area>area)flag(guide,'Organizer U'+guide.startU+' · '+Math.ceil(load.area)+' mm² exceeds '+area+' mm²');
  }
  return {issues,parts,total,free,unknownDepth,checkedFiber,fiberCount,emptyCages};
}
