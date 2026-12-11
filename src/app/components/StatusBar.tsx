import React from 'react';
import { CheckCircle2, History } from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { useHistoryStore } from '../../core/state/historyStore';

export const StatusBar: React.FC = () => {
  const { isDirty, project } = useProjectStore();
  const { lastAction, canUndo, canRedo } = useHistoryStore();

  const totalDevices = project.racks.reduce((acc, r) => acc + r.devices.length, 0);

  return (
    <footer
      className="h-7 border-t flex items-center justify-between px-3 lg:px-4 text-[11px] select-none z-20 shrink-0 max-w-full overflow-x-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-muted)',
      }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div
          className="flex items-center gap-1.5 font-medium truncate"
          style={{ color: 'var(--status-ok)' }}
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {isDirty ? 'Unsaved changes (WAL active)' : 'All changes saved'}
          </span>
        </div>

        {lastAction && (
          <div
            className="hidden sm:flex items-center gap-1 border-l pl-3 truncate"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
          >
            <History className="w-3 h-3 shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="truncate">
              Action: <b style={{ color: 'var(--text-primary)' }}>{lastAction}</b>
            </span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 lg:gap-4 font-mono shrink-0">
        <span>
          Racks: <b style={{ color: 'var(--text-primary)' }}>{project.racks.length}</b>
        </span>
        <span className="hidden sm:inline">
          Mounted Devices: <b style={{ color: 'var(--text-primary)' }}>{totalDevices}</b>
        </span>
        <span>
          Cables: <b style={{ color: 'var(--text-primary)' }}>{project.cables.length}</b>
        </span>
        <span className="hidden md:inline" style={{ color: 'var(--accent)' }}>
          Undo/Redo: {canUndo ? 'Z' : '-'}/{canRedo ? 'Y' : '-'}
        </span>
      </div>
    </footer>
  );
};
