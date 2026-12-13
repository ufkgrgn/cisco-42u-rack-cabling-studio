import {useState,useRef} from 'react';
import {PanelLeftOpen,PanelRightOpen} from 'lucide-react';

function preferences(key:string,initial:boolean){
  try{
    const {left,width}=JSON.parse(localStorage.getItem(key)??'{}');
    return {left:typeof left==='boolean'?left:initial,width:Number.isFinite(width)?Math.max(264,Math.min(480,width)):288};
  }catch{return {left:initial,width:288};}
}

export function usePanelDock(name:string){
  const key='rack-studio.dock.'+name;
  const [dock,setDock]=useState(()=>preferences(key,name==='Library'));
  const start=useRef<{x:number;width:number}|null>(null);
  function save(next:typeof dock){
    setDock(next);
    try{localStorage.setItem(key,JSON.stringify(next));}catch{ /* session only */ }
  }
  const Icon=dock.left?PanelRightOpen:PanelLeftOpen;
  const sign=dock.left?1:-1;
  const width=(w:number)=>Math.max(264,Math.min(480,Math.round(w)));
  return {
    ...dock,
    move:<button title={'Dock '+name+(dock.left?' right':' left')} aria-label={name==='Inspector'?'Move panel':'Move library'}
      onClick={()=>save({...dock,left:!dock.left})}><Icon size={16}/></button>,
    handle:<div role="separator" tabIndex={0} aria-label={'Resize '+name} aria-orientation="vertical"
      aria-valuenow={dock.width} aria-valuemin={264} aria-valuemax={480} className={'dock-resize '+(dock.left?'right':'left')}
      onKeyDown={e=>{
        if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
        e.preventDefault();save({...dock,width:width(dock.width+sign*(e.key==='ArrowLeft'?-12:12))});
      }}
      onDoubleClick={()=>save({left:dock.left,width:288})}
      onPointerDown={e=>{
        if(e.button!==0)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current={x:e.clientX,width:e.currentTarget.parentElement!.clientWidth};
      }}
      onPointerMove={e=>{
        if(!start.current)return;
        const w=width(start.current.width+sign*(e.clientX-start.current.x));
        e.currentTarget.parentElement!.style.width=w+'px';
      }}
      onLostPointerCapture={e=>{
        if(!start.current)return;
        start.current=null;
        save({...dock,width:width(e.currentTarget.parentElement!.offsetWidth)});
      }}/>
  };
}