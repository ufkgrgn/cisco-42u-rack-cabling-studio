import {PhysicalCable} from './PhysicalCable';
import {useSyncExternalStore} from 'react';
import type {CableRun} from '../../../core/types';
import {useProjectStore} from '../../../core/state/projectStore';
import {stockLength,summarizeStockLengths} from '../../../core/domain/smartPatch';
import {BulkEditCablesCommand,EditCableCommand,type CableChanges,type CableEditEntry} from '../../../core/history/commands/CablingCommands';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {catalogRegistry} from '../../../core/catalog/catalogRegistry';

export function RouteControls({cable}:{cable:CableRun}) {
  const routed=useSyncExternalStore(engineBridge.subscribeRoutes,()=>engineBridge.routedLength(cable.id));
  const rack=useProjectStore(s=>s.getIndexes().rackById.get(cable.from.rackId));
  const guides=cable.from.rackId===cable.to.rackId && cable.from.face===cable.to.face ?
    rack?.devices.filter(d=>d.face===cable.from.face && d.uHeight<=2 && catalogRegistry.get(d.catalogId)?.category==='organizer') ?? [] : [];
  const guide=guides.find(d=>d.instanceId===cable.extensions?.studioOrganizer);
  const edit=(changes:CableChanges)=>engineBridge.dispatchCommand(new EditCableCommand(cable.id,changes));
  const needed=cable.measuredLengthMeters || routed;
  const suggested=needed ? stockLength(needed) : undefined;
  return <section className="route-controls">
    {cable.routingStyle==='structured' && <details className="inspector-fold"><summary>Side duct & organizer</summary>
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
    </details>}
    {!!cable.measuredLengthMeters&&<div>Measured · {cable.measuredLengthMeters} m</div>}
    <PhysicalCable cable={cable}/>
    {suggested ? <button disabled={cable.purchaseLengthMeters===suggested} onClick={()=>edit({purchaseLengthMeters:suggested})}>
      {cable.purchaseLengthMeters===suggested?'Purchase length':'Use standard length'} · {suggested} m
    </button> : needed ? <small>Custom length required</small> : null}
    {cable.purchaseLengthMeters && cable.purchaseLengthMeters!==suggested && <small>Current order · {cable.purchaseLengthMeters} m</small>}
  </section>;
}

export function GroupRouteControls({cables}:{cables:readonly CableRun[]}) {
  useSyncExternalStore(engineBridge.subscribeRoutes,engineBridge.getRouteRevision);
  const indexes=useProjectStore(s=>s.getIndexes());
  if (!cables.length) return null;

  const first=cables[0]!;
  const structured=cables.filter(c=>c.routingStyle==='structured');
  const ductValues=new Set(structured.map(c=>c.ductSide ?? 'auto'));
  const ductValue=ductValues.size===1 ? (structured[0]?.ductSide ?? 'auto') : 'mixed';

  const sameRackFace=cables.every(c=>
    c.from.rackId===c.to.rackId && c.from.face===c.to.face &&
    c.from.rackId===first.from.rackId && c.from.face===first.from.face
  );
  const rack=sameRackFace ? indexes.rackById.get(first.from.rackId) : undefined;
  const guides=sameRackFace
    ? rack?.devices.filter(d=>d.face===first.from.face && d.uHeight<=2 && catalogRegistry.get(d.catalogId)?.category==='organizer') ?? []
    : [];
  const orgValues=new Set(structured.map(c=>typeof c.extensions?.studioOrganizer==='string' ? c.extensions.studioOrganizer : ''));
  const orgValue=orgValues.size===1 ? ([...orgValues][0] ?? '') : 'mixed';

  const bundleValues=new Set(structured.map(c=>c.extensions?.studioBundle!==false));
  const allBundled=bundleValues.size===1 && bundleValues.has(true);

  const lengthEdits:CableEditEntry[]=[];
  const recommended:number[]=[];
  for (const cable of cables) {
    const needed=cable.measuredLengthMeters || engineBridge.routedLength(cable.id) || cable.lengthMeters;
    const std=needed ? stockLength(needed) : undefined;
    if (std) {
      recommended.push(std);
      if (cable.purchaseLengthMeters!==std) {
        lengthEdits.push({cableId:cable.id,changes:{purchaseLengthMeters:std}});
      }
    }
  }
  const summary=summarizeStockLengths(recommended);

  const applyDuct=(value:string)=>{
    if (value==='mixed') return;
    const ductSide=value as CableRun['ductSide'];
    engineBridge.dispatchCommand(new BulkEditCablesCommand(
      cables.map(c=>({cableId:c.id,changes:{ductSide,routingStyle:'structured'}})),
      'Set group side duct'
    ));
  };

  const applyOrganizer=(value:string)=>{
    if (value==='mixed') return;
    engineBridge.dispatchCommand(new BulkEditCablesCommand(
      cables.map(c=>{
        const extensions={...c.extensions};
        if (value) extensions.studioOrganizer=value;
        else delete extensions.studioOrganizer;
        return {cableId:c.id,changes:{routingStyle:'structured',extensions}};
      }),
      'Set group organizer'
    ));
  };

  const applyBundling=(checked:boolean)=>{
    engineBridge.dispatchCommand(new BulkEditCablesCommand(
      cables.map(c=>({cableId:c.id,changes:{extensions:{...c.extensions,studioBundle:checked}}})),
      'Toggle group bundling'
    ));
  };

  return <section className="route-controls" data-testid="group-route-controls">
    <label>Side duct
      <select aria-label="Group side duct" value={ductValue} onChange={e=>applyDuct(e.target.value)}>
        {ductValue==='mixed' && <option value="mixed">Mixed</option>}
        <option value="auto">Automatic</option>
        <option value="left">Left</option>
        <option value="right">Right</option>
      </select>
    </label>
    {!!guides.length && <label>Organizer
      <select aria-label="Group organizer" value={orgValue} onChange={e=>applyOrganizer(e.target.value)}>
        {orgValue==='mixed' && <option value="mixed">Mixed</option>}
        <option value="">Automatic</option>
        {guides.map(d=><option key={d.instanceId} value={d.instanceId}>U{d.startU} · {d.customLabel || catalogRegistry.get(d.catalogId)?.name}</option>)}
      </select>
    </label>}
    <label>
      <input type="checkbox" checked={allBundled} onChange={e=>applyBundling(e.target.checked)}/> Bundle parallel runs
    </label>
    {!!summary.length && <div className="length-chips">
      {summary.map(s=><span key={s.meters}>{s.count} × {s.meters} m</span>)}
    </div>}
    {!!recommended.length && <button type="button" disabled={!lengthEdits.length}
      onClick={()=>engineBridge.dispatchCommand(new BulkEditCablesCommand(lengthEdits,'Apply standard lengths'))}>
      {lengthEdits.length ? `Apply standard lengths (${lengthEdits.length})` : 'Standard lengths applied'}
    </button>}
    <small>In Cabling, drag any selected cable onto a side duct or organizer to reroute the group.</small>
  </section>;
}
