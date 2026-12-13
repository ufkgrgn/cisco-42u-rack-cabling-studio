import {mechanics} from '../../core/catalog/mechanics';
import {Graphics} from 'pixi.js';
import {chassis,moduleAt} from '../../core/domain/hardware';
import type {DeviceInstance,DeviceCatalogItem} from '../../core/types';
import type {DeviceInstance as Stored} from '../../core/persistence/schemas';
import {portPreview} from './PortPreview';

// One static overlay per configured device. Never edit cached plate textures.
export function hardwareArtwork(device:DeviceInstance,item:DeviceCatalogItem,face:'front'|'rear'){
  const d=device as Stored;
  const hw=chassis(d);
  if(!hw.parts.length&&!hw.stack&&(!d.portsConfig||!Object.values(d.portsConfig).some(p=>p?.studioModule)))return;
  const g=new Graphics();
  const h=device.uHeight*32;
  const ports=portPreview(item,d,face,d.uHeight).layout;
  for(const port of ports){
    const m=moduleAt(d,port.id);
    const part=hw.parts.find(s=>s.ports.includes(port.id));
    if(!part&&!m)continue;
    const x=24+480*port.xPct,y=port.yPct*h;
    if(part){
      g.rect(x-4.7,y-4.4,9.4,.8).fill(part.kind==='Line card'?0x76cdf4:0xb397ef);
      if(!part.model){g.rect(x-5,y-4,10,8).fill(0x1f262f).stroke({color:0x64727a,width:.4});continue;}
    }
    if(!m)continue;
    const metal=0xbac3cd,accent=m.connector==='lc'?0x41cddf:m.connector==='mpo'?0xc797ff:m.isDac?0x798c9b:0xe2b460;
    g.roundRect(x-5.2,y-3.9,10.4,7.8,.5).fill(0x252d35).stroke({width:.55,color:metal});
    g.rect(x-4.8,y-3.35,9.6,.7).fill(0xf3f6fa);
    g.rect(x-4.2,y-2.35,8.4,4.9).fill(0x060b11);
    if(m.connector==='lc')g.rect(x-.38,y-2.6,.76,5.2).fill(metal);
    else if(m.connector==='rj45')for(let i=0;i<8;i++)g.rect(x-3.4+i*.92,y+.7,.42,1.5).fill(0xeac077);
    else g.rect(x-3.2,y-.9,6.4,1.9).fill(m.isDac?0x637381:0x7d668f);
    g.moveTo(x-4.6,y+.2).lineTo(x-4.6,y+3.2).lineTo(x+4.6,y+3.2).lineTo(x+4.6,y+.2).stroke({color:accent,width:.9});
  }
  if(hw.parts.some(p=>p.kind==='Rack ears'&&p.model))for(const x of [2,507]){
    g.roundRect(x,1,19,h-2,1.2).fill(0x63717b).stroke({width:.5,color:0xb6c1cd});
    for(const y of [7,h-7])g.circle(x+9.5,y,3.9).fill(0x252e38).circle(x+9.5,y,2.7).fill(0xa8b5c2)
      .rect(x+7.6,y-.45,3.8,.9).rect(x+9.05,y-1.9,.9,3.8).fill(0x23272f);
  }
  if(hw.parts.some(p=>p.kind==='Rail kit'&&p.model))for(const x of [20,504])
    g.rect(x,1,4,h-2).fill(0x303e4a).rect(x+.5,1,.85,h-2).fill(0xccdae3);
  if(face!==d.face){
    const profile=mechanics(item);
    if(profile)for(const bay of profile.bays){
      const part=hw.parts.find(p=>p.kind===bay.kind&&p.slot===bay.slot);
      if(!part)continue;
      const x=24+480*bay.x,w=480*bay.width;
      if(!part.model)g.rect(x-w/2+1,3,w-2,26).fill(0x171d24);
      g.rect(x-7,26,14,1.5).fill(part.model?0x68ddb2:0xd49558);
    }
    const slots=profile?[]:hw.parts.filter(p=>p.kind==='Fan'||p.kind==='PSU');
    let n=0;
    for(let y=16;y<h && n<slots.length;y+=32)for(let x=hw.stack?209:155;x<=465&&n<slots.length;x+=54){
      if(ports.some(p=>Math.abs(24+p.xPct*480-x-22)<33&&Math.abs(p.yPct*h-y)<21))continue;
      const p=slots[n++]!;
      g.roundRect(x,y-12,46,24,1).fill(0x141b21).stroke({color:0x99a4ac,width:.65});
      if(!p.model)continue;
      if(p.kind==='Fan'){
        for(const cx of [x+12,x+34]){
          for(let r=10;r>=4;r-=1.8)g.circle(cx,y,r).stroke({width:.7,color:0x637383});
          g.rect(cx-10,y-.45,20,.9).rect(cx-.45,y-10,.9,20).fill(0xacb7bd).circle(cx,y,3.5).fill(0x313e4a);
        }
      }else{
        g.rect(x+2,y-10,42,20).fill(0x454f59);
        for(let j=0;j<6;j++)g.rect(x+5+2.5*j,y-7,1.5,14).fill(0x10161c);
        g.rect(x+23,y-7,16,14).fill(0x101519).stroke({color:0xb4bdc2,width:.5});
        for(let j=0;j<3;j++)g.rect(x+26+4*j,y+(j===1?-4:0),1.8,4).fill(0xadb7be);
        g.circle(x+42,y-7,1.25).fill(0x5dd9af);
      }
    }
    if(hw.stack&&!ports.some(p=>Math.abs(24+p.xPct*480-177)<34))
      g.roundRect(154,4,46,24,1).fill(0x17212b).stroke({width:.65,color:0x909fab});
    if(hw.stack)for(let i=0;i<2;i++){
      const x=168+i*18;
      if(ports.some(p=>Math.abs(24+p.xPct*480-x)<15))continue;
      g.rect(x-7,11,14,10).fill(0x0f141b).stroke({color:0xc9d3d9,width:.7});
      g.rect(x-5.8,13,11.6,6).fill(hw.peers[i]?0x20bdeb:0x384651);
    }
  }
  return g;
}

