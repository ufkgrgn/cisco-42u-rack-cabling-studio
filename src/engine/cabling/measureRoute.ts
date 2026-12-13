import type {CableRouteItem} from './types';

export interface Cabinet {
  id:string; width:number; depth:number; height:number; rowCenter:number;
  leftInset?:number; rightInset?:number;
  pose?:{x:number;y:number;turn:number;room:string};
}
export interface Anchor {
  rack:Cabinet;
  x:number; // from cabinet centre, as viewed from the connected face
  y:number; // height above the lowest mounting unit
  rear:boolean;
  guide?:number;
  recess:number;
}
import type {RouteMetrics} from '../../core/domain/physicalCable';

const halfRail=482.6/2;
function channel(p:Anchor,side:number){
  const inset=side<0?p.rack.leftInset:p.rack.rightInset;
  const half=p.rack.width/2;
  // Midpoint of the gap between the 19" mounting rail and the wall.
  return side*(inset!=null&&inset>=0&&inset<=half?half-inset:Math.min(half,(halfRail+half)/2));
}
function floorPoint(p:Anchor,offset:number){
  const {x,y,turn}=p.rack.pose!;
  const u=p.rack.width/2+(p.rear?-offset:offset);
  const v=p.rear?0:p.rack.depth;
  switch(turn){
    case 1:return [x+p.rack.depth-v,y+u];
    case 2:return [x+p.rack.width-u,y+p.rack.depth-v];
    case 3:return [x+v,y+p.rack.width-u];
    default:return [x+u,y+v];
  }
}
function span(a:Anchor,b:Anchor,ax:number,bx:number,direct:boolean){
  if(a.rack.pose&&b.rack.pose&&a.rack.pose.room===b.rack.pose.room){
    const [x,y]=floorPoint(a,ax),[u,v]=floorPoint(b,bx);
    return direct?Math.hypot(x!-u!,y!-v!):Math.abs(x!-u!)+Math.abs(y!-v!);
  }
  return Math.abs(a.rack.rowCenter+(a.rear?-ax:ax)-b.rack.rowCenter-(b.rear?-bx:bx));
}

// Physical routing follows the same guide/duct choices as the drawing, independent
// of zoom, cabinet canvas gaps, render lanes, bundle staggering and tessellation.
export function measureRoute(a:Anchor,b:Anchor,c:CableRouteItem,sideA:number,sideB:number):RouteMetrics{
  const inter=a.rack.id!==b.rack.id;
  const direct=c.routingStyle==='direct';
  const depthMm=direct?Math.abs(a.recess-b.recess):a.recess+b.recess;
  let horizontalMm=0,verticalMm=0,trayMm=0,trimMm=0,radiusMm=Infinity;
  if(direct){
    horizontalMm=inter?span(a,b,a.x,b.x,true):Math.abs(a.x-b.x);
    verticalMm=Math.abs(a.y-b.y);
    // Direct patch leads have no prescribed intermediate waypoints.
    return {horizontalMm,verticalMm,trayMm,trimMm,depthMm,radiusMm,
      pathMm:Math.hypot(horizontalMm,verticalMm,depthMm)};
  }
  const target=c.minimumBendMm&&c.minimumBendMm>0?c.minimumBendMm:10;
  let entry=c.rowsMm?.[0]??a.guide??a.y,exit=c.rowsMm?.[1]??b.guide??b.y;
  const shared=!inter&&!c.viaSideDuct&&Math.abs(entry-exit)<.01;
  if(!inter&&!shared&&Math.abs(entry-exit)<.01){
    // Separate return legs in a single 1U side organizer.
    const shift=a.y>=b.y?11.1125:-11.1125;
    entry+=shift;exit-=shift;
  }
  const ax=channel(a,sideA),bx=channel(b,sideB);
  const approach=Math.abs(a.y-entry),departure=Math.abs(b.y-exit);
  const left=Math.abs(a.x-ax),right=Math.abs(b.x-bx);
  const turn=(before:number,after:number)=>{
    if(!before||!after)return;
    const r=Math.min(target,before,after);
    radiusMm=Math.min(radiusMm,r);
    trimMm+=(2-Math.PI/2)*r;
  };
  if(shared){
    horizontalMm=Math.abs(a.x-b.x);
    verticalMm=approach+departure;
    turn(approach,horizontalMm/2);turn(horizontalMm/2,departure);
    if(!horizontalMm&&((entry-a.y)*(b.y-exit)<0))radiusMm=0;
  }else{
    horizontalMm=left+right;
    const top=Math.max(a.rack.height,b.rack.height)+(c.trayRiseMm??100);
    const up=inter?top-entry:Math.abs(entry-exit);
    const down=inter?top-exit:0;
    verticalMm=approach+up+down+departure;
    turn(approach,left/2);turn(left/(approach?2:1),up/2);
    turn((inter?down:up)/2,right/(departure?2:1));turn(right/2,departure);
    if(inter){
      trayMm=c.traySpanMm??span(a,b,ax,bx,false);
      turn(up/2,trayMm/2);turn(trayMm/2,down/2);
    }
  }
  return {pathMm:horizontalMm+verticalMm+trayMm+depthMm-trimMm,
    horizontalMm,verticalMm,depthMm,trayMm,trimMm,radiusMm};
}
