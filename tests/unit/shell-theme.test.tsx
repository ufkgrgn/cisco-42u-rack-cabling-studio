import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { useTheme, THEME_STORAGE_KEY } from '../../src/app/hooks/useTheme';
import { useViewportTier } from '../../src/app/hooks/useViewportTier';
import { CommandPalette } from '../../src/app/components/CommandPalette';
import { NetBoxImportModal } from '../../src/app/components/NetBoxImportModal';
import { useI18nStore } from '../../src/app/i18n';
import { useProjectStore } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { PlaceDeviceCommand } from '../../src/core/history/commands/PlaceDeviceCommand';
import { engineBridge } from '../../src/engine/bridge/EngineBridge';

const VALID_CISCO_NETBOX_YAML = `manufacturer: Cisco
model: Catalyst 9300-48P
slug: cisco-catalyst-9300-48p-test
part_number: C9300-48P-E
u_height: 1
is_full_depth: true
power-ports:
  - name: PSU-1
    type: iec-60320-c14
    maximum_draw: 715
interfaces:
  - name: GigabitEthernet1/0/1
    type: 1000base-t
    poe_mode: pse
  - name: GigabitEthernet1/0/2
    type: 1000base-t
    poe_mode: pse
  - name: TenGigabitEthernet1/1/1
    type: 10gbase-x-sfpp
`;

const ThemeHarness: React.FC = () => {
  const { theme, setTheme, cycleTheme } = useTheme();
  return (
    <div>
      <span data-testid="current-theme">{theme}</span>
      <button type="button" onClick={() => setTheme('light')}>
        Set Light
      </button>
      <button type="button" onClick={() => setTheme('blueprint')}>
        Set Blueprint
      </button>
      <button type="button" onClick={() => cycleTheme()}>
        Cycle
      </button>
    </div>
  );
};

const ViewportHarness: React.FC = () => {
  const tier = useViewportTier();
  return <span data-testid="viewport-tier">{tier}</span>;
};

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