import type {RackContainer} from './RackContainer';

// Stack ports are declared by the designer. Draw only reciprocal connections,
// once per physical lead (including both parallel leads in a two-member ring).
export function stackArtwork(racks:ReadonlyMap<string,RackContainer>,face:'front'|'rear'){
  const members=new Map<string,{x:number;y:number;stack:string;peers:string[];blocked:boolean[]}>();
  for(const rack of racks.values())for(const node of rack.deviceMap.values()){
    if(node.instance.face===face)continue;
    const {stack,peers}=chassis(node.instance);
    if(!stack || !peers.length)continue;
    const ports=portPreview(node.catalogItem,node.instance,face,node.uHeight).layout;
    members.set(node.instance.instanceId,{x:rack.x+node.x+168,y:rack.y+node.y+16,stack,peers,
      blocked:[0,1].map(i=>ports.some(p=>Math.abs(24+p.xPct*480-168-i*18)<15))});
  }
  if(!members.size)return;
  const g=new Graphics();
  for(const [id,a] of members)a.peers.forEach((peer,i)=>{
    const b=members.get(peer);
    if(!b||id>=peer||a.stack!==b.stack||a.blocked[i])return;
    const j=i===1 && a.peers[0]===peer?b.peers.lastIndexOf(id):b.peers.indexOf(id);
    if(j<0||b.blocked[j]||a.peers.filter(v=>v===peer).length!==b.peers.filter(v=>v===id).length)return;
    const x=a.x+i*18,z=b.x+j*18;
    for(const [width,color] of [[5,0x071726],[3.6,0x167397],[1.3,0x70e6ff]] as const){
      const offset=(i?1:-1)*29;
      g.moveTo(x,a.y).bezierCurveTo(x+offset,a.y,z+offset,b.y,z,b.y).stroke({width,color,cap:'round'});
    }
  });
  return g;
}
