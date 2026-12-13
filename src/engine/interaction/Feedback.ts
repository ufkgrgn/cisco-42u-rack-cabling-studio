import {Graphics} from 'pixi.js';
import type {PackedCableGeometry} from '../cabling/types';

// No persistent ticker. Each effect owns at most one outstanding frame.
export function transition(ms:number,paint:(progress:number)=>void) {
  if (typeof requestAnimationFrame==='undefined' || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    paint(1);
    return ()=>{};
  }
  const start=performance.now();
  let frame=0;
  function tick(now:number) {
    const t=Math.min(1,Math.max(0,(now-start)/ms));
    paint(t);
    if(t<1)frame=requestAnimationFrame(tick);
  }
  tick(start);
  return ()=>{cancelAnimationFrame(frame);paint(1);};
}

export function runPulse(data:PackedCableGeometry,id:string,light:Graphics,dirty:()=>void) {
  const index=data.cableIds.indexOf(id);
  const n=data.vertexCounts[index]??0;
  if(n<2)return;
  const start=data.vertexOffsets[index]!*2;
  const v=data.vertices;
  const lengths=new Float64Array(n);
  for(let i=1;i<n;i++){
    const j=start+i*2;
    lengths[i]=lengths[i-1]!+Math.hypot(v[j]!-v[j-2]!,v[j+1]!-v[j-1]!);
  }
  if(!lengths[n-1])return;
  let i=1;
  return transition(550,t=>{
    light.visible=t<1;
    if(t<1){
      const distance=lengths[n-1]!*t;
      while(i<n-1 && lengths[i]!<=distance)i++;
      const j=start+i*2;
      const u=(distance-lengths[i-1]!)/(lengths[i]!-lengths[i-1]!);
      light.position.set(v[j-2]!+(v[j]!-v[j-2]!)*u,v[j-1]!+(v[j+1]!-v[j-1]!)*u);
      light.alpha=Math.min(1,t*10,(1-t)*8);
    }
    dirty();
  });
}
