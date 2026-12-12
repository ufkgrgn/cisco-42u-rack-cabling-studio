import { patchStrips } from './PortLegend';
import { GraphicsContext } from 'pixi.js';
import type { DeviceCatalogItem, DeviceInstance } from '../../core/types';
import { computeParametricPortGeometry } from '../../core/catalog/faceplateLayout';
import { selectVisiblePorts } from '../spatial/worldGeometry';
import { measureRows, rj45Width } from './FaceplateArtwork';
import { getPortGlyphSpec } from './PortAtlas';

const cache = new WeakMap<DeviceCatalogItem,Map<string,ReturnType<typeof buildPreview>>>();

// Preview and detailed art share the same calibrated face and unit height as the router.
// No independent packing, glyph sprites, or per-frame port layout at lower zoom.
export function portPreview(item:DeviceCatalogItem, device:DeviceInstance, face:'front'|'rear', units:number) {
  let entries=cache.get(item);
  if (!entries) cache.set(item,entries=new Map());
  const key=device.face+':'+face+':'+units;
  let preview=entries.get(key);
  if (!preview) {
    preview=buildPreview(item,device,face,units);
    entries.set(key,preview);
  }
  return preview;
}

function buildPreview(item:DeviceCatalogItem,device:DeviceInstance,face:'front'|'rear',units:number) {
  const {ports,defaultFacing}=selectVisiblePorts(device,item,face);
  const layout=computeParametricPortGeometry(ports,units,{preserveExisting:true,category:item.category,defaultFacing});
  const rows=measureRows(layout);
  const sockets=layout.map(p=>{
    const pitch=rows.get(p.yPct) ?? Infinity;
    const spec=getPortGlyphSpec(p.type);
    const w=spec.key==='rj45' ? rj45Width(pitch) : Math.min(spec.width,pitch*.82);
    const h=Math.min(spec.height,units*32*.24);
    return {x:24+480*p.xPct,y:units*32*p.yPct,w,h,optical:/sfp|lc|sc|mpo/i.test(p.type)};
  });
  const context=new GraphicsContext();
  // Reserve the largest free interval for the model name, including left-aligned ODF ports.
  let labelX=34, labelWidth=0, cursor=34;
  const reserve=(end:number)=>{
    if (end-cursor>labelWidth) {labelWidth=end-cursor; labelX=cursor;}
  };
  for (const s of [...sockets].sort((a,b)=>a.x-b.x)) {
    reserve(s.x-s.w/2-5);
    cursor=Math.max(cursor,s.x+s.w/2+5);
  }
  reserve(496);
  if (sockets.length) {
    for (const optical of [false,true]) {
      const group=sockets.filter(s=>s.optical===optical);
      if (!group.length) continue;
      for (const {x,y,w,h} of group) context.rect(x-w/2-.6,y-h/2-.6,w+1.2,h+1.2);
      context.fill(optical?0x99d1eb:0x97a5af);
    }
    for (const {x,y,w,h} of sockets) context.rect(x-w/2,y-h/2,w,h);
    context.fill(0x091016);
    if (item.category==='patch' || item.category==='patch-panel') {
      const strips=patchStrips(layout.map(p=>({x:24+p.xPct*480,y:p.yPct*units*32,type:p.type})));
      const edge=Math.min(...sockets.map(s=>s.y-s.h/2));
      if (strips.length) {
        for (const {left,width} of strips) context.rect(left,2.1,width,6.4);
        context.fill(0xd5deda);
      } else if (edge>=8) {
        for (const {x,w} of sockets) context.rect(x-w/2,edge-6,w,4);
        context.fill(0xd5deda);
      }
    }
  }
  return {context,layout,labelX,labelWidth,rows};
}
