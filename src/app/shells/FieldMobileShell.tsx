import {ProjectTabs} from '../components/ProjectTabs';
import { Search as FieldSearch, ScanLine } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import {
  Cable,
  Download,
  Languages,
  QrCode,
  Route,
  Server,
  SunMoon,
  Upload,
} from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { useSelectionStore } from '../../core/state/selectionStore';
import { MobileRackList, resolveDeviceCatalogItem } from '../mobile/MobileRackList';
import { MobilePortTrace } from '../mobile/MobilePortTrace';
import { MobileQuickPatch } from '../mobile/MobileQuickPatch';
import { MobileQrScanner } from '../mobile/MobileQrScanner';
import { useI18n } from '../i18n';

export type MobileTabId = 'racks' | 'trace' | 'patch' | 'qr';

export interface FieldMobileShellProps {
  initialTab?: MobileTabId;
  onImportProject?: () => void;
  onExportProject?: () => void;
  onCycleTheme?: () => void;
  renderPreview?: () => React.ReactNode;
}

interface TraceTargetState {
  deviceInstanceId: string;
  portId: string;
  face: 'front' | 'rear';
}

interface PatchSourceState {
  rackId: string;
  deviceInstanceId: string;
  portId: string;
  face: 'front' | 'rear';
}

const MOBILE_TABS: ReadonlyArray<{
  id: MobileTabId;
  tr: string;
  en: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'racks', tr: 'Kabinler', en: 'Racks', icon: Server },
  { id: 'trace', tr: 'İzle', en: 'Trace', icon: Route },
  { id: 'patch', tr: 'Yama & Not', en: 'Patch & Note', icon: Cable },
  { id: 'qr', tr: 'QR', en: 'QR', icon: QrCode },
];

