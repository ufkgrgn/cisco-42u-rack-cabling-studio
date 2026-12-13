import {Graphics} from 'pixi.js';
import type {SharedRun} from '../cabling/sharedRuns';

// Batched matte charcoal Velcro straps binding shared cable runs.
// Leaves cylindrical cables between straps exposed and preserves bends/fan-outs.
export function drawBundle(g:Graphics,run:SharedRun) {
  if (run.end - run.start <= 4) return;
  const {vertical,axis,width}=run;
  const start=run.start+2,end=run.end-2;
  const distance=end-start;
  const straps=distance<42?1:Math.max(2,Math.ceil(distance/88));
  const positions:number[]=[];
  for(let i=0;i<straps;i++) {
    positions.push(straps===1?(end+start)/2:start+8+i*(distance-16)/(straps-1));
  }
  const addRect=(x:number,y:number,w:number,h:number,r=0)=>{
    if (vertical) g.roundRect(axis+y,x,h,w,r);
    else g.roundRect(x,axis+y,w,h,r);
  };
  const top=-width/2;

  for (const x of positions) addRect(x-4.8,top-1.6,10.6,width+3.4,2.0);
  g.fill({color:0x02050a,alpha:.62});

  for (const x of positions) addRect(x-4.4,top-1.2,8.8,width+2.4,1.5);
  g.fill({color:0x070a0f,alpha:.96});

  for (const x of positions) addRect(x-3.7,top-.6,7.4,width+1.2,1.1);
  g.fill({color:0x1f252e,alpha:1});

  const highlightH=Math.max(1.4,width*.34);
  for (const x of positions) addRect(x-3.2,top+.1,6.4,highlightH,.7);
  g.fill({color:0x475569,alpha:.36});

  const shadeH=Math.max(1.4,width*.44);
  for (const x of positions) addRect(x-3.4,top+width*.62,6.8,shadeH,.7);
  g.fill({color:0x06090e,alpha:.56});

  for (const x of positions) {
    addRect(x-1.8,top-.2,.7,width+.4,0);
    addRect(x+1.1,top-.2,.7,width+.4,0);
    addRect(x-2.4,top+.6,4.8,1.3,.4);
  }
  g.fill({color:0x0a0e15,alpha:.68});

  for (const x of positions) {
    addRect(x-3.3,top-.45,.55,width+.9,0);
    addRect(x-2.2,top+.4,4.4,.4,0);
  }
  g.fill({color:0xcbd5e1,alpha:.2});
}
