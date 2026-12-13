import {cableNumbering,cableLabel} from '../../src/core/domain/cableLabels';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ContextualInspector } from '../../src/app/components/inspector/ContextualInspector';
import { VirtualizedCableSchedule } from '../../src/app/components/schedule/VirtualizedCableSchedule';
import { syncCustomCatalog } from '../../src/core/catalog/catalogRegistry';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { useProjectStore } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import type { CableRun, DeviceCatalogItem, ProjectV3 } from '../../src/core/persistence/schemas';
import { engineBridge } from '../../src/engine/bridge/EngineBridge';
import { useI18nStore } from '../../src/app/i18n';

const TEST_CATALOG: Record<string, DeviceCatalogItem> = {
  'test-sw-24': {
    id: 'test-sw-24',
    name: 'Test Catalyst 9300-24P',
    category: 'switch',
    u: 1,
    manufacturer: 'Cisco',
    depthMm: 450,
    weightKg: 7.4,
    powerWatts: 400,
    dualPsu: true,
    ports: [
      { id: 'p1', name: 'Gi1/0/1', type: 'rj45', speed: '1G', facing: 'front' },
      { id: 'p2', name: 'Gi1/0/2', type: 'rj45', speed: '1G', facing: 'front' },
    ],
    rearPorts: [
      { id: 'psu1', name: 'PSU 1', type: 'c14', facing: 'rear' },
      { id: 'psu2', name: 'PSU 2', type: 'c14', facing: 'rear' },
    ],
    isCustom: true,
  },
  'test-pp-24': {
    id: 'test-pp-24',
    name: 'Test Cat6A 24P Patch Panel',
    category: 'patch-panel',
    u: 1,
    manufacturer: 'Generic',
    depthMm: 120,
    weightKg: 2.0,
    powerWatts: 0,
    ports: [
      { id: 'pt1', name: 'P1', type: 'rj45', facing: 'front' },
      { id: 'pt2', name: 'P2', type: 'rj45', facing: 'front' },
    ],
    rearPorts: [
      { id: 'rear_pt1', name: 'Punchdown 1', type: 'rj45', facing: 'rear' },
      { id: 'rear_pt2', name: 'Punchdown 2', type: 'rj45', facing: 'rear' },
    ],
    isCustom: true,
  },
  'test-deep-server': {
    id: 'test-deep-server',
    name: 'Deep Storage Chassis 4U',
    category: 'server',
    u: 4,
    manufacturer: 'Dell',
    depthMm: 1250,
    weightKg: 65,
    powerWatts: 2200,
    dualPsu: false,
    ports: [{ id: 'nic1', name: 'NIC 1', type: 'rj45', speed: '10G', facing: 'front' }],
    rearPorts: [{ id: 'psu1', name: 'PSU 1', type: 'c14', facing: 'rear' }],
    isCustom: true,
  },
  'test-pdu-1u': {
    id: 'test-pdu-1u',
    name: 'Test 1U Basic PDU',
    category: 'pdu',
    u: 1,
    manufacturer: 'APC',
    depthMm: 90,
    weightKg: 2.5,
    powerWatts: 2000,
    ports: [],
    rearPorts: [
      { id: 'out1', name: 'C13 #1', type: 'c13', facing: 'rear' },
      { id: 'out2', name: 'C13 #2', type: 'c13', facing: 'rear' },
    ],
    isCustom: true,
  },
};

