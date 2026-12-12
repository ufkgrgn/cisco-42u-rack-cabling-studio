import {Graphics} from 'pixi.js';
import type {SharedRun} from '../cabling/sharedRuns';

// A split sleeve with exposed conductors and two cyan-edged retaining bands.
// Draw in local coordinates along the run. Leave bends and fan-outs untouched.
export function drawBundle(g:Graphics,run:SharedRun) {
  const {vertical,axis,width,colors}=run;
  const start=run.start+2,end=run.end-2;
  const rect=(x:number,y:number,w:number,h:number,c:number,r=0,alpha=1)=>{
    if (vertical) g.roundRect(axis+y,x,h,w,r);
    else g.roundRect(x,axis+y,w,h,r);
    g.fill({color:c,alpha});
  };
  const top=-width/2;
  rect(start,top-1,end-start,width+2,0x040a11,3);
  rect(start,top,end-start,width,0x23384b,2);
  const count=Math.min(6,Math.max(2,colors.length));
  const pitch=(width-2)/count;
  for(let k=0;k<count;k++){
    const y=top+1+pitch*k;
    const c=colors[Math.floor(k*colors.length/count)]!;
    rect(start+1,y,end-start-2,pitch-.3,c,.4);
    rect(start+2,y+.2,end-start-4,.4,0xffffff,0,.36);
  }
  rect(start+2,top,end-start-4,.7,0x99bed7);
  const distance=end-start;
  const straps=distance<42?1:Math.max(2,Math.ceil(distance/88));
  for(let i=0;i<straps;i++) {
    const x=straps===1?(end+start)/2:start+8+i*(distance-16)/(straps-1);
    rect(x-4,top-2,8,width+4,0x050c15,1.4);
    rect(x-3,top-1,6,width+2,0x32485b,1);
    rect(x-2,top-1,1.4,width+2,0x4fdafa);
    rect(x+.2,top+1,1.8,2,0x97afc6);
  }
}
