// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectTabs, openProjectTab, useTabs } from '../../src/app/components/ProjectTabs';
import { useProjectPersistence } from '../../src/app/hooks/useProjectPersistence';
import { ResizeRackCommand } from '../../src/core/history/commands/ResizeRackCommand';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { DEFAULT_INITIAL_PROJECT, useProjectStore } from '../../src/core/state/projectStore';
import { useI18nStore } from '../../src/app/i18n';

function PersistenceHarness() {
  const status = useProjectPersistence();
  return <div data-testid="persistence-status">{status}</div>;
}

describe('project tabs', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, String(value)),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear()
    } });
    window.localStorage.clear();
    useI18nStore.getState().setLocale('tr');
    useTabs.setState({ active: 'current', tabs: [{ key: 'current', project: DEFAULT_INITIAL_PROJECT }] });
    useProjectStore.getState().setProject(DEFAULT_INITIAL_PROJECT);
    useHistoryStore.getState().clearHistory();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps each tab session history isolated when switching between projects', () => {
    const rackId = DEFAULT_INITIAL_PROJECT.racks[0]!.id;
    render(<ProjectTabs />);
    act(() => {
      expect(useHistoryStore.getState().executeCommand(new ResizeRackCommand(rackId, 41)).success).toBe(true);
      openProjectTab({ ...DEFAULT_INITIAL_PROJECT, id: 'project-second', name: 'Second project' });
      expect(useHistoryStore.getState().canUndo).toBe(false);
      expect(useHistoryStore.getState().executeCommand(new ResizeRackCommand(rackId, 40)).success).toBe(true);
    });

    const currentTab = useTabs.getState().tabs.find(tab => tab.key === 'current')!;
    act(() => {
      fireEvent.click(screen.getByRole('tab', { name: currentTab.project.name }));
    });
    expect(useHistoryStore.getState().canUndo).toBe(true);
    expect(useHistoryStore.getState().lastAction).toContain('41U');
    act(() => useHistoryStore.getState().undo());
    expect(useProjectStore.getState().project.racks[0]!.totalU).toBe(42);

    const secondTab = useTabs.getState().tabs.find(tab => tab.key !== 'current')!;
    act(() => fireEvent.click(screen.getByRole('tab', { name: secondTab.project.name })));
    expect(useHistoryStore.getState().canUndo).toBe(true);
    expect(useHistoryStore.getState().lastAction).toContain('40U');
    act(() => useHistoryStore.getState().undo());
    expect(useProjectStore.getState().project.racks[0]!.totalU).toBe(42);
  });

  it('persists and reopens the active project after persistence hook remount', async () => {
    const { unmount } = render(<PersistenceHarness />);
    await waitFor(() => expect(screen.getByTestId('persistence-status').textContent).toBe('saved'));

    const saved = { ...DEFAULT_INITIAL_PROJECT, id: 'persisted-project', name: 'Persisted project' };
    act(() => useProjectStore.getState().setProject(saved));
    await waitFor(() => expect(screen.getByTestId('persistence-status').textContent).toBe('saved'));
    unmount();

    useProjectStore.getState().setProject(DEFAULT_INITIAL_PROJECT);
    render(<PersistenceHarness />);
    await waitFor(() => expect(screen.getByTestId('persistence-status').textContent).toBe('saved'));
    expect(useProjectStore.getState().project.id).toBe('persisted-project');
    expect(useProjectStore.getState().project.name).toBe('Persisted project');
  });

  it('closing an inactive tab leaves the active tab and project intact', () => {
    act(() => openProjectTab({ ...DEFAULT_INITIAL_PROJECT, id: 'active-project', name: 'Active project' }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ProjectTabs />);

    fireEvent.click(screen.getByRole('button', { name: 'Kapat: MDF - 42U Ana Veri Merkezi' }));

    expect(confirm).toHaveBeenCalledOnce();
    expect(useTabs.getState().active).not.toBe('current');
    expect(useTabs.getState().tabs).toHaveLength(1);
    expect(useTabs.getState().tabs[0]!.key).toBe(useTabs.getState().active);
    expect(useProjectStore.getState().project.id).toBe('active-project');
  });
});
