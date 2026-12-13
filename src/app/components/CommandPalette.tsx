import {densities,useDensity} from '../hooks/useDensity';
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
  Rows3, Network, Map as MapIcon, Cable, EyeOff, Layers, Route,
  Languages,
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
import { tx, useI18n } from '../i18n';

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

function searchText(value:string){
  return value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replaceAll('ı','i');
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
  const { density,setDensity }=useDensity();
  const { theme, cycleTheme } = useTheme();
  const { locale, toggleLocale, t } = useI18n();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const currentFace = useSelectionStore(s => s.activeFace);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);


  const closeRef = useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    if (!isOpen) return;
    const previous=document.activeElement;
    setQuery('');
    setActiveIndex(0);
    inputRef.current?.focus({preventScroll:true});
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true});
    };
  },[isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const escape=(e:KeyboardEvent)=>{
      if (e.key==='Escape' && !e.isComposing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown',escape);
    return ()=>window.removeEventListener('keydown',escape);
  },[isOpen,onClose]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!isOpen) return [];
    const nextFace: 'front' | 'rear' = currentFace === 'front' ? 'rear' : 'front';
    const nextFaceLabel = nextFace === 'front' ? t('ÖN', 'FRONT') : t('ARKA', 'REAR');
    const curFaceLabel = currentFace === 'front' ? t('ÖN', 'FRONT') : t('ARKA', 'REAR');

    const cableViewTitles: Record<CableViewMode, [string, string]> = {
      realistic: ['Gerçekçi', 'Realistic'],
      schematic: ['Şematik', 'Schematic'],
      bundled: ['Demet', 'Bundled'],
      hidden: ['Gizli', 'Hidden'],
    };

    const densityNames={compact:t('Sıkı','Compact'),normal:t('Normal','Normal'),relaxed:t('Geniş','Spacious')};
    const commands: PaletteItem[] = [
      {
        id: 'cmd-undo',
        category: 'Command',
        title: t('Geri Al', 'Undo'),
        subtitle: canUndo ? t('Son işlemi geri al', 'Revert last action') : t('Geri alınacak işlem yok', 'Nothing to undo'),
        shortcut: 'Ctrl+Z',
        keywords: 'undo revert history back geri al gecmis',
        execute: () => {
          useHistoryStore.getState().undo();
        },
      },
      {
        id: 'cmd-redo',
        category: 'Command',
        title: t('Yinele', 'Redo'),
        subtitle: canRedo ? t('Geri alınan işlemi yeniden uygula', 'Reapply reverted action') : t('Yinelenecek işlem yok', 'Nothing to redo'),
        shortcut: 'Ctrl+Y',
        keywords: 'redo forward history yinele ileri',
        execute: () => {
          useHistoryStore.getState().redo();
        },
      },
      {
        id: 'cmd-fit-all',
        category: 'Command',
        title: t('Tümünü Sığdır', 'Fit All'),
        subtitle: t('Tüm kabinleri ekrana sığdır', 'Frame all racks in viewport'),
        shortcut: 'F',
        keywords: 'fit all zoom screen frame camera sigdir odak',
        execute: () => {
          engineBridge.emit('camera:fit-all', undefined);
        },
      },
      {
        id: 'cmd-toggle-face',
        category: 'Command',
        title: t('Ön/Arka Yüz Değiştir', 'Toggle Front/Rear Face'),
        subtitle: t(
          `Kabin görünümünü ${nextFaceLabel} yüze geçir (mevcut: ${curFaceLabel})`,
          `Switch rack view to ${nextFaceLabel} (current: ${curFaceLabel})`
        ),
        keywords: 'toggle front rear face view flip on arka yuz',
        execute: () => {
          const activeRackId = useProjectStore.getState().project.activeRackId;
          engineBridge.emit('view:toggle-face', { rackId: activeRackId, face: nextFace });
          onSwitchFace?.(nextFace);
        },
      },
      {
        id: 'cmd-toggle-render-mode',
        category: 'Command',
        title: t('2D / 3D Görünüm Değiştir', 'Toggle 2D / 3D View'),
        subtitle: t(
          `Görünümü ${renderMode === '2d' ? '3D WebGL' : '2D Şematik'} moduna geçir (mevcut: ${renderMode.toUpperCase()})`,
          `Switch viewport to ${renderMode === '2d' ? '3D WebGL' : '2D Schematic'} (current: ${renderMode.toUpperCase()})`
        ),
        keywords: 'toggle 2d 3d view webgl threejs viewport switch gorunum',
        execute: () => {
          onToggleRenderMode?.();
        },
      },
      ...(['topology','floor'] as const).map(view=>({
        id:'view-'+view,category:'Command' as const,title:view==='floor'?t('Kat planı', 'Floor plan'):t('Topoloji', 'Topology'),
        subtitle:view==='floor'?t('Kabinlerin odadaki yerleşimini aç','Show rack positions in the room'):t('Cihazlar arasındaki bağlantıları göster','Show connections between devices'),keywords:view==='floor'?'rack map floor room kat plani oda':'network vlan topoloji ağ',execute:()=>onShowPlan?.(view)
      })),
      ...((['realistic', 'schematic', 'bundled', 'hidden'] as const).map((viewMode: CableViewMode) => ({
        id: `cmd-cable-view-${viewMode}`,
        category: 'Command' as const,
        title: `${t('Kablo Görünümü', 'Cable View')}: ${t(cableViewTitles[viewMode][0], cableViewTitles[viewMode][1])}`,
        subtitle: t(
          `2D kabloları ${cableViewTitles[viewMode][0].toLowerCase()} modunda çiz`,
          `Render 2D cables in ${viewMode} mode`
        ),
        keywords: `cable view mode ${viewMode} ${cableViewTitles[viewMode][0]} bundle hide realistic kablo gorunumu`,
        execute: () => {
          useSelectionStore.getState().setCableViewMode(viewMode);
        },
      }))),
      {
        id:'cmd-density',
        category:'Command',
        title:t('Arayüz yoğunluğunu değiştir','Change UI density'),
        subtitle:densityNames[density]+' → '+densityNames[densities[(densities.indexOf(density)+1)%densities.length]!],
        keywords:'density compact normal spacious spacing görünüm yoğunluk sıklık sıkı kompakt geniş ferah boyut',
        execute:()=>setDensity(densities[(densities.indexOf(density)+1)%densities.length]!),
      },
      {
        id: 'cmd-cycle-theme',
        category: 'Command',
        title: t('Tema Değiştir', 'Cycle Theme'),
        subtitle: t(`Renk temasını değiştir (mevcut: ${theme})`, `Switch color theme (current: ${theme})`),
        keywords: 'theme dark light blueprint high-contrast appearance tema',
        execute: () => {
          cycleTheme();
        },
      },
      {
        id: 'cmd-toggle-locale',
        category: 'Command',
        title: t('Dil Değiştir: Türkçe / English', 'Switch Language: Türkçe / English'),
        subtitle: t(`Arayüz dilini değiştir (mevcut: ${locale.toUpperCase()})`, `Switch interface language (current: ${locale.toUpperCase()})`),
        keywords: 'language locale turkish english tr en dil turkce ingilizce',
        execute: () => {
          toggleLocale();
        },
      },
      {
        id: 'cmd-netbox-import',
        category: 'Command',
        title: t('NetBox İçe Aktarmayı Aç', 'Open NetBox Import'),
        subtitle: t('NetBox devicetype-library YAML dosyasını kataloğa ekle', 'Import NetBox devicetype-library YAML into catalog'),
        keywords: 'netbox yaml import devicetype catalog custom ice aktar',
        execute: () => {
          onOpenNetBoxImport?.();
        },
      },
      {
        id: 'cmd-add-42u-rack',
        category: 'Command',
        title: t('42U Kabin Ekle', 'Add 42U Rack'),
        subtitle: t('Projeye yeni bir 42U 19-inç kabin ekle', 'Append a new 42U 19-inch cabinet to project'),
        keywords: 'add 42u rack cabinet create new ekle kabin',
        execute: () => {
          const currentProject = useProjectStore.getState().project;
          const { id, num } = nextRackId(currentProject.racks);
          const maxPosX = currentProject.racks.reduce((max, r, idx) => {
            const x = typeof r.positionX === 'number' && r.positionX !== 0 ? r.positionX : idx * RACK_STRIDE_PX;
            return Math.max(max, x);
          }, -RACK_STRIDE_PX);
          const newRack: RackModel = {
            id,
            name: `${tx('Kabin', 'Rack')} ${num} (42U)`,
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
      subtitle: `${rack.totalU}U • ${rack.devices.length} ${t('cihaz', 'devices')} • ${rack.id}`,
      keywords: `rack cabinet kabin ${rack.id} ${rack.name} ${rack.totalU}u`,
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
        const devFace = dev.face === 'front' ? t('ön', 'front') : t('arka', 'rear');
        deviceItems.push({
          id: `device-${dev.instanceId}`,
          category: 'Device',
          title: displayName,
          subtitle: `${rack.name} • ${uRange} (${devFace})`,
          keywords: `device cihaz ${displayName} ${dev.instanceId} ${dev.catalogId} ${cat?.name ?? ''} ${dev.hostname ?? ''} ${dev.assetTag ?? ''} ${rack.name} ${uRange}`,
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

    return [...commands.filter(c=> (c.id!=='cmd-undo' || canUndo) && (c.id!=='cmd-redo' || canRedo)), ...rackItems, ...deviceItems];
  }, [isOpen, density, setDensity, project, canUndo, canRedo, theme, locale, currentFace, renderMode, cycleTheme, toggleLocale, t, onOpenNetBoxImport, onSwitchFace, onToggleRenderMode,onShowPlan]);

  const filteredItems = useMemo(() => {
    const trimmed = searchText(query.trim());
    if (!trimmed) return items;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const haystack = searchText(`${item.category} ${item.title} ${item.subtitle} ${item.keywords}`);
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [items, query]);



  useEffect(() => {
    if (activeIndex >= filteredItems.length && filteredItems.length > 0) {
      setActiveIndex(filteredItems.length - 1);
    }
  }, [activeIndex, filteredItems.length]);

  React.useLayoutEffect(()=>{
    if (!isOpen) return;
    const option=listRef.current?.children[activeIndex];
    option?.scrollIntoView?.({block:'nearest'});
  },[activeIndex,query,isOpen]);

  const executeItem = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item) return;
      item.execute();
      onClose();
    },
    [onClose]
  );

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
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
      case 'view-topology':return <Network/>;
      case 'view-floor':return <MapIcon/>;
      case 'cmd-cable-view-realistic':return <Cable/>;
      case 'cmd-cable-view-schematic':return <Route/>;
      case 'cmd-cable-view-bundled':return <Layers/>;
      case 'cmd-cable-view-hidden':return <EyeOff/>;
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
      case 'cmd-density':
        return <Rows3 size={16}/>;
      case 'cmd-cycle-theme':
        return <Palette className="w-4 h-4 shrink-0" />;
      case 'cmd-toggle-locale':
        return <Languages className="w-4 h-4 shrink-0" />;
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
      className="command-backdrop"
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
        aria-label={t('Komut Paleti', 'Command Palette')}
        className="command-dialog"
        onKeyDown={(event)=>{
          if(event.key!=='Tab')return;
          event.preventDefault();
          (event.target===inputRef.current ? closeRef : inputRef).current?.focus();
        }}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Search Input Header */}
        <div className="command-search" onClick={e=>{if(e.target===e.currentTarget)inputRef.current?.focus();}}>
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <input
            ref={inputRef}
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {setActiveIndex(0);setQuery(e.target.value);}}
            onKeyDown={handleInputKeyDown}
            placeholder={t('Komut, kabin veya takılı cihaz ara...', 'Search commands, racks, or mounted devices...')}
            aria-label={t('Komut, kabin veya takılı cihaz ara', 'Search commands, racks, or mounted devices')}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={activeItem ? `cmd-opt-${activeItem.id}` : undefined}
            className="flex-1 min-w-0 bg-transparent"
            style={{ color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            ref={closeRef}
            onClick={onClose}
            aria-label={t('Komut paletini kapat', 'Close command palette')}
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
          aria-label={t('Komut sonuçları', 'Command results')}
          className="command-results"
        >
          {filteredItems.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('Eşleşen komut, kabin veya cihaz bulunamadı.', 'No matching commands, racks, or devices found.')}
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
                  tabIndex={-1}
                  onMouseMove={() => {if(!isSelected)setActiveIndex(idx);}}
                  onMouseDown={e=>e.preventDefault()}
                  onClick={() => executeItem(item)}
                  className="command-row"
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
                    {item.shortcut && <kbd className="studio-key">{item.shortcut}</kbd>}
                    {item.category!=='Command' && <span className="command-kind">
                      {item.category==='Rack' ? t('Kabin','Rack') : t('Cihaz','Device')}
                    </span>}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div
          className="command-footer"
          style={{
            borderColor: 'var(--border-color)',
            backgroundColor: 'var(--bg-primary)',
            color: 'var(--text-muted)',
          }}
        >
          <div className="flex items-center gap-3">
            <span><kbd className="studio-key">↑ ↓</kbd> {t('Gezin', 'Navigate')}</span>
            <span className="inline-flex items-center gap-1">
              <kbd className="studio-key"><CornerDownLeft size={12}/></kbd> {t('Seç', 'Select')}
            </span>
            <span><kbd className="studio-key">Esc</kbd> {t('Kapat', 'Close')}</span>
          </div>
          <span>{filteredItems.length} {t('sonuç', 'results')}</span>
        </div>
      </div>
    </div>
  );
};
