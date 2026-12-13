import React, { Suspense, lazy, useEffect, useState } from 'react';
import { X, Search, CircuitBoard, Cable, SlidersHorizontal, PackagePlus, Activity, FileInput } from 'lucide-react';
import {useTabs} from '../components/ProjectTabs';
import {NewProject,ProjectTabs} from '../components/ProjectTabs';
import {usePanelDock} from '../components/PanelDock';
import { Header } from '../components/Header';
import { Toolbar, type StudioMode } from '../components/Toolbar';
import { Sidebar, type SidebarTab } from '../components/Sidebar';
import { StatusBar } from '../components/StatusBar';
import { ContextualInspector } from '../components/inspector/ContextualInspector';
import { VirtualizedCableSchedule } from '../components/schedule/VirtualizedCableSchedule';
import type { ThemeName } from '../hooks/useTheme';
import type { ViewportTier } from '../hooks/useViewportTier';
import type { PersistenceStatus } from '../hooks/useProjectPersistence';
import { useI18n } from '../i18n';

const LazyPlans=lazy(()=>import('../plans/Plans'));
const LazyViewport3D = lazy(async () => {
  const mod = await import('../components/Viewport3D');
  return { default: mod.Viewport3D };
});

const LazyViewport = lazy(() => import('../components/Viewport').then(({ Viewport }) => ({ default: Viewport })));

export interface DesktopStudioShellProps {
  tier: Exclude<ViewportTier, 'mobile'>;
  theme: ThemeName;
  onCycleTheme: () => void;
  onOpenCommandPalette: () => void;
  onOpenNetBoxImport: () => void;
  onRequestImportProject: () => void;
  onExportV3: () => void;
  onExportLegacyV1: () => void;
  initialSidebarTab?: SidebarTab;
  renderMode?: '2d' | 'topology' | 'floor' | '3d';
  onChangeRenderMode?: (mode: '2d' | 'topology' | 'floor' | '3d') => void;
  persistenceStatus?: PersistenceStatus;
}

type RightRailTab = 'inspector' | 'schedule';

