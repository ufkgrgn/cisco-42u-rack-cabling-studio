import {cableLabel} from '../../core/domain/cableLabels';
import {useLayoutEffect,useRef} from 'react';
import { getProjectIndexes, useProjectStore, type ProjectLookupIndexes } from '../../core/state/projectStore';
import { getCatalogItem } from '../../core/catalog/catalogRegistry';
import type { CableEndpoint } from '../../core/types';
import type { PixiCanvas } from '../../engine/canvas/PixiCanvas';
import { makePortKey } from '../../engine/spatial/worldGeometry';
import { tx, useI18n } from '../i18n';

export function mediaName(category:string) {
  switch(category){
    case 'copper':return tx('Bakır','Copper');
    case 'power':return tx('Enerji','Power');
    case 'dac':return 'DAC';
    case 'fiber':return 'Fiber';
    default:return category;
  }
}

export function endpointTitle(ep: CableEndpoint, indexes: ProjectLookupIndexes) {
  const device = indexes.deviceById.get(ep.deviceInstanceId);
  const item = device && getCatalogItem(device.catalogId);
  const ports = ep.face === 'rear' && device?.face !== 'rear' ? item?.rearPorts : item?.ports;
  return {
    model: device?.customLabel || (device && 'hostname' in device && typeof device.hostname==='string' && device.hostname) || item?.modelTag || item?.name || ep.deviceInstanceId,
    port: ports?.find(p => p.id === ep.portId)?.name || ep.portId,
  };
}

function PortLens({engine,ep,color}:{engine:PixiCanvas;ep:CableEndpoint;color?:string}) {
  const { t } = useI18n();
  const ref=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    const device=engine.sceneGraph?.rackContainers.get(ep.rackId)?.deviceMap.get(ep.deviceInstanceId);
    const ctx=ref.current?.getContext('2d');
    if(!device || !ctx) return;
    device.ensureDetailedBuilt();
    const ports=device.getResolvedPorts();
    const target=ports.find(p=>p.id===ep.portId);
    if(!target) return;
    const image=device.lensSource();
    ctx.setTransform(1,0,0,1,0,0);
    ctx.fillStyle='#151c25';
    ctx.fillRect(0,0,480,188);
    ctx.setTransform(9,0,0,9,240-9*target.x,94-9*target.y);
    if(image) {
      ctx.drawImage(image,0,0,device.widthPx,device.heightPx);
    } else {
      for(const p of ports) {
        if(Math.abs(p.x-target.x)>30 || Math.abs(p.y-target.y)>14) continue;
        ctx.fillStyle='#96a6af';
        ctx.fillRect(p.x-5,p.y-4,10,8);
        ctx.fillStyle='#070d16';
        ctx.fillRect(p.x-4.5,p.y-3.5,9,7);
        ctx.fillStyle='#bdccdc';
        ctx.fillRect(p.x-4,p.y+2,8,.6);
        if(p.type==='rj45') {
          ctx.fillStyle='#f5bd56';
          for(let i=0;i<8;i++)ctx.fillRect(p.x-3+i*.8,p.y+.5,.38,2);
        }
      }
    }
    ctx.strokeStyle='#0ae0ff';
    ctx.lineWidth=.44;
    ctx.strokeRect(target.x-5.1,target.y-4.2,10.2,8.4);
    if(color) {
      ctx.fillStyle=color;
      ctx.fillRect(target.x-3,target.y-2,6,4);
      ctx.fillStyle='#ffffff80';
      ctx.fillRect(target.x-2.6,target.y-1.7,5.2,.6);
    }
  },[ep,engine,color]);
  return <canvas className="port-lens" aria-label={t('Port büyüteci', 'Port magnifier')} width={480} height={188} ref={ref}/>;
}

export function PortReadout({ep, engine, host}: {
  ep: CableEndpoint; engine: PixiCanvas; host: HTMLElement;
}) {
  const { t } = useI18n();
  const project = useProjectStore(s => s.project);
  const indexes = getProjectIndexes(project);
  const point = engine.portInteraction?.getWorldGeometry()?.portsByKey.get(makePortKey(ep.deviceInstanceId,ep.portId));
  if (!point || !engine.camera) return null;
  const {x,y} = engine.camera.worldToScreen(point.x,point.y);
  const matches = (other: CableEndpoint) => other.deviceInstanceId === ep.deviceInstanceId &&
    other.portId === ep.portId && other.face === ep.face;
  const cable = indexes.cablesByDeviceId.get(ep.deviceInstanceId)?.find(c => matches(c.from) || matches(c.to));
  const title = endpointTitle(ep,indexes);
  const remote = cable && (matches(cable.from) ? cable.to : cable.from);
  const other = remote && endpointTitle(remote,indexes);
  const length = cable && (cable.measuredLengthMeters || engine.sceneGraph?.cableBatchRenderer.routedLength(cable.id) || cable.lengthMeters);
  const width=Math.min(300,host.clientWidth-16);
  const left=Math.max(8,Math.min(host.clientWidth-width-8,x-width*.67));
  const gap=Math.min(46,Math.max(22,engine.camera.zoom*10));
  let up=y-gap-8,down=host.clientHeight-y-gap-8;
  const base=host.getBoundingClientRect();
  for(const el of host.querySelectorAll('.selection-tools,.studio-dock,.workspace-panel,.rack-map,.cable-view-modes,.patch-trigger')){
    const r=el.getBoundingClientRect();
    if(!r.width||r.right-base.left<left||r.left-base.left>left+width)continue;
    if(r.bottom-base.top<=y)up=Math.min(up,y-gap-(r.bottom-base.top)-8);
    if(r.top-base.top>=y)down=Math.min(down,r.top-base.top-y-gap-8);
  }
  const above=up>down;
  const room=above?up:down;
  const lens=engine.magnifier && engine.camera.zoom<3 && room>260;
  const dx=Math.min(width-14,Math.max(14,x-left))-x+left;
  const size=Math.hypot(dx,gap);
  const angle=Math.atan2(above?-gap:gap,dx);
  const unit=(end:CableEndpoint)=>{
    const u=indexes.deviceById.get(end.deviceInstanceId)?.startU;
    return u?'U'+u+' · ':'';
  };
  return (
    <>
    <div aria-hidden="true" className="port-leader" style={{left:x,top:y,width:size,transform:'rotate('+angle+'rad)'}}/>
    <div role="tooltip" className="port-readout" style={{left,width,maxHeight:Math.max(72,room),top:y+(above?-gap:gap),transform:above?'translateY(-100%)':undefined}}>
      {lens && <PortLens engine={engine} ep={ep} color={cable?.color}/>}
      <strong className="port-line"><span>{unit(ep)}{title.model}</span><b>{title.port}</b></strong>
      {other && cable ? <>
        <span className="port-line"><span>{unit(remote!)}{other.model}</span><b>{other.port}</b></span>
        <span className="flex gap-2 items-center">
          <i style={{background:cable.color}}/>
          <span className="truncate" title={cable.id}>{cableLabel(cable.id)}</span>
          <span className="capitalize">{mediaName(cable.category)}</span>
          {length ? <span className="whitespace-nowrap ml-auto">{!cable.measuredLengthMeters && '≈ '}{Number(length.toFixed(2))} m</span> : null}
        </span>
      </> : <span>{point.type} · {t('Boş · Bağlamak için sürükleyin', 'Free · Drag to connect')}</span>}
      {cable && <small>{t('Sökmek için sürükleyin', 'Drag to disconnect')}</small>}
    </div>
    </>
  );
}
