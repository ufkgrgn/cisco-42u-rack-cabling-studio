import {mechanics} from '../../../core/catalog/mechanics';
import {useMemo,useState} from 'react';
import {chassis,emptySlot,extraWatts,fitsModule,moduleAt,optics,partKinds,type Part} from '../../../core/domain/hardware';
import {isSfpCageType} from '../../../core/domain/networkRules';
import {EngineeringCommand} from '../../../core/history/commands/EngineeringCommand';
import {getProjectIndexes,useProjectStore} from '../../../core/state/projectStore';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {catalogRegistry} from '../../../core/catalog/catalogRegistry';
import type {DeviceInstance} from '../../../core/persistence/schemas';

export function HardwareEditor({id,portId}:{id:string;portId?:string}){
  const project=useProjectStore(s=>s.project);
  const [selected,setSelected]=useState(portId??'');
  const [message,setMessage]=useState('');
  const [open,setOpen]=useState(false);
  const [kind,setKind]=useState<Part['kind']>('PSU');
  const index=getProjectIndexes(project);
  const d=index.deviceById.get(id) as DeviceInstance|undefined;
  const item=d&&catalogRegistry.get(d.catalogId);
  const ports=useMemo(()=>[...(item?.ports??[]),...(item?.rearPorts??[])],[item]);
  const cages=ports.filter(p=>isSfpCageType(p.type));
  const cage=cages.find(p=>p.id===selected)??cages[0];
  if(!d || !item || (portId && !cages.some(p=>p.id===portId)))return null;
  const profile=mechanics(item);
  const slots=profile&&(kind==='PSU'||kind==='Fan'||kind==='Line card')?
    kind==='Line card'?(profile.fixedUplink?[]:['NM1']):
    kind==='Fan'&&profile.fixedFans?[]:profile.bays.filter(b=>b.kind===kind).map(b=>b.slot):undefined;
  const current=d;
  const hw=chassis(d);
  const module=cage&&moduleAt(d,cage.id);
  const links=index.cablesByDeviceId.get(id)??[];
  const busy=(port:string)=>links.some(c=>[c.from,c.to].some(ep=>ep.deviceInstanceId===id && ep.portId===port));
  const linked=cage && busy(cage.id);
  function submit(extensions=current.extensions,portsConfig=current.portsConfig){
    const result=engineBridge.dispatchCommand(new EngineeringCommand(current.rackId,id,{extensions,portsConfig}));
    setMessage(result.success?'Hardware updated':result.error??'Update failed');
    return result.success;
  }
  const update=(fields:Partial<typeof hw>)=>submit({...d.extensions,studioChassis:{...hw,...fields}});
  const mapped=kind==='Line card'||kind.endsWith('cassette');
  return <section className="engineering-panel hardware-editor">
    <details open={!!portId||open} onToggle={e=>setOpen(e.currentTarget.open)}>
      <summary>Hardware · {hw.parts.filter(p=>p.model).length+cages.filter(p=>moduleAt(d,p.id)).length} installed</summary>
      {(open||portId)&&<>
        <small>{item.modelTag||item.name} · +{extraWatts(d).toFixed(1)} W</small>
        {cage&&<>
          {!portId && <label>Module bay<select value={cage.id} onChange={e=>{setSelected(e.target.value);setMessage('');}}>
            {cages.map(p=><option key={p.id} value={p.id}>{p.name} · {p.type.toUpperCase()} · {moduleAt(d,p.id)?.partNumber??'—'}</option>)}
          </select></label>}
          <label>Transceiver<select aria-label="Transceiver" value={module?.id??''} disabled={!!emptySlot(d,cage.id)}
            onChange={e=>{
              const cfg={...d.portsConfig?.[cage.id]};
              if(e.target.value)cfg.studioModule=e.target.value;else delete cfg.studioModule;
              submit(d.extensions,{...d.portsConfig,[cage.id]:cfg});
            }}>
            <option value="">Unspecified · {cage.type.toUpperCase()}</option>
            {[...optics.values()].filter(m=>fitsModule(item,cage,m)).map(m=>
              <option key={m.id} value={m.id}>{m.partNumber} · {m.connector.toUpperCase()}</option>)}
          </select></label>
          {module&&<small>{module.standard} · {module.mediaType} · ≤ {module.maxReachMeters} m · {module.powerWatts} W</small>}
          <small>{linked?'Connected · check media after changing. ':''}{item.compatibleTransceivers?.length?'Catalog allowlist':'Form factor match only · verify vendor support'}</small>
        </>}
        {!portId&&<>
          <h4>Chassis & slots</h4>
          <small>User-defined slots use existing catalog ports. Clear a module to disable its mapped ports.</small>
          {hw.parts.map((p,i)=><div key={p.slot} className="part-row">
            <b>{p.slot} · {p.kind}</b><small>{p.model||'Vacant'} · {p.ports.length} ports · {p.watts} W</small>
            <button onClick={()=>{
              if(p.model && p.ports.some(k=>busy(k)||moduleAt(d,k)))return setMessage('Remove attached cables and optics first.');
              update({parts:hw.parts.filter((_,j)=>j!==i)});
            }}>Remove slot</button>
            {p.model && <button onClick={()=>{
              if(p.ports.some(k=>busy(k)||moduleAt(d,k)))return setMessage('Remove attached cables and optics first.');
              update({parts:hw.parts.map(t=>t===p?{...p,model:'',watts:0}:t)});
            }}>Empty</button>}
          </div>)}
          <form onSubmit={e=>{
            e.preventDefault();const form=new FormData(e.currentTarget);
            const slot=String(form.get('slot')).trim(),model=String(form.get('model')).trim();
            const ids=form.getAll('ports').map(String);
            if(slots&&!slots.includes(slot))return setMessage('This chassis has no such replaceable slot.');
            if(slots&&hw.parts.filter(p=>p.kind===kind&&p.model).length>=slots.length)return setMessage('All bays occupied.');
            const prior=hw.parts.find(p=>p.slot===slot);
            if(!slot||!model || prior?.model || (prior && prior.kind!==kind))return setMessage('Enter a free slot and part number.');
            if(mapped && !prior && !ids.length)return setMessage('Select the ports served by this slot.');
            if(update({parts:[...hw.parts.filter(p=>p!==prior),{kind,slot,model,watts:Number(form.get('power')),ports:prior?.ports??ids}]}))
              e.currentTarget.reset();
          }}>
            <label>Part<select value={kind} onChange={e=>setKind(e.target.value as Part['kind'])}>{partKinds.map(k=><option key={k}>{k}</option>)}</select></label>
            <label>Slot{slots?<select key={kind} required name="slot">
              {!slots.length&&<option value="">Fixed hardware</option>}
              {slots.map(s=><option key={s}>{s}</option>)}
            </select>:<input name="slot" required maxLength={24} placeholder="A1"/>}</label>
            <label>Model<input name="model" required maxLength={72}/></label>
            <label>Extra load W<input name="power" type="number" step="any" min="0" placeholder="0"/></label>
            {mapped&&<label className="full">Mapped ports<select name="ports" multiple>
              {ports.filter(p=>!hw.parts.some(s=>s.ports.includes(p.id)) && (kind==='Line card'||p.type===kind.split(' ')[0]?.toLowerCase())).map(p=>
                <option key={p.id} value={p.id}>{p.name} · {p.type}</option>)}
            </select></label>}
            <button disabled={slots?.length===0}>Install part</button>
          </form>
          <h4>Design inputs</h4>
          <small>For a stack ring, set the same stack ID on each member and assign both peers reciprocally. Two members use two parallel links.</small>
          <form key={JSON.stringify(hw)} onSubmit={e=>{
            e.preventDefault();const f=new FormData(e.currentTarget);
            const n=(k:string)=>Number(f.get(k))||undefined;
            const mm=(k:string)=>f.get(k)==null||f.get(k)===''?undefined:Number(f.get(k));
            update({access:profile?{vent:mm('vent'),adjacent:mm('adjacent'),required:mm('required'),available:mm('available')}:hw.access,airflow:String(f.get('airflow')),depth:n('depth'),stack:String(f.get('stack')).trim(),
              peers:f.getAll('peer').map(String).filter(Boolean),uplink:n('uplink'),demand:n('demand'),maxRatio:n('ratio')});
          }}>
            {profile&&<>
              <label>Vent gap mm<input name="vent" type="number" min="0" defaultValue={hw.access?.vent}/></label>
              {profile.adjacentMm&&<label>Intake to exhaust mm<input name="adjacent" type="number" min="0" defaultValue={hw.access?.adjacent}/></label>}
              <label>Service target mm<input name="required" type="number" min="1" defaultValue={hw.access?.required}/></label>
              <label>Service space mm<input name="available" type="number" min="0" defaultValue={hw.access?.available}/></label>
            </>}
            <label>Depth mm<input type="number" min="1" name="depth" defaultValue={hw.depth} placeholder={String(item.depthMm??'—')}/></label>
            <label>Air intake<select name="airflow" defaultValue={hw.airflow}><option value="">{profile?.intake?'Auto · front + sides':'Unknown'}</option><option value="front">Front</option><option value="rear">Rear</option><option value="passive">Passive</option></select></label>
            <label>Demand Gbps<input type="number" min="0" step="any" name="demand" defaultValue={hw.demand}/></label>
            <label>Uplinks Gbps<input type="number" min="0" step="any" name="uplink" defaultValue={hw.uplink}/></label>
            <label>Max ratio : 1<input type="number" min="0.01" step="any" name="ratio" defaultValue={hw.maxRatio}/></label>
            <label>Stack ID<input name="stack" defaultValue={hw.stack} maxLength={40}/></label>
            {[0,1].map(i=><label key={i}>Stack peer {i+1}<select name="peer" defaultValue={hw.peers[i]}>
              <option value="">None</option>
              {project.racks.flatMap(r=>r.devices.filter(t=>t.instanceId!==id && /switch|compact/.test(catalogRegistry.get(t.catalogId)?.category??'')).map(t=>
                <option value={t.instanceId} key={t.instanceId}>{r.name} · U{t.startU} · {t.customLabel||t.catalogId}</option>))}
            </select></label>)}
            <button>Apply design inputs</button>
          </form>
        </>}
        {message&&<small role="status">{message}</small>}
      </>}
    </details>
  </section>;
}
