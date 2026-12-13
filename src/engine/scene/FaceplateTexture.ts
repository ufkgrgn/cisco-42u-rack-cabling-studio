import { paintOrganizer } from './OrganizerArtwork';
import { organizerKind } from '../spatial/organizerGeometry';
import { paintPlate, rj45Width, socketHeight } from './FaceplateArtwork';
import { GraphicsContext, Texture } from 'pixi.js';
import type { DeviceCatalogItem } from '../../core/types';
import type { ResolvedDevicePort } from './DeviceContainer';

interface Plate {
  micro?: GraphicsContext;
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

// One immutable overlay per live front texture, allocated only on first close-up.
export function microArtwork(item:DeviceCatalogItem,ports:readonly ResolvedDevicePort[],pitch:ReadonlyMap<number,number>) {
  const plate=frontCache.get(item);
  if (!plate || item.u!==1 || item.category==='organizer') return;
  if (plate.micro) return plate.micro;
  const g=new GraphicsContext();
  const sockets=ports.filter(p=>p.type==='rj45').map(p=>{
    const w=rj45Width(pitch.get(p.yPct)??Infinity);
    const h=socketHeight(w,p.y);
    return {x:p.x-w/2,y:p.y-h/2,w,h,flip:p.y>16};
  }).filter(s=>s.w>=3 && s.h>=3);

  // Recessed socket lips. Leave the polarizing notch and both lamp windows clear.
  for (const {x,y,w,h} of sockets) g.rect(x+.45,y+.45,w-.9,h-.9);
  if(sockets.length) g.stroke({width:.22,color:0x080b10,alpha:.94});
  g.rect(25,1,478,.19).rect(25,29.96,478,.15);
  for(const {x,y,w,h} of sockets) {
    g.rect(x+.14,y+.08,w-.28,.17).rect(x+.23,y+h-.3,w-.46,.16);
  }
  g.fill({color:0xffffff,alpha:.75});
  // Align each specular highlight with its underlying contact, mirrored by row.
  for (const {x,y,w,h,flip} of sockets) {
    const top=y+(flip ? .9 : h-2.95);
    for(let pin=0;pin<8;pin++) {
      const left=x+w*(.184+pin*.084);
      g.rect(left,top+.88,w*.048,.4);
      g.rect(left+w*.007,top+(flip ? .32 : 1.28),w*.014,.56);
    }
  }
  if(sockets.length) g.fill({color:0xfff7bf,alpha:.94});

  // Match the two rotations baked into the Phillips recesses.
  for (const x of [12,516]) {
    for(let arm=0;arm<4;arm++) {
      const angle=(x===12?-.14:.21)+arm*Math.PI/2;
      const c=Math.cos(angle),s=Math.sin(angle);
      g.moveTo(x+.78*c+.86*s,16+.78*s-.86*c)
        .lineTo(x+.78*c+2.88*s,16+.78*s-2.88*c)
        .lineTo(x-.78*c+2.88*s,16-.78*s-2.88*c);
    }
    const a=Math.PI*1.08;
    g.moveTo(x+4.95*Math.cos(a),16+4.95*Math.sin(a)).arc(x,16,4.95,a,Math.PI*1.64);
  }
  g.stroke({width:.18,color:0xffffff,alpha:.82});
  plate.micro=g;
  return g;
}

export function releasePlate(item: DeviceCatalogItem, rear = false): void {
  const cache = rear ? rearCache : frontCache;
  const plate = cache.get(item);
  if (plate && --plate.refs === 0) {
    cache.delete(item);
    plate.micro?.destroy();
    plate.texture.destroy(true);
    plate.front?.destroy(true);
  }
}
