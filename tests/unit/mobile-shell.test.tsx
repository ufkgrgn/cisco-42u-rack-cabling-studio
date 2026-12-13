import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FieldMobileShell } from '../../src/app/shells/FieldMobileShell';
import { MobileRackList } from '../../src/app/mobile/MobileRackList';
import { MobilePortTrace } from '../../src/app/mobile/MobilePortTrace';
import { MobileQuickPatch } from '../../src/app/mobile/MobileQuickPatch';
import { MobileQrScanner } from '../../src/app/mobile/MobileQrScanner';
import { useProjectStore } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import { useHistoryStore } from '../../src/core/state/historyStore';
import { useI18nStore } from '../../src/app/i18n';
import {
  ObservationRecordSchema,
  ProjectSchemaV3,
  type ProjectV3,
} from '../../src/core/persistence/schemas';

function createFieldTestProject(): ProjectV3 {
  const now = '2026-12-11T10:00:00.000Z';
  return ProjectSchemaV3.parse({
    schemaVersion: 3,
    id: 'proj-field-test',
    name: 'Saha Test Veri Merkezi',
    metadata: {
      createdAt: now,
      updatedAt: now,
      author: 'Field Engineer',
      generator: 'RackStudio v4',
    },
    activeRackId: 'rack-mdf',
    racks: [
      {
        id: 'rack-mdf',
        name: 'MDF Kabin A1',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 0,
        devices: [
          {
            instanceId: 'dev-mdf-sw',
            catalogId: 'cisco-catalyst-9300-48p',
            rackId: 'rack-mdf',
            startU: 10,
            uHeight: 1,
            face: 'front',
            customLabel: 'MDF Core Switch',
            hostname: 'mdf-sw-01',
            assetTag: 'AST-MDF-01',
          },
          {
            instanceId: 'dev-mdf-pp',
            catalogId: 'patch-cat6a-24-stp',
            rackId: 'rack-mdf',
            startU: 40,
            uHeight: 1,
            face: 'front',
            customLabel: 'MDF Patch Panel P01',
            assetTag: 'AST-PP-01',
          },
          {
            instanceId: 'dev-mdf-odf',
            catalogId: 'fiber-odf-24-om4',
            rackId: 'rack-mdf',
            startU: 38,
            uHeight: 1,
            face: 'front',
            customLabel: 'MDF Fiber ODF',
            assetTag: 'AST-ODF-01',
          },
        ],
      },
      {
        id: 'rack-idf',
        name: 'IDF Kabin B2',
        totalU: 24,
        widthMm: 600,
        depthMm: 800,
        maxLoadKg: 600,
        positionX: 1200,
        devices: [
          {
            instanceId: 'dev-idf-sw',
            catalogId: 'cisco-catalyst-9300-48p',
            rackId: 'rack-idf',
            startU: 18,
            uHeight: 1,
            face: 'front',
            customLabel: 'IDF Access Switch',
            hostname: 'idf-sw-24',
            assetTag: 'AST-IDF-24',
          },
        ],
      },
    ],
    cables: [
      {
        id: 'cable-mdf-to-pp',
        from: {
          rackId: 'rack-mdf',
          deviceInstanceId: 'dev-mdf-sw',
          portId: 'port_1',
          face: 'front',
        },
        to: {
          rackId: 'rack-mdf',
          deviceInstanceId: 'dev-mdf-pp',
          portId: 'pt_1',
          face: 'front',
        },
        color: '#2563eb',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5,
      },
      {
        id: 'cable-pp-to-idf',
        from: {
          rackId: 'rack-mdf',
          deviceInstanceId: 'dev-mdf-pp',
          portId: 'rear_pt_1',
          face: 'rear',
        },
        to: {
          rackId: 'rack-idf',
          deviceInstanceId: 'dev-idf-sw',
          portId: 'port_24',
          face: 'front',
        },
        color: '#10b981',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 12.0,
      },
    ],
    customCatalog: {},
    observations: [],
  });
}

