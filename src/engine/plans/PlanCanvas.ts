import {conflict,snap,type Footprint} from '../../core/domain/floorPlan';
import {middle,scale,type Drawing,type Node,type Wire,type Point,type Box} from './layout';
import {colors,paint} from './paint';

export interface PlanState{
  drawing:Drawing;selected:string;edge?:Wire;showLinks:boolean;invalid:Set<string>;
  pick:(node?:Node,edge?:Wire)=>void;
  move:(box:Footprint)=>void;
  open:(node:Node)=>void;
  info:(text:string)=>void;
}
type Gesture={node?:Node;start:Point;pan:Point;drag:boolean;pointer:number};
export class PlanCanvas{
  private cam={x:0,y:0,z:1};
  private width=0;
  private height=0;
  private ratio=1;
  private frame=0;
  private hover='';
  private pointerEdge?:Wire;
  private ghost?:Node;
  private problem='';
  private drag?:Gesture;
  private pointers=new Map<number,Point>();
  private signal=new AbortController();
  private resize:ResizeObserver;
  private theme:MutationObserver;
  private palette:ReturnType<typeof colors>;
  private ctx:CanvasRenderingContext2D;

  constructor(private canvas:HTMLCanvasElement,private state:PlanState,private zoomBadge:HTMLElement){
    this.ctx=canvas.getContext('2d')!;
    this.palette=colors(canvas);
    this.theme=new MutationObserver(()=>{this.palette=colors(canvas);this.invalidate();});
    this.theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','class']});
    this.resize=new ResizeObserver(()=>{
      const w=canvas.clientWidth,h=canvas.clientHeight;
      if(w<1||h<1)return;
      const first=this.width===0;
      this.ratio=window.devicePixelRatio||1;
      canvas.width=Math.round(w*this.ratio);canvas.height=Math.round(h*this.ratio);
      this.cam.x+=(w-this.width)/2;this.cam.y+=(h-this.height)/2;
      this.width=w;this.height=h;
      if(first)this.fit();else this.invalidate();
    });
    this.resize.observe(canvas);
    const opts={signal:this.signal.signal};
    canvas.addEventListener('wheel',e=>{
      e.preventDefault();
      if(!this.drag)this.zoom(Math.exp(-Math.max(-240,Math.min(240,e.deltaY*(e.deltaMode?16:1)))*.0018),e.offsetX,e.offsetY);
    },{...opts,passive:false});
    canvas.addEventListener('pointerdown',this.down,opts);
    canvas.addEventListener('pointermove',this.motion,opts);
    canvas.addEventListener('pointerup',this.up,opts);
    canvas.addEventListener('pointercancel',this.cancel,opts);
    canvas.addEventListener('lostpointercapture',e=>{if(this.pointers.has(e.pointerId))this.cancel();},opts);
    canvas.addEventListener('pointerleave',()=>{this.hover='';this.pointerEdge=undefined;this.invalidate();},opts);
    canvas.addEventListener('dblclick',e=>{
      const target=this.hit(this.world(e));
      if(target)this.state.open(target);else this.fit();
    },opts);
    canvas.addEventListener('keydown',e=>{
      if(e.key==='Escape'){this.cancel();this.state.pick();}
      if(e.key==='0')this.fit();
      if(e.key==='+'||e.key==='=')this.zoom(1.25);
      if(e.key==='-')this.zoom(.8);
    },opts);
    window.addEventListener('blur',this.cancel,opts);
  }
  update(state:PlanState){
    if(this.state.drawing!==state.drawing){
      this.cancel();this.hover='';this.pointerEdge=undefined;
    }
    this.state=state;this.invalidate();
  }
  destroy(){this.signal.abort();this.theme.disconnect();this.resize.disconnect();cancelAnimationFrame(this.frame);}
  fit(box:Box=this.state.drawing.bounds){
    const {width:w,height:h}=this;
    if(!w||!h)return;
    this.cam.z=Math.max(.001,Math.min(box===this.state.drawing.bounds?1.65:3.5,Math.max(1,w-100)/box.w,Math.max(1,h-140)/box.h));
    const p=middle(box);
    this.cam.x=w/2-p.x*this.cam.z;this.cam.y=h/2-p.y*this.cam.z;
    this.invalidate();
  }
  zoom(factor:number,x=this.width/2,y=this.height/2){
    const cam=this.cam,next=Math.max(.001,Math.min(8,cam.z*factor));
    cam.x=x-(x-cam.x)*next/cam.z;cam.y=y-(y-cam.y)*next/cam.z;cam.z=next;
    this.invalidate();
  }
  private invalidate(){
    if(this.frame)return;
    this.frame=requestAnimationFrame(()=>{
      this.frame=0;
      const s=this.state;
      let bad=s.invalid;
      if(this.ghost){
        bad=new Set(bad);
        if(this.problem)bad.add(this.ghost.id);else bad.delete(this.ghost.id);
      }
      paint(this.ctx,this.palette,s.drawing,this.cam,this.width,this.height,this.ratio,
        s.selected,this.hover,this.pointerEdge??s.edge,this.ghost,bad,s.showLinks);
      const value=Number((this.cam.z*100).toFixed(1))+'%';
      if(this.zoomBadge.textContent!==value)this.zoomBadge.textContent=value;
    });
  }
  private world(e:MouseEvent){
    return {x:(e.offsetX-this.cam.x)/this.cam.z,y:(e.offsetY-this.cam.y)/this.cam.z};
  }
  private hit(p:Point){
    return this.state.drawing.nodes.find(n=>p.x>=n.x&&p.x<=n.x+n.w&&p.y>=n.y&&p.y<=n.y+n.h);
  }
  private wireAt(p:Point){
    if(!this.state.showLinks)return;
    const tol=6/this.cam.z,c=this.ctx;
    c.save();c.resetTransform();c.lineWidth=tol*2;
    const wires=this.state.drawing.wires;
    const wire=wires.find(w=>{
      const hot=w===this.state.edge||w===this.pointerEdge||w.a.id===(this.hover||this.state.selected)||w.b.id===(this.hover||this.state.selected);
      if(!hot&&(this.cam.z<.65||wires.length>32||this.hover||this.state.selected))return false;
      return Math.abs(w.label.x-p.x)*this.cam.z<=(this.state.drawing.room?14:Math.min(49,8+w.edge.label.length*3))
        &&Math.abs(w.label.y-p.y)*this.cam.z<=9;
    })??wires.find(({path,bounds:b})=>p.x>=b.x-tol&&p.x<=b.x+b.w+tol&&
      p.y>=b.y-tol&&p.y<=b.y+b.h+tol&&c.isPointInStroke(path,p.x,p.y));
    c.restore();
    return wire;
  }
  private down=(e:PointerEvent)=>{
    if(e.button>1)return;
    this.canvas.focus({preventScroll:true});this.canvas.setPointerCapture(e.pointerId);
    const start={x:e.offsetX,y:e.offsetY};
    this.pointers.set(e.pointerId,start);
    this.ghost=undefined;this.problem='';
    this.drag=this.pointers.size===1?{start,pan:{x:this.cam.x,y:this.cam.y},pointer:e.pointerId,drag:false,
      node:e.button===0?this.hit(this.world(e)):undefined}:undefined;
    this.invalidate();
  };
  private motion=(e:PointerEvent)=>{
    const old=this.pointers.get(e.pointerId);
    if(old){
      const next={x:e.offsetX,y:e.offsetY};
      this.pointers.set(e.pointerId,next);
      if(this.pointers.size===2){
        const other=[...this.pointers.values()].find(p=>p!==next)!;
        const dist=(p:Point)=>Math.hypot(other.x-p.x,other.y-p.y);
        this.zoom(Math.max(1,dist(next))/Math.max(1,dist(old)),(old.x+other.x)/2,(old.y+other.y)/2);
        this.cam.x+=(next.x-old.x)/2;this.cam.y+=(next.y-old.y)/2;
        return;
      }
    }
    const d=this.drag;
    if(!d){
      const p=this.world(e),n=this.hit(p),link=n?undefined:this.wireAt(p);
      if(this.hover!==(n?.id??'')||this.pointerEdge!==link){
        this.hover=n?.id??'';this.pointerEdge=link;
        this.canvas.style.cursor=n?.foot?'move':n||link?'pointer':'grab';
        this.invalidate();
      }
      return;
    }
    if(e.pointerId!==d.pointer)return;
    const dx=e.offsetX-d.start.x,dy=e.offsetY-d.start.y;
    if(!d.drag&&Math.hypot(dx,dy)<5)return;
    d.drag=true;
    const room=this.state.drawing.room;
    if(d.node?.foot&&room){
      const f=d.node.foot;
      const x=snap(f.x+dx/this.cam.z/scale),y=snap(f.y+dy/this.cam.z/scale);
      if(this.ghost?.foot?.x===x&&this.ghost.foot.y===y)return;
      const foot={...f,x,y};
      this.ghost={...d.node,x:x*scale,y:y*scale,foot};
      this.problem=conflict(foot,this.state.drawing.nodes.map(n=>n.foot!),room);
      this.state.info((this.problem||'Move')+' · '+x+' / '+y+' mm');
    }else{
      this.cam.x=d.pan.x+dx;this.cam.y=d.pan.y+dy;
      this.canvas.style.cursor='grabbing';
    }
    this.invalidate();
  };
  private up=(e:PointerEvent)=>{
    this.pointers.delete(e.pointerId);
    const d=this.drag;
    if(!d||d.pointer!==e.pointerId)return;
    if(!d.drag)this.state.pick(d.node,d.node?undefined:this.wireAt(this.world(e)));
    else if(this.ghost?.foot&&!this.problem)this.state.move(this.ghost.foot);
    this.drag=undefined;this.ghost=undefined;this.canvas.style.cursor='grab';this.invalidate();
  };
  private cancel=()=>{
    if(this.drag)this.state.info('');
    this.pointers.clear();this.drag=undefined;this.ghost=undefined;this.invalidate();
  };
}
