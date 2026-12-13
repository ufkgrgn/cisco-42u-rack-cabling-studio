import {deviceBlock,type DeviceBlock} from '../../core/history/commands/DeviceBlock';
import {Plug,ScanEye,ClipboardPaste} from 'lucide-react';
import { GroupCommand } from '../../core/history/commands/GroupCommand';
import { ArrowUp, ArrowDown, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Copy, CopyPlus, Focus, Lock, Move, Palette, Route, Trash2, Unlock, Unplug, Eye, Check } from 'lucide-react';
import { useSelectionStore } from '../../core/state/selectionStore';
import { getProjectIndexes, useProjectStore } from '../../core/state/projectStore';
import { getEndpointPortKey } from '../../core/domain/networkRules';
import { RemoveCableCommand } from '../../core/history/commands/RemoveCableCommand';
import { RemoveDeviceCommand } from '../../core/history/commands/RemoveDeviceCommand';
import { engineBridge } from '../../engine/bridge/EngineBridge';
import type { PixiCanvas } from '../../engine/canvas/PixiCanvas';
import { endpointTitle } from './PortReadout';

export function CanvasTools({engine}: {engine: PixiCanvas}) {
  const group = useSelectionStore(s=>s.group);
  const id = useSelectionStore(s=>s.selectedId);
  const type = useSelectionStore(s=>s.selectedType);
  const ep = useSelectionStore(s=>s.selectedPort);
  const project = useProjectStore(s=>s.project);
  const index = getProjectIndexes(project);
  const device = type === 'device' && id ? index.deviceById.get(id) : undefined;
  const cable = type === 'cable' && id ? index.cableById.get(id) :
    ep && index.cablesByDeviceId.get(ep.deviceInstanceId)?.find(c =>
      getEndpointPortKey(c.from) === id || getEndpointPortKey(c.to) === id);
  const [menu,setMenu] = useState<{x:number;y:number}>();
  const [filter,setFilter] = useState<'solo'|'color'>();
  const [feedback,setFeedback] = useState('');
  const [clipboard,storeBlock]=useState<DeviceBlock>();
  const [focus,setFocus]=useState(false);
  const [placing,setPlacing] = useState(false);
  const [,refresh] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(()=>{
    engine.onContext = point => setMenu(point);
    const close = (e:Event) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(undefined);
    };
    const escape = (e:KeyboardEvent) => {
      if (e.key === 'Escape' && menu) {e.preventDefault(); setMenu(undefined);}
    };
    window.addEventListener('pointerdown',close,true);
    window.addEventListener('keydown',escape,true);
    const unsub = engineBridge.on('device:drag-end',()=>setPlacing(false));
    return ()=>{
      engine.onContext = undefined;
      window.removeEventListener('pointerdown',close,true);
      window.removeEventListener('keydown',escape,true);
      unsub();
    };
  },[engine,menu]);

  useEffect(()=>{ setFilter(undefined); setFeedback(''); },[id,type]);
  useEffect(()=>()=> {
    if (engine.isolation) engine.filterCables();
  },[engine]);
  useEffect(()=>{
    if (!filter || !cable || group) {
      if (engine.isolation) engine.filterCables();
      return;
    }
    const ids = filter === 'solo' ? [cable.id] :
      project.cables.filter(c=>c.color.toLowerCase() === cable.color.toLowerCase()).map(c=>c.id);
    engine.filterCables(new Set(ids));

  },[engine,filter,cable,project.cables,group]);
  useEffect(()=>{
    if (!feedback) return;
    const timer = setTimeout(()=>setFeedback(''),1600);
    return ()=>clearTimeout(timer);
  },[feedback]);

  const copyBlock=()=>{
    if(!device)return;
    const block=deviceBlock(project,group??[device.instanceId],device.instanceId,true);
    if(!block)return;
    storeBlock(block);
    setFeedback(block.keys.size===1?'Device copied':block.keys.size+' devices · '+block.cables.size+' internal cables copied');
  };
  function paste(){
    if(!clipboard)return;
    if(engine.armBlock(clipboard))setPlacing(true);
    else engineBridge.emit('placement:error',{reason:'Switch to the original mounting face to paste'});
  }
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.defaultPrevented || !(e.ctrlKey||e.metaKey) || e.repeat || e.altKey || e.shiftKey ||
        e.target instanceof Element && e.target.closest('input,select,textarea,dialog,[contenteditable]') ||
        document.querySelector('dialog[open],[aria-modal=true]') || engine.dragManager?.state)return;
      if(e.code==='KeyC' && device && !window.getSelection()?.toString()){e.preventDefault();copyBlock();}
      if(e.code==='KeyV' && clipboard){e.preventDefault();paste();}
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });
  useEffect(()=>{
    if(!device)setFocus(false);
    const scene=engine.sceneGraph;
    if(!focus || !device || !scene)return;
    const keep=new Set(group??[device.instanceId]);
    const faded:import('../../engine/scene/DeviceContainer').DeviceContainer[]=[];
    for(const rack of scene.rackContainers.values())for(const node of rack.deviceMap.values()){
      if(!keep.has(node.instance.instanceId)){node.alpha=.22;faded.push(node);}
    }
    scene.cablingLayer.alpha=.15;
    engine.markDirty();
    return ()=>{
      for(const node of faded)if(!node.destroyed)node.alpha=1;
      if(!scene.cablingLayer.destroyed)scene.cablingLayer.alpha=1;
      engine.markDirty();
    };
  },[focus,engine,device,group,project.racks]);

  if (placing) return <div className="selection-tools placing">Click to place · Esc to cancel</div>;
  if (!device && !ep && !cable) return null;
  const locked = device && engine.positionLocks.has(device.instanceId);
  const follow = () => {
    if (!cable) return;
    const end = ep && getEndpointPortKey(cable.to) === id ? cable.from : cable.to;
    engineBridge.emit('view:toggle-face',{face:end.face,rackId:end.rackId});
    useSelectionStore.getState().selectPort(end);
    engine.focusActiveRack();
  };
  const copy = async () => {
    const caption = (end: NonNullable<typeof ep>) => {
      const name = endpointTitle(end,index);
      return end.rackId + ' / ' + name.model + ' / ' + name.port + ' (' + end.face + ')';
    };
    const info = cable ? [caption(cable.from),caption(cable.to)].join(' ↔ ') :
      ep ? caption(ep) : device?.customLabel || device?.catalogId || '';
    try { await navigator.clipboard.writeText(info); setFeedback('Copied'); }
    catch { setFeedback('Clipboard unavailable'); }
  };
  function remove() {
    if (!window.confirm(device ? 'Remove device and attached cables?' : 'Disconnect this cable?')) return;
    if (device) engineBridge.dispatchCommand(new RemoveDeviceCommand(device.instanceId));
    else if (cable) engineBridge.dispatchCommand(new RemoveCableCommand(cable.id));
    useSelectionStore.getState().clearSelection();
  }
  function place(duplicate:boolean) {
    if (!device) return;
    engine.armPlacement(device.instanceId,duplicate);
    setPlacing(true);
  }
  const button = (label:string, Icon:typeof Focus, action:()=>void, active=false) =>
    <button type="button" title={label} aria-label={label} aria-pressed={active} data-active={active} onClick={()=>{
      setMenu(undefined);
      action();
    }}><Icon size={16}/>{menu && label}</button>;

  const actions=device && <>
    {button('Focus mode',ScanEye,()=>setFocus(!focus),focus)}
    {button('Copy devices (Ctrl+C)',Copy,copyBlock)}
    {clipboard && button('Paste devices (Ctrl+V)',ClipboardPaste,paste)}
  </>;
  if (group && (type==='device' || type==='cable')) {
    const hardware = type==='device';
    const pinned = hardware && group.some(key=>engine.positionLocks.has(key));
    function apply(action:'up'|'down'|'remove'|'disconnect') {
      if (!group || pinned) return;
      if ((action==='remove' || action==='disconnect') &&
          !window.confirm(hardware ? 'Remove '+group.length+' devices and their attached cables?' :
            'Disconnect '+group.length+' cables?')) return;
      const result=engineBridge.dispatchCommand(new GroupCommand(action,group));
      if (!result.success) setFeedback(result.error ?? 'Group edit failed');
    }
    return <div ref={ref} className={'selection-tools group-tools'+(menu?' context':'')}
      style={menu ? {left:'clamp(6px,'+menu.x+'px,100% - 205px)',top:'clamp(6px,'+menu.y+'px,100% - 420px)'} : undefined} role="group" aria-label="Group tools">
      <b>{group.length} {hardware?'devices':'cables'}</b>
      {hardware && <>
        {actions}
        {button('Focus group',Focus,()=>engine.focusActiveRack())}
        {!pinned && button('Move up 1U',ArrowUp,()=>apply('up'))}
        {!pinned && button('Move down 1U',ArrowDown,()=>apply('down'))}
        {button(pinned?'Unlock group':'Lock group',pinned?Lock:Unlock,()=>{
          group.forEach(key=>pinned ? engine.positionLocks.delete(key) : engine.positionLocks.add(key));
          refresh(n=>n+1);
        },pinned)}
      </>}
      {!pinned && (hardware ? button('Remove devices',Trash2,()=>apply('remove')) :
        button('Disconnect cables',Unplug,()=>apply('disconnect')))}
      {button('Clear group',X,()=>useSelectionStore.getState().clearSelection())}
      {feedback && <span role="status">{feedback}</span>}
    </div>;
  }

  return <div ref={ref} role="group" aria-label="Selection tools" className={'selection-tools'+(menu?' context':'')}
    style={menu ? {left:'clamp(6px,'+menu.x+'px,100% - 205px)',top:'clamp(6px,'+menu.y+'px,100% - 420px)'} : undefined}>
    {ep && !cable && button('Connect port',Plug,()=>engineBridge.emit('cabling:start',{endpoint:ep}))}
    {!cable && button('Focus selection',Focus,()=>engine.focusActiveRack())}
    {device && <>
      {actions}
      {!locked && button('Move to slot',Move,()=>place(false))}
      {button('Duplicate hardware (Alt + drag)',CopyPlus,()=>place(true))}
      {button(locked?'Unlock position':'Lock position',locked?Lock:Unlock,()=>{
        if (locked) engine.positionLocks.delete(device.instanceId);
        else engine.positionLocks.add(device.instanceId);
        refresh(n=>n+1);
      },locked)}
    </>}
    {cable && <>
      {button('Follow other end',ArrowRightLeft,follow)}
      {button('Trace circuit',Route,()=>{
        setFilter(undefined);
        useSelectionStore.getState().select('cable',cable.id);
      })}
      {button('Isolate cable',Eye,()=>setFilter(filter==='solo'?undefined:'solo'),filter==='solo')}
      {button('Same color only',Palette,()=>setFilter(filter==='color'?undefined:'color'),filter==='color')}
    </>}
    {button('Copy details',feedback==='Copied'?Check:Copy,copy)}
    {device && !locked && button('Remove device',Trash2,remove)}
    {cable && button('Disconnect cable',Unplug,remove)}
    {feedback && <span role="status">{feedback}</span>}
  </div>;
}
