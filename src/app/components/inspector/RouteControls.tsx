import {useSyncExternalStore} from 'react';
import type {CableRun} from '../../../core/types';
import {useProjectStore} from '../../../core/state/projectStore';
import {stockLength} from '../../../core/domain/smartPatch';
import {EditCableCommand,type CableChanges} from '../../../core/history/commands/CablingCommands';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {catalogRegistry} from '../../../core/catalog/catalogRegistry';

const subscribe=(notify:()=>void)=>engineBridge.on('routes:change',notify);
export function RouteControls({cable}:{cable:CableRun}) {
  const routed=useSyncExternalStore(subscribe,()=>engineBridge.routedLength(cable.id));
  const rack=useProjectStore(s=>s.getIndexes().rackById.get(cable.from.rackId));
  const guides=cable.from.rackId===cable.to.rackId && cable.from.face===cable.to.face ?
    rack?.devices.filter(d=>d.face===cable.from.face && d.uHeight<=2 && catalogRegistry.get(d.catalogId)?.category==='organizer') ?? [] : [];
  const guide=guides.find(d=>d.instanceId===cable.extensions?.studioOrganizer);
  const edit=(changes:CableChanges)=>engineBridge.dispatchCommand(new EditCableCommand(cable.id,changes));
  const needed=cable.measuredLengthMeters || routed;
  const suggested=needed ? stockLength(needed) : undefined;
  return <section className="route-controls">
    {cable.routingStyle==='structured' && <>
      <label>Side duct<select value={cable.ductSide??'auto'} onChange={e=>edit({ductSide:e.target.value as CableRun['ductSide']})}>
        <option value="auto">Automatic</option><option value="left">Left</option><option value="right">Right</option>
      </select></label>
      {!!guides.length && <label>Organizer<select value={guide?.instanceId??''} onChange={e=>{
        const extensions={...cable.extensions};
        if (e.target.value) extensions.studioOrganizer=e.target.value;else delete extensions.studioOrganizer;
        edit({extensions});
      }}>
        <option value="">Automatic</option>{guides.map(d=><option key={d.instanceId} value={d.instanceId}>U{d.startU} · {d.customLabel || catalogRegistry.get(d.catalogId)?.name}</option>)}
      </select></label>}
      <label><input type="checkbox" checked={cable.extensions?.studioBundle!==false}
        onChange={e=>edit({extensions:{...cable.extensions,studioBundle:e.target.checked}})}/> Bundle parallel runs</label>
      <small>In Cabling, drag the selected cable onto a side duct or organizer.</small>
    </>}
    <div>{cable.measuredLengthMeters?'Measured':'Routed'} · {needed ? Number(needed.toFixed(2))+' m' : 'Unavailable'}</div>
    {suggested ? <button disabled={cable.purchaseLengthMeters===suggested} onClick={()=>edit({purchaseLengthMeters:suggested})}>
      {cable.purchaseLengthMeters===suggested?'Purchase length':'Use standard length'} · {suggested} m
    </button> : needed ? <small>Custom length required</small> : null}
    {cable.purchaseLengthMeters && cable.purchaseLengthMeters!==suggested && <small>Current order · {cable.purchaseLengthMeters} m</small>}
  </section>;
}
