import { useEffect, useState } from 'react';
import type { WALDelta } from '../../core/history/types';
import { IndexedDBStorageEngine } from '../../core/persistence/indexeddb';
import type { ProjectV3 } from '../../core/persistence/schemas';
import { subscribeHistoryDeltas } from '../../core/state/historyStore';
import { DEFAULT_INITIAL_PROJECT, useProjectStore } from '../../core/state/projectStore';
import { useSelectionStore } from '../../core/state/selectionStore';

export type PersistenceStatus = 'opening' | 'saving' | 'saved' | 'unavailable';

export function useProjectPersistence(): PersistenceStatus {
  const [status, setStatus] = useState<PersistenceStatus>('opening');

  useEffect(() => {
    if (typeof indexedDB === 'undefined') {
      setStatus('unavailable');
      return;
    }

    const storage = new IndexedDBStorageEngine('current', { checkpointDebounceMs: 0 });
    const initialProject = useProjectStore.getState().project;
    let closed = false;
    let restoring = false;
    let canAppend = false;
    let pending: { project: ProjectV3; changes: number; deltas?: readonly WALDelta[] } | undefined;

    let queue = Promise.resolve().then(async () => {
      if (closed) return;
      const { project } = await storage.recoverOnStartup(DEFAULT_INITIAL_PROJECT);
      if (closed || initialProject !== useProjectStore.getState().project) return;
      if (project !== DEFAULT_INITIAL_PROJECT) {
        restoring = true;
        try {
          useProjectStore.getState().setProject(project);
          useSelectionStore.getState().setActiveRack(project.activeRackId);
        } finally {
          restoring = false;
        }
      }
      canAppend = true;
      setStatus('saved');
    }).catch(() => {
      if (!closed) setStatus('unavailable');
    });

    const stopStore = useProjectStore.subscribe(({ project }, previous) => {
      if (restoring || project === previous.project) return;
      if (pending) {
        pending = { project, changes: pending.changes + 1 };
        return;
      }
      setStatus('saving');
      pending = { project, changes: 1 };
      queueMicrotask(() => {
        const change = pending;
        pending = undefined;
        if (!change || closed) return;
        queue = queue.then(async () => {
          if (canAppend && change.changes === 1 && change.deltas) {
            await storage.logDeltas(change.deltas, change.project);
          } else {
            // Imports, custom catalog edits and field notes update the store directly.
            await storage.forceCheckpoint(change.project);
          }
          canAppend = true;
          if (!closed && useProjectStore.getState().project === change.project) {
            useProjectStore.getState().markSaved();
            setStatus('saved');
          }
        }).catch(() => {
          canAppend = false;
          if (!closed) setStatus('unavailable');
        });
      });
    });
    const stopHistory = subscribeHistoryDeltas(({ deltas }) => {
      if (pending) pending.deltas = deltas;
    });

    return () => {
      closed = true;
      stopStore();
      stopHistory();
      void queue.finally(() => storage.close());
    };
  }, []);

  return status;
}
