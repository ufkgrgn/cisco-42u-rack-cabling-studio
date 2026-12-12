import {Graphics} from 'pixi.js';
import {BulkEditCablesCommand,EditCableCommand,type CableChanges,type CableEditEntry} from '../../core/history/commands/CablingCommands';
import {useSelectionStore} from '../../core/state/selectionStore';
import {useProjectStore} from '../../core/state/projectStore';
import {engineBridge} from '../bridge/EngineBridge';
import type {PixiCanvas} from '../canvas/PixiCanvas';
import type {WorldGeometryIndex} from '../spatial/worldGeometry';
import type {CableRun} from '../../core/types';

function drawDropZones(overlay:Graphics,world:WorldGeometryIndex,cable:CableRun,zoom:number) {
  const sameRackFace=cable.from.rackId===cable.to.rackId && cable.from.face===cable.to.face;
  const rackIds=new Set([cable.from.rackId,cable.to.rackId]);
  const stroke={color:0x38bdf8,width:1.25/zoom,alpha:.45};
  for (const id of rackIds) {
    const r=world.racksById.get(id);
    if (!r) continue;
    overlay.rect(r.x,r.y,53,r.height).fill({color:0x38bdf8,alpha:.07}).stroke(stroke);
    overlay.rect(r.x+r.width-53,r.y,53,r.height).fill({color:0x38bdf8,alpha:.07}).stroke(stroke);
  }
  if (sameRackFace) {
    for (const d of world.devicesById.values()) {
      if (d.rackId!==cable.from.rackId || d.face!==world.activeFace || d.category!=='organizer' || d.uHeight>2) continue;
      overlay.rect(d.x,d.y,d.width,d.height).fill({color:0x38bdf8,alpha:.08}).stroke(stroke);
    }
  }
}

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
  let drag:{pointer:number;x:number;y:number;anchor:CableRun;cables:CableRun[];moved:boolean}|undefined;
  const cancel=()=>{
    if (!drag) return;
    overlay.clear();
    drag=undefined;
    canvas.style.cursor='grab';
    engine.markDirty();
  };
  canvas.addEventListener('pointerdown',e=>{
    const selection=useSelectionStore.getState();
    if (!enabled() || selection.selectedType!=='cable' || !selection.selectedId ||
        e.button!==0 || e.shiftKey || e.pointerType!=='mouse' || engine.cameraController?.spacePressed ||
        engine.dragManager?.state?.isActive || !engine.camera) return;
    const point=engine.camera.screenToWorld(e.offsetX,e.offsetY);
    const hover=engine.portInteraction?.handlePointerMove(point.x,point.y,engine.camera.zoom,engine.canPickPorts());
    const hoveredId=hover?.hoveredCableId;
    if (!hoveredId) return;
    const activeIds=selection.group?.length ? selection.group : [selection.selectedId];
    if (!activeIds.includes(hoveredId)) return;
    const cableById=useProjectStore.getState().getIndexes().cableById;
    const anchor=cableById.get(hoveredId);
    if (!anchor) return;
    const cables=activeIds.flatMap(id=>{
      const c=cableById.get(id);
      return c ? [c] : [];
    });
    if (!cables.length) return;
    e.stopImmediatePropagation();
    engine.camera.stopMotion();
    drag={pointer:e.pointerId,x:e.offsetX,y:e.offsetY,anchor,cables,moved:false};
    canvas.setPointerCapture(e.pointerId);
  },options);
  const drop=(e:PointerEvent)=>{
    const world=engine.portInteraction?.getWorldGeometry();
    const point=engine.camera?.screenToWorld(e.offsetX,e.offsetY);
    if (world && point && drag) return routeDrop(world,drag.anchor,point.x,point.y);
  };
  canvas.addEventListener('pointermove',e=>{
    if (!drag || drag.pointer!==e.pointerId || !engine.camera) return;
    e.stopImmediatePropagation();
    if (!drag.moved && Math.hypot(e.offsetX-drag.x,e.offsetY-drag.y)<5) return;
    drag.moved=true;
    const world=engine.portInteraction?.getWorldGeometry();
    const target=drop(e);
    canvas.style.cursor=target?'copy':'no-drop';
    const a=engine.camera.screenToWorld(drag.x,drag.y);
    const b=engine.camera.screenToWorld(e.offsetX,e.offsetY);
    const color=target?0x37e7b2:0xff8290;
    overlay.clear();
    if (world) drawDropZones(overlay,world,drag.anchor,engine.camera.zoom);
    overlay.moveTo(a.x,a.y).lineTo(b.x,b.y).stroke({color,width:2/engine.camera.zoom});
    if (target) overlay.rect(target.x,target.y,target.width,target.height)
      .fill({color,alpha:.24}).stroke({color,width:2/engine.camera.zoom});
    engine.markDirty();
  },options);
  canvas.addEventListener('pointerup',e=>{
    if (!drag || drag.pointer!==e.pointerId) return;
    e.stopImmediatePropagation();
    const {anchor,cables,moved}=drag;
    const target=drop(e);
    cancel();
    if (!moved || !target || !enabled()) return;
    const cableById=useProjectStore.getState().getIndexes().cableById;
    if (cables.length===1) {
      if (cableById.get(anchor.id)===anchor) {
        engineBridge.dispatchCommand(new EditCableCommand(anchor.id,target.changes));
      }
      return;
    }
    const orgId=target.changes.extensions?.studioOrganizer;
    const edits:CableEditEntry[]=[];
    for (const c of cables) {
      if (cableById.get(c.id)!==c) continue;
      if (target.changes.ductSide) {
        edits.push({cableId:c.id,changes:{ductSide:target.changes.ductSide,routingStyle:'structured'}});
      } else if (typeof orgId==='string') {
        if (c.from.rackId===c.to.rackId && c.from.face===c.to.face &&
            c.from.rackId===anchor.from.rackId && c.from.face===anchor.from.face) {
          edits.push({
            cableId:c.id,
            changes:{routingStyle:'structured',extensions:{...c.extensions,studioOrganizer:orgId}},
          });
        }
      }
    }
    if (edits.length) engineBridge.dispatchCommand(new BulkEditCablesCommand(edits,'Reroute cables'));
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
