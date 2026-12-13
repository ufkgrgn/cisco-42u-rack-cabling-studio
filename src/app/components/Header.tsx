import React, { useState } from 'react';
import {
  Search,
  Download,
  FileCode2,
  FileJson,
  Languages,
  Palette,
  RotateCcw,
  RotateCw,
  Server,
  Trash2,
  Upload,
} from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { useHistoryStore } from '../../core/state/historyStore';
import { useSelectionStore } from '../../core/state/selectionStore';
import {
  exportProjectToJson,
  exportProjectToLegacyV1Json,
  importProjectFromJson,
} from '../../core/persistence/export-import';
import { useTheme, type ThemeName } from '../hooks/useTheme';
import { tx, useI18n } from '../i18n';

export interface HeaderProps {
  theme?: ThemeName;
  onCycleTheme?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenNetBoxImport?: () => void;
  onRequestImportProject?: () => void;
  onExportV3?: () => void;
  onExportLegacyV1?: () => void;
}

const THEME_LABELS_BY_LOCALE: Record<'tr' | 'en', Record<ThemeName, string>> = {
  tr: {
    dark: 'Koyu',
    light: 'Açık',
    blueprint: 'Mavi Baskı',
    'high-contrast': 'Yüksek Kontrast',
  },
  en: {
    dark: 'Graphite',
    light: 'Light',
    blueprint: 'Blueprint',
    'high-contrast': 'Contrast',
  },
};

function downloadJsonFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const Header: React.FC<HeaderProps> = ({
  theme: propTheme,
  onCycleTheme,
  onOpenCommandPalette,
  onOpenNetBoxImport,
  onRequestImportProject,
  onExportV3,
  onExportLegacyV1,
}) => {
  const { project, setProject, reset } = useProjectStore();
  const { undo, redo, canUndo, canRedo, clearHistory } = useHistoryStore();
  const { theme: hookTheme, cycleTheme: hookCycleTheme } = useTheme();
  const { locale, toggleLocale, t } = useI18n();
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'info'; message: string } | null>(null);

  const activeTheme = propTheme ?? hookTheme;
  const handleCycleTheme = onCycleTheme ?? hookCycleTheme;
  const themeLabels = THEME_LABELS_BY_LOCALE[locale];

  const showFeedback = (kind: 'error' | 'info', message: string) => {
    setFeedback({ kind, message });
    setTimeout(() => {
      setFeedback((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  };

  const handleExportV3 = async () => {
    if (onExportV3) {
      onExportV3();
      return;
    }
    try {
      const json = await exportProjectToJson(project);
      const slug = project.name.toLowerCase().replace(/\s+/g, '-');
      downloadJsonFile(`${slug}-v3-${Date.now()}.json`, json);
      showFeedback('info', tx('V3 JSON dışa aktarıldı', 'Exported V3 JSON'));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showFeedback('error', `${tx('V3 dışa aktarma başarısız', 'Export V3 failed')}: ${msg}`);
    }
  };

  const handleExportV1 = () => {
    if (onExportLegacyV1) {
      onExportLegacyV1();
      return;
    }
    try {
      const json = exportProjectToLegacyV1Json(project);
      const slug = project.name.toLowerCase().replace(/\s+/g, '-');
      downloadJsonFile(`${slug}-legacy-v1-${Date.now()}.json`, json);
      showFeedback('info', tx('Eski V1 JSON dışa aktarıldı', 'Exported Legacy V1 JSON'));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showFeedback('error', `${tx('V1 dışa aktarma başarısız', 'Export V1 failed')}: ${msg}`);
    }
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      const res = await importProjectFromJson(content);
      if (res.success && res.project) {
        setProject(res.project);
        useSelectionStore.getState().setActiveRack(res.project.activeRackId);
        useSelectionStore.getState().clearSelection();
        clearHistory();
        showFeedback('info', `${tx('İçe aktarıldı', 'Imported')}: ${res.project.name}`);
      } else {
        const msg =
          res.errors?.map((err) => `${err.path}: ${err.message}`).join('; ') ||
          tx('Bilinmeyen içe aktarma hatası', 'Unknown import error');
        showFeedback('error', `${tx('İçe aktarma reddedildi', 'Import rejected')}: ${msg}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const buttonStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-elevated)',
    borderColor: 'var(--border-color)',
    color: 'var(--text-primary)',
  };

  return (
    <header
      className="studio-header min-h-14 border-b flex items-center justify-between gap-2 px-3 lg:px-4 py-1.5 z-20 select-none shrink-0 max-w-full overflow-x-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Brand & Project Title */}
      <div className="flex items-center gap-2.5 min-w-0 shrink">
        <div
          className="flex items-center justify-center w-8 h-8 rounded shrink-0"
          style={{
            backgroundColor: 'var(--accent)',
            color: 'var(--text-on-accent)',
          }}
        >
          <Server className="w-5 h-5" />
        </div>
        <div className="brand-title min-w-0">
          <h1 className="text-base font-semibold truncate">Rack Studio</h1>
          <p className="text-[13px] truncate" style={{ color: 'var(--text-muted)' }}>
            {project.name}
          </p>
        </div>
      </div>

      {/* Inline Feedback Toast */}
      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className="hidden md:flex items-center px-2.5 py-1 rounded border text-[11px] font-medium truncate max-w-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor:
              feedback.kind === 'error' ? 'var(--status-danger)' : 'var(--status-ok)',
            color:
              feedback.kind === 'error' ? 'var(--status-danger)' : 'var(--status-ok)',
          }}
        >
          {feedback.message}
        </div>
      )}

      {/* Action Controls */}
      <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
        {/* Undo / Redo */}
        <div
          className="flex items-center gap-0.5 border-r pr-2 mr-0.5"
          style={{ borderColor: 'var(--border-color)' }}
        >
          <button
            type="button"
            onClick={() => undo()}
            disabled={!canUndo}
            title={t('Geri Al (Ctrl+Z)', 'Undo (Ctrl+Z)')}
            aria-label={t('Geri Al', 'Undo')}
            className="p-1.5 rounded disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer hover:opacity-80"
            style={{ color: 'var(--text-primary)' }}
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => redo()}
            disabled={!canRedo}
            title={t('Yinele (Ctrl+Y)', 'Redo (Ctrl+Y)')}
            aria-label={t('Yinele', 'Redo')}
            className="p-1.5 rounded disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer hover:opacity-80"
            style={{ color: 'var(--text-primary)' }}
          >
            <RotateCw className="w-4 h-4" />
          </button>
        </div>

        {/* Command Palette Trigger */}
        <button
          type="button"
          data-testid="header-command-palette-btn"
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+k Meta+k"
          onClick={onOpenCommandPalette}
          title={t('Komut Paleti (Ctrl+K)', 'Command Palette (Ctrl+K)')}
          aria-label={t('Komut Paletini Aç', 'Open Command Palette')}
          className="command-trigger"
          style={buttonStyle}
        >
          <Search className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          <span className="hidden lg:inline">{t('Ara', 'Search')}</span>
          <kbd className="studio-key" aria-hidden="true">Ctrl+K</kbd>
        </button>

        {/* Theme Cycle Button */}
        <button
          type="button"
          data-testid="header-theme-btn"
          onClick={handleCycleTheme}
          title={t(
            `Tema: ${themeLabels[activeTheme]} (değiştirmek için tıklayın)`,
            `Theme: ${themeLabels[activeTheme]} (click to cycle)`
          )}
          aria-label={t(
            `Temayı değiştir (mevcut: ${activeTheme})`,
            `Cycle theme (current: ${activeTheme})`
          )}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded border text-xs transition cursor-pointer hover:opacity-90"
          style={buttonStyle}
        >
          <Palette className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          <span className="hidden md:inline">{themeLabels[activeTheme]}</span>
        </button>

        {/* TR / EN Language Switcher */}
        <button
          type="button"
          data-testid="header-locale-btn"
          onClick={toggleLocale}
          title={t('Dili değiştir: English (EN)', 'Switch language: Türkçe (TR)')}
          aria-label={t(
            `Dil değiştir (mevcut: ${locale.toUpperCase()})`,
            `Switch language (current: ${locale.toUpperCase()})`
          )}
          className="flex items-center gap-1 px-2 py-1.5 rounded border text-xs font-medium transition cursor-pointer hover:opacity-90"
          style={buttonStyle}
        >
          <Languages className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          <span>{locale.toUpperCase()}</span>
        </button>

        {/* NetBox YAML Import */}
        <button
          type="button"
          data-testid="header-netbox-import-btn"
          onClick={onOpenNetBoxImport}
          title={t('NetBox Device-Type YAML İçe Aktar', 'Import NetBox Device-Type YAML')}
          aria-label={t('NetBox YAML İçe Aktar', 'NetBox YAML Import')}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded border text-xs transition cursor-pointer hover:opacity-90"
          style={buttonStyle}
        >
          <FileCode2 className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          <span className="hidden lg:inline">NetBox YAML</span>
        </button>

        {/* Import JSON (V1 / V3) */}
        {onRequestImportProject ? (
          <button
            type="button"
            data-testid="header-import-json-btn"
            onClick={onRequestImportProject}
            title={t('JSON Projesi İçe Aktar (V1 veya V3)', 'Import JSON Project (V1 or V3)')}
            aria-label={t('JSON Projesi İçe Aktar', 'Import JSON Project')}
            className="flex items-center gap-1.5 px-2 py-1.5 rounded border text-xs transition cursor-pointer hover:opacity-90"
            style={buttonStyle}
          >
            <Upload className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            <span className="hidden lg:inline">{t('İçe Aktar', 'Import')}</span>
          </button>
        ) : (
          <label
            data-testid="header-import-json-btn"
            className="flex items-center gap-1.5 px-2 py-1.5 rounded border text-xs cursor-pointer transition hover:opacity-90"
            style={buttonStyle}
            title={t('JSON Projesi İçe Aktar (V1 veya V3)', 'Import JSON Project (V1 or V3)')}
          >
            <Upload className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            <span className="hidden lg:inline">{t('İçe Aktar', 'Import')}</span>
            <input
              type="file"
              accept=".json"
              onChange={handleImportJson}
              aria-label={t('JSON Proje dosyası seç', 'Import JSON Project file')}
              className="hidden"
            />
          </label>
        )}

        {/* Export V3 JSON */}
        <button
          type="button"
          data-testid="header-export-v3-btn"
          onClick={handleExportV3}
          title={t('İmzalı V3 Proje JSON Dışa Aktar', 'Export Signed V3 Project JSON')}
          aria-label={t('V3 JSON Dışa Aktar', 'Export V3 JSON')}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded border text-xs transition cursor-pointer hover:opacity-90"
          style={buttonStyle}
        >
          <Download className="w-3.5 h-3.5" style={{ color: 'var(--status-ok)' }} />
          <span className="hidden xl:inline">{t('Dışa Aktar', 'Export')}</span>
          <span className="xl:hidden">V3</span>
        </button>

        {/* Export Legacy V1 JSON */}
        <button
          type="button"
          data-testid="header-export-v1-btn"
          onClick={handleExportV1}
          title={t('Eski V1 Proje JSON Dışa Aktar', 'Export Legacy V1 Project JSON')}
          aria-label={t('Eski V1 JSON Dışa Aktar', 'Export Legacy V1 JSON')}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded border text-xs transition cursor-pointer hover:opacity-90"
          style={buttonStyle}
        >
          <FileJson className="w-3.5 h-3.5" style={{ color: 'var(--status-warn)' }} />
          <span className="sr-only">{t('V1 Dışa Aktar', 'Export V1')}</span>
          <span className="sr-only">V1</span>
        </button>

        {/* Reset */}
        <button
          type="button"
          data-testid="header-reset-btn"
          onClick={() => {
            if (confirm(t('Çalışma alanı boş varsayılan kabine sıfırlansın mı?', 'Reset workspace to empty default rack?'))) {
              reset();
              clearHistory();
              useSelectionStore.getState().clearSelection();
              useSelectionStore.getState().setActiveRack('rack-1');
            }
          }}
          className="flex items-center gap-1 px-2 py-1.5 rounded border text-xs transition cursor-pointer hover:opacity-90"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-color)',
            color: 'var(--status-danger)',
          }}
          title={t('Çalışma Alanını Sıfırla', 'Reset Workspace')}
          aria-label={t('Çalışma Alanını Sıfırla', 'Reset Workspace')}
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span className="sr-only">{t('Sıfırla', 'Reset')}</span>
        </button>
      </div>
    </header>
  );
};
