import {useState} from 'react';
import {mechanics,modeledPorts,accessChecks} from '../../../core/catalog/mechanics';
import type {Chassis} from '../../../core/domain/hardware';
import type {DeviceCatalogItem} from '../../../core/types';
import {physicalProfile} from '../../../core/catalog/physicalProfiles';

export function PhysicalDetails({item,override,hw}:{hw:Chassis;item?:DeviceCatalogItem;override?:number|null}){
  const spec=physicalProfile(item);
  const [show,setShow]=useState(false);
  const m=mechanics(item);
  if(!spec||!m||!item)return <div className="text-xs text-[var(--text-muted)]">
    {item?.isCustom?'Custom hardware':'Catalog hardware'} · Dimensions unverified
  </div>;
  return <details className="rounded border border-[var(--border-color)] bg-[var(--bg-surface)] p-2.5 text-xs">
    <summary className="cursor-pointer font-semibold text-[var(--accent)]">
      {spec.pid} · Cisco specs
    </summary>
    <div className="mt-2 space-y-2 text-[var(--text-muted)]">
      <p className="text-[var(--text-primary)]">H × W × D · {spec.heightMm} × {spec.widthMm} × {spec.depthMm} mm</p>
      {spec.bareDepthMm&&<p>Bare chassis depth · {spec.bareDepthMm} mm</p>}
      <p>Reference mass · {spec.weightKg} kg<br/>{spec.source.configuration}</p>
      <p>{m.fanCount} {m.fixedFans?'fixed':'replaceable'} fans · 2 PSU bays<br/>Uplink · {m.uplink}</p>
      <p>Intake · {hw.airflow?hw.airflow+' (project)':m.intake?'front + sides → rear':'unverified'}</p>
      <div className="border-y border-[var(--border-color)] py-2">
        {accessChecks(m,hw.access??{}).map(c=><p key={c.label} className={c.status==='Short'?'text-[var(--status-warn)]':''}>
          {c.label} · {c.actual??'—'} / {c.target??'—'} mm · {c.status}</p>)}
        <small>Actual / target · Set service target and site measurements in Hardware.</small>
      </div>
      <details onToggle={e=>setShow(e.currentTarget.open)}>
        <summary className="cursor-pointer text-[var(--accent)]">Modeled port centers · mm</summary>
        <p>XY from upper left of each face. Z from front. Estimated from the catalog layout.</p>
        {show&&<div className="max-h-48 overflow-auto"><table className="w-full text-right font-mono">
          <thead><tr><th>Port</th><th>X</th><th>Y</th><th>Z</th></tr></thead>
          <tbody>{modeledPorts(item,override??undefined).map(p=><tr key={p.face+p.id}><td title={p.id}>{p.face==='front'?'F':'R'} · {p.name}</td><td>{p.x.toFixed(1)}</td><td>{p.y.toFixed(1)}</td><td>{p.z.toFixed(1)}</td></tr>)}</tbody>
        </table></div>}
      </details>
      <div className="flex gap-2 text-[var(--accent)]">
        {Object.entries(m.sources).map(([name,url])=><a key={name} href={url} target="_blank" rel="noopener noreferrer" className="capitalize underline">{name}</a>)}
      </div>
      <a className="block underline text-[var(--accent)]" href={spec.source.url} target="_blank" rel="noopener noreferrer">{spec.source.citation}</a>
      <p>Reviewed {spec.reviewed}</p>
    </div>
    {override!=null&&<p className="mt-1 text-[var(--status-warn)]">Project depth override · {override} mm</p>}
  </details>;
}
