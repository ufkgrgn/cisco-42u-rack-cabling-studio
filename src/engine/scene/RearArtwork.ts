import {mechanics} from '../../core/catalog/mechanics';
import type { DeviceCatalogItem } from '../../core/types';
import type { ResolvedDevicePort } from './DeviceContainer';
import { guideCenters, organizerKind } from '../spatial/organizerGeometry';

// This texture contains mechanical details only. PortAtlas paints real catalog ports above it.
export function paintRear(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, item: DeviceCatalogItem, ports: ResolvedDevicePort[]) {
  const box = (x:number,y:number,w:number,h:number,color:string|CanvasGradient) => {
    ctx.fillStyle = color;
    ctx.fillRect(x,y,w,h);
  };
  const grad = (colors:string[]) => {
    const g = ctx.createLinearGradient(0,0,0,32);
    colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c));
    return g;
  };
  const dot = (x:number,y:number,r:number,color:string) => {
    ctx.fillStyle=color;
    ctx.beginPath();
    ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fill();
  };
  const active = ['switch','compact','fiber-switch','server','router','firewall'].includes(item.category);
  const patch = ['patch','patch-panel','odf'].includes(item.category);
  box(24,1,480,30,grad(active ? ['#79828b','#414950','#333a41','#48505a','#20242a'] :
    ['#545a63','#272b30','#1c2025','#32383e','#14171b']));
  box(24,1,480,.55,'#c6cdd2');
  box(24,30,480,.7,'#090e13');
  const left = ports.reduce((v,p)=>Math.min(v,p.x-10),495);
  const width = Math.min(108,left-34);
  if (width > 25) {
    box(32,8,width,16,'#10151b');
    box(32,24,width,.4,'#838b92');
    ctx.font='bold 5px Arial';
    ctx.fillStyle='#a7b5c0';
    ctx.fillText('REAR',36,14,width-8);
  }
  const profile=mechanics(item);
  if(profile){
    for(const b of profile.bays){
      const cx=24+480*b.x,w=480*b.width,x=cx-w/2;
      box(x,2,w,28,'#11161c');
      box(x+1,3,w-2,26,grad(['#d9e2e7','#6c7983','#37404a','#828994']));
      box(x+2,4,w-4,1,'#c3ccd2');
      if(b.kind==='Fan'){
        dot(cx,16,11.6,'#a6b0b8');dot(cx,16,11,'#0b1116');
        for(let r=4;r<=10;r+=1.8){
          ctx.beginPath();ctx.arc(cx,16,r,0,Math.PI*2);
          ctx.strokeStyle='#687783';ctx.lineWidth=.6;ctx.stroke();
        }
        box(cx-11,15.6,22,.8,'#919da6');box(cx-.4,5,.8,22,'#919da6');
        dot(cx,16,3.2,'#242d36');
        if(!profile.fixedFans)box(x+3,8,3,16,'#5dbfd3');
      }else{
        for(const side of [-1,1])for(let j=0;j<5;j++)
          box(cx+side*(11+j*2),7,1.2,17,'#141b22');
        box(cx-9,9,18,14,'#161e26');
        box(cx-8,23,16,.8,'#d1dae2');
        ctx.fillStyle='#101820';ctx.font='bold 4px Arial';ctx.fillText(b.slot,cx-6,8);
      }
      for(const sy of [6,26])dot(x+w-3,sy,1.2,'#17222a');
    }
    for(let x=321;x<379;x+=4)if(!ports.some(p=>Math.abs(p.x-x)<10))box(x,7,2,18,'#10171d');
  }else if (active) {
    for (let x=155;x+44<=498;x+=54) {
      if (ports.some(p=>p.x>x-12 && p.x<x+54)) continue;
      if (x>=371 && item.category !== 'router') {
        box(x-2,3,49,26,'#151b21');
        box(x-1,4,47,24,'#3a4047');
        for (const cx of [x+11,x+33]) {
          dot(cx,16,10.5,'#929aa1');
          dot(cx,16,10,'#0c1014');
          for (let r=4;r<10;r+=1.8) {
            ctx.beginPath();
            ctx.arc(cx,16,r,0,Math.PI*2);
            ctx.strokeStyle='#4a535b';
            ctx.lineWidth=.65;
            ctx.stroke();
          }
          box(cx-10,15.6,20,.8,'#626d74');
          box(cx-.4,6,.8,20,'#626d74');
          dot(cx,16,3.3,'#20272e');
        }
        continue;
      }
      box(x,5,44,22,'#252b30');
      box(x,27,44,.5,'#8b949d');
      for (let i=0;i<11;i++) {
        const dx=x+2.5+i*3.7;
        box(dx+.5,8.5,2.1,16,'#626b74');
        box(dx,8,2,16,'#0a0d10');
      }
    }
  } else if (patch && !ports.length) {
    // Strain relief rail. No invented terminals for panels without a rear mapping.
    box(152,9,338,14,'#090d11');
    for (let x=154;x<486;x+=14) {
      box(x,10,11,12,'#494e54');
      box(x+2,12,7,8,'#101317');
      box(x,10,11,.6,'#909598');
    }
  } else if (item.category === 'organizer') {
    const kind = organizerKind(item);
    if (kind==='brush' || kind==='pass') {
      box(152,7,337,18,'#06080a');
      if (kind==='brush') for (let x=154;x<488;x+=1.2) {
        box(x,7,.5,7,'#414950');
        box(x,18,.5,7,'#414950');
      }
    } else {
      for (const x of guideCenters) for (const y of [5,27]) {
        dot(x,y,2.1,'#090b10');
        dot(x,y,1.5,'#899299');
        box(x-1,y-.25,2,.5,'#101318');
      }
    }
  }
  return width > 25 ? width : 0;
}
