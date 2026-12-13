import {describe,it,expect} from 'vitest';
import {reviewDesign,opticalBudget} from '../../src/core/domain/designReview';
import {parsePortSpeedMbps,validatePortConnection} from '../../src/core/domain/networkRules';
import {runEngineeringChecks} from '../../src/core/domain/engineeringChecks';
import {extraWatts} from '../../src/core/domain/hardware';
import {patchPorts} from '../../src/core/domain/smartPatch';
import {DEFAULT_INITIAL_PROJECT} from '../../src/core/state/projectStore';
import type {ProjectV3,DeviceInstance,CableRun} from '../../src/core/persistence/schemas';
import type {DeviceCatalogItem} from '../../src/core/types';
const sw:DeviceCatalogItem={name:'Access',id:'sw',u:1,manufacturer:'Test',category:'switch',powerWatts:20,
  depthMm:550,ports:[{id:'a',type:'sfp',name:'SFP1'},{id:'b',type:'rj45',name:'LAN1'}]};
const device=(id:string,startU:number):DeviceInstance=>({instanceId:id,startU,catalogId:'sw',uHeight:1,face:'front',rackId:'rack-1'});
function sample(){
  const a=device('A',1),b=device('B',2);
  const c:CableRun={id:'test',from:{rackId:a.rackId,deviceInstanceId:'A',portId:'a',face:'front'},
    to:{rackId:b.rackId,deviceInstanceId:'B',portId:'b',face:'front'},category:'copper',routingStyle:'structured',color:'red',lengthMeters:2};
  const project:ProjectV3={...DEFAULT_INITIAL_PROJECT,racks:[{...DEFAULT_INITIAL_PROJECT.racks[0]!,devices:[a,b]}],cables:[c]};
  return {project,a,b,c};
}
describe('hardware-aware engineering review',()=>{
  it('parses legacy multi-rate labels without mistaking 1000 Mbps for 1000 Gbps',()=>{
    const rate=(speed:string)=>parsePortSpeedMbps({...sw.ports[1]!,speed});
    expect(rate('10/100/1000 Gigabit Data')).toBe(1000);
    expect(rate('100M/1G/2.5G/5G/10G mGig UPOE+')).toBe(10000);
  });
  it('changes the wire media, power, BOM and patch targets only on the configured device',()=>{
    const {project,a,b,c}=sample();
    const validate=()=>validatePortConnection({from:{endpoint:c.from,port:sw.ports[0]!,device:a,catalogItem:sw},
      to:{endpoint:c.to,port:sw.ports[1]!,device:b,catalogItem:sw}});
    expect(validate().valid).toBe(false);
    a.portsConfig={a:{studioModule:'glc-te'}};
    expect(validate()).toMatchObject({valid:true,recommendedCategory:'copper'});
    expect(runEngineeringChecks(project,()=>sw).issues.some(i=>i.code==='INCOMPATIBLE_CABLE_ENDPOINTS')).toBe(false);
    expect(patchPorts(sw,'copper',a)).toHaveLength(2);
    expect(patchPorts(sw,'copper',b)).toHaveLength(1);
    expect(extraWatts(a)).toBe(1);
    expect(reviewDesign(project,()=>sw).parts.get('GLC-TE')).toBe(1);
  });
  it('reports mismatched optics, duplicate IDs and a front/rear depth collision',()=>{
    const {project,a,b}=sample();
    a.hostname='CORE';b.hostname='core';
    a.mac='AA:BB:CC:DD:EE:FF';b.macAddress='aa-bb-cc-dd-ee-ff';
    a.ip='10.1.1.1';b.ipAddress=a.ip;
    a.portsConfig={a:{studioModule:'unknown'}};
    b.startU=1;b.face='rear';
    const messages=reviewDesign(project,()=>sw).issues.map(i=>i.message).join(' ');
    for(const t of ['Duplicate Hostname','Duplicate MAC','Duplicate IP','opposing chassis','unsupported module'])expect(messages).toContain(t);
  });
  it('accounts for known fiber loss only and checks bend and reach against entered values',()=>{
    const {c,project}=sample();c.category='fiber';c.lengthMeters=2000;
    expect(opticalBudget(c,2000)).toBeUndefined();
    c.extensions={fixedDb:2,budgetDb:3,dbPerKm:1,actualBend:9,minBend:10,maxReach:1800};
    expect(opticalBudget(c,2000)).toEqual({loss:4,margin:-1});
    expect(reviewDesign(project,()=>sw).issues).toHaveLength(3);
  });
  it('requires reciprocal ring links and keeps vacant slots out of patch and free capacity',()=>{
    const {a,b,project}=sample();
    a.extensions={studioChassis:{stack:'S',peers:['B','B'],parts:[{kind:'Line card',slot:'1',model:'',ports:['b']}]}};
    b.extensions={studioChassis:{stack:'S',peers:['A']}};
    expect(reviewDesign(project,()=>sw).issues[0]?.message).toContain('open');
    b.extensions={studioChassis:{stack:'S',peers:['A','A']}};
    const result=reviewDesign(project,()=>sw);
    expect(result.parts.get('Stack link · S')).toBe(2);
    expect(result.total).toBe(3);
    expect(patchPorts(sw,'copper',a)).toHaveLength(0);
  });
});
