import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {Bookmark,Layers,Plus,ScanLine,Trash2,ChevronDown,ArrowLeftRight,ArrowUpDown} from 'lucide-react';
import type {PixiCanvas} from '../../engine/canvas/PixiCanvas';
import type {View} from '../../engine/camera/ViewHistory';
import type {CableBatchRenderer} from '../../engine/scene/CableBatchRenderer';
import {useSelectionStore} from '../../core/state/selectionStore';
import {useProjectStore} from '../../core/state/projectStore';


const layers=[['copper','Copper'],['fiber','Fiber'],['dac','DAC'],['power','Power'],
  ['labels','Cable labels'],['names','Device names'],['lens','Port magnifier'],['guides','Alignment guides'],['snap','Smart Snap · ±2U']] as const;
type BookmarkView=View & {name:string};
function readViews(key:string):BookmarkView[]{
  try {
    const data=JSON.parse(localStorage.getItem(key)??'[]');
    return Array.isArray(data)?data.filter(v=>v && typeof v.name==='string' && ['front','rear'].includes(v.face) &&
      [v.x,v.y,v.zoom].every(Number.isFinite) && v.zoom>0):[];
  } catch {return [];}
}

export function WorkspaceControls({engine,restore}:{engine:PixiCanvas;restore:(view:View)=>void}) {
  const projectId=useProjectStore(s=>s.project.id);
  const key='studio.views.'+projectId;
  const [views,setViews]=useState(()=>readViews(key));
  const [name,setName]=useState('');
  const [error,setError]=useState('');
  const [panel,setPanel]=useState('');
  const [hidden,setHidden]=useState(new Set<string>());
  const [xray,setXray]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const pending=useSelectionStore(s=>s.pendingConnection);
  useEffect(()=>{engine.setLayers(hidden);},[engine,hidden]);
  useEffect(()=>{
    const down=(e:KeyboardEvent)=>{
      if (e.key==='Escape' && panel) {e.stopPropagation();setPanel('');return;}
      if (e.code!=='KeyX' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented ||
        document.querySelector('dialog[open],[aria-modal=true]') ||
        e.target instanceof Element && e.target.closest('input,select,textarea,[contenteditable]')) return;
      setXray(true);
    };
    const reset=()=>setXray(false);
    const up=(e:KeyboardEvent)=>{if(e.code==='KeyX') reset();};
    const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node)) setPanel('');};
    window.addEventListener('keydown',down,true);
    window.addEventListener('keyup',up);
    window.addEventListener('blur',reset);
    window.addEventListener('pointerdown',outside,true);
    return ()=>{
      window.removeEventListener('keydown',down,true);
      window.removeEventListener('keyup',up);
      window.removeEventListener('blur',reset);
      window.removeEventListener('pointerdown',outside,true);
    };
  },[panel]);
  useEffect(()=>{
    const renderer=engine.sceneGraph?.cableBatchRenderer;
    if(!renderer || !xray) return;
    renderer.alpha=.12;
    const interaction=engine.portInteraction;
    if(interaction) {interaction.clearHover();interaction.cablesHidden=true;}
    engine.markDirty();
    return ()=>{
      renderer.alpha=1;
      if(interaction) interaction.cablesHidden=renderer.viewMode==='hidden';
      engine.markDirty();
    };
  },[engine,xray]);
  function store(next:BookmarkView[]) {
    try {localStorage.setItem(key,JSON.stringify(next));setViews(next);setError('');setName('');}
    catch {setError('Could not save this view on this device.');}
  }
  function save(){
    const camera=engine.camera;
    if(!camera || !name.trim()) return;
    const v=camera.getVisibleWorldBounds();
    store([...views.filter(b=>b.name!==name.trim()),{name:name.trim(),zoom:camera.zoom,
      x:v.left+v.width/2,y:v.top+v.height/2,face:useSelectionStore.getState().activeFace}]);
  }
  return <div className="workspace-controls" ref={root}>
    <button aria-label="Layers" title="Layers" aria-pressed={panel==='layers'||hidden.size>0} onClick={()=>setPanel(panel==='layers'?'':'layers')}><Layers/></button>
    <button aria-label="Saved views" title="Saved views" aria-pressed={panel==='views'} onClick={()=>setPanel(panel==='views'?'':'views')}><Bookmark/></button>
    <button aria-label="Hold for X-Ray" title="Hold X for X-Ray" aria-pressed={xray} style={{touchAction:'none'}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setXray(true);}}
      onLostPointerCapture={()=>setXray(false)} onPointerUp={()=>setXray(false)} onPointerCancel={()=>setXray(false)}
      onKeyDown={e=>{if(e.key===' ')setXray(true);}} onKeyUp={()=>setXray(false)} onBlur={()=>setXray(false)}><ScanLine/></button>
    {panel==='layers' && <section className="workspace-panel">
      <header>Layers<button disabled={!hidden.size} onClick={()=>setHidden(new Set())}>Show all</button></header>
      {layers.map(([id,label])=><label key={id}><input type="checkbox" checked={!hidden.has(id)}
        onChange={()=>{const next=new Set(hidden);if(!next.delete(id))next.add(id);setHidden(next);}}/>{label}</label>)}
      <small>Hold X to see through cables</small>
    </section>}
    {panel==='views' && <section className="workspace-panel">
      <header>Saved views</header>
      <form onSubmit={e=>{e.preventDefault();save();}}><input aria-label="View name" value={name} maxLength={60} placeholder="Name this view" onChange={e=>setName(e.target.value)}/>
        <button disabled={!name.trim()} aria-label="Save view">{views.some(v=>v.name===name.trim())?'Update':<Plus/>}</button></form>
      {error && <small role="alert">{error}</small>}
      {views.map(v=><div key={v.name}><button disabled={!!pending} onClick={()=>{restore(v);setPanel('');}}>
        <span>{v.name}</span><small>{v.face} · {Math.round(v.zoom*100)}%</small></button>
        <button aria-label={'Delete '+v.name} onClick={()=>store(views.filter(a=>a!==v))}><Trash2/></button></div>)}
      <small>Saved on this device for this project</small>
    </section>}
  </div>;
}

