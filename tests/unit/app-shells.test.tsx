import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { engineBridge } from '../../src/engine/bridge/EngineBridge';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { useProjectStore } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import { exportProjectToLegacyV1Json } from '../../src/core/persistence/export-import';
import { THEME_STORAGE_KEY } from '../../src/app/hooks/useTheme';
import { useI18nStore } from '../../src/app/i18n';

vi.mock('../../src/engine/canvas/PixiCanvas', () => {
  class MockPixiCanvas {
    public positionLocks = new Set<string>();
    public filterCables = vi.fn();
    public setLayers = vi.fn();
    public markDirty = vi.fn();
    public updatePowerMap = vi.fn();
    public armPlacement = vi.fn();
    public status = 'uninitialized';
    public portInteraction = {
      getPendingConnection: () => null,
      cancelPending: () => {
        useSelectionStore.getState().cancelConnection();
        engineBridge.emit('cabling:pending', { from: null });
      },
    };
    public async init(): Promise<void> {
      this.status = 'ready';
      engineBridge.emit('engine:ready', { renderer: 'webgl', fps: 60 });
      engineBridge.emit('engine:metrics', {
        lastFrameMs: 1.4,
        visibleRacks: 1,
        totalRacks: 1,
        visibleCableBatches: 0,
        totalCables: 0,
        lodTier: 'standard',
      });
    }
    public destroy(): void {
      this.status = 'destroyed';
    }
  }
  return { PixiCanvas: MockPixiCanvas };
});

vi.mock('../../src/engine/viewer3d/RackViewer3D', () => {
  class MockRackViewer3D {
    private doorsOpen = false;
    private lightingMode: 'studio' | 'datacenter' = 'studio';
    private renderCount = 1;
    private readonly onMetrics?: (m: {
      renderCount: number;
      drawCalls: number;
      triangles: number;
      rackCount: number;
      deviceCount: number;
      cableCount: number;
      depthOverflows: number;
      idle: boolean;
    }) => void;

    constructor(opts: {
      initialLighting?: 'studio' | 'datacenter';
      initialDoorsOpen?: boolean;
      onMetrics?: (m: {
        renderCount: number;
        drawCalls: number;
        triangles: number;
        rackCount: number;
        deviceCount: number;
        cableCount: number;
        depthOverflows: number;
        idle: boolean;
      }) => void;
    }) {
      this.lightingMode = opts.initialLighting ?? 'studio';
      this.doorsOpen = Boolean(opts.initialDoorsOpen);
      this.onMetrics = opts.onMetrics;
    }

    public getDepthOverflows() {
      return [];
    }

    public getMetrics() {
      return {
        renderCount: this.renderCount,
        drawCalls: 4,
        triangles: 120,
        rackCount: 1,
        deviceCount: 0,
        cableCount: 0,
        depthOverflows: 0,
        idle: true,
      };
    }

    public setCameraPreset() {
      this.renderCount += 1;
      this.onMetrics?.(this.getMetrics());
    }

    public setDoorsOpen(open: boolean) {
      this.doorsOpen = open;
      this.renderCount += 1;
      this.onMetrics?.(this.getMetrics());
    }

    public getDoorsOpen() {
      return this.doorsOpen;
    }

    public setLightingMode(mode: 'studio' | 'datacenter') {
      this.lightingMode = mode;
      this.renderCount += 1;
      this.onMetrics?.(this.getMetrics());
    }

    public getLightingMode() {
      return this.lightingMode;
    }

    public dispose() {}
  }
  return { RackViewer3D: MockRackViewer3D };
});

import { App } from '../../src/app/App';
import { Sidebar, type SidebarTab } from '../../src/app/components/Sidebar';
import { Viewport } from '../../src/app/components/Viewport';

function mockViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });

  window.matchMedia = vi.fn().mockImplementation((query: string) => {
    let matches = false;
    if (query.includes('max-width: 767px')) {
      matches = width <= 767;
    } else if (query.includes('min-width: 768px') && query.includes('max-width: 1023px')) {
      matches = width >= 768 && width <= 1023;
    } else if (query.includes('min-width: 1024px')) {
      matches = width >= 1024;
    }
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
  });
}

