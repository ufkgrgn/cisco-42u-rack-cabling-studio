import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Header } from '../components/Header';
import { Toolbar } from '../components/Toolbar';
import { Sidebar, type SidebarTab } from '../components/Sidebar';
import { Viewport } from '../components/Viewport';
import { StatusBar } from '../components/StatusBar';
import { ContextualInspector } from '../components/inspector/ContextualInspector';
import { VirtualizedCableSchedule } from '../components/schedule/VirtualizedCableSchedule';
import type { ThemeName } from '../hooks/useTheme';
import type { ViewportTier } from '../hooks/useViewportTier';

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
}) => {
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(initialSidebarTab);
  const [rightRailTab, setRightRailTab] = useState<RightRailTab>('inspector');
  const [isLeftDrawerOpen, setIsLeftDrawerOpen] = useState<boolean>(false);
  const [isRightDrawerOpen, setIsRightDrawerOpen] = useState<boolean>(false);

  // Reset slide-over drawers when switching back to desktop tier
  useEffect(() => {
    if (tier === 'desktop') {
      setIsLeftDrawerOpen(false);
      setIsRightDrawerOpen(false);
    }
  }, [tier]);

  // Close tablet drawers on Escape if open
  useEffect(() => {
    if (tier !== 'tablet' || (!isLeftDrawerOpen && !isRightDrawerOpen)) return;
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

  // Avoid mounting duplicate ContextualInspector or VirtualizedCableSchedule instances when Sidebar displays them
  const showDesktopInspector = sidebarTab !== 'inspector';
  const effectiveRightTab: RightRailTab =
    rightRailTab === 'inspector' && !showDesktopInspector ? 'schedule' : rightRailTab;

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

      {/* Main Studio Body */}
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden relative">
        {/* Desktop Fixed Left Sidebar */}
        {tier === 'desktop' && (
          <Sidebar activeTab={sidebarTab} onSelectTab={setSidebarTab} />
        )}

        {/* Center Canvas Viewport & Toolbar */}
        <div
          className="flex-1 flex flex-col min-w-0 min-h-0 relative overflow-hidden"
          style={{ backgroundColor: 'var(--bg-inset)' }}
        >
          <Toolbar
            viewportTier={tier}
            isLeftDrawerOpen={isLeftDrawerOpen}
            isRightDrawerOpen={isRightDrawerOpen}
            onToggleLeftDrawer={handleToggleLeftDrawer}
            onToggleRightDrawer={handleToggleRightDrawer}
          />
          <Viewport />
        </div>

        {/* Desktop Fixed Right Inspector / Schedule Rail */}
        {tier === 'desktop' && (
          <aside
            data-testid="desktop-right-rail"
            aria-label="Inspector and Schedule Rail"
            className="w-80 shrink-0 border-l flex flex-col min-h-0 overflow-hidden z-10"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div
              className="flex border-b shrink-0"
              style={{
                borderColor: 'var(--border-color)',
                backgroundColor: 'var(--bg-primary)',
              }}
            >
              <button
                type="button"
                onClick={() => {
                  if (sidebarTab === 'inspector') setSidebarTab('catalog');
                  setRightRailTab('inspector');
                }}
                className="flex-1 py-2 text-xs font-medium border-b-2 transition cursor-pointer"
                style={{
                  borderColor:
                    effectiveRightTab === 'inspector' ? 'var(--accent)' : 'transparent',
                  color:
                    effectiveRightTab === 'inspector'
                      ? 'var(--accent)'
                      : 'var(--text-muted)',
                  backgroundColor:
                    effectiveRightTab === 'inspector'
                      ? 'var(--bg-surface)'
                      : 'transparent',
                }}
              >
                Inspector
              </button>
              <button
                type="button"
                onClick={() => {
                  if (sidebarTab === 'schedule') setSidebarTab('catalog');
                  setRightRailTab('schedule');
                }}
                className="flex-1 py-2 text-xs font-medium border-b-2 transition cursor-pointer"
                style={{
                  borderColor:
                    effectiveRightTab === 'schedule' ? 'var(--accent)' : 'transparent',
                  color:
                    effectiveRightTab === 'schedule'
                      ? 'var(--accent)'
                      : 'var(--text-muted)',
                  backgroundColor:
                    effectiveRightTab === 'schedule'
                      ? 'var(--bg-surface)'
                      : 'transparent',
                }}
              >
                Schedule
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-hidden">
              {effectiveRightTab === 'inspector' && showDesktopInspector ? (
                <ContextualInspector />
              ) : sidebarTab !== 'schedule' ? (
                <VirtualizedCableSchedule />
              ) : (
                <div className="p-4 text-xs" style={{ color: 'var(--text-muted)' }}>
                  Cable schedule is active in the left sidebar.
                </div>
              )}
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
            aria-label="Catalog Drawer"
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
              <span className="text-xs font-semibold">Hardware &amp; Schedule</span>
              <button
                type="button"
                onClick={() => setIsLeftDrawerOpen(false)}
                aria-label="Close left drawer"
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
            aria-label="Inspector Drawer"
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
              <span className="text-xs font-semibold">Contextual Inspector</span>
              <button
                type="button"
                onClick={() => setIsRightDrawerOpen(false)}
                aria-label="Close right drawer"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              <ContextualInspector />
            </div>
          </div>
        )}
      </div>

      {/* Bottom Status Bar */}
      <StatusBar />
    </div>
  );
};
