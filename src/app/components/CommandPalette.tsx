import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Server,
  Cpu,
  Box,
  RotateCcw,
  RotateCw,
  Maximize2,
  Eye,
  Palette,
  FileCode2,
  PlusSquare,
  CornerDownLeft,
  X,
} from 'lucide-react';
import { useProjectStore } from '../../core/state/projectStore';
import { useSelectionStore } from '../../core/state/selectionStore';
import { useHistoryStore } from '../../core/state/historyStore';
import { getCatalogItem } from '../../core/catalog/catalogRegistry';
import type { RackModel } from '../../core/types';
import { engineBridge } from '../../engine/bridge/EngineBridge';
import {
  computeDeviceWorldRect,
  computeRackWorldRect,
  RACK_STRIDE_PX,
} from '../../engine/spatial/worldGeometry';
import { useTheme } from '../hooks/useTheme';
import type { CableViewMode } from '../../engine/cabling/types';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenNetBoxImport?: () => void;
  onSwitchFace?: (face: 'front' | 'rear') => void;
  renderMode?: '2d' | 'topology' | 'floor' | '3d';
  onShowPlan?:(view:'floor'|'topology')=>void;
  onToggleRenderMode?: () => void;
}

type PaletteCategory = 'Command' | 'Rack' | 'Device';

interface PaletteItem {
  id: string;
  category: PaletteCategory;
  title: string;
  subtitle: string;
  shortcut?: string;
  keywords: string;
  execute: () => void;
}

