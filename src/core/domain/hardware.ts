import {TRANSCEIVERS,type TransceiverCatalogItem} from '../catalog/data/transceivers';
import type {DeviceCatalogItem,DeviceInstance,PortDefinition} from '../types';
import type {DeviceInstance as StoredDevice} from '../persistence/schemas';

export const optics=new Map(TRANSCEIVERS.map(m=>[m.id,m]));
export function moduleAt(device:DeviceInstance|undefined,port:string){
  const cfg=(device as StoredDevice|undefined)?.portsConfig?.[port];
  return optics.get(cfg?.studioModule);
}
export function fitsModule(item:DeviceCatalogItem|undefined,port:PortDefinition,m:TransceiverCatalogItem){
  const whitelist=item?.compatibleTransceivers;
  return m.formFactor.toLowerCase()===port.type.toLowerCase() &&
    (!whitelist?.length || whitelist.some(id=>id===m.id || id===m.partNumber));
}
export function modulePower(device:DeviceInstance){
  const configs=(device as StoredDevice).portsConfig;
  let watts=0;
  if(configs)for(const key of Object.keys(configs))watts+=moduleAt(device,key)?.powerWatts??0;
  return watts;
}
export const partKinds=['PSU','Fan','Line card','LC cassette','MPO cassette','Rail kit','Rack ears'] as const;
export type Part={kind:typeof partKinds[number];slot:string;model:string;ports:string[];watts:number};
export interface Chassis {
  parts:Part[];
  access?:import('../catalog/mechanics').Access;
  airflow?:string;
  depth?:number;
  stack?:string;
  peers:string[];
  uplink?:number;
  demand?:number;
  maxRatio?:number;
}
const empty:Chassis={parts:[],peers:[]};
const cache=new WeakMap<object,Chassis>();
const positive=(v:unknown)=>typeof v==='number' && Number.isFinite(v) && v>0?v:undefined;
const strings=(v:unknown):string[]=>Array.isArray(v)?v.filter(s=>typeof s==='string'&&s.length>0):[];
export function chassis(device:DeviceInstance):Chassis{
  const raw=(device as StoredDevice).extensions?.studioChassis;
  if(!raw || typeof raw!=='object')return empty;
  const known=cache.get(raw);
  if(known)return known;
  const d=raw as Partial<Chassis>;
  const parts:Part[]=[];
  if(Array.isArray(d.parts))for(const p of d.parts){
    if(!p || !partKinds.includes(p.kind)||typeof p.slot!=='string'||typeof p.model!=='string')continue;
    parts.push({kind:p.kind,slot:p.slot,model:p.model,ports:strings(p.ports),watts:positive(p.watts)??0});
  }
  const gap=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:undefined;
  const access=d.access?{vent:gap(d.access.vent),adjacent:gap(d.access.adjacent),
    required:positive(d.access.required),available:gap(d.access.available)}:undefined;
  const result={parts,access,airflow:typeof d.airflow==='string'?d.airflow:undefined,
    depth:positive(d.depth),stack:typeof d.stack==='string'?d.stack.trim():undefined,
    peers:strings(d.peers).slice(0,2),uplink:positive(d.uplink),demand:positive(d.demand),maxRatio:positive(d.maxRatio)};
  cache.set(raw,result);
  return result;
}
export function extraWatts(device:DeviceInstance){
  return modulePower(device)+chassis(device).parts.reduce((n,p)=>n+p.watts,0);
}
export function emptySlot(d:DeviceInstance|undefined,portId:string){
  return d && chassis(d).parts.some(p=>!p.model && p.ports.includes(portId));
}
