import { Graphics } from 'pixi.js';
import type { CableRenderBatchData } from './CableBatchRenderer';

// All positions are relative to the packed centerline used for picking. No new routing.
export function drawCableFinish(g: Graphics, data: CableRenderBatchData, ids: readonly number[], color: number, width: number): void {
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
  stroke(width+1.7,0x05080e,.82,.38);
  stroke(width+1,color,1,0);
  stroke(width*.58,0xffffff,.18,-.32);
  stroke(width*.22,0xffffff,.46,-.63);

  // One set of paths per color for the molded bodies, transparent clips and ribbed boots.
  // Use the first segment to orient the strain relief, including direct routes.
  const plugs: {x:number;y:number;dx:number;dy:number}[] = [];
  for (const id of ids) {
    const start = vertexOffsets[id]! * 2;
    const last = start + (vertexCounts[id]!-1)*2;
    for (const j of [start,last]) {
      const k = j === start ? j+2 : j-2;
      const x = vertices[j]!, y = vertices[j+1]!;
      const dx = vertices[k]! - x, dy = vertices[k+1]! - y;
      const len = Math.hypot(dx,dy);
      if (len > .01) plugs.push({x,y,dx:dx/len,dy:dy/len});
    }
  }
  if (!plugs.length) return;
  const band = (from:number,to:number,w1:number,w2:number,shift=0) => {
    for (const {x,y,dx,dy} of plugs) {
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
  band(-1.7,2.6,1.6,1.6,2.65);
  band(2.6,4.4,7,4.4);
  for (let y=4.4;y<8;y+=1) band(y,y+.45,4.6-(y-4)*.3,4.6-(y-4)*.3);
  g.fill({color:0x071322,alpha:.52});
  band(-1.7,2.5,.8,.8,-2.7);
  band(-1.8,-1.3,6.8,6.8);
  for (let y=4.85;y<8;y+=1) band(y,y+.22,4.4-(y-4)*.3,4.4-(y-4)*.3);
  g.fill({color:0xffffff,alpha:.52});
}
