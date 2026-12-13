import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowRight, Cable, X} from 'lucide-react';
import {catalogRegistry} from '../../core/catalog/catalogRegistry';
import {getProjectIndexes,useProjectStore} from '../../core/state/projectStore';
import {useSelectionStore} from '../../core/state/selectionStore';
import {patchPorts,planPatch,stockLength,summarizeStockLengths,type PatchRequest} from '../../core/domain/smartPatch';
import {SmartPatchCommand} from '../../core/history/commands/CablingCommands';
import {engineBridge} from '../../engine/bridge/EngineBridge';
import {CableWorkerClient} from '../../engine/cabling/cableWorkerClient';
import {buildCableRouteInput,type PixiCanvas} from '../../engine/canvas/PixiCanvas';
import {tx,useI18n} from '../i18n';

import type {CableRun} from '../../core/types';

type Props={engine:PixiCanvas|null};

export function SmartPatch({engine,trigger}:Props & {trigger:boolean}) {
  const [open,setOpen]=useState(false);
  const [seed,setSeed]=useState<CableRun>();
  useEffect(()=>engineBridge.on('cabling:smart',({cable})=>{
    engine?.portInteraction?.cancelPending();
    setSeed(cable);
    setOpen(true);
  }),[engine]);
  return <>
    {trigger && <button className="patch-trigger" title="Smart Patch" onClick={()=>setOpen(true)}><Cable size={16}/>Smart Patch</button>}
    {open && <PatchDialog engine={engine} seed={seed} close={()=>{setOpen(false);setSeed(undefined);}}/>}
  </>;
}

