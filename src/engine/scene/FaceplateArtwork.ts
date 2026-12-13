import { drawDigits, patchStrips, portNumber } from './PortLegend';
import { paintRear } from './RearArtwork';
import { paintOrganizer } from './OrganizerArtwork';
import type { DeviceCatalogItem } from '../../core/types';
import type { ResolvedDevicePort } from './DeviceContainer';
import type { ParametricPort } from '../../core/catalog/faceplateLayout';

// Fixed RJ45 face width in rack world units. Only shrink for tightly spaced custom layouts.
export function rj45Width(pitch: number): number {
  return Math.max(0, Math.min(9.75, pitch - .6));
}

// Shared by the baked plate and the close-up vector pass.
export function socketHeight(w:number,y:number) {
  return Math.min(w*.84,Math.abs(y-16)<2 ? 12 : Math.min(10,Math.abs(y-16)*1.96),y*2-1,(32-y)*2-1);
}

// Center of the left LED recess in the silver RJ45 bezel.
export function lampOffset(width:number,height:number,lower:boolean) {
  return {lampX:1.72-width/2,lampY:lower ? height/2-1.295 : 1.275-height/2};
}

export function measureRows(parametricPorts: readonly ParametricPort[]): Map<number, number> {
  const rows = new Map<number, number[]>();
  for (const port of parametricPorts) {
    const row = rows.get(port.yPct) ?? [];
    row.push(port.xPct);
    rows.set(port.yPct, row);
  }
  const rowPitch = new Map<number, number>();
  for (const [y, row] of rows) {
    row.sort((a, b) => a - b);
    let pitch = Infinity;
    for (let i = 1; i < row.length; i++) {
      const gap = (row[i]! - row[i - 1]!) * 480;
      if (gap > 0) pitch = Math.min(pitch, gap);
    }
    rowPitch.set(y, pitch);
  }
  return rowPitch;
}

export function switchFinish(item: DeviceCatalogItem) {
  const model = (item.modelTag || item.name).toUpperCase();
  const catalyst = model.match(/(?:WS-C|C)(\d{4})/i)?.[1];
  if (/NEXUS|^N[239]K/.test(model)) return { family: 'Nexus '+(model.startsWith('N3K')?'3000':'9000'), base:'#333a40', accent:'#8ab2bc', light:false };
  if (/CBS/.test(model)) return { family:'Business 350', base:'#e1e6e8', accent:'#268bb0', light:true };
  if (item.category === 'compact') return { family:'Catalyst '+(catalyst ?? ''), base:'#e1e4e4', accent:'#2b7b91', light:true };
  if (/^(29|35|37)/.test(catalyst ?? '')) return { family:'Catalyst '+catalyst, base:'#586971', accent:'#90c5c9', light:false };
  if (catalyst === '1000') return { family:'Catalyst 1000', base:'#a4adb0', accent:'#184d62', light:true };
  if (catalyst === '9500') return { family:'Catalyst 9500', base:'#899497', accent:'#294f64', light:true };
  if (catalyst === '3850') return { family:'Catalyst 3850', base:'#aab7bd', accent:'#267584', light:true };
  if (catalyst === '9200') return { family:'Catalyst 9200', base:'#c1cdd2', accent:'#197892', light:true };
  return { family:catalyst ? 'Catalyst '+catalyst : item.name, base:'#d2d3d6', accent:'#385b6a', light:true };
}

