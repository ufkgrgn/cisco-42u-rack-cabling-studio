// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../src/core/state/projectStore';
import { useSelectionStore } from '../../src/core/state/selectionStore';
import type { CableRun, DeviceCatalogItem } from '../../src/core/persistence/schemas';
import type { DeviceInstance } from '../../src/core/types';
import { RackViewer3D } from '../../src/engine/viewer3d/RackViewer3D';
import type { WebGLRendererLike } from '../../src/engine/viewer3d/types';

function createMockRenderer(canvas: HTMLCanvasElement, width: number, height: number): {
  renderer: WebGLRendererLike;
  renderSpy: ReturnType<typeof vi.fn>;
  disposeSpy: ReturnType<typeof vi.fn>;
  setSizeSpy: ReturnType<typeof vi.fn>;
} {
  const renderSpy = vi.fn();
  const disposeSpy = vi.fn();
  const setSizeSpy = vi.fn();

  const renderer: WebGLRendererLike = {
    domElement: canvas,
    info: {
      render: {
        calls: 7,
        triangles: 240,
      },
    },
    setPixelRatio: vi.fn(),
    setSize: setSizeSpy,
    render: renderSpy,
    dispose: disposeSpy,
  };

  renderer.setSize(width, height, false);
  return { renderer, renderSpy, disposeSpy, setSizeSpy };
}

