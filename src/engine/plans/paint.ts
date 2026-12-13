import {wire,type Drawing,type Point,type Node,type Box} from './layout';

type Ctx=CanvasRenderingContext2D;
export interface Camera extends Point {z:number}
export function colors(canvas:HTMLCanvasElement){
  const style=getComputedStyle(canvas);
  const get=(v:string)=>style.getPropertyValue('--'+v).trim();
  return {bg:get('bg-inset'),panel:get('bg-surface'),high:get('bg-elevated'),ink:get('text-primary'),
    muted:get('text-muted'),line:get('border-color'),accent:get('accent'),danger:get('status-danger')};
}
type Theme=ReturnType<typeof colors>;
function rect(c:Ctx,x:number,y:number,w:number,h:number,r:number,fill:string,stroke?:string){
  c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=fill;c.fill();
  if(stroke){c.strokeStyle=stroke;c.stroke();}
}
function label(c:Ctx,value:string,x:number,y:number,size:number,color:string,max:number,bold=false){
  c.font=(bold?'600 ':'')+size+'px "Segoe UI",sans-serif';
  c.fillStyle=color;
  let text=value;
  if(c.measureText(text).width>max){
    text=text.slice(0,Math.floor(max/size*1.8));
    while(text.length&&c.measureText(text+'…').width>max)text=text.slice(0,-1);
    text+='…';
  }
  c.fillText(text,x,y);
}
function equipment(c:Ctx,n:Node,t:Theme,active:boolean,z:number){
  const {x,y,w,h,vertex:v}=n;
  if(!v)return;
  const tone=v.level===0?t.accent:v.level===1?'#36c8a3':v.level===3?'#eaa949':'#ab91f4';
  rect(c,x,y,w,h,9,active?t.high:t.panel,active?t.accent:t.line);
  rect(c,x+10,y+11,3,h-22,1,tone);
  if(z<.24)return;
  c.textAlign='left';
  label(c,v.title,x+23,y+20,14,t.ink,w-32,true);
  if(z<.47)return;
  label(c,v.subtitle,x+23,y+39,11.5,t.muted,w-33);
  label(c,v.kind.toUpperCase(),x+23,y+55,9.5,tone,103,true);
  c.textAlign='right';
  label(c,n.links+' links',x+w-11,y+55,10,t.muted,58);
}
function cabinet(c:Ctx,n:Node,t:Theme,active:boolean,bad:boolean,z:number){
  const f=n.foot!;
  const {x,y,w,h}=n;
  const color=bad?t.danger:active?t.accent:'#5098b9';
  rect(c,x,y,w,h,2,t.panel,color);
  if(z<.23)return;
  c.save();c.translate(x+w/2,y+h/2);c.rotate(f.turn*Math.PI/2);
  const a=f.rack.widthMm/20,b=f.rack.depthMm/20;
  rect(c,-a+3,-b+3,2*a-6,2*b-6,2,t.high,t.line);
  if(z>.6){
    c.fillStyle=t.line;
    for(let i=-a+8;i<a-5;i+=Math.max(4,a/40)){c.fillRect(i,-b+7,1.6,Math.min(9,b/4));c.fillRect(i,b-16,1.6,8);}
    c.fillStyle=t.muted;
    for(const xx of [-a+4,a-7])for(const yy of [-b+5,b-9])c.fillRect(xx,yy,3,4);
  }
  rect(c,-a+2,b-4,2*a-4,4,1,color);
  c.beginPath();c.moveTo(-4,b+3);c.lineTo(4,b+3);c.lineTo(0,b+7);c.fillStyle=color;c.fill();
  c.restore();
  c.textAlign='center';
  const size=Math.min(12,Math.max(8,12/z));
  label(c,n.title.split(' - ')[0]||n.title,x+w/2,y+h/2-6,size,t.ink,w-8,true);
  label(c,n.used+'/'+f.rack.totalU+'U',x+w/2,y+h/2+7,size*.85,t.muted,w-6);
}
export function paint(c:Ctx,t:Theme,d:Drawing,cam:Camera,width:number,height:number,dpr:number,
  selected:string,hover:string,edge:Drawing['wires'][number]|undefined,ghost:Node|undefined,bad:Set<string>,showLinks:boolean){
  const {x,y,z}=cam;
  const visible=(n:Box)=>n.x*z+x<=width+14&&(n.x+n.w)*z+x>=-14&&n.y*z+y<=height+14&&(n.y+n.h)*z+y>=-14;
  c.setTransform(dpr,0,0,dpr,0,0);c.fillStyle=t.bg;c.fillRect(0,0,width,height);
  c.translate(x,y);c.scale(z,z);c.textBaseline='middle';c.textAlign='center';c.lineWidth=1/z;
  const room=d.room;
  if(room){
    const {w,h}=d.bounds;
    rect(c,0,0,w,h,1,t.panel,t.muted);
    const interval=z>.85?10:z>.22?50:Math.max(100,Math.ceil(.1/z)*100);
    for(const major of [false,true]){
      c.beginPath();
      for(let i=Math.max(0,Math.ceil(-x/z/interval)*interval);i<=Math.min(w,(width-x)/z);i+=interval){
        if((i%100===0)===major){c.moveTo(i,0);c.lineTo(i,h);}
      }
      for(let i=Math.max(0,Math.ceil(-y/z/interval)*interval);i<=Math.min(h,(height-y)/z);i+=interval){
        if((i%100===0)===major){c.moveTo(0,i);c.lineTo(w,i);}
      }
      c.globalAlpha=major?.86:.32;c.strokeStyle=t.line;c.stroke();
    }
    c.globalAlpha=1;c.lineWidth=3/z;c.strokeStyle=t.muted;c.strokeRect(0,0,w,h);c.lineWidth=1/z;
    // Metre ticks stay legible as the user zooms into a row.
    if(z>.48){
      for(let i=Math.max(1,Math.ceil(-x/z/100));i<w/100&&i*100*z+x<=width;i++){
        if(Math.abs(i*100-w/2)*z>46)label(c,String(i),i*100,-11/z,10/z,t.muted,38/z);
      }
      for(let i=Math.max(1,Math.ceil(-y/z/100));i<h/100&&i*100*z+y<=height;i++){
        if(Math.abs(i*100-h/2)*z>42)label(c,String(i),-13/z,i*100,10/z,t.muted,38/z);
      }
    }
    label(c,room.width/1000+' m',w/2,-17/z,12/z,t.muted,160/z,true);
    c.save();c.translate(-18/z,h/2);c.rotate(-Math.PI/2);
    label(c,room.height/1000+' m',0,0,12/z,t.muted,160/z,true);c.restore();
  }else{
    const gap=24*Math.pow(2,Math.ceil(Math.log2(.7/z)));
    c.fillStyle=t.line;
    for(let i=Math.ceil(-x/z/gap)*gap;i<(width-x)/z;i+=gap)for(let j=Math.ceil(-y/z/gap)*gap;j<(height-y)/z;j+=gap)c.fillRect(i,j,1.6/z,1.6/z);
  }
  const focus=hover||selected;
  if(showLinks){
    if(room)c.setLineDash([6/z,4/z]);
    for(const link of d.wires){
      if(!visible(link.bounds)&&!ghost)continue;
      const a=link.a.id===ghost?.id?ghost:link.a,b=link.b.id===ghost?.id?ghost:link.b;
      const current=a!==link.a||b!==link.b?wire(a,b,link.edge):link;
      const hot=link===edge||focus===a.id||focus===b.id;
      c.globalAlpha=hot?1:focus?.26:.72;
      c.lineWidth=(hot?2.7:1.5)/z;c.strokeStyle=link.edge.color;c.stroke(current.path);
    }
    c.setLineDash([]);c.globalAlpha=1;c.lineWidth=1/z;
    if(!ghost)for(const link of d.wires){
      const hot=link===edge||focus===link.a.id||focus===link.b.id;
      if(!visible(link.bounds)||!hot&&(z<.65||d.wires.length>32||focus))continue;
      const {x:mx,y:my}=link.label;
      const w=(room?28:Math.min(98,16+link.edge.label.length*6))/z;
      rect(c,mx-w/2,my-9/z,w,18/z,5/z,t.panel,hot?link.edge.color:t.line);
      c.textAlign='center';label(c,link.edge.label,mx,my,11/z,t.ink,w-6/z,true);
    }
  }
  function draw(n:Node){
    const hot=n.id===selected||n.id===hover||n===ghost;
    c.lineWidth=(hot?2:1.25)/z;
    if(room)cabinet(c,n,t,hot,bad.has(n.id),z);else equipment(c,n,t,hot,z);
  }
  for(const n of d.nodes)if(visible(n)&&ghost?.id!==n.id)draw(n);
  if(ghost)draw(ghost);
  c.globalAlpha=1;
}
