import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PortInteractionController } from '../../src/engine/interaction/PortInteractionController';
import { SceneGraph } from '../../src/engine/scene/SceneGraph';
import { LODTier } from '../../src/engine/scene/types';
import { EngineBridge } from '../../src/engine/bridge/EngineBridge';
import { PixiCanvas, buildCableRouteInput } from '../../src/engine/canvas/PixiCanvas';
import type { CableWorkerClient } from '../../src/engine/cabling/cableWorkerClient';
import type { PackedCableGeometry } from '../../src/engine/cabling/types';
import { routeCablesPacked } from '../../src/engine/cabling/cableRouter';
import { buildWorldGeometryIndex, makePortKey } from '../../src/engine/spatial/worldGeometry';
import { useProjectStore } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import { useHistoryStore } from '../../src/core/state/historyStore';
import type {
  CableEndpoint,
  CableRun,
  DeviceCatalogItem,
  ProjectModel,
  RackModel,
} from '../../src/core/types';

function createTestCatalog(): Map<string, DeviceCatalogItem> {
  return new Map<string, DeviceCatalogItem>([
    [
      'test-switch-24',
      {
        id: 'test-switch-24',
        name: 'Test 24-Port Switch + 4 SFP+',
        category: 'switch',
        u: 1,
        manufacturer: 'TestVendor',
        ports: [
          ...Array.from({ length: 8 }, (_, i) => ({
            id: `ge${i + 1}`,
            name: `Gi1/0/${i + 1}`,
            type: 'rj45' as const,
            speed: '1G',
          })),
          ...Array.from({ length: 4 }, (_, i) => ({
            id: `sfp${i + 1}`,
            name: `Te1/1/${i + 1}`,
            type: 'sfp+' as const,
            speed: '10G',
          })),
        ],
      },
    ],
    [
      'test-patch-24',
      {
        id: 'test-patch-24',
        name: 'Test 24-Port Copper Patch Panel',
        category: 'patch-panel',
        u: 1,
        manufacturer: 'TestVendor',
        ports: Array.from({ length: 8 }, (_, i) => ({
          id: `p${i + 1}`,
          name: `Port ${i + 1}`,
          type: 'rj45' as const,
          speed: '1G',
        })),
      },
    ],
    [
      'test-odf-12',
      {
        id: 'test-odf-12',
        name: 'Test Fiber ODF 12x LC',
        category: 'fiber',
        u: 1,
        manufacturer: 'TestVendor',
        ports: Array.from({ length: 6 }, (_, i) => ({
          id: `lc${i + 1}`,
          name: `LC ${i + 1}`,
          type: 'lc' as const,
          speed: '10G',
        })),
      },
    ],
    [
      'test-organizer-1u',
      {
        id: 'test-organizer-1u',
        name: 'Test 1U Metal-Ring Organizer',
        category: 'organizer',
        u: 1,
        manufacturer: 'TestVendor',
        ports: [],
      },
    ],
    [
      'test-dring-1u',
      {
        id: 'organizer-dring-test',
        name: 'Test 1U D-Ring Organizer',
        category: 'organizer',
        u: 1,
        manufacturer: 'TestVendor',
        modelTag: '1U 5x D-RING ORGANIZER',
        ports: [],
      },
    ],
  ]);
}

type StoreProject = Parameters<ReturnType<typeof useProjectStore.getState>['setProject']>[0];

function loadProject(project: ProjectModel): void {
  useProjectStore.getState().setProject(project as unknown as StoreProject);
}

