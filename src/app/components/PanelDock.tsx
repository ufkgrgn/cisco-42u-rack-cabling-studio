import {useState,useRef} from 'react';
import {PanelLeftOpen,PanelRightOpen} from 'lucide-react';
import { useI18n } from '../i18n';

function preferences(key:string,initial:boolean){
  try{
    const {left,width,manual}=JSON.parse(localStorage.getItem(key)??'{}');
    return {manual:manual ?? (Number.isFinite(width) && width!==288),left:typeof left==='boolean'?left:initial,width:Number.isFinite(width)?Math.max(264,Math.min(480,width)):288};
  }catch{return {left:initial,width:288,manual:false};}
}

export function usePanelDock(name:string,autoWidth=288){
  const { t } = useI18n();
  const key='rack-studio.dock.'+name;
  const [stored,setDock]=useState(()=>preferences(key,name==='Library'));
  const dock=stored.manual?stored:{...stored,width:autoWidth};
  const reset=()=>save({...dock,manual:false,width:autoWidth});
  const start=useRef<{x:number;width:number}|null>(null);
  function save(next:typeof dock){
    setDock(next);
    try{localStorage.setItem(key,JSON.stringify(next));}catch{ /* session only */ }
  }
  const Icon=dock.left?PanelRightOpen:PanelLeftOpen;
  const sign=dock.left?1:-1;
  const width=(w:number)=>Math.max(264,Math.min(480,Math.round(w)));
  const displayName = name === 'Inspector' ? t('Denetçi', 'Inspector') : name === 'Library' ? t('Kütüphane', 'Library') : name;
  return {
    ...dock,
    move:<button
      title={t(
        `${displayName} panelini ${dock.left ? 'sağa' : 'sola'} al`,
        `Dock ${name} ${dock.left ? 'right' : 'left'}`
      )}
      aria-label={name==='Inspector' ? t('Paneli taşı', 'Move panel') : t('Kütüphaneyi taşı', 'Move library')}
      onClick={()=>save({...dock,left:!dock.left})}><Icon size={16}/></button>,
    handle:<div role="separator" tabIndex={0} aria-label={t(`${displayName} boyutlandır`, `Resize ${name}`)} aria-orientation="vertical"
      aria-valuenow={dock.width} aria-valuemin={264} aria-valuemax={480} className={'dock-resize '+(dock.left?'right':'left')}
      title={t('Otomatik genişlik için çift tıkla veya Home tuşuna bas', 'Double-click or press Home for automatic width')}
      onKeyDown={e=>{
        if(e.key==='Home'){e.preventDefault();reset();return;}
        if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
        e.preventDefault();save({...dock,manual:true,width:width(dock.width+sign*(e.key==='ArrowLeft'?-12:12))});
      }}
      onDoubleClick={reset}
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
        const w=width(e.currentTarget.parentElement!.offsetWidth);
        if(w!==dock.width)save({...dock,manual:true,width:w});
      }}/>
  };
}