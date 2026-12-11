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

vi.mock('../../src/engine/canvas/PixiCanvas', () => {
  class MockPixiCanvas {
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
    expect(screen.getByTestId('studio-viewport')).toBeInTheDocument();

    // Open CommandPalette with Ctrl+K
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'Command Palette' })).toBeInTheDocument();

    // Close CommandPalette with Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Command Palette' })).not.toBeInTheDocument();
    });

    // Open NetBoxImportModal from Header button
    fireEvent.click(screen.getByTestId('header-netbox-import-btn'));
    expect(await screen.findByRole('dialog', { name: 'Import NetBox Device Type' })).toBeInTheDocument();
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
    render(<Viewport />);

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
    expect(pendingBanner).toHaveTextContent('Connecting from Gi1/0/1');

    fireEvent.click(within(pendingBanner).getByRole('button', { name: 'Cancel cable connection' }));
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
    expect(useSelectionStore.getState().selectedType).toBe('device');
    expect(useSelectionStore.getState().selectedId).toBe('dev-7');
  });
});