export function paintPlate(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  item: DeviceCatalogItem, ports: ResolvedDevicePort[], pitch: Map<number,number>, units = 1, includeFront = true, rear = false
): number {
  const box = (x:number,y:number,w:number,h:number,color:string | CanvasGradient) => {
    ctx.fillStyle = color;
    ctx.fillRect(x,y,w,h);
  };
  const shade = (y:number,h:number,...colors:string[]) => {
    const gradient = ctx.createLinearGradient(0,y,0,y+h);
    colors.forEach((color,i) => gradient.addColorStop(i/(colors.length-1),color));
    return gradient;
  };
  const text = (s:string,x:number,y:number,size:number,color:string,width:number) => {
    ctx.font = 'bold '+size+'px Arial';
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(s,x,y,width);
  };
  const disk = (x:number,y:number,r:number,c:string | CanvasGradient) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fill();
  };
  const style = switchFinish(item);
  const patch = item.category === 'patch' || item.category === 'patch-panel';
  const duct = item.category === 'organizer';
  const silver = !duct && !patch && style.light;
  const ink = silver ? '#16191c' : '#f2f6fc';
  const edge = silver ? '#f8fafc' : '#60656b';
  box(0,0,528,32*units,'#07090b');
  for (let u=0;u<units;u++) {
    ctx.save();
    ctx.translate(0,u*32);
    for (const x of [0,504]) {
      box(x+1,0,22,32,shade(0,32,'#67686c','#2e3137','#646973','#30343c'));
      for (const y of [2,24]) {
        box(x+8,y,8,6,'#aeb3bc');
        box(x+8.4,y+.3,7.2,5.3,'#080b0e');
      }
      const metal = ctx.createRadialGradient(x+10,14,0,x+12,16,6);
      metal.addColorStop(0,'#fff');
      metal.addColorStop(.75,'#83868a');
      metal.addColorStop(1,'#2b2b2d');
      disk(x+12.4,16.8,6.8,'#05080ba1');
      disk(x+12,16,6.4,'#08090b');
      disk(x+12,16,5.98,shade(10,12,'#fafafa','#808690','#373b43','#dddedf'));
      disk(x+12,16,5.38,'#292b30');
      disk(x+12,16,4.96,metal);
      disk(x+12,16,4.13,shade(12,8,'#f4f4f5','#b2b5b8','#626367','#b2b6be'));
      ctx.save();
      ctx.translate(x+12,16);
      ctx.rotate(x ? .21 : -.14);
      for (let arm=0;arm<4;arm++) {
        box(-.82,-3.08,1.64,3.2,'#f1f0ed');
        box(-.78,-2.86,1.56,3.04,'#434348');
        box(-.54,-2.48,1.08,2.65,'#17181b');
        ctx.rotate(Math.PI/2);
      }
      disk(0,0,.92,'#17181b');
      ctx.restore();
    }
    ctx.restore();
  }
  ctx.scale(1,units);
  if (rear) return paintRear(ctx,item,ports);
  const body = silver
    ? shade(0,32,'#fafbff','#b3b6bd','#dadde2','#f2f3f5','#c4c6cd','#a6a9b0','#dfe1e6')
    : shade(0,32,'#51545a','#25282b','#17191c','#33373c');
  box(24,.6,480,30.8,body);
  if (!duct && !patch) {
    box(24,1,480,29.8,style.base+(silver?'80':'af'));
    box(24.5,1.6,1.8,28.8,style.accent);
  }
  box(24,.7,480,.35,edge);
  box(24,30.9,480,.3,edge);
  // Brushed finish is baked once per model. A deterministic sequence prevents shimmer.
  const sheen = ctx.createLinearGradient(24,0,504,38);
  ['#10162345','#ffffff48','#10182724','#ffffff36','#05091826','#ffffff34','#11141d38'].forEach((c,i,colors)=>sheen.addColorStop(i/(colors.length-1),c));
  box(24,1,480,30,sheen);
  let seed=73;
  const noise=()=> (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
  for (const tint of ['#ffffff26','#10121a20']) {
    ctx.fillStyle=tint;
    for (let i=0;i<460;i++) {
      ctx.fillRect(25+noise()*421,1.25+noise()*29.2,5+noise()*51,.24);
    }
  }
  // Rolled edge, reflection and the occlusion under the lower return.
  if (!duct) {
    box(24,1,480,1.26,shade(1,1.26,'#ffffffeb','#ffffff55','#0e152228','#090e1600'));
    box(24,29.35,480,1.65,shade(29.35,1.65,'#07091200','#07091254','#ffffff66','#070912aa'));
    for(const x of [24,500]) {
      const lip=ctx.createLinearGradient(x,0,x+4,0);
      lip.addColorStop(0,x===24?'#07091165':'#090b1200');
      lip.addColorStop(.5,'#ffffff48');
      lip.addColorStop(1,x===24?'#090b1200':'#07091185');
      box(x,1,4,30,lip);
    }
  }
  box(24,1,480,.36,'#ffffffbd');
  box(24,1.38,480,.34,'#10172031');
  box(24,29.96,480,.26,'#ffffff50');
  for (const x of [25,501.6]) {
    box(x,1.6,.57,28.3,'#00000055');
    box(x+.55,1.6,.52,28.3,'#ffffff64');
  }
  box(24,30.3,480,.45,'#00000040');
  box(24,1,.55,30,edge);
  box(503.3,1,.55,30,'#00000073');
  let labelWidth = 0;
  if (duct) {
    paintOrganizer(ctx,item,false);
    if (includeFront) paintOrganizer(ctx,item,true);
  } else {
    const margin = ports.reduce((m,p)=>Math.min(m,p.x-40),440);
    if (margin > 23) {
      const panel = Math.min(margin,116);
      const brand = Math.min(panel,70);
      const cx = 29+brand/2;
      if (!patch) {
        if (/^cisco\b/i.test(item.manufacturer)) {
          const step=Math.min(3.1,(brand-4)/9);
          ctx.save();
          ctx.lineCap='round';
          ctx.lineWidth=step*.42;
          ctx.strokeStyle=ink;
          ctx.beginPath();
          [1,2.35,3.8,2.35,1,2.35,3.8,2.35,1].forEach((h,i)=>{
            const x=cx+(i-4)*step;
            ctx.moveTo(x,4.15-h/2);
            ctx.lineTo(x,4.15+h/2);
          });
          ctx.stroke();
          ctx.restore();
          text('C I S C O',cx,9.1,5.1,ink,brand-3);
          text(style.family,cx,15,5.45,ink,brand-3);
        } else {
          text((item.manufacturer || '').toUpperCase(),cx,6,6.5,ink,brand-3);
          text(style.family,cx,14,6,ink,brand-3);
        }
      }
      labelWidth = brand;
      ctx.beginPath();
      ctx.roundRect(29,19,brand,10,1.45);
      ctx.fillStyle=shade(19,10,'#24262b','#0a0c10','#16191f');
      ctx.fill();
      ctx.strokeStyle=silver?'#ffffffbb':'#717984';
      ctx.lineWidth=.25;
      ctx.stroke();
      if (!patch && margin > brand + 13) {
        const start = Math.max(brand+(margin >= 108 ? 53 : 34),margin-17);
        ctx.beginPath();
        for (let row=0;row<7;row++) {
          for (let x=start;x<margin+5;x+=4.2) {
            const center = x + row%2*2.1;
            for (let side=0;side<6;side++) {
              const a = side*Math.PI/3;
              const vx = center+Math.sin(a)*2.15, vy = 5+row*3.6+Math.cos(a)*2.15;
              if (side===0) ctx.moveTo(vx,vy); else ctx.lineTo(vx,vy);
            }
            ctx.closePath();
          }
        }
        ctx.lineWidth=.54;
        ctx.strokeStyle=silver?'#ffffffeb':'#818891';
        ctx.stroke();
        ctx.fillStyle=shade(3,26,'#020305','#11151b','#040609');
        ctx.fill();
      }
    }
    // Use the original port centers. A recessed cage unifies each six-column bank.
    if (!patch && margin <= 23 && margin >= 6) {
      ctx.save();
      ctx.translate(30+margin/2,16);
      ctx.rotate(-Math.PI/2);
      text(item.manufacturer.toUpperCase(),0,0,4,ink,24);
      ctx.restore();
    }
    if (!patch && margin >= 108) {
      const x=labelWidth+36;
      box(x,4,13,24,'#151b1e');
      for (let led=0;led<4;led++) {
        disk(x+3.4,7+led*3.5,1.1,'#717c75');
        box(x+6,6.6+led*3.5,4,.6,'#8e9899');
      }
      disk(x+6.5,23,3.1,'#737b7e');
      disk(x+6.5,23,2.15,'#333b3c');
    }
    const copperPorts = ports.filter(p => p.type === 'rj45');
    if (copperPorts.length === 24 || copperPorts.length === 48) {
      const columns = [...new Set(copperPorts.map(p => p.x))].sort((a,b)=>a-b);
      if (columns.length % 6 === 0) {
        const rail = patch ? shade(9,14,'#040608','#313338','#0b0c0d') : shade(6,20,'#54575a','#a4a6a9','#4d5055','#888b8e');
        for (let i=0;i<columns.length;i+=6) {
          const x = columns[i]! - 5.1;
          const width = columns[i+5]! - columns[i]! + 10.2;
          const y = patch ? 9.5 : 6.5;
          box(x,y,width,32-2*y,'#141517');
          box(x+.25,y+.35,width-.5,31.3-2*y,rail);
        }
      }
    }
    const strips=patch ? patchStrips(ports) : [];
    for (const {left,width,dividers} of strips) {
      box(left,2.1,width,6.4,shade(2.1,6.4,'#c7cdd1','#f0f3f5','#e5e9ec'));
      for (const x of dividers) box(x-.12,2.45,.24,5.7,'#b5bcc2');
    }
    // A QSFP cage has its own pitch even when aligned to a dense SFP row.
    const byRow = [...ports].sort((a,b)=>a.y-b.y || a.x-b.x);
    const rim = shade(0,32,'#f3f4f6','#737983','#e2e4e8');
    for (let i=0; i<byRow.length; i++) {
      const p = byRow[i]!;
      const {x,y} = p;
      const copper = p.type.toLowerCase()==='rj45';
      const left = byRow[i-1], right = byRow[i+1];
      const spacing = copper ? pitch.get(p.yPct) ?? Infinity : Math.min(
        left?.y === y ? x-left.x : Infinity, right?.y === y ? right.x-x : Infinity,
        (x-24)*2, (504-x)*2
      );
      const wide = p.type.toLowerCase().startsWith('qsfp');
      const w = copper ? rj45Width(spacing) : Math.min(wide ? 18 : 13.5,spacing*.94);
      const h = socketHeight(w,y);
      if (w < 3 || h < 3) continue;
      const l=x-w/2, t=y-h/2;
      box(l-.3,t-.25,w+.6,h+.5,'#151619');
      box(l,t,w,h,copper ? shade(t,h,'#8e9295','#d9dadb','#7b8085','#e3e3e4') : rim);
      box(l+.55,t+.55,w-1.1,h-1.1,shade(t,h,'#060608','#181a1c','#050506'));
      if (copper) {
        const flip = y>16;
        const contactY = flip?t+.9:t+h-2.95;
        const lens = lampOffset(w,h,flip);
        const ledY = y+lens.lampY-.655;
        const gold = shade(contactY,2.3,'#634421','#efc361','#fff5b7','#9b641e','#583608');
        box(l+.65,t+.7,w-1.3,h-1.4,shade(t,h,'#070708','#222326','#060607'));
        box(l+1.1,t+1.45,w-2.2,h-2.9,'#040506');
        for (let i=0;i<8;i++) {
          const px=l+w*(.184+i*.084);
          box(px,contactY,w*.048,2.25,gold);
        }
        box(x-1.5,ledY,3,1.35,'#030304');
        if (!patch) {
          for (const lx of [x+lens.lampX-1.07,x-lens.lampX-1.07]) {
            box(lx,ledY,2.15,1.35,'#080a0a');
            box(lx+.16,ledY+.13,1.82,1.05,shade(ledY,1.2,'#52605d','#132022','#293333'));
          }
        }
      } else {
        box(l+1,t+1,w-2,1.2,'#6e7379');
        box(l+1,t+h-2,w-2,1,'#bdc3ca');
        box(l+1.4,t+2.3,w-2.8,h-4.6,shade(t,h,'#22282b','#070a0c','#171d20'));
        box(l+1.2,t+.95,w-2.4,.45,'#fafbfc');
        box(l+.7,t+1.2,.45,h-2.4,'#afb3b5');
        if (wide) {
          box(l+1.3,t+h-2,w-2.6,1.1,style.accent);
          for (let j=0;j<4;j++) box(x-3.4+j*2,t+h-3.2,.9,.75,'#bba36b');
        }
      }
      const digits = portNumber(p.name);
      const free = y<=16 ? t : 32-t-h;
      if (digits && free>2.6) {
        const offset = (free + (patch ? 0 : .88))/2;
        const cy = strips.length ? 5.3 : y<=16 ? offset : 32-offset;
        if (patch && !strips.length) {
          const band=Math.min(6.2,free-.4);
          box(l,cy-band/2,w,band,'#e6e9ed');
        }
        const scale = Math.min(1.04,(free-(patch ? 1.1 : 1.76))/4.68,(w-.6)/5.6);
        ctx.beginPath();
        drawDigits(ctx,digits,x,cy-2*scale,scale);
        ctx.lineWidth=.68*scale;
        ctx.lineCap='butt';
        ctx.strokeStyle=patch || silver ? '#020508' : '#fafcff';
        ctx.stroke();
      }
    }
  }
  return labelWidth;
}