function createTestProject(cables: CableRun[] = []): ProjectModel {
  const racks: RackModel[] = [
    {
      id: 'rack-1',
      name: 'Rack 1',
      totalU: 42,
      widthMm: 600,
      depthMm: 1000,
      maxLoadKg: 1000,
      positionX: 0,
      devices: [
        {
          instanceId: 'sw-1',
          catalogId: 'test-switch-24',
          rackId: 'rack-1',
          startU: 10,
          uHeight: 1,
          face: 'front',
        },
        {
          instanceId: 'pp-1',
          catalogId: 'test-patch-24',
          rackId: 'rack-1',
          startU: 20,
          uHeight: 1,
          face: 'front',
        },
        {
          instanceId: 'odf-1',
          catalogId: 'test-odf-12',
          rackId: 'rack-1',
          startU: 30,
          uHeight: 1,
          face: 'front',
        },
      ],
    },
    {
      id: 'rack-2',
      name: 'Rack 2',
      totalU: 42,
      widthMm: 600,
      depthMm: 1000,
      maxLoadKg: 1000,
      positionX: 754,
      devices: [
        {
          instanceId: 'sw-2',
          catalogId: 'test-switch-24',
          rackId: 'rack-2',
          startU: 10,
          uHeight: 1,
          face: 'front',
        },
      ],
    },
  ];

  return {
    schemaVersion: 3,
    id: 'proj-interaction-test',
    name: 'Interaction Test Project',
    metadata: {
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
      author: 'engine-interaction-test',
      generator: 'vitest',
    },
    activeRackId: 'rack-1',
    racks,
    cables,
    customCatalog: {},
  };
}

