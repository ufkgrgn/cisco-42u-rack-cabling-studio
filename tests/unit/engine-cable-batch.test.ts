import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Graphics, Text } from 'pixi.js';
import { lampOffset, socketHeight } from '../../src/engine/scene/FaceplateArtwork';
import { drawBundle } from '../../src/engine/scene/BundleArtwork';
import { drawCableJackets, drawCablePlugs } from '../../src/engine/scene/CableFinish';
import { paintOrganizer } from '../../src/engine/scene/OrganizerArtwork';
import {
  clearPortAtlasCache,
  createPortGlyph,
  getPortAtlasCacheSize,
  getPortGlyphSpec,
  rj45Width,
  getPortGraphicsContext,
  resolvePortGlyphKey,
} from '../../src/engine/scene/PortAtlas';
import {
  CableBatchRenderer,
  CableRenderBatchData,
} from '../../src/engine/scene/CableBatchRenderer';
import { DeviceContainer } from '../../src/engine/scene/DeviceContainer';
import { RackContainer } from '../../src/engine/scene/RackContainer';
import { LODTier } from '../../src/engine/scene/types';
import { assignParametricPortCoords } from '../../src/core/catalog/faceplateLayout';
import { BTU_PER_WATT } from '../../src/core/domain/powerBudget';
import type { DeviceCatalogItem, DeviceInstance, PortDefinition, RackModel } from '../../src/core/types';

interface TestCableInput {
  id: string;
  rackId: string;
  color: number;
  categoryCode?: number;
  lengthMeters?: number;
  points: ReadonlyArray<[number, number]>;
}

function packTestCables(cables: readonly TestCableInput[]): CableRenderBatchData {
  const totalVertices = cables.reduce((sum, c) => sum + c.points.length, 0);
  const vertices = new Float32Array(totalVertices * 2);
  const vertexOffsets = new Uint32Array(cables.length);
  const vertexCounts = new Uint32Array(cables.length);
  const colors = new Uint32Array(cables.length);
  const bounds = new Float32Array(cables.length * 4);
  const lengthMeters = new Float32Array(cables.length);
  const categoryCodes = new Uint8Array(cables.length);
  const cableIds: string[] = [];
  const rackIds: string[] = [];

  let cursor = 0;
  for (let i = 0; i < cables.length; i++) {
    const cable = cables[i]!;
    vertexOffsets[i] = cursor;
    vertexCounts[i] = cable.points.length;
    colors[i] = cable.color;
    lengthMeters[i] = cable.lengthMeters ?? 1.5;
    categoryCodes[i] = cable.categoryCode ?? 0;
    cableIds.push(cable.id);
    rackIds.push(cable.rackId);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let k = 0; k < cable.points.length; k++) {
      const [x, y] = cable.points[k]!;
      vertices[(cursor + k) * 2] = x;
      vertices[(cursor + k) * 2 + 1] = y;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }

    bounds[i * 4] = minX;
    bounds[i * 4 + 1] = minY;
    bounds[i * 4 + 2] = maxX;
    bounds[i * 4 + 3] = maxY;
    cursor += cable.points.length;
  }

  return {
    vertices,
    vertexOffsets,
    vertexCounts,
    colors,
    bounds,
    lengthMeters,
    categoryCodes,
    cableIds,
    rackIds,
  };
}

