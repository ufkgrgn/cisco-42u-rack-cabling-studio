import {useMemo,useState,useSyncExternalStore} from 'react';
import {reviewDesign} from '../../../core/domain/designReview';
import type {EngineeringIssue} from '../../../core/domain/engineeringChecks';
import {catalogRegistry} from '../../../core/catalog/catalogRegistry';
import {useProjectStore} from '../../../core/state/projectStore';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {issueText} from './issueText';
import {getProjectIndexes} from '../../../core/state/projectStore';
import {tx,useI18n} from '../../i18n';

function download(parts:Map<string,number>){
  const rows=[`${tx('Parça', 'Part')},${tx('Adet', 'Quantity')}`];
  for(const [name,n] of parts){
    const safe=/^[\s=+@-]/.test(name)?"'"+name:name;
    rows.push('"'+safe.replaceAll('"','""')+'",'+n);
  }
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob(['\ufeff'+rows.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  link.download='rack-studio-bom.csv';link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

export function DesignReview({baseline,onFocus}:{baseline:EngineeringIssue[];onFocus:(issue:EngineeringIssue)=>void}){
  const { t } = useI18n();
  const project=useProjectStore(s=>s.project);
  const revision=useSyncExternalStore(engineBridge.subscribeRoutes,engineBridge.getRouteRevision);
  const [page,setPage]=useState(0);
  const [severity,setSeverity]=useState('all');
  const [show,setShow]=useState(false);
  const report=useMemo(()=>reviewDesign(project,id=>catalogRegistry.get(id),id=>engineBridge.routedLength(id),engineBridge.routeMetrics,engineBridge.guideIds),[project,revision]);
  const errors=useMemo(()=>[...baseline,...report.issues].filter(i=>i.severity==='error'),[baseline,report]);
  const warnings=useMemo(()=>[...baseline,...report.issues].filter(i=>i.severity==='warning'),[baseline,report]);
  const items=severity==='error'?errors:severity==='warning'?warnings:errors.concat(warnings);
  const last=Math.max(0,Math.ceil(items.length/8)-1),at=Math.min(last,page);
  const {total,free,unknownDepth,emptyCages,checkedFiber,fiberCount}=report;
  const score=Math.max(0,100-10*errors.length-2*warnings.length);
  return <section className="engineering-panel design-review">
    <header>{t('Tasarım incelemesi · Tüm kabinler', 'Design review · All racks')}</header>
    <div className="review-score" data-warn={errors.length>0}>
      <strong>{project.racks.some(r=>r.devices.length)?score+' / 100':'—'}</strong>
      <div>{errors.length} {t('hata', errors.length===1?'error':'errors')} · {warnings.length} {t('uyarı', warnings.length===1?'warning':'warnings')}</div>
    </div>
    <small>{t('Planlama puanı · Her hata için −10, her uyarı için −2 puan. Eksik veriler hariçtir. Ön tarafın soğuk koridor olduğu varsayılır.', 'Planning index · −10 per error, −2 per warning. Missing data excluded. Assumes a front cold aisle.')}</small>
    <div>{free} / {total} {t('boş ön veri portu', 'free front data ports')}</div>
    <meter min={0} max={total||1} value={total-free} aria-label={t('Dolu portlar', 'Occupied ports')}/>
    <small>{emptyCages} {t('modülsüz bağlı yuva', 'connected bays without module data')} · {unknownDepth} {t('bilinmeyen derinlik', 'unknown depths')} · {checkedFiber}/{fiberCount} {t('fiber bütçesi kontrol edildi', 'fiber budgets checked')}</small>
    <details onToggle={e=>setShow(e.currentTarget.open)}><summary>{t('İnceleme bulguları', 'Review findings')} · {errors.length+warnings.length}</summary>
      {show&&<>
        <select aria-label={t('İnceleme önem derecesi', 'Review severity')} value={severity} onChange={e=>{setSeverity(e.target.value);setPage(0);}}>
          <option value="all">{t('Tüm bulgular', 'All findings')}</option><option value="error">{t('Hatalar', 'Errors')}</option><option value="warning">{t('Uyarılar', 'Warnings')}</option>
        </select>
        {items.slice(at*8,at*8+8).map(i=><button key={i.id} data-warn={i.severity==='error'} onClick={()=>onFocus(i)}>
          {i.severity==='error'?'● ':'△ '}{t(issueText(i,getProjectIndexes(project)),i.message)}</button>)}
        {!items.length&&<small>{t('Eşleşen bulgu yok.', 'No matching findings.')}</small>}
        {last>0&&<div className="part-row"><button disabled={!at} onClick={()=>setPage(at-1)}>{t('Önceki', 'Previous')}</button>
          {at+1}/{last+1}<button disabled={at===last} onClick={()=>setPage(at+1)}>{t('Sonraki', 'Next')}</button></div>}
      </>}
    </details>
    <details><summary>{t('Malzeme listesi (BOM)', 'Bill of materials')} · {report.parts.size}</summary>
      <button onClick={()=>download(report.parts)}>{t('BOM Dışa Aktar · CSV', 'Export BOM · CSV')}</button>
      {[...report.parts].map(([name,qty])=><div className="bom-row" key={name}><span>{name}</span><b>×{qty}</b></div>)}
    </details>
  </section>;
}
