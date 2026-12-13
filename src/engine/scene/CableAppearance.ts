import {lampOffset,rj45Width,socketHeight} from './FaceplateArtwork';
import {cableLabel} from '../../core/domain/cableLabels';
import {moduleAt} from '../../core/domain/hardware';
import type { CableEndpoint, CableRun,DeviceInstance } from '../../core/types';
import { makePortKey, type WorldGeometryIndex } from '../spatial/worldGeometry';

export interface SocketFinish {
  copper:boolean;
  // Offset from socket center to the physical link indicator on an active faceplate.
  lampX?:number;
  lampY?:number;
}
export interface CableAppearance {
  caption:string;
  start?:SocketFinish;
  end?:SocketFinish;
}

// Resolve presentation data only for rendered cables. Keep it off the worker wire.
export function cableAppearance(world:WorldGeometryIndex, cable:CableRun,devices?:ReadonlyMap<string,DeviceInstance>):CableAppearance {
  function socket(ep:CableEndpoint):SocketFinish|undefined {
    if (world.activeFace!==ep.face) return;
    const device=world.devicesById.get(ep.deviceInstanceId);
    const port=world.portsByKey.get(makePortKey(ep.deviceInstanceId,ep.portId));
    if (!device || !port) return;
    const copper=port.type==='rj45'||moduleAt(devices?.get(ep.deviceInstanceId),ep.portId)?.connector==='rj45';
    const active=device.category==='switch' || device.category==='fiber-switch' || device.category==='compact';
    const upper=port.y<=device.y+device.height/2;
    if(active && device.face===ep.face && port.type==='rj45' && device.height===32) {
      const width=rj45Width(Infinity);
      return {copper,...lampOffset(width,socketHeight(width,port.y-device.y),!upper)};
    }
    const lampY=active && device.face===ep.face && (copper || /sfp/i.test(port.type))
      ? (upper ? -1 : 1)*(copper ? 2.82 : 3.3) : undefined;
    return {copper,lampY};
  }
  const start=cable.from.face===world.activeFace ? cable.from : cable.to;
  return {
    caption:cable.name?.trim() || start.label?.trim() || cableLabel(cable.id),
    start:socket(start),
    end:cable.from.face===cable.to.face ? socket(cable.to) : undefined,
  };
}
