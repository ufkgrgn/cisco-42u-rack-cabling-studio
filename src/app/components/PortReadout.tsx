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
    model: device?.customLabel || item?.modelTag || item?.name || ep.deviceInstanceId,
    port: ports?.find(p => p.id === ep.portId)?.name || ep.portId,
  };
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
  const other = cable && endpointTitle(matches(cable.from) ? cable.to : cable.from,indexes);
  const length = cable && (cable.lengthMeters || engine.sceneGraph?.cableBatchRenderer.routedLength(cable.id));
  const left = Math.max(8,Math.min(host.clientWidth - 278,x-135));
  const gap = Math.min(46,Math.max(22,engine.camera.zoom * 8));
  const above = y > 120 + gap;
  return (
    <div role="tooltip" className="port-readout" style={{left,top:y+(above?-gap:gap),transform:above?'translateY(-100%)':undefined}}>
      <strong>{title.model} / {title.port}</strong>
      {other && cable ? <>
        <span>{other.model} · {other.port}</span>
        <span className="flex gap-2 items-center">
          <i style={{background:cable.color}}/>
          <span className="truncate" title={cable.id}>{cable.id}</span>
          <span className="capitalize">{cable.category}</span>
          {length ? <span className="whitespace-nowrap ml-auto">{!cable.lengthMeters && '≈ '}{Number(length.toFixed(2))} m</span> : null}
        </span>
      </> : <span>{point.type} · Free</span>}
    </div>
  );
}
