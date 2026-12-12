import type { DeviceCatalogItem } from '../../core/types';
import { guideCenters, organizerKind } from '../spatial/organizerGeometry';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Normalized to one row. Front hardware is composited above the routed cables. */
export function paintOrganizer(ctx: Context, item: DeviceCatalogItem, front: boolean) {
  const kind = organizerKind(item);
  const box = (x:number,y:number,w:number,h:number,fill:string|CanvasGradient,r=0) => {
    ctx.fillStyle = fill;
    if (!r) return ctx.fillRect(x,y,w,h);
    ctx.beginPath();
    ctx.roundRect(x,y,w,h,r);
    ctx.fill();
  };
  const metal = (x:number,y:number,w:number,h:number,colors:string[]) => {
    const g = ctx.createLinearGradient(x,y,x+w,y+h);
    colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c));
    return g;
  };
  const graphite = ['#07090c','#858b92','#454950','#23272c','#11151a','#050608'];
  if (kind === 'dring' || kind === 'metal') {
    for (const x of guideCenters) {
      if (kind === 'dring') {
        if (!front) {
          box(x-20,3,40,27,'#090d13',3);
          box(x-19,3.5,38,25,'#354255',3);
          box(x-18.5,4,37,24,'#1b2431',3);
          box(x-14,7,28,18,'#101722',2);
          for (const dx of [-18,18]) box(x+dx-1,15,2,2,'#8896a8',1);
        } else {
          // Raised steel frame. The open center reveals the cable between both uprights.
          const steel=['#111921','#8999ad','#506076','#354357','#202b3a','#0a0f16'];
          for (const y of [4,24]) {
            box(x-17,y,34,4,metal(0,y,0,4,steel),1.6);
          }
          for (const dx of [-17,13]) {
            box(x+dx-1,5,6,23,'#0007',2);
            box(x+dx,4,4,24,metal(x+dx,0,4,0,steel),1.6);
          }
          box(x-15,4.6,30,.5,'#c6d4e4');
        }
        continue;
      }
      if (!front) {
        box(x-10,2,19,28,'#090b0e',2);
        box(x-9,2.5,17,26,metal(0,2,0,26,graphite),2);
        for (const y of [6,26]) {
          box(x-7,y-1.6,3.2,3.2,'#b1b6b9',1.6);
          box(x-6.5,y-.85,2.1,2.1,'#15191c',1);
        }
        continue;
      }

      box(x-6,2,16,29,'#0009',2);
      box(x-6,1,12,29,metal(x-6,0,12,0,['#101318','#c5cbd0','#686f78','#424850','#101317']),2);
      for (const y of [2,26]) box(x-5,y,10,3,metal(0,y,0,3,graphite),1);
      box(x-5,10,10,1,'#0b1015');
    }
  } else if (kind === 'brush' || kind === 'pass') {
    if (front) return;
    const y = kind === 'pass' ? 10 : 5;
    box(32,y-1,464,34-2*y,'#747880',3);
    box(32,y-1.4,464,33.5-2*y,'#040609',3);
    if (kind === 'pass') {
      for (let i=1;i<6;i++) box(32+i*77-3,9,6,14,'#282c31',1);
    } else {
      for (let i=0;i<905;i++) {
        const len=7+Math.sin(i*37)*1.5;
        const tint=i%3 ? '#292e35' : '#484f58';
        box(38+i*.5,6,.33,len,tint);
        box(38+i*.5,26-len,.33,len,tint);
      }
    }
  } else if (kind === 'duct' || kind === 'finger') {
    if (!front) {
      box(30,2,468,28,'#06080a',2);
      return;
    }
    const finger = kind==='finger';
    const step = finger ? 10 : 18;
    for (let x=34;x<490;x+=step) {
      box(x,1,step*.58,30,metal(x,0,step*.58,0,graphite),1);
    }
    const y=finger?9:5;
    box(30,y,468,32-y*2,metal(0,y,0,32-y*2,graphite),2);
    box(32,y+1,464,.35,'#bcc2c8');
    for (const x of [40,478]) box(x,14,10,4,'#090c10',1);
  }
}
