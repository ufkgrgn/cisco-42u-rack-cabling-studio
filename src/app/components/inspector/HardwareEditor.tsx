import {mechanics} from '../../../core/catalog/mechanics';
import {useMemo,useState} from 'react';
import {chassis,emptySlot,extraWatts,fitsModule,moduleAt,optics,partKinds,type Part} from '../../../core/domain/hardware';
import {isSfpCageType} from '../../../core/domain/networkRules';
import {EngineeringCommand} from '../../../core/history/commands/EngineeringCommand';
import {getProjectIndexes,useProjectStore} from '../../../core/state/projectStore';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {catalogRegistry} from '../../../core/catalog/catalogRegistry';
import type {DeviceInstance} from '../../../core/persistence/schemas';
import {tx,useI18n} from '../../i18n';

export function HardwareEditor({id,portId}:{id:string;portId?:string}){
  const { t } = useI18n();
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
    setMessage(result.success?tx('Donanım güncellendi', 'Hardware updated'):result.error??tx('Güncelleme başarısız', 'Update failed'));
    return result.success;
  }
  const update=(fields:Partial<typeof hw>)=>submit({...d.extensions,studioChassis:{...hw,...fields}});
  const mapped=kind==='Line card'||kind.endsWith('cassette');
  return <section className="engineering-panel hardware-editor">
    <details open={!!portId||open} onToggle={e=>setOpen(e.currentTarget.open)}>
      <summary>{t('Donanım', 'Hardware')} · {hw.parts.filter(p=>p.model).length+cages.filter(p=>moduleAt(d,p.id)).length} {t('takılı', 'installed')}</summary>
      {(open||portId)&&<>
        <small>{item.modelTag||item.name} · +{extraWatts(d).toFixed(1)} W</small>
        {cage&&<>
          {!portId && <label>{t('Modül yuvası', 'Module bay')}<select value={cage.id} onChange={e=>{setSelected(e.target.value);setMessage('');}}>
            {cages.map(p=><option key={p.id} value={p.id}>{p.name} · {p.type.toUpperCase()} · {moduleAt(d,p.id)?.partNumber??'—'}</option>)}
          </select></label>}
          <label>{t('Alıcı-verici (Transceiver)', 'Transceiver')}<select aria-label={t('Alıcı-verici', 'Transceiver')} value={module?.id??''} disabled={!!emptySlot(d,cage.id)}
            onChange={e=>{
              const cfg={...d.portsConfig?.[cage.id]};
              if(e.target.value)cfg.studioModule=e.target.value;else delete cfg.studioModule;
              submit(d.extensions,{...d.portsConfig,[cage.id]:cfg});
            }}>
            <option value="">{t('Belirtilmemiş', 'Unspecified')} · {cage.type.toUpperCase()}</option>
            {[...optics.values()].filter(m=>fitsModule(item,cage,m)).map(m=>
              <option key={m.id} value={m.id}>{m.partNumber} · {m.connector.toUpperCase()}</option>)}
          </select></label>
          {module&&<small>{module.standard} · {module.mediaType} · ≤ {module.maxReachMeters} m · {module.powerWatts} W</small>}
          <small>{linked?t('Bağlı · değiştirdikten sonra ortam uyumunu kontrol edin. ', 'Connected · check media after changing. '):''}{item.compatibleTransceivers?.length?t('Katalog uyumluluk listesi', 'Catalog allowlist'):t('Yalnızca form faktörü eşleşmesi · üretici desteğini doğrulayın', 'Form factor match only · verify vendor support')}</small>
        </>}
        {!portId&&<>
          <h4>{t('Şasi ve yuvalar', 'Chassis & slots')}</h4>
          <small>{t('Kullanıcı tanımlı yuvalar mevcut katalog portlarını kullanır. Eşlenmiş portları devre dışı bırakmak için modülü temizleyin.', 'User-defined slots use existing catalog ports. Clear a module to disable its mapped ports.')}</small>
          {hw.parts.map((p,i)=><div key={p.slot} className="part-row">
            <b>{p.slot} · {p.kind}</b><small>{p.model||t('Boş', 'Vacant')} · {p.ports.length} {t('port', 'ports')} · {p.watts} W</small>
            <button onClick={()=>{
              if(p.model && p.ports.some(k=>busy(k)||moduleAt(d,k)))return setMessage(tx('Önce bağlı kabloları ve optikleri kaldırın.', 'Remove attached cables and optics first.'));
              update({parts:hw.parts.filter((_,j)=>j!==i)});
            }}>{t('Yuvayı kaldır', 'Remove slot')}</button>
            {p.model && <button onClick={()=>{
              if(p.ports.some(k=>busy(k)||moduleAt(d,k)))return setMessage(tx('Önce bağlı kabloları ve optikleri kaldırın.', 'Remove attached cables and optics first.'));
              update({parts:hw.parts.map(t=>t===p?{...p,model:'',watts:0}:t)});
            }}>{t('Boşalt', 'Empty')}</button>}
          </div>)}
          <form onSubmit={e=>{
            e.preventDefault();const form=new FormData(e.currentTarget);
            const slot=String(form.get('slot')).trim(),model=String(form.get('model')).trim();
            const ids=form.getAll('ports').map(String);
            if(slots&&!slots.includes(slot))return setMessage(tx('Bu şaside böyle bir değiştirilebilir yuva yok.', 'This chassis has no such replaceable slot.'));
            if(slots&&hw.parts.filter(p=>p.kind===kind&&p.model).length>=slots.length)return setMessage(tx('Tüm yuvalar dolu.', 'All bays occupied.'));
            const prior=hw.parts.find(p=>p.slot===slot);
            if(!slot||!model || prior?.model || (prior && prior.kind!==kind))return setMessage(tx('Boş bir yuva ve parça numarası girin.', 'Enter a free slot and part number.'));
            if(mapped && !prior && !ids.length)return setMessage(tx('Bu yuvanın hizmet verdiği portları seçin.', 'Select the ports served by this slot.'));
            if(update({parts:[...hw.parts.filter(p=>p!==prior),{kind,slot,model,watts:Number(form.get('power')),ports:prior?.ports??ids}]}))
              e.currentTarget.reset();
          }}>
            <label>{t('Parça', 'Part')}<select value={kind} onChange={e=>setKind(e.target.value as Part['kind'])}>{partKinds.map(k=><option key={k}>{k}</option>)}</select></label>
            <label>{t('Yuva', 'Slot')}{slots?<select key={kind} required name="slot">
              {!slots.length&&<option value="">{t('Sabit donanım', 'Fixed hardware')}</option>}
              {slots.map(s=><option key={s}>{s}</option>)}
            </select>:<input name="slot" required maxLength={24} placeholder="A1"/>}</label>
            <label>Model<input name="model" required maxLength={72}/></label>
            <label>{t('Ek güç yükü (W)', 'Extra load W')}<input name="power" type="number" step="any" min="0" placeholder="0"/></label>
            {mapped&&<label className="full">{t('Eşlenen portlar', 'Mapped ports')}<select name="ports" multiple>
              {ports.filter(p=>!hw.parts.some(s=>s.ports.includes(p.id)) && (kind==='Line card'||p.type===kind.split(' ')[0]?.toLowerCase())).map(p=>
                <option key={p.id} value={p.id}>{p.name} · {p.type}</option>)}
            </select></label>}
            <button disabled={slots?.length===0}>{t('Parça tak', 'Install part')}</button>
          </form>
          <h4>{t('Tasarım girdileri', 'Design inputs')}</h4>
          <small>{t('Bir stack halkası için her üyeye aynı Stack ID değerini verin ve iki komşuyu karşılıklı atayın. İki üye iki paralel hat kullanır.', 'For a stack ring, set the same stack ID on each member and assign both peers reciprocally. Two members use two parallel links.')}</small>
          <form key={JSON.stringify(hw)} onSubmit={e=>{
            e.preventDefault();const f=new FormData(e.currentTarget);
            const n=(k:string)=>Number(f.get(k))||undefined;
            const mm=(k:string)=>f.get(k)==null||f.get(k)===''?undefined:Number(f.get(k));
            update({access:profile?{vent:mm('vent'),adjacent:mm('adjacent'),required:mm('required'),available:mm('available')}:hw.access,airflow:String(f.get('airflow')),depth:n('depth'),stack:String(f.get('stack')).trim(),
              peers:f.getAll('peer').map(String).filter(Boolean),uplink:n('uplink'),demand:n('demand'),maxRatio:n('ratio')});
          }}>
            {profile&&<>
              <label>{t('Havalandırma boşluğu (mm)', 'Vent gap mm')}<input name="vent" type="number" min="0" defaultValue={hw.access?.vent}/></label>
              {profile.adjacentMm&&<label>{t('Giriş–çıkış mesafesi (mm)', 'Intake to exhaust mm')}<input name="adjacent" type="number" min="0" defaultValue={hw.access?.adjacent}/></label>}
              <label>{t('Servis hedefi (mm)', 'Service target mm')}<input name="required" type="number" min="1" defaultValue={hw.access?.required}/></label>
              <label>{t('Servis boşluğu (mm)', 'Service space mm')}<input name="available" type="number" min="0" defaultValue={hw.access?.available}/></label>
            </>}
            <label>{t('Derinlik (mm)', 'Depth mm')}<input type="number" min="1" name="depth" defaultValue={hw.depth} placeholder={String(item.depthMm??'—')}/></label>
            <label>{t('Hava girişi', 'Air intake')}<select name="airflow" defaultValue={hw.airflow}><option value="">{profile?.intake?t('Otomatik · ön + yanlar', 'Auto · front + sides'):t('Bilinmiyor', 'Unknown')}</option><option value="front">{t('Ön', 'Front')}</option><option value="rear">{t('Arka', 'Rear')}</option><option value="passive">{t('Pasif', 'Passive')}</option></select></label>
            <label>{t('Talep (Gbps)', 'Demand Gbps')}<input type="number" min="0" step="any" name="demand" defaultValue={hw.demand}/></label>
            <label>{t('Uplink’ler (Gbps)', 'Uplinks Gbps')}<input type="number" min="0" step="any" name="uplink" defaultValue={hw.uplink}/></label>
            <label>{t('Maks. oran : 1', 'Max ratio : 1')}<input type="number" min="0.01" step="any" name="ratio" defaultValue={hw.maxRatio}/></label>
            <label>Stack ID<input name="stack" defaultValue={hw.stack} maxLength={40}/></label>
            {[0,1].map(i=><label key={i}>{t(`Stack komşusu ${i+1}`, `Stack peer ${i+1}`)}<select name="peer" defaultValue={hw.peers[i]}>
              <option value="">{t('Yok', 'None')}</option>
              {project.racks.flatMap(r=>r.devices.filter(t=>t.instanceId!==id && /switch|compact/.test(catalogRegistry.get(t.catalogId)?.category??'')).map(t=>
                <option value={t.instanceId} key={t.instanceId}>{r.name} · U{t.startU} · {t.customLabel||t.catalogId}</option>))}
            </select></label>)}
            <button>{t('Tasarım girdilerini uygula', 'Apply design inputs')}</button>
          </form>
        </>}
        {message&&<small role="status">{message}</small>}
      </>}
    </details>
  </section>;
}
