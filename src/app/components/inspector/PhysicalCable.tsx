import {useSyncExternalStore} from 'react';
import type {CableRun} from '../../../core/types';
import {fields,physicalRun,value} from '../../../core/domain/physicalCable';
import {engineBridge} from '../../../engine/bridge/EngineBridge';
import {EditCableCommand} from '../../../core/history/commands/CablingCommands';

const defaults:Record<string,string>={plugMm:'20',bootMm:'20',tolerancePct:'5',serviceMm:'0',trayRiseMm:'100'};
export function PhysicalCable({cable:c}:{cable:CableRun}){
  useSyncExternalStore(engineBridge.subscribeRoutes,engineBridge.getRouteRevision);
  const route=engineBridge.routeMetrics?.(c.id);
  const run=route&&physicalRun(c,route);
  const inter=c.from.rackId!==c.to.rackId;
  const structured=c.routingStyle==='structured';
  const inputs=fields.filter(([key])=>!key.startsWith('tray')||(inter&&structured));
  const guides=engineBridge.guideIds?.(c)??[];
  return <div className="engineering-panel">
    {run?.warnings.map(w=><small data-warn key={w}>{w}</small>)}
    <details>
      <summary>Physical route · {run?run.meters.toFixed(3)+' m':'Unavailable'}</summary>
      {route&&run?<div className="grid gap-1 tabular-nums">
        <small>{structured?'Structured · '+new Set(guides).size+' guides':'Direct · straight-line estimate'}</small>
        {([['Horizontal',route.horizontalMm],['Vertical',route.verticalMm],['Depth',route.depthMm],
          ['Tray',route.trayMm],['Corner correction',-route.trimMm],['Centerline',run.path],
          ['Plugs + boots',run.connectors],['Service loop',run.service],['Tolerance '+run.tolerance+'%',run.allowance]
          ] as const).filter(([,mm])=>mm!==0).map(([label,mm])=><div key={label} className="flex justify-between"><span>{label}</span><span>{Number(mm.toFixed(1))} mm</span></div>)}
        {structured&&<small>Tightest bend · {Number.isFinite(route.radiusMm)?route.radiusMm.toFixed(1)+' mm':'straight'}</small>}
        {run.grams!=null&&<small>Estimated mass · {run.grams.toFixed(1)} g</small>}
        {run.requiredGap!=null&&<small>Estimated door gap needed · {run.requiredGap.toFixed(1)} mm</small>}
        {inter&&structured&&<small>Tray uses placed cabinets in one room or adjacent racks in project order. Enter the actual span to override.</small>}
        <small>Estimate from port and guide centers. Defaults per end · plug 20 mm + boot 20 mm. Measured length takes priority.</small>
      </div>:<small>Both ports must be visible on this face for a complete estimate.</small>}
      <form key={c.id+JSON.stringify(c.extensions)} onSubmit={e=>{
        e.preventDefault();
        const data=new FormData(e.currentTarget),extensions={...c.extensions};
        for(const [k] of inputs){
          if(!data.get(k))delete extensions[k];
          else extensions[k]=Number(data.get(k));
        }
        engineBridge.dispatchCommand(new EditCableCommand(c.id,{extensions}));
      }}>
        {inputs.map(([key,label])=><label key={key}>{label}
          <input name={key} type="number" min={['diameterMm','minBend','massPerM','pullLimitN'].includes(key)?.01:0}
            step="any" max="10000000" placeholder={defaults[key]??'Unknown'} defaultValue={value(c.extensions?.[key])}/>
        </label>)}
        <button>Apply physical settings</button>
      </form>
    </details>
  </div>;
}
