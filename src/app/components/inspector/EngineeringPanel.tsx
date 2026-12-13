import {guideLoads} from '../../../core/domain/physicalCable';
import {useMemo,useState,useSyncExternalStore} from 'react';
import {catalogRegistry as catalog} from '../../../core/catalog/catalogRegistry';
import {useProjectStore} from '../../../core/state/projectStore';
import {useSelectionStore} from '../../../core/state/selectionStore';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {EngineeringCommand} from '../../../core/history/commands/EngineeringCommand';
import {opticalBudget} from '../../../core/domain/designReview';
import {EditCableCommand} from '../../../core/history/commands/CablingCommands';
import {ductLoad,failurePoints,feedStatus,numeric,poeLoad,polarity,portInfo,vlanColor,weightCenter} from '../../../core/domain/workspaceAnalysis';
import type {DeviceInstance} from '../../../core/persistence/schemas';
import {tx,useI18n} from '../../i18n';

function field(data:FormData,key:string){
  const v=data.get(key);
  return typeof v==='string' && v!==''?v:undefined;
}
function merge(prev:Record<string,unknown>|undefined,values:Record<string,unknown>){
  const result={...prev};
  for(const [k,v] of Object.entries(values)) {
    if(v===undefined)delete result[k];else result[k]=v;
  }
  return result;
}