describe('Phase 3 Wave 1: Shell, Theme, Viewport, CommandPalette & NetBoxImportModal', () => {
  const originalMatchMedia = window.matchMedia;
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    ensureMemoryLocalStorage().clear();
    useI18nStore.getState().setLocale('tr');
    document.documentElement.removeAttribute('data-theme');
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
  });

  describe('useTheme', () => {
    it('defaults to dark, reads persisted theme, and sets data-theme on html', () => {
      render(<ThemeHarness />);
      expect(screen.getByTestId('current-theme').textContent).toBe('dark');
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

      cleanup();
      window.localStorage.setItem(THEME_STORAGE_KEY, 'blueprint');
      render(<ThemeHarness />);
      expect(screen.getByTestId('current-theme').textContent).toBe('blueprint');
      expect(document.documentElement.getAttribute('data-theme')).toBe('blueprint');
    });

    it('falls back to dark on invalid stored value and cycles through all 4 themes', () => {
      window.localStorage.setItem(THEME_STORAGE_KEY, 'invalid-theme');
      render(<ThemeHarness />);
      expect(screen.getByTestId('current-theme').textContent).toBe('dark');

      fireEvent.click(screen.getByText('Cycle'));
      expect(screen.getByTestId('current-theme').textContent).toBe('light');
      expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');

      fireEvent.click(screen.getByText('Cycle'));
      expect(screen.getByTestId('current-theme').textContent).toBe('blueprint');

      fireEvent.click(screen.getByText('Cycle'));
      expect(screen.getByTestId('current-theme').textContent).toBe('high-contrast');

      fireEvent.click(screen.getByText('Cycle'));
      expect(screen.getByTestId('current-theme').textContent).toBe('dark');
    });
  });

  describe('useViewportTier', () => {
    it('falls back safely to desktop in jsdom when matchMedia is missing and innerWidth >= 1024', () => {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 1280,
      });

      render(<ViewportHarness />);
      expect(screen.getByTestId('viewport-tier').textContent).toBe('desktop');
    });

    it('detects mobile, tablet, and desktop via matchMedia and cleans up listeners on unmount', () => {
      let currentWidth = 500;
      const listeners = new Map<string, Set<(ev: MediaQueryListEvent) => void>>();
      const removeSpies: Array<ReturnType<typeof vi.fn>> = [];

      const evalQuery = (query: string): boolean => {
        if (query === '(max-width: 767px)') return currentWidth < 768;
        if (query === '(min-width: 768px) and (max-width: 1023px)') {
          return currentWidth >= 768 && currentWidth <= 1023;
        }
        if (query === '(min-width: 1024px)') return currentWidth >= 1024;
        return false;
      };

      window.matchMedia = vi.fn((query: string): MediaQueryList => {
        const set = new Set<(ev: MediaQueryListEvent) => void>();
        listeners.set(query, set);
        const addSpy = vi.fn((_ev: string, cb: EventListenerOrEventListenerObject) => {
          if (typeof cb === 'function') set.add(cb as (ev: MediaQueryListEvent) => void);
        });
        const removeSpy = vi.fn((_ev: string, cb: EventListenerOrEventListenerObject) => {
          if (typeof cb === 'function') set.delete(cb as (ev: MediaQueryListEvent) => void);
        });
        removeSpies.push(removeSpy);

        return {
          get matches() {
            return evalQuery(query);
          },
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: addSpy,
          removeEventListener: removeSpy,
          dispatchEvent: vi.fn(() => true),
        } as unknown as MediaQueryList;
      });

      const { unmount } = render(<ViewportHarness />);
      expect(screen.getByTestId('viewport-tier').textContent).toBe('mobile');

      act(() => {
        currentWidth = 820;
        for (const [q, cbs] of listeners.entries()) {
          for (const cb of cbs) {
            cb({ matches: evalQuery(q), media: q } as MediaQueryListEvent);
          }
        }
      });
      expect(screen.getByTestId('viewport-tier').textContent).toBe('tablet');

      act(() => {
        currentWidth = 1440;
        for (const [q, cbs] of listeners.entries()) {
          for (const cb of cbs) {
            cb({ matches: evalQuery(q), media: q } as MediaQueryListEvent);
          }
        }
      });
      expect(screen.getByTestId('viewport-tier').textContent).toBe('desktop');

      unmount();
      expect(removeSpies.some((spy) => spy.mock.calls.length > 0)).toBe(true);
    });
  });

  describe('CommandPalette', () => {
    it('renders accessible dialog when open, closes on Escape, and hides when closed', () => {
      const onClose = vi.fn();
      const { rerender } = render(<CommandPalette isOpen={false} onClose={onClose} />);
      expect(screen.queryByRole('dialog')).toBeNull();

      rerender(<CommandPalette isOpen={true} onClose={onClose} />);
      const dialog = screen.getByRole('dialog');
      expect(dialog.getAttribute('aria-modal')).toBe('true');

      const input = screen.getByRole('combobox');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('filters and executes racks, mounted devices (emitting camera:pan-to), and built-in commands', () => {
      useProjectStore.getState().mutate((draft) => {
        draft.racks.push({
          id: 'rack-2',
          name: 'IDF Secondary Rack',
          totalU: 42,
          widthMm: 600,
          depthMm: 1000,
          maxLoadKg: 1000,
          positionX: 754,
          devices: [
            {
              instanceId: 'dev-core-sw-1',
              catalogId: 'cisco-catalyst-9300-48p',
              rackId: 'rack-2',
              startU: 40,
              uHeight: 1,
              face: 'front',
              customLabel: 'Core-Switch-IDF',
            },
          ],
        });
      });

      const panSpy = vi.fn();
      const fitSpy = vi.fn();
      const faceSpy = vi.fn();
      const unsubPan = engineBridge.on('camera:pan-to', panSpy);
      const unsubFit = engineBridge.on('camera:fit-all', fitSpy);
      const unsubFace = engineBridge.on('view:toggle-face', faceSpy);

      const onClose = vi.fn();
      const onOpenNetBoxImport = vi.fn();
      const onSwitchFace = vi.fn();

      render(
        <CommandPalette
          isOpen={true}
          onClose={onClose}
          onOpenNetBoxImport={onOpenNetBoxImport}
          onSwitchFace={onSwitchFace}
        />
      );

      const input = screen.getByRole('combobox');

      // 1. Filter to mounted device and execute via Enter
      fireEvent.change(input, { target: { value: 'Core-Switch-IDF' } });
      expect(screen.getByText('Core-Switch-IDF')).toBeTruthy();
      fireEvent.keyDown(input, { key: 'Enter' });

      expect(useSelectionStore.getState().selectedType).toBe('device');
      expect(useSelectionStore.getState().selectedId).toBe('dev-core-sw-1');
      expect(useProjectStore.getState().project.activeRackId).toBe('rack-2');
      expect(panSpy).toHaveBeenCalledTimes(1);
      expect(Number.isFinite(panSpy.mock.calls[0]?.[0]?.worldX)).toBe(true);
      expect(Number.isFinite(panSpy.mock.calls[0]?.[0]?.worldY)).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);

      // 2. Select rack via ArrowDown + Enter
      fireEvent.change(input, { target: { value: 'Rack' } });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      const selectedOptions = screen.getAllByRole('option').filter((el) => el.getAttribute('aria-selected') === 'true');
      expect(selectedOptions).toHaveLength(1);
      fireEvent.change(input, { target: { value: 'MDF - 42U' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(useProjectStore.getState().project.activeRackId).toBe('rack-1');

      // 3. Built-in commands: Add 42U Rack
      fireEvent.change(input, { target: { value: '42U Kabin Ekle' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(useProjectStore.getState().project.racks.length).toBe(3);
      expect(useProjectStore.getState().project.racks[2]?.totalU).toBe(42);

      // 4. Built-in command: Fit All
      fireEvent.change(input, { target: { value: 'Tümünü Sığdır' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(fitSpy).toHaveBeenCalledTimes(1);

      // 5. Built-in command: Toggle Front/Rear Face
      fireEvent.change(input, { target: { value: 'Ön/Arka Yüz Değiştir' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onSwitchFace).toHaveBeenCalledWith('rear');
      expect(faceSpy).toHaveBeenCalledWith(expect.objectContaining({ face: 'rear' }));

      // 6. Built-in command: Cycle Theme
      fireEvent.change(input, { target: { value: 'Tema Değiştir' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');

      // 7. Built-in command: Open NetBox Import
      fireEvent.change(input, { target: { value: 'NetBox İçe Aktarmayı Aç' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onOpenNetBoxImport).toHaveBeenCalledTimes(1);

      // 8. Built-in command: Undo & Redo
      act(() => {
        useHistoryStore.getState().executeCommand(
          new PlaceDeviceCommand({
            rackId: 'rack-1',
            catalogId: 'cisco-catalyst-9300-48p',
            startU: 10,
            instanceId: 'dev-undo-test',
          })
        );
      });
      expect(useProjectStore.getState().getDeviceById('dev-undo-test')).toBeDefined();

      fireEvent.change(input, { target: { value: 'Geri Al' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(useProjectStore.getState().getDeviceById('dev-undo-test')).toBeUndefined();

      fireEvent.change(input, { target: { value: 'Yinele' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(useProjectStore.getState().getDeviceById('dev-undo-test')).toBeDefined();

      unsubPan();
      unsubFit();
      unsubFace();
    });
  });

  describe('NetBoxImportModal', () => {
    it('previews valid Cisco NetBox YAML and saves imported device into projectStore', () => {
      const onClose = vi.fn();
      const onImported = vi.fn();

      render(<NetBoxImportModal isOpen={true} onClose={onClose} onImported={onImported} />);

      const textarea = screen.getByLabelText('NetBox devicetype-library YAML yapıştırın');
      fireEvent.change(textarea, { target: { value: VALID_CISCO_NETBOX_YAML } });

      expect(screen.getByTestId('netbox-preview-model').textContent).toContain('Cisco Catalyst 9300-48P');
      expect(screen.getByTestId('netbox-preview-u').textContent).toBe('1U');
      expect(screen.getByTestId('netbox-preview-category').textContent).toBe('switch');
      expect(screen.getByTestId('netbox-preview-breakdown').textContent).toContain('2 × RJ45');
      expect(screen.getByTestId('netbox-preview-breakdown').textContent).toContain('1 × SFP+');
      expect(screen.getByTestId('netbox-preview-breakdown').textContent).toContain('1 × C14');

      const importBtn = screen.getByRole('button', { name: /Cihazı İçe Aktar/i }) as HTMLButtonElement;
      expect(importBtn.disabled).toBe(false);

      fireEvent.click(importBtn);

      const saved = useProjectStore.getState().project.customCatalog['cisco-catalyst-9300-48p-test'];
      expect(saved).toBeDefined();
      expect(saved?.name).toBe('Cisco Catalyst 9300-48P');
      expect(saved?.u).toBe(1);
      expect(saved?.isCustom).toBe(true);
      expect(onImported).toHaveBeenCalledWith('cisco-catalyst-9300-48p-test');
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('displays validation errors for invalid YAML and disables import button', () => {
      render(<NetBoxImportModal isOpen={true} onClose={vi.fn()} />);

      const textarea = screen.getByLabelText('NetBox devicetype-library YAML yapıştırın');
      fireEvent.change(textarea, { target: { value: 'u_height: 999\ninterfaces: []' } });

      const alertBox = screen.getByRole('alert');
      expect(alertBox.textContent).toContain('Geçersiz NetBox YAML');
      expect(alertBox.textContent).toContain('manufacturer');

      const importBtn = screen.getByRole('button', { name: /Cihazı İçe Aktar/i }) as HTMLButtonElement;
      expect(importBtn.disabled).toBe(true);
    });

    it('loads YAML from uploaded .yaml file', async () => {
      render(<NetBoxImportModal isOpen={true} onClose={vi.fn()} />);

      const fileInput = screen.getByLabelText('NetBox YAML dosyası yükle');
      const yamlFile = new File([VALID_CISCO_NETBOX_YAML], 'c9300.yaml', { type: 'text/yaml' });

      fireEvent.change(fileInput, { target: { files: [yamlFile] } });

      await waitFor(() => {
        expect(screen.getByTestId('netbox-preview-model').textContent).toContain('Cisco Catalyst 9300-48P');
      });
    });
  });
});
