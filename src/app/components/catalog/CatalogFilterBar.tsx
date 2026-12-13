import React from 'react';
import { Star, Zap, RotateCcw } from 'lucide-react';
import { useI18n } from '../../i18n';

interface CatalogFilterBarProps {
  activeCategory: string;
  onSelectCategory: (cat: string) => void;
  activeManufacturer: string;
  onSelectManufacturer: (mfr: string) => void;
  activeU: string;
  onSelectU: (u: string) => void;
  poeOnly: boolean;
  onTogglePoe: () => void;
  favoritesOnly: boolean;
  onToggleFavorites: () => void;
  onClearFilters: () => void;
  hasActiveFilters: boolean;
}

const CATEGORIES = [
  { id: 'all', tr: 'Tümü', en: 'All' },
  { id: 'switch', tr: 'Switch', en: 'Switch' },
  { id: 'fiber-switch', tr: 'Fiber switch', en: 'Fiber switch' },
  { id: 'compact', tr: 'Kompakt', en: 'Compact' },
  { id: 'router', tr: 'Router', en: 'Router' },
  { id: 'server', tr: 'Sunucu', en: 'Server' },
  { id: 'patch-panel', tr: 'Patch', en: 'Patch' },
  { id: 'pdu', tr: 'PDU/ATS', en: 'PDU/ATS' },
  { id: 'organizer', tr: 'Düzenleyici', en: 'Organizer' },
  { id: 'accessory', tr: 'Aksesuar', en: 'Accessory' },
  { id: 'custom', tr: 'Özel', en: 'Custom' },
];

const U_PRESETS = ['all', '1', '2', '3', '4', '5+'];

export const CatalogFilterBar: React.FC<CatalogFilterBarProps> = ({
  activeCategory,
  onSelectCategory,
  activeManufacturer,
  onSelectManufacturer,
  activeU,
  onSelectU,
  poeOnly,
  onTogglePoe,
  favoritesOnly,
  onToggleFavorites,
  onClearFilters,
  hasActiveFilters
}) => {
  const { t } = useI18n();
  return (
    <div className="space-y-2 py-1 select-none">
      {/* Category Pills */}
      <div className="flex items-center gap-1 overflow-x-auto pb-1 no-scrollbar text-[11px]">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelectCategory(c.id)}
            className={`px-2 py-0.5 rounded whitespace-nowrap transition ${
              activeCategory === c.id
                ? 'bg-sky-600 text-white font-medium shadow-sm'
                : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[#374151]'
            }`}
          >
            {t(c.tr, c.en)}
          </button>
        ))}
      </div>

      {/* Secondary Row: Manufacturer, U-Height, PoE, Favorites */}
      <div className="flex items-center flex-wrap gap-1 text-[11px] pt-0.5">
        {/* Manufacturer Select */}
        <select
          value={activeManufacturer}
          onChange={(e) => onSelectManufacturer(e.target.value)}
          className="bg-[var(--bg-elevated)] border border-[#374151] rounded px-1.5 py-0.5 text-[var(--text-primary)] focus:outline-none focus:border-sky-500 text-[11px]"
        >
          <option value="all">{t('Marka: Tümü', 'Vendor: All')}</option>
          <option value="cisco">Cisco</option>
          <option value="dell">Dell</option>
          <option value="hpe">HPE</option>
          <option value="estap">Estap</option>
          <option value="generic">{t('Genel', 'Generic')}</option>
          <option value="custom">{t('Özel', 'Custom')}</option>
        </select>

        {/* U Height Select */}
        <div className="flex items-center gap-0.5 bg-[var(--bg-surface)] p-0.5 rounded border border-[#232f45]">
          <span className="text-[11px] text-[var(--text-muted)] px-1">U:</span>
          {U_PRESETS.map((u) => (
            <button
              key={u}
              type="button"
              onClick={() => onSelectU(u)}
              className={`px-1.5 py-0.5 rounded text-[11px] transition ${
                activeU === u
                  ? 'bg-sky-600 text-white font-bold'
                  : 'text-[var(--text-muted)] hover:text-white'
              }`}
            >
              {u === 'all' ? t('Tümü', 'All') : `${u}U`}
            </button>
          ))}
        </div>

        {/* Toggle Toggles: PoE & Star */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onTogglePoe}
            title={t('Sadece PoE Portlu Cihazlar', 'PoE Devices Only')}
            className={`p-1 rounded border transition ${
              poeOnly
                ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                : 'bg-[var(--bg-elevated)] border-gray-700 text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Zap className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={onToggleFavorites}
            title={t('Sadece Yıldızlı Favoriler', 'Starred Favorites Only')}
            className={`p-1 rounded border transition ${
              favoritesOnly
                ? 'bg-yellow-500/20 border-yellow-500 text-yellow-300'
                : 'bg-[var(--bg-elevated)] border-gray-700 text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Star className="w-3 h-3" />
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              title={t('Filtreleri Temizle', 'Clear Filters')}
              className="p-1 rounded bg-rose-950/40 border border-rose-800/60 text-rose-400 hover:bg-rose-900/60 transition"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
