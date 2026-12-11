import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { CableEndpoint } from '../types';

export type SelectionType = 'rack' | 'device' | 'cable' | 'port' | null;

export interface PendingConnection {
  fromEndpoint: CableEndpoint;
  tempCableColor: string;
}

export interface SelectionState {
  selectedType: SelectionType;
  selectedId: string | null;
  activeRackId: string;
  hoveredPort: CableEndpoint | null;
  pendingConnection: PendingConnection | null;

  // Actions
  select: (type: SelectionType, id: string | null) => void;
  clearSelection: () => void;
  setActiveRack: (rackId: string) => void;
  setHoveredPort: (endpoint: CableEndpoint | null) => void;
  startConnection: (from: CableEndpoint, color?: string) => void;
  cancelConnection: () => void;
  mutate: (updater: (draft: SelectionState) => void) => void;
}

export const useSelectionStore = create<SelectionState>()(
  subscribeWithSelector((set) => ({
    selectedType: null,
    selectedId: null,
    activeRackId: 'rack-1',
    hoveredPort: null,
    pendingConnection: null,

    select: (type, id) =>
      set((state) => {
        if (state.selectedType === type && state.selectedId === id) return state;
        return { selectedType: type, selectedId: id };
      }),

    clearSelection: () =>
      set((state) => {
        if (state.selectedType === null && state.selectedId === null) return state;
        return { selectedType: null, selectedId: null };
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
          activeRackId: state.activeRackId,
          hoveredPort: state.hoveredPort ? { ...state.hoveredPort } : null,
          pendingConnection: state.pendingConnection
            ? {
                fromEndpoint: { ...state.pendingConnection.fromEndpoint },
                tempCableColor: state.pendingConnection.tempCableColor
              }
            : null
        };
        updater(draft as unknown as SelectionState);
        if (
          draft.selectedType === state.selectedType &&
          draft.selectedId === state.selectedId &&
          draft.activeRackId === state.activeRackId &&
          draft.hoveredPort === state.hoveredPort &&
          draft.pendingConnection === state.pendingConnection
        ) {
          return state;
        }
        return draft;
      })
  }))
);
