import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Ruler} from 'lucide-react';
import type {PixiCanvas} from '../../engine/canvas/PixiCanvas';
import {engineBridge} from '../../engine/bridge/EngineBridge';
import {MM_PER_PX_X,MM_PER_PX_Y} from '../../engine/cabling/cableRouter';
import {tx,useI18n} from '../i18n';

type Point={x:number;y:number};
export function MeasureTool({engine,host,disabled}:{engine:PixiCanvas;host:HTMLElement;disabled:boolean}){
  const { locale, t } = useI18n();
  const [active,setActive]=useState(false);
  const svg=useRef<SVGSVGElement>(null);
  const label=useRef<HTMLOutputElement>(null);
  useEffect(()=>{
    if(disabled)setActive(false);
    const camera=engine.camera,root=svg.current,output=label.current;
    if(!active||disabled||!camera||!root||!output)return;
    engine.portInteraction?.clearHover();
    camera.stopMotion();
    const line=root.querySelector('line')!,dots=root.querySelectorAll('circle');
    let start:Point|undefined,end:Point|undefined,done=false;
    function paint(){
      if(!start||!end)return;
      const a=camera!.worldToScreen(start.x,start.y),b=camera!.worldToScreen(end.x,end.y);
      line.setAttribute('x1',String(a.x));line.setAttribute('y1',String(a.y));
      line.setAttribute('x2',String(b.x));line.setAttribute('y2',String(b.y));
      dots.forEach((dot,i)=>{
        const p=i?b:a;
        dot.setAttribute('cx',String(p.x));dot.setAttribute('cy',String(p.y));
      });
      root!.style.visibility='visible';
      const dx=Math.abs(end.x-start.x)*MM_PER_PX_X,dy=Math.abs(end.y-start.y)*MM_PER_PX_Y;
      output!.textContent='≈ '+Math.hypot(dx,dy).toFixed(1)+' mm  ·  ΔX '+dx.toFixed(1)+'  ΔY '+dy.toFixed(1)+' mm  ·  '+(done?tx('Yeniden ölçmek için tıklayın', 'Click to restart'):tx('Bitiş noktasını seçin', 'Pick end'));
    }
    const pointer=(e:PointerEvent)=>{
      if(!(e.target instanceof HTMLCanvasElement)||!e.isPrimary)return;
      e.stopPropagation();
      if(e.type==='pointerdown' && e.button!==0)return;
      if(e.type==='pointermove' && (!start||done))return;
      const p=camera.screenToWorld(e.offsetX,e.offsetY);
      if(e.type==='pointerdown'){
        done=!!start&&!done;
        if(!done)start=p;
      }
      end=p;
      paint();
    };
    const escape=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.preventDefault();setActive(false);}
    };
    const stop=()=>setActive(false);
    const events=new AbortController(),opts={capture:true,signal:events.signal};
    host.addEventListener('pointerdown',pointer,opts);
    host.addEventListener('pointermove',pointer,opts);
    window.addEventListener('keydown',escape,opts);
    const off=engineBridge.on('viewport:change',paint),face=engineBridge.on('view:toggle-face',stop);
    return ()=>{events.abort();off();face();};
  },[active,engine,host,disabled,locale]);
  return <>
    <button aria-label={t('Mesafe ölç', 'Measure distance')} data-hint={t('Mesafe ölç · 2D tahmin', 'Measure distance · 2D estimate')} disabled={disabled}
      aria-pressed={active} onClick={()=>{if(!engine.dragManager?.state)setActive(!active);}}><Ruler/></button>
    {active&&createPortal(<div className="cad-ruler">
      <svg ref={svg} width="100%" height="100%" stroke="currentColor" strokeWidth="2" style={{visibility:'hidden'}}>
        <line strokeDasharray="6 3"/><circle r="4"/><circle r="4"/>
      </svg>
      <output ref={label}>{t('2D mesafe · Başlangıç ve bitiş seçin · Çıkmak için Esc', '2D distance · Pick start and end · Esc to exit')}</output>
    </div>,host)}
  </>;
}
