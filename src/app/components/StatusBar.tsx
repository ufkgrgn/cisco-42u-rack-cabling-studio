import React from 'react';
import { AlertCircle, CheckCircle2, Clock, History } from 'lucide-react';
import type { PersistenceStatus } from '../hooks/useProjectPersistence';
import { useProjectStore } from '../../core/state/projectStore';
import { calculateRackPowerBudget } from '../../core/domain/powerBudget';
import { getCatalogItem } from '../../core/catalog/catalogRegistry';
import { useHistoryStore } from '../../core/state/historyStore';
import { useI18n } from '../i18n';

const saveLabelsByLocale = {
  tr: {
    opening: 'Yerel çalışma alanı açılıyor',
    saving: 'Değişiklikler yerel kaydediliyor',
    saved: 'Bu cihazda kaydedildi',
    unavailable: 'Yerel depolama kullanılamıyor',
  },
  en: {
    opening: 'Opening local workspace',
    saving: 'Saving changes locally',
    saved: 'Saved on this device',
    unavailable: 'Local storage unavailable',
  },
};

export const StatusBar: React.FC<{ persistenceStatus: PersistenceStatus }> = ({ persistenceStatus }) => {
  const { locale, t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const rack = project.racks.find(r => r.id === project.activeRackId);
  const power = React.useMemo(() => rack && calculateRackPowerBudget(rack, id => getCatalogItem(id) ?? project.customCatalog[id]), [rack, project.customCatalog]);
  const lastAction = useHistoryStore(s => s.lastAction);
  const actionName = useHistoryStore(s => s.undoStack.at(-1)?.name);

  const totalDevices = project.racks.reduce((acc, r) => acc + r.devices.length, 0);
  const SaveIcon = persistenceStatus === 'saved' ? CheckCircle2 : persistenceStatus === 'unavailable' ? AlertCircle : Clock;

  return (
    <footer
      className="h-8 border-t flex items-center justify-between px-3 lg:px-4 text-xs select-none z-20 shrink-0 max-w-full overflow-x-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-muted)',
      }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div
          className="flex items-center gap-1.5 font-medium truncate"
          style={{ color: persistenceStatus === 'saved' ? 'var(--status-ok)' : persistenceStatus === 'unavailable' ? 'var(--status-warn)' : 'var(--text-muted)' }}
        >
          <SaveIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate" aria-live="polite">{saveLabelsByLocale[locale][persistenceStatus]}</span>
        </div>

        {lastAction && (
          <div
            title={lastAction}
            className="hidden lg:flex items-center gap-2 border-l pl-3 truncate"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
          >
            <History className="w-3 h-3 shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="truncate">
              {actionName ?? lastAction}
            </span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 lg:gap-4 tabular-nums shrink-0">
        <span>
          {t('Kabinler:', 'Racks:')} <b style={{ color: 'var(--text-primary)' }}>{project.racks.length}</b>
        </span>
        <span className="hidden sm:inline">
          {t('Takılı Cihazlar:', 'Mounted Devices:')} <b style={{ color: 'var(--text-primary)' }}>{totalDevices}</b>
        </span>
        <span>
          {t('Kablolar:', 'Cables:')} <b style={{ color: 'var(--text-primary)' }}>{project.cables.length}</b>
        </span>
        <span className="hidden md:inline" style={{ color: 'var(--accent)' }}>
          {t('Aktif kabin', 'Active rack')} · {power?.totalWatts ?? 0} W
        </span>
      </div>
    </footer>
  );
};
