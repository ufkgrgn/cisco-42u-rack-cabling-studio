import type {PackedCableGeometry} from './types';

type Geometry=Pick<PackedCableGeometry,'vertices'|'vertexOffsets'|'vertexCounts'|'colors'|'rackIds'|'cableIds'|'categoryCodes'>;
type Span={axis:number;start:number;end:number;id:string;color:number};
export interface SharedRun {
  rack:string;
  vertical:boolean;
  axis:number;
  start:number;
  end:number;
  width:number;
  ids:string[];
  colors:number[];
}

// Group only parallel, overlapping portions of the routed centerlines. A patch
// lead can share a horizontal guide with one group and a rail with another.
export function sharedRuns(data:Geometry,eligible:(id:string)=>boolean):SharedRun[] {
  const runs:SharedRun[]=[];
  const lanes=new Map<string,{rack:string;vertical:boolean;spans:Span[]}>();
  const v=data.vertices;
  data.cableIds.forEach((id,i)=>{
    if (!eligible(id)) return;
    const rack=data.rackIds[i]!;
    const off=data.vertexOffsets[i]!*2;
    const stop=off+data.vertexCounts[i]!*2;
    for (let j=off+2;j<stop;j+=2) {
      const x=v[j-2]!,y=v[j-1]!,dx=v[j]!-x,dy=v[j+1]!-y;
      const vertical=Math.abs(dx)<.25;
      if (!vertical && Math.abs(dy)>=.25) continue;
      // Leave port drops exposed, even if two stacked ports share an X coordinate.
      if (vertical && (Math.abs(x-v[off]!)<.5 || Math.abs(x-v[stop-2]!)<.5)) continue;
      const len=vertical?dy:dx;
      if (Math.abs(len)<24) continue;
      const key=rack+'|'+data.categoryCodes[i]+'|'+vertical;
      let lane=lanes.get(key);
      if (!lane) lanes.set(key,lane={rack,vertical,spans:[]});
      const a=vertical?y:x;
      lane.spans.push({id,axis:vertical?x:y,start:Math.min(a,a+len),end:Math.max(a,a+len),color:data.colors[i]!});
    }
  });
  for (const {rack,vertical,spans} of lanes.values()) {
    spans.sort((a,b)=>a.axis-b.axis);
    for (let i=0;i<spans.length;) {
      const base=spans[i]!.axis;
      let j=i+1;
      while(j<spans.length && spans[j]!.axis-base<=12) j++;
      const band=spans.slice(i,j).sort((a,b)=>a.start-b.start);
      i=j;
      for (let n=0;n<band.length;) {
        const first=band[n++]!;
        let {start,end}=first,lo=first.axis,hi=lo;
        const members=new Map([[first.id,first]]);
        while(n<band.length && band[n]!.start<=end-22) {
          const next=band[n++]!;
          if (members.has(next.id)) continue;
          members.set(next.id,next);
          start=next.start;
          end=Math.min(end,next.end);
          lo=Math.min(lo,next.axis);
          hi=Math.max(hi,next.axis);
        }
        if (members.size<2) continue;
        runs.push({rack,vertical,start,end,axis:(lo+hi)/2,width:Math.max(8,hi-lo+5),
          ids:[...members.keys()],colors:[...members.values()].sort((a,b)=>a.axis-b.axis).map(m=>m.color)});
      }
    }
  }
  return runs.sort((a,b)=>b.ids.length-a.ids.length || b.end-b.start-(a.end-a.start));
}