function PatchDialog({engine,close,seed}:Props & {seed?:CableRun;close:()=>void}) {
  const { t } = useI18n();
  const project=useProjectStore(s=>s.project);
  const face=useSelectionStore(s=>s.activeFace);
  const selected=useSelectionStore(s=>s.selectedPort?.deviceInstanceId ?? s.selectedId);
  const index=getProjectIndexes(project);
  const dialog=useRef<HTMLDialogElement>(null);
  const [media,setMedia]=useState<PatchRequest['media']>(seed && seed.category!=='power' ? seed.category : 'copper');
  const devices=useMemo(()=>{
    const cache=new Map<string,ReturnType<typeof patchPorts>>();
    const options=project.racks.flatMap(r=>r.devices.flatMap(d=>{
      const item=catalogRegistry.get(d.catalogId);
      if (!item || d.face!==face) return [];
      const custom=d.portsConfig || d.extensions?.studioChassis;
      const ports=custom?patchPorts(item,media,d):cache.get(item.id) ?? patchPorts(item,media);
      if(!custom)cache.set(item.id,ports);
      if (!ports.length) return [];
      return [{id:d.instanceId,ports,category:item.category,local:r.id===project.activeRackId,
        title:'U'+d.startU+' · '+(d.customLabel || d.hostname || item.modelTag || item.name)+' / '+r.name}];
    }));
    return options.sort((a,b)=>Number(b.local)-Number(a.local));
  },[project,face,media]);
  function firstFree(id?:string) {
    if (!id) return 0;
    const used=new Set<string>();
    for (const link of index.cablesByDeviceId.get(id)??[]) {
      for (const ep of [link.from,link.to]) if (ep.deviceInstanceId===id && ep.face===face) used.add(ep.portId);
    }
    const ports=devices.find(d=>d.id===id)?.ports ?? [];
    const dataPort=ports.findIndex(p=>!used.has(p.id) && !/^(mgmt|management|oob|console)/i.test(p.name));
    // Leave the occupied seed selected if only management sockets remain.
    // Operators can still choose a management port explicitly.
    const original=seed?.from.deviceInstanceId===id ? seed.from : seed?.to;
    return dataPort>=0 ? dataPort : Math.max(0,ports.findIndex(p=>p.id===original?.portId));
  }
  const [src,setSrc]=useState(seed?.from.deviceInstanceId??'');
  const [dst,setDst]=useState(seed?.to.deviceInstanceId??'');
  const [first,setFirst]=useState(()=>firstFree(src));
  const [last,setLast]=useState(()=>firstFree(dst));
  const [count,setCount]=useState(seed?1:24);
  const [reverse,setReverse]=useState(false);
  const [color,setColor]=useState('#2563eb');
  const [assignLengths,setAssignLengths]=useState(true);
  const [error,setError]=useState('');
  const chosen=devices.find(d=>d.id===selected);
  const source=devices.find(d=>d.id===src) ?? devices.find(d=>d.id===selected && d.category.includes('patch')) ??
    devices.find(d=>d.category.includes('patch')) ?? devices[0];
  const others=devices.filter(d=>d!==source);
  const target=others.find(d=>d.id===dst) ?? others.find(d=>d===chosen) ??
    others.find(d=>d.category.includes('switch')) ?? others[0];
  const [side,setSide]=useState<'auto'|'left'|'right'>('auto');
  const [excluded,setExcluded]=useState<number[]>([]);
  const [focus,setFocus]=useState(0);
  const sourceId=source?.id??'', targetId=target?.id??'';
  const base=useMemo<PatchRequest>(()=>({
    source:sourceId,target:targetId,sourceStart:first,targetStart:last,
    count,reverse,color,media,excluded,ductSide:side==='auto'?undefined:side
  }),[sourceId,targetId,first,last,count,reverse,color,media,excluded,side]);
  const plan=useMemo(()=>planPatch(base,index,catalogRegistry),[base,index]);
  const [preview,setPreview]=useState<{plan:typeof plan;lengths:Record<string,number>}>();
  const worker=useRef<CableWorkerClient|null>(null);
  useEffect(()=>()=>{worker.current?.dispose();worker.current=null;},[]);
  useEffect(()=>{
    if (!assignLengths || !plan.some(row=>row.cable)) return;
    let current=true;
    const timer=setTimeout(async()=>{
      const lengths:Record<string,number>={};
      try {
        const geometry=engine?.portInteraction?.getWorldGeometry();
        if (!geometry || geometry.activeFace!==face) return;
        const proposed=plan.flatMap(row=>row.cable?[row.cable]:[]);
        const input=buildCableRouteInput(geometry,[...project.cables,...proposed]);
        worker.current ??= new CableWorkerClient();
        const packed=await worker.current.route(input);
        if (!current) return;
        const lookup=new Map(proposed.map(c=>[c.id,c]));
        packed.cableIds.forEach((id,i)=>{
          const cable=lookup.get(id);
          const length=stockLength(packed.lengthMeters[i]!);
          if (cable && length) lengths[cable.from.portId+'->'+cable.to.portId]=length;
        });
      } catch {
        // A failed preview must never assign a previous plan's lengths.
      } finally {
        if (current) setPreview({plan,lengths});
      }
    },100);
    return ()=>{current=false;clearTimeout(timer);};
  },[engine,face,project,plan,assignLengths]);
  const lengths=assignLengths && preview?.plan===plan ? preview.lengths : undefined;
  const request=lengths ? {...base,purchaseLengths:lengths} : base;
  const rows=useMemo(()=>lengths ? planPatch({...base,purchaseLengths:lengths},index,catalogRegistry) : plan,
    [base,index,lengths,plan]);
  const ready=rows.flatMap(r=>r.cable?[r.cable]:[]);
  const pending=assignLengths && ready.length>0 && !lengths;
  const missing=lengths ? ready.length-Object.keys(lengths).length : 0;
  const active=rows[focus] ?? rows[0];
  const number=(name:string)=>name.match(/\d+$/)?.[0]?.padStart(2,'0') ?? name;
  const lengthBreakdown=summarizeStockLengths(ready.flatMap(c=>c.purchaseLengthMeters?[c.purchaseLengthMeters]:[]));
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  function apply() {
    const result=engineBridge.dispatchCommand(new SmartPatchCommand(request,ready));
    if (!result.success) return setError(result.error??tx('Yama başarısız', 'Patch failed'));
    if(ready.length===1)engineBridge.emit('cabling:created',{cableId:ready[0]!.id});
    useSelectionStore.getState().selectGroup('cable',ready.map(c=>c.id));
    close();
  }
  const faceLabel = face === 'front' ? t('Ön yüz', 'front face') : t('Arka yüz', 'rear face');
  return <dialog ref={dialog} className="patch-dialog" aria-label="Smart Patch" onCancel={close}>
    <header><Cable size={19}/><strong>Smart Patch</strong><span className="patch-face">{faceLabel}</span><button aria-label={t('Smart Patch kapat', 'Close Smart Patch')} onClick={close}><X size={18}/></button></header>
    <div className="patch-options" onChange={e=>{if ((e.target as HTMLInputElement).type!=='color') setExcluded([]);setError('');}}>
      <label>{t('Ortam', 'Media')}<select value={media} onChange={e=>{
        setMedia(e.target.value as PatchRequest['media']);setFirst(0);setLast(0);setSrc('');setDst('');setReverse(false);
      }}><option value="copper">{t('Bakır', 'Copper')}</option><option value="fiber">Fiber</option><option value="dac">DAC</option></select></label>
      <label>{t('Çift sayısı', 'Pairs')}<input type="number" min="1" max="96" value={count || ''} onChange={e=>setCount(Number(e.target.value))}/></label>
      <label>{t('Sıralama', 'Order')}<select value={reverse?'reverse':'forward'} onChange={e=>{
        const rev=e.target.value==='reverse';setReverse(rev);setLast(rev ? (target?.ports.length??1)-1 : 0);
      }}><option value="forward">{t('Artan', 'Ascending')}</option><option value="reverse">{t('Hedefi ters çevir', 'Reverse target')}</option></select></label>
      <label>{t('Yan kanal', 'Side duct')}<select value={side} onChange={e=>setSide(e.target.value as typeof side)}><option value="auto">{t('Otomatik', 'Auto')}</option><option value="left">{t('Sol', 'Left')}</option><option value="right">{t('Sağ', 'Right')}</option></select></label>
      <label>{t('Renk', 'Color')}<input type="color" value={color} onChange={e=>setColor(e.target.value)}/></label>
    </div>
    {source && target ? <>
      <div className="patch-ends" onChange={()=>{setExcluded([]);setError('');}}>
        {([source,target] as const).map((dev,i)=><div key={i}>
          <label>{i?t('Hedef', 'Destination'):t('Kaynak', 'Source')}<select value={dev.id} onChange={e=>{
            const id=e.target.value;
            if (i) {setDst(id);setLast(reverse ? (others.find(d=>d.id===id)?.ports.length??1)-1 : 0);}
            else {setSrc(id);setFirst(0);setLast(0);setReverse(false);if (id===target.id) setDst(source.id);}
          }}>{(i?others:devices).map(d=><option key={d.id} value={d.id}>{d.title}</option>)}</select></label>
          <label>{t('Başlangıç portu', 'First port')}<select aria-label={i?t('İlk hedef portu', 'First destination port'):t('İlk kaynak portu', 'First source port')} value={i?last:first}
            onChange={e=>(i?setLast:setFirst)(Number(e.target.value))}>
            {dev.ports.map((p,n)=><option key={p.id} value={n}>{p.name}</option>)}
          </select></label>
        </div>)}
      </div>
      <div className="patch-summary">
        <strong>{t('Port eşleştirme', 'Port mapping')}</strong>
        <p role="status">{rows.length ? t(`${ready.length} hazır · ${rows.length-ready.length} atlandı`, `${ready.length} ready · ${rows.length-ready.length} skipped`) : t('1–96 arası çift seçin.', 'Choose 1–96 pairs.')}</p>
      </div>
      {rows.length===1 && active ? <div className="patch-single" data-locked={!!active.issue} style={{'--wire':color} as React.CSSProperties}>
        <strong>{active.from}</strong><i/><span>{active.issue ?? active.cable?.id}</span><i/><strong>{active.to}</strong>
      </div> : <>
      <div className="patch-map" style={{'--wire':color} as React.CSSProperties}>
        {rows.map((row,i)=>{
          const locked=!!row.issue && row.issue!=='Excluded';
          const description=row.from+' → '+row.to+' · '+(row.issue ?? row.cable?.id);
          return <button key={i} type="button" aria-label={description} title={description}
            aria-disabled={locked} aria-pressed={!!row.cable} data-state={locked?'locked':row.issue?'excluded':'ready'}
            onFocus={()=>setFocus(i)} onMouseEnter={()=>setFocus(i)}
            onClick={()=>{if (!locked) setExcluded(prev=>prev.includes(i)?prev.filter(n=>n!==i):[...prev,i]);}}>
            <span>{number(row.from)}</span><i/><span>{number(row.to)}</span>
          </button>;
        })}
      </div>
      <div className="patch-readout">{active && <><strong>{active.from}</strong><ArrowRight size={14}/><strong>{active.to}</strong>
        <span>{active.issue ?? active.cable?.id}{active.cable?.purchaseLengthMeters ? ' · '+active.cable.purchaseLengthMeters+' m':''}</span></>}
      </div>
      <div className="patch-hint">{t('Atlamak veya geri yüklemek için bir çifte tıklayın. Dolu portlar kilitli kalır. Numaralandırma sabit kalır.', 'Click a pair to skip or restore it. Occupied ports stay locked. Numbering stays fixed.')}</div>
      </>}
      {rows.length===1 && active?.issue && <div className="patch-hint">{t('Yukarıdan başka bir kaynak veya hedef port seçin. Mevcut bağlantılar korunur.', 'Choose another source or destination port above. Existing connections are kept.')}</div>}
      <div className="patch-stock">
        <label className="patch-check"><input type="checkbox" checked={assignLengths} onChange={e=>setAssignLengths(e.target.checked)}/> {t('Standart kablo metrajı ata', 'Assign standard patch lengths')}</label>
        {pending ? <div className="patch-progress" role="status"><progress aria-label={t('Kablo uzunlukları hesaplanıyor', 'Calculating cable lengths')}/> {t('Yönlendiriliyor…', 'Routing…')}
          <button type="button" onClick={()=>{
            worker.current?.dispose();
            worker.current=null;
            setAssignLengths(false);
          }}>{t('Yönlendirmeyi durdur', 'Stop routing')}</button></div> : lengthBreakdown.map(b=><span key={b.meters}>{b.count} × {b.meters} m</span>)}
      </div>
      {(error || missing>0) && <div role="alert">{error || t(`${missing} uzunluk hesaplanamadı. Devam etmek için uzunluk atamayı kapatın.`, `${missing} lengths unavailable. Disable length assignment to continue.`)}</div>}
    </> : <p>{t(`${face === 'front' ? 'Ön' : 'Arka'} yüzde eşleşen portlara sahip iki cihaz gereklidir.`, `Two devices with matching ports are required on the ${face} face.`)}</p>}
    <footer><button onClick={close}>{t('İptal', 'Cancel')}</button><button disabled={!ready.length || pending || missing>0} onClick={apply}>{t(`${ready.length} çifti bağla`, `Connect ${ready.length} ${ready.length===1?'pair':'pairs'}`)}</button></footer>
  </dialog>;
}