export const DesktopStudioShell: React.FC<DesktopStudioShellProps> = ({
  tier,
  theme,
  onCycleTheme,
  onOpenCommandPalette,
  onOpenNetBoxImport,
  onRequestImportProject,
  onExportV3,
  onExportLegacyV1,
  initialSidebarTab = 'catalog',
  renderMode,
  onChangeRenderMode,
  persistenceStatus = 'opening',
}) => {
  const { t } = useI18n();
  const library=usePanelDock('Library');
  const [mode, setMode] = useState<StudioMode>('layout');
  const [metrics, setMetrics] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(initialSidebarTab);
  const [rightRailTab, setRightRailTab] = useState<RightRailTab>('inspector');
  const [isLeftDrawerOpen, setIsLeftDrawerOpen] = useState<boolean>(false);
  const [isRightDrawerOpen, setIsRightDrawerOpen] = useState<boolean>(false);
  const [internalRenderMode, setInternalRenderMode] = useState<'2d' | 'topology' | 'floor' | '3d'>('2d');

  const activeTab=useTabs(s=>s.active);
  const [inspectorHost,setHost]=useState<HTMLDivElement|null>(null);
  const activeRenderMode = renderMode ?? internalRenderMode;
  const plan=activeRenderMode==='topology'||activeRenderMode==='floor';
  const panel=usePanelDock('Inspector',rightRailTab==='schedule'?364:plan||mode==='analysis'?344:288);
  const handleRenderModeChange = onChangeRenderMode ?? setInternalRenderMode;

  // Close open drawers on breakpoint changes.
  useEffect(() => {
    setIsLeftDrawerOpen(false);
    setIsRightDrawerOpen(false);
  }, [tier]);

  // Close drawers on Escape if open
  useEffect(() => {
    if (!isLeftDrawerOpen && !isRightDrawerOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsLeftDrawerOpen(false);
        setIsRightDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tier, isLeftDrawerOpen, isRightDrawerOpen]);

  const handleToggleLeftDrawer = () => {
    setIsLeftDrawerOpen((prev) => {
      const next = !prev;
      if (next) setIsRightDrawerOpen(false);
      return next;
    });
  };

  const handleToggleRightDrawer = () => {
    setIsRightDrawerOpen((prev) => {
      const next = !prev;
      if (next) setIsLeftDrawerOpen(false);
      return next;
    });
  };

  const chooseMode = (next: StudioMode) => {
    setMode(next);
    setIsLeftDrawerOpen(false);
    setRightRailTab('inspector');
    if (next === 'analysis' && tier === 'tablet') setIsRightDrawerOpen(true);
  };

  return (
    <div
      data-testid="desktop-studio-shell"
      data-viewport-tier={tier}
      className="flex flex-col h-screen w-full max-w-full overflow-x-hidden overflow-y-hidden font-sans"
      style={{
        backgroundColor: 'var(--bg-primary)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Top Application Header */}
      <Header
        theme={theme}
        onCycleTheme={onCycleTheme}
        onOpenCommandPalette={onOpenCommandPalette}
        onOpenNetBoxImport={onOpenNetBoxImport}
        onRequestImportProject={onRequestImportProject}
        onExportV3={onExportV3}
        onExportLegacyV1={onExportLegacyV1}
      />

      <ProjectTabs/>
      {/* Main Studio Body */}
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden relative">
        {tier === 'desktop' && <>
          <nav className="tool-rail" aria-label={t('Stüdyo araçları', 'Studio tools')} data-testid="studio-sidebar">
            <NewProject/>
            <button title={t('Donanım kütüphanesi', 'Hardware library')} aria-label={t('Donanım kütüphanesi', 'Hardware library')} data-testid="sidebar-tab-catalog"
              aria-expanded={isLeftDrawerOpen} onClick={() => { setSidebarTab('catalog'); handleToggleLeftDrawer(); }}>
              <CircuitBoard />
            </button>
            <button title={t('Ara (Ctrl+K)', 'Search (Ctrl+K)')} aria-label={t('Ara', 'Search')} onClick={onOpenCommandPalette}><Search /></button>
            <button title={t('Özel cihaz', 'Custom device')} aria-label={t('Özel cihaz', 'Custom device')} onClick={() => { setSidebarTab('wizard'); setIsLeftDrawerOpen(true); }}><PackagePlus /></button>
            <button title="NetBox YAML" aria-label="NetBox YAML" onClick={onOpenNetBoxImport}><FileInput /></button>
            <hr />
            {(['schedule', 'inspector'] as const).map(tab =>
              <button key={tab} title={tab === 'schedule' ? t('Kablo çizelgesi', 'Cable schedule') : t('Denetçi', 'Inspector')} aria-label={tab === 'schedule' ? t('Kablo çizelgesi', 'Cable schedule') : t('Denetçi', 'Inspector')}
                data-testid={'sidebar-tab-' + tab} aria-pressed={rightRailTab === tab}
                onClick={() => { setIsLeftDrawerOpen(false); setRightRailTab(tab); }}>
                {tab === 'schedule' ? <Cable /> : <SlidersHorizontal />}
              </button>)}
            {activeRenderMode === '2d' && <button className="mt-auto" title={t('Performans metrikleri', 'Performance metrics')} aria-label={t('Performans metrikleri', 'Performance metrics')}
              aria-pressed={metrics} onClick={() => setMetrics(!metrics)}><Activity /></button>}
          </nav>
          {isLeftDrawerOpen && <div className="hardware-drawer" style={{width:library.width,left:library.left?52:"auto",right:library.left?"auto":0}}>
            {library.handle}
            <div className="panel-title">{t('Donanım kütüphanesi', 'Hardware library')}{library.move}<button aria-label={t('Kütüphaneyi kapat', 'Close library')} onClick={() => setIsLeftDrawerOpen(false)}><X size={16}/></button></div>
            <Sidebar catalogOnly activeTab={sidebarTab} onSelectTab={setSidebarTab} className="flex-1 dock-catalog" />
          </div>}
        </>}

        {/* Center Canvas Viewport & Toolbar */}
        <div
          className="flex-1 flex flex-col min-w-0 min-h-0 relative overflow-hidden"
          style={{ backgroundColor: 'var(--bg-inset)',order:panel.left?1:0 }}
        >
          <Toolbar mode={mode} onMode={chooseMode}
            viewportTier={tier}
            isLeftDrawerOpen={isLeftDrawerOpen}
            isRightDrawerOpen={isRightDrawerOpen}
            onToggleLeftDrawer={handleToggleLeftDrawer}
            onToggleRightDrawer={handleToggleRightDrawer}
            renderMode={activeRenderMode}
            onChangeRenderMode={v=>{setRightRailTab('inspector');setIsLeftDrawerOpen(false);handleRenderModeChange(v);}}
          />
          {plan?<Suspense fallback={<div role="status">{t('Plan yükleniyor…', 'Loading plan…')}</div>}>
            <LazyPlans key={activeTab+activeRenderMode} view={activeRenderMode} host={inspectorHost}
              showPanel={()=>{setRightRailTab('inspector');if(tier==='tablet')setIsRightDrawerOpen(true);}}
              openRack={()=>{setIsRightDrawerOpen(false);setMode('layout');handleRenderModeChange('2d');}}/>
          </Suspense>:activeRenderMode === '3d' ? (
            <Suspense
              fallback={
                <div
                  data-testid="viewer3d-suspense-fallback"
                  className="flex-1 flex items-center justify-center text-xs"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t('3D Görünüm Yükleniyor...', 'Loading 3D View...')}
                </div>
              }
            >
              <LazyViewport3D />
            </Suspense>
          ) : (
            <Suspense fallback={<div className="studio-workplane flex-1" role="status" aria-label={t('2D tuval yükleniyor', 'Loading 2D canvas')} />}>
              <LazyViewport mode={mode} metrics={metrics} />
            </Suspense>
          )}
        </div>

        {/* Desktop Fixed Right Inspector / Schedule Rail */}
        {tier === 'desktop' && (
          <aside
            data-testid="desktop-right-rail" data-dock={panel.left?"left":"right"}
            aria-label={t('Denetçi ve Çizelge Paneli', 'Inspector and Schedule Rail')}
            className="w-64 xl:w-72 shrink-0 border-l flex flex-col min-h-0 overflow-hidden z-10"
            style={{
              position:'relative',width:panel.width,maxWidth:'38vw',
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
            }}
          >
            {panel.handle}
            <div className="panel-title">
              {rightRailTab === 'schedule' ? t('Kablo çizelgesi', 'Cable schedule') : plan?activeRenderMode==='floor'?t('Oda ve kabin', 'Room & rack'):t('Ağ', 'Network'):mode === 'analysis' && activeRenderMode === '2d' ? t('Analiz', 'Analysis') : t('Özellikler', 'Properties')}
              <div className="studio-segment">
                {panel.move}
                <button title={t('Özellikler', 'Properties')} aria-label={t('Özellikler', 'Properties')} aria-pressed={rightRailTab === 'inspector'} onClick={() => setRightRailTab('inspector')}><SlidersHorizontal size={15}/></button>
                <button title={t('Kablo çizelgesi', 'Cable schedule')} aria-label={t('Kablo çizelgesi', 'Cable schedule')} aria-pressed={rightRailTab === 'schedule'} onClick={() => setRightRailTab('schedule')}><Cable size={15}/></button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              {rightRailTab === 'inspector' ? plan?<div ref={setHost} className="plan-panel"/>:<ContextualInspector canConnect={activeRenderMode==='2d' && mode!=='analysis'} analysis={mode === 'analysis' && activeRenderMode === '2d'} /> : <VirtualizedCableSchedule canConnect={activeRenderMode==='2d' && mode!=='analysis' && !plan} />}
            </div>
          </aside>
        )}

        {/* Tablet Slide-Over Backdrop */}
        {tier === 'tablet' && (isLeftDrawerOpen || isRightDrawerOpen) && (
          <div
            data-testid="tablet-drawer-backdrop"
            onClick={() => {
              setIsLeftDrawerOpen(false);
              setIsRightDrawerOpen(false);
            }}
            className="fixed inset-0 z-30"
            style={{ backgroundColor: 'var(--modal-backdrop)' }}
          />
        )}

        {/* Tablet Slide-Over Left Catalog Drawer */}
        {tier === 'tablet' && isLeftDrawerOpen && (
          <div
            data-testid="tablet-left-drawer"
            role="dialog"
            aria-label={t('Katalog Çekmecesi', 'Catalog Drawer')}
            className="fixed inset-y-0 left-0 z-40 w-80 max-w-[85vw] flex flex-col border-r shadow-2xl overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div
              className="flex items-center justify-between px-3 py-2 border-b shrink-0"
              style={{
                borderColor: 'var(--border-color)',
                backgroundColor: 'var(--bg-primary)',
              }}
            >
              <span className="text-xs font-semibold">{t('Donanım ve Çizelge', 'Hardware & Schedule')}</span>
              <button
                type="button"
                onClick={() => setIsLeftDrawerOpen(false)}
                aria-label={t('Sol çekmeceyi kapat', 'Close left drawer')}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <Sidebar activeTab={sidebarTab} onSelectTab={setSidebarTab} className="w-full border-r-0" />
            </div>
          </div>
        )}

        {/* Tablet Slide-Over Right Inspector Drawer */}
        {tier === 'tablet' && isRightDrawerOpen && (
          <div
            data-testid="tablet-right-drawer"
            role="dialog"
            aria-label={t('Denetçi Çekmecesi', 'Inspector Drawer')}
            className="fixed inset-y-0 right-0 z-40 w-80 max-w-[85vw] flex flex-col border-l shadow-2xl overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div
              className="flex items-center justify-between px-3 py-2 border-b shrink-0"
              style={{
                borderColor: 'var(--border-color)',
                backgroundColor: 'var(--bg-primary)',
              }}
            >
              <span className="text-xs font-semibold">{t('Bağlamsal Denetçi', 'Contextual Inspector')}</span>
              <button
                type="button"
                onClick={() => setIsRightDrawerOpen(false)}
                aria-label={t('Sağ çekmeceyi kapat', 'Close right drawer')}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              {plan?<div ref={setHost} className="plan-panel"/>:<ContextualInspector canConnect={activeRenderMode==='2d' && mode!=='analysis'} analysis={mode === 'analysis' && activeRenderMode === '2d'} />}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Status Bar */}
      <StatusBar persistenceStatus={persistenceStatus} />
    </div>
  );
};
