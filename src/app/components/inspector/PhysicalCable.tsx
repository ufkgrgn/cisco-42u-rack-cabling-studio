import {useSyncExternalStore} from 'react';
import type {CableRun} from '../../../core/types';
import {fields,physicalRun,value} from '../../../core/domain/physicalCable';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {EditCableCommand} from '../../../core/history/commands/CablingCommands';
import {reviewText} from './issueText';
import {useI18n} from '../../i18n';

const fieldLabels:Record<typeof fields[number][0],string>={
  diameterMm:'Dış çap (mm)',minBend:'En küçük yarıçap (mm)',plugMm:'Fiş / uç (mm)',
  bootMm:'Kılıf / uç (mm)',serviceMm:'Servis payı (mm)',tolerancePct:'Tolerans (%)',
  doorMm:'Kapak boşluğu (mm)',massPerM:'Kütle (g/m)',trayMm:'Tepsi açıklığı (mm)',
  trayRiseMm:'Tepsi yükseltisi (mm)',pullLimitN:'Çekme sınırı (N)',pullN:'Saha çekme kuvveti (N)'
};
const defaults:Record<string,string>={plugMm:'20',bootMm:'20',tolerancePct:'5',serviceMm:'0',trayRiseMm:'100'};
export function PhysicalCable({cable:c}:{cable:CableRun}){
  const { t } = useI18n();
  useSyncExternalStore(engineBridge.subscribeRoutes,engineBridge.getRouteRevision);
  const route=engineBridge.routeMetrics?.(c.id);
  const run=route&&physicalRun(c,route);
  const inter=c.from.rackId!==c.to.rackId;
  const structured=c.routingStyle==='structured';
  const inputs=fields.filter(([key])=>!key.startsWith('tray')||(inter&&structured));
  const guides=engineBridge.guideIds?.(c)??[];
  return <div className="engineering-panel">
    {run?.warnings.map(w=><small data-warn key={w}>{t(reviewText(w),w)}</small>)}
    <details>
      <summary>{t('Fiziksel güzergâh', 'Physical route')} · {run?run.meters.toFixed(3)+' m':t('Kullanılamıyor', 'Unavailable')}</summary>
      {route&&run?<div className="grid gap-1 tabular-nums">
        <small>{structured?t('Yapısal', 'Structured')+' · '+new Set(guides).size+' '+t('kılavuz', 'guides'):t('Doğrudan · düz hat tahmini', 'Direct · straight-line estimate')}</small>
        {([[t('Yatay', 'Horizontal'),route.horizontalMm],[t('Dikey', 'Vertical'),route.verticalMm],[t('Derinlik', 'Depth'),route.depthMm],
          [t('Tepsi', 'Tray'),route.trayMm],[t('Köşe düzeltmesi', 'Corner correction'),-route.trimMm],[t('Merkez hat', 'Centerline'),run.path],
          [t('Fiş + kılıf', 'Plugs + boots'),run.connectors],[t('Servis payı', 'Service loop'),run.service],[t(`Tolerans %${run.tolerance}`, `Tolerance ${run.tolerance}%`),run.allowance]
          ] as const).filter(([,mm])=>mm!==0).map(([label,mm])=><div key={label} className="flex justify-between"><span>{label}</span><span>{Number(mm.toFixed(1))} mm</span></div>)}
        {structured&&<small>{t('En dar bükülme', 'Tightest bend')} · {Number.isFinite(route.radiusMm)?route.radiusMm.toFixed(1)+' mm':t('düz', 'straight')}</small>}
        {run.grams!=null&&<small>{t('Tahmini kütle', 'Estimated mass')} · {run.grams.toFixed(1)} g</small>}
        {run.requiredGap!=null&&<small>{t('Gereken tahmini kapak boşluğu', 'Estimated door gap needed')} · {run.requiredGap.toFixed(1)} mm</small>}
        {inter&&structured&&<small>{t('Tepsi, aynı odada yerleştirilmiş kabinleri veya proje sırasındaki bitişik kabinleri kullanır. Geçersiz kılmak için gerçek açıklığı girin.', 'Tray uses placed cabinets in one room or adjacent racks in project order. Enter the actual span to override.')}</small>}
        <small>{t('Port ve kılavuz merkezlerinden tahmin edilir. Uç başına varsayılan · fiş 20 mm + kılıf 20 mm. Ölçülen uzunluk önceliklidir.', 'Estimate from port and guide centers. Defaults per end · plug 20 mm + boot 20 mm. Measured length takes priority.')}</small>
      </div>:<small>{t('Tam tahmin için her iki port da bu yüzde görünür olmalıdır.', 'Both ports must be visible on this face for a complete estimate.')}</small>}
      <form key={c.id+JSON.stringify(c.extensions)} onSubmit={e=>{
        e.preventDefault();
        const data=new FormData(e.currentTarget),extensions={...c.extensions};
        for(const [k] of inputs){
          if(!data.get(k))delete extensions[k];
          else extensions[k]=Number(data.get(k));
        }
        engineBridge.dispatchCommand(new EditCableCommand(c.id,{extensions}));
      }}>
        {inputs.map(([key,label])=><label key={key}>{t(fieldLabels[key],label)}
          <input name={key} type="number" min={['diameterMm','minBend','massPerM','pullLimitN'].includes(key)?.01:0}
            step="any" max="10000000" placeholder={defaults[key]??t('Bilinmiyor', 'Unknown')} defaultValue={value(c.extensions?.[key])}/>
        </label>)}
        <button>{t('Fiziksel ayarları uygula', 'Apply physical settings')}</button>
      </form>
    </details>
  </div>;
}