describe('Phase 2 Wave 1: PortAtlas, CableBatchRenderer, Lazy-LOD DeviceContainer & RackContainer', () => {
  beforeEach(() => {
    clearPortAtlasCache();
  });

  afterEach(() => {
    clearPortAtlasCache();
  });

  it('aligns the active lamp with the left lens on both RJ45 rows',()=>{
    for(const pitch of [18.29,10.85,8]) {
      const width=rj45Width(pitch);
      const h=socketHeight(width,12);
      expect(socketHeight(width,20)).toBe(h);
      const upper=lampOffset(width,h,false);
      const lower=lampOffset(width,h,true);
      expect(upper.lampX).toBeCloseTo(-width/2+.65+.16+1.82/2);
      expect(lower.lampX).toBe(upper.lampX);
      expect(upper.lampY).toBeCloseTo(-h/2+.62+.13+1.05/2);
      expect(lower.lampY).toBeCloseTo(h/2-1.95+.13+1.05/2);
    }
  });

  it('keeps RJ45 sockets at the same width across Catalyst 24/48 port pitches', () => {
    expect(rj45Width(18.29)).toBe(rj45Width(10.85));
    expect(rj45Width(18.29)).toBe(rj45Width(10.42));
    expect(rj45Width(8)).toBeLessThan(8);
  });

  it('resumes idle cable preparation on zoom without showing partial work or rebuilding the base', () => {
    const renderer=new CableBatchRenderer();
    renderer.setGeometry(packTestCables([
      {id:'a',rackId:'r',color:0x318aff,points:[[30,10],[30,30],[60,30],[60,50]]},
    ]));
    const bounds={minX:0,minY:0,maxX:100,maxY:100};
    renderer.updateViewport(bounds,LODTier.STANDARD);
    const generation=renderer.getBuildGeneration();
    const idle=renderer.prepareCloseUp();
    expect(idle.next().done).toBe(false);
    const finish=renderer.batchLayer.children[1]!;
    expect(finish.visible).toBe(false);
    renderer.updateViewport(bounds,LODTier.DETAILED,0);
    expect(renderer.getRackBatch('r')?.renderable).toBe(true);
    renderer.updateViewport(bounds,LODTier.DETAILED,Infinity);
    expect(renderer.batchLayer.children[1]).toBe(finish);
    expect(finish.visible).toBe(true);
    expect(renderer.getBuildGeneration()).toBe(generation);
    renderer.destroy();
  });

  it('builds connector detail once on visible racks and releases it with the batch', () => {
    const renderer = new CableBatchRenderer();
    renderer.setGeometry(packTestCables([
      {id:'c1',rackId:'r',color:0x318aff,points:[[30,10],[30,30],[60,30],[60,50]]},
    ]));
    const rack = renderer.getRackBatch('r')!;
    const bounds = {minX:0,minY:0,maxX:100,maxY:100};
    renderer.updateViewport({...bounds,minX:110,maxX:210},LODTier.DETAILED);
    expect(renderer.batchLayer.children).toHaveLength(1);
    renderer.updateViewport(bounds,LODTier.DETAILED,0);
    expect(renderer.hasPendingFinish()).toBe(true);
    expect(rack.renderable).toBe(true);
    renderer.updateViewport(bounds,LODTier.DETAILED,Infinity);
    expect(renderer.hasPendingFinish()).toBe(false);
    const finish = renderer.batchLayer.children[1]!;
    expect(rack.renderable).toBe(false);
    expect(finish.visible).toBe(true);
    renderer.updateViewport(bounds,LODTier.STANDARD);
    expect(finish.visible).toBe(false);
    renderer.updateViewport(bounds,LODTier.DETAILED);
    expect(renderer.batchLayer.children[1]).toBe(finish);
    renderer.setGeometry(null);
    expect(finish.destroyed).toBe(true);
    renderer.destroy();
  });

  describe('PortAtlas Shared GraphicsContext Cache', () => {
    it('maps all standard connector types and lazily caches shared GraphicsContexts', () => {
      expect(getPortAtlasCacheSize()).toBe(0);

      // Equivalent optical/power variants share canonical glyph keys and GraphicsContext instances
      expect(resolvePortGlyphKey('sfp')).toBe('sfp');
      expect(resolvePortGlyphKey('sfp+')).toBe('sfp');
      expect(resolvePortGlyphKey('sfp28')).toBe('sfp');
      expect(resolvePortGlyphKey('qsfp+')).toBe('qsfp');
      expect(resolvePortGlyphKey('qsfp28')).toBe('qsfp');
      expect(resolvePortGlyphKey('c13')).toBe('c13');
      expect(resolvePortGlyphKey('c14')).toBe('c13');
      expect(resolvePortGlyphKey('c19')).toBe('c19');
      expect(resolvePortGlyphKey('c20')).toBe('c19');

      const sfpCtx = getPortGraphicsContext('sfp');
      const sfpPlusCtx = getPortGraphicsContext('sfp+');
      const sfp28Ctx = getPortGraphicsContext('sfp28');
      expect(sfpPlusCtx).toBe(sfpCtx);
      expect(sfp28Ctx).toBe(sfpCtx);

      const qsfpCtx = getPortGraphicsContext('qsfp28');
      const rj45Ctx = getPortGraphicsContext('rj45');
      const lcCtx = getPortGraphicsContext('lc');
      const scCtx = getPortGraphicsContext('sc');
      const mpoCtx = getPortGraphicsContext('mpo');
      const c13Ctx = getPortGraphicsContext('c13');
      const c19Ctx = getPortGraphicsContext('c19');
      const termCtx = getPortGraphicsContext('terminal');
      const dacCtx = getPortGraphicsContext('dac');

      expect(getPortAtlasCacheSize()).toBe(10);
      expect(rj45Ctx).not.toBe(sfpCtx);
      expect(qsfpCtx).not.toBe(sfpCtx);
      expect(lcCtx).not.toBe(scCtx);
      expect(mpoCtx).not.toBe(lcCtx);
      expect(c13Ctx).not.toBe(c19Ctx);
      expect(termCtx).not.toBe(dacCtx);

      expect(getPortGlyphSpec('qsfp28').width).toBeGreaterThan(getPortGlyphSpec('sfp28').width);

      const glyph = createPortGlyph('rj45', 142, 16, 'gi1/0/1');
      expect(glyph.context).toBe(rj45Ctx);
      expect(glyph.x).toBe(142);
      expect(glyph.y).toBe(16);
      expect(glyph.label).toBe('gi1/0/1');
      glyph.destroy({ context: false });
      expect(rj45Ctx.destroyed).toBe(false);

      clearPortAtlasCache();
      expect(getPortAtlasCacheSize()).toBe(0);
      expect(rj45Ctx.destroyed).toBe(true);

      // Re-acquiring after clear creates a fresh, live context
      const freshRj45 = getPortGraphicsContext('rj45');
      expect(freshRj45.destroyed).toBe(false);
      expect(freshRj45).not.toBe(rj45Ctx);
    });
  });

  describe('CableBatchRenderer', () => {
    it('batches cables by rackId (+ inter-rack) and groups strokes by color inside each rack', () => {
      const renderer = new CableBatchRenderer();
      const data = packTestCables([
        // Rack 0: 3 cables, 2 blue + 1 yellow -> 1 Graphics node with 2 stroke instructions
        { id: 'c1', rackId: 'rack_0', color: 0x2563eb, points: [[100, 100], [26, 100], [26, 200], [100, 200]] },
        { id: 'c2', rackId: 'rack_0', color: 0x2563eb, points: [[120, 100], [32, 100], [32, 240], [120, 240]] },
        { id: 'c3', rackId: 'rack_0', color: 0xeab308, points: [[140, 100], [38, 100], [38, 300], [140, 300]] },
        // Rack 1: 2 cables, both green -> 1 Graphics node with 1 stroke instruction
        { id: 'c4', rackId: 'rack_1', color: 0x22c55e, points: [[850, 150], [780, 150], [780, 400], [850, 400]] },
        { id: 'c5', rackId: 'rack_1', color: 0x22c55e, points: [[870, 150], [786, 150], [786, 450], [870, 450]] },
        // Inter-rack: 1 cable spanning rack_0 to rack_2
        { id: 'c6', rackId: 'inter-rack', color: 0x38bdf8, categoryCode: 1, points: [[100, 120], [26, 120], [26, -30], [1534, -30], [1534, 220], [1620, 220]] },
      ]);

      renderer.setGeometry(data);

      const stats = renderer.getStats();
      expect(stats.totalCables).toBe(6);
      expect(stats.totalBatches).toBe(3); // rack_0, rack_1, inter-rack
      expect(stats.visibleBatches).toBe(3);
      expect(stats.drawVertices).toBe(4 + 4 + 4 + 4 + 4 + 6);

      // Verify stroke batching inside each rack Graphics context
      const rack0Batch = renderer.getRackBatch('rack_0')!;
      const rack1Batch = renderer.getRackBatch('rack_1')!;
      const interBatch = renderer.getRackBatch('inter-rack')!;
      expect(rack0Batch).toBeInstanceOf(Graphics);
      expect(rack1Batch).toBeInstanceOf(Graphics);
      expect(interBatch).toBeInstanceOf(Graphics);

      // rack_0 had 3 cables in 2 distinct colors -> exactly 2 stroke instructions
      expect(rack0Batch.context.instructions.length).toBe(2);
      // rack_1 had 2 cables in 1 color -> exactly 1 stroke instruction
      expect(rack1Batch.context.instructions.length).toBe(1);
      // inter-rack sits behind intra-rack batches (child index 0)
      expect(renderer.batchLayer.children[0]).toBe(interBatch);

      renderer.destroy();
    });

    it('culls off-screen rack batches via O(1) AABB intersection and updates LOD alpha without rebuilding', () => {
      const renderer = new CableBatchRenderer();
      const data = packTestCables([
        { id: 'c_r0', rackId: 'rack_0', color: 0x2563eb, points: [[50, 100], [50, 500], [200, 500]] },
        { id: 'c_r1', rackId: 'rack_1', color: 0x22c55e, points: [[800, 100], [800, 500], [950, 500]] },
        { id: 'c_r2', rackId: 'rack_2', color: 0xf97316, points: [[1600, 100], [1600, 500], [1750, 500]] },
      ]);

      renderer.setGeometry(data);
      const genAfterBuild = renderer.getBuildGeneration();

      // Viewport covers only rack_0 (X: 0..600)
      renderer.updateViewport({ minX: 0, minY: 0, maxX: 600, maxY: 1200 }, LODTier.OVERVIEW);

      expect(renderer.getBuildGeneration()).toBe(genAfterBuild);
      expect(renderer.getRackBatch('rack_0')?.visible).toBe(true);
      expect(renderer.getRackBatch('rack_1')?.visible).toBe(false);
      expect(renderer.getRackBatch('rack_2')?.visible).toBe(false);
      expect(renderer.batchLayer.alpha).toBeLessThan(0.6); // Subtle overview alpha

      let stats = renderer.getStats();
      expect(stats.visibleBatches).toBe(1);
      expect(stats.totalBatches).toBe(3);
      expect(stats.drawVertices).toBe(3);

      // Pan to cover rack_1 and rack_2 at DETAILED LOD
      renderer.updateViewport({ minX: 750, minY: 0, maxX: 1800, maxY: 1200 }, LODTier.DETAILED);
      expect(renderer.getBuildGeneration()).toBe(genAfterBuild);
      expect(renderer.getRackBatch('rack_0')?.visible).toBe(false);
      expect(renderer.getRackBatch('rack_1')?.visible).toBe(true);
      expect(renderer.getRackBatch('rack_2')?.visible).toBe(true);
      expect(renderer.batchLayer.alpha).toBe(1.0);

      stats = renderer.getStats();
      expect(stats.visibleBatches).toBe(2);
      expect(stats.drawVertices).toBe(6);

      renderer.destroy();
    });

    it('renders hovered and selected cables in O(1) on overlayGraphics without rebuilding base batches', () => {
      const renderer = new CableBatchRenderer();
      const data = packTestCables([
        { id: 'cab-1', rackId: 'rack_0', color: 0x3b82f6, points: [[100, 100], [26, 100], [26, 300], [100, 300]] },
        { id: 'cab-2', rackId: 'rack_0', color: 0xef4444, points: [[150, 120], [32, 120], [32, 340], [150, 340]] },
      ]);

      renderer.setGeometry(data);
      const genBefore = renderer.getBuildGeneration();
      const batchRefBefore = renderer.getRackBatch('rack_0');
      const batchInstructionsBefore = batchRefBefore!.context.instructions.length;

      expect(renderer.overlayGraphics.context.instructions.length).toBe(0);

      // Hover cab-1 only (halo + core and two three-part endpoint markers)
      renderer.setHighlight('cab-1', null);
      expect(renderer.getBuildGeneration()).toBe(genBefore);
      expect(renderer.getRackBatch('rack_0')).toBe(batchRefBefore);
      expect(renderer.getRackBatch('rack_0')!.context.instructions.length).toBe(batchInstructionsBefore);
      expect(renderer.overlayGraphics.context.instructions.length).toBe(8);

      // Hover cab-1 + select cab-2 (five strokes plus four endpoint markers)
      renderer.setHighlight('cab-1', 'cab-2');
      expect(renderer.getBuildGeneration()).toBe(genBefore);
      expect(renderer.overlayGraphics.context.instructions.length).toBe(17);
      expect(renderer.batchLayer.alpha).toBeLessThan(.2);
      renderer.setCircuit(['cab-1','cab-2']);
      renderer.setHighlight(null, 'cab-2');
      expect(renderer.overlayGraphics.context.instructions.length).toBe(18);
      expect(renderer.overlayGraphics.alpha).toBe(1.0);

      // Clear highlights -> overlay becomes empty, base batches still untouched
      renderer.setHighlight(null, null);
      expect(renderer.getBuildGeneration()).toBe(genBefore);
      expect(renderer.overlayGraphics.context.instructions.length).toBe(0);

      renderer.destroy();
    });

    it('handles 5,000 cables across 100 racks cleanly and releases resources on destroy()', () => {
      const renderer = new CableBatchRenderer();
      const palette = [0x2563eb, 0x22c55e, 0xeab308, 0xef4444, 0x38bdf8];
      const cables: TestCableInput[] = [];

      for (let i = 0; i < 5000; i++) {
        const rackIdx = i % 100;
        const rx = rackIdx * 754;
        const isInter = i >= 4800;
        cables.push({
          id: `cable_${i}`,
          rackId: isInter ? 'inter-rack' : `rack_${rackIdx}`,
          color: palette[i % palette.length]!,
          categoryCode: i % 4,
          points: isInter
            ? [[rx + 100, 120], [rx + 26, 120], [rx + 26, -32], [rx + 780, -32], [rx + 780, 240]]
            : [[rx + 120, 100 + (i % 20) * 32], [rx + 26, 100 + (i % 20) * 32], [rx + 26, 400], [rx + 180, 400]],
        });
      }

      const packed = packTestCables(cables);
      renderer.setGeometry(packed);

      const fullStats = renderer.getStats();
      expect(fullStats.totalCables).toBe(5000);
      expect(fullStats.totalBatches).toBe(101); // 100 racks + inter-rack
      expect(fullStats.visibleBatches).toBe(101);

      // Cull to first 3 racks (X: 0..2200)
      const gen = renderer.getBuildGeneration();
      renderer.updateViewport({ minX: 0, minY: -100, maxX: 2200, maxY: 1500 }, LODTier.STANDARD);
      const culledStats = renderer.getStats();
      expect(culledStats.visibleBatches).toBeLessThanOrEqual(4); // rack_0, rack_1, rack_2 + inter-rack
      expect(culledStats.drawVertices).toBeLessThan(fullStats.drawVertices * 0.15);

      // Highlight one cable without rebuilding
      renderer.setHighlight('cable_2500', 'cable_4999');
      expect(renderer.getBuildGeneration()).toBe(gen);
      expect(renderer.overlayGraphics.context.instructions.length).toBeGreaterThan(0);

      // Clear with null geometry
      renderer.setGeometry(null);
      expect(renderer.getStats()).toEqual({
        totalCables: 0,
        visibleBatches: 0,
        totalBatches: 0,
        drawVertices: 0,
      });

      // Destroy cleanly
      renderer.destroy();
      expect(renderer.destroyed).toBe(true);
    });

    it('does not bundle port drops, disjoint spans, excluded runs or mixed media',()=>{
      const renderer=new CableBatchRenderer();
      renderer.setViewMode('bundled');
      const data=packTestCables([
        {id:'a',rackId:'r',color:1,points:[[10,0],[10,60],[100,60]]},
        {id:'b',rackId:'r',color:2,points:[[12,0],[12,60],[100,60]],categoryCode:1},
        {id:'c',rackId:'r',color:3,points:[[14,0],[14,100],[100,100]]},
        {id:'d',rackId:'r',color:4,points:[[140,60],[220,60]]},
        {id:'e',rackId:'r',color:5,points:[[14,60],[80,60]]},
      ]);
      renderer.setGeometry({...data,bundleEligible:id=>id!=='e'});
      expect(renderer.getBundles()).toHaveLength(0);
      renderer.setGeometry(data);
      expect(renderer.getBundles()).toMatchObject([{ids:['a','e'],start:14,end:80}]);
      renderer.destroy();
    });

    it('keeps realistic rendering in bundled mode, sleeves shared organizer and rail sections, and supports hidden mode', () => {
      const renderer = new CableBatchRenderer();
      // 1. Horizontal runs can share a sleeve even without a long rail.
      const orgOnly: CableRenderBatchData = {
        ...packTestCables([
          { id: 'o1', rackId: 'rack_0', color: 0x2563eb, points: [[100, 100], [100, 120], [220, 120], [220, 140]] },
          { id: 'o2', rackId: 'rack_0', color: 0x2563eb, points: [[120, 100], [120, 123], [240, 123], [240, 140]] },
        ]),
      };
      renderer.setGeometry(orgOnly);
      renderer.setViewMode('bundled');
      expect(renderer.getBundles()).toMatchObject([{vertical:false,ids:['o1','o2'],start:120,end:220}]);
      renderer.setFilter(new Set(['o1']));
      expect(renderer.getBundles()).toHaveLength(0);
      renderer.setFilter(undefined);
      expect(renderer.getBundles()).toHaveLength(1);

      // 2. Vertical side-duct cables draw Velcro straps in bundled mode while keeping realistic DETAIL finish
      const railData: CableRenderBatchData = {
        ...packTestCables([
          { id: 'c1', rackId: 'rack_0', color: 0x2563eb, points: [[100, 100], [26, 100], [26, 260], [100, 260]] },
          { id: 'c2', rackId: 'rack_0', color: 0x2563eb, points: [[120, 100], [28.2, 100], [28.2, 260], [120, 260]] },
        ]),
      };
      renderer.setGeometry(railData);
      expect(renderer.viewMode).toBe('bundled');
      expect(renderer.children.find((c) => c.label === 'CableBundleLayer')).toBeDefined();
      renderer.updateViewport({ minX: 0, minY: 0, maxX: 300, maxY: 300 }, LODTier.DETAILED, Infinity);
      expect(renderer.batchLayer.children).toHaveLength(2); // base batch + realistic finish
      expect(renderer.batchLayer.children[1]!.visible).toBe(true);

      const generation = renderer.getBuildGeneration();
      renderer.setHighlight(null,'c1');
      for (const tier of [LODTier.STANDARD,LODTier.OVERVIEW,LODTier.DETAILED]) {
        renderer.updateViewport({minX:0,minY:0,maxX:300,maxY:300},tier,Infinity);
        expect(renderer.selectedCableId).toBe('c1');
        expect(renderer.children.find(c=>c.label==='CableBundleLayer')?.visible).toBe(tier!==LODTier.OVERVIEW);
      }
      renderer.setViewMode('hidden');
      expect(renderer.visible).toBe(false);

      renderer.setViewMode('realistic');
      expect(renderer.getBuildGeneration()).toBe(generation);
      expect(renderer.visible).toBe(true);
      expect(renderer.children.find((c) => c.label === 'CableBundleLayer')).toBeUndefined();
      expect(renderer.batchLayer.children).toHaveLength(2);

      renderer.destroy();
    });
  });

  describe('DeviceContainer Lazy Detailed Build & Parametric Port Alignment', () => {
    function createSwitchCatalogItem(): DeviceCatalogItem {
      const ports: PortDefinition[] = [
        ...Array.from({ length: 48 }, (_, i) => ({
          id: `gi1/0/${i + 1}`,
          name: `Gi1/0/${i + 1}`,
          type: 'rj45' as const,
        })),
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `te1/1/${i + 1}`,
          name: `Te1/1/${i + 1}`,
          type: 'sfp+' as const,
        })),
      ];

      const rearPorts: PortDefinition[] = [
        { id: 'psu-a', name: 'PSU A', type: 'c14', facing: 'rear' },
        { id: 'psu-b', name: 'PSU B', type: 'c14', facing: 'rear' },
        { id: 'con0', name: 'Console', type: 'terminal', facing: 'rear' },
      ];

      return {
        id: 'cisco-c9300-48p',
        name: 'Cisco Catalyst 9300-48P',
        category: 'switch',
        u: 1,
        manufacturer: 'Cisco',
        powerWatts: 480,
        dualPsu: true,
        ports,
        rearPorts,
      };
    }

    function createSwitchInstance(startU = 10): DeviceInstance {
      return {
        instanceId: 'dev_sw_1',
        catalogId: 'cisco-c9300-48p',
        rackId: 'rack_0',
        startU,
        uHeight: 1,
        face: 'front',
      };
    }

    it('defers buildDetailed() until first LODTier.DETAILED transition and reuses PortAtlas contexts', () => {
      const catalogItem = createSwitchCatalogItem();
      const device = new DeviceContainer(createSwitchInstance(), catalogItem);

      // Initial STANDARD LOD must NOT build detailed port geometry
      expect(device.currentLOD).toBe(LODTier.STANDARD);
      expect(device.isDetailedBuilt).toBe(false);
      expect(device.detailedView.children.length).toBe(0);
      expect(getPortAtlasCacheSize()).toBe(0);

      // Transitioning to OVERVIEW and back to STANDARD keeps detailedView unbuilt
      device.setLOD(LODTier.OVERVIEW);
      expect(device.isDetailedBuilt).toBe(false);
      expect(device.detailedView.children.length).toBe(0);

      device.setLOD(LODTier.STANDARD);
      expect(device.isDetailedBuilt).toBe(false);
      expect(device.detailedView.children.length).toBe(0);

      // First entry into DETAILED lazily builds all 52 ports using only 2 shared PortAtlas contexts
      device.setLOD(LODTier.DETAILED);
      expect(device.isDetailedBuilt).toBe(true);
      expect(device.detailedView.visible).toBe(true);
      expect(device.detailedView.children.length).toBe(52);
      expect(getPortAtlasCacheSize()).toBe(2); // 'rj45' + 'sfp'

      // Destroying device must NOT destroy shared PortAtlas contexts
      const rj45Ctx = getPortGraphicsContext('rj45');
      device.destroy(true);
      expect(rj45Ctx.destroyed).toBe(false);
    });

    it('aligns every detailed port glyph 1:1 with assignParametricPortCoords inside the 480px chassis', () => {
      const catalogItem = createSwitchCatalogItem();
      const device = new DeviceContainer(createSwitchInstance(), catalogItem);
      device.setLOD(LODTier.DETAILED);

      const expected = assignParametricPortCoords(catalogItem.ports, device.uHeight, {
        preserveExisting: true,
        category: catalogItem.category,
        defaultFacing: 'front',
      });

      const resolved = device.getResolvedPorts();
      expect(resolved.length).toBe(expected.length);
      expect(device.detailedView.children.length).toBe(expected.length);

      const seenCoords = new Set<string>();
      for (let i = 0; i < expected.length; i++) {
        const exp = expected[i]!;
        const actual = resolved[i]!;
        const glyph = device.detailedView.children[i]!;

        const expectedX = 24 + exp.xPct! * 480;
        const expectedY = exp.yPct! * device.heightPx;

        expect(actual.id).toBe(exp.id);
        expect(glyph.label).toBe(exp.id);
        expect(glyph.x).toBeCloseTo(expectedX, 4);
        expect(glyph.y).toBeCloseTo(expectedY, 4);
        expect(glyph.x).toBeGreaterThanOrEqual(24);
        expect(glyph.x).toBeLessThanOrEqual(504);
        expect(glyph.y).toBeGreaterThanOrEqual(0);
        expect(glyph.y).toBeLessThanOrEqual(device.heightPx);

        const coordKey = `${glyph.x.toFixed(2)},${glyph.y.toFixed(2)}`;
        expect(seenCoords.has(coordKey)).toBe(false);
        seenCoords.add(coordKey);
      }

      device.destroy({ children: true });
    });

    it('invalidates detailedView cleanly on setActiveFace() and rebuilds lazily for rearPorts', () => {
      const catalogItem = createSwitchCatalogItem();
      const device = new DeviceContainer(createSwitchInstance(), catalogItem);

      // Build front detailed ports, then drop back to STANDARD
      device.setLOD(LODTier.DETAILED);
      expect(device.detailedView.children.length).toBe(52);
      device.setLOD(LODTier.STANDARD);

      // Flipping to rear while at STANDARD must clear & defer rebuild until DETAILED
      device.setActiveFace('rear');
      expect(device.isDetailedBuilt).toBe(false);
      expect(device.detailedView.children.length).toBe(0);

      // Entering DETAILED on rear face builds the 3 rearPorts parametrically
      device.setLOD(LODTier.DETAILED);
      expect(device.isDetailedBuilt).toBe(true);
      expect(device.detailedView.children.length).toBe(3);

      const expectedRear = assignParametricPortCoords(catalogItem.rearPorts!, device.uHeight, {
        preserveExisting: true,
        category: catalogItem.category,
        defaultFacing: 'rear',
      });
      for (let i = 0; i < expectedRear.length; i++) {
        const glyph = device.detailedView.children[i]!;
        expect(glyph.x).toBeCloseTo(24 + expectedRear[i]!.xPct! * 480, 4);
        expect(glyph.y).toBeCloseTo(expectedRear[i]!.yPct! * device.heightPx, 4);
      }

      device.destroy({ children: true });
    });
  });

  describe('RackContainer Reuse & Power/BTU Overview Telemetry', () => {
    const catalog = new Map<string, DeviceCatalogItem>([
      [
        'sw-500w',
        {
          id: 'sw-500w',
          name: 'Switch 500W',
          category: 'switch',
          u: 1,
          manufacturer: 'Cisco',
          powerWatts: 500,
          ports: [{ id: 'p1', name: 'P1', type: 'rj45' }],
        },
      ],
      [
        'srv-750w',
        {
          id: 'srv-750w',
          name: 'Server 750W',
          category: 'server',
          u: 2,
          manufacturer: 'Dell',
          powerWatts: 750,
          ports: [{ id: 'n1', name: 'NIC1', type: 'rj45' }],
        },
      ],
      [
        'pdu-3680w',
        {
          id: 'pdu-3680w',
          name: 'Rack PDU 16A',
          category: 'pdu',
          u: 1,
          manufacturer: 'APC',
          powerWatts: 3680,
          ports: [{ id: 'out1', name: 'Out 1', type: 'c13' }],
        },
      ],
    ]);

    function getBadgeText(rack: RackContainer): string {
      const textNode = rack.badgeContainer.children.find((c): c is Text => c instanceof Text);
      return textNode ? textNode.text : '';
    }

    it('reuses DeviceContainer on move and updates both position and dev.instance.startU', () => {
      const rackModel: RackModel = {
        id: 'rack_move',
        name: 'Core Rack A',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 0,
        devices: [
          {
            instanceId: 'dev_1',
            catalogId: 'sw-500w',
            rackId: 'rack_move',
            startU: 10,
            uHeight: 1,
            face: 'front',
          },
        ],
      };

      const rack = new RackContainer(rackModel);
      rack.syncDevices(rackModel.devices, catalog);

      const initialDev = rack.deviceMap.get('dev_1')!;
      expect(initialDev.instance.startU).toBe(10);
      expect(initialDev.y).toBe(32 + (42 - 10) * 32);

      // Move dev_1 from U10 to U25 (immutable new DeviceInstance object)
      const movedDevices: DeviceInstance[] = [
        {
          ...rackModel.devices[0]!,
          startU: 25,
        },
      ];
      rack.syncDevices(movedDevices, catalog);

      const reusedDev = rack.deviceMap.get('dev_1')!;
      expect(reusedDev).toBe(initialDev); // Container reused
      expect(reusedDev.instance.startU).toBe(25); // Not stale!
      expect(reusedDev.y).toBe(32 + (42 - 25) * 32);

      rack.destroy({ children: true });
    });

    it('renders real power/BTU telemetry from calculateRackPowerBudget and handles empty racks', () => {
      const emptyRackModel: RackModel = {
        id: 'rack_power',
        name: 'Compute Cab 1',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1200,
        positionX: 0,
        devices: [],
      };

      const rack = new RackContainer(emptyRackModel);
      expect(rack.powerBudget?.totalWatts).toBe(0);
      expect(rack.powerBudget?.totalBtuPerHour).toBe(0);
      expect(getBadgeText(rack)).toContain('Power: 0W');
      expect(getBadgeText(rack)).toContain('0 BTU/h');

      // Populate with 500W switch + 750W server + 3680W PDU => 1250W load
      rack.syncDevices(
        [
          { instanceId: 'd1', catalogId: 'sw-500w', rackId: 'rack_power', startU: 10, uHeight: 1, face: 'front' },
          { instanceId: 'd2', catalogId: 'srv-750w', rackId: 'rack_power', startU: 12, uHeight: 2, face: 'front' },
          { instanceId: 'd3', catalogId: 'pdu-3680w', rackId: 'rack_power', startU: 1, uHeight: 1, face: 'rear' },
        ],
        catalog
      );

      const expectedBtu = Math.round(1250 * BTU_PER_WATT);
      expect(rack.powerBudget?.totalWatts).toBe(1250);
      expect(Math.round(rack.powerBudget?.totalBtuPerHour ?? 0)).toBe(expectedBtu);
      expect(rack.powerBudget?.pduUtilizationPct).toBeCloseTo((1250 / 3680) * 100, 1);

      const badgeText = getBadgeText(rack);
      expect(badgeText).toContain('Devices: 3');
      expect(badgeText).toContain('1250W');
      expect(badgeText).toContain(`${expectedBtu} BTU/h`);
      expect(badgeText).toContain('PDU 34%');

      rack.destroy({ children: true });
    });
  });

  describe('OrganizerArtwork & BundleArtwork', () => {
    it('batches drawBundle Velcro straps without per-strap fill explosion and skips degenerate spans', () => {
      const g = new Graphics();
      const fillSpy = vi.spyOn(g, 'fill');

      // Long vertical shared run spanning multiple strap intervals
      drawBundle(g, {
        rack: 'rack-1',
        vertical: true,
        axis: 28,
        start: 20,
        end: 260,
        width: 14,
        ids: ['c1', 'c2', 'c3'],
        colors: [0x2563eb, 0x10b981, 0xf59e0b],
      });
      expect(fillSpy.mock.calls.length).toBeGreaterThan(0);
      expect(fillSpy.mock.calls.length).toBeLessThanOrEqual(8);

      // Short horizontal run (< 42px) renders single strap in batched fills
      fillSpy.mockClear();
      drawBundle(g, {
        rack: 'rack-1',
        vertical: false,
        axis: 120,
        start: 100,
        end: 132,
        width: 10,
        ids: ['c1', 'c2'],
        colors: [0x2563eb, 0x10b981],
      });
      expect(fillSpy.mock.calls.length).toBeGreaterThan(0);
      expect(fillSpy.mock.calls.length).toBeLessThanOrEqual(8);

      // Degenerate run (end - start <= 4) returns early without filling
      fillSpy.mockClear();
      drawBundle(g, {
        rack: 'rack-1',
        vertical: true,
        axis: 28,
        start: 50,
        end: 52,
        width: 10,
        ids: ['c1', 'c2'],
        colors: [0x2563eb, 0x10b981],
      });
      expect(fillSpy).not.toHaveBeenCalled();

      g.destroy();
    });

    it('renders paintOrganizer across all 6 organizer kinds for front and backplate layers cleanly', () => {
      const kinds = [
        { id: 'org-finger', name: 'Horizontal Finger Duct 1U', modelTag: 'finger' },
        { id: 'org-duct', name: 'Slotted Duct 1U', modelTag: 'duct' },
        { id: 'org-dring', name: 'D-Ring Manager 1U', modelTag: 'd-ring' },
        { id: 'org-metal', name: 'Metal Ring Manager 1U', modelTag: 'ring' },
        { id: 'org-brush', name: 'Brush Panel 1U', modelTag: 'brush' },
        { id: 'org-pass', name: 'Pass-Through Panel 1U', modelTag: 'pass' },
      ];

      for (const spec of kinds) {
        const item: DeviceCatalogItem = {
          id: spec.id,
          name: spec.name,
          modelTag: spec.modelTag,
          category: 'organizer',
          u: 1,
          manufacturer: 'Cisco',
          ports: [],
        };

        for (const front of [false, true]) {
          let drawOps = 0;
          const mockCtx = {
            fillStyle: '',
            fillRect: vi.fn(() => { drawOps += 1; }),
            beginPath: vi.fn(),
            roundRect: vi.fn(),
            fill: vi.fn(() => { drawOps += 1; }),
            createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
          } as unknown as CanvasRenderingContext2D;

          paintOrganizer(mockCtx, item, front);
          if ((spec.modelTag === 'brush' || spec.modelTag === 'pass') && front) {
            expect(drawOps).toBe(0);
          } else {
            expect(drawOps).toBeGreaterThan(0);
          }
        }
      }
    });
  });

  describe('CableFinish RJ45 Plugs & Jackets', () => {
    it('batches drawCableJackets in exactly 5 strokes regardless of cable count', () => {
      const g = new Graphics();
      const strokeSpy = vi.spyOn(g, 'stroke');

      const single = packTestCables([
        { id: 'c1', rackId: 'rack-1', color: 0x0ea5e9, points: [[100, 100], [100, 140], [220, 140]] },
      ]);
      drawCableJackets(g, single, [0], 0x0ea5e9, 2.0);
      expect(strokeSpy).toHaveBeenCalledTimes(5);

      strokeSpy.mockClear();
      const batch = packTestCables(
        Array.from({ length: 8 }, (_, idx) => ({
          id: `c-${idx}`,
          rackId: 'rack-1',
          color: 0x0ea5e9,
          points: [[100 + idx * 12, 100], [100 + idx * 12, 140], [240, 140]],
        }))
      );
      drawCableJackets(g, batch, [0, 1, 2, 3, 4, 5, 6, 7], 0x0ea5e9, 2.0);
      expect(strokeSpy).toHaveBeenCalledTimes(5);

      g.destroy();
    });

    it('batches drawCablePlugs for multi-cable RJ45 with active LEDs and SFP runs, and handles continuations/zero-length segments', () => {
      const g = new Graphics();
      const fillSpy = vi.spyOn(g, 'fill');

      // 8 RJ45 copper cables with active port LEDs
      const copperData: CableRenderBatchData = {
        ...packTestCables(
          Array.from({ length: 8 }, (_, idx) => ({
            id: `cu-${idx}`,
            rackId: 'rack-1',
            color: 0x0ea5e9,
            categoryCode: 0,
            points: [[80 + idx * 12, 100], [80 + idx * 12, 132], [180, 132], [180, 160]],
          }))
        ),
        appearance: () => ({
          caption: 'C-012',
          start: { copper: true, lampY: -2.82 },
          end: { copper: true, lampY: 2.82 },
        }),
      };
      drawCablePlugs(g, copperData, [0, 1, 2, 3, 4, 5, 6, 7], 0x0ea5e9);
      expect(fillSpy.mock.calls.length).toBeGreaterThan(0);
      expect(fillSpy.mock.calls.length).toBeLessThanOrEqual(22);

      // 4 fiber/SFP non-RJ45 cables without lamps
      fillSpy.mockClear();
      const fiberData: CableRenderBatchData = {
        ...packTestCables(
          Array.from({ length: 4 }, (_, idx) => ({
            id: `fb-${idx}`,
            rackId: 'rack-1',
            color: 0xf59e0b,
            categoryCode: 1,
            points: [[320 + idx * 14, 100], [320 + idx * 14, 130], [420, 130]],
          }))
        ),
        appearance: () => ({
          caption: 'F-001',
          start: { copper: false },
          end: { copper: false },
        }),
      };
      drawCablePlugs(g, fiberData, [0, 1, 2, 3], 0xf59e0b);
      expect(fillSpy.mock.calls.length).toBeGreaterThan(0);
      expect(fillSpy.mock.calls.length).toBeLessThanOrEqual(22);

      // Zero-length segments and continuation endpoint on a 2-point stub skip cleanly
      fillSpy.mockClear();
      const degenerate: CableRenderBatchData = {
        ...packTestCables([
          { id: 'zero', rackId: 'rack-1', color: 0x0ea5e9, points: [[100, 100], [100, 100]] },
        ]),
        continuations: new Set([0]),
      };
      drawCablePlugs(g, degenerate, [0], 0x0ea5e9);
      expect(fillSpy).not.toHaveBeenCalled();

      g.destroy();
    });
  });
});