function createContainer(width = 1024, height = 768): HTMLDivElement {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: height });
  el.getBoundingClientRect = () =>
    ({
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

describe('Phase 4 Wave 2: RackViewer3D integration & demand-driven rendering', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useProjectStore.getState().reset();
    useSelectionStore.getState().clearSelection();
    useSelectionStore.getState().setActiveRack('rack-1');
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders strictly on demand (0 idle renders) and reacts to store mutations, selection, doors, and lighting', () => {
    const container = createContainer();
    let mockRenderSpy: ReturnType<typeof vi.fn> | null = null;
    let mockDisposeSpy: ReturnType<typeof vi.fn> | null = null;
    const metricsSnapshots: Array<{ renderCount: number; idle: boolean }> = [];

    const viewer = new RackViewer3D({
      container,
      createRenderer: (canvas, w, h) => {
        const mock = createMockRenderer(canvas, w, h);
        mockRenderSpy = mock.renderSpy;
        mockDisposeSpy = mock.disposeSpy;
        return mock.renderer;
      },
      onMetrics: (m) => {
        metricsSnapshots.push({ renderCount: m.renderCount, idle: m.idle });
      },
    });

    // Before first animation frame fires, 0 renders have executed
    expect(mockRenderSpy).not.toHaveBeenCalled();

    // First frame renders once and enters idle state
    vi.advanceTimersByTime(32);
    expect(mockRenderSpy).toHaveBeenCalledTimes(1);
    expect(viewer.getMetrics().renderCount).toBe(1);
    expect(viewer.getMetrics().idle).toBe(true);

    // Zero continuous RAF loops while idle
    vi.advanceTimersByTime(2000);
    expect(mockRenderSpy).toHaveBeenCalledTimes(1);
    expect(viewer.getMetrics().idle).toBe(true);

    // Multiple coalesced requestRender() calls within one frame produce 1 render
    viewer.requestRender();
    viewer.requestRender();
    viewer.requestRender();
    vi.advanceTimersByTime(32);
    expect(mockRenderSpy).toHaveBeenCalledTimes(2);
    expect(viewer.getMetrics().idle).toBe(true);

    // Project store mutation triggers single demand-driven re-render
    const sw1: DeviceInstance = {
      instanceId: 'dev-sw-1',
      catalogId: 'cisco-catalyst-9300-48p',
      rackId: 'rack-1',
      startU: 10,
      uHeight: 1,
      face: 'front',
    };
    const pp1: DeviceInstance = {
      instanceId: 'dev-pp-1',
      catalogId: 'patch-cat6a-24-stp',
      rackId: 'rack-1',
      startU: 12,
      uHeight: 1,
      face: 'front',
    };
    const cable1: CableRun = {
      id: 'cbl-1',
      from: { rackId: 'rack-1', deviceInstanceId: 'dev-sw-1', portId: 'port_1', face: 'front' },
      to: { rackId: 'rack-1', deviceInstanceId: 'dev-pp-1', portId: 'pt_1', face: 'front' },
      color: '#2563eb',
      category: 'copper',
      routingStyle: 'structured',
      lengthMeters: 1.2,
    };

    useProjectStore.getState().mutate((draft) => {
      draft.racks[0]?.devices.push(sw1, pp1);
      draft.cables.push(cable1);
    });
    vi.advanceTimersByTime(32);
    expect(mockRenderSpy).toHaveBeenCalledTimes(3);
    expect(viewer.getMetrics().deviceCount).toBe(2);
    expect(viewer.getMetrics().cableCount).toBe(1);
    expect(viewer.getMetrics().idle).toBe(true);

    // Selection change updates in-place highlight and triggers 1 render
    useSelectionStore.getState().select('device', 'dev-sw-1');
    vi.advanceTimersByTime(32);
    expect(mockRenderSpy).toHaveBeenCalledTimes(4);
    expect(viewer.getMetrics().idle).toBe(true);

    // Door & lighting toggles trigger 1 render each
    viewer.setDoorsOpen(true);
    expect(viewer.getDoorsOpen()).toBe(true);
    vi.advanceTimersByTime(32);
    expect(mockRenderSpy).toHaveBeenCalledTimes(5);

    viewer.setLightingMode('datacenter');
    expect(viewer.getLightingMode()).toBe('datacenter');
    vi.advanceTimersByTime(32);
    expect(mockRenderSpy).toHaveBeenCalledTimes(6);
    expect(metricsSnapshots[metricsSnapshots.length - 1]?.idle).toBe(true);

    // Dispose cleans up canvas, subscriptions, and renderer
    viewer.dispose();
    expect(mockDisposeSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('canvas')).toBeNull();

    // Post-dispose mutations trigger 0 renders
    useSelectionStore.getState().select('cable', 'cbl-1');
    viewer.requestRender();
    viewer.setDoorsOpen(false);
    vi.advanceTimersByTime(200);
    expect(mockRenderSpy).toHaveBeenCalledTimes(6);
  });

  it('surfaces rear depth overflow issues when a mounted device exceeds rack depth', () => {
    const container = createContainer();
    const deepCatalogItem: DeviceCatalogItem = {
      id: 'custom-deep-san',
      name: 'Deep SAN 2U',
      category: 'server',
      u: 2,
      manufacturer: 'Custom',
      depthMm: 1250,
      powerWatts: 0,
      rearPorts: [],
      isCustom: true,
      ports: [{ id: 'p1', name: 'SFP+ 1', type: 'sfp+' }],
    };

    useProjectStore.getState().mutate((draft) => {
      draft.customCatalog['custom-deep-san'] = deepCatalogItem;
      if (draft.racks[0]) {
        draft.racks[0].depthMm = 1000;
        draft.racks[0].devices.push({
          instanceId: 'dev-deep-1',
          catalogId: 'custom-deep-san',
          rackId: draft.racks[0].id,
          startU: 4,
          uHeight: 2,
          face: 'front',
          customLabel: 'Core SAN 01',
        });
      }
    });

    const reportedOverflows: number[] = [];
    const viewer = new RackViewer3D({
      container,
      createRenderer: (canvas, w, h) => createMockRenderer(canvas, w, h).renderer,
      onDepthOverflows: (issues) => {
        reportedOverflows.push(issues.length);
      },
    });

    const overflows = viewer.getDepthOverflows();
    expect(overflows).toHaveLength(1);
    expect(overflows[0]).toMatchObject({
      rackId: 'rack-1',
      deviceInstanceId: 'dev-deep-1',
      deviceLabel: 'Core SAN 01',
      deviceDepthMm: 1250,
      rackDepthMm: 1000,
      overflowMm: 250,
    });
    expect(viewer.getMetrics().depthOverflows).toBe(1);
    expect(reportedOverflows.length).toBeGreaterThanOrEqual(1);

    viewer.dispose();
  });

  it('supports all 5 camera presets (iso, front, rear, top, focus) and stops tweening once settled', () => {
    const container = createContainer();
    const renderSpy = vi.fn();

    useProjectStore.getState().mutate((draft) => {
      draft.racks[0]?.devices.push({
        instanceId: 'dev-focus-1',
        catalogId: 'cisco-catalyst-9300-48p',
        rackId: 'rack-1',
        startU: 20,
        uHeight: 1,
        face: 'front',
      });
    });

    const viewer = new RackViewer3D({
      container,
      createRenderer: (canvas, w, h) => {
        const mock = createMockRenderer(canvas, w, h);
        return { ...mock.renderer, render: renderSpy };
      },
    });

    vi.advanceTimersByTime(32);
    expect(viewer.getMetrics().idle).toBe(true);

    viewer.setCameraPreset('front');
    vi.advanceTimersByTime(320);
    const frontCam = viewer.getCameraState();
    expect(frontCam.lastPreset).toBe('front');
    expect(frontCam.position[2]).toBeGreaterThan(0);
    expect(viewer.getMetrics().idle).toBe(true);

    viewer.setCameraPreset('rear');
    vi.advanceTimersByTime(320);
    const rearCam = viewer.getCameraState();
    expect(rearCam.lastPreset).toBe('rear');
    expect(rearCam.position[2]).toBeLessThan(0);
    expect(viewer.getMetrics().idle).toBe(true);

    viewer.setCameraPreset('top');
    vi.advanceTimersByTime(320);
    const topCam = viewer.getCameraState();
    expect(topCam.lastPreset).toBe('top');
    expect(topCam.position[1]).toBeGreaterThan(topCam.target[1] + 10);
    expect(viewer.getMetrics().idle).toBe(true);

    viewer.setCameraPreset('iso');
    vi.advanceTimersByTime(320);
    const isoCam = viewer.getCameraState();
    expect(isoCam.lastPreset).toBe('iso');
    expect(isoCam.position[0]).toBeGreaterThan(isoCam.target[0]);
    expect(isoCam.position[2]).toBeGreaterThan(0);
    expect(viewer.getMetrics().idle).toBe(true);

    useSelectionStore.getState().select('device', 'dev-focus-1');
    vi.advanceTimersByTime(32);

    viewer.setCameraPreset('focus');
    vi.advanceTimersByTime(320);
    const focusCam = viewer.getCameraState();
    expect(focusCam.lastPreset).toBe('focus');
    expect(viewer.getMetrics().idle).toBe(true);

    const settledCalls = renderSpy.mock.calls.length;
    vi.advanceTimersByTime(1500);
    expect(renderSpy).toHaveBeenCalledTimes(settledCalls);

    viewer.dispose();
  });
});