export function EngineeringPanel({rackId}:{rackId:string}) {
  const { t } = useI18n();
  const pct=(ratio?:number)=>ratio===undefined?t('Bilinmiyor', 'Unknown'):(ratio*100).toFixed(1)+'%';
  const label=(d:DeviceInstance)=>'U'+d.startU+' · '+(d.customLabel||d.hostname||catalog.get(d.catalogId)?.modelTag||d.catalogId);
  const project=useProjectStore(s=>s.project);
  const revision=useSyncExternalStore(engineBridge.subscribeRoutes,engineBridge.getRouteRevision);
  const rack=project.racks.find(r=>r.id===rackId);
  const [deviceId,setDevice]=useState('');
  const [portId,setPort]=useState('');
  const [cableId,setCable]=useState('');
  const [linksOpen,setLinksOpen]=useState(false);
  const [riskOpen,setRiskOpen]=useState(false);
  const [fiberOpen,setFiberOpen]=useState(false);
  const [status,setStatus]=useState('');
  const devices=useMemo(()=>new Map(project.racks.flatMap(r=>r.devices.map(d=>[d.instanceId,d] as const))),[project.racks]);
  const cables=useMemo(()=>project.cables.filter(c=>c.from.rackId===rackId||c.to.rackId===rackId),[project.cables,rackId]);
  const data=useMemo(()=>failurePoints(project.cables),[project.cables]);
  const ducts=useMemo(()=>engineBridge.ductLookup?.(rackId),[rackId,revision]);
  const loads=useMemo(()=>linksOpen&&engineBridge.guideIds?guideLoads(cables,engineBridge.guideIds):undefined,[cables,linksOpen,revision]);
  const mass=useMemo(()=>rack?weightCenter(rack,catalog):{mass:0,missing:0,heightU:undefined},[rack]);
  const select=useSelectionStore(s=>s.select);
  const rackDevices=rack?.devices??[];
  const dev=rackDevices.find(d=>d.instanceId===deviceId)??rackDevices.find(d=>catalog.get(d.catalogId)?.category==='switch')??rackDevices[0];
  const item=dev && catalog.get(dev.catalogId);
  const ports=item?.ports??[];
  const port=ports.find(p=>p.id===portId)??ports[0];
  const cfg=dev&&port?portInfo(dev,port.id):undefined;
  const cable=cables.find(c=>c.id===cableId)??cables[0];
  const length=cable && (cable.measuredLengthMeters||engineBridge.routedLength(cable.id)||cable.lengthMeters);
  const optical=cable && length && cable.category==='fiber'?opticalBudget(cable,length):undefined;
  const fields=[
    ['maxReach',t('Maks. mesafe (m)', 'Max reach m')],
    ['minBend',t('Min. bükülme (mm)', 'Min bend mm')],
    ['actualBend',t('Saha bükülme (mm)', 'Field bend mm')],
    ...(cable?.category==='fiber'?[
      ['budgetDb',t('Hat bütçesi (dB)', 'Link budget dB')],
      ['dbPerKm',t('Kayıp (dB/km)', 'Loss dB/km')],
      ['fixedDb',t('Ek + konnektör (dB)', 'Splices + connectors dB')],
    ]:[]),
  ] as [string,string][];
  const powered=new Set(cables.filter(c=>c.category==='power').flatMap(c=>[c.from.deviceInstanceId,c.to.deviceInstanceId]));
  const feeds=rackDevices.filter(d=>catalog.get(d.catalogId)?.dualPsu || (catalog.get(d.catalogId)?.category!=='pdu'&&
    powered.has(d.instanceId)));
  const fibers=cables.filter(c=>c.category==='fiber');
  const bridges=cables.filter(c=>data.bridges.has(c.id));
  const cuts=rackDevices.filter(d=>data.cuts.has(d.instanceId));
  if(!rack) return null;
  function apply(command:EngineeringCommand|EditCableCommand) {
    const result=engineBridge.dispatchCommand(command);
    setStatus(result.success?tx('Projeye kaydedildi', 'Saved to project'):result.error??tx('Güncelleme başarısız', 'Update failed'));
  }
  const polarityLabel = (val: string) => val === 'Mismatch' ? t('Uyumsuz', 'Mismatch') : val === 'OK' ? t('Tamam', 'OK') : t('Bilinmiyor', 'Unknown');
  return <section className="engineering-panel" data-testid="engineering-settings">
    <header>{t('Mühendislik', 'Engineering')} · {rack.name}</header>
    <div>{t('Ekipman ağırlık merkezi', 'Equipment center')} · {mass.heightU===undefined?t('Bilinmiyor', 'Unknown'):(mass.missing?t('Kısmi · ', 'Partial · '):'')+mass.heightU.toFixed(2)+' U '+t('taban üstü', 'above base')}</div>
    <small>{mass.mass.toFixed(1)} kg {t('bilinen', 'known')} · {mass.missing} {t('eksik ağırlık · kabin hariç', 'missing weights · cabinet excluded')}</small>
    <details open><summary>VLAN &amp; PoE</summary>
      {rack.devices.map(d=>{
        const model=catalog.get(d.catalogId);
        const load=poeLoad(d,model);
        const vlans=[...new Set(Object.keys(d.portsConfig??{}).map(id=>portInfo(d,id).vlan).filter((v):v is number=>!!v))];
        if(!load.known && !load.budget && !vlans.length)return null;
        return <button key={d.instanceId} data-warn={(load.ratio??0)>1} onClick={()=>setDevice(d.instanceId)}>
          {label(d)} · {load.known?load.used+' W':'—'} / {load.budget?load.budget+' W':'—'} · {pct(load.ratio)}
          {vlans.map(v=><span key={v} style={{borderLeft:'5px solid #'+vlanColor(v).toString(16).padStart(6,'0')}}>VLAN {v}</span>)}
        </button>;
      })}
      <small>{t('Yalnızca girilen yükler sayılır. Yapılandırılmamış portlarda katman gösterilmez.', 'Only entered loads count. Unconfigured ports have no overlay.')}</small>
      {dev && <><label>{t('Cihaz', 'Device')}<select value={dev.instanceId} onChange={e=>{setDevice(e.target.value);setPort('');setStatus('');}}>
        {rack.devices.map(d=><option key={d.instanceId} value={d.instanceId}>{label(d)}</option>)}</select></label>
      {port && <label>Port<select value={port.id} onChange={e=>{setPort(e.target.value);setStatus('');}}>
        {ports.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      <form key={JSON.stringify([dev.instanceId,port?.id,cfg,dev.extensions])} onSubmit={e=>{
        e.preventDefault();const form=new FormData(e.currentTarget);
        const extensions=merge(dev.extensions,{weightKg:numeric(field(form,'weight')),poeBudgetWatts:numeric(field(form,'budget')),powerFeed:field(form,'feed')});
        let portsConfig=dev.portsConfig;
        if(port){
          const watts=numeric(field(form,'watts'),true);
          const values=merge(portsConfig?.[port.id],{vlan:numeric(field(form,'vlan')),poeWatts:watts,
            ...(watts && portsConfig?.[port.id]?.poeState==='off'?{poeState:'on'}:{})});
          portsConfig={...portsConfig,[port.id]:values};
        }
        apply(new EngineeringCommand(rackId,dev.instanceId,{extensions,portsConfig}));
      }}>
        {port && <><label>VLAN<input name="vlan" type="number" min="1" max="4094" defaultValue={cfg?.vlan}/></label>
          <label>{t('PoE yükü (W)', 'PoE load (W)')}<input name="watts" type="number" min="0" step="any" defaultValue={cfg?.watts}/></label></>}
        {item?.category==='pdu'?<label>{t('PDU beslemesi', 'PDU feed')}<select name="feed" defaultValue={String(dev.extensions?.powerFeed??'')}><option value="">{t('Bilinmiyor', 'Unknown')}</option><option>A</option><option>B</option></select></label>:
          <label>{t('PoE bütçesi (W)', 'PoE budget (W)')}<input name="budget" type="number" min="0.01" step="any" defaultValue={numeric(dev.extensions?.poeBudgetWatts)}/></label>}
        <label>{t('Ağırlık (kg)', 'Weight (kg)')}<input name="weight" type="number" min="0.01" step="any" placeholder={String(item?.weightKg??'')} defaultValue={numeric(dev.extensions?.weightKg)}/></label>
        <button>{t('Cihaz ayarlarını uygula', 'Apply device settings')}</button>
      </form></>}
    </details>
    <details><summary>{t('A/B beslemeleri', 'A/B feeds')} · {feeds.length}</summary>
      <small>{t('A veya B atamak için VLAN & PoE altından bir PDU seçin. Yalnızca doğrudan PDU bağlantılarını kontrol eder.', 'Select a PDU under VLAN & PoE to assign A or B. Checks direct PDU links only.')}</small>
      {feeds.map(d=><button key={d.instanceId} onClick={()=>select('device',d.instanceId)}>{label(d)} · {feedStatus(d,devices,cables,catalog)}</button>)}
    </details>
    <details onToggle={e=>setFiberOpen(e.currentTarget.open)}><summary>{t('Fiber polarite', 'Fiber polarity')} · {fibers.length}</summary>
      <small>{t('Tek damar TX/RX çiftleri. Bir kablo seçin, ardından Kablo ve kanal ayarlarından her iki ucu ayarlayın.', 'Single-strand TX/RX pairs. Choose a cable, then set both ends in Cable & duct settings.')}</small>
      {fiberOpen && fibers.map(c=><button key={c.id} data-warn={polarity(c)==='Mismatch'} onClick={()=>{setCable(c.id);select('cable',c.id);}}>{c.id} · {polarityLabel(polarity(c))}</button>)}
    </details>
    <details onToggle={e=>setLinksOpen(e.currentTarget.open)}><summary>{t('Kablo ve kanal ayarları', 'Cable & duct settings')}</summary>
      {linksOpen && cable && <><label>{t('Kablo', 'Cable')}<select value={cable.id} onChange={e=>{setCable(e.target.value);setStatus('');}}>
        {cables.map(c=><option key={c.id} value={c.id}>{c.id} · {c.category}</option>)}</select></label>
      <form key={JSON.stringify([cable.id,cable.extensions])} onSubmit={e=>{
        e.preventDefault();const form=new FormData(e.currentTarget);
        const extensions=merge(cable.extensions,{...Object.fromEntries(fields.map(([k])=>[k,numeric(field(form,k),k.endsWith('Db')||k==='dbPerKm')])),diameterMm:numeric(field(form,'diameter')),
          ...(cable.category==='fiber'?{fromSignal:field(form,'fromSignal'),toSignal:field(form,'toSignal')}:{})});
        apply(new EditCableCommand(cable.id,{extensions}));
      }}>
        {cable.category==='fiber' && (['from','to'] as const).map(side=><label key={side}>{side==='from'?t('Başlangıç', 'from'):t('Bitiş', 'to')} · {cable[side].portId}
          <select name={side+'Signal'} defaultValue={String(cable.extensions?.[side+'Signal']??'')}>
            <option value="">{t('Bilinmiyor', 'Unknown')}</option><option>TX</option><option>RX</option></select></label>)}
        <label>{t('Çap (mm)', 'Diameter (mm)')}<input name="diameter" type="number" min="0.01" step="any" defaultValue={numeric(cable.extensions?.diameterMm)}/></label>
        {fields.map(([k,lbl])=><label key={k}>{lbl}<input type="number" min="0" step="any" name={k} defaultValue={numeric(cable.extensions?.[k],true)}/></label>)}
        <small className="full">{t('Uzunluk', 'Length')} · {length?.toFixed(2)} m ({cable.measuredLengthMeters?t('ölçülen', 'measured'):engineBridge.routedLength(cable.id)?t('yönlendirilen', 'routed'):t('planlanan', 'planned')}). {t('Bakır varsayılan sınırı 100 m. Bükülme hedefleri mevcut boşluğa bağlıdır.', 'Copper default limit 100 m. Bend targets are constrained by available space.')}</small>
        {optical&&<small className="full" data-warn={optical.margin<0}>{t('Kayıp', 'Loss')} {optical.loss.toFixed(2)} dB · {t('marj', 'margin')} {optical.margin.toFixed(2)} dB</small>}
        <button>{t('Kablo ayarlarını uygula', 'Apply cable settings')}</button>
      </form></>}
      {linksOpen&&rackDevices.filter(d=>catalog.get(d.catalogId)?.category==='organizer').map(d=>{
        const load=loads?.get(d.instanceId);
        const area=numeric(d.extensions?.usableAreaMm2);
        return <form key={d.instanceId+'-'+area} onSubmit={e=>{
          e.preventDefault();
          const usableAreaMm2=numeric(field(new FormData(e.currentTarget),'area'));
          apply(new EngineeringCommand(rackId,d.instanceId,{portsConfig:d.portsConfig,extensions:merge(d.extensions,{usableAreaMm2})}));
        }}>
          <label className="full">U{d.startU} · {t('Kullanılabilir kılavuz alanı (mm²)', 'Usable guide area (mm²)')}
            <input name="area" type="number" min="0.01" step="any" defaultValue={area}/></label>
          <small className="full" data-warn={!!area&&!!load&&load.area>area}>
            {load?load.count+' '+t('hat', 'runs')+' · '+(area&&load.missing<load.count?(load.missing?'≥ ':'')+pct(load.area/area):t('Bilinmiyor', 'Unknown'))+' · '+load.missing+' '+t('eksik çap', 'missing diameters'):t('Görünür hat yok', 'No visible runs')}
          </small>
          <button>{t('Kılavuz alanını uygula', 'Apply guide area')}</button>
        </form>;
      })}
      <small>{t('Görünür yüz · taraf başına toplam kablo kesiti. Tüm kanal boyunca ihtiyatlı tahmin.', 'Visible face · total cable cross-section per side. Conservative estimate across the entire duct.')}</small>
      <form key={JSON.stringify(rack.extensions)} onSubmit={e=>{
        e.preventDefault();const form=new FormData(e.currentTarget);
        apply(new EngineeringCommand(rackId,null,{extensions:merge(rack.extensions,{leftArea:numeric(field(form,'leftArea')),rightArea:numeric(field(form,'rightArea')),
          leftInset:numeric(field(form,'leftInset'),true),rightInset:numeric(field(form,'rightInset'),true)})}));
      }}>
        {(['left','right'] as const).map(side=>{
          const ids=new Set(ducts?.[side]);
          const area=numeric(rack.extensions?.[side+'Area']);
          const load=ductLoad(cables.filter(c=>ids.has(c.id)),area);
          const sideLabel = side === 'left' ? t('Sol', 'left') : t('Sağ', 'right');
          return <label key={side}>{sideLabel} {t('alan (mm²)', 'area (mm²)')}<input type="number" min="0.01" step="any" name={side+'Area'} defaultValue={area}/>
            <small data-warn={(load.ratio??0)>1}>{ducts?(!area || (ids.size && load.missing===ids.size)?t('Bilinmiyor', 'Unknown'):(load.missing?'≥ ':'')+pct(load.ratio))+' · '+ids.size+' '+t('hat', 'runs')+' · '+load.missing+' '+t('bilinmiyor', 'unknown'):t('Rota yok', 'No routes')}</small></label>;
        })}
        <small className="full">{t('Her dış kabin kenarından kanal merkezine mesafe. Boş bırakılırsa ray ile duvar arasındaki orta nokta kullanılır.', 'Distance from each outside cabinet edge to its duct center. Blank uses the midpoint between rail and wall.')}</small>
        {(['left','right'] as const).map(side=><label key={side+'Inset'}>{side==='left'?t('Sol', 'left'):t('Sağ', 'right')} {t('iç pay (mm)', 'inset mm')}
          <input type="number" min="0" max={rack.widthMm/2} step="any" name={side+'Inset'}
            placeholder={String(Math.max(0,(rack.widthMm-482.6)/4).toFixed(1))}
            defaultValue={numeric(rack.extensions?.[side+'Inset'],true)}/>
        </label>)}
        <button>{t('Kanal alan ve konumlarını uygula', 'Apply duct areas & positions')}</button>
      </form>
    </details>
    <details onToggle={e=>setRiskOpen(e.currentTarget.open)}><summary>{t('Tek hata noktaları', 'Single points of failure')} · {bridges.length+cuts.length}</summary>
      <small>{t('Yaprak bağlantılar dahil fiziksel cihaz grafiği. Listelenen bir cihazı veya kabloyu kaldırmak bağlı bileşeni böler. VLAN veya protokol simülasyonu yapılmaz.', 'Physical device graph including leaf links. Removing a listed device or cable splits a connected component. No VLAN or protocol simulation.')}</small>
      {cuts.map(d=><button key={d.instanceId} onClick={()=>select('device',d.instanceId)}>{label(d)}</button>)}
      {riskOpen && bridges.map(c=><button key={c.id} onClick={()=>select('cable',c.id)}>{c.id} · {c.from.portId} → {c.to.portId}</button>)}
    </details>
    {status && <small role="status">{status}</small>}
  </section>;
}