export const FieldMobileShell: React.FC<FieldMobileShellProps> = ({
  initialTab = 'racks',
  onImportProject,
  onExportProject,
  onCycleTheme,
  renderPreview,
}) => {
  const { locale, toggleLocale, t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const setActiveRack = useProjectStore((s) => s.setActiveRack);
  const setSelectionRack = useSelectionStore((s) => s.setActiveRack);
  const selectEntity = useSelectionStore((s) => s.select);

  const [activeTab, setActiveTab] = useState<MobileTabId>(initialTab);
  const [focusedDeviceId, setFocusedDeviceId] = useState<string | null>(null);
  const [traceTarget, setTraceTarget] = useState<TraceTargetState | null>(null);
  const [patchSource, setPatchSource] = useState<PatchSourceState | null>(null);

  const activeRack = useMemo(
    () => project.racks.find((r) => r.id === project.activeRackId) ?? project.racks[0],
    [project.racks, project.activeRackId]
  );

  const resolvePortFace = (deviceInstanceId: string, portId: string): 'front' | 'rear' => {
    for (const rack of project.racks) {
      const dev = rack.devices.find((d) => d.instanceId === deviceInstanceId);
      if (!dev) continue;
      const cat = resolveDeviceCatalogItem(project, dev.catalogId);
      if (cat?.ports.some((p) => p.id === portId)) return 'front';
      if (cat?.rearPorts?.some((p) => p.id === portId)) return 'rear';
    }
    const cableMatch = project.cables.find(
      (c) =>
        (c.from.deviceInstanceId === deviceInstanceId && c.from.portId === portId) ||
        (c.to.deviceInstanceId === deviceInstanceId && c.to.portId === portId)
    );
    if (cableMatch) {
      return cableMatch.from.deviceInstanceId === deviceInstanceId &&
        cableMatch.from.portId === portId
        ? cableMatch.from.face
        : cableMatch.to.face;
    }
    return 'front';
  };

  const handleTracePort = (deviceInstanceId: string, portId: string) => {
    const face = resolvePortFace(deviceInstanceId, portId);
    setTraceTarget({ deviceInstanceId, portId, face });
    setActiveTab('trace');
  };

  const handlePatchFromPort = (
    rackId: string,
    deviceInstanceId: string,
    portId: string,
    face: 'front' | 'rear'
  ) => {
    setPatchSource({ rackId, deviceInstanceId, portId, face });
    setActiveTab('patch');
  };

  const handleNavigateToRackDevice = (rackId: string, deviceInstanceId: string) => {
    setActiveRack(rackId);
    setSelectionRack(rackId);
    if (deviceInstanceId) {
      selectEntity('device', deviceInstanceId);
      setFocusedDeviceId(deviceInstanceId);
    } else {
      setFocusedDeviceId(null);
    }
    setActiveTab('racks');
  };

  const handleNavigateToTrace = (
    rackId: string,
    deviceInstanceId: string,
    portId?: string,
    face?: 'front' | 'rear'
  ) => {
    setActiveRack(rackId);
    setSelectionRack(rackId);
    if (portId) {
      setTraceTarget({
        deviceInstanceId,
        portId,
        face: face ?? resolvePortFace(deviceInstanceId, portId),
      });
    } else {
      setTraceTarget({ deviceInstanceId, portId: '', face: face ?? 'front' });
    }
    setActiveTab('trace');
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = MOBILE_TABS.findIndex((t) => t.id === activeTab);
    if (idx === -1) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = MOBILE_TABS[(idx + 1) % MOBILE_TABS.length]!;
      setActiveTab(next.id);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = MOBILE_TABS[(idx - 1 + MOBILE_TABS.length) % MOBILE_TABS.length]!;
      setActiveTab(prev.id);
    }
  };

  return (
    <div className="flex h-screen w-full max-w-full flex-col overflow-x-hidden bg-[var(--bg-inset)] text-[var(--text-primary)] select-none">
      {/* Compact Field Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-color)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--text-primary)]">
            <Server className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold text-[var(--text-primary)]">{project.name}</h1>
            {activeRack && (
              <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                <span className="inline-block rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent)]">
                  {activeRack.name} · {activeRack.totalU}U
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onImportProject && (
            <button
              type="button"
              aria-label={t('Proje içe aktar', 'Import project')}
              onClick={onImportProject}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] text-sky-300"
            >
              <Upload className="h-4 w-4" />
            </button>
          )}
          {onExportProject && (
            <button
              type="button"
              aria-label={t('Proje dışa aktar', 'Export project')}
              onClick={onExportProject}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] text-emerald-300"
            >
              <Download className="h-4 w-4" />
            </button>
          )}
          {onCycleTheme && (
            <button
              type="button"
              aria-label={t('Tema değiştir', 'Cycle theme')}
              onClick={onCycleTheme}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] text-amber-300"
            >
              <SunMoon className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            data-testid="mobile-locale-btn"
            aria-label={t(`Dil değiştir (mevcut: ${locale.toUpperCase()})`, `Switch language (current: ${locale.toUpperCase()})`)}
            onClick={toggleLocale}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-inset)] px-2 text-xs font-semibold text-[var(--accent)]"
          >
            <Languages className="h-4 w-4" />
            <span>{locale.toUpperCase()}</span>
          </button>
        </div>
      </header>
      <ProjectTabs/>

      {/* Main Scrollable Pane */}
      <main
        role="tabpanel"
        id={`mobile-tabpanel-${activeTab}`}
        aria-labelledby={`mobile-tab-${activeTab}`}
        className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3 pb-24"
      >
        {activeTab === 'racks' && <div className="field-shortcuts">
          <button onClick={() => {setTraceTarget(null); setActiveTab('trace');}}><FieldSearch size={17}/> {t('Cihaz veya port ara', 'Search device or port')}</button>
          <button onClick={() => setActiveTab('qr')}><ScanLine size={18}/> QR</button>
        </div>}
        {activeTab === 'racks' && (
          <MobileRackList
            onTracePort={handleTracePort}
            onPatchFromPort={handlePatchFromPort}
            focusedDeviceId={focusedDeviceId}
          />
        )}
        {activeTab === 'trace' && (
          <MobilePortTrace
            selectedDeviceId={traceTarget?.deviceInstanceId}
            selectedPortId={traceTarget?.portId || undefined}
            selectedFace={traceTarget?.face}
            onSelectEndpoint={(deviceInstanceId, portId, face) =>
              setTraceTarget({ deviceInstanceId, portId, face })
            }
          />
        )}
        {activeTab === 'patch' && <MobileQuickPatch initialSource={patchSource} />}
        {activeTab === 'qr' && (
          <MobileQrScanner
            onNavigateToRackDevice={handleNavigateToRackDevice}
            onNavigateToTrace={handleNavigateToTrace}
            renderPreview={renderPreview}
          />
        )}
      </main>

      {/* Fixed 4-Tab Bottom Navigation Bar */}
      <nav
        aria-label={t('Saha gezinme menüsü', 'Field navigation')}
        className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-color)] bg-[var(--bg-surface)] pb-[env(safe-area-inset-bottom)]"
      >
        <div
          role="tablist"
          aria-label={t('Saha sekmeleri', 'Field tabs')}
          onKeyDown={handleTabKeyDown}
          className="flex items-stretch justify-around px-1 py-1"
        >
          {MOBILE_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`mobile-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-current={isActive ? 'page' : undefined}
                aria-controls={`mobile-tabpanel-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`flex min-h-[44px] min-w-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition ${
                  isActive
                    ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{t(tab.tr, tab.en)}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
