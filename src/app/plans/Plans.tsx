import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Maximize,Minus,Plus,RotateCw,Search} from 'lucide-react';
import {useProjectStore} from '../../core/state/projectStore';
import {useSelectionStore} from '../../core/state/selectionStore';
import {catalogRegistry} from '../../core/catalog/catalogRegistry';
import {topology,graphFor,linkSettings,rateLabel,type Layer} from '../../core/domain/topology';
import {rooms,footprints,conflict,type Footprint} from '../../core/domain/floorPlan';
import {FloorCommand} from '../../core/history/commands/FloorCommand';
import {EditCableCommand} from '../../core/history/commands/CablingCommands';
import {engineBridge} from '../../engine/bridge/EngineBridge';
import {PlanCanvas,type PlanState} from '../../engine/plans/PlanCanvas';
import {layoutFloor,layoutNetwork,type Node,type Wire} from '../../engine/plans/layout';
import {tx,useI18n} from '../i18n';
import './plans.css';

type Props={view:'floor'|'topology';host:HTMLElement|null;openRack:()=>void;showPanel:()=>void};
const number=(data:FormData,key:string)=>Number(data.get(key));
export default function Plans({view,host,openRack,showPanel}:Props){
  const { t } = useI18n();
  const floor=view==='floor';
  const project=useProjectStore(s=>s.project);
  const id=useSelectionStore(s=>s.selectedId);
  const type=useSelectionStore(s=>s.selectedType);
  const select=useSelectionStore(s=>s.select);
  const [logical,setLogical]=useState(false);
  const [links,setLinks]=useState(true);
  const [layer,setLayer]=useState<Layer>('media');
  const [vlan,setVlan]=useState(0);
  const [search,setSearch]=useState('');
  const [limit,setLimit]=useState(30);
  const [adding,setAdding]=useState(false);
  const [message,setMessage]=useState('');
  const active=project.racks.find(r=>r.id===project.activeRackId);
  const [roomId,setRoom]=useState(active?.locationId??'');
  const roomList=useMemo(()=>rooms(project),[project]);
  const room=roomList.find(r=>r.id===roomId)??roomList[0]!;
  const boxes=useMemo(()=>floor?footprints(project,room):[],[floor,project,room]);
  const invalid=useMemo(()=>new Set(boxes.filter(b=>conflict(b,boxes,room)).map(b=>b.rack.id)),[boxes,room]);
  const data=useMemo(()=>floor?null:topology(project,key=>catalogRegistry.get(key),logical),[floor,project,logical]);
  const [overview,setOverview]=useState(!!data&&data.nodes.length>150&&project.racks.length>1);
  const tags=useMemo(()=>[...new Set(data?.paths.flatMap(p=>p.vlans))].sort((a,b)=>a-b),[data]);
  const filter=tags.includes(vlan)?vlan:0;
  const [scope,setScope]=useState('');
  const rackScope=project.racks.find(r=>r.id===scope);
  const graph=useMemo(()=>{
    if(!data)return null;
    const g=graphFor(data,layer,filter,overview,project);
    if(!rackScope||overview)return g;
    const ids=new Set(g.nodes.filter(n=>n.rack===rackScope.id).map(n=>n.id));
    const links=g.links.filter(w=>ids.has(w.from)||ids.has(w.to));
    for(const w of links){ids.add(w.from);ids.add(w.to);}
    return {...g,nodes:g.nodes.filter(n=>ids.has(n.id)),links};
  },[data,layer,filter,overview,project,rackScope]);
  const drawing=useMemo(()=>graph?layoutNetwork(graph):layoutFloor(room,boxes,project),[graph,room,boxes,project]);
  const selected=drawing.nodes.find(n=>n.id===id&&type===(n.vertex?.device?'device':'rack'));
  const edge=type==='cable'&&links?drawing.wires.find(w=>w.edge.paths.some(p=>p.cables.some(c=>c.id===id))):undefined;
  const cable=edge?.edge.paths.flatMap(p=>p.cables).find(c=>c.id===id);
  const settings=cable&&linkSettings(cable);
  const canvas=useRef<HTMLCanvasElement>(null);
  const badge=useRef<HTMLSpanElement>(null);
  const renderer=useRef<PlanCanvas|null>(null);
  const find=useRef<HTMLInputElement>(null);
  const info=useRef<HTMLOutputElement>(null);
  const commit=(command:FloorCommand|EditCableCommand)=>{
    const result=engineBridge.dispatchCommand(command);
    setMessage(result.success?'':result.error||tx('Değişiklik uygulanamadı', 'Could not apply change'));
    return result.success;
  };
  function pick(node?:Node,wire?:Wire){
    setMessage('');setAdding(false);setLimit(30);setSearch('');
    if(node)select(node.vertex?.device?'device':'rack',node.id);
    else if(wire)select('cable',wire.edge.paths[0]!.cables[0]!.id);
    else select(null,null);
    if(node||wire)showPanel();
  }
  function move(f:Footprint,target=room.id){
    const {x,y,turn}=f;
    if(commit(new FloorCommand({rackId:f.rack.id,room:target,pose:{x,y,turn}}))){
      select('rack',f.rack.id);setRoom(target);
    }
    if(info.current)info.current.value='';
  }
  function open(node:Node){
    const rack=node.vertex?.rack??node.id;
    useProjectStore.getState().setActiveRack(rack);
    useSelectionStore.getState().setActiveRack(rack);
    select(node.vertex?.device?'device':'rack',node.id);
    if(node.vertex?.device)engineBridge.emit('view:toggle-face',{face:node.vertex.device.face});
    openRack();
  }
  const state:PlanState={drawing,selected:selected?.id??'',edge,showLinks:links,invalid,pick,move,open,
    info:text=>{if(info.current)info.current.value=text;}};
  useLayoutEffect(()=>{
    const engine=new PlanCanvas(canvas.current!,state,badge.current!);
    renderer.current=engine;
    return ()=>{engine.destroy();renderer.current=null;};
  },[]);
  useLayoutEffect(()=>renderer.current?.update(state));
  useLayoutEffect(()=>{renderer.current?.fit();setLimit(30);},[room.id,room.width,room.height,logical,overview,filter,rackScope?.id]);
  useLayoutEffect(()=>{
    if(floor&&type==='rack'&&id)setRoom(project.racks.find(r=>r.id===id)?.locationId??'');
  },[floor,type,id,project.racks]);
  const foot=selected?.foot;
  const nearby=useMemo(()=>selected?drawing.wires.filter(w=>w.a===selected||w.b===selected):[],[selected,drawing]);
  const results=useMemo(()=>drawing.nodes.filter(n=>(n.title+' '+(n.vertex?.subtitle??'')).toLowerCase().includes(search.toLowerCase())),[drawing,search]);
  const options=roomList.map(r=><option value={r.id} key={r.id}>{r.name}</option>);
  const more=(count:number)=>count>limit&&<button onClick={()=>setLimit(limit+30)}>{t('Daha fazla göster', 'Show more')} · {count-limit}</button>;
  return <section className="plans" aria-label={floor?t('Oda yerleşimi', 'Room layout'):t('Ağ diyagramı', 'Network diagram')}>
    <div className="plan-tools">
      {floor?<><select aria-label={t('Oda', 'Room')} value={room.id} onChange={e=>{pick();setRoom(e.target.value);}}>{options}</select>
        <button onClick={()=>{pick();setAdding(true);showPanel();}}><Plus/>{t('Oda', 'Room')}</button>
        <span>{room.width/1000} × {room.height/1000} m</span></>:
      <><select aria-label={t('Topoloji türü', 'Topology type')} value={logical?'logical':'physical'} onChange={e=>setLogical(e.target.value==='logical')}>
        <option value="physical">{t('Fiziksel', 'Physical')}</option><option value="logical">{t('Mantıksal', 'Logical')}</option></select>
        <select aria-label={t('Topoloji kapsamı', 'Topology scope')} value={overview?'racks':rackScope?'scope':'devices'} onChange={e=>{setOverview(e.target.value==='racks');setScope('');}}>
          <option value="devices">{t('Cihazlar', 'Devices')}</option><option value="racks">{t('Kabinler', 'Racks')}</option>{rackScope&&<option value="scope">{rackScope.name} + {t('eşler', 'peers')}</option>}</select>
        <select aria-label={t('Bağlantı katmanı', 'Link layer')} value={layer} onChange={e=>setLayer(e.target.value as Layer)}>
          <option value="media">{t('Ortam', 'Media')}</option><option value="speed">{t('Hız', 'Speed')}</option><option value="aggregation">Trunk / LAG</option><option value="vlan">VLAN</option></select>
        <select aria-label={t('VLAN filtresi', 'VLAN filter')} value={filter} onChange={e=>setVlan(Number(e.target.value))}>
          <option value={0}>{t('Tüm VLAN’lar', 'All VLANs')}</option>{tags.map(v=><option key={v} value={v}>VLAN {v}</option>)}</select></>}
      <button aria-pressed={links} onClick={()=>setLinks(!links)}>{t('Bağlantılar', 'Links')}</button>
      <button onClick={()=>{pick();showPanel();requestAnimationFrame(()=>find.current?.focus());}}><Search/>{t('Bul', 'Find')}</button>
    </div>
    <div className="plan-stage">
      <canvas ref={canvas} tabIndex={0} aria-label={floor?t('Kat planı tuvali', 'Floor plan canvas'):t('Topoloji tuvali', 'Topology canvas')}/>
      <div className="plan-count">{drawing.nodes.length} {floor||overview?t('kabin', `rack${drawing.nodes.length!==1?'s':''}`):t('cihaz', `device${drawing.nodes.length!==1?'s':''}`)} · {drawing.wires.length} {t('bağlantı', `link${drawing.wires.length!==1?'s':''}`)}
        {!!invalid.size&&' · '+invalid.size+' '+t('çakışma', 'conflicts')}{!!data?.hidden&&' · '+data.hidden+' '+t('çözümlenemedi', 'unresolved')}</div>
      {!drawing.nodes.length&&<div className="plan-empty">{floor?t('Başka bir odadan kabin atayın', 'Assign a rack from another room'):filter?t('Eşleşen bağlantı yok', 'No matching links'):t('Ağ cihazı yok', 'No network devices')}</div>}
      <output ref={info}/>
      <div className="plan-zoom">
        <button aria-label={t('Planı uzaklaştır', 'Zoom out plan')} onClick={()=>renderer.current?.zoom(.8)}><Minus/></button>
        <span ref={badge}/><button aria-label={t('Planı yakınlaştır', 'Zoom in plan')} onClick={()=>renderer.current?.zoom(1.25)}><Plus/></button>
        <button aria-label={t('Planı sığdır', 'Fit plan')} onClick={()=>renderer.current?.fit()}><Maximize/></button>
      </div>
    </div>
    {host&&createPortal(<div className="plan-info">
      {message&&<p role="alert">{message}</p>}
      {!floor&&!edge&&!selected&&<p>{overview?t('Yalnızca kabinler arası bağlantılar. Cihazları incelemek için bir kabin seçin.', 'Inter-rack links only. Select a rack to inspect its devices.'):logical?t('Pasif paneller üzerindeki kesintisiz devreler tek yol olarak gösterilir.', 'Continuous circuits through passive panels are shown as one path.'):t('Portlarını incelemek için bir cihaz veya bağlantı seçin.', 'Select a device or a link to inspect its ports.')}</p>}
      {selected&&<>
        <h3>{selected.title}</h3><p>{selected.vertex?.subtitle??room.name} · {selected.links} {t('bağlantı', 'connections')}</p>
        {overview&&<button onClick={()=>{setScope(selected.id);setOverview(false);pick();}}>{t('Cihazlar ve komşular', 'Devices & peers')}</button>}
        <button className="primary" onClick={()=>open(selected)}>{t('2D görünümünde aç', 'Open in 2D')}</button>
        {foot&&<form key={[foot.rack.id,foot.x,foot.y,foot.turn,room.id].join('/')} onSubmit={e=>{
          e.preventDefault();const d=new FormData(e.currentTarget);
          move({...foot,x:number(d,'x'),y:number(d,'y')},String(d.get('room')));
        }}>
          <p>{foot.w} × {foot.h} mm · {selected.used}/{foot.rack.totalU}U · {foot.turn*90}°</p>
          {invalid.has(selected.id)&&<p role="alert">{conflict(foot,boxes,room)}</p>}
          <label>{t('Oda', 'Room')}<select name="room" defaultValue={room.id}>{options}</select></label>
          <div className="plan-pair">{['x','y'].map(k=><label key={k}>{k.toUpperCase()} (mm)<input required type="number" min={0} name={k} defaultValue={k==='x'?foot.x:foot.y}/></label>)}</div>
          <div className="plan-pair"><button>{t('Uygula', 'Apply')}</button><button type="button" onClick={()=>move({...foot,turn:(foot.turn+1)%4})}><RotateCw/>{t('Döndür', 'Rotate')}</button></div>
        </form>}
        {links&&nearby.slice(0,limit).map((w,i)=><button key={i} onClick={()=>pick(undefined,w)}>{(w.a===selected?w.b:w.a).title} · {w.edge.label}</button>)}
        {links&&more(nearby.length)}
      </>}
      {edge&&<><h3>{edge.a.title} ↔ {edge.b.title}</h3>
        <p>{edge.edge.paths.length} {t('yol', 'paths')} · {edge.edge.label}</p>
        {edge.edge.paths.slice(0,limit).map(p=><div className="plan-path" key={p.cables[0]!.id}>
          <b>{(overview||floor?p.a.rackId:p.a.deviceInstanceId)===edge.a.id?p.a.portId+' ↔ '+p.b.portId:p.b.portId+' ↔ '+p.a.portId}</b>
          {!floor&&<p>{rateLabel(p.mbps)} · {p.channel|| (p.trunk?'Trunk':t('Tekil', 'Single'))} {p.vlans.length?'· VLAN '+p.vlans.join(', '):''}</p>}
          {p.cables.map(c=><button aria-pressed={id===c.id} key={c.id} onClick={()=>select('cable',c.id)}>{c.id} · {c.category}</button>)}
        </div>)}
        {more(edge.edge.paths.length)}
        {!floor&&settings&&cable&&<form key={cable.id+JSON.stringify(settings)} onSubmit={e=>{
          e.preventDefault();const d=new FormData(e.currentTarget);
          const allowedVlans=String(d.get('vlans')).split(/[,\s]+/).filter(Boolean).map(Number);
          if(allowedVlans.some(v=>!Number.isInteger(v)||v<1||v>4094)){setMessage(tx('1 ile 4094 arasında VLAN kimliği girin', 'Enter VLAN IDs from 1 to 4094'));return;}
          commit(new EditCableCommand(cable.id,{extensions:{...cable.extensions,portChannel:String(d.get('channel')).trim(),
            speedMbps:number(d,'speed')||null,trunk:d.has('trunk'),allowedVlans:[...new Set(allowedVlans)]}}));
        }}>
          <h3>{t('Bağlantı ayarları', 'Link settings')}</h3>
          <label>{t('Port kanalı', 'Port channel')}<input name="channel" maxLength={48} defaultValue={settings.channel} placeholder="Po1"/></label>
          <label>{t('Hız geçersiz kılma (Mbps)', 'Speed override (Mbps)')}<input name="speed" type="number" min="1" defaultValue={settings.mbps} placeholder={t('Portlardan', 'From ports')}/></label>
          <label>{t('İzinli VLAN’lar', 'Allowed VLANs')}<input name="vlans" defaultValue={settings.vlans.join(', ')} placeholder="10, 20, 30"/></label>
          <label><input type="checkbox" name="trunk" defaultChecked={settings.trunk}/> Trunk</label>
          <button className="primary">{t('Bağlantı ayarlarını uygula', 'Apply link settings')}</button>
        </form>}
      </>}
      {floor&&!edge&&<form key={room.id+'-'+room.width+'-'+room.height+adding} onSubmit={e=>{
        e.preventDefault();const d=new FormData(e.currentTarget);
        const next={id:adding?'room-'+crypto.randomUUID():room.id,name:adding?String(d.get('name')).trim():room.name,width:number(d,'width'),height:number(d,'height')};
        if(commit(new FloorCommand({room:next,add:adding,parent:String(d.get('parent')||'')}))){setRoom(next.id);setAdding(false);}
      }}>
        <h3>{adding?t('Yeni oda', 'New room'):t('Oda boyutları', 'Room dimensions')}</h3>
        {adding&&<><label>{t('Ad', 'Name')}<input name="name" maxLength={100} required/></label>
          <label>{t('Kat', 'Floor')}<select name="parent"><option value="">{t('Üst kat yok', 'No parent')}</option>{project.locations?.filter(l=>l.kind==='floor').map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label></>}
        <div className="plan-pair"><label>{t('Genişlik (mm)', 'Width (mm)')}<input name="width" required type="number" defaultValue={room.width}/></label>
          <label>{t('Derinlik (mm)', 'Depth (mm)')}<input name="height" required type="number" defaultValue={room.height}/></label></div>
        <button>{adding?t('Oda oluştur', 'Create room'):t('Odayı yeniden boyutlandır', 'Resize room')}</button>{adding&&<button type="button" onClick={()=>setAdding(false)}>{t('İptal', 'Cancel')}</button>}
        <p>{t('Her 100 mm’de hizalamak için sürükleyin. Parlak kenar ön yüzü gösterir. Çizgiler bu oda içindeki bağlantıları gösterir.', 'Drag to snap every 100 mm. The bright edge marks the front. Lines show connections within this room.')}</p>
      </form>}
      {!adding&&<>
        <h3>{floor||overview?t('Kabinler', 'Racks'):t('Cihazlar', 'Devices')} · {results.length}</h3>
        <input ref={find} aria-label={t('Planda bul', 'Find on plan')} placeholder={t('Ada göre ara…', 'Search by name…')} value={search} onChange={e=>{setLimit(30);setSearch(e.target.value);}}/>
        {results.slice(0,limit).map(n=><button className="plan-row" key={n.id} aria-pressed={selected===n} onClick={()=>{pick(n);renderer.current?.fit(n);}}>
          <span>{n.title}</span><small>{n.vertex?.device?'U'+n.vertex.device.startU:n.links+' '+t('bağlantı', 'links')}</small></button>)}
        {more(results.length)}
      </>}
    </div>,host)}
  </section>;
}
