import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { DesktopStudioShell } from './shells/DesktopStudioShell';
import { FieldMobileShell } from './shells/FieldMobileShell';
import { CommandPalette } from './components/CommandPalette';
import { NetBoxImportModal } from './components/NetBoxImportModal';
import {useApplyDensity} from './hooks/useDensity';
import { useTheme } from './hooks/useTheme';
import { tx, useI18n } from './i18n';
import { useViewportTier } from './hooks/useViewportTier';
import { setupKeyboardShortcuts } from '../core/state/historyStore';
import { useProjectPersistence } from './hooks/useProjectPersistence';
import { useProjectStore } from '../core/state/projectStore';
import {openProjectTab,useTabs} from './components/ProjectTabs';
import {
  exportProjectToJson,
  exportProjectToLegacyV1Json,
  importProjectFromJson,
} from '../core/persistence/export-import';

const LazyViewport = lazy(async () => {
  const mod = await import('./components/Viewport');
  return { default: mod.Viewport };
});

function triggerDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export const App: React.FC = () => {
  useApplyDensity();
  const { theme, cycleTheme } = useTheme();
  const { t } = useI18n();
  const tier = useViewportTier();
  const tabKey=useTabs(s=>s.active);
  const persistenceStatus = useProjectPersistence();

  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isNetBoxModalOpen, setIsNetBoxModalOpen] = useState(false);
  const [renderMode, setRenderMode] = useState<'2d' | 'topology' | 'floor' | '3d'>('2d');
  const [appNotice, setAppNotice] = useState<{ kind: 'error' | 'info'; message: string } | null>(
    null
  );

  const fileInputRef = useRef<HTMLInputElement>(null);

  const showNotice = useCallback((kind: 'error' | 'info', message: string) => {
    setAppNotice({ kind, message });
    setTimeout(() => {
      setAppNotice((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  }, []);

  // 1. Undo/Redo keyboard shortcuts (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z)
  useEffect(() => {
    const cleanup = setupKeyboardShortcuts();
    return cleanup;
  }, []);

  // 2. Global Command Palette shortcut (Ctrl+K / Cmd+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleRequestImportProject = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const importProjectFile = useCallback(
    async (file: File) => {
      try {
        const content =
          typeof file.text === 'function'
            ? await file.text()
            : await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () =>
                  resolve(typeof reader.result === 'string' ? reader.result : '');
                reader.onerror = () => reject(new Error('Failed to read selected file'));
                reader.readAsText(file);
              });

        const res = await importProjectFromJson(content);
        if (res.success && res.project) {
          openProjectTab(res.project);
          showNotice('info', `${tx('İçe aktarıldı', 'Imported')}: ${res.project.name}`);
        } else {
          const msg =
            res.errors?.map((err) => `${err.path}: ${err.message}`).join('; ') ||
            tx('Bilinmeyen içe aktarma hatası', 'Unknown import error');
          showNotice('error', `${tx('İçe aktarma reddedildi', 'Import rejected')}: ${msg}`);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        showNotice('error', `${tx('İçe aktarma başarısız', 'Import failed')}: ${msg}`);
      }
    },
    [showNotice]
  );

  const handleImportFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void importProjectFile(file);
  };

  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      const file = event.dataTransfer?.files[0];
      if (!file) return;
      event.preventDefault();
      if (file.name.toLowerCase().endsWith('.json')) void importProjectFile(file);
      else showNotice('error', tx('Bir Rack Studio JSON projesi seçin.', 'Select a Rack Studio JSON project.'));
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [importProjectFile, showNotice]);

  const handleExportV3 = useCallback(async () => {
    try {
      const currentProject = useProjectStore.getState().project;
      const json = await exportProjectToJson(currentProject);
      const slug = currentProject.name.toLowerCase().replace(/\s+/g, '-');
      triggerDownload(`${slug}-v3-${Date.now()}.json`, json);
      showNotice('info', tx('V3 JSON dışa aktarıldı', 'Exported V3 JSON'));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice('error', `${tx('V3 dışa aktarma başarısız', 'Export V3 failed')}: ${msg}`);
    }
  }, [showNotice]);

  const handleExportLegacyV1 = useCallback(() => {
    try {
      const currentProject = useProjectStore.getState().project;
      const json = exportProjectToLegacyV1Json(currentProject);
      const slug = currentProject.name.toLowerCase().replace(/\s+/g, '-');
      triggerDownload(`${slug}-legacy-v1-${Date.now()}.json`, json);
      showNotice('info', tx('Eski V1 JSON dışa aktarıldı', 'Exported Legacy V1 JSON'));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice('error', `${tx('V1 dışa aktarma başarısız', 'Export Legacy V1 failed')}: ${msg}`);
    }
  }, [showNotice]);

  const renderMobilePreview = useCallback(() => {
    return (
      <div className="w-full h-full min-h-[360px] flex flex-col">
        <Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center text-xs text-gray-400">
              {t('Önizleme yükleniyor...', 'Loading preview...')}
            </div>
          }
        >
          <LazyViewport readOnly />
        </Suspense>
      </div>
    );
  }, []);

  return (
    <>
      {tier === 'mobile' ? (
        <FieldMobileShell key={tabKey}
          onImportProject={handleRequestImportProject}
          onExportProject={handleExportV3}
          onCycleTheme={cycleTheme}
          renderPreview={renderMobilePreview}
        />
      ) : (
        <DesktopStudioShell
          tier={tier}
          theme={theme}
          onCycleTheme={cycleTheme}
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
          onOpenNetBoxImport={() => setIsNetBoxModalOpen(true)}
          onRequestImportProject={handleRequestImportProject}
          onExportV3={handleExportV3}
          onExportLegacyV1={handleExportLegacyV1}
          renderMode={renderMode}
          onChangeRenderMode={setRenderMode}
          persistenceStatus={persistenceStatus}
        />
      )}

      {/* Shared Hidden File Input for Project JSON Import (V1 & V3) */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleImportFileChange}
        data-testid="shared-project-import-input"
        aria-label={t('Proje JSON Dosyasını İçe Aktar', 'Import Project JSON File')}
        className="hidden"
      />

      {/* Global Command Palette (Ctrl+K / Cmd+K) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        onOpenNetBoxImport={() => setIsNetBoxModalOpen(true)}
        renderMode={renderMode}
        onShowPlan={setRenderMode}
        onToggleRenderMode={() => setRenderMode((prev) => (prev === '2d' ? '3d' : '2d'))}
      />

      {/* Global NetBox Device-Type YAML Import Modal */}
      <NetBoxImportModal
        isOpen={isNetBoxModalOpen}
        onClose={() => setIsNetBoxModalOpen(false)}
        onImported={(deviceId) => {
          showNotice('info', `${tx('NetBox cihazı içe aktarıldı', 'Imported NetBox device')}: ${deviceId}`);
        }}
      />

      {/* Non-blocking App-level Notice Toast */}
      {appNotice && (
        <div
          role={appNotice.kind === 'error' ? 'alert' : 'status'}
          data-testid="app-notice-toast"
          className="fixed bottom-24 pointer-events-none left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-lg border shadow-xl text-xs font-medium max-w-[90vw] truncate"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor:
              appNotice.kind === 'error' ? 'var(--status-danger)' : 'var(--status-ok)',
            color:
              appNotice.kind === 'error' ? 'var(--status-danger)' : 'var(--status-ok)',
          }}
        >
          {appNotice.message}
        </div>
      )}
    </>
  );
};
