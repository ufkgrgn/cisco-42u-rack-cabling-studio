import { Graphics } from 'pixi.js';
import type { CableRenderBatchData } from './CableBatchRenderer';

// All positions are relative to the packed centerline used for picking. No new routing.
export function drawCableJackets(g: Graphics, data: CableRenderBatchData, ids: readonly number[], color: number, width: number): void {
  const {vertices,vertexOffsets,vertexCounts} = data;
  const stroke = (size:number, tint:number, alpha:number, offset:number) => {
    for (const id of ids) {
      const start = vertexOffsets[id]! * 2;
      const end = start + vertexCounts[id]! * 2;
      g.moveTo(vertices[start]! + offset,vertices[start+1]! + offset);
      for (let j=start+2;j<end;j+=2) g.lineTo(vertices[j]! + offset,vertices[j+1]! + offset);
    }
    g.stroke({width:size,color:tint,alpha,cap:'round',join:'round'});
  };
  // Cross-section lighting is baked into the same cached rack batch as the route.
  // Resolve pigment shades once per color bucket. The key light is above
  // and left, independent of the direction of travel along the route.
  const shade=(gain:number,ambient:number)=>{
    const channel=(shift:number)=>Math.min(255,Math.round(((color>>>shift)&255)*gain+ambient));
    return (channel(16)<<16)|(channel(8)<<8)|channel(0);
  };
  const d=width+1.15;
  stroke(d+1.08,0x01050c,.48,.84);
  stroke(d+.12,shade(.37,3),1,.1);
  stroke(d*.86,shade(.79,2),1,-d*.062);
  stroke(d*.61,shade(1.07,9),1,-d*.108);
  stroke(d*.23,shade(.9,76),1,-d*.15);

}

