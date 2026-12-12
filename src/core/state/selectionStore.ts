import { getEndpointPortKey } from '../domain/networkRules';
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { CableEndpoint } from '../types';
import type { CableViewMode } from '../../engine/cabling/types';

export type SelectionType = 'rack' | 'device' | 'cable' | 'port' | null;

export interface PendingConnection {
  fromEndpoint: CableEndpoint;
  tempCableColor: string;
}

export interface SelectionState {
  group: readonly string[] | null;
  selectGroup: (type:'device'|'cable', ids:readonly string[]) => void;
  toggleMember: (type:'device'|'cable', id:string) => void;
  selectedType: SelectionType;
  selectedId: string | null;
  activeRackId: string;
  activeFace: 'front' | 'rear';
  selectedPort: CableEndpoint | null;
  hoveredPort: CableEndpoint | null;
  pendingConnection: PendingConnection | null;
  analysisLayer?: 'power'|'vlan'|'poe';
  cableViewMode: CableViewMode;

  // Actions
  select: (type: SelectionType, id: string | null) => void;
  selectPort: (ep: CableEndpoint) => void;
  clearSelection: () => void;
  setActiveRack: (rackId: string) => void;
  setHoveredPort: (endpoint: CableEndpoint | null) => void;
  setCableViewMode: (mode: CableViewMode) => void;
  startConnection: (from: CableEndpoint, color?: string) => void;
  cancelConnection: () => void;
  mutate: (updater: (draft: SelectionState) => void) => void;
}

export const useSelectionStore = create<SelectionState>()(
  subscribeWithSelector((set,get) => ({
    group:null,
    selectGroup: (type, ids) => {
      const unique = [...new Set(ids)];
      if (!unique.length) return get().clearSelection();
      set({selectedType:type, selectedId:unique[unique.length-1]!, selectedPort:null,
        group:unique.length>1 ? unique : null});
    },
    toggleMember: (type,id) => {
      const s = get();
      const ids = new Set(s.selectedType===type && s.selectedId ? s.group ?? [s.selectedId] : []);
      if (!ids.delete(id)) ids.add(id);
      s.selectGroup(type,[...ids]);
    },
    selectedType: null,
    selectedId: null,
    activeRackId: 'rack-1',
    activeFace: 'front',
    selectedPort: null,
    hoveredPort: null,
    pendingConnection: null,
    cableViewMode: 'realistic',

    selectPort: (ep) => set((state) => {
      const selectedId = getEndpointPortKey(ep);
      if (state.selectedPort && state.selectedId === selectedId && state.activeRackId === ep.rackId) return state;
      return { group:null, selectedType: 'port', selectedId, selectedPort: {...ep}, activeRackId: ep.rackId };
    }),

    select: (type, id) =>
      set((state) => {
        if (!state.group && state.selectedType === type && state.selectedId === id) return state;
        return { group:null, selectedType: type, selectedId: id, selectedPort: null };
      }),

    clearSelection: () =>
      set((state) => {
        if (state.selectedType === null && state.selectedId === null) return state;
        return { group:null, selectedType: null, selectedId: null, selectedPort: null };
      }),

    setActiveRack: (rackId) =>
      set((state) => {
        if (state.activeRackId === rackId) return state;
        return { activeRackId: rackId };
      }),

    setHoveredPort: (endpoint) =>
      set((state) => {
        if (state.hoveredPort === endpoint) return state;
        return { hoveredPort: endpoint };
      }),

    setCableViewMode: (cableViewMode) =>
      set((state) => (state.cableViewMode === cableViewMode ? state : { cableViewMode })),

    startConnection: (from, color = '#2563eb') =>
      set({ pendingConnection: { fromEndpoint: { ...from }, tempCableColor: color } }),

    cancelConnection: () =>
      set((state) => {
        if (state.pendingConnection === null) return state;
        return { pendingConnection: null };
      }),

    mutate: (updater) =>
      set((state) => {
        const draft = {
          selectedType: state.selectedType,
          selectedId: state.selectedId,
          selectedPort: state.selectedPort,
          activeRackId: state.activeRackId,
          activeFace: state.activeFace,
          hoveredPort: state.hoveredPort ? { ...state.hoveredPort } : null,
          pendingConnection: state.pendingConnection
            ? {
                fromEndpoint: { ...state.pendingConnection.fromEndpoint },
                tempCableColor: state.pendingConnection.tempCableColor
              }
            : null
        };
        updater(draft as unknown as SelectionState);
        if (draft.selectedType !== 'port' || (draft.selectedPort && getEndpointPortKey(draft.selectedPort) !== draft.selectedId)) {
          draft.selectedPort = null;
        }
        if (
          draft.selectedType === state.selectedType &&
          draft.selectedId === state.selectedId &&
          draft.selectedPort === state.selectedPort &&
          draft.activeRackId === state.activeRackId &&
          draft.activeFace === state.activeFace &&
          draft.hoveredPort === state.hoveredPort &&
          draft.pendingConnection === state.pendingConnection
        ) {
          return state;
        }
        return {...draft,group:draft.selectedId===state.selectedId && draft.selectedType===state.selectedType &&
          draft.activeFace===state.activeFace ? state.group : null};
      })
  }))
);
