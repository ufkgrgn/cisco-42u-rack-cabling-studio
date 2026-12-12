import {Graphics} from 'pixi.js';
import {EditCableCommand,type CableChanges} from '../../core/history/commands/CablingCommands';
import {useSelectionStore} from '../../core/state/selectionStore';
import {useProjectStore} from '../../core/state/projectStore';
import {engineBridge} from '../bridge/EngineBridge';
import type {PixiCanvas} from '../canvas/PixiCanvas';
import type {WorldGeometryIndex} from '../spatial/worldGeometry';
import type {CableRun} from '../../core/types';

export function routeDrop(world:WorldGeometryIndex,cable:CableRun,x:number,y:number) {
  for (const id of [cable.from.rackId,cable.to.rackId]) {
    const r=world.racksById.get(id);
    if (!r || x<r.x || x>r.x+r.width || y<r.y || y>r.y+r.height) continue;
    const left=x<r.x+53;
    if (left || x>r.x+r.width-53) {
      const changes:CableChanges={ductSide:left?'left':'right',routingStyle:'structured'};
      return {x:left?r.x:r.x+r.width-53,y:r.y,width:53,height:r.height,changes};
    }
    if (cable.from.rackId!==cable.to.rackId || cable.from.face!==cable.to.face) return;
    for (const d of world.devicesById.values()) {
      if (d.rackId!==id || d.face!==world.activeFace || d.category!=='organizer' || d.uHeight>2 ||
        y<d.y || y>=d.y+d.height) continue;
      const changes:CableChanges={routingStyle:'structured',extensions:{...cable.extensions,studioOrganizer:d.instanceId}};
      return {x:d.x,y:d.y,width:d.width,height:d.height,changes};
    }
    return;
  }
}

export function installRouteDrag(engine:PixiCanvas,canvas:HTMLCanvasElement,enabled:()=>boolean,signal:AbortSignal) {
  const overlay=new Graphics();
  engine.worldContainer?.addChild(overlay);
  const options={signal,capture:true};
  let drag:{pointer:number;x:number;y:number;cable:CableRun;moved:boolean}|undefined;
  const cancel=()=>{
    if (!drag) return;
    overlay.clear();
    drag=undefined;
    canvas.style.cursor='grab';
    engine.markDirty();
  };
  canvas.addEventListener('pointerdown',e=>{
    const selection=useSelectionStore.getState();
    if (!enabled() || selection.selectedType!=='cable' || !selection.selectedId || selection.group ||
        e.button!==0 || e.shiftKey || e.pointerType!=='mouse' || engine.cameraController?.spacePressed ||
        engine.dragManager?.state?.isActive || !engine.camera) return;
    const point=engine.camera.screenToWorld(e.offsetX,e.offsetY);
    const hover=engine.portInteraction?.handlePointerMove(point.x,point.y,engine.camera.zoom,engine.camera.zoom>=1);
    if (hover?.hoveredCableId!==selection.selectedId) return;
    const cable=useProjectStore.getState().getIndexes().cableById.get(selection.selectedId);
    if (!cable) return;
    e.stopImmediatePropagation();
    engine.camera.stopMotion();
    drag={pointer:e.pointerId,x:e.offsetX,y:e.offsetY,cable,moved:false};
    canvas.setPointerCapture(e.pointerId);
  },options);
  const drop=(e:PointerEvent)=>{
    const world=engine.portInteraction?.getWorldGeometry();
    const point=engine.camera?.screenToWorld(e.offsetX,e.offsetY);
    if (world && point && drag) return routeDrop(world,drag.cable,point.x,point.y);
  };
  canvas.addEventListener('pointermove',e=>{
    if (!drag || drag.pointer!==e.pointerId || !engine.camera) return;
    e.stopImmediatePropagation();
    if (!drag.moved && Math.hypot(e.offsetX-drag.x,e.offsetY-drag.y)<5) return;
    drag.moved=true;
    const target=drop(e);
    canvas.style.cursor=target?'copy':'no-drop';
    const a=engine.camera.screenToWorld(drag.x,drag.y);
    const b=engine.camera.screenToWorld(e.offsetX,e.offsetY);
    const color=target?0x37e7b2:0xff8290;
    overlay.clear().moveTo(a.x,a.y).lineTo(b.x,b.y).stroke({color,width:2/engine.camera.zoom});
    if (target) overlay.rect(target.x,target.y,target.width,target.height)
      .fill({color,alpha:.22}).stroke({color,width:2/engine.camera.zoom});
    engine.markDirty();
  },options);
  canvas.addEventListener('pointerup',e=>{
    if (!drag || drag.pointer!==e.pointerId) return;
    e.stopImmediatePropagation();
    const {cable,moved}=drag;
    const target=drop(e);
    cancel();
    if (moved && target && enabled() && useProjectStore.getState().getIndexes().cableById.get(cable.id)===cable)
      engineBridge.dispatchCommand(new EditCableCommand(cable.id,target.changes));
  },options);
  canvas.addEventListener('contextmenu',e=>{
    if (drag) {e.preventDefault();e.stopImmediatePropagation();cancel();}
  },options);
  canvas.addEventListener('lostpointercapture',cancel,options);
  canvas.addEventListener('pointercancel',cancel,options);
  window.addEventListener('blur',cancel,{signal});
  window.addEventListener('keydown',e=>{
    if (drag && e.key==='Escape') {e.preventDefault();cancel();}
  },options);
  const off=useSelectionStore.subscribe(s=>s.selectedId,cancel);
  signal.addEventListener('abort',off,{once:true});
}