export function drawCablePlugs(g:Graphics,data:CableRenderBatchData,ids:readonly number[],color:number):void {
  const {vertices,vertexOffsets,vertexCounts}=data;
  // One batched set of paths per color for socket shadows, polycarbonate clips, and 5-rib boots.
  // Use the first segment to orient the strain relief, including direct routes.
  type Plug={x:number;y:number;dx:number;dy:number};
  const plugs:Plug[]=[];
  const rj45:Plug[]=[];
  const other:Plug[]=[];
  const lamps:{x:number;y:number}[]=[];
  for (const id of ids) {
    const appearance=data.appearance?.(data.cableIds[id]!);
    const start = vertexOffsets[id]! * 2;
    const last = start + (vertexCounts[id]!-1)*2;
    for (const j of [start,last]) {
      if (j === last && data.continuations?.has(id)) continue;
      const k = j === start ? j+2 : j-2;
      const x = vertices[j]!, y = vertices[j+1]!;
      const dx = vertices[k]! - x, dy = vertices[k+1]! - y;
      const len = Math.hypot(dx,dy);
      if (len <= .01) continue;
      const plug={x,y,dx:dx/len,dy:dy/len};
      plugs.push(plug);
      const socket=j===start ? appearance?.start : appearance?.end;
      if (socket?.copper ?? data.categoryCodes[id]===0) rj45.push(plug);
      else other.push(plug);
      if (socket?.lampY!==undefined) lamps.push({x:x+(socket.lampX??-3.7),y:y+socket.lampY});
    }
  }
  if (!plugs.length) return;
  let targets=plugs;
  const band = (from:number,to:number,w1:number,w2:number,shift=0) => {
    for (const {x,y,dx,dy} of targets) {
      // Keep the lit shoulder on the same side for upward and downward plugs.
      const offset=dx>dy ? -shift : shift;
      const a = offset-w1/2, b = offset+w1/2, c = offset+w2/2, d = offset-w2/2;
      g.moveTo(x+dx*from-dy*a,y+dy*from+dx*a)
        .lineTo(x+dx*from-dy*b,y+dy*from+dx*b)
        .lineTo(x+dx*to-dy*c,y+dy*to+dx*c)
        .lineTo(x+dx*to-dy*d,y+dy*to+dx*d).closePath();
    }
  };
  // A broad shadow and narrower offset glint suggest a crowned rib.
  // Each uses the original four vertices, with no extra material passes.
  // Soft boot cast shadow + recessed socket throat AO
  band(-1.2,2.9,8.2,8.0,.85);
  band(2.9,4.4,8.0,5.8,.85);
  band(4.4,9.4,5.8,4.0,.85);
  g.fill({color:0x02060c,alpha:.48});
  band(-3.95,2.8,7.9,7.6);
  g.fill({color:0x05080d,alpha:.9});

  if (other.length) {
    targets=other;
    band(-3.3,.45,6.8,6.8);
    g.fill({color:0xb8cddb,alpha:.82});
    band(-3.1,-.7,3.8,3.8);
    g.fill({color:0x4b5c69});
    band(-2.9,-2.2,3.2,3.2);
    g.fill({color:0xffffff,alpha:.8});
    targets=plugs;
  }

  // Contoured elastomer collar & 5-rib tapered strain-relief boot
  band(.25,2.85,6.85,7.0);
  band(2.85,4.2,7.0,5.3);
  band(4.2,9.15,5.3,3.25);
  g.fill({color});

  band(.25,2.85,1.15,1.42,2.77);
  band(2.85,4.2,1.4,1.15,2.2);
  band(4.2,9.15,1.17,.72,1.65);
  band(.2,.58,7.1,7.1);
  g.fill({color:0x040a16,alpha:.56});

  band(.45,2.85,1.4,1.55,-2.04);
  band(2.85,4.2,1.55,1.12,-1.86);
  band(4.2,9.15,1.22,.74,-1.2);
  g.fill({color:0xffffff,alpha:.28});

  for (let j=0;j<5;j++) {
    const y=4.25+j*.94,w=5.35-j*.39;
    band(y+.08,y+.48,w,w-.25);
  }
  g.fill({color:0x030d1d,alpha:.67});

  band(.62,.92,6.7,6.7);
  band(.75,2.7,.36,.36,-3.1);
  for (let j=0;j<5;j++) {
    const y=4.72+j*.94,w=4.95-j*.38;
    band(y+.02,y+.26,w*.82,w*.65,-.24);
  }
  g.fill({color:0xffffff,alpha:.54});

  if (rj45.length) {
    targets=rj45;
    // Recessed contact chamber, 8 gold pins, translucent polycarbonate housing & locking latch
    band(-3.65,.25,6.8,6.8);
    g.fill({color:0x0e1822,alpha:.92});
    for (let j=0;j<8;j++) band(-3.45,-1.85,.38,.38,(j-3.5)*.74);
    g.fill(0xeab84d);
    for (let j=0;j<8;j++) band(-3.38,-2.75,.26,.26,(j-3.5)*.74);
    g.fill({color:0xfff3b8,alpha:.88});
    band(-3.68,.3,7.05,6.95);
    band(-2.05,1.55,3.25,2.55);
    g.fill({color:0xd8f3ff,alpha:.32});
    band(-3.45,.15,.55,.55,2.95);
    band(-1.85,1.25,2.75,2.15,.22);
    band(1.35,1.85,2.65,2.55);
    g.fill({color:0x06192a,alpha:.56});
    band(-3.65,-3.35,6.8,6.8);
    band(-3.55,.2,.42,.42,-3.15);
    band(-3.55,.2,.32,.32,3.18);
    band(-2.0,-1.68,3.15,3.15);
    band(-1.68,1.28,.4,.26,-1.12);
    band(1.05,1.42,2.6,2.5);
    g.fill({color:0xf4feff,alpha:.86});
  }
  if (lamps.length) {
    // Two translucent rings in the existing batch, no blur filter or ticker.
    for (const p of lamps) g.rect(p.x-2.2,p.y-1.6,4.4,3.2);
    g.fill({color:0x9aff42,alpha:.11});
    for (const p of lamps) g.rect(p.x-1.7,p.y-1.25,3.4,2.5);
    g.fill({color:0x80ff43,alpha:.34});
    for (const p of lamps) g.rect(p.x-1.24,p.y-.83,2.48,1.66);
    g.fill(0x0b2119);
    for (const p of lamps) g.rect(p.x-.95,p.y-.53,1.9,1.06);
    g.fill(0x86fc30);
    for (const p of lamps) g.rect(p.x-.78,p.y-.45,1.45,.42);
    g.fill(0xf1ffba);
  }
}
