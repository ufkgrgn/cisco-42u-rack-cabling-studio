import {useLayoutEffect,type RefObject} from 'react';
import type {PixiCanvas} from '../../engine/canvas/PixiCanvas';
import {engineBridge} from '../../engine/bridge/EngineBridge';
import {makePortKey} from '../../engine/spatial/worldGeometry';

type End={deviceInstanceId:string;portId:string};
type Point={x:number;y:number};
const clamp=(n:number,max:number)=>Math.max(8,Math.min(n,max-8));

export function useSelectionPlacement(ref:RefObject<HTMLDivElement|null>,engine:PixiCanvas,
  deviceId:string|undefined,port:End|null|undefined,cable:{from:End;to:End}|null|undefined,
  menu:Point|undefined,placing:boolean,group:unknown){
  useLayoutEffect(()=>{
    const bar=ref.current, host=bar?.closest<HTMLElement>('.studio-workplane');
    if(!host||!bar||placing)return;
    function position(){
      if(!host||!bar)return;
      const w=bar.offsetWidth,h=bar.offsetHeight,W=host.clientWidth,H=host.clientHeight;
      const base=host.getBoundingClientRect();
      const obstacles=Array.from(host.querySelectorAll('.studio-dock,.workspace-panel,.rack-map,.cable-view-modes,.patch-trigger,.power-legend,.bundle-menu>button'))
        .map(el=>el.getBoundingClientRect()).filter(r=>r.width);
      let x=W/2,top=0,bottom=0;
      const geometry=engine.portInteraction?.getWorldGeometry?.();
      const camera=engine.camera;
      if(!group && camera && geometry){
        const ends=port?[port]:cable?[cable.from,cable.to]:[];
        const end=ends.find(e=>{
          const p=geometry.portsByKey.get(makePortKey(e.deviceInstanceId,e.portId));
          if(!p)return false;
          const screen=camera.worldToScreen(p.x,p.y);
          if(screen.x<0||screen.x>W||screen.y<0||screen.y>H)return false;
          x=screen.x;
          return true;
        });
        const id=end?.deviceInstanceId??deviceId;
        const box=id && geometry.devicesById.get(id);
        if(box){
          const a=camera.worldToScreen(box.x,box.y);
          const b=camera.worldToScreen(box.x+box.width,box.y+box.height);
          if(a.x<W&&b.x>0&&a.y<H&&b.y>0){
            if(!end)x=(Math.max(0,a.x)+Math.min(W,b.x))/2;
            top=a.y;bottom=b.y;
          }
        }
      }
      const left=clamp(menu?.x??x-w/2,W-w);
      const candidates=menu?[menu.y,menu.y-h]:[top-h-12,bottom+12,8,H-h-76];
      const overlaps=(y:number)=>obstacles.some(r=>r.left-base.left<left+w+6&&r.right-base.left>left-6&&
        r.top-base.top<y+h+6&&r.bottom-base.top>y-6);
      const y=candidates.find(y=>y>=8&&y+h<=H-8&&!overlaps(y))??clamp(menu?.y??top-h-12,H-h);
      Object.assign(bar.style,{left:left+'px',top:y+'px',transform:'none',visibility:''});
    }
    position();
    const observer=typeof ResizeObserver==='function'?new ResizeObserver(position):undefined;
    observer?.observe(host);observer?.observe(bar);
    let timer=0;
    // Never measure layout in the camera's animation loop.
    const settle=()=>{
      if(!timer&&!bar.contains(document.activeElement))bar.style.visibility='hidden';
      window.clearTimeout(timer);
      timer=window.setTimeout(()=>{timer=0;position();},110);
    };
    const off=engineBridge.on('viewport:change',settle);
    const moved=engineBridge.on('device:drag-end',settle);
    const changes=new MutationObserver(records=>{
      if(records.some(r=>[...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element&&n.matches('.workspace-panel,.rack-map'))))position();
    });
    const dock=host.querySelector('.studio-dock');
    if(dock){
      observer?.observe(dock);
      changes.observe(dock,{childList:true,subtree:true});
    }
    return ()=>{off();moved();observer?.disconnect();changes.disconnect();window.clearTimeout(timer);};
  },[ref,engine,deviceId,port,cable,menu,placing,group]);
}
