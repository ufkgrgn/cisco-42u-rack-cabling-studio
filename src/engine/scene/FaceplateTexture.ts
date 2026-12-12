import { paintOrganizer } from './OrganizerArtwork';
import { organizerKind } from '../spatial/organizerGeometry';
import { paintPlate } from './FaceplateArtwork';
import { Texture } from 'pixi.js';
import type { DeviceCatalogItem } from '../../core/types';
import type { ResolvedDevicePort } from './DeviceContainer';

interface Plate {
  texture: Texture;
  front?: Texture;
  refs: number;
  labelWidth: number;
}
const rearCache = new Map<DeviceCatalogItem, Plate>();
const frontCache = new Map<DeviceCatalogItem, Plate>();
const scale = 3.75; // 1980 × 120, under the 2048px texture limit
const maxPlates = 32;

/** The catalog item itself keys the immutable front artwork. Never cache project labels or cable state. */
export function acquirePlate(item: DeviceCatalogItem, ports: ResolvedDevicePort[], pitch: Map<number,number>, rear = false): Plate | undefined {
  const cache = rear ? rearCache : frontCache;
  const cached = cache.get(item);
  if (cached) {
    cached.refs++;
    return cached;
  }
  if (typeof OffscreenCanvas === 'undefined' || cache.size >= maxPlates + (item.category === 'organizer' ? 10 : 0)) return;
  const units = (rear || item.category === 'organizer') && item.u === 2 ? 2 : 1;
  const canvas = new OffscreenCanvas(528 * scale, 32 * units * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale,scale);
  const labelWidth = paintPlate(ctx,item,ports,pitch,units,false,rear);
  let front: Texture | undefined;
  if (!rear && item.category === 'organizer' && ['dring','metal','finger','duct'].includes(organizerKind(item))) {
    const cover = new OffscreenCanvas(canvas.width, canvas.height);
    const overlay = cover.getContext('2d');
    if (overlay) {
      overlay.scale(scale,scale*units);
      paintOrganizer(overlay,item,true);
      front = Texture.from(cover,true);
    }
  }
  const texture = Texture.from(canvas, true);
  const plate = {texture, front, refs:1, labelWidth};
  cache.set(item,plate);
  return plate;
}

export function releasePlate(item: DeviceCatalogItem, rear = false): void {
  const cache = rear ? rearCache : frontCache;
  const plate = cache.get(item);
  if (plate && --plate.refs === 0) {
    cache.delete(item);
    plate.texture.destroy(true);
    plate.front?.destroy(true);
  }
}
