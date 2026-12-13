import type {Graph,Vertex,Edge} from '../../core/domain/topology';
import type {Room,Footprint} from '../../core/domain/floorPlan';
import type {ProjectV3} from '../../core/persistence/schemas';

export type Point={x:number;y:number};
export type Box=Point&{w:number;h:number};
export type Node=Box&{id:string;title:string;vertex?:Vertex;foot?:Footprint;used:number;links:number};
export type Wire={a:Node;b:Node;edge:Edge;path:Path2D;label:Point;bounds:Box};
export interface Drawing{nodes:Node[];wires:Wire[];bounds:Box;room?:Room}
export const scale=.1; // 100 world units per metre
export const middle=(n:Box)=>({x:n.x+n.w/2,y:n.y+n.h/2});
export function bounds(nodes:Box[]):Box{
  let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity;
  for(const n of nodes){x=Math.min(x,n.x);y=Math.min(y,n.y);r=Math.max(r,n.x+n.w);b=Math.max(b,n.y+n.h);}
  return nodes.length?{x,y,w:r-x,h:b-y}:{x:0,y:0,w:600,h:400};
}
export function wire(a:Node,b:Node,edge:Edge):Wire{
  let p=middle(a),q=middle(b);
  const path=new Path2D();
  const vertical=Math.abs(q.y-p.y)>a.h;
  const sign=vertical?Math.sign(q.y-p.y):Math.sign(q.x-p.x);
  const label={x:(p.x+q.x)/2,y:(p.y+q.y)/2};
  if(a.foot){
    path.moveTo(p.x,p.y);path.lineTo(q.x,q.y);
  }else if(a===b){
    path.moveTo(p.x-26,a.y);
    path.bezierCurveTo(p.x-34,a.y-56,p.x+34,a.y-56,p.x+26,a.y);
    label.y=a.y-42;
  }else if(vertical&&Math.abs(p.y-q.y)>164){
    // Keep long links in the gutters between columns.
    const lane=p.x+Math.round((label.x-p.x-132)/264)*264+132;
    p.y+=sign*a.h/2;q.y-=sign*b.h/2;
    path.moveTo(p.x,p.y);
    path.bezierCurveTo(p.x,p.y+sign*42,lane,p.y+sign*18,lane,p.y+sign*60);
    path.lineTo(lane,q.y-sign*60);
    path.bezierCurveTo(lane,q.y-sign*18,q.x,q.y-sign*42,q.x,q.y);
    label.x=lane;
    label.y=p.y+sign*78;
    return {a,b,edge,path,label,bounds:bounds([p,q,label].map(v=>({...v,w:0,h:0})))};
  }else if(vertical){
    p.y+=sign*a.h/2;q.y-=sign*b.h/2;
    path.moveTo(p.x,p.y);
    path.bezierCurveTo(p.x,label.y,q.x,label.y,q.x,q.y);
  }else{
    p.x+=sign*a.w/2;q.x-=sign*b.w/2;
    const bow=Math.abs(p.x-q.x)>100?-94:20;
    path.moveTo(p.x,p.y);path.bezierCurveTo(p.x,p.y+bow,q.x,q.y+bow,q.x,q.y);
    label.y+=.75*bow;
  }
  return {a,b,edge,path,label,bounds:{x:Math.min(p.x,q.x)-60,y:Math.min(p.y,q.y)-100,w:Math.abs(q.x-p.x)+120,h:Math.abs(q.y-p.y)+135}};
}
function diagram(nodes:Node[],edges:Edge[],room?:Room):Drawing{
  const lookup=new Map(nodes.map(n=>[n.id,n]));
  const wires:Wire[]=[];
  for(const edge of edges){
    const a=lookup.get(edge.from),b=lookup.get(edge.to);
    if(!a||!b)continue;
    a.links+=edge.paths.length;b.links+=edge.paths.length;
    wires.push(wire(a,b,edge));
  }
  return {nodes,wires,room,bounds:room?{x:0,y:0,w:room.width*scale,h:room.height*scale}:bounds(nodes)};
}

export function layoutNetwork(graph:Graph){
  const nodes:Node[]=[];
  const levels=new Map<number,Vertex[]>();
  for(const v of graph.nodes){
    const group=levels.get(v.level)??[];
    group.push(v);levels.set(v.level,group);
  }
  let row=0;
  const cols=Math.max(3,Math.ceil(Math.sqrt(graph.nodes.length*1.3)));
  const columns=Math.min(cols,Math.max(1,...[...levels.values()].map(group=>group.length)));
  for(const key of [...levels.keys()].sort((a,b)=>a-b)){
    const group=levels.get(key)!;
    group.sort((a,b)=>a.rack.localeCompare(b.rack)||(b.device?.startU??0)-(a.device?.startU??0));
    for(let i=0;i<group.length;i++){
      const vertex=group[i]!;
      const count=Math.min(cols,group.length-Math.floor(i/cols)*cols);
      nodes.push({id:vertex.id,vertex,title:vertex.title,x:(i%cols+Math.floor((columns-count)/2))*264,y:(row+Math.floor(i/cols))*164,
        w:196,h:68,used:0,links:0});
    }
    row+=Math.ceil(group.length/cols);
  }
  return diagram(nodes,graph.links);
}
export function layoutFloor(room:Room,boxes:Footprint[],project:ProjectV3){
  const nodes=boxes.map(foot=>{
    const {rack,x,y,w,h}=foot;
    const used=new Set<number>();
    for(const d of rack.devices)for(let i=0;i<d.uHeight;i++)used.add(d.startU+i);
    return {id:rack.id,title:rack.name,x:x*scale,y:y*scale,w:w*scale,h:h*scale,foot,used:used.size,links:0};
  });
  const links=new Map<string,Edge>();
  for(const c of project.cables){
    if(c.from.rackId===c.to.rackId||c.category==='power')continue;
    const [from,to]=[c.from.rackId,c.to.rackId].sort() as [string,string];
    const key=from+':'+to;
    const edge=links.get(key)??{from,to,paths:[],label:'',color:'#21c6e7'};
    edge.paths.push({a:c.from,b:c.to,cables:[c],vlans:[],channel:'',trunk:false});
    edge.label=String(edge.paths.length);links.set(key,edge);
  }
  return diagram(nodes,[...links.values()],room);
}
