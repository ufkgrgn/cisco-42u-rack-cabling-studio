import {useEffect,useRef} from 'react';
import {create} from 'zustand';
import {FilePlus2,X} from 'lucide-react';
import {useProjectStore,DEFAULT_INITIAL_PROJECT} from '../../core/state/projectStore';
import {useSelectionStore} from '../../core/state/selectionStore';
import {useHistoryStore,type HistoryState} from '../../core/state/historyStore';
import {syncCustomCatalog} from '../../core/catalog/catalogRegistry';
import type {ProjectV3} from '../../core/persistence/schemas';
import {engineBridge} from '../../engine/bridge/EngineBridge';
import {tx,useI18n} from '../i18n';

type Tab={key:string;project:ProjectV3;history?:HistoryState};
type Workspace={active:string;tabs:Tab[]};
export const useTabs=create<Workspace>(()=>({active:'current',tabs:[{key:'current',project:DEFAULT_INITIAL_PROJECT}]}));

function activate(next:Tab,tabs:Tab[]){
  const previous=useTabs.getState().active;
  const history=useHistoryStore.getState();
  if(history.activeTransaction)return;
  const current=useProjectStore.getState().project;
  const project=next.project;
  // Inactive tabs retain immutable revisions, never serialized for switching.
  useTabs.setState({active:next.key,tabs:tabs.map(t=>t.key===previous?{key:previous,project:current,history}:t)});
  history.clearHistory();
  if(next.history)useHistoryStore.setState(next.history);
  engineBridge.emit('workspace:switch',undefined);
  const selection=useSelectionStore.getState();
  selection.clearSelection();
  selection.cancelConnection();
  selection.setHoveredPort(null);
  selection.setActiveRack(project.activeRackId);
  engineBridge.emit('view:toggle-face',{face:'front'});
  syncCustomCatalog(project.customCatalog,Object.hasOwn(project.legacyExtensions??{},'__v1MetaPresent'));
  useProjectStore.setState(s=>({project,revision:s.revision+1,isDirty:false}));
  engineBridge.emit('camera:fit-all',undefined);
}

export function openProjectTab(project:ProjectV3){
  const tab={key:'tab-'+crypto.randomUUID(),project};
  activate(tab,[...useTabs.getState().tabs,tab]);
}

export function NewProject(){
  const { t } = useI18n();
  const count=useTabs(s=>s.tabs.length);
  return <button aria-label={t('Yeni proje', 'New project')} title={t('Yeni proje', 'New project')} onClick={()=>openProjectTab({...DEFAULT_INITIAL_PROJECT,id:crypto.randomUUID(),name:tx('İsimsiz ', 'Untitled ')+(count+1),
    metadata:{...DEFAULT_INITIAL_PROJECT.metadata,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}})}><FilePlus2/></button>;
}

export function ProjectTabs(){
  const { t } = useI18n();
  const {tabs,active}=useTabs();
  const name=useProjectStore(s=>s.project.name);
  const strip=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const current=strip.current?.querySelector('[data-current=true]');
    current?.scrollIntoView?.({inline:'nearest',block:'nearest'});
  },[active]);
  if(tabs.length===1)return null;
  return <div ref={strip} className="project-strip" role="tablist" aria-label={t('Açık projeler', 'Open projects')}>
    {tabs.map((tab,i)=>{
      const selected=tab.key===active;
      const title=selected?name:tab.project.name;
      return <div key={tab.key} className="project-chip" data-current={selected}>
        <button role="tab" aria-selected={selected} title={title} onClick={()=>!selected&&activate(tab,tabs)}>{title}</button>
        <button aria-label={t('Kapat: ', 'Close ') + title} onClick={()=>{
          if(!window.confirm(t(
            `${title} kapatılsın ve yerel çalışma alanı kopyası silinsin mi? Saklamak için önce dosyayı dışa aktarın.`,
            `Close ${title} and remove its local workspace copy? Export a file first to keep it.`
          )))return;
          const rest=tabs.filter(t=>t!==tab);
          if(selected)activate(rest[Math.max(0,i-1)]!,rest);
          else useTabs.setState({tabs:rest});
        }}><X size={13}/></button>
      </div>;
    })}

  </div>;
}
