import {useDensity} from '../../hooks/useDensity';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { cableLabel } from '../../../core/domain/cableLabels';
import { endpointTitle, mediaName } from '../PortReadout';
import { Plus, Cable, Search, Trash2, X } from 'lucide-react';
import { stockLength, summarizeStockLengths } from '../../../core/domain/smartPatch';
import { BulkEditCablesCommand, type CableEditEntry } from '../../../core/history/commands/CablingCommands';
import { RemoveCableCommand } from '../../../core/history/commands/RemoveCableCommand';
import { useHistoryStore } from '../../../core/state/historyStore';
import { getProjectIndexes, useProjectStore } from '../../../core/state/projectStore';
import { useSelectionStore } from '../../../core/state/selectionStore';
import type { CableCategory, CableRun } from '../../../core/types';
import { engineBridge } from '../../../engine/bridge/EngineBridge';
import { tx, useI18n } from '../../i18n';

export interface VirtualizedCableScheduleProps {
  canConnect?: boolean;
  onSelectCable?: (cableId: string) => void;
  itemHeight?: number;
  viewportHeight?: number;
}

type CategoryFilter = 'all' | CableCategory;

const CATEGORY_FILTERS: readonly { id: CategoryFilter; tr: string; en: string }[] = [
  { id: 'all', tr: 'Tümü', en: 'All' },
  { id: 'copper', tr: 'Bakır', en: 'Copper' },
  { id: 'fiber', tr: 'Fiber', en: 'Fiber' },
  { id: 'dac', tr: 'DAC', en: 'DAC' },
  { id: 'power', tr: 'Enerji', en: 'Power' },
];

const DEFAULT_ITEM_HEIGHT = 84;
const DEFAULT_VIEWPORT_HEIGHT = 480;
const OVERSCAN_ROWS = 3;

