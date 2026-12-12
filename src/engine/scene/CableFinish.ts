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
  const diameter=width+1.15;
  stroke(diameter+1.1,0x02060c,.43,.73);
  stroke(diameter+.36,0x02060c,.86,.18);
  stroke(diameter,color,1,0);
  stroke(diameter*.89,0x020915,.48,.14);
  stroke(diameter*.72,color,1,-.19);
  stroke(diameter*.42,0xffffff,.17,-.36);
  stroke(diameter*.14,0xffffff,.59,-.58);

}

export function drawCablePlugs(g:Graphics,data:CableRenderBatchData,ids:readonly number[],color:number):void {
  const {vertices,vertexOffsets,vertexCounts}=data;
  // One set of paths per color for the molded bodies, transparent clips and ribbed boots.
  // Use the first segment to orient the strain relief, including direct routes.
  type Plug={x:number;y:number;dx:number;dy:number};
  const plugs:Plug[]=[];
  const rj45:Plug[]=[];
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
      if (socket?.lampY!==undefined) lamps.push({x:x-3.7,y:y+socket.lampY});
    }
  }
  if (!plugs.length) return;
  let targets=plugs;
  const band = (from:number,to:number,w1:number,w2:number,shift=0) => {
    for (const {x,y,dx,dy} of targets) {
      const a = shift-w1/2, b = shift+w1/2, c = shift+w2/2, d = shift-w2/2;
      g.moveTo(x+dx*from-dy*a,y+dy*from+dx*a)
        .lineTo(x+dx*from-dy*b,y+dy*from+dx*b)
        .lineTo(x+dx*to-dy*c,y+dy*to+dx*c)
        .lineTo(x+dx*to-dy*d,y+dy*to+dx*d).closePath();
    }
  };
  band(-3.6,3.6,7.6,7.6);
  g.fill({color:0x090c11,alpha:.86});
  band(-3.25,.8,6.8,6.8);
  g.fill({color:0xbed3df,alpha:.78});
  band(-3.15,-.75,3.6,3.6);
  g.fill({color:0x536470});
  band(-2.9,-2.25,3,3);
  g.fill({color:0xffffff,alpha:.82});
  band(-1.85,2.6,7.1,7.1);
  band(2.6,4.3,7.1,4.6);
  band(4.3,8,4.6,3.5);
  g.fill({color});
  band(-1.85,2.6,1.3,1.3,2.85);
  band(2.6,4.3,7,4.6);
  band(4.3,8,.85,.52,1.45);
  g.fill({color:0x050b19,alpha:.54});
  band(-1.7,2.55,1.4,1.4,-2.5);
  band(2.6,4.2,1.45,.8,-1.7);
  band(4.3,8,.72,.46,-.85);
  g.fill({color:0xffffff,alpha:.27});
  for (let j=0;j<4;j++) {
    const y=4.25+j*.95,w=4.95-j*.35;
    band(y,y+.47,w,w-.2);
  }
  g.fill({color:0x03132a,alpha:.68});
  band(-1.74,-1.44,6.7,6.7);
  band(-1.43,2.45,.32,.32,-3.05);
  for (let j=0;j<4;j++) {
    const y=4.76+j*.95,w=4.45-j*.35;
    band(y,y+.17,w,w-.14,-.14);
  }
  g.fill({color:0xffffff,alpha:.58});
  if (rj45.length) {
    targets=rj45;
    // Eight recessed gold contacts, polycarbonate shell and raised locking tab.
    band(-3.37,-1.68,6.45,6.45);
    g.fill({color:0x172833,alpha:.9});
    for (let j=0;j<8;j++) band(-3.18,-1.87,.36,.36,(j-3.5)*.72);
    g.fill(0xe8b754);
    band(-3.42,-1.62,6.88,6.88);
    band(-1.55,1.48,3.35,2.8);
    g.fill({color:0xdcf5ff,alpha:.34});
    band(-1.38,1.12,2.7,2.18);
    band(1.39,1.8,2.84,2.84);
    g.fill({color:0x0a2237,alpha:.53});
    band(-3.42,-3.15,6.54,6.54);
    band(-1.48,-1.19,3.26,3.26);
    band(-1.1,1.2,.35,.22,-1.13);
    band(1.08,1.39,2.82,2.82);
    g.fill({color:0xf2feff,alpha:.84});
  }
  if (lamps.length) {
    for (const p of lamps) g.rect(p.x-1.24,p.y-.83,2.48,1.66);
    g.fill(0x0b2119);
    for (const p of lamps) g.rect(p.x-.95,p.y-.53,1.9,1.06);
    g.fill(0x68ef47);
    for (const p of lamps) g.rect(p.x-.78,p.y-.45,1.2,.32);
    g.fill(0xe6ffac);
  }
}