function nextRackId(racks: readonly RackModel[]): { id: string; num: number } {
  const existing = new Set(racks.map((r) => r.id));
  let num = racks.length + 1;
  while (existing.has(`rack-${num}`)) {
    num++;
  }
  return { id: `rack-${num}`, num };
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  onOpenNetBoxImport,
  onSwitchFace,
  renderMode = '2d',
  onToggleRenderMode,onShowPlan,
}) => {
  const project = useProjectStore((s) => s.project);
  const canUndo = useHistoryStore((s) => s.canUndo);
  const canRedo = useHistoryStore((s) => s.canRedo);
  const { theme, cycleTheme } = useTheme();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const currentFace = useSelectionStore(s => s.activeFace);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);


  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isOpen, onClose]);

  const items = useMemo<PaletteItem[]>(() => {
    const nextFace: 'front' | 'rear' = currentFace === 'front' ? 'rear' : 'front';

    const commands: PaletteItem[] = [
      {
        id: 'cmd-undo',
        category: 'Command',
        title: 'Undo',
        subtitle: canUndo ? 'Revert last action' : 'Nothing to undo',
        shortcut: 'Ctrl+Z',
        keywords: 'undo revert history back',
        execute: () => {
          useHistoryStore.getState().undo();
        },
      },
      {
        id: 'cmd-redo',
        category: 'Command',
        title: 'Redo',
        subtitle: canRedo ? 'Reapply reverted action' : 'Nothing to redo',
        shortcut: 'Ctrl+Y',
        keywords: 'redo forward history',
        execute: () => {
          useHistoryStore.getState().redo();
        },
      },
      {
        id: 'cmd-fit-all',
        category: 'Command',
        title: 'Fit All',
        subtitle: 'Frame all racks in viewport',
        shortcut: 'F',
        keywords: 'fit all zoom screen frame camera',
        execute: () => {
          engineBridge.emit('camera:fit-all', undefined);
        },
      },
      {
        id: 'cmd-toggle-face',
        category: 'Command',
        title: 'Toggle Front/Rear Face',
        subtitle: `Switch rack view to ${nextFace.toUpperCase()} (current: ${currentFace.toUpperCase()})`,
        keywords: 'toggle front rear face view flip',
        execute: () => {
          const activeRackId = useProjectStore.getState().project.activeRackId;
          engineBridge.emit('view:toggle-face', { rackId: activeRackId, face: nextFace });
          onSwitchFace?.(nextFace);
        },
      },
      {
        id: 'cmd-toggle-render-mode',
        category: 'Command',
        title: 'Toggle 2D / 3D View',
        subtitle: `Switch viewport to ${renderMode === '2d' ? '3D WebGL' : '2D Schematic'} (current: ${renderMode.toUpperCase()})`,
        keywords: 'toggle 2d 3d view webgl threejs viewport switch',
        execute: () => {
          onToggleRenderMode?.();
        },
      },
      ...(['topology','floor'] as const).map(view=>({
        id:'view-'+view,category:'Command' as const,title:view==='floor'?'Floor plan':'Topology',
        subtitle:'Open project diagram',keywords:'rack map network vlan floor room',execute:()=>onShowPlan?.(view)
      })),
      ...((['realistic', 'schematic', 'bundled', 'hidden'] as const).map((viewMode: CableViewMode) => ({
        id: `cmd-cable-view-${viewMode}`,
        category: 'Command' as const,
        title: `Cable View: ${viewMode.charAt(0).toUpperCase() + viewMode.slice(1)}`,
        subtitle: `Render 2D cables in ${viewMode} mode`,
        keywords: `cable view mode ${viewMode} bundle hide realistic`,
        execute: () => {
          useSelectionStore.getState().setCableViewMode(viewMode);
        },
      }))),
      {
        id: 'cmd-cycle-theme',
        category: 'Command',
        title: 'Cycle Theme',
        subtitle: `Switch color theme (current: ${theme})`,
        keywords: 'theme dark light blueprint high-contrast appearance',
        execute: () => {
          cycleTheme();
        },
      },
      {
        id: 'cmd-netbox-import',
        category: 'Command',
        title: 'Open NetBox Import',
        subtitle: 'Import NetBox devicetype-library YAML into catalog',
        keywords: 'netbox yaml import devicetype catalog custom',
        execute: () => {
          onOpenNetBoxImport?.();
        },
      },
      {
        id: 'cmd-add-42u-rack',
        category: 'Command',
        title: 'Add 42U Rack',
        subtitle: 'Append a new 42U 19-inch cabinet to project',
        keywords: 'add 42u rack cabinet create new',
        execute: () => {
          const currentProject = useProjectStore.getState().project;
          const { id, num } = nextRackId(currentProject.racks);
          const maxPosX = currentProject.racks.reduce((max, r, idx) => {
            const x = typeof r.positionX === 'number' && r.positionX !== 0 ? r.positionX : idx * RACK_STRIDE_PX;
            return Math.max(max, x);
          }, -RACK_STRIDE_PX);
          const newRack: RackModel = {
            id,
            name: `Rack ${num} (42U)`,
            totalU: 42,
            widthMm: 600,
            depthMm: 1000,
            maxLoadKg: 1000,
            positionX: currentProject.racks.length === 0 ? 0 : maxPosX + RACK_STRIDE_PX,
            devices: [],
          };
          useProjectStore.getState().mutate((draft) => {
            draft.racks.push(newRack);
            draft.activeRackId = newRack.id;
          });
          useSelectionStore.getState().setActiveRack(newRack.id);
          useSelectionStore.getState().select('rack', newRack.id);
        },
      },
    ];

    const rackItems: PaletteItem[] = project.racks.map((rack, rackIndex) => ({
      id: `rack-${rack.id}`,
      category: 'Rack',
      title: rack.name,
      subtitle: `${rack.totalU}U • ${rack.devices.length} devices • ${rack.id}`,
      keywords: `rack cabinet ${rack.id} ${rack.name} ${rack.totalU}u`,
      execute: () => {
        useProjectStore.getState().setActiveRack(rack.id);
        useSelectionStore.getState().setActiveRack(rack.id);
        useSelectionStore.getState().select('rack', rack.id);
        const rect = computeRackWorldRect(rack, rackIndex);
        engineBridge.emit('camera:pan-to', {
          worldX: rect.x + rect.width / 2,
          worldY: rect.y + rect.height / 2,
        });
      },
    }));

    const deviceItems: PaletteItem[] = [];
    for (let rIdx = 0; rIdx < project.racks.length; rIdx++) {
      const rack = project.racks[rIdx]!;
      const rackRect = computeRackWorldRect(rack, rIdx);
      for (const dev of rack.devices) {
        const cat = getCatalogItem(dev.catalogId) ?? project.customCatalog?.[dev.catalogId];
        const displayName = dev.customLabel || dev.hostname || cat?.name || dev.catalogId;
        const uRange = dev.uHeight > 1 ? `U${dev.startU}..U${dev.startU + dev.uHeight - 1}` : `U${dev.startU}`;
        deviceItems.push({
          id: `device-${dev.instanceId}`,
          category: 'Device',
          title: displayName,
          subtitle: `${rack.name} • ${uRange} (${dev.face}) • ${dev.instanceId}`,
          keywords: `device ${displayName} ${dev.instanceId} ${dev.catalogId} ${cat?.name ?? ''} ${dev.hostname ?? ''} ${dev.assetTag ?? ''} ${rack.name} ${uRange}`,
          execute: () => {
            useProjectStore.getState().setActiveRack(rack.id);
            useSelectionStore.getState().setActiveRack(rack.id);
            engineBridge.emit('view:toggle-face', {face:dev.face});
            useSelectionStore.getState().select('device', dev.instanceId);
            const devRect = computeDeviceWorldRect(rackRect, dev);
            engineBridge.emit('camera:pan-to', {
              worldX: devRect.x + devRect.width / 2,
              worldY: devRect.y + devRect.height / 2,
            });
          },
        });
      }
    }

    return [...commands, ...rackItems, ...deviceItems];
  }, [project, canUndo, canRedo, theme, currentFace, renderMode, cycleTheme, onOpenNetBoxImport, onSwitchFace, onToggleRenderMode,onShowPlan]);

  const filteredItems = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return items;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const haystack = `${item.category} ${item.title} ${item.subtitle} ${item.keywords}`.toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= filteredItems.length && filteredItems.length > 0) {
      setActiveIndex(filteredItems.length - 1);
    }
  }, [activeIndex, filteredItems.length]);

  const executeItem = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item) return;
      item.execute();
      onClose();
    },
    [onClose]
  );

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredItems.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(filteredItems[activeIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  if (!isOpen) return null;

  const activeItem = filteredItems[activeIndex];

  const renderIcon = (item: PaletteItem) => {
    if (item.category === 'Rack') return <Server className="w-4 h-4 shrink-0" />;
    if (item.category === 'Device') return <Cpu className="w-4 h-4 shrink-0" />;
    switch (item.id) {
      case 'cmd-undo':
        return <RotateCcw className="w-4 h-4 shrink-0" />;
      case 'cmd-redo':
        return <RotateCw className="w-4 h-4 shrink-0" />;
      case 'cmd-fit-all':
        return <Maximize2 className="w-4 h-4 shrink-0" />;
      case 'cmd-toggle-face':
        return <Eye className="w-4 h-4 shrink-0" />;
      case 'cmd-toggle-render-mode':
        return <Box className="w-4 h-4 shrink-0" />;
      case 'cmd-cycle-theme':
        return <Palette className="w-4 h-4 shrink-0" />;
      case 'cmd-netbox-import':
        return <FileCode2 className="w-4 h-4 shrink-0" />;
      case 'cmd-add-42u-rack':
        return <PlusSquare className="w-4 h-4 shrink-0" />;
      default:
        return <Search className="w-4 h-4 shrink-0" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4"
      style={{ backgroundColor: 'var(--modal-backdrop)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        className="w-full max-w-xl rounded-xl border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Search Input Header */}
        <div
          className="flex items-center gap-2.5 px-3.5 py-3 border-b"
          style={{ borderColor: 'var(--border-color)' }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <input
            ref={inputRef}
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Search commands, racks, or mounted devices..."
            aria-label="Search commands, racks, or mounted devices"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={activeItem ? `cmd-opt-${activeItem.id}` : undefined}
            className="flex-1 bg-transparent text-sm outline-none placeholder:opacity-60"
            style={{ color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Results List */}
        <div
          ref={listRef}
          id="command-palette-listbox"
          role="listbox"
          aria-label="Command results"
          className="max-h-80 overflow-y-auto p-1.5"
        >
          {filteredItems.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              No matching commands, racks, or devices found.
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  id={`cmd-opt-${item.id}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeItem(item)}
                  className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-left transition-colors cursor-pointer"
                  style={{
                    backgroundColor: isSelected ? 'var(--bg-elevated)' : 'transparent',
                    color: 'var(--text-primary)',
                    outline: isSelected ? '1px solid var(--accent)' : 'none',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span style={{ color: isSelected ? 'var(--accent)' : 'var(--text-muted)' }}>
                      {renderIcon(item)}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{item.title}</div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {item.subtitle}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {item.shortcut && (
                      <kbd
                        className="px-1.5 py-0.5 rounded text-[10px] font-mono border"
                        style={{
                          backgroundColor: 'var(--bg-primary)',
                          borderColor: 'var(--border-color)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {item.shortcut}
                      </kbd>
                    )}
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                      style={{
                        backgroundColor: 'var(--bg-primary)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {item.category}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div
          className="flex items-center justify-between px-3.5 py-2 border-t text-[11px]"
          style={{
            borderColor: 'var(--border-color)',
            backgroundColor: 'var(--bg-primary)',
            color: 'var(--text-muted)',
          }}
        >
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="w-3 h-3" /> Select
            </span>
            <span>Esc Close</span>
          </div>
          <span>{filteredItems.length} results</span>
        </div>
      </div>
    </div>
  );
};