function createBaseProject(): ProjectV3 {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    schemaVersion: 3,
    id: 'proj-test-ui',
    name: 'Inspector & Schedule Test Project',
    metadata: {
      createdAt: now,
      updatedAt: now,
      author: 'Test Engineer',
      generator: 'Vitest',
    },
    activeRackId: 'rack-mdf',
    racks: [
      {
        id: 'rack-mdf',
        name: 'MDF Main Cabinet',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 0,
        devices: [
          {
            instanceId: 'dev-sw-mdf',
            catalogId: 'test-sw-24',
            rackId: 'rack-mdf',
            startU: 10,
            uHeight: 1,
            face: 'front',
            customLabel: 'MDF-CORE-01',
          },
          {
            instanceId: 'dev-pp-mdf',
            catalogId: 'test-pp-24',
            rackId: 'rack-mdf',
            startU: 12,
            uHeight: 1,
            face: 'front',
            customLabel: 'PP-MDF-01',
          },
          {
            instanceId: 'dev-pdu-mdf',
            catalogId: 'test-pdu-1u',
            rackId: 'rack-mdf',
            startU: 1,
            uHeight: 1,
            face: 'rear',
          },
        ],
      },
      {
        id: 'rack-idf',
        name: 'IDF Floor 2',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 754,
        devices: [
          {
            instanceId: 'dev-sw-idf',
            catalogId: 'test-sw-24',
            rackId: 'rack-idf',
            startU: 10,
            uHeight: 1,
            face: 'front',
            customLabel: 'IDF-EDGE-01',
          },
        ],
      },
    ],
    cables: [
      {
        id: 'cbl-patch-1',
        from: { rackId: 'rack-mdf', deviceInstanceId: 'dev-sw-mdf', portId: 'p1', face: 'front' },
        to: { rackId: 'rack-mdf', deviceInstanceId: 'dev-pp-mdf', portId: 'pt1', face: 'front' },
        color: '#2563eb',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5,
      },
      {
        id: 'cbl-trunk-1',
        from: {
          rackId: 'rack-mdf',
          deviceInstanceId: 'dev-pp-mdf',
          portId: 'rear_pt1',
          face: 'rear',
        },
        to: { rackId: 'rack-idf', deviceInstanceId: 'dev-sw-idf', portId: 'p1', face: 'front' },
        color: '#00d2ff',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 18.0,
      },
    ],
    customCatalog: TEST_CATALOG,
  };
}