describe('Phase 2 Wave 2: PortInteractionController & SceneGraph Cable Integration', () => {
  const catalog = createTestCatalog();
  let bridge: EngineBridge;

  beforeEach(() => {
    bridge = EngineBridge.getInstance();
    bridge.clear();
    useSelectionStore.getState().clearSelection();
    useSelectionStore.getState().setHoveredPort(null);
    useSelectionStore.getState().cancelConnection();
    useHistoryStore.getState().clearHistory();
  });

  afterEach(() => {
    bridge.clear();
  });

  describe('PortInteractionController', () => {
    it('reindexes a moved device across racks while retaining untouched port geometry', () => {
      const controller = new PortInteractionController({ bridge });
      const [source] = createTestProject().racks;
      const destination: RackModel = { ...source!, id: 'rack-2', devices: [] };
      const untouched: RackModel = { ...source!, id: 'rack-3', devices: [
        { ...source!.devices[0]!, instanceId: 'stable-sw', rackId: 'rack-3' },
      ] };
      const before = controller.rebuildPortIndex([destination, source!, untouched], catalog);
      const movingPort = makePortKey('sw-1', 'ge1');
      const stablePort = makePortKey('stable-sw', 'ge1');
      const oldPort = before.portsByKey.get(movingPort)!;
      const stable = before.portsByKey.get(stablePort);

      const [device, ...otherDevices] = source!.devices;
      const after = controller.rebuildPortIndex([
        { ...destination, devices: [{ ...device!, rackId: destination.id }] },
        { ...source!, devices: otherDevices },
        untouched,
      ], catalog);

      const port = after.portsByKey.get(movingPort)!;
      expect(after.portsByKey.get(stablePort)).toBe(stable);
      expect(port.rackId).toBe(destination.id);
      expect(controller.hasPortAt(oldPort.x, oldPort.y, 1)).toBe(false);
      expect(controller.hasPortAt(port.x, port.y, 1)).toBe(true);
      controller.dispose();
    });
    it('prioritizes O(log N) port hover over cable hover and emits zero duplicate spam', () => {
      const existingCable: CableRun = {
        id: 'cbl-existing-1',
        from: { rackId: 'rack-1', deviceInstanceId: 'sw-1', portId: 'ge1', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'pp-1', portId: 'p1', face: 'front' },
        color: '#2563eb',
        category: 'copper',
        routingStyle: 'structured',
      };

      const project = createTestProject([existingCable]);
      loadProject(project);

      const onHighlight = vi.fn();
      const controller = new PortInteractionController({
        bridge,
        callbacks: { onCableHighlightChange: onHighlight },
      });

      const geometry = controller.rebuildPortIndex(project.racks, catalog, 'front');
      const routeInput = buildCableRouteInput(geometry, project.cables);
      const packed = routeCablesPacked(routeInput);
      controller.rebuildCableIndex(packed);

      const portHovers: Array<CableEndpoint | null> = [];
      const cableHovers: Array<string | null> = [];
      bridge.on('port:hover', (e) => portHovers.push(e.endpoint));
      bridge.on('cable:hover', (e) => cableHovers.push(e.cableId));

      // 1. Pick a midpoint along the cable duct segment (away from any port)
      const vOffset = packed.vertexOffsets[0]!;
      const vCount = packed.vertexCounts[0]!;
      const midVertex = vOffset + Math.floor(vCount / 2);
      const cableMidX = packed.vertices[midVertex * 2]!;
      const cableMidY = packed.vertices[midVertex * 2 + 1]!;

      const res1 = controller.handlePointerMove(cableMidX, cableMidY, 1.0);
      expect(res1.hoveredPort).toBeNull();
      expect(res1.hoveredCableId).toBe('cbl-existing-1');
      expect(cableHovers).toEqual(['cbl-existing-1']);
      expect(onHighlight).toHaveBeenLastCalledWith('cbl-existing-1', null);

      // Repeated hover over same cable must NOT emit duplicate events
      controller.handlePointerMove(cableMidX, cableMidY, 1.0);
      controller.handlePointerMove(cableMidX + 0.5, cableMidY, 1.0);
      expect(cableHovers).toHaveLength(1);

      // 2. Move directly onto the port where the cable starts -> port MUST take priority
      const portPos = geometry.portsByKey.get(makePortKey('sw-1', 'ge1'))!;
      const res2 = controller.handlePointerMove(portPos.x, portPos.y, 1.0);
      expect(res2.hoveredPort).toEqual({
        rackId: 'rack-1',
        deviceInstanceId: 'sw-1',
        portId: 'ge1',
        face: 'front',
      });
      expect(res2.hoveredCableId).toBeNull();
      expect(cableHovers).toEqual(['cbl-existing-1', null]);
      expect(portHovers).toHaveLength(1);
      expect(portHovers[0]?.portId).toBe('ge1');

      // Repeated hover over same port must NOT emit duplicate events
      controller.handlePointerMove(portPos.x, portPos.y, 1.0);
      controller.handlePointerMove(portPos.x + 1, portPos.y, 1.0);
      expect(portHovers).toHaveLength(1);

      // 3. Move to empty space far away -> clears port hover once, no spam on repeats
      controller.handlePointerMove(-500, -500, 1.0);
      controller.handlePointerMove(-510, -510, 1.0);
      expect(portHovers).toHaveLength(2);
      expect(portHovers[1]).toBeNull();
      expect(cableHovers).toHaveLength(2);

      controller.dispose();
    });

    it('selects a cable on click and updates selection store + highlight callback', () => {
      const existingCable: CableRun = {
        id: 'cbl-select-me',
        from: { rackId: 'rack-1', deviceInstanceId: 'sw-1', portId: 'ge2', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'pp-1', portId: 'p2', face: 'front' },
        color: '#10b981',
        category: 'copper',
        routingStyle: 'structured',
      };

      const project = createTestProject([existingCable]);
      loadProject(project);

      const onHighlight = vi.fn();
      const selectedEvents: Array<string | null> = [];
      bridge.on('cable:select', (e) => selectedEvents.push(e.cableId));

      const controller = new PortInteractionController({
        bridge,
        callbacks: { onCableHighlightChange: onHighlight },
      });
      const geometry = controller.rebuildPortIndex(project.racks, catalog, 'front');
      const packed = routeCablesPacked(buildCableRouteInput(geometry, project.cables));
      controller.rebuildCableIndex(packed);

      const vOffset = packed.vertexOffsets[0]!;
      const vCount = packed.vertexCounts[0]!;
      const midVertex = vOffset + Math.floor(vCount / 2);
      const midX = packed.vertices[midVertex * 2]!;
      const midY = packed.vertices[midVertex * 2 + 1]!;

      const downRes = controller.handlePointerDown(midX, midY, 1.0);
      expect(downRes.action).toBe('cable-select');
      expect(downRes.cableId).toBe('cbl-select-me');
      expect(useSelectionStore.getState().selectedType).toBe('cable');
      expect(useSelectionStore.getState().selectedId).toBe('cbl-select-me');
      expect(selectedEvents).toEqual(['cbl-select-me']);
      expect(onHighlight).toHaveBeenLastCalledWith(null, 'cbl-select-me');

      controller.dispose();
    });

    it('creates valid copper and fiber cables via 2-click workflow dispatching AddCableCommand', () => {
      const project = createTestProject([]);
      loadProject(project);

      const clickedPorts: CableEndpoint[] = [];
      const pendingEvents: Array<CableEndpoint | null> = [];
      bridge.on('port:click', (e) => clickedPorts.push(e.endpoint));
      bridge.on('cabling:pending', (e) => pendingEvents.push(e.from));

      const controller = new PortInteractionController({ bridge });
      const geometry = controller.rebuildPortIndex(project.racks, catalog, 'front');

      // --- 1. Valid Copper Connection: sw-1:ge1 -> pp-1:p1 ---
      const swGe1 = geometry.portsByKey.get(makePortKey('sw-1', 'ge1'))!;
      const ppP1 = geometry.portsByKey.get(makePortKey('pp-1', 'p1'))!;

      const click1 = controller.handlePointerDown(swGe1.x, swGe1.y, 1.0);
      expect(click1.action).toBe('pending');
      expect(controller.getPendingConnection()?.portId).toBe('ge1');
      expect(pendingEvents).toHaveLength(1);
      expect(pendingEvents[0]?.portId).toBe('ge1');

      const click2 = controller.handlePointerDown(ppP1.x, ppP1.y, 1.0);
      expect(click2.action).toBe('connected');
      expect(click2.cableId).toBeTruthy();
      expect(controller.getPendingConnection()).toBeNull();
      expect(clickedPorts).toHaveLength(2);
      expect(pendingEvents[1]).toBeNull();

      const cablesAfterCopper = useProjectStore.getState().project.cables;
      expect(cablesAfterCopper).toHaveLength(1);
      expect(cablesAfterCopper[0]?.category).toBe('copper');
      expect(cablesAfterCopper[0]?.from.portId).toBe('ge1');
      expect(cablesAfterCopper[0]?.to.portId).toBe('p1');

      // --- 2. Valid Fiber Connection: sw-1:sfp1 -> odf-1:lc1 (or sw-2:sfp1) ---
      const swSfp1 = geometry.portsByKey.get(makePortKey('sw-1', 'sfp1'))!;
      const odfLc1 = geometry.portsByKey.get(makePortKey('odf-1', 'lc1'))!;

      const click3 = controller.handlePointerDown(swSfp1.x, swSfp1.y, 1.0);
      expect(click3.action).toBe('pending');

      const click4 = controller.handlePointerDown(odfLc1.x, odfLc1.y, 1.0);
      expect(click4.action).toBe('connected');
      expect(controller.getPendingConnection()).toBeNull();

      const cablesAfterFiber = useProjectStore.getState().project.cables;
      expect(cablesAfterFiber).toHaveLength(2);
      expect(cablesAfterFiber[1]?.category).toBe('fiber');
      expect(cablesAfterFiber[1]?.from.portId).toBe('sfp1');
      expect(cablesAfterFiber[1]?.to.portId).toBe('lc1');

      // Verify undo works through HistoryStore because AddCableCommand was dispatched
      expect(useHistoryStore.getState().canUndo).toBe(true);
      const undoRes = useHistoryStore.getState().undo();
      expect(undoRes.success).toBe(true);
      expect(useProjectStore.getState().project.cables).toHaveLength(1);

      controller.dispose();
    });

    it('emits cabling:validation-error on invalid copper-to-fiber pairing and blocks cable creation', () => {
      const project = createTestProject([]);
      loadProject(project);

      const validationErrors: Array<{
        reason: string;
        code?: string;
        from: CableEndpoint;
        to: CableEndpoint;
      }> = [];
      bridge.on('cabling:validation-error', (e) => validationErrors.push(e));

      const controller = new PortInteractionController({ bridge });
      const geometry = controller.rebuildPortIndex(project.racks, catalog, 'front');

      const copperPort = geometry.portsByKey.get(makePortKey('sw-1', 'ge3'))!;
      const fiberPort = geometry.portsByKey.get(makePortKey('odf-1', 'lc2'))!;

      expect(controller.handlePointerDown(copperPort.x, copperPort.y, 1.0).action).toBe('pending');

      const errRes = controller.handlePointerDown(fiberPort.x, fiberPort.y, 1.0);
      expect(errRes.action).toBe('validation-error');
      expect(errRes.errorCode).toBe('MEDIA_MISMATCH');
      expect(validationErrors).toHaveLength(1);
      expect(validationErrors[0]?.code).toBe('MEDIA_MISMATCH');
      expect(validationErrors[0]?.from.portId).toBe('ge3');
      expect(validationErrors[0]?.to.portId).toBe('lc2');

      // No cable created & pending cleanly cleared
      expect(useProjectStore.getState().project.cables).toHaveLength(0);
      expect(controller.getPendingConnection()).toBeNull();

      controller.dispose();
    });

    it('cancels pending connection cleanly when clicking empty space', () => {
      const project = createTestProject([]);
      loadProject(project);

      const pendingEvents: Array<CableEndpoint | null> = [];
      bridge.on('cabling:pending', (e) => pendingEvents.push(e.from));

      const controller = new PortInteractionController({ bridge });
      const geometry = controller.rebuildPortIndex(project.racks, catalog, 'front');
      const portPos = geometry.portsByKey.get(makePortKey('sw-1', 'ge4'))!;

      expect(controller.handlePointerDown(portPos.x, portPos.y, 1.0).action).toBe('pending');
      expect(controller.getPendingConnection()?.portId).toBe('ge4');

      // Click empty space
      const clearRes = controller.handlePointerDown(-800, -800, 1.0);
      expect(clearRes.action).toBe('cleared');
      expect(controller.getPendingConnection()).toBeNull();
      expect(useSelectionStore.getState().pendingConnection).toBeNull();
      expect(pendingEvents).toHaveLength(2);
      expect(pendingEvents[1]).toBeNull();

      // Clicking empty space again when no pending exists is a no-op
      expect(controller.handlePointerDown(-800, -800, 1.0).action).toBe('none');
      expect(pendingEvents).toHaveLength(2);

      controller.dispose();
    });
  });

  describe('SceneGraph + CableBatchRenderer Integration', () => {
    it('wires cable geometry, frustum culling, LOD alpha transitions, O(1) highlights, and destroy()', () => {
      const cables: CableRun[] = [
        {
          id: 'cbl-r1-1',
          from: { rackId: 'rack-1', deviceInstanceId: 'sw-1', portId: 'ge1', face: 'front' },
          to: { rackId: 'rack-1', deviceInstanceId: 'pp-1', portId: 'p1', face: 'front' },
          color: '#2563eb',
          category: 'copper',
          routingStyle: 'structured',
        },
        {
          id: 'cbl-inter-1',
          from: { rackId: 'rack-1', deviceInstanceId: 'sw-1', portId: 'sfp1', face: 'front' },
          to: { rackId: 'rack-2', deviceInstanceId: 'sw-2', portId: 'sfp1', face: 'front' },
          color: '#facc15',
          category: 'fiber',
          routingStyle: 'structured',
        },
      ];

      const project = createTestProject(cables);
      const sceneGraph = new SceneGraph();
      sceneGraph.syncRacks(project.racks, catalog);

      expect(sceneGraph.cablingLayer.children).toContain(sceneGraph.cableBatchRenderer);

      const controller = new PortInteractionController({ bridge });
      const geometry = controller.rebuildPortIndex(project.racks, catalog, 'front');
      const packed = routeCablesPacked(buildCableRouteInput(geometry, project.cables));

      sceneGraph.setCableGeometry(packed);
      const buildGen = sceneGraph.cableBatchRenderer.getBuildGeneration();
      expect(sceneGraph.cableBatchRenderer.getStats().totalCables).toBe(2);
      expect(sceneGraph.cableBatchRenderer.getStats().totalBatches).toBe(2); // rack-1 + inter-rack

      // 1. Viewport showing only rack-1 (X: 0..640) at OVERVIEW zoom (0.2x)
      const viewOverview = sceneGraph.updateViewport(640, 1500, 0.2, (sx, sy) => ({ x: sx, y: sy }));
      expect(viewOverview.culling.totalRacks).toBe(2);
      expect(viewOverview.culling.visibleRacks).toBe(1);
      expect(viewOverview.lodChanged).toBe(true);
      expect(sceneGraph.lodManager.currentTier).toBe(LODTier.OVERVIEW);
      expect(sceneGraph.cableBatchRenderer.currentLOD).toBe(LODTier.OVERVIEW);
      expect(viewOverview.cables.totalCables).toBe(2);
      expect(viewOverview.cables.visibleBatches).toBe(2); // rack-1 + inter-rack spans rack-1..rack-2

      // 2. Pan viewport far away (X: 5000..6000) at DETAILED zoom (1.2x) -> all batches culled
      const viewAway = sceneGraph.updateViewport(1000, 1000, 1.2, (sx, sy) => ({
        x: sx + 5000,
        y: sy,
      }));
      expect(viewAway.culling.visibleRacks).toBe(0);
      expect(viewAway.cables.visibleBatches).toBe(0);
      expect(sceneGraph.cableBatchRenderer.currentLOD).toBe(LODTier.DETAILED);

      // 3. Highlight overlay updates in O(1) without rebuilding base batches
      sceneGraph.setCableHighlight('cbl-r1-1', 'cbl-inter-1');
      expect(sceneGraph.cableBatchRenderer.hoveredCableId).toBe('cbl-r1-1');
      expect(sceneGraph.cableBatchRenderer.selectedCableId).toBe('cbl-inter-1');
      expect(sceneGraph.cableBatchRenderer.getBuildGeneration()).toBe(buildGen);

      // 4. Clean teardown via SceneGraph.destroy()
      sceneGraph.destroy();
      expect(sceneGraph.rackContainers.size).toBe(0);
      expect(sceneGraph.cableBatchRenderer.destroyed).toBe(true);
      expect(sceneGraph.worldContainer.destroyed).toBe(true);

      controller.dispose();
    });

    it('drops stale in-flight cableWorkerClient.route promises after syncCables([]) clear', async () => {
      const cable1: CableRun = {
        id: 'cbl-race-1',
        from: { rackId: 'rack-1', deviceInstanceId: 'sw-1', portId: 'ge1', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'pp-1', portId: 'p1', face: 'front' },
        color: '#2563eb',
        category: 'copper',
        routingStyle: 'structured',
      };
      const cable2: CableRun = {
        id: 'cbl-race-2',
        from: { rackId: 'rack-1', deviceInstanceId: 'sw-1', portId: 'ge2', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'pp-1', portId: 'p2', face: 'front' },
        color: '#22c55e',
        category: 'copper',
        routingStyle: 'structured',
      };

      const project = createTestProject([cable1]);
      const sceneGraph = new SceneGraph();
      sceneGraph.syncRacks(project.racks, catalog);

      const portInteraction = new PortInteractionController({ bridge });
      const geometry = portInteraction.rebuildPortIndex(project.racks, catalog, 'front');
      const packed1 = routeCablesPacked(buildCableRouteInput(geometry, [cable1]));
      const packed2 = routeCablesPacked(buildCableRouteInput(geometry, [cable2]));

      const pendingResolvers: Array<(geom: PackedCableGeometry) => void> = [];
      const mockWorkerClient = {
        route: vi.fn(
          () =>
            new Promise<PackedCableGeometry>((resolve) => {
              pendingResolvers.push(resolve);
            })
        ),
        dispose: vi.fn(),
      };

      const canvas = new PixiCanvas({
        container: { clientWidth: 800, clientHeight: 600 } as HTMLElement,
        canvas: {} as HTMLCanvasElement,
      });
      canvas.sceneGraph = sceneGraph;
      canvas.portInteraction = portInteraction;
      canvas.cableWorkerClient = mockWorkerClient as unknown as CableWorkerClient;

      const callSyncCables = (cables: CableRun[]) => {
        (canvas as unknown as { syncCables(items: CableRun[]): void }).syncCables(cables);
      };

      // 1. Start slow route for cable1, then clear with empty array
      callSyncCables([cable1]);
      expect(pendingResolvers).toHaveLength(1);

      callSyncCables([]);
      expect(sceneGraph.cableBatchRenderer.getStats().totalCables).toBe(0);

      // Older slower promise resolves -> must be a no-op and NOT overwrite cleared geometry
      pendingResolvers[0]!(packed1);
      await Promise.resolve();
      await Promise.resolve();
      expect(sceneGraph.cableBatchRenderer.getStats().totalCables).toBe(0);

      // 2. Start slow route for cable1, then newer fast route for cable2
      callSyncCables([cable1]);
      callSyncCables([cable2]);
      expect(pendingResolvers).toHaveLength(3);

      // Newer promise resolves first -> applies cable2
      pendingResolvers[2]!(packed2);
      await Promise.resolve();
      await Promise.resolve();
      expect(sceneGraph.cableBatchRenderer.getStats().totalCables).toBe(1);
      expect(sceneGraph.cableBatchRenderer.getRackBatch('rack-1')).toBeDefined();
      const buildGenAfter2 = sceneGraph.cableBatchRenderer.getBuildGeneration();

      const midIdx2 = packed2.vertexOffsets[0]! + Math.floor(packed2.vertexCounts[0]! / 2);
      const midX2 = packed2.vertices[midIdx2 * 2]!;
      const midY2 = packed2.vertices[midIdx2 * 2 + 1]!;
      expect(portInteraction.handlePointerMove(midX2, midY2, 1.0).hoveredCableId).toBe('cbl-race-2');

      // Stale older promise resolves afterwards -> ignored, cable2 stays intact without rebuild
      pendingResolvers[1]!(packed1);
      await Promise.resolve();
      await Promise.resolve();
      expect(sceneGraph.cableBatchRenderer.getStats().totalCables).toBe(1);
      expect(sceneGraph.cableBatchRenderer.getBuildGeneration()).toBe(buildGenAfter2);
      expect(portInteraction.handlePointerMove(midX2, midY2, 1.0).hoveredCableId).toBe('cbl-race-2');

      canvas.destroy();
    });

    it('time-slices cold DETAILED builds in updateViewport() while keeping direct setLOD/applyLOD synchronous', () => {
      const racks: RackModel[] = [0, 1, 2].map((rIdx) => ({
        id: `rack_${rIdx}`,
        name: `Rack ${rIdx}`,
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: rIdx * 754,
        devices: [1, 2, 3, 4].map((u) => ({
          instanceId: `dev_r${rIdx}_u${u}`,
          catalogId: 'test-switch-24',
          rackId: `rack_${rIdx}`,
          startU: u,
          uHeight: 1,
          face: 'front' as const,
        })),
      }));

      const sceneGraph = new SceneGraph();
      sceneGraph.syncRacks(racks, catalog);

      // Advance simulated performance.now() by 5ms on each call so each frame builds 1 device under 4ms budget
      let simNow = 0;
      const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
        simNow += 5;
        return simNow;
      });

      try {
        const frame1 = sceneGraph.updateViewport(3000, 1500, 1.5, (sx, sy) => ({ x: sx, y: sy }));
        expect(frame1.lodChanged).toBe(true);
        expect(frame1.pendingDetailBuilds).toBe(true);
        expect(sceneGraph.hasPendingDetailBuilds()).toBe(true);

        const allDevices = Array.from(sceneGraph.rackContainers.values()).flatMap((r) =>
          Array.from(r.deviceMap.values())
        );
        expect(allDevices).toHaveLength(12);

        // Racks & devices immediately reflect DETAILED visibility, while only 1 device built on frame 1
        for (const rack of sceneGraph.rackContainers.values()) {
          expect(rack.currentLOD).toBe(LODTier.DETAILED);
        }
        for (const dev of allDevices) {
          expect(dev.detailedView.visible).toBe(true);
          expect(dev.standardView.visible).toBe(true);
        }
        const builtAfterFrame1 = allDevices.filter((d) => d.isDetailedBuilt).length;
        expect(builtAfterFrame1).toBe(1);

        // Subsequent updateViewport ticks drain remaining 11 devices cleanly
        let ticks = 1;
        while (sceneGraph.hasPendingDetailBuilds() && ticks < 20) {
          sceneGraph.updateViewport(3000, 1500, 1.5, (sx, sy) => ({ x: sx, y: sy }));
          ticks++;
        }
        expect(ticks).toBe(12);
        expect(sceneGraph.hasPendingDetailBuilds()).toBe(false);
        expect(allDevices.every((d) => d.isDetailedBuilt)).toBe(true);
      } finally {
        perfSpy.mockRestore();
      }

      // Direct applyLOD(..., true) on fresh SceneGraph remains synchronous
      const syncGraph = new SceneGraph();
      syncGraph.syncRacks(racks, catalog);
      syncGraph.lodManager.evaluateScale(1.5);
      syncGraph.lodManager.applyLOD(syncGraph.rackContainers.values(), true);
      expect(syncGraph.hasPendingDetailBuilds()).toBe(false);
      for (const rack of syncGraph.rackContainers.values()) {
        for (const dev of rack.deviceMap.values()) {
          expect(dev.isDetailedBuilt).toBe(true);
        }
      }

      sceneGraph.destroy();
      syncGraph.destroy();
    });
  });
});




