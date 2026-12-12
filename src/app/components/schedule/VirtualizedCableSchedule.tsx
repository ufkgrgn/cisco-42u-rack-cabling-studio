import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowRight, Cable, Search, Trash2, X } from 'lucide-react';
import { stockLength, summarizeStockLengths } from '../../../core/domain/smartPatch';
import { BulkEditCablesCommand, type CableEditEntry } from '../../../core/history/commands/CablingCommands';
import { RemoveCableCommand } from '../../../core/history/commands/RemoveCableCommand';
import { useHistoryStore } from '../../../core/state/historyStore';
import { getProjectIndexes, useProjectStore } from '../../../core/state/projectStore';
import { useSelectionStore } from '../../../core/state/selectionStore';
import type { CableCategory, CableRun } from '../../../core/types';
import { engineBridge } from '../../../engine/bridge/EngineBridge';

export interface VirtualizedCableScheduleProps {
  onSelectCable?: (cableId: string) => void;
  itemHeight?: number;
  viewportHeight?: number;
}

type CategoryFilter = 'all' | CableCategory;

const CATEGORY_FILTERS: readonly { id: CategoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'copper', label: 'Copper' },
  { id: 'fiber', label: 'Fiber' },
  { id: 'dac', label: 'DAC' },
  { id: 'power', label: 'Power' },
];

const DEFAULT_ITEM_HEIGHT = 64;
const DEFAULT_VIEWPORT_HEIGHT = 480;
const OVERSCAN_ROWS = 3;

export const VirtualizedCableSchedule: React.FC<VirtualizedCableScheduleProps> = ({
  onSelectCable,
  itemHeight = DEFAULT_ITEM_HEIGHT,
  viewportHeight,
}) => {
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

  const safeItemHeight = itemHeight > 0 ? itemHeight : DEFAULT_ITEM_HEIGHT;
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
            <span>Cable Schedule</span>
          </div>
          <span data-testid="cable-schedule-count" className="text-xs font-mono text-[var(--text-muted)]">
            {totalCount} / {project.cables.length}
          </span>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            aria-label="Search cables"
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search cable ID, device, port, rack..."
            className="w-full rounded bg-[var(--bg-inset)] border border-[#2e3d57] pl-8 pr-7 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#38bdf8]"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              aria-label="Clear cable search"
              onClick={() => handleSearchChange('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Category Filter Pills */}
        <div className="flex flex-wrap gap-1" role="group" aria-label="Cable category filter">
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
              {cat.label}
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
                  executeCommand(new BulkEditCablesCommand(lengthSummary.pendingUpdates, 'Apply standard lengths'))
                }
              >
                Apply standard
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
            {project.cables.length === 0 ? 'No cables connected yet.' : 'No cables match current filters.'}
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
                const fromDevice = indexes.deviceById.get(cable.from.deviceInstanceId);
                const toDevice = indexes.deviceById.get(cable.to.deviceInstanceId);
                const fromRack = indexes.rackById.get(cable.from.rackId);
                const toRack = indexes.rackById.get(cable.to.rackId);

                const fromLabel = fromDevice?.customLabel || cable.from.deviceInstanceId;
                const toLabel = toDevice?.customLabel || cable.to.deviceInstanceId;
                const routed = engineBridge.routedLength(cable.id);
                const needed = cable.measuredLengthMeters || routed || cable.lengthMeters;
                const suggested = needed ? stockLength(needed) : undefined;
                const undersized = cable.purchaseLengthMeters != null && suggested != null && cable.purchaseLengthMeters < suggested;

                return (
                  <div
                    key={cable.id}
                    role="listitem"
                    tabIndex={0}
                    data-testid="cable-schedule-row"
                    data-cable-id={cable.id}
                    onClick={() => handleRowSelect(cable.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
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
                          {cable.id}
                        </span>
                        <span className="text-xs uppercase px-1.5 py-0.2 rounded bg-[var(--bg-inset)] text-[var(--text-muted)] border border-[var(--border-color)] shrink-0">
                          {cable.category}
                        </span>
                        {(cable.purchaseLengthMeters != null || cable.lengthMeters !== undefined || (routed != null && suggested != null)) && (
                          <span className={`text-xs font-mono shrink-0 ${undersized ? 'text-amber-400' : 'text-[var(--text-muted)]'}`}>
                            {cable.purchaseLengthMeters != null
                              ? `Order ${cable.purchaseLengthMeters}m`
                              : cable.lengthMeters !== undefined
                                ? (suggested && suggested !== cable.lengthMeters ? `${cable.lengthMeters}m → ${suggested}m` : `${cable.lengthMeters}m`)
                                : `~${Number(routed!.toFixed(1))}m → ${suggested}m`}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 text-xs text-[var(--text-muted)] truncate">
                        <span className="truncate">
                          {fromLabel}:{cable.from.portId}
                        </span>
                        <ArrowRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                        <span className="truncate">
                          {toLabel}:{cable.to.portId}
                        </span>
                      </div>

                      <div className="text-xs text-[var(--text-muted)] truncate font-mono">
                        {fromRack?.name ?? cable.from.rackId} → {toRack?.name ?? cable.to.rackId}
                      </div>
                    </div>

                    <button
                      type="button"
                      aria-label={`Remove cable ${cable.id}`}
                      title="Disconnect cable"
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