export const VirtualizedCableSchedule: React.FC<VirtualizedCableScheduleProps> = ({
  canConnect,
  onSelectCable,
  itemHeight,
  viewportHeight,
}) => {
  const { t } = useI18n();
  const project = useProjectStore((s) => s.project);
  const selectedType = useSelectionStore((s) => s.selectedType);
  const selectedId = useSelectionStore((s) => s.selectedId);
  const selectEntity = useSelectionStore((s) => s.select);
  const executeCommand = useHistoryStore((s) => s.executeCommand);
  const currentRouteEpoch = useSyncExternalStore(engineBridge.subscribeRoutes, engineBridge.getRouteRevision);

  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');

  const density=useDensity(s=>s.density);
  const safeItemHeight = itemHeight && itemHeight>0 ? itemHeight : density==='compact'?72:density==='relaxed'?96:DEFAULT_ITEM_HEIGHT;
  const effectiveViewportHeight =
    viewportHeight !== undefined && viewportHeight > 0
      ? viewportHeight
      : measuredHeight ?? DEFAULT_VIEWPORT_HEIGHT;

  const indexes = useMemo(() => getProjectIndexes(project), [project]);

  const filteredCables = useMemo<readonly CableRun[]>(() => {
    const query = searchQuery.trim().toLowerCase();
    const cables = project.cables;

    if (!query && categoryFilter === 'all') {
      return cables;
    }

    return cables.filter((cable) => {
      if (categoryFilter !== 'all' && cable.category !== categoryFilter) {
        return false;
      }
      if (!query) return true;

      if (cable.name?.toLowerCase().includes(query) || cableLabel(cable.id).toLowerCase().includes(query)) return true;
      for (const ep of [cable.from,cable.to]) {
        const label = endpointTitle(ep,indexes);
        const device = indexes.deviceById.get(ep.deviceInstanceId);
        if (('U'+device?.startU+' '+label.model+' '+label.port).toLowerCase().includes(query)) return true;
      }
      if (cable.id.toLowerCase().includes(query)) return true;
      if (cable.from.portId.toLowerCase().includes(query)) return true;
      if (cable.to.portId.toLowerCase().includes(query)) return true;
      if (cable.from.deviceInstanceId.toLowerCase().includes(query)) return true;
      if (cable.to.deviceInstanceId.toLowerCase().includes(query)) return true;

      const fromDevice = indexes.deviceById.get(cable.from.deviceInstanceId);
      if (fromDevice?.customLabel && fromDevice.customLabel.toLowerCase().includes(query)) {
        return true;
      }
      const toDevice = indexes.deviceById.get(cable.to.deviceInstanceId);
      if (toDevice?.customLabel && toDevice.customLabel.toLowerCase().includes(query)) {
        return true;
      }

      const fromRack = indexes.rackById.get(cable.from.rackId);
      if (
        cable.from.rackId.toLowerCase().includes(query) ||
        (fromRack?.name && fromRack.name.toLowerCase().includes(query))
      ) {
        return true;
      }
      const toRack = indexes.rackById.get(cable.to.rackId);
      if (
        cable.to.rackId.toLowerCase().includes(query) ||
        (toRack?.name && toRack.name.toLowerCase().includes(query))
      ) {
        return true;
      }

      return false;
    });
  }, [categoryFilter, indexes.deviceById, indexes.rackById, project.cables, searchQuery]);

  const totalCount = filteredCables.length;
  const hasVisibleContainer = totalCount > 0;

  const lengthSummary = useMemo(() => {
    const stockValues: number[] = [];
    const pendingUpdates: CableEditEntry[] = [];
    for (const cable of filteredCables) {
      const routed = engineBridge.routedLength(cable.id);
      const needed = cable.measuredLengthMeters || routed || cable.lengthMeters;
      const suggested = needed ? stockLength(needed) : undefined;
      const effective = cable.purchaseLengthMeters ?? suggested;
      if (effective && effective > 0) stockValues.push(effective);
      if (suggested && cable.purchaseLengthMeters !== suggested) {
        pendingUpdates.push({ cableId: cable.id, changes: { purchaseLengthMeters: suggested } });
      }
    }
    return {
      items: summarizeStockLengths(stockValues),
      pendingUpdates,
    };
  }, [filteredCables, currentRouteEpoch]);

  useEffect(() => {
    if (viewportHeight !== undefined || !hasVisibleContainer) return;
    const el = containerRef.current;
    if (!el) return;

    const updateHeight = () => {
      if (el.clientHeight > 0) {
        setMeasuredHeight(el.clientHeight);
      }
    };

    updateHeight();
    if (typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewportHeight, hasVisibleContainer]);

  const totalHeight = totalCount * safeItemHeight;
  const maxScrollTop = Math.max(0, totalHeight - effectiveViewportHeight);
  const clampedScrollTop = Math.min(scrollTop, maxScrollTop);

  const startIndex = Math.max(0, Math.floor(clampedScrollTop / safeItemHeight) - OVERSCAN_ROWS);
  const endIndex = Math.min(
    totalCount,
    Math.ceil((clampedScrollTop + effectiveViewportHeight) / safeItemHeight) + OVERSCAN_ROWS
  );

  const visibleCables = filteredCables.slice(startIndex, endIndex);
  const offsetY = startIndex * safeItemHeight;

  const resetScroll = () => {
    setScrollTop(0);
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
    }
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    resetScroll();
  };

  const handleCategoryChange = (cat: CategoryFilter) => {
    setCategoryFilter(cat);
    resetScroll();
  };

  const handleRowSelect = (cableId: string) => {
    const cable = useProjectStore.getState().getCableById(cableId);
    if (cable) engineBridge.emit('view:toggle-face',{face:cable.from.face});
    selectEntity('cable', cableId);
    engineBridge.emit('cable:select', { cableId });
    onSelectCable?.(cableId);
  };

  const handleDeleteCable = (e: React.MouseEvent, cableId: string) => {
    e.stopPropagation();
    executeCommand(new RemoveCableCommand(cableId));
  };

  return (
    <div
      data-testid="virtualized-cable-schedule"
      className="flex flex-col h-full bg-[var(--bg-surface,#111827)] text-[var(--text-primary,#f3f4f6)] text-xs select-none"
    >
      {/* Header & Controls */}
      <div className="p-3 space-y-2 border-b border-[var(--border-color,#374151)] shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <Cable className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>{t('Kablolar', 'Cables')}</span>
          </div>
          <span data-testid="cable-schedule-count" className="text-xs font-mono text-[var(--text-muted)]">
            {totalCount} / {project.cables.length}
          </span>
          {canConnect && <button className="wire-action" title={t('Smart Patch ile bağla', 'Connect with Smart Patch')}
            onClick={()=>engineBridge.emit('cabling:smart',{})}><Plus size={14}/>{t('Bağla', 'Connect')}</button>}
        </div>

        {/* Search Input */}
        <div className="rail-search relative">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            aria-label={t('Kablo ara', 'Search cables')}
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder={t('Kablo ID, cihaz, port, kabin ara...', 'Search cable ID, device, port, rack...')}
            className="w-full rounded bg-[var(--bg-inset)] border border-[#2e3d57] pl-8 pr-7 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#38bdf8]"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              aria-label={t('Kablo aramasını temizle', 'Clear cable search')}
              onClick={e=>{e.currentTarget.parentElement?.querySelector('input')?.focus();handleSearchChange('');}}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Category Filter Pills */}
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('Kablo kategori filtresi', 'Cable category filter')}>
          {CATEGORY_FILTERS.map((cat) => (
            <button
              key={cat.id}
              type="button"
              aria-pressed={categoryFilter === cat.id}
              onClick={() => handleCategoryChange(cat.id)}
              className={`px-2 py-0.5 rounded text-xs font-medium border transition cursor-pointer ${
                categoryFilter === cat.id
                  ? 'bg-[var(--accent)]/20 text-[var(--accent)] border-[#38bdf8]/50'
                  : 'bg-[var(--bg-inset)] text-[var(--text-muted)] border-[var(--border-color)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t(cat.tr, cat.en)}
            </button>
          ))}
        </div>

        {lengthSummary.items.length > 0 && (
          <div className="schedule-lengths" data-testid="schedule-stock-lengths">
            <div className="length-chips">
              {lengthSummary.items.slice(0, 4).map((item) => (
                <span key={item.meters}>{item.meters}m × {item.count}</span>
              ))}
            </div>
            {lengthSummary.pendingUpdates.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  executeCommand(new BulkEditCablesCommand(lengthSummary.pendingUpdates, tx('Standart metrajları uygula', 'Apply standard lengths')))
                }
              >
                {t('Standart uygula', 'Apply standard')}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Virtualized List */}
      {totalCount === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[var(--text-muted)]">
          <Cable className="w-6 h-6 mb-2 opacity-40" />
          <p className="text-xs text-[var(--text-muted)]">
            {project.cables.length === 0 ? t('Henüz bağlı kablo yok.', 'No cables connected yet.') : t('Mevcut filtrelere uyan kablo yok.', 'No cables match current filters.')}
          </p>
        </div>
      ) : (
        <div
          ref={containerRef}
          data-testid="cable-schedule-scroll"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          style={viewportHeight !== undefined ? { height: `${viewportHeight}px` } : undefined}
          className="flex-1 overflow-y-auto relative"
        >
          <div style={{ height: `${totalHeight}px`, position: 'relative' }}>
            <div
              role="list"
              style={{
                transform: `translateY(${offsetY}px)`,
                position: 'absolute',
                left: 0,
                right: 0,
                top: 0,
              }}
            >
              {visibleCables.map((cable) => {
                const isSelected = selectedType === 'cable' && selectedId === cable.id;
                const routed = engineBridge.routedLength(cable.id);
                const needed = cable.measuredLengthMeters || routed || cable.lengthMeters;

                const undersized = cable.purchaseLengthMeters != null && needed != null && cable.purchaseLengthMeters + 1e-5 < needed;

                return (
                  <div
                    key={cable.id}
                    role="listitem"
                    tabIndex={0}
                    data-testid="cable-schedule-row"
                    data-cable-id={cable.id}
                    onClick={() => handleRowSelect(cable.id)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        handleRowSelect(cable.id);
                      }
                    }}
                    style={{ height: `${safeItemHeight}px` }}
                    className={`px-3 py-2 border-b border-[#1e293b] flex items-center justify-between gap-2 cursor-pointer transition box-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#38bdf8] ${
                      isSelected
                        ? 'bg-[var(--accent)]/15 border-l-2 border-l-[#38bdf8]'
                        : 'hover:bg-[var(--bg-surface)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/20"
                          style={{ backgroundColor: cable.color }}
                        />
                        <span className="font-mono font-semibold text-[var(--text-primary)] truncate">
                          <span title={cable.id}>{cable.name?.trim() || cableLabel(cable.id)}</span>
                        </span>
                        <span className="text-xs uppercase px-1.5 py-0.2 rounded bg-[var(--bg-inset)] text-[var(--text-muted)] border border-[var(--border-color)] shrink-0">
                          {mediaName(cable.category)}
                        </span>
                        {(cable.purchaseLengthMeters != null || needed != null) && (
                          <span className={`text-xs font-mono shrink-0 ${undersized ? 'text-amber-400' : 'text-[var(--text-muted)]'}`}>
                            {cable.purchaseLengthMeters != null
                              ? `${t('Sipariş', 'Order')} ${cable.purchaseLengthMeters}m`
                              : (routed && !cable.measuredLengthMeters?'≈ ':'')+Number(needed!.toFixed(2))+' m'}
                          </span>
                        )}
                      </div>

                      {[cable.from,cable.to].map((ep,i)=>{
                        const label = endpointTitle(ep,indexes);
                        const device = indexes.deviceById.get(ep.deviceInstanceId);
                        const rack = indexes.rackById.get(ep.rackId)?.name ?? ep.rackId;
                        return <div key={i} className="schedule-end" title={rack+' / '+label.model+' / '+label.port}>
                          <small>{device?'U'+device.startU:i?'B':'A'}</small>
                          <span>{cable.from.rackId!==cable.to.rackId?rack+' / ':''}{label.model}</span>
                          <b>{label.port}</b>
                        </div>;
                      })}
                    </div>

                    <button
                      type="button"
                      aria-label={`${t('Kabloyu kaldır:', 'Remove cable')} ${cable.id}`}
                      title={t('Kabloyu kes', 'Disconnect cable')}
                      onClick={(e) => handleDeleteCable(e, cable.id)}
                      className="p-1.5 rounded text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/15 transition cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