describe('buildCableRouteInput — organizer-aware structured routing', () => {
  const catalog = createTestCatalog();

  function createOrganizerProject(
    overrides: Partial<CableRun> = {},
    orgStartU = 19,
    swStartU = 18,
    orgFace: 'front' | 'rear' = 'front',
    orgCatalogId = 'test-organizer-1u'
  ): ProjectModel {
    const project = createTestProject();
    project.racks[0]!.devices = [
      { instanceId: 'pp-org', catalogId: 'test-patch-24', rackId: 'rack-1', startU: 20, uHeight: 1, face: 'front' },
      { instanceId: 'org-1', catalogId: orgCatalogId, rackId: 'rack-1', startU: orgStartU, uHeight: 1, face: orgFace },
      { instanceId: 'sw-org', catalogId: 'test-switch-24', rackId: 'rack-1', startU: swStartU, uHeight: 1, face: 'front' },
    ];
    project.racks[1]!.devices = [];
    project.cables = [
      {
        id: 'cbl-org',
        from: { rackId: 'rack-1', deviceInstanceId: 'pp-org', portId: 'p1', face: 'front' },
        to: { rackId: 'rack-1', deviceInstanceId: 'sw-org', portId: 'ge1', face: 'front' },
        color: '#2563eb',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5,
        ...overrides,
      },
    ];
    return project;
  }

  it('passes the shared organizer center Y to both endpoints', () => {
    const project = createOrganizerProject();
    const geometry = buildWorldGeometryIndex(project.racks, catalog, 'front');
    const org = geometry.devicesById.get('org-1')!;
    const orgY = org.y + org.height / 2;
    const input = buildCableRouteInput(geometry, project.cables);
    expect(input.cables[0]!.organizerYs).toEqual([orgY, orgY]);
    expect(input.cables[0]!.viaSideDuct).toBe(false);
  });

  it('sends D-ring organizer cables to the rack side channel', () => {
    const project = createOrganizerProject({}, 19, 18, 'front', 'test-dring-1u');
    const geometry = buildWorldGeometryIndex(project.racks, catalog, 'front');
    const org = geometry.devicesById.get('org-1')!;
    const orgY = org.y + org.height / 2;
    const input = buildCableRouteInput(geometry, project.cables);
    const ys = input.cables[0]!.organizerYs!;
    expect(Math.abs(ys[0]! - orgY)).toBeLessThan(0.5);
    expect(Math.abs(ys[1]! - orgY)).toBeLessThanOrEqual(10);
    expect(ys[1]).not.toBe(ys[0]);
    expect(input.cables[0]!.viaSideDuct).toBe(true);
  });

  it('leaves direct routing and unmatched organizers on the existing path', () => {
    const direct = createOrganizerProject({ routingStyle: 'direct' });
    const directGeometry = buildWorldGeometryIndex(direct.racks, catalog, 'front');
    expect(buildCableRouteInput(directGeometry, direct.cables).cables[0]!.organizerYs).toBeUndefined();

    const far = createOrganizerProject({}, 10, 18);
    const farGeometry = buildWorldGeometryIndex(far.racks, catalog, 'front');
    const farOrg = farGeometry.devicesById.get('org-1')!;
    const farYs = buildCableRouteInput(farGeometry, far.cables).cables[0]!.organizerYs!;
    expect(farYs).toBeDefined();
    expect(farYs).not.toContain(farOrg.y + farOrg.height / 2);
  });

  it('ignores organizers mounted on the other face', () => {
    const project = createOrganizerProject({}, 19, 18, 'rear');
    const geometry = buildWorldGeometryIndex(project.racks, catalog, 'front');
    const org = geometry.devicesById.get('org-1')!;
    const ys = buildCableRouteInput(geometry, project.cables).cables[0]!.organizerYs!;
    expect(ys).not.toContain(org.y + org.height / 2);
  });

  it('uses the organizer for one endpoint and the device edge for the other', () => {
    const project = createOrganizerProject({}, 19, 10);
    const geometry = buildWorldGeometryIndex(project.racks, catalog, 'front');
    const org = geometry.devicesById.get('org-1')!;
    const input = buildCableRouteInput(geometry, project.cables);
    const ys = input.cables[0]!.organizerYs!;
    expect(ys[0]).toBe(org.y + org.height / 2);
    expect(ys[1]).not.toBe(ys[0]);
  });
});
