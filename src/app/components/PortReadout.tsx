import {cableLabel} from '../../core/domain/cableLabels';
import {useLayoutEffect,useRef} from 'react';
import { getProjectIndexes, useProjectStore, type ProjectLookupIndexes } from '../../core/state/projectStore';
import { getCatalogItem } from '../../core/catalog/catalogRegistry';
import type { CableEndpoint } from '../../core/types';
import type { PixiCanvas } from '../../engine/canvas/PixiCanvas';
import { makePortKey } from '../../engine/spatial/worldGeometry';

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
  return <canvas className="port-lens" aria-label="Port magnifier" width={480} height={188} ref={ref}/>;
}

export function PortReadout({ep, engine, host}: {
  ep: CableEndpoint; engine: PixiCanvas; host: HTMLElement;
}) {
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
  const left = Math.max(8,Math.min(host.clientWidth - 278,x-135));
  const gap = Math.min(46,Math.max(22,engine.camera.zoom * 8));
  const lens=engine.magnifier && engine.camera.zoom<3;
  const above = y > (lens?224:120) + gap;
  return (
    <div role="tooltip" className="port-readout" style={{left,top:y+(above?-gap:gap),transform:above?'translateY(-100%)':undefined}}>
      {lens && <PortLens engine={engine} ep={ep} color={cable?.color}/>}
      <strong>U{indexes.deviceById.get(ep.deviceInstanceId)?.startU} · {title.model} / {title.port}</strong>
      {other && cable ? <>
        <span>U{indexes.deviceById.get(remote!.deviceInstanceId)?.startU} · {other.model} · {other.port}</span>
        <span className="flex gap-2 items-center">
          <i style={{background:cable.color}}/>
          <span className="truncate" title={cable.id}>{cableLabel(cable.id)}</span>
          <span className="capitalize">{cable.category}</span>
          {length ? <span className="whitespace-nowrap ml-auto">{!cable.lengthMeters && '≈ '}{Number(length.toFixed(2))} m</span> : null}
        </span>
      </> : <span>{point.type} · Free · Drag to connect</span>}
      {cable && <small>Drag to disconnect</small>}
    </div>
  );
}
