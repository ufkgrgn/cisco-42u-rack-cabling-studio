import { paintPlate } from './FaceplateArtwork';
import { Texture } from 'pixi.js';
import type { DeviceCatalogItem } from '../../core/types';
import type { ResolvedDevicePort } from './DeviceContainer';

interface Plate {
  texture: Texture;
  refs: number;
  labelWidth: number;
}
const cache = new Map<DeviceCatalogItem, Plate>();
const scale = 3.75; // 1980 × 120, under the 2048px texture limit
const maxPlates = 32;

/** The catalog item itself keys the immutable front artwork. Never cache project labels or cable state. */
export function acquirePlate(item: DeviceCatalogItem, ports: ResolvedDevicePort[], pitch: Map<number,number>): Plate | undefined {
  const cached = cache.get(item);
  if (cached) {
    cached.refs++;
    return cached;
  }
  if (typeof OffscreenCanvas === 'undefined' || cache.size >= maxPlates) return;
  const units = item.category === 'organizer' && item.u === 2 ? 2 : 1;
  const canvas = new OffscreenCanvas(528 * scale, 32 * units * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale,scale);
  const labelWidth = paintPlate(ctx,item,ports,pitch,units);
  const texture = Texture.from(canvas, true);
  const plate = {texture, refs:1, labelWidth};
  cache.set(item,plate);
  return plate;
}

export function releasePlate(item: DeviceCatalogItem): void {
  const plate = cache.get(item);
  if (plate && --plate.refs === 0) {
    cache.delete(item);
    plate.texture.destroy(true);
  }
}
