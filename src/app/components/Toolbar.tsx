import React, { useState } from 'react';
import {
  Network, Map as FloorIcon, AlertTriangle,
  Layers, Cable, ChartNoAxesCombined, LayoutGrid,
  PanelLeft,
  PanelRight,
  Plus,
  Server,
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
import { tx, useI18n } from '../i18n';

export type StudioMode = 'layout' | 'cabling' | 'analysis';
export interface ToolbarProps {
  mode?: StudioMode;
  onMode?: (mode: StudioMode) => void;
  viewportTier?: ViewportTier;
  isLeftDrawerOpen?: boolean;
  isRightDrawerOpen?: boolean;
  onToggleLeftDrawer?: () => void;
  onToggleRightDrawer?: () => void;
  renderMode?: '2d' | 'topology' | 'floor' | '3d';
  onChangeRenderMode?: (mode: '2d' | 'topology' | 'floor' | '3d') => void;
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
  mode = 'layout', onMode,
  viewportTier = 'desktop',
  isLeftDrawerOpen = false,
  isRightDrawerOpen = false,
  onToggleLeftDrawer,
  onToggleRightDrawer,
  renderMode = '2d',
  onChangeRenderMode,
}) => {
  const { t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const setActiveRackInProject = useProjectStore((s) => s.setActiveRack);
  const { executeCommand } = useHistoryStore();

  const activeFace = useSelectionStore(s => s.activeFace);
  const [customU, setCustomU] = useState<string>('');
  const [resizeWarning, setResizeWarning] = useState<string | null>(null);

  const activeRack = project.racks.find((r) => r.id === project.activeRackId) || project.racks[0];

  const handleFaceToggle = (face: 'front' | 'rear') => {
    if (face === activeFace) return;
    engineBridge.emit('view:toggle-face', { face });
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
      name: `${tx('Kabin', 'Rack')} ${num} (42U)`,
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
      setResizeWarning(
        check.message ||
          tx(`U${check.maxOccupiedU} altına küçültülemez`, `Cannot shrink below U${check.maxOccupiedU}`)
      );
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

  return (
    <div className="studio-tools">
      {viewportTier === 'tablet' && (
        <button data-testid="tablet-toggle-left-drawer" aria-label={t('Katalog Çekmecesini Aç/Kapat', 'Toggle Catalog Drawer')}
          aria-expanded={isLeftDrawerOpen} onClick={onToggleLeftDrawer}><PanelLeft /></button>
      )}
      {renderMode === '2d' && (
        <div className="mode-tabs" role="group" aria-label={t('Çalışma Alanı', 'Workspace')}>
          {([
            ['layout', t('Yerleşim', 'Layout'), LayoutGrid],
            ['cabling', t('Kablolama', 'Cabling'), Cable],
            ['analysis', t('Analiz', 'Analysis'), ChartNoAxesCombined],
          ] as const).map(([id, title, Icon]) => (
            <button key={id} title={title} aria-label={title} aria-pressed={mode === id}
              onClick={() => onMode?.(id)}><Icon /><span>{title}</span></button>
          ))}
        </div>
      )}
      <div className="rack-tools">
        <Server style={{ color: 'var(--accent)' }}/>
        <select aria-label={t('Aktif Kabin', 'Active Rack')} data-testid="toolbar-rack-select" value={activeRack?.id ?? ''} onChange={handleSelectRack}>
          {project.racks.map(rack => <option key={rack.id} value={rack.id}>{rack.name}</option>)}
        </select>
        {renderMode === '2d' && <>
          <button data-testid="toolbar-new-rack-btn" onClick={handleAddRack} title={t('Yeni 42U Kabin Ekle', 'Add New 42U Rack')} aria-label={t('Yeni 42U Kabin Ekle', 'Add New 42U Rack')}><Plus /></button>
          <details>
            <summary title={t('Kabin yüksekliği', 'Rack height')}><Layers />{activeRack?.totalU}U</summary>
            <div className="rack-height">
              <strong>{t('Kabin yüksekliği', 'Rack height')}</strong>
              <select
                aria-label={t('Kabin Yükseklik Ön Ayarı', 'Rack Height Preset')}
                value={activeRack?.totalU || 42}
                onChange={handleSelectHeight}
                className="border rounded px-2 py-0.5 text-xs focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
                title={t('Kabin yükseklik ön ayarı seçin', 'Select Rack Height preset')}
              >
                {[12, 18, 24, 36, 42, 45, 48, 52, 60].map((u) => (
                  <option key={u} value={u}>
                    {u}U
                  </option>
                ))}
                {activeRack && ![12, 18, 24, 36, 42, 45, 48, 52, 60].includes(activeRack.totalU) && (
                  <option value={activeRack.totalU}>{activeRack.totalU}U ({t('Özel', 'Custom')})</option>
                )}
              </select>

              <input
                type="number"
                aria-label={t('Özel Kabin Yüksekliği (1-60U)', 'Custom Rack Height (1-60U)')}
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
                title={t('Özel kabin yüksekliği girin (1-60U) ve Enter tuşuna basın', 'Enter custom rack height (1-60U) and press Enter')}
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
          </details>
        </>}
      </div>
      {renderMode === '2d' && <div className="studio-segment">
        {(['front','rear'] as const).map(face =>
          <button key={face} onClick={() => handleFaceToggle(face)} aria-pressed={activeFace === face}>
            {face === 'front' ? t('Ön', 'Front') : t('Arka', 'Rear')}
          </button>)}
      </div>}
      <div className="studio-segment" role="group" aria-label={t('Görünüm Modu', 'Viewport Mode')}>
        {(['2d','topology','floor','3d'] as const).map(view =>
          <button key={view} data-testid={'toolbar-mode-' + view} aria-pressed={renderMode === view}
            aria-label={view==='topology'?t('Topoloji', 'Topology'):view==='floor'?t('Kat planı', 'Floor plan'):view.toUpperCase()}
            title={view==='topology'?t('Topoloji', 'Topology'):view==='floor'?t('Kat planı', 'Floor plan'):view.toUpperCase()}
            onClick={() => onChangeRenderMode?.(view)}>{view==='topology'?<><Network/><span>{t('Topoloji', 'Topology')}</span></>:view==='floor'?<><FloorIcon/><span>{t('Kat planı', 'Floor plan')}</span></>:view.toUpperCase()}</button>)}
      </div>
      {viewportTier === 'tablet' && (
        <button data-testid="tablet-toggle-right-drawer" aria-label={t('Denetçi Çekmecesini Aç/Kapat', 'Toggle Inspector Drawer')}
          aria-expanded={isRightDrawerOpen} onClick={onToggleRightDrawer}><PanelRight /></button>
      )}
    </div>
  );
};
