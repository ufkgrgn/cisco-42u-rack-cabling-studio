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
    if (engine.portInteraction?.visibleCables) engine.filterCables();
  },[engine]);
  useEffect(()=>{
    if (!filter || !cable || group) {
      if (engine.portInteraction?.visibleCables) engine.filterCables();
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
    <button type="button" title={label} aria-label={label} data-active={active} onClick={()=>{
      setMenu(undefined);
      action();
    }}><Icon size={16}/>{menu && label}</button>;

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
    return <div className="selection-tools group-tools" role="group" aria-label="Group tools">
      <b>{group.length} {hardware?'devices':'cables'}</b>
      {hardware && <>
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

  if (placing) return <div className="selection-tools placing">Click to place · Esc to cancel</div>;
  return <div ref={ref} role="group" aria-label="Selection tools" className={'selection-tools'+(menu?' context':'')}
    style={menu ? {left:'clamp(6px,'+menu.x+'px,100% - 205px)',top:'clamp(6px,'+menu.y+'px,100% - 310px)'} : undefined}>
    {!cable && button('Focus selection',Focus,()=>engine.focusActiveRack())}
    {device && <>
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
