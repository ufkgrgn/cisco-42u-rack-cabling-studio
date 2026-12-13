import type {CableRun} from '../types';

export type RouteMetrics={pathMm:number;radiusMm:number;trayMm:number;horizontalMm:number;verticalMm:number;depthMm:number;trimMm:number};
export function readMetrics(data:Float32Array,i:number):RouteMetrics{
  const j=i*7;
  return {pathMm:data[j]!,radiusMm:data[j+1]!,trayMm:data[j+2]!,horizontalMm:data[j+3]!,
    verticalMm:data[j+4]!,depthMm:data[j+5]!,trimMm:data[j+6]!};
}
export const fields=[
  ['diameterMm','Outer Ø mm'],['minBend','Min radius mm'],
  ['plugMm','Plug mm / end'],['bootMm','Boot mm / end'],
  ['serviceMm','Service loop mm'],['tolerancePct','Tolerance %'],
  ['doorMm','Door gap mm'],['massPerM','Mass g/m'],
  ['trayMm','Tray span mm'],['trayRiseMm','Tray rise mm'],['pullLimitN','Pull limit N'],['pullN','Field pull N']
] as const;

export function value(v:unknown){
  return typeof v==='number'&&Number.isFinite(v)&&v>=0?v:undefined;
}

// Planning defaults only. The connector and boot extend out of the face plane.
export function allowances(path:number,e?:Record<string,unknown>){
  const connectors=2*((value(e?.plugMm)??20)+(value(e?.bootMm)??20));
  const service=value(e?.serviceMm)??0;
  const tolerance=value(e?.tolerancePct)??5;
  const base=path+connectors+service;
  const allowance=base*tolerance/100;
  const meters=Math.ceil(base+allowance)/1000;
  return {connectors,service,tolerance,allowance,meters};
}
export function physicalRun(c:CableRun,route:RouteMetrics){
  const path=route.pathMm,e=c.extensions;
  const {connectors,service,tolerance,allowance,meters}=allowances(path,e);
  const plug=value(e?.plugMm),boot=value(e?.bootMm);
  const diameter=value(e?.diameterMm),target=value(e?.minBend);
  const gap=value(e?.doorMm),mass=value(e?.massPerM);
  const needed=c.measuredLengthMeters||meters;
  const requiredGap=plug!==undefined&&boot!==undefined&&target&&diameter
    ?plug+boot+target+diameter/2:undefined;
  const warnings:string[]=[];
  const pull=value(e?.pullN),limit=value(e?.pullLimitN);
  if(limit&&pull!==undefined&&pull>limit)warnings.push('Field pull exceeds '+limit+' N');
  if(target&&route.radiusMm+.001<target)warnings.push('Modeled bend below '+target+' mm');
  if(gap!==undefined&&requiredGap!==undefined&&gap<requiredGap)warnings.push('Door clearance short by '+Number((requiredGap-gap).toFixed(1))+' mm');
  if(c.purchaseLengthMeters!=null&&c.purchaseLengthMeters<needed)warnings.push('Order shorter than required run');
  return {path,connectors,service,tolerance,allowance,meters,needed,requiredGap,
    grams:mass?mass*needed:undefined,warnings};
}

// Conservative cross-section across a complete organizer, counted once per run.
export function guideLoads<T extends CableRun>(cables:readonly T[],guides:(c:T)=>readonly string[]){
  const loads=new Map<string,{area:number;missing:number;count:number}>();
  for(const c of cables){
    const ids=guides(c);
    for(let i=0;i<ids.length;i++){
      const id=ids[i]!;
      if(ids.indexOf(id)!==i)continue;
      const row=loads.get(id)??{area:0,missing:0,count:0};
      const d=value(c.extensions?.diameterMm);
      if(d)row.area+=Math.PI*d*d/4;else row.missing++;
      row.count++;
      loads.set(id,row);
    }
  }
  return loads;
}
