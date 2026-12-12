import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowRight, Cable, X} from 'lucide-react';
import {catalogRegistry} from '../../core/catalog/catalogRegistry';
import {getProjectIndexes,useProjectStore} from '../../core/state/projectStore';
import {useSelectionStore} from '../../core/state/selectionStore';
import {patchPorts,planPatch,type PatchRequest} from '../../core/domain/smartPatch';
import {SmartPatchCommand} from '../../core/history/commands/CablingCommands';
import {engineBridge} from '../../engine/bridge/EngineBridge';

export function SmartPatch() {
  const [open,setOpen]=useState(false);
  return <>
    <button className="patch-trigger" title="Smart Patch" onClick={()=>setOpen(true)}><Cable size={16}/>Smart Patch</button>
    {open && <PatchDialog close={()=>setOpen(false)}/>}
  </>;
}

function PatchDialog({close}:{close:()=>void}) {
  const project=useProjectStore(s=>s.project);
  const face=useSelectionStore(s=>s.activeFace);
  const selected=useSelectionStore(s=>s.selectedPort?.deviceInstanceId ?? s.selectedId);
  const index=getProjectIndexes(project);
  const dialog=useRef<HTMLDialogElement>(null);
  const [media,setMedia]=useState<PatchRequest['media']>('copper');
  const devices=useMemo(()=>{
    const options=project.racks.flatMap(r=>r.devices.flatMap(d=>{
      const item=catalogRegistry.get(d.catalogId);
      if (!item || d.face!==face) return [];
      const ports=patchPorts(item,media);
      if (!ports.length) return [];
      return [{id:d.instanceId,ports,category:item.category,local:r.id===project.activeRackId,
        title:'U'+d.startU+' · '+(d.customLabel || d.hostname || item.modelTag || item.name)+' / '+r.name}];
    }));
    return options.sort((a,b)=>Number(b.local)-Number(a.local));
  },[project,face,media]);
  const [src,setSrc]=useState('');
  const [dst,setDst]=useState('');
  const [first,setFirst]=useState(0);
  const [last,setLast]=useState(0);
  const [count,setCount]=useState(24);
  const [reverse,setReverse]=useState(false);
  const [color,setColor]=useState('#2563eb');
  const [error,setError]=useState('');
  const chosen=devices.find(d=>d.id===selected);
  const source=devices.find(d=>d.id===src) ?? devices.find(d=>d.id===selected && d.category.includes('patch')) ??
    devices.find(d=>d.category.includes('patch')) ?? devices[0];
  const others=devices.filter(d=>d!==source);
  const target=others.find(d=>d.id===dst) ?? others.find(d=>d===chosen) ??
    others.find(d=>d.category.includes('switch')) ?? others[0];
  const request:PatchRequest={source:source?.id??'',target:target?.id??'',sourceStart:first,targetStart:last,
    count,reverse,color,media};
  const rows=planPatch(request,index,catalogRegistry);
  const ready=rows.flatMap(r=>r.cable?[r.cable]:[]);
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  function apply() {
    const result=engineBridge.dispatchCommand(new SmartPatchCommand(request,ready));
    if (!result.success) return setError(result.error??'Patch failed');
    useSelectionStore.getState().selectGroup('cable',ready.map(c=>c.id));
    close();
  }
  return <dialog ref={dialog} className="patch-dialog" aria-label="Smart Patch" onCancel={close}>
    <header><Cable size={19}/><strong>Smart Patch</strong><span className="patch-face">{face} face</span><button aria-label="Close Smart Patch" onClick={close}><X size={18}/></button></header>
    <div className="patch-options">
      <label>Media<select value={media} onChange={e=>{
        setMedia(e.target.value as PatchRequest['media']);setFirst(0);setLast(0);setSrc('');setDst('');setReverse(false);
      }}><option value="copper">Copper</option><option value="fiber">Fiber</option><option value="dac">DAC</option></select></label>
      <label>Pairs<input type="number" min="1" max="96" value={count || ''} onChange={e=>setCount(Number(e.target.value))}/></label>
      <label>Order<select value={reverse?'reverse':'forward'} onChange={e=>{
        const rev=e.target.value==='reverse';setReverse(rev);setLast(rev ? (target?.ports.length??1)-1 : 0);
      }}><option value="forward">Ascending</option><option value="reverse">Reverse target</option></select></label>
      <label>Color<input type="color" value={color} onChange={e=>setColor(e.target.value)}/></label>
    </div>
    {source && target ? <>
      <div className="patch-ends">
        {([source,target] as const).map((dev,i)=><div key={i}>
          <label>{i?'Destination':'Source'}<select value={dev.id} onChange={e=>{
            const id=e.target.value;
            if (i) {setDst(id);setLast(reverse ? (others.find(d=>d.id===id)?.ports.length??1)-1 : 0);}
            else {setSrc(id);setFirst(0);setLast(0);setReverse(false);if (id===target.id) setDst(source.id);}
          }}>{(i?others:devices).map(d=><option key={d.id} value={d.id}>{d.title}</option>)}</select></label>
          <label>First port<select aria-label={i?'First destination port':'First source port'} value={i?last:first}
            onChange={e=>(i?setLast:setFirst)(Number(e.target.value))}>
            {dev.ports.map((p,n)=><option key={p.id} value={n}>{p.name}</option>)}
          </select></label>
        </div>)}
      </div>
      <div className="patch-preview">{rows.map((row,i)=><div key={i} data-skip={!!row.issue}>
        <span>{row.from}</span><ArrowRight size={14}/><span>{row.to}</span>
        <span>{row.issue ?? row.cable?.id}</span>
      </div>)}</div>
      <p role="status">{error || (rows.length ? ready.length+' ready · '+(rows.length-ready.length)+' skipped. Port numbering stays fixed.' : 'Choose 1–96 pairs.')}</p>
    </> : <p>Two devices with matching ports are required on the {face} face.</p>}
    <footer><button onClick={close}>Cancel</button><button disabled={!ready.length} onClick={apply}>Connect {ready.length} pairs</button></footer>
  </dialog>;
}
