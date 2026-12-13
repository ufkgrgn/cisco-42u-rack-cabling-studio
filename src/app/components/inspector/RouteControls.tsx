import {PhysicalCable} from './PhysicalCable';
import {useSyncExternalStore} from 'react';
import type {CableRun} from '../../../core/types';
import {useProjectStore} from '../../../core/state/projectStore';
import {stockLength,summarizeStockLengths} from '../../../core/domain/smartPatch';
import {BulkEditCablesCommand,EditCableCommand,type CableChanges,type CableEditEntry} from '../../../core/history/commands/CablingCommands';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {catalogRegistry} from '../../../core/catalog/catalogRegistry';
import {tx,useI18n} from '../../i18n';

export function RouteControls({cable}:{cable:CableRun}) {
  const { t } = useI18n();
  const routed=useSyncExternalStore(engineBridge.subscribeRoutes,()=>engineBridge.routedLength(cable.id));
  const rack=useProjectStore(s=>s.getIndexes().rackById.get(cable.from.rackId));
  const guides=cable.from.rackId===cable.to.rackId && cable.from.face===cable.to.face ?
    rack?.devices.filter(d=>d.face===cable.from.face && d.uHeight<=2 && catalogRegistry.get(d.catalogId)?.category==='organizer') ?? [] : [];
  const guide=guides.find(d=>d.instanceId===cable.extensions?.studioOrganizer);
  const edit=(changes:CableChanges)=>engineBridge.dispatchCommand(new EditCableCommand(cable.id,changes));
  const needed=cable.measuredLengthMeters || routed;
  const suggested=needed ? stockLength(needed) : undefined;
  return <section className="route-controls">
    {cable.routingStyle==='structured' && <details className="inspector-fold"><summary>{t('Yan kanal ve düzenleyici', 'Side duct & organizer')}</summary>
      <label>{t('Yan kanal', 'Side duct')}<select value={cable.ductSide??'auto'} onChange={e=>edit({ductSide:e.target.value as CableRun['ductSide']})}>
        <option value="auto">{t('Otomatik', 'Automatic')}</option><option value="left">{t('Sol', 'Left')}</option><option value="right">{t('Sağ', 'Right')}</option>
      </select></label>
      {!!guides.length && <label>{t('Düzenleyici', 'Organizer')}<select value={guide?.instanceId??''} onChange={e=>{
        const extensions={...cable.extensions};
        if (e.target.value) extensions.studioOrganizer=e.target.value;else delete extensions.studioOrganizer;
        edit({extensions});
      }}>
        <option value="">{t('Otomatik', 'Automatic')}</option>{guides.map(d=><option key={d.instanceId} value={d.instanceId}>U{d.startU} · {d.customLabel || catalogRegistry.get(d.catalogId)?.name}</option>)}
      </select></label>}
      <label><input type="checkbox" checked={cable.extensions?.studioBundle!==false}
        onChange={e=>edit({extensions:{...cable.extensions,studioBundle:e.target.checked}})}/> {t('Paralel hatları demetle', 'Bundle parallel runs')}</label>
      <small>{t('Kablolama modunda seçili kabloyu bir yan kanala veya düzenleyiciye sürükleyin.', 'In Cabling, drag the selected cable onto a side duct or organizer.')}</small>
    </details>}
    {!!cable.measuredLengthMeters&&<div>{t('Ölçülen', 'Measured')} · {cable.measuredLengthMeters} m</div>}
    <PhysicalCable cable={cable}/>
    {suggested ? <button disabled={cable.purchaseLengthMeters===suggested} onClick={()=>edit({purchaseLengthMeters:suggested})}>
      {cable.purchaseLengthMeters===suggested?t('Sipariş uzunluğu', 'Purchase length'):t('Standart uzunluğu kullan', 'Use standard length')} · {suggested} m
    </button> : needed ? <small>{t('Özel uzunluk gerekli', 'Custom length required')}</small> : null}
    {cable.purchaseLengthMeters && cable.purchaseLengthMeters!==suggested && <small>{t('Mevcut sipariş', 'Current order')} · {cable.purchaseLengthMeters} m</small>}
  </section>;
}

export function GroupRouteControls({cables}:{cables:readonly CableRun[]}) {
  const { t } = useI18n();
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
      tx('Grup yan kanalını ayarla', 'Set group side duct')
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
      tx('Grup düzenleyicisini ayarla', 'Set group organizer')
    ));
  };

  const applyBundling=(checked:boolean)=>{
    engineBridge.dispatchCommand(new BulkEditCablesCommand(
      cables.map(c=>({cableId:c.id,changes:{extensions:{...c.extensions,studioBundle:checked}}})),
      tx('Grup demetlemeyi değiştir', 'Toggle group bundling')
    ));
  };

  return <section className="route-controls" data-testid="group-route-controls">
    <label>{t('Yan kanal', 'Side duct')}
      <select aria-label={t('Grup yan kanalı', 'Group side duct')} value={ductValue} onChange={e=>applyDuct(e.target.value)}>
        {ductValue==='mixed' && <option value="mixed">{t('Karışık', 'Mixed')}</option>}
        <option value="auto">{t('Otomatik', 'Automatic')}</option>
        <option value="left">{t('Sol', 'Left')}</option>
        <option value="right">{t('Sağ', 'Right')}</option>
      </select>
    </label>
    {!!guides.length && <label>{t('Düzenleyici', 'Organizer')}
      <select aria-label={t('Grup düzenleyicisi', 'Group organizer')} value={orgValue} onChange={e=>applyOrganizer(e.target.value)}>
        {orgValue==='mixed' && <option value="mixed">{t('Karışık', 'Mixed')}</option>}
        <option value="">{t('Otomatik', 'Automatic')}</option>
        {guides.map(d=><option key={d.instanceId} value={d.instanceId}>U{d.startU} · {d.customLabel || catalogRegistry.get(d.catalogId)?.name}</option>)}
      </select>
    </label>}
    <label>
      <input type="checkbox" checked={allBundled} onChange={e=>applyBundling(e.target.checked)}/> {t('Paralel hatları demetle', 'Bundle parallel runs')}
    </label>
    {!!summary.length && <div className="length-chips">
      {summary.map(s=><span key={s.meters}>{s.count} × {s.meters} m</span>)}
    </div>}
    {!!recommended.length && <button type="button" disabled={!lengthEdits.length}
      onClick={()=>engineBridge.dispatchCommand(new BulkEditCablesCommand(lengthEdits,tx('Standart uzunlukları uygula', 'Apply standard lengths')))}>
      {lengthEdits.length ? `${t('Standart uzunlukları uygula', 'Apply standard lengths')} (${lengthEdits.length})` : t('Standart uzunluklar uygulandı', 'Standard lengths applied')}
    </button>}
    <small>{t('Kablolama modunda, grubu yeniden yönlendirmek için seçili kablolardan birini yan kanala veya düzenleyiciye sürükleyin.', 'In Cabling, drag any selected cable onto a side duct or organizer to reroute the group.')}</small>
  </section>;
}
