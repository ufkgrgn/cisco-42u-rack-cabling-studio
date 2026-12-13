import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { engineBridge } from '../../src/engine/bridge/EngineBridge';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { useProjectStore } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import { THEME_STORAGE_KEY } from '../../src/app/hooks/useTheme';
import { LOCALE_STORAGE_KEY, useI18nStore } from '../../src/app/i18n';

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
        renderCount: 1,
        drawCalls: 4,
        triangles: 120,
        rackCount: 1,
        deviceCount: 0,
        cableCount: 0,
        depthOverflows: 0,
        idle: true,
      };
    }

    public setCameraPreset() {}
    public setDoorsOpen(open: boolean) {
      this.doorsOpen = open;
    }
    public getDoorsOpen() {
      return this.doorsOpen;
    }
    public setLightingMode(mode: 'studio' | 'datacenter') {
      this.lightingMode = mode;
    }
    public getLightingMode() {
      return this.lightingMode;
    }
    public dispose() {
      void this.onMetrics;
    }
  }
  return { RackViewer3D: MockRackViewer3D };
});

import { App } from '../../src/app/App';
import { FieldMobileShell } from '../../src/app/shells/FieldMobileShell';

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

function mockViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('min-width: 1024px') ? width >= 1024 : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('TR / EN i18n language switcher', () => {
  const originalMatchMedia = window.matchMedia;
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    ensureMemoryLocalStorage().clear();
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    useI18nStore.getState().setLocale('tr');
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

  it('defaults to Turkish and switches Header, Toolbar, StatusBar, CatalogBrowser, and Viewport3D cleanly to English', async () => {
    mockViewportWidth(1440);
    render(<App />);

    await screen.findByTestId('desktop-studio-shell');

    // Default Turkish assertions
    expect(useI18nStore.getState().locale).toBe('tr');
    expect(document.documentElement.lang).toBe('tr');
    expect(screen.getByTestId('header-locale-btn')).toHaveTextContent('TR');
    expect(screen.getByRole('button', { name: 'Yerleşim' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kablolama' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Analiz' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Topoloji' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kat planı' })).toBeInTheDocument();
    expect(screen.getByText(/Kabinler:/)).toBeInTheDocument();
    expect(screen.getByText(/Takılı Cihazlar:/)).toBeInTheDocument();
    expect(screen.getByText(/Kablolar:/)).toBeInTheDocument();

    // Open catalog drawer and verify Turkish mount button
    fireEvent.click(screen.getByTestId('sidebar-tab-catalog'));
    expect(screen.getAllByRole('button', { name: 'Tak' }).length).toBeGreaterThan(0);

    // Switch to 3D viewport and verify Turkish 3D controls
    fireEvent.click(screen.getByTestId('toolbar-mode-3d'));
    expect(await screen.findByTestId('studio-viewport-3d')).toBeInTheDocument();
    expect(screen.getByTestId('viewer3d-preset-iso')).toHaveTextContent('İzo');
    expect(screen.getByTestId('viewer3d-doors-toggle')).toHaveTextContent('Kapak');
    expect(screen.getByTestId('viewer3d-lighting-toggle')).toHaveTextContent('Stüdyo');

    // Switch locale to English via header button
    fireEvent.click(screen.getByTestId('header-locale-btn'));

    expect(useI18nStore.getState().locale).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(screen.getByTestId('header-locale-btn')).toHaveTextContent('EN');
    expect(screen.getByRole('button', { name: 'Topology' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Floor plan' })).toBeInTheDocument();
    expect(screen.getByText(/Racks:/)).toBeInTheDocument();
    expect(screen.getByText(/Mounted Devices:/)).toBeInTheDocument();
    expect(screen.getByText(/Cables:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Rack Engineering Summary/i })).toBeInTheDocument();
    expect(screen.getByTestId('viewer3d-preset-iso')).toHaveTextContent('Iso');
    expect(screen.getByTestId('viewer3d-doors-toggle')).toHaveTextContent('Doors');
    expect(screen.getByTestId('viewer3d-lighting-toggle')).toHaveTextContent('Studio');

    // Switch back to 2D to verify 2D toolbar mode buttons and CatalogBrowser in English
    fireEvent.click(screen.getByTestId('toolbar-mode-2d'));
    expect(await screen.findByTestId('studio-viewport')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Layout' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cabling' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Analysis' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sidebar-tab-catalog'));
    expect(screen.getAllByRole('button', { name: 'Mount' }).length).toBeGreaterThan(0);
  });

  it('toggles language in FieldMobileShell between EN and TR', () => {
    useI18nStore.getState().setLocale('en');
    render(
      <FieldMobileShell
        onImportProject={vi.fn()}
        onExportProject={vi.fn()}
        onCycleTheme={vi.fn()}
      />
    );

    const mobileBtn = screen.getByTestId('mobile-locale-btn');
    expect(mobileBtn).toHaveTextContent('EN');
    expect(screen.getByRole('tab', { name: /Racks/i })).toBeInTheDocument();

    fireEvent.click(mobileBtn);

    expect(useI18nStore.getState().locale).toBe('tr');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('tr');
    expect(document.documentElement.lang).toBe('tr');
    expect(mobileBtn).toHaveTextContent('TR');
    expect(screen.getByRole('tab', { name: /Kabinler/i })).toBeInTheDocument();
  });
});