function ensureMemoryLocalStorage(): Storage {
  if (typeof window.localStorage?.clear === 'function') {
    return window.localStorage;
  }
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    writable: true,
    value: memoryStorage,
  });
  return memoryStorage;
}

describe('Phase 3 Wave 2: App Shells & UI Integration', () => {
  const originalMatchMedia = window.matchMedia;
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    ensureMemoryLocalStorage().clear();
    useI18nStore.getState().setLocale('tr');
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    document.documentElement.setAttribute('data-theme', 'dark');
    useProjectStore.getState().reset();
    useSelectionStore.getState().clearSelection();
    useSelectionStore.getState().setActiveRack('rack-1');
    useHistoryStore.getState().clearHistory();
    engineBridge.clear();
  });

  afterEach(() => {
    cleanup();
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    vi.restoreAllMocks();
  });

  it('renders DesktopStudioShell on desktop (1440px) with Sidebar, Toolbar, Viewport, ContextualInspector, and Ctrl+K CommandPalette', async () => {
    mockViewportWidth(1440);
    render(<App />);

    const shell = await screen.findByTestId('desktop-studio-shell');
    expect(shell).toHaveAttribute('data-viewport-tier', 'desktop');
    expect(screen.getByTestId('studio-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('desktop-right-rail')).toBeInTheDocument();
    expect(screen.getByTestId('contextual-inspector')).toBeInTheDocument();
    expect(await screen.findByTestId('studio-viewport')).toBeInTheDocument();

    expect(screen.queryByTestId('catalog-drawer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sidebar-tab-catalog'));
    expect(screen.getByTestId('catalog-drawer')).toBeInTheDocument();
    fireEvent.keyDown(window, {key:'Escape'});
    expect(screen.queryByTestId('catalog-drawer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name:'Analiz'}));
    expect(screen.getByText(/Cihaz gücü/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name:'Kablolama'}));
    expect(screen.getByLabelText('Kablo opaklığı')).toBeInTheDocument();
    // Open CommandPalette with Ctrl+K
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'Komut Paleti' })).toBeInTheDocument();

    const search=screen.getByRole('combobox',{name:/Komut, kabin/});
    expect(document.activeElement).toBe(search);
    fireEvent.change(search,{target:{value:'yogunluk'}});
    expect(search.getAttribute('aria-activedescendant')).toBe('cmd-opt-cmd-density');
    fireEvent.change(search,{target:{value:'kat plani'}});
    expect(search.getAttribute('aria-activedescendant')).toBe('cmd-opt-view-floor');
    fireEvent.keyDown(search,{key:'Tab'});
    expect(document.activeElement).toBe(screen.getByLabelText('Komut paletini kapat'));
    // Close CommandPalette with Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Komut Paleti' })).not.toBeInTheDocument();
    });

    // Open NetBoxImportModal from Header button
    fireEvent.click(screen.getByTestId('header-netbox-import-btn'));
    expect(await screen.findByRole('dialog', { name: 'NetBox Cihaz Tipi İçe Aktar' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
  });

  it('cycles all 4 themes from Header button and updates html[data-theme]', async () => {
    mockViewportWidth(1440);
    render(<App />);

    const themeBtn = await screen.findByTestId('header-theme-btn');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    fireEvent.click(themeBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    fireEvent.click(themeBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('blueprint');

    fireEvent.click(themeBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('high-contrast');

    fireEvent.click(themeBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('adds a 42U rack and switches active rack via Toolbar multi-rack controls', async () => {
    mockViewportWidth(1440);
    render(<App />);

    const select = (await screen.findByTestId('toolbar-rack-select')) as HTMLSelectElement;
    expect(select.options).toHaveLength(1);

    fireEvent.click(screen.getByTestId('toolbar-new-rack-btn'));
    expect(useProjectStore.getState().project.racks).toHaveLength(2);
    expect(select.options).toHaveLength(2);

    const firstRackId = useProjectStore.getState().project.racks[0]!.id;
    const secondRackId = useProjectStore.getState().project.racks[1]!.id;
    expect(useProjectStore.getState().project.activeRackId).toBe(secondRackId);

    fireEvent.change(select, { target: { value: firstRackId } });
    expect(useProjectStore.getState().project.activeRackId).toBe(firstRackId);
  });

  it('renders tablet drawer toggles at 820px and opens left Catalog & right Inspector slide-over drawers', async () => {
    mockViewportWidth(820);
    render(<App />);

    const shell = await screen.findByTestId('desktop-studio-shell');
    expect(shell).toHaveAttribute('data-viewport-tier', 'tablet');
    expect(screen.queryByTestId('desktop-right-rail')).not.toBeInTheDocument();

    const leftToggle = screen.getByTestId('tablet-toggle-left-drawer');
    const rightToggle = screen.getByTestId('tablet-toggle-right-drawer');
    expect(leftToggle).toBeInTheDocument();
    expect(rightToggle).toBeInTheDocument();

    fireEvent.click(leftToggle);
    expect(await screen.findByTestId('tablet-left-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('tablet-drawer-backdrop')).toBeInTheDocument();

    fireEvent.click(rightToggle);
    expect(await screen.findByTestId('tablet-right-drawer')).toBeInTheDocument();
    expect(screen.queryByTestId('tablet-left-drawer')).not.toBeInTheDocument();
    expect(screen.getByTestId('contextual-inspector')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tablet-drawer-backdrop'));
    expect(screen.queryByTestId('tablet-right-drawer')).not.toBeInTheDocument();
  });

  it('renders FieldMobileShell automatically on mobile (390px) with no desktop sidebar', async () => {
    mockViewportWidth(390);
    render(<App />);

    expect(screen.queryByTestId('desktop-studio-shell')).not.toBeInTheDocument();
    expect(screen.queryByTestId('studio-sidebar')).not.toBeInTheDocument();

    expect(await screen.findByRole('tab', { name: 'Kabinler' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'İzle' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Yama & Not' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'QR' })).toBeInTheDocument();
  });

  it('integrates VirtualizedCableSchedule and ContextualInspector inside Sidebar tabs', () => {
    const SidebarHost: React.FC = () => {
      const [tab, setTab] = React.useState<SidebarTab>('catalog');
      return <Sidebar activeTab={tab} onSelectTab={setTab} />;
    };

    render(<SidebarHost />);
    fireEvent.click(screen.getByTestId('sidebar-tab-schedule'));
    expect(screen.getByTestId('virtualized-cable-schedule')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('sidebar-tab-inspector'));
    expect(screen.getByTestId('contextual-inspector')).toBeInTheDocument();
  });

  it('imports legacy v1 JSON via shared file input in App and exports legacy v1 JSON cleanly', async () => {
    mockViewportWidth(1440);
    const v1Json = exportProjectToLegacyV1Json(useProjectStore.getState().project);
    const parsedV1 = JSON.parse(v1Json) as { metadata: { name?: string; projectName?: string } };
    parsedV1.metadata.name = 'Imported Legacy V1 Site';
    parsedV1.metadata.projectName = 'Imported Legacy V1 Site';

    render(<App />);
    const input = screen.getByTestId('shared-project-import-input') as HTMLInputElement;
    const file = new File([JSON.stringify(parsedV1)], 'legacy-v1.json', {
      type: 'application/json',
    });

    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });

    await waitFor(() => {
      expect(useProjectStore.getState().project.name).toBe('Imported Legacy V1 Site');
    });
  });

  it('handles Viewport cabling:pending, cabling:validation-error, engine:metrics, cable:select, and port:click', async () => {
    render(<Viewport metrics />);

    await waitFor(() => {
      expect(screen.getByTestId('viewport-metrics-hud')).toBeInTheDocument();
    });
    expect(screen.getByTestId('viewport-metrics-hud')).toHaveTextContent('WEBGL');
    expect(screen.getByTestId('viewport-metrics-hud')).toHaveTextContent('1/1 racks');
    expect(screen.getByTestId('viewport-metrics-hud')).toHaveTextContent('STANDARD');

    act(() => {
      engineBridge.emit('cabling:pending', {
        from: { rackId: 'rack-1', deviceInstanceId: 'dev-1', portId: 'Gi1/0/1', face: 'front' },
      });
    });
    const pendingBanner = await screen.findByTestId('cabling-pending-banner');
    expect(pendingBanner).toHaveTextContent('Bağlantı kaynağı: Gi1/0/1');

    fireEvent.click(within(pendingBanner).getByRole('button', { name: 'Kablo bağlantısını iptal et' }));
    expect(screen.queryByTestId('cabling-pending-banner')).not.toBeInTheDocument();

    act(() => {
      engineBridge.emit('cabling:validation-error', {
        reason: 'Copper port cannot connect to fiber SFP+ port',
        from: { rackId: 'rack-1', deviceInstanceId: 'dev-1', portId: 'Gi1/0/1', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'dev-2', portId: 'Te1/1/1', face: 'front' },
      });
    });
    expect(await screen.findByTestId('cabling-validation-toast')).toHaveTextContent(
      'Copper port cannot connect to fiber SFP+ port'
    );

    act(() => {
      engineBridge.emit('cable:select', { cableId: 'cbl-99' });
    });
    expect(useSelectionStore.getState().selectedType).toBe('cable');
    expect(useSelectionStore.getState().selectedId).toBe('cbl-99');

    act(() => {
      engineBridge.emit('port:click', {
        endpoint: { rackId: 'rack-1', deviceInstanceId: 'dev-7', portId: 'p1', face: 'front' },
      });
    });
    expect(useSelectionStore.getState().selectedType).toBe('port');
    expect(useSelectionStore.getState().selectedId).toBe('rack-1:dev-7:front:p1');
    expect(useSelectionStore.getState().selectedPort?.portId).toBe('p1');
    fireEvent.keyDown(window, {key:'Escape'});
    expect(useSelectionStore.getState().selectedPort).toBeNull();
  });

  it('switches cleanly between 2D and lazy 3D Viewport in DesktopStudioShell via Toolbar and CommandPalette', async () => {
    mockViewportWidth(1440);
    render(<App />);

    expect(await screen.findByTestId('studio-viewport')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-viewport-3d')).not.toBeInTheDocument();

    const mode2dBtn = screen.getByTestId('toolbar-mode-2d');
    const mode3dBtn = screen.getByTestId('toolbar-mode-3d');
    expect(mode2dBtn).toHaveAttribute('aria-pressed', 'true');
    expect(mode3dBtn).toHaveAttribute('aria-pressed', 'false');

    // Switch to 3D via Toolbar
    fireEvent.click(mode3dBtn);
    expect(await screen.findByTestId('studio-viewport-3d')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-viewport')).not.toBeInTheDocument();
    expect(screen.getByTestId('desktop-right-rail')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('studio-viewport-3d')).toHaveAttribute('data-viewer-status', 'ready');
    });
    expect(screen.getByTestId('viewer3d-preset-iso')).toBeInTheDocument();
    expect(screen.getByTestId('viewer3d-doors-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('viewer3d-lighting-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('viewer3d-metrics-hud')).toHaveTextContent('3D WebGL');

    // Toggle doors and lighting
    fireEvent.click(screen.getByTestId('viewer3d-doors-toggle'));
    expect(screen.getByTestId('viewer3d-doors-toggle')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('viewer3d-lighting-toggle'));
    expect(screen.getByTestId('viewer3d-lighting-toggle')).toHaveTextContent('Veri Merkezi');

    // Switch back to 2D via CommandPalette
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const palette = await screen.findByRole('dialog', { name: 'Komut Paleti' });
    const toggleViewOption = within(palette).getByText('2D / 3D Görünüm Değiştir');
    fireEvent.click(toggleViewOption);

    expect(await screen.findByTestId('studio-viewport')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-viewport-3d')).not.toBeInTheDocument();
  });
});