describe('ContextualInspector & VirtualizedCableSchedule', () => {
  beforeEach(() => {
    useI18nStore.getState().setLocale('tr');
    useHistoryStore.getState().clearHistory();
    useSelectionStore.getState().clearSelection();
    useSelectionStore.getState().setActiveRack('rack-mdf');
    engineBridge.clear();
    syncCustomCatalog(TEST_CATALOG);
    useProjectStore.getState().setProject(createBaseProject());
  });

  afterEach(() => {
    cleanup();
    engineBridge.clear();
  });

  it('numbers new runs around imported IDs and searches old IDs by short and full labels', () => {
    const next = cableNumbering(new Map([['CBL-001',true],['CBL-003',true]]));
    expect([next(),next()]).toEqual(['CBL-002','CBL-004']);
    const raw = 'cbl-1797111111111-17';
    const project = createBaseProject();
    project.cables[0]!.id = raw;
    useProjectStore.getState().setProject(project);
    render(<VirtualizedCableSchedule/>);
    expect(cableLabel(raw)).not.toBe(raw);
    expect(cableLabel('MDF-UPLINK-CORE-A-001')).toBe('MDF-UPLINK-CORE-A-001');
    for (const value of [raw,cableLabel(raw),'U10']) {
      fireEvent.change(screen.getByLabelText('Kablo ara'),{target:{value}});
      expect(screen.getByText(cableLabel(raw))).toHaveAttribute('title',raw);
    }
  });

  it('opens Smart Patch for the selected link without changing the existing circuit', () => {
    useSelectionStore.getState().select('cable','cbl-patch-1');
    let source = '';
    engineBridge.on('cabling:smart',({cable})=>{ source=cable?.id??''; });
    render(<ContextualInspector/>);
    fireEvent.click(screen.getByRole('button',{name:'Bağla'}));
    expect(source).toBe('cbl-patch-1');
    expect(useProjectStore.getState().getCableById(source)).toBeDefined();
    expect(screen.getByRole('button',{name:/kabin mühendislik özeti/i})).toHaveAttribute('aria-expanded','false');
  });

  it('edits device customLabel and traces multi-hop port circuit cleanly', () => {
    useSelectionStore.getState().select('device', 'dev-sw-mdf');

    render(<ContextualInspector />);

    expect(screen.getByTestId('device-inspector')).toBeInTheDocument();
    expect(screen.getByText('Test Catalyst 9300-24P')).toBeInTheDocument();
    expect(screen.getByText('U10..U10')).toBeInTheDocument();

    // Edit customLabel
    const labelInput = screen.getByLabelText('Özel Etiket') as HTMLInputElement;
    expect(labelInput.value).toBe('MDF-CORE-01');
    fireEvent.change(labelInput, { target: { value: 'MDF-CORE-RENAMED' } });
    expect(useProjectStore.getState().getDeviceById('dev-sw-mdf')?.customLabel).toBe(
      'MDF-CORE-RENAMED'
    );

    // Check port occupancy badges
    const port1Row = screen.getByTestId('inspector-port-front-p1');
    expect(within(port1Row).getByText('Dolu')).toBeInTheDocument();
    const port2Row = screen.getByTestId('inspector-port-front-p2');
    expect(within(port2Row).getByText('Boş')).toBeInTheDocument();

    // Trace occupied port p1 -> PP front -> PP rear pass-through -> IDF switch
    fireEvent.click(within(port1Row).getByRole('button', { name: /portu izle/i }));

    const traceResult = screen.getByTestId('circuit-trace-result');
    expect(traceResult).toBeInTheDocument();
    expect(within(traceResult).getByText('tamamlandı')).toBeInTheDocument();
    expect(within(traceResult).getByText('Kabinler Arası')).toBeInTheDocument();
    expect(within(traceResult).getAllByTestId('circuit-trace-hop')).toHaveLength(3);
    expect(within(traceResult).getByText(/19\.5m/)).toBeInTheDocument();

    // Remove device dispatches RemoveDeviceCommand
    fireEvent.click(screen.getByRole('button', { name: /kaldır/i }));
    expect(useProjectStore.getState().getDeviceById('dev-sw-mdf')).toBeUndefined();
    expect(useHistoryStore.getState().canUndo).toBe(true);
  });

  it('inspects selected cable, traces circuit path, and removes cable via RemoveCableCommand', () => {
    useSelectionStore.getState().select('cable', 'cbl-patch-1');

    render(<ContextualInspector />);

    const cableInspector = screen.getByTestId('cable-inspector');
    expect(cableInspector).toBeInTheDocument();
    expect(within(cableInspector).getByText('cbl-patch-1')).toBeInTheDocument();
    expect(within(cableInspector).getByText('1.5 m')).toBeInTheDocument();

    // Live trace shows full 3-hop path across patch panel to IDF
    const traceResult = screen.getByTestId('circuit-trace-result');
    expect(within(traceResult).getAllByTestId('circuit-trace-hop')).toHaveLength(3);
    expect(within(traceResult).getByText(/cbl-trunk-1/)).toBeInTheDocument();

    // Disconnect cable via RemoveCableCommand
    fireEvent.click(within(cableInspector).getByRole('button', { name: /^kes$/i }));
    expect(useProjectStore.getState().getCableById('cbl-patch-1')).toBeUndefined();
    expect(useSelectionStore.getState().selectedId).toBeNull();
    expect(useHistoryStore.getState().canUndo).toBe(true);
  });

  it('detects depth and power issues in engineering panel and selects affected device on click', () => {
    // Mount an oversized, high-wattage server into rack-mdf (1000mm depth, 2000W PDU)
    useProjectStore.getState().mutate((draft) => {
      draft.racks[0]!.devices.push({
        instanceId: 'dev-deep-1',
        catalogId: 'test-deep-server',
        rackId: 'rack-mdf',
        startU: 20,
        uHeight: 4,
        face: 'front',
        customLabel: 'OVERFLOW-SRV-01',
      });
    });

    const panEvents: Array<{ worldX: number; worldY: number }> = [];
    const unsub = engineBridge.on('camera:pan-to', (payload) => {
      panEvents.push({ worldX: payload.worldX, worldY: payload.worldY });
    });

    render(<ContextualInspector />);

    // Power budget should show CRITICAL (400W + 2200W = 2600W > 2000W PDU)
    const powerPanel = screen.getByTestId('rack-power-budget');
    expect(within(powerPanel).getByText('2600 W')).toBeInTheDocument();
    expect(screen.getByTestId('power-status-badge')).toHaveTextContent('KRİTİK');

    // Depth overflow issue detected & clicking it selects device and emits camera:pan-to
    const engToggle = screen.getByRole('button', { name: /kabin mühendislik özeti/i });
    expect(engToggle).toHaveAttribute('aria-expanded', 'true');
    const errorFilterBtn = screen.getByRole('button', { name: 'hata' });
    expect(errorFilterBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(errorFilterBtn);
    expect(errorFilterBtn).toHaveAttribute('aria-pressed', 'true');

    const depthIssueBtn = screen.getByTestId('engineering-issue-DEPTH_OVERFLOW');
    expect(depthIssueBtn).toBeInTheDocument();
    fireEvent.click(depthIssueBtn);

    expect(useSelectionStore.getState().selectedType).toBe('device');
    expect(useSelectionStore.getState().selectedId).toBe('dev-deep-1');
    expect(panEvents.length).toBe(1);

    unsub();
  });

  it('virtualizes 5,000 cables (<= 40 DOM rows), filters by search/category, selects and deletes', () => {
    const project = createBaseProject();
    const massiveCables: CableRun[] = [];
    for (let i = 0; i < 5000; i++) {
      massiveCables.push({
        id: `cbl-${String(i + 1).padStart(4, '0')}`,
        from: {
          rackId: 'rack-mdf',
          deviceInstanceId: 'dev-sw-mdf',
          portId: `p${i + 1}`,
          face: 'front',
        },
        to: {
          rackId: i === 4242 ? 'rack-idf' : 'rack-mdf',
          deviceInstanceId: i === 4242 ? 'dev-sw-idf' : 'dev-pp-mdf',
          portId: i === 4242 ? 'p2' : `pt${i + 1}`,
          face: 'front',
        },
        color: i % 5 === 0 ? '#facc15' : '#2563eb',
        category: i % 5 === 0 ? 'fiber' : 'copper',
        routingStyle: 'structured',
        lengthMeters: 2,
      });
    }
    project.cables = massiveCables;
    useProjectStore.getState().setProject(project);

    const onSelectCable = vi.fn();
    const selectedEvents: Array<string | null> = [];
    const unsub = engineBridge.on('cable:select', ({ cableId }) => {
      selectedEvents.push(cableId);
    });

    render(
      <VirtualizedCableSchedule
        onSelectCable={onSelectCable}
        itemHeight={64}
        viewportHeight={480}
      />
    );

    // Count shows 5000 / 5000
    expect(screen.getByTestId('cable-schedule-count')).toHaveTextContent('5000 / 5000');

    // Windowed DOM renders <= 40 rows (far fewer than 5,000)
    const initialRows = screen.getAllByTestId('cable-schedule-row');
    expect(initialRows.length).toBeGreaterThan(0);
    expect(initialRows.length).toBeLessThanOrEqual(40);

    // Scroll down still keeps rendered rows <= 40
    const scrollBox = screen.getByTestId('cable-schedule-scroll');
    fireEvent.scroll(scrollBox, { target: { scrollTop: 6400 } });
    const scrolledRows = screen.getAllByTestId('cable-schedule-row');
    expect(scrolledRows.length).toBeLessThanOrEqual(40);

    // Search filter by rack name / cable ID finds cbl-4243 (index 4242 -> rack-idf "IDF Floor 2")
    const searchInput = screen.getByLabelText('Kablo ara');
    fireEvent.change(searchInput, { target: { value: 'IDF Floor 2' } });

    const filteredRows = screen.getAllByTestId('cable-schedule-row');
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]).toHaveAttribute('data-cable-id', 'cbl-4243');

    // Clear search and test category pill filter + aria-pressed
    fireEvent.change(searchInput, { target: { value: '' } });
    const fiberBtn = screen.getByRole('button', { name: 'Fiber' });
    expect(fiberBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(fiberBtn);
    expect(fiberBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('cable-schedule-count')).toHaveTextContent('1000 / 5000');

    // Click first visible row selects cable & emits cable:select
    const firstRow = screen.getAllByTestId('cable-schedule-row')[0]!;
    const targetCableId = firstRow.getAttribute('data-cable-id')!;
    fireEvent.click(firstRow);

    expect(useSelectionStore.getState().selectedType).toBe('cable');
    expect(useSelectionStore.getState().selectedId).toBe(targetCableId);
    expect(onSelectCable).toHaveBeenCalledWith(targetCableId);
    expect(selectedEvents).toContain(targetCableId);

    // Keyboard Enter on a row also selects it
    const thirdRow = screen.getAllByTestId('cable-schedule-row')[2]!;
    const thirdCableId = thirdRow.getAttribute('data-cable-id')!;
    expect(thirdRow).toHaveAttribute('tabIndex', '0');
    fireEvent.keyDown(thirdRow, { key: 'Enter' });
    expect(useSelectionStore.getState().selectedId).toBe(thirdCableId);

    // Re-select first row before testing delete stopPropagation
    fireEvent.click(firstRow);

    // Delete button dispatches RemoveCableCommand without triggering row selection on another row
    const secondRow = screen.getAllByTestId('cable-schedule-row')[1]!;
    const secondCableId = secondRow.getAttribute('data-cable-id')!;
    const deleteBtn = within(secondRow).getByRole('button', {
      name: `Kabloyu kaldır: ${secondCableId}`,
    });
    fireEvent.click(deleteBtn);

    expect(useProjectStore.getState().getCableById(secondCableId)).toBeUndefined();
    expect(useProjectStore.getState().project.cables).toHaveLength(4999);
    // Selection remained on first row (stopPropagation prevented selecting secondCableId)
    expect(useSelectionStore.getState().selectedId).toBe(targetCableId);

    unsub();
  });

  it('renders GroupRouteControls for selected cable groups and bulk-applies standard lengths in VirtualizedCableSchedule', () => {
    const project = createBaseProject();
    project.cables.push({
      id: 'cbl-patch-2',
      from: { rackId: 'rack-mdf', deviceInstanceId: 'dev-sw-mdf', portId: 'p2', face: 'front' },
      to: { rackId: 'rack-mdf', deviceInstanceId: 'dev-pp-mdf', portId: 'pt2', face: 'front' },
      color: '#2563eb',
      category: 'copper',
      routingStyle: 'structured',
      lengthMeters: 1.2,
    });
    useProjectStore.getState().setProject(project);
    useSelectionStore.getState().selectGroup('cable', ['cbl-patch-1', 'cbl-patch-2']);

    const { unmount } = render(<ContextualInspector />);
    const groupControls = screen.getByTestId('group-route-controls');
    expect(groupControls).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Grup yan kanalı'), { target: { value: 'right' } });
    expect(useProjectStore.getState().getCableById('cbl-patch-1')?.ductSide).toBe('right');
    expect(useProjectStore.getState().getCableById('cbl-patch-2')?.ductSide).toBe('right');

    fireEvent.click(within(groupControls).getByRole('button', { name: /standart uzunlukları uygula/i }));
    expect(useProjectStore.getState().getCableById('cbl-patch-1')?.purchaseLengthMeters).toBe(1.5);
    expect(useProjectStore.getState().getCableById('cbl-patch-2')?.purchaseLengthMeters).toBe(1.5);
    unmount();

    // Verify VirtualizedCableSchedule summary bar + one-click standard lengths apply on remaining cables
    render(<VirtualizedCableSchedule itemHeight={64} viewportHeight={480} />);
    const summaryBar = screen.getByTestId('schedule-stock-lengths');
    expect(summaryBar).toBeInTheDocument();
    const applyBtn = within(summaryBar).getByRole('button', { name: /standart uygula/i });
    fireEvent.click(applyBtn);
    expect(useProjectStore.getState().getCableById('cbl-trunk-1')?.purchaseLengthMeters).toBe(20);
  });
});
