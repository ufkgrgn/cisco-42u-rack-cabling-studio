import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { DeviceCatalogItem } from '../../../core/types';
import { computeParametricPortGeometry } from '../../../core/catalog/faceplateLayout';
import { useI18n } from '../../i18n';

function PlateCanvas({item, large=false}: {item:DeviceCatalogItem;large?:boolean}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    if (typeof CanvasRenderingContext2D === 'undefined') return;
    void import('../../../engine/scene/FaceplateArtwork').then(({paintPlate, measureRows}) => {
      const canvas = ref.current;
      if (cancelled || !canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const scale = canvas.width / 528;
      ctx.setTransform(scale,0,0,scale,0,0);
      const points = computeParametricPortGeometry(item.ports,1,{
        preserveExisting:true,category:item.category,defaultFacing:'front',
      });
      const labelWidth = paintPlate(ctx,item,points.map(p => ({
        ...p, x:24+p.xPct*480, y:p.yPct*32,
      })),measureRows(points),item.u);
      if (labelWidth) {
        ctx.font='bold 6.5px Arial';
        ctx.textAlign='center';
        ctx.textBaseline='middle';
        ctx.fillStyle='#fff';
        ctx.fillText(item.modelTag || item.name,29+labelWidth/2,24,labelWidth-3);
      }
    });
    return () => {cancelled = true;};
  },[item]);
  return <canvas ref={ref} width={large?2112:528} height={(large?128:32)*item.u}
    className="block w-full" aria-label={item.name+' front'} />;
}

export function SwitchPreview({item}: {item:DeviceCatalogItem}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open,setOpen] = useState(false);
  return <>
    <button type="button" className="switch-preview" title={t('Ön yüzü büyüt', 'Enlarge front face')}
      aria-label={t('Ön yüzü büyüt · ', 'Enlarge front face · ')+item.name}
      onClick={()=>{setOpen(true);dialog.current?.showModal();}}>
      <PlateCanvas item={item} />
    </button>
    <dialog className="plate-dialog" ref={dialog} aria-label={item.name}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
      onClose={()=>setOpen(false)} onPointerDown={e=>e.stopPropagation()}>
      {open && <>
        <div className="flex items-center justify-between gap-4">
          <strong>{item.name}</strong>
          <button type="button" onClick={()=>dialog.current?.close()} aria-label={t('Kapat', 'Close')}><X size={19}/></button>
        </div>
        <PlateCanvas item={item} large />
        <div className="flex gap-4 font-mono text-xs">
          <span>{item.u}U</span>
          {Array.from(new Set(item.ports.map(p=>p.type))).map(t=>
            <span key={t}>{item.ports.filter(p=>p.type===t).length} × {t.toUpperCase()}</span>)}
        </div>
      </>}
    </dialog>
  </>;
}