export function BundleMenu({engine,renderer}:{engine:PixiCanvas;renderer:CableBatchRenderer}){
  const runs=useSyncExternalStore(renderer.subscribeBundles,renderer.getBundles);
  const [open,setOpen]=useState(false);
  const [limit,setLimit]=useState(40);
  const racks=useProjectStore(s=>s.project.racks);
  return <div className="bundle-menu" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}
    onKeyDown={e=>{if(e.key==='Escape')setOpen(false);}}>
    <button disabled={!runs.length} aria-expanded={open} onClick={()=>setOpen(!open)}>
      {runs.length?runs.length+' shared '+(runs.length===1?'run':'runs'):'No shared runs'}{!!runs.length && <ChevronDown size={14}/>}
    </button>
    {open && !!runs.length && <section>
      <strong>Select cables on a shared run</strong>
      {runs.slice(0,limit).map((run,i)=>{
        const rack=engine.sceneGraph?.rackContainers.get(run.rack);
        const y=run.vertical?(run.start+run.end)/2:run.axis;
        const u=rack && rack.totalU-Math.floor((y-rack.y-32)/32);
        return <button key={i} title={run.ids.join(', ')} onClick={()=>{
          useSelectionStore.getState().selectGroup('cable',run.ids);
          const x=run.vertical?run.axis:(run.start+run.end)/2;
          const bounds=engine.camera?.getVisibleWorldBounds();
          if(bounds && (x<bounds.left || x>bounds.right || y<bounds.top || y>bounds.bottom || engine.camera!.zoom<.35))
            engine.camera?.fitToBounds(x-260,y-130,520,260,48);
          setOpen(false);
        }}>
          {run.vertical?<ArrowUpDown size={14}/>:<ArrowLeftRight size={14}/>}
          <span>{rack?'U'+u+' · '+(racks.find(r=>r.id===run.rack)?.name??run.rack):'Inter-rack'}</span>
          <b>{run.ids.length} cables</b>
        </button>;
      })}
      {runs.length>limit && <button onClick={()=>setLimit(limit+40)}>More runs</button>}
    </section>}
  </div>;
}
