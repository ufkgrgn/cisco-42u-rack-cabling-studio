import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Eye,
  Layers,
  Maximize2,
  PanelLeft,
  PanelRight,
  Plus,
  Server,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { useSelectionStore } from '../../core/state/selectionStore';
import { useHistoryStore } from '../../core/state/historyStore';
import { ResizeRackCommand } from '../../core/history/commands/ResizeRackCommand';
import { canResizeRack } from '../../core/placement';
import type { RackModel } from '../../core/types';
import { engineBridge } from '../../engine/bridge/EngineBridge';
import { computeRackWorldRect, RACK_STRIDE_PX } from '../../engine/spatial/worldGeometry';
import type { ViewportTier } from '../hooks/useViewportTier';

export interface ToolbarProps {
  viewportTier?: ViewportTier;
  isLeftDrawerOpen?: boolean;
  isRightDrawerOpen?: boolean;
  onToggleLeftDrawer?: () => void;
  onToggleRightDrawer?: () => void;
}

function nextRackId(racks: readonly RackModel[]): { id: string; num: number } {
  const existing = new Set(racks.map((r) => r.id));
  let num = racks.length + 1;
  while (existing.has(`rack-${num}`)) {
    num++;
  }
  return { id: `rack-${num}`, num };
}

export const Toolbar: React.FC<ToolbarProps> = ({
  viewportTier = 'desktop',
  isLeftDrawerOpen = false,
  isRightDrawerOpen = false,
  onToggleLeftDrawer,
  onToggleRightDrawer,
}) => {
  const project = useProjectStore((s) => s.project);
  const setActiveRackInProject = useProjectStore((s) => s.setActiveRack);
  const { executeCommand } = useHistoryStore();

  const [activeFace, setActiveFace] = useState<'front' | 'rear'>('front');
  const [customU, setCustomU] = useState<string>('');
  const [resizeWarning, setResizeWarning] = useState<string | null>(null);

  const activeRack = project.racks.find((r) => r.id === project.activeRackId) || project.racks[0];

  useEffect(() => {
    const unsub = engineBridge.on('view:toggle-face', ({ face }) => {
      setActiveFace(face);
    });
    return unsub;
  }, []);

  const handleFaceToggle = (face: 'front' | 'rear') => {
    setActiveFace(face);
    engineBridge.emit('view:toggle-face', { rackId: activeRack?.id, face });
  };

  const handleSelectRack = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const rackId = e.target.value;
    setActiveRackInProject(rackId);
    useSelectionStore.getState().setActiveRack(rackId);
    useSelectionStore.getState().select('rack', rackId);

    const rackIndex = project.racks.findIndex((r) => r.id === rackId);
    const targetRack = rackIndex >= 0 ? project.racks[rackIndex] : undefined;
    if (targetRack) {
      const rect = computeRackWorldRect(targetRack, rackIndex);
      engineBridge.emit('camera:pan-to', {
        worldX: rect.x + rect.width / 2,
        worldY: rect.y + rect.height / 2,
        durationMs: 250,
      });
    }
  };

  const handleAddRack = () => {
    const currentProject = useProjectStore.getState().project;
    const { id, num } = nextRackId(currentProject.racks);
    const maxPosX = currentProject.racks.reduce((max, r, idx) => {
      const x =
        typeof r.positionX === 'number' && r.positionX !== 0
          ? r.positionX
          : idx * RACK_STRIDE_PX;
      return Math.max(max, x);
    }, -RACK_STRIDE_PX);

    const newRack: RackModel = {
      id,
      name: `Rack ${num} (42U)`,
      totalU: 42,
      widthMm: 600,
      depthMm: 1000,
      maxLoadKg: 1000,
      positionX: currentProject.racks.length === 0 ? 0 : maxPosX + RACK_STRIDE_PX,
      devices: [],
    };

    useProjectStore.getState().mutate((draft) => {
      draft.racks.push(newRack);
      draft.activeRackId = newRack.id;
    });
    useProjectStore.getState().setActiveRack(newRack.id);
    useSelectionStore.getState().setActiveRack(newRack.id);
    useSelectionStore.getState().select('rack', newRack.id);

    const newIndex = useProjectStore.getState().project.racks.length - 1;
    const rect = computeRackWorldRect(newRack, Math.max(0, newIndex));
    engineBridge.emit('camera:pan-to', {
      worldX: rect.x + rect.width / 2,
      worldY: rect.y + rect.height / 2,
      durationMs: 250,
    });
  };

  const applyHeightChange = (newTotalU: number) => {
    if (!activeRack || Number.isNaN(newTotalU)) return;

    const check = canResizeRack(activeRack, newTotalU);
    if (!check.allowed) {
      setResizeWarning(check.message || `Cannot shrink below U${check.maxOccupiedU}`);
      setTimeout(() => setResizeWarning(null), 4000);
      return;
    }

    setResizeWarning(null);
    executeCommand(new ResizeRackCommand(activeRack.id, newTotalU));
  };

  const handleSelectHeight = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = parseInt(e.target.value, 10);
    applyHeightChange(val);
  };

  const handleCustomUKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const val = parseInt(customU, 10);
      if (!Number.isNaN(val)) {
        applyHeightChange(val);
        setCustomU('');
      }
    }
  };

  const handleZoomIn = () => {
    const anchorX = typeof window !== 'undefined' ? window.innerWidth / 2 : 500;
    const anchorY = typeof window !== 'undefined' ? window.innerHeight / 2 : 400;
    engineBridge.emit('camera:zoom', { factor: 1.25, screenAnchorX: anchorX, screenAnchorY: anchorY });
  };

  const handleZoomOut = () => {
    const anchorX = typeof window !== 'undefined' ? window.innerWidth / 2 : 500;
    const anchorY = typeof window !== 'undefined' ? window.innerHeight / 2 : 400;
    engineBridge.emit('camera:zoom', { factor: 0.8, screenAnchorX: anchorX, screenAnchorY: anchorY });
  };

  const handleFitView = () => {
    engineBridge.emit('camera:fit-all', undefined);
  };

  return (
    <div
      className="min-h-10 border-b flex items-center justify-between gap-2 px-3 lg:px-4 py-1 text-xs select-none shrink-0 flex-wrap max-w-full overflow-x-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-muted)',
      }}
    >
      <div className="flex items-center gap-2 lg:gap-3 flex-wrap min-w-0">
        {/* Tablet Left Catalog Drawer Toggle (44px touch target) */}
        {viewportTier === 'tablet' && onToggleLeftDrawer && (
          <button
            type="button"
            data-testid="tablet-toggle-left-drawer"
            aria-label="Toggle Catalog Drawer"
            aria-expanded={isLeftDrawerOpen}
            onClick={onToggleLeftDrawer}
            className="min-h-[44px] min-w-[44px] px-2.5 inline-flex items-center gap-1.5 rounded border text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: isLeftDrawerOpen ? 'var(--accent)' : 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: isLeftDrawerOpen ? 'var(--text-on-accent)' : 'var(--text-primary)',
            }}
          >
            <PanelLeft className="w-4 h-4 shrink-0" />
            <span>Catalog</span>
          </button>
        )}

        {/* Multi-Rack Selector & + New Rack */}
        <div className="flex items-center gap-1.5 min-w-0">
          <Server className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <select
            aria-label="Active Rack"
            data-testid="toolbar-rack-select"
            value={activeRack?.id ?? ''}
            onChange={handleSelectRack}
            className="rounded border px-2 py-1 text-xs max-w-[160px] truncate focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
          >
            {project.racks.map((rack) => (
              <option key={rack.id} value={rack.id}>
                {rack.name} ({rack.totalU}U)
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="toolbar-new-rack-btn"
            onClick={handleAddRack}
            title="Add New 42U Rack"
            aria-label="Add New 42U Rack"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer hover:opacity-90"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
          >
            <Plus className="w-3 h-3" style={{ color: 'var(--accent)' }} />
            <span>New Rack</span>
          </button>
        </div>

        <div className="h-4 w-[1px] hidden sm:block" style={{ backgroundColor: 'var(--border-color)' }} />

        {/* Front / Rear Viewpoint Switcher */}
        <div
          className="flex items-center gap-1 border rounded p-0.5"
          style={{
            backgroundColor: 'var(--bg-primary)',
            borderColor: 'var(--border-color)',
          }}
        >
          <Eye className="w-3.5 h-3.5 ml-1 mr-0.5" style={{ color: 'var(--accent)' }} />
          <button
            type="button"
            onClick={() => handleFaceToggle('front')}
            className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer"
            style={{
              backgroundColor: activeFace === 'front' ? 'var(--accent)' : 'transparent',
              color: activeFace === 'front' ? 'var(--text-on-accent)' : 'var(--text-muted)',
            }}
            title="Switch to Front View"
          >
            FRONT
          </button>
          <button
            type="button"
            onClick={() => handleFaceToggle('rear')}
            className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer"
            style={{
              backgroundColor: activeFace === 'rear' ? 'var(--accent)' : 'transparent',
              color: activeFace === 'rear' ? 'var(--text-on-accent)' : 'var(--text-muted)',
            }}
            title="Switch to Rear View"
          >
            REAR
          </button>
        </div>

        <div className="h-4 w-[1px] hidden md:block" style={{ backgroundColor: 'var(--border-color)' }} />

        {/* Rack Height Control (Presets + 1-60U input) */}
        <div className="flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="hidden sm:inline">Height:</span>
          <select
            aria-label="Rack Height Preset"
            value={activeRack?.totalU || 42}
            onChange={handleSelectHeight}
            className="border rounded px-2 py-0.5 text-xs focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
            title="Select Rack Height preset"
          >
            {[12, 18, 24, 36, 42, 45, 48, 52, 60].map((u) => (
              <option key={u} value={u}>
                {u}U
              </option>
            ))}
            {activeRack && ![12, 18, 24, 36, 42, 45, 48, 52, 60].includes(activeRack.totalU) && (
              <option value={activeRack.totalU}>{activeRack.totalU}U (Custom)</option>
            )}
          </select>

          <input
            type="number"
            aria-label="Custom Rack Height (1-60U)"
            min={1}
            max={60}
            placeholder="1-60"
            value={customU}
            onChange={(e) => setCustomU(e.target.value)}
            onKeyDown={handleCustomUKeyDown}
            className="w-14 border rounded px-1.5 py-0.5 text-xs text-center focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
            title="Enter custom rack height (1-60U) and press Enter"
          />

          {resizeWarning && (
            <span
              role="alert"
              className="flex items-center gap-1 border rounded px-1.5 py-0.5 text-[10px]"
              style={{
                color: 'var(--status-warn)',
                borderColor: 'var(--status-warn)',
                backgroundColor: 'var(--bg-elevated)',
              }}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              {resizeWarning}
            </span>
          )}
        </div>

        {/* View stats */}
        <div className="hidden xl:flex items-center gap-3 text-[11px] font-mono">
          <span>
            Face:{' '}
            <b style={{ color: activeFace === 'front' ? 'var(--accent)' : 'var(--status-warn)' }}>
              [{activeFace.toUpperCase()}]
            </b>
          </span>
          <span>
            Devices: <b style={{ color: 'var(--text-primary)' }}>{activeRack?.devices.length || 0}</b>
          </span>
          <span>
            Cables: <b style={{ color: 'var(--text-primary)' }}>{project.cables.length || 0}</b>
          </span>
        </div>
      </div>

      {/* Viewport quick actions & Tablet right drawer toggle */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={handleZoomIn}
          className="p-1.5 rounded transition-colors cursor-pointer hover:opacity-80"
          style={{ color: 'var(--text-primary)' }}
          title="Zoom In"
          aria-label="Zoom In"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={handleZoomOut}
          className="p-1.5 rounded transition-colors cursor-pointer hover:opacity-80"
          style={{ color: 'var(--text-primary)' }}
          title="Zoom Out"
          aria-label="Zoom Out"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={handleFitView}
          className="p-1.5 rounded transition-colors cursor-pointer hover:opacity-80"
          style={{ color: 'var(--text-primary)' }}
          title="Fit View"
          aria-label="Fit View"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>

        {viewportTier === 'tablet' && onToggleRightDrawer && (
          <button
            type="button"
            data-testid="tablet-toggle-right-drawer"
            aria-label="Toggle Inspector Drawer"
            aria-expanded={isRightDrawerOpen}
            onClick={onToggleRightDrawer}
            className="min-h-[44px] min-w-[44px] ml-1 px-2.5 inline-flex items-center gap-1.5 rounded border text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: isRightDrawerOpen ? 'var(--accent)' : 'var(--bg-elevated)',
              borderColor: 'var(--border-color)',
              color: isRightDrawerOpen ? 'var(--text-on-accent)' : 'var(--text-primary)',
            }}
          >
            <PanelRight className="w-4 h-4 shrink-0" />
            <span>Inspector</span>
          </button>
        )}
      </div>
    </div>
  );
};
