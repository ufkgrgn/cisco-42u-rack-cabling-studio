import React, { useCallback, useMemo, useState } from 'react';
import { Box, Cable, Settings } from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { useHistoryStore } from '../../core/state/historyStore';
import { useSelectionStore } from '../../core/state/selectionStore';
import { PlaceDeviceCommand } from '../../core/history/commands/PlaceDeviceCommand';
import { catalogRegistry, getCatalogItem } from '../../core/catalog/catalogRegistry';
import { runEngineeringChecks } from '../../core/domain';
import type { DeviceCatalogItem } from '../../core/types';
import { CatalogBrowser } from './catalog/CatalogBrowser';
import { CustomDeviceWizard } from './wizard/CustomDeviceWizard';
import { ContextualInspector } from './inspector/ContextualInspector';
import { VirtualizedCableSchedule } from './schedule/VirtualizedCableSchedule';
import { tx, useI18n } from '../i18n';

export type SidebarTab = 'catalog' | 'wizard' | 'schedule' | 'inspector';

export interface SidebarProps {
  activeTab: SidebarTab;
  onSelectTab: (tab: SidebarTab) => void;
  className?: string;
  catalogOnly?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  className = '', catalogOnly = false,
}) => {
  const { t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const { executeCommand } = useHistoryStore();
  const [mountNotice, setMountNotice] = useState<string | null>(null);

  const activeRack = project.racks.find((r) => r.id === project.activeRackId) || project.racks[0];

  const resolveCatalog = useCallback(
    (catalogId: string): DeviceCatalogItem | undefined => {
      return (
        getCatalogItem(catalogId) ??
        catalogRegistry.get(catalogId) ??
        project.customCatalog[catalogId]
      );
    },
    [project.customCatalog]
  );

  const engineeringSummary = useMemo(() => {
    return catalogOnly ? null : runEngineeringChecks(project, resolveCatalog).summary;
  }, [project, resolveCatalog, catalogOnly]);

  const handleQuickMount = (catalogId: string, uHeight: number) => {
    if (!activeRack) return;

    const face = useSelectionStore.getState().activeFace;
    const totalU = activeRack.totalU;
    let foundU: number | null = null;

    for (let u = 1; u <= totalU - uHeight + 1; u++) {
      const endU = u + uHeight - 1;
      const collision = activeRack.devices.some((d) => {
        if (d.face !== face) return false;
        const dEnd = d.startU + d.uHeight - 1;
        return Math.max(u, d.startU) <= Math.min(endU, dEnd);
      });
      if (!collision) {
        foundU = u;
        break;
      }
    }

    if (foundU !== null) {
      const result = executeCommand(
        new PlaceDeviceCommand({
          rackId: activeRack.id,
          catalogId,
          startU: foundU,
          face,
        })
      );
      if (result.success) {
        const updatedRack = useProjectStore
          .getState()
          .project.racks.find((r) => r.id === activeRack.id);
        const mounted = updatedRack?.devices.find(
          (d) => d.catalogId === catalogId && d.startU === foundU && d.face === face
        );
        if (mounted) {
          useSelectionStore.getState().setActiveRack(activeRack.id);
          useSelectionStore.getState().select('device', mounted.instanceId);
        }
        setMountNotice(null);
      } else if (result.error) {
        setMountNotice(result.error);
        setTimeout(() => setMountNotice(null), 4000);
      }
    } else {
      const msg = tx(
        `${activeRack.name} kabininde boş ${uHeight}U yuvası yok`,
        `No free ${uHeight}U slot available in ${activeRack.name}`
      );
      setMountNotice(msg);
      setTimeout(() => setMountNotice((prev) => (prev === msg ? null : prev)), 4000);
    }
  };

  return (
    <aside
      data-testid={catalogOnly ? "catalog-drawer" : "studio-sidebar"}
      className={`w-64 xl:w-72 border-r flex flex-col min-h-0 overflow-hidden z-10 select-none shrink-0 ${className}`}
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
    >
      {engineeringSummary && (
      <div
        role="tablist"
        aria-label={t('Kenar çubuğu bölümleri', 'Sidebar sections')}
        className="flex border-b shrink-0"
        style={{
          borderColor: 'var(--border-color)',
          backgroundColor: 'var(--bg-primary)',
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'catalog' || activeTab === 'wizard'}
          data-testid="sidebar-tab-catalog"
          onClick={() => onSelectTab('catalog')}
          className="flex-1 py-2.5 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 transition cursor-pointer"
          style={{
            borderColor:
              activeTab === 'catalog' || activeTab === 'wizard'
                ? 'var(--accent)'
                : 'transparent',
            color:
              activeTab === 'catalog' || activeTab === 'wizard'
                ? 'var(--accent)'
                : 'var(--text-muted)',
            backgroundColor:
              activeTab === 'catalog' || activeTab === 'wizard'
                ? 'var(--bg-surface)'
                : 'transparent',
          }}
        >
          <Box className="w-3.5 h-3.5" />
          <span>{t('Katalog', 'Catalog')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'schedule'}
          data-testid="sidebar-tab-schedule"
          onClick={() => onSelectTab('schedule')}
          className="flex-1 py-2.5 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 transition cursor-pointer"
          style={{
            borderColor: activeTab === 'schedule' ? 'var(--accent)' : 'transparent',
            color: activeTab === 'schedule' ? 'var(--accent)' : 'var(--text-muted)',
            backgroundColor: activeTab === 'schedule' ? 'var(--bg-surface)' : 'transparent',
          }}
        >
          <Cable className="w-3.5 h-3.5" />
          <span>{t('Kablolar', 'Cables')}</span>
          {project.cables.length > 0 && (
            <span
              className="px-1.5 py-0.2 rounded-full text-[10px] font-mono"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
              }}
            >
              {project.cables.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inspector'}
          data-testid="sidebar-tab-inspector"
          onClick={() => onSelectTab('inspector')}
          className="flex-1 py-2.5 text-xs font-medium flex items-center justify-center gap-1.5 border-b-2 transition cursor-pointer"
          style={{
            borderColor: activeTab === 'inspector' ? 'var(--accent)' : 'transparent',
            color: activeTab === 'inspector' ? 'var(--accent)' : 'var(--text-muted)',
            backgroundColor: activeTab === 'inspector' ? 'var(--bg-surface)' : 'transparent',
          }}
        >
          <Settings className="w-3.5 h-3.5" />
          <span>{t('Detaylar', 'Details')}</span>
          {engineeringSummary.total > 0 && (
            <span
              data-testid="sidebar-issues-badge"
              className="px-1.5 py-0.2 rounded-full text-[10px] font-mono font-semibold"
              style={{
                backgroundColor:
                  engineeringSummary.errors > 0
                    ? 'var(--status-danger)'
                    : engineeringSummary.warnings > 0
                      ? 'var(--status-warn)'
                      : 'var(--accent)',
                color: 'var(--text-on-accent)',
              }}
            >
              {engineeringSummary.total}
            </span>
          )}
        </button>
      </div>

      )}
      {mountNotice && (
        <div
          role="alert"
          className="mx-2 mt-2 px-2.5 py-1.5 rounded border text-[11px]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--status-warn)',
            color: 'var(--status-warn)',
          }}
        >
          {mountNotice}
        </div>
      )}

      {/* Tab Contents */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeTab === 'catalog' && <CatalogBrowser onQuickMount={handleQuickMount} />}

        {activeTab === 'wizard' && (
          <>
            <CustomDeviceWizard isOpen={true} onClose={() => onSelectTab('catalog')} />
            <CatalogBrowser onQuickMount={handleQuickMount} />
          </>
        )}

        {activeTab === 'schedule' && <VirtualizedCableSchedule />}

        {activeTab === 'inspector' && <ContextualInspector />}
      </div>
    </aside>
  );
};
