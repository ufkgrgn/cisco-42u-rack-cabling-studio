import { Graphics } from 'pixi.js';
import { useSelectionStore } from '../../core/state/selectionStore';
import type { PixiCanvas } from '../canvas/PixiCanvas';

// Shift-click toggles one item. Shift-drag adds intersecting devices on the visible mounting face.
export function installGroupPicker(engine:PixiCanvas,canvas:HTMLCanvasElement,layout:()=>boolean,signal:AbortSignal) {
  const box = new Graphics();
  engine.worldContainer?.addChild(box);
  let start: {x:number;y:number;pointer:number}|undefined;
  const options = {capture:true,signal};
  const cancel = () => {
    if (!start) return;
    start=undefined;
    box.clear();
    engine.markDirty();
  };
  canvas.addEventListener('pointerdown',e=>{
    if (!e.shiftKey || e.button!==0 || !e.isPrimary || engine.cameraController?.spacePressed ||
        engine.portInteraction?.getPendingConnection() || engine.dragManager?.state?.isActive) return;
    e.stopImmediatePropagation();
    engine.camera?.stopMotion();
    engine.portInteraction?.clearHover();
    start={x:e.offsetX,y:e.offsetY,pointer:e.pointerId};
    canvas.setPointerCapture(e.pointerId);
  },options);
  canvas.addEventListener('pointermove',e=>{
    if (!start || start.pointer!==e.pointerId || !engine.camera) return;
    e.stopImmediatePropagation();
    if (!layout()) return;
    const a=engine.camera.screenToWorld(start.x,start.y);
    const b=engine.camera.screenToWorld(e.offsetX,e.offsetY);
    box.clear().rect(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.abs(b.x-a.x),Math.abs(b.y-a.y))
      .fill({color:0x11c6ef,alpha:.12}).stroke({color:0x11c6ef,width:1.5/engine.camera.zoom});
    engine.markDirty();
  },options);
  canvas.addEventListener('pointerup',e=>{
    if (!start || start.pointer!==e.pointerId || !engine.camera || !engine.sceneGraph) return;
    e.stopImmediatePropagation();
    const a=engine.camera.screenToWorld(start.x,start.y);
    const b=engine.camera.screenToWorld(e.offsetX,e.offsetY);
    const click=Math.hypot(start.x-e.offsetX,start.y-e.offsetY)<5;
    cancel();
    const selection=useSelectionStore.getState();
    if (click && !layout()) {
      const cable=engine.portInteraction?.handlePointerMove(a.x,a.y,engine.camera.zoom,false).hoveredCableId;
      if (cable) selection.toggleMember('cable',cable);
      return;
    }
    if (!layout()) return;
    const ids:string[]=[];
    for (const rack of engine.sceneGraph.rackContainers.values()) {
      if (rack.x>Math.max(a.x,b.x) || rack.x+rack.rackWidth<Math.min(a.x,b.x)) continue;
      for (const device of rack.deviceMap.values()) {
        if (device.instance.face!==rack.activeFace) continue;
        const x=rack.x+device.x,y=rack.y+device.y;
        if (x>Math.max(a.x,b.x) || x+device.widthPx<Math.min(a.x,b.x) ||
            y>Math.max(a.y,b.y) || y+device.heightPx<=Math.min(a.y,b.y)) continue;
        if (click) return selection.toggleMember('device',device.instance.instanceId);
        ids.push(device.instance.instanceId);
      }
    }
    if (ids.length) selection.selectGroup('device',[
      ...(selection.selectedType==='device' && selection.selectedId ? selection.group ?? [selection.selectedId] : []), ...ids
    ]);
  },options);
  canvas.addEventListener('lostpointercapture',cancel,options);
  canvas.addEventListener('pointercancel',cancel,options);
  window.addEventListener('blur',cancel,{signal});
  window.addEventListener('keydown',e=>{if (e.key==='Escape') cancel();},{signal});
}