describe('Phase 3 Wave 1: FieldMobileShell & Mobile Companion', () => {
  beforeEach(() => {
    if (typeof window.localStorage?.clear === 'function') {
      window.localStorage.clear();
    }
    useI18nStore.getState().setLocale('tr');
    useHistoryStore.getState().clearHistory();
    useSelectionStore.getState().clearSelection();
    useSelectionStore.getState().setActiveRack('rack-mdf');
    useProjectStore.getState().setProject(createFieldTestProject());
  });

  afterEach(() => {
    cleanup();
  });

  it('renders FieldMobileShell with 4-tab bottom navigation, 44px touch targets, and switches across all 4 tabs', () => {
    const onImportProject = vi.fn();
    const onExportProject = vi.fn();
    const onCycleTheme = vi.fn();

    render(
      <FieldMobileShell
        onImportProject={onImportProject}
        onExportProject={onExportProject}
        onCycleTheme={onCycleTheme}
      />
    );

    expect(screen.getByText('Saha Test Veri Merkezi')).toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByText(/MDF Kabin A1/)).toBeInTheDocument();

    const tablist = screen.getByRole('tablist', { name: 'Saha sekmeleri' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    expect(tabs.map((t) => t.textContent?.trim())).toEqual([
      'Kabinler',
      'İzle',
      'Yama & Not',
      'QR',
    ]);

    for (const tab of tabs) {
      expect(tab.className).toContain('min-h-[44px]');
    }

    // Active tab accessibility
    expect(screen.getByRole('tab', { name: 'Kabinler' })).toHaveAttribute('aria-current', 'page');

    // Header action callbacks
    fireEvent.click(screen.getByRole('button', { name: 'Proje içe aktar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Proje dışa aktar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tema değiştir' }));
    expect(onImportProject).toHaveBeenCalledTimes(1);
    expect(onExportProject).toHaveBeenCalledTimes(1);
    expect(onCycleTheme).toHaveBeenCalledTimes(1);

    // Switch through all 4 tabs
    fireEvent.click(screen.getByRole('tab', { name: 'İzle' }));
    expect(screen.getByRole('tab', { name: 'İzle' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByLabelText('Port devre izleme')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Yama & Not' }));
    expect(screen.getByRole('tab', { name: 'Yama & Not' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByLabelText('Hızlı yama ve saha gözlemi')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'QR' }));
    expect(screen.getByRole('tab', { name: 'QR' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByLabelText('QR ve varlık etiketi tarayıcı')).toBeInTheDocument();
  });

  it('orders rack devices top-to-bottom, displays power/U summary, and completes 3-tap multi-hop port trace', () => {
    render(<FieldMobileShell />);

    // Power & U summary from calculateRackPowerBudget (715W switch + 0W panels)
    expect(screen.getByText('3 / 42U')).toBeInTheDocument();
    expect(screen.getAllByText('715 W').length).toBeGreaterThanOrEqual(1);

    // Top-to-bottom ordering: U40 (Patch Panel) -> U38 (Fiber ODF) -> U10 (Core Switch)
    const deviceList = screen.getByRole('list', { name: 'Kabin cihazları' });
    const deviceButtons = within(deviceList).getAllByRole('button', { expanded: false });
    expect(deviceButtons[0]).toHaveTextContent('MDF Patch Panel P01');
    expect(deviceButtons[1]).toHaveTextContent('MDF Fiber ODF');
    expect(deviceButtons[2]).toHaveTextContent('MDF Core Switch');

    // Tap 1: Expand MDF Core Switch inline port drawer
    const switchBtn = screen.getByRole('button', { name: /MDF Core Switch/i });
    fireEvent.click(switchBtn);
    expect(switchBtn).toHaveAttribute('aria-expanded', 'true');

    // Port drawer shows occupied/free state
    expect(screen.getByText(/MDF Patch Panel P01 · P 1/)).toBeInTheDocument();

    // Tap 2: Trigger Trace on GE 1 (port_1)
    const traceBtn = screen.getByRole('button', { name: 'Portu izle: MDF Core Switch GE 1' });
    fireEvent.click(traceBtn);

    // Switches automatically to İzle tab and renders multi-hop chain including pass-through
    expect(screen.getByRole('tab', { name: 'İzle' })).toHaveAttribute('aria-current', 'page');
    const stepsList = screen.getByRole('list', { name: 'Devre izleme adımları' });

    // Hop 1: MDF Core Switch GE 1 -> MDF Patch Panel P 1
    expect(stepsList).toHaveTextContent('Hop 1');
    expect(stepsList).toHaveTextContent('MDF Core Switch');
    expect(stepsList).toHaveTextContent('GE 1');
    expect(stepsList).toHaveTextContent('#2563eb');

    // Hop 2: Patch Panel pass-through
    expect(stepsList).toHaveTextContent('Hop 2 [pass-through]');
    expect(stepsList).toHaveTextContent('MDF Patch Panel P01');

    // Hop 3: Patch Panel rear -> IDF Access Switch GE 24
    expect(stepsList).toHaveTextContent('Hop 3');
    expect(stepsList).toHaveTextContent('IDF Access Switch');
    expect(stepsList).toHaveTextContent('GE 24');
    expect(stepsList).toHaveTextContent('#10b981');

    // Total length (1.5m + 12.0m = 13.5 m) & inter-rack badge
    expect(screen.getByText('13.5 m')).toBeInTheDocument();
    expect(screen.getByText('Kabinler Arası')).toBeInTheDocument();
  });

  it('calls onTracePort(device.instanceId, port.id) directly from MobileRackList', () => {
    const onTracePort = vi.fn();
    render(<MobileRackList onTracePort={onTracePort} />);

    fireEvent.click(screen.getByRole('button', { name: /MDF Core Switch/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Portu izle: MDF Core Switch GE 1' }));

    expect(onTracePort).toHaveBeenCalledTimes(1);
    expect(onTracePort).toHaveBeenCalledWith('dev-mdf-sw', 'port_1');
  });

  it('MobileQuickPatch rejects incompatible media without adding cable, connects compatible ports via AddCableCommand, and saves canonical observations', () => {
    render(<MobileQuickPatch />);

    const initialCableCount = useProjectStore.getState().project.cables.length;

    // 1. Select incompatible ports: MDF Core Switch (RJ45) -> MDF Fiber ODF (LC)
    fireEvent.change(screen.getByLabelText('Kaynak cihaz'), {
      target: { value: 'dev-mdf-sw' },
    });
    fireEvent.change(screen.getByLabelText('Kaynak port'), {
      target: { value: 'front:port_2' },
    });
    fireEvent.change(screen.getByLabelText('Hedef cihaz'), {
      target: { value: 'dev-mdf-odf' },
    });
    fireEvent.change(screen.getByLabelText('Hedef port'), {
      target: { value: 'front:pt_1' },
    });

    // Live validatePortConnection shows error and Connect button is disabled
    const alertBox = screen.getByRole('alert');
    expect(alertBox).toHaveTextContent(/media mismatch/i);
    const connectBtn = screen.getByRole('button', { name: 'Bağla' });
    expect(connectBtn).toBeDisabled();
    expect(useProjectStore.getState().project.cables).toHaveLength(initialCableCount);

    // 2. Select compatible ports: MDF Core Switch (port_2 RJ45) -> MDF Patch Panel P01 (pt_2 RJ45)
    fireEvent.change(screen.getByLabelText('Hedef cihaz'), {
      target: { value: 'dev-mdf-pp' },
    });
    fireEvent.change(screen.getByLabelText('Hedef port'), {
      target: { value: 'front:pt_2' },
    });

    expect(screen.getByRole('status')).toHaveTextContent(/Uyumlu bağlantı/i);
    expect(connectBtn).toBeEnabled();

    fireEvent.click(connectBtn);

    const updatedProject = useProjectStore.getState().project;
    expect(updatedProject.cables).toHaveLength(initialCableCount + 1);
    expect(useHistoryStore.getState().canUndo).toBe(true);
    const addedCable = updatedProject.cables[updatedProject.cables.length - 1]!;
    expect(addedCable.from.deviceInstanceId).toBe('dev-mdf-sw');
    expect(addedCable.from.portId).toBe('port_2');
    expect(addedCable.to.deviceInstanceId).toBe('dev-mdf-pp');
    expect(addedCable.to.portId).toBe('pt_2');

    // 3. Append a structured field observation
    fireEvent.change(screen.getByLabelText('Gözlem cihazı'), {
      target: { value: 'dev-mdf-sw' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hasarlı' }));
    fireEvent.change(screen.getByLabelText('Saha gözlem notu'), {
      target: { value: 'Port 2 mandalı gevşek, değiştirildi.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gözlemi Kaydet' }));

    const postObsProject = useProjectStore.getState().project;
    expect(postObsProject.observations).toHaveLength(1);
    const savedObs = postObsProject.observations![0]!;
    expect(ObservationRecordSchema.safeParse(savedObs).success).toBe(true);
    expect(ProjectSchemaV3.safeParse(postObsProject).success).toBe(true);
    expect(savedObs.note).toBe('Port 2 mandalı gevşek, değiştirildi.');
    expect((savedObs as Record<string, unknown>)['status']).toBe('damaged');
    expect((savedObs as Record<string, unknown>)['deviceInstanceId']).toBe('dev-mdf-sw');
  });

  it('MobileQrScanner resolves assetTag/instanceId, navigates to rack or trace view, and toggles Read-Only 2D Preview modal', () => {
    render(
      <FieldMobileShell
        initialTab="qr"
        renderPreview={() => <div data-testid="readonly-2d-preview">2D Önizleme İçeriği</div>}
      />
    );

    const searchInput = screen.getByLabelText('QR veya varlık etiketi ara');

    // Resolve by assetTag AST-IDF-24 -> open trace view
    fireEvent.change(searchInput, { target: { value: 'AST-IDF-24' } });
    expect(screen.getByText('IDF Access Switch')).toBeInTheDocument();
    expect(screen.getByText(/Varlık:\s*AST-IDF-24/)).toBeInTheDocument();

    // Open Read-Only 2D Preview modal and verify Escape closes it
    fireEvent.click(screen.getByRole('button', { name: /Salt Okunur 2D Önizleme/i }));
    expect(screen.getByRole('dialog', { name: 'Salt Okunur 2D Önizleme' })).toBeInTheDocument();
    expect(screen.getByTestId('readonly-2d-preview')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Salt Okunur 2D Önizleme' })).not.toBeInTheDocument();

    // Navigate to trace from resolved QR result
    fireEvent.click(screen.getByRole('button', { name: 'Port İzle' }));
    expect(screen.getByRole('tab', { name: 'İzle' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('list', { name: 'Devre izleme adımları' })).toHaveTextContent(
      'IDF Access Switch'
    );

    // Switch back to QR, resolve by instanceId dev-mdf-sw, and open in rack list
    fireEvent.click(screen.getByRole('tab', { name: 'QR' }));
    fireEvent.change(screen.getByLabelText('QR veya varlık etiketi ara'), {
      target: { value: 'dev-mdf-sw' },
    });
    expect(screen.getByText('MDF Core Switch')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Kabinde Aç' }));

    expect(screen.getByRole('tab', { name: 'Kabinler' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /MDF Core Switch/i, expanded: true })).toBeInTheDocument();
  });

  it('MobilePortTrace renders searchable picker and empty/open states cleanly', () => {
    render(<MobilePortTrace selectedDeviceId="dev-mdf-sw" selectedPortId="port_10" />);

    expect(screen.getByText('Bağlantı Yok')).toBeInTheDocument();
    expect(screen.getByText(/No cable connected/i)).toBeInTheDocument();

    // Search filters devices
    fireEvent.change(screen.getByLabelText('Cihaz veya etiket ara'), {
      target: { value: 'IDF' },
    });
    const deviceSelect = screen.getByLabelText('İzlenecek cihaz') as HTMLSelectElement;
    expect(deviceSelect.options).toHaveLength(1);
    expect(deviceSelect.options[0]!.text).toContain('IDF Access Switch');
  });

  it('MobileQrScanner supports direct callbacks independently', () => {
    const onNavigateToRackDevice = vi.fn();
    const onNavigateToTrace = vi.fn();
    render(
      <MobileQrScanner
        onNavigateToRackDevice={onNavigateToRackDevice}
        onNavigateToTrace={onNavigateToTrace}
      />
    );

    fireEvent.change(screen.getByLabelText('QR veya varlık etiketi ara'), {
      target: { value: '{"kind":"device","id":"dev-mdf-pp"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kabinde Aç' }));
    expect(onNavigateToRackDevice).toHaveBeenCalledWith('rack-mdf', 'dev-mdf-pp');
  });
});
