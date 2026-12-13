import {useSelectionPlacement} from './useSelectionPlacement';
import {deviceBlock,type DeviceBlock} from '../../core/history/commands/DeviceBlock';
import {Plug,ScanEye,ClipboardPaste} from 'lucide-react';
import { GroupCommand } from '../../core/history/commands/GroupCommand';
import { ArrowUp, ArrowDown, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Copy, ClipboardList, CopyPlus, Focus, Lock, Move, Palette, Route, Trash2, Unlock, Unplug, Eye, Check } from 'lucide-react';
import { useSelectionStore } from '../../core/state/selectionStore';
import { getProjectIndexes, useProjectStore } from '../../core/state/projectStore';
import { getEndpointPortKey } from '../../core/domain/networkRules';
import { RemoveCableCommand } from '../../core/history/commands/RemoveCableCommand';
import { RemoveDeviceCommand } from '../../core/history/commands/RemoveDeviceCommand';
import { engineBridge } from '../../engine/bridge/EngineBridge';
import type { PixiCanvas } from '../../engine/canvas/PixiCanvas';
import { endpointTitle } from './PortReadout';
import { tx, useI18n } from '../i18n';

export function CanvasTools({engine}: {engine: PixiCanvas}) {
  const { t } = useI18n();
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
    setFeedback(block.keys.size===1
      ? tx('Cihaz kopyalandı', 'Device copied')
      : tx(`${block.keys.size} cihaz · ${block.cables.size} iç kablo kopyalandı`, `${block.keys.size} devices · ${block.cables.size} internal cables copied`));
  };
  function paste(){
    if(!clipboard)return;
    if(engine.armBlock(clipboard))setPlacing(true);
    else engineBridge.emit('placement:error',{reason:tx('Yapıştırmak için orijinal montaj yüzüne geçin', 'Switch to the original mounting face to paste')});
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

  useSelectionPlacement(ref,engine,device?.instanceId,ep,cable,menu,placing,group);
  if (placing) return <div className="selection-tools placing">{t('Yerleştirmek için tıklayın · İptal için Esc', 'Click to place · Esc to cancel')}</div>;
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
      const faceLabel = end.face === 'front' ? tx('ön', 'front') : tx('arka', 'rear');
      return end.rackId + ' / ' + name.model + ' / ' + name.port + ' (' + faceLabel + ')';
    };
    const info = cable ? [caption(cable.from),caption(cable.to)].join(' ↔ ') :
      ep ? caption(ep) : device?.customLabel || device?.catalogId || '';
    try { await navigator.clipboard.writeText(info); setFeedback('copied'); }
    catch { setFeedback('clipboard-err'); }
  };
  function remove() {
    if (!window.confirm(device
      ? tx('Cihaz ve bağlı kablolar kaldırılsın mı?', 'Remove device and attached cables?')
      : tx('Bu kablonun bağlantısı kesilsin mi?', 'Disconnect this cable?'))) return;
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
    <button type="button" data-hint={label} aria-label={label} aria-pressed={active} data-active={active} onClick={()=>{
      setMenu(undefined);
      action();
    }}><Icon size={16}/>{menu && label}</button>;

  const actions=device && <>
    {button(t('Odak modu', 'Focus mode'),ScanEye,()=>setFocus(!focus),focus)}
    {button(t('Cihazları kopyala (Ctrl+C)', 'Copy devices (Ctrl+C)'),Copy,copyBlock)}
    {clipboard && button(t('Cihazları yapıştır (Ctrl+V)', 'Paste devices (Ctrl+V)'),ClipboardPaste,paste)}
  </>;
  if (group && (type==='device' || type==='cable')) {
    const hardware = type==='device';
    const pinned = hardware && group.some(key=>engine.positionLocks.has(key));
    function apply(action:'up'|'down'|'remove'|'disconnect') {
      if (!group || pinned) return;
      if ((action==='remove' || action==='disconnect') &&
          !window.confirm(hardware
            ? tx(`${group.length} cihaz ve bağlı kabloları kaldırılsın mı?`, `Remove ${group.length} devices and their attached cables?`)
            : tx(`${group.length} kablonun bağlantısı kesilsin mi?`, `Disconnect ${group.length} cables?`))) return;
      const result=engineBridge.dispatchCommand(new GroupCommand(action,group));
      if (!result.success) setFeedback(result.error ?? tx('Toplu düzenleme başarısız', 'Group edit failed'));
    }
    return <div ref={ref} className={'selection-tools group-tools'+(menu?' context':'')}
      style={menu ? {left:'clamp(6px,'+menu.x+'px,100% - 205px)',top:'clamp(6px,'+menu.y+'px,100% - 420px)'} : undefined} role="group" aria-label={t('Grup araçları', 'Group tools')}>
      <b>{group.length} {hardware ? t('cihaz', 'devices') : t('kablo', 'cables')}</b>
      {hardware && <>
        {actions}
        {button(t('Gruba odaklan', 'Focus group'),Focus,()=>engine.focusActiveRack())}
        {!pinned && button(t('1U yukarı taşı', 'Move up 1U'),ArrowUp,()=>apply('up'))}
        {!pinned && button(t('1U aşağı taşı', 'Move down 1U'),ArrowDown,()=>apply('down'))}
        {button(pinned?t('Grubun kilidini aç', 'Unlock group'):t('Grubu kilitle', 'Lock group'),pinned?Lock:Unlock,()=>{
          group.forEach(key=>pinned ? engine.positionLocks.delete(key) : engine.positionLocks.add(key));
          refresh(n=>n+1);
        },pinned)}
      </>}
      {!pinned && (hardware ? button(t('Cihazları kaldır', 'Remove devices'),Trash2,()=>apply('remove')) :
        button(t('Kabloları kes', 'Disconnect cables'),Unplug,()=>apply('disconnect')))}
      {button(t('Grubu temizle', 'Clear group'),X,()=>useSelectionStore.getState().clearSelection())}
      {feedback && <span role="status">{feedback === 'copied' ? t('Kopyalandı', 'Copied') : feedback === 'clipboard-err' ? t('Pano kullanılamıyor', 'Clipboard unavailable') : feedback}</span>}
    </div>;
  }

  return <div ref={ref} role="group" aria-label={t('Seçim araçları', 'Selection tools')} className={'selection-tools'+(menu?' context':'')}
    style={menu ? {left:'clamp(6px,'+menu.x+'px,100% - 205px)',top:'clamp(6px,'+menu.y+'px,100% - 420px)'} : undefined}>
    {ep && !cable && button(t('Port bağla', 'Connect port'),Plug,()=>engineBridge.emit('cabling:start',{endpoint:ep}))}
    {!cable && button(t('Seçime odaklan', 'Focus selection'),Focus,()=>engine.focusActiveRack())}
    {device && <>
      {actions}
      {!locked && button(t('Yuvaya taşı', 'Move to slot'),Move,()=>place(false))}
      {button(t('Donanımı çoğalt (Alt + sürükle)', 'Duplicate hardware (Alt + drag)'),CopyPlus,()=>place(true))}
      {button(locked?t('Konum kilidini aç', 'Unlock position'):t('Konumu kilitle', 'Lock position'),locked?Lock:Unlock,()=>{
        if (locked) engine.positionLocks.delete(device.instanceId);
        else engine.positionLocks.add(device.instanceId);
        refresh(n=>n+1);
      },locked)}
    </>}
    {cable && <>
      {button(t('Diğer uca git', 'Follow other end'),ArrowRightLeft,follow)}
      {button(t('Devreyi izle', 'Trace circuit'),Route,()=>{
        setFilter(undefined);
        useSelectionStore.getState().select('cable',cable.id);
      })}
      {button(t('Kabloyu izole et', 'Isolate cable'),Eye,()=>setFilter(filter==='solo'?undefined:'solo'),filter==='solo')}
      {button(t('Yalnızca aynı renk', 'Same color only'),Palette,()=>setFilter(filter==='color'?undefined:'color'),filter==='color')}
    </>}
    {button(t('Detayları kopyala', 'Copy details'),feedback==='copied'?Check:ClipboardList,copy)}
    {device && !locked && button(t('Cihazı kaldır', 'Remove device'),Trash2,remove)}
    {cable && button(t('Kabloyu kes', 'Disconnect cable'),Unplug,remove)}
    {feedback && <span role="status">{feedback === 'copied' ? t('Kopyalandı', 'Copied') : feedback === 'clipboard-err' ? t('Pano kullanılamıyor', 'Clipboard unavailable') : feedback}</span>}
  </div>;
}
