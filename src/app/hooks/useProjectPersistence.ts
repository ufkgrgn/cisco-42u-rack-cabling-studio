import {useEffect,useState} from 'react';
import type {WALDelta} from '../../core/history/types';
import {IndexedDBStorageEngine} from '../../core/persistence/indexeddb';
import {ProjectSchemaV3,type ProjectV3} from '../../core/persistence/schemas';
import {subscribeHistoryDeltas} from '../../core/state/historyStore';
import {DEFAULT_INITIAL_PROJECT,useProjectStore} from '../../core/state/projectStore';
import {useSelectionStore} from '../../core/state/selectionStore';
import {useTabs} from '../components/ProjectTabs';

export type PersistenceStatus='opening'|'saving'|'saved'|'unavailable';
const manifest='rack-studio.open-tabs.v1';
type Change={key:string;project:ProjectV3;deltas?:readonly WALDelta[];changes:number};

function readManifest(){
  try{
    const data=JSON.parse(localStorage.getItem(manifest)??'null');
    if(Array.isArray(data?.keys) && data.keys.includes(data.active) &&
      data.keys.every((k:unknown)=>typeof k==='string' && /^(current|tab-[a-f0-9-]{36})$/.test(k))){
      return {keys:[...new Set<string>(data.keys)],active:String(data.active)};
    }
  }catch{ /* Local preferences may be disabled. */ }
  return {keys:['current'],active:'current'};
}

export function useProjectPersistence():PersistenceStatus{
  const [status,setStatus]=useState<PersistenceStatus>('opening');
  useEffect(()=>{
    if(typeof indexedDB==='undefined'){setStatus('unavailable');return;}
    const stores=new Map<string,IndexedDBStorageEngine>();
    const saved=new Map<string,ProjectV3>();
    function store(key:string){
      let db=stores.get(key);
      if(!db){db=new IndexedDBStorageEngine(key,{checkpointDebounceMs:0});stores.set(key,db);}
      return db;
    }
    const initial=useProjectStore.getState().project;
    let closed=false,restoring=false;
    let pending:Change|undefined;
    let queue=Promise.resolve().then(async()=>{
      if(closed)return;
      const {keys,active}=readManifest();
      const tabs=await Promise.all(keys.map(async key=>{
        const result=await store(key).recoverOnStartup(DEFAULT_INITIAL_PROJECT);
        const project=result.project===DEFAULT_INITIAL_PROJECT?result.project:ProjectSchemaV3.parse(result.project);
        saved.set(key,project);
        return {key,project};
      }));
      if(closed || useProjectStore.getState().project!==initial)return;
      restoring=true;
      try{
        const project=tabs.find(t=>t.key===active)!.project;
        useTabs.setState({active,tabs});
        if(project!==DEFAULT_INITIAL_PROJECT){
          useProjectStore.getState().setProject(project);
          useSelectionStore.getState().setActiveRack(project.activeRackId);
          saved.set(active,useProjectStore.getState().project);
        }
        setStatus('saved');
      }finally{restoring=false;}
    }).catch(()=>{if(!closed)setStatus('unavailable');});

    function flush(){
      const change=pending;
      pending=undefined;
      if(!change)return;
      const {key,project}=change;
      queue=queue.then(async()=>{
        if(saved.get(key)!==project){
          if(saved.has(key)&&change.changes===1&&change.deltas)await store(key).logDeltas(change.deltas,project);
          else await store(key).forceCheckpoint(project);
          saved.set(key,project);
        }
        if(!closed && useProjectStore.getState().project===project){
          useProjectStore.getState().markSaved();
          setStatus('saved');
        }
      }).catch(()=>{saved.delete(key);if(!closed)setStatus('unavailable');});
    }
    const stopStore=useProjectStore.subscribe(({project},previous)=>{
      if(restoring||project===previous.project)return;
      const key=useTabs.getState().active;
      if(pending && pending.key!==key)flush();
      if(pending){pending={key,project,changes:pending.changes+1};return;}
      setStatus('saving');
      pending={key,project,changes:1};
      queueMicrotask(flush);
    });
    const stopTabs=useTabs.subscribe(({active,tabs},previous)=>{
      if(restoring)return;
      flush();
      const keys=tabs.map(t=>t.key);
      const removed=previous.tabs.filter(t=>!keys.includes(t.key));
      queue=queue.then(async()=>{
        localStorage.setItem(manifest,JSON.stringify({active,keys}));
        for(const {key} of removed){
          const db=store(key);
          await db.discardTab();
          db.close();stores.delete(key);saved.delete(key);
        }
      }).catch(()=>{if(!closed)setStatus('unavailable');});
    });
    const stopHistory=subscribeHistoryDeltas(({deltas})=>{if(pending)pending.deltas=deltas;});
    return ()=>{
      closed=true;stopStore();stopHistory();stopTabs();flush();
      void queue.finally(()=>stores.forEach(db=>db.close()));
    };
  },[]);
  return status;
}
