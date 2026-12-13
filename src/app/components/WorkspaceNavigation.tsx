import {useEffect,useRef,useState} from 'react';
import {ChevronLeft,ChevronRight,Map,Expand,Shrink} from 'lucide-react';
import type {PixiCanvas} from '../../engine/canvas/PixiCanvas';
import {MeasureTool} from './MeasureTool';
import {WorkspaceControls} from './WorkspaceControls';
import {ViewHistory,type View} from '../../engine/camera/ViewHistory';
import {engineBridge} from '../../engine/bridge/EngineBridge';
import {useProjectStore} from '../../core/state/projectStore';
import {useSelectionStore} from '../../core/state/selectionStore';
import {useI18n} from '../i18n';

function center(engine:PixiCanvas,x:number,y:number) {
  const camera=engine.camera;
  if (!camera) return;
  const bounds=camera.getVisibleWorldBounds();
  camera.stopMotion();
  camera.setPan((bounds.width/2-x)*camera.zoom,(bounds.height/2-y)*camera.zoom);
}

function RackMap({engine}:{engine:PixiCanvas}) {
  const { t } = useI18n();
  const racks=useProjectStore(s=>s.project.racks);
  const indicator=useRef<SVGRectElement>(null);
  const active=useSelectionStore(s=>s.activeRackId);
  const names=new globalThis.Map(racks.map(r=>[r.id,r.name]));
  const nodes=[...(engine.sceneGraph?.rackContainers.values() ?? [])];
  const left=Math.min(...nodes.map(n=>n.x))-45;
  const top=Math.min(...nodes.map(n=>n.y))-45;
  const width=Math.max(...nodes.map(n=>n.x+n.rackWidth))+45-left;
  const height=Math.max(...nodes.map(n=>n.y+n.rackHeight))+45-top;
  useEffect(()=>{
    function paint() {
      const v=engine.camera?.getVisibleWorldBounds();
      const rect=indicator.current;
      if (!rect || !v) return;
      rect.setAttribute('x',String(v.left));
      rect.setAttribute('y',String(v.top));
      rect.setAttribute('width',String(v.width));
      rect.setAttribute('height',String(v.height));
    }
    paint();
    const unsub=engineBridge.on('viewport:change',paint);
    return ()=>{unsub();};
  },[engine,racks]);
  if (!nodes.length) return null;
  function jump(event:React.PointerEvent<SVGSVGElement>) {
    const matrix=event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    center(engine,Math.min(left+width,Math.max(left,p.x)),Math.min(top+height,Math.max(top,p.y)));
  }
  return <svg className="rack-map" viewBox={[left,top,width,height].join(' ')}
    aria-label={t('Kabin haritası', 'Rack map')} onPointerDown={e=>{
      if (e.button!==0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      jump(e);
    }} onPointerMove={e=>{if (e.currentTarget.hasPointerCapture(e.pointerId)) jump(e);}}>
    {nodes.map(n=><rect key={n.rackId} x={n.x} y={n.y} width={n.rackWidth} height={n.rackHeight}
      fill={active===n.rackId?'var(--accent)':'var(--text-muted)'} fillOpacity={active===n.rackId?.52:.32} stroke="var(--text-muted)" vectorEffect="non-scaling-stroke">
      <title>{names.get(n.rackId)}</title></rect>)}
    <rect ref={indicator} pointerEvents="none" fill="var(--accent)" fillOpacity=".22"
      stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
  </svg>;
}

export function WorkspaceNavigation({engine,host}:{engine:PixiCanvas;host:HTMLElement}) {
  const { t } = useI18n();
  const [zen,setZen]=useState(false);
  const [map,setMap]=useState(false);
  const [history]=useState(()=>new ViewHistory());
  const [,refresh]=useState(0);
  const pending=useSelectionStore(s=>s.pendingConnection);
  useEffect(()=>{
    host.classList.toggle('zen-view',zen);
    const key=(event:KeyboardEvent)=>{
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
        event.target instanceof Element && event.target.closest('input,textarea,select,dialog,[contenteditable]') ||
        document.querySelector('[aria-modal=true],dialog[open]')) return;
      if (event.key.toLowerCase()==='z' || (zen && event.key==='Escape' &&
         !useSelectionStore.getState().selectedId && !engine.dragManager?.state?.isActive)) {
        setZen(!zen);
        event.preventDefault();
      }
    };
    window.addEventListener('keydown',key);
    return ()=>{host.classList.remove('zen-view');window.removeEventListener('keydown',key);};
  },[host,zen,engine]);

  useEffect(()=>{
    let timer:number|undefined;
    const save=()=>{
      const camera=engine.camera;
      if (!camera) return;
      const v=camera.getVisibleWorldBounds();
      history.push({x:v.left+v.width/2,y:v.top+v.height/2,zoom:camera.zoom,face:useSelectionStore.getState().activeFace});
      refresh(n=>n+1);
    };
    const schedule=()=>{
      window.clearTimeout(timer);
      timer=window.setTimeout(save,300);
    };
    save();
    const off=engineBridge.on('viewport:change',schedule);
    const face=engineBridge.on('view:toggle-face',schedule);
    return ()=>{window.clearTimeout(timer);off();face();};
  },[history,engine]);

  function travel(direction:1|-1) {
    if (engine.dragManager?.state?.isActive || !engine.camera) return;
    const view=history.step(direction);
    if (view) restore(view);
  }
  function restore(view:View) {
    if (!engine.camera || engine.dragManager?.state?.isActive) return;
    if (view.face!==useSelectionStore.getState().activeFace) engineBridge.emit('view:toggle-face',{face:view.face});
    engine.camera.setZoom(view.zoom);
    center(engine,view.x,view.y);
    refresh(n=>n+1);
  }
  return <div className="workspace-nav" role="group" aria-label={t('Çalışma alanı gezintisi', 'Workspace navigation')}>
    <MeasureTool engine={engine} host={host} disabled={!!pending}/>
    <WorkspaceControls engine={engine} restore={restore}/>
    {map && <RackMap engine={engine}/>}
    <button disabled={!history.back || !!pending} onClick={()=>travel(-1)} aria-label={t('Önceki görünüm', 'Previous view')} data-hint={t('Önceki görünüm', 'Previous view')}><ChevronLeft/></button>
    <button disabled={!history.forward || !!pending} onClick={()=>travel(1)} aria-label={t('Sonraki görünüm', 'Next view')} data-hint={t('Sonraki görünüm', 'Next view')}><ChevronRight/></button>
    <button aria-pressed={map} onClick={()=>setMap(!map)} aria-label={t('Mini harita', 'Mini map')} data-hint={t('Mini harita', 'Mini map')}><Map/></button>
    <button aria-keyshortcuts="Z" aria-pressed={zen} onClick={()=>setZen(!zen)} aria-label={t('Zen modu', 'Zen mode')} data-hint={zen?t('Panelleri geri getir','Restore panels'):t('Kabin ve temel araçlarla çalış','Work with the rack and essential tools')}>{zen?<Shrink/>:<Expand/>}</button>
  </div>;
}
