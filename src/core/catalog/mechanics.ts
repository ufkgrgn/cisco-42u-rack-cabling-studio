import type {DeviceCatalogItem} from '../types';
import {physicalProfile} from './physicalProfiles';
import {computeParametricPortGeometry} from './faceplateLayout';

const sources=[
  {overview:'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/hardware/install/b_c9300_hig/Product-overview.html',installation:'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9300/hardware/install/b_c9300_hig/Preparing-for-installation.html',
    cooling:'https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9300-series-switches/nb-06-cat9300-architecture-cte-en.html'},
  {overview:'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9200/hardware/install/b-c9200-hig/product_overview.html',installation:'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst9200/hardware/install/b-c9200-hig/preparing_for_installation.html',
    cooling:'https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9200-series-switches/nb-06-cat9200-architecture-cte-en.html'},
  {overview:'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst3850/hardware/installation/guide/b_c3850_hig/m_prod_over.html',installation:'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst3850/hardware/installation/guide/b_c3850_hig/m_install_switch.html',
    cooling:'https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst3850/hardware/installation/guide/b_c3850_hig/m_install_fan.html'}
];
const cache=new WeakMap<DeviceCatalogItem,Mechanics>();
type Bay={kind:'Fan'|'PSU';slot:string;x:number;width:number};
export type Mechanics={
  fanCount:number; fixedFans:boolean; uplink:string; fixedUplink:boolean;
  intake?:'front';ventMm:number;adjacentMm?:number;
  sources:typeof sources[number];bays:Bay[];
};

// Coordinates are face-local fractions. Bay centres are modeled, not surveyed.
export function mechanics(item?:DeviceCatalogItem):Mechanics|undefined{
  if(!item)return;
  const cached=cache.get(item);
  if(cached)return cached;
  const spec=physicalProfile(item);
  if(!spec)return;
  const pid=spec.pid;
  const old=pid.startsWith('WS-'),small=pid.startsWith('C92');
  const fixedFans=pid.startsWith('C9200L');
  const fixedUplink=fixedFans||pid.startsWith('C9300L');
  const fanCount=small?2:3;
  const uplink=fixedUplink?(pid.endsWith('4G')?'4 × 1G SFP fixed':'4 × 10G SFP+ fixed'):
    old?'C3850-NM':small?'C9200-NM':pid.startsWith('C9300X')?'C9300X-NM':'C9300-NM';
  const bays:Bay[]=[];
  for(let i=0;i<fanCount;i++)bays.push({kind:'Fan',slot:'FAN'+(i+1),x:.46+(i-(fanCount-1)/2)*.093,width:.088});
  const inlets=item.rearPorts?.filter(p=>/^c1[46]|^c20/i.test(p.type));
  for(let i=0;i<2;i++)bays.push({kind:'PSU',slot:'PSU'+(i+1),x:inlets?.[i]?.xPct??(.8+i*.1),width:.096});
  const result:Mechanics={fanCount,fixedFans,fixedUplink,uplink,bays,
    sources:sources[old?2:small?1:0]!,intake:old?undefined:'front',
    ventMm:old?76:150,adjacentMm:old?undefined:305};
  cache.set(item,result);
  return result;
}

export function modeledPorts(item:DeviceCatalogItem,depth?:number){
  const spec=physicalProfile(item);
  if(!spec)return [];
  return (['front','rear'] as const).flatMap(face=>computeParametricPortGeometry(
    face==='front'?item.ports:item.rearPorts??[],item.u,{category:item.category,preserveExisting:true,defaultFacing:face}
  ).map(p=>({id:p.id,name:p.name,face:p.facing??face,
    x:p.xPct*spec.widthMm,y:p.yPct*spec.heightMm,z:(p.facing??face)==='front'?0:depth??spec.depthMm})));
}

export type Access={vent?:number;adjacent?:number;required?:number;available?:number};
export function accessChecks(m:Mechanics,a:Access){
  const checks=[{label:'Vent gap',target:m.ventMm,actual:a.vent},
    {label:'Service access',target:a.required,actual:a.available}];
  if(m.adjacentMm)checks.push({label:'Intake to exhaust',target:m.adjacentMm,actual:a.adjacent});
  return checks.map(c=>({...c,status:c.target==null||c.actual==null?'Unknown':c.actual<c.target?'Short':'OK'}));
}
