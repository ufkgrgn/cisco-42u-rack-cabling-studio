import { ICommand, CommandExecutionResult } from '../../core/history/types';
import { useHistoryStore } from '../../core/state/historyStore';
import { useProjectStore, ProjectState } from '../../core/state/projectStore';
import { useSelectionStore, SelectionState, SelectionType } from '../../core/state/selectionStore';
import { RackModel, CableRun, CableEndpoint } from '../../core/types';

export interface EngineBridgeEventMap {
  'routes:change': undefined;
  // Engine -> App events
  'engine:ready': { renderer: 'webgpu' | 'webgl'; fps: number };
  'engine:error': { message: string; fatal: boolean };
  'viewport:change': { zoom: number; panX: number; panY: number };
  'viewport:resize': { width: number; height: number; dpr: number };
  'device:drag-start': { catalogId: string; sourceRackId?: string; instanceId?: string };
  'device:drag-move': { screenX?: number; screenY?: number; worldX?: number; worldY?: number; snappedU?: number; targetRackId?: string; isValid?: boolean };
  'device:drag-end': { screenX?: number; screenY?: number; instanceId?: string; targetRackId?: string; targetU?: number };
  'port:hover': { endpoint: CableEndpoint | null };
  'port:click': { endpoint: CableEndpoint };
  'cable:hover': { cableId: string | null };
  'cable:select': { cableId: string | null };
  'cabling:created': {cableId:string};
  'cabling:start': {endpoint: CableEndpoint};
  'cabling:smart': { cable?: CableRun };
  'cabling:pending': { from: CableEndpoint | null };
  'workspace:switch': void;
  'placement:error': { reason:string };
  'cabling:validation-error': {
    reason: string;
    code?: string;
    from: CableEndpoint;
    to: CableEndpoint;
  };
  'engine:metrics': {
    lastFrameMs: number;
    visibleRacks: number;
    totalRacks: number;
    visibleCableBatches: number;
    totalCables: number;
    lodTier: string;
  };
  'selection:change': { type: SelectionType; id: string | null };

  // App -> Engine events
  'camera:pan': { dx: number; dy: number };
  'camera:zoom': { factor: number; screenAnchorX: number; screenAnchorY: number };
  'camera:pan-to': { worldX: number; worldY: number; durationMs?: number };
  'camera:zoom-to': { factor: number; screenX: number; screenY: number };
  'camera:fit-all': void;
  'view:toggle-face': { rackId?: string; face: 'front' | 'rear' };
}

type EventCallback<T> = (data: T) => void;
type StoredEventCallback = (data: never) => void;

export class EngineBridge {
  private static _instance: EngineBridge;
  private _listeners: Map<keyof EngineBridgeEventMap, Set<StoredEventCallback>> = new Map();
  private _unsubscribeStore: (() => void) | null = null;

  private constructor() {}

  static getInstance(): EngineBridge {
    if (!EngineBridge._instance) {
      EngineBridge._instance = new EngineBridge();
    }
    return EngineBridge._instance;
  }

  // --- Event Emitter Pattern ---

  on<K extends keyof EngineBridgeEventMap>(event: K, callback: EventCallback<EngineBridgeEventMap[K]>): () => void {
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    this._listeners.get(event)!.add(callback as StoredEventCallback);
    return () => this.off(event, callback);
  }

  off<K extends keyof EngineBridgeEventMap>(event: K, callback: EventCallback<EngineBridgeEventMap[K]>): void {
    this._listeners.get(event)?.delete(callback as StoredEventCallback);
  }

  emit<K extends keyof EngineBridgeEventMap>(event: K, data: EngineBridgeEventMap[K]): void {
    if (event === 'view:toggle-face' && data && 'face' in data) {
      useSelectionStore.setState({activeFace:data.face});
    }
    const set = this._listeners.get(event);
    if (set) {
      set.forEach((cb) => (cb as EventCallback<EngineBridgeEventMap[K]>)(data));
    }
  }

  private routeRevision = 0;
  getRouteRevision = () => this.routeRevision;
  subscribeRoutes = (notify:()=>void) => this.on('routes:change',notify);
  private lookup?: (id:string)=>number|undefined;
  ductLookup?: (rackId:string)=>{left:string[];right:string[]};
  routeMetrics?:(id:string)=>import('../../core/domain/physicalCable').RouteMetrics|undefined;
  guideIds?:(c:CableRun)=>readonly string[];
  setRouteLookup(lookup?: (id:string)=>number|undefined,ducts?:EngineBridge['ductLookup'],
    metrics?:EngineBridge['routeMetrics'],guides?:EngineBridge['guideIds']) {
    this.routeMetrics=metrics;
    this.guideIds=guides;
    this.ductLookup=ducts;
    this.lookup=lookup;
    this.routeRevision++;
    this.emit('routes:change',undefined);
  }
  routedLength(id:string) {return this.lookup?.(id);}

  // --- Decoupled Command Dispatch ---

  dispatchCommand(command: ICommand): CommandExecutionResult {
    return useHistoryStore.getState().executeCommand(command);
  }

  // --- Direct Store Access for Canvas Engine ---

  getProjectState(): ProjectState {
    return useProjectStore.getState();
  }

  getSelectionState(): SelectionState {
    return useSelectionStore.getState();
  }

  // --- Transient Subscriptions (Zero-React Updates) ---

  connectEngine(handlers: {
    onRacksChanged: (racks: RackModel[], catalogChanged: boolean) => void;
    onCablesChanged: (cables: CableRun[]) => void;
    onSelectionChanged: (type: SelectionType, id: string | null) => void;
  }): () => void {
    const unsubProject = useProjectStore.subscribe(
      (state) => state.project,
      (project, previous) => {
        const catalogChanged = project.customCatalog !== previous.customCatalog;
        if (project.racks !== previous.racks || catalogChanged) handlers.onRacksChanged(project.racks, catalogChanged);
        else if (project.cables !== previous.cables) handlers.onCablesChanged(project.cables);
      }
    );

    const unsubSelection = useSelectionStore.subscribe(
      (state) => ({ type: state.selectedType, id: state.selectedId, group:state.group }),
      (sel) => handlers.onSelectionChanged(sel.type, sel.id),
      { equalityFn: (previous, next) => previous.type === next.type && previous.id === next.id && previous.group === next.group }
    );

    this._unsubscribeStore = () => {
      unsubProject();
      unsubSelection();
    };

    return this._unsubscribeStore;
  }

  destroy(): void {
    if (this._unsubscribeStore) {
      this._unsubscribeStore();
      this._unsubscribeStore = null;
    }
    this._listeners.clear();
  }

  clear(): void {
    this.destroy();
  }
}

export const engineBridge = EngineBridge.getInstance();
