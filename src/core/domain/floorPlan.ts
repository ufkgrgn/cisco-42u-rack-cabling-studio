import type {ProjectV3,RackModel} from '../persistence/schemas';

export type Pose={x:number;y:number;turn:number};
export type Footprint=Pose&{rack:RackModel;w:number;h:number;automatic:boolean};
export type Room={id:string;name:string;width:number;height:number};
export const snap=(n:number)=>Math.round(n/100)*100;
export function dimensions(r:RackModel,turn:number){
  return turn%2?{w:r.depthMm,h:r.widthMm}:{w:r.widthMm,h:r.depthMm};
}
export function rooms(project:ProjectV3){
  const locations=project.locations??[];
  const byId=new Map(locations.map(l=>[l.id,l]));
  const ids=['',...locations.filter(l=>l.kind==='room'||project.racks.some(r=>r.locationId===l.id)).map(l=>l.id)];
  return ids.map(id=>{
    const l=byId.get(id);
    const names:string[]=[];
    let cursor=l;
    while(cursor&&names.length<5){
      names.unshift(cursor.name||cursor.id);cursor=byId.get(cursor.parentId??'');
    }
    const racks=project.racks.filter(r=>(r.locationId??'')===id);
    const {cols,pitchX,pitchY}=pitch(racks);
    const spec=(l?.studioFloor??(!id?project.extensions?.studioFloor:undefined)) as Partial<Room>|undefined;
    const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=1000&&n<=1000000;
    return {id,name:names.join(' / ')||'Main room',
      width:valid(spec?.width)?spec.width:Math.max(6000,cols*pitchX+1200),
      height:valid(spec?.height)?spec.height:Math.max(4000,Math.ceil(racks.length/cols)*pitchY+1000)};
  });
}
function pitch(racks:RackModel[]){
  return {cols:Math.max(1,Math.ceil(Math.sqrt(racks.length*2))),
    pitchX:Math.ceil(Math.max(600,...racks.map(r=>r.widthMm))/100)*100+400,
    pitchY:Math.ceil(Math.max(1000,...racks.map(r=>r.depthMm))/100)*100+1200};
}
export function conflict(box:Footprint,all:Footprint[],room:Room){
  if(box.x<0||box.y<0||box.x+box.w>room.width||box.y+box.h>room.height)return 'Outside room';
  const hit=all.find(b=>b.rack.id!==box.rack.id&&box.x<b.x+b.w&&box.x+box.w>b.x&&box.y<b.y+b.h&&box.y+box.h>b.y);
  return hit?'Overlap · '+hit.rack.name:'';
}
export function footprints(project:ProjectV3,room:Room){
  const racks=project.racks.filter(r=>(r.locationId??'')===room.id);
  const {cols,pitchX,pitchY}=pitch(racks);
  const all:Footprint[]=[];
  for(const [i,rack] of racks.entries()){
    const p=rack.extensions?.studioFloor as Partial<Pose>|undefined;
    const turn=Number.isInteger(p?.turn)&&p!.turn!>=0&&p!.turn!<4?p!.turn!:0;
    const auto=!Number.isFinite(p?.x)||!Number.isFinite(p?.y);
    const x=auto?snap(800+(i%cols)*pitchX):p!.x!;
    const y=auto?snap(800+Math.floor(i/cols)*pitchY):p!.y!;
    all.push({x,y,turn,rack,...dimensions(rack,turn),automatic:auto});
  }
  return all;
}

export type FloorEdit={rackId:string;location?:string|null;plan?:unknown}|{roomId:string;plan?:unknown}|
  {add:NonNullable<ProjectV3['locations']>[number]}|{remove:string};
export function applyFloorEdit(project:ProjectV3,delta:FloorEdit){
  if('add' in delta){(project.locations??=[]).push(delta.add);return;}
  if('remove' in delta){
    project.locations=project.locations?.filter(l=>l.id!==delta.remove);
    return;
  }
  if('roomId' in delta && delta.roomId){
    const l=project.locations?.find(t=>t.id===delta.roomId);
    if(l){if(delta.plan===undefined)delete l.studioFloor;else l.studioFloor=delta.plan;}
    return;
  }
  const target='rackId' in delta?project.racks.find(r=>r.id===delta.rackId):project;
  if(!target)return;
  if('rackId' in delta && 'devices' in target){
    if(delta.location===undefined)delete target.locationId;else target.locationId=delta.location;
  }
  if(delta.plan===undefined){
    if(target.extensions){
      delete target.extensions.studioFloor;
      if(!Object.keys(target.extensions).length)delete target.extensions;
    }
  }else (target.extensions??={}).studioFloor=delta.plan;
}
