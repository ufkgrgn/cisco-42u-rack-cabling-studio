import { Container, Graphics, Text } from 'pixi.js';
import type { CableRenderBatchData, CableViewportBounds } from './CableBatchRenderer';

// Keep the printed sleeve entirely on a straight run, away from bends and boots.
export function sleevePose(data:CableRenderBatchData,index:number,width:number,view?:CableViewportBounds|null) {
  const start=data.vertexOffsets[index]!*2;
  const last=start+(data.vertexCounts[index]!-1)*2;
  const v=data.vertices;
  let best=0;
  let pose:{x:number;y:number;angle:number}|undefined;
  for (let j=start;j<last;j+=2) {
    const x=v[j]!,y=v[j+1]!,dx=v[j+2]!-x,dy=v[j+3]!-y;
    const length=Math.hypot(dx,dy);
    let lo=j===start ? 10 : 1,hi=length-(j+2===last ? 10 : 1);
    if (hi-lo<width) continue;
    if (view) {
      const vx=dx/length,vy=dy/length;
      if (Math.abs(vx)<.0001) {
        if (x<view.minX || x>view.maxX) continue;
      } else {
        lo=Math.max(lo,((vx>0?view.minX:view.maxX)-x)/vx);
        hi=Math.min(hi,((vx>0?view.maxX:view.minX)-x)/vx);
      }
      if (Math.abs(vy)<.0001) {
        if (y<view.minY || y>view.maxY) continue;
      } else {
        lo=Math.max(lo,((vy>0?view.minY:view.maxY)-y)/vy);
        hi=Math.min(hi,((vy>0?view.maxY:view.minY)-y)/vy);
      }
    }
    const score=(hi-lo)*(Math.abs(dx)>Math.abs(dy)?1.6:1);
    if (hi-lo<width || score<=best) continue;
    best=score;
    const t=Math.max(lo+width/2,Math.min(hi-width/2,length*(length>150 ? .38 : .5)))/length;
    const reverse=dx<0 || (dx===0 && dy>0);
    pose={x:x+dx*t,y:y+dy*t,angle:reverse?Math.atan2(-dy,-dx):Math.atan2(dy,dx)};
  }
  return pose;
}

export class CableSleeve extends Container {
  private paper=this.addChild(new Graphics());
  private print=this.addChild(new Text({text:'',resolution:4,style:{
    fontFamily:'monospace',fontSize:4.6,fontWeight:'bold',fill:0x101820
  }}));
  private size=0;
  private tintCode=-1;

  constructor() {
    super();
    this.print.anchor.set(.5);
    this.visible=false;
    this.eventMode='none';
  }

  place(data:CableRenderBatchData,i:number,caption:string,view:CableViewportBounds|null) {
    const text=caption.replace(/\s+/g,' ').slice(0,13);
    const label=caption.length>13 ? text.slice(0,6)+'…'+caption.slice(-5) : text;
    const color=data.colors[i]!;
    if (label!==this.print.text || color!==this.tintCode) {
      this.tintCode=color;
      this.print.text=label;
      const w=this.size=label.length*2.85+6;
      const l=-w/2;
      this.paper.clear().roundRect(l+.45,-3.3,w,8.2,1).fill({color:0x030608,alpha:.7})
        .roundRect(l,-3.9,w,7.8,.85).fill(0xb5c1c8)
        .rect(l,-3.25,w,5.9).fill(0xf4f6f2)
        .rect(l,-2.9,w,.65).fill(0xffffff)
        .rect(l+.6,-3.65,1,7.2).rect(-l-1.6,-3.65,1,7.2).fill(color);
    }
    const pose=sleevePose(data,i,this.size,view);
    this.visible=!!pose;
    if (!pose) return;
    this.position.set(pose.x,pose.y);
    this.rotation=pose.angle;
  }
}
