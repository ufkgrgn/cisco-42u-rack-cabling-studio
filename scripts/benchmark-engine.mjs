#!/usr/bin/env node
/**
 * Phase 2 Headless 2D Engine Benchmark (Spatial, Cable Auto-Router, R-Tree & SceneGraph Culling/LOD)
 *
 * Benchmarks synthetic 10, 50, and 100-rack topologies (up to 3,000 devices / 5,000 cables) for:
 *  1. Parametric World Geometry build (`buildWorldGeometryIndex`)
 *  2. Pure TS Headless Cable Auto-Routing (`routeCablesPacked`)
 *  3. STR R-Tree Bulk Load (`SpatialRTree.load` for ports and cables)
 *  4. R-Tree `queryPoint` latency (`p50 / p95` across 1,000 spatial lookups)
 *  5. Packed Polyline `hitTestPackedCables` latency (`p50 / p95` across 1,000 picking queries)
 *  6. Simulated Pan/Zoom `SceneGraph.updateViewport` Frustum Culling + 3-Tier LOD +
 *     `CableBatchRenderer` culling frame time (`p50 / p95` vs Gold Standard <= 8ms)
 *
 * Usage:
 *   node scripts/benchmark-engine.mjs
 *   node scripts/benchmark-engine.mjs --json
 *   node scripts/benchmark-engine.mjs --scales=10,50,100
 */

import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { execSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    json: false,
    scales: [10, 50, 100],
    devicesPerRack: 30,
    cablesPerRack: 50,
    iterations: 10,
    warmup: 2,
    queries: 1000,
    panFrames: 120,
  };
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg.startsWith('--scales=')) {
      opts.scales = arg
        .slice('--scales='.length)
        .split(',')
        .map((s) => Number.parseInt(s, 10))
        .filter((n) => n > 0);
    } else if (arg.startsWith('--iterations=')) {
      opts.iterations = Math.max(3, Number.parseInt(arg.slice('--iterations='.length), 10) || 10);
    } else if (arg.startsWith('--queries=')) {
      opts.queries = Math.max(100, Number.parseInt(arg.slice('--queries='.length), 10) || 1000);
    } else if (arg.startsWith('--pan-frames=')) {
      opts.panFrames = Math.max(20, Number.parseInt(arg.slice('--pan-frames='.length), 10) || 120);
    }
  }
  return opts;
}

function summarize(samples, decimals = 3) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const percentile = (p) => {
    if (n === 0) return 0;
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
    return sorted[idx];
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const round = (v) => Number(v.toFixed(decimals));
  return {
    n,
    minMs: round(sorted[0] ?? 0),
    p50Ms: round(percentile(50)),
    p95Ms: round(percentile(95)),
    maxMs: round(sorted[n - 1] ?? 0),
    meanMs: round(n > 0 ? sum / n : 0),
  };
}

function measure(fn, { iterations, warmup }, decimals = 3) {
  for (let i = 0; i < warmup; i++) {
    fn(i, true);
  }
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn(i, false);
    samples.push(performance.now() - t0);
  }
  return summarize(samples, decimals);
}

/** Deterministic PRNG (Mulberry32) for repeatable query points across runs */
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates deterministic, physically valid multi-rack topologies matching
 * `scripts/benchmark-core.mjs` (42U racks, 30 devices/rack, 50 cables/rack).
 */
function buildSyntheticTopology(rackCount, devicesPerRack, cablesPerRack) {
  const half = Math.floor(devicesPerRack / 2);
  const racks = [];
  const cables = [];
  const colors = ['#2563eb', '#0ea5e9', '#10b981', '#f59e0b', '#8b5cf6'];

  for (let r = 0; r < rackCount; r++) {
    const rackId = `rack-${r + 1}`;
    const devices = [];
    for (let d = 0; d < devicesPerRack; d++) {
      const uPos = d + 1;
      devices.push({
        instanceId: `dev-r${r + 1}-d${d + 1}`,
        catalogId: 'cisco-catalyst-9300-48p',
        rackId,
        startU: uPos,
        uHeight: 1,
        face: 'front',
        customLabel: `R${r + 1}-D${d + 1}`,
      });
    }
    racks.push({
      id: rackId,
      name: `Rack ${r + 1}`,
      totalU: 42,
      widthMm: 600,
      depthMm: 1000,
      maxLoadKg: 1000,
      positionX: r * 754,
      devices,
    });
  }

  const crossRackPerRack = rackCount > 1 ? Math.min(2, cablesPerRack) : 0;
  const intraRackPerRack = cablesPerRack - crossRackPerRack;

  let cableIdx = 0;
  for (let r = 0; r < rackCount; r++) {
    const rackId = `rack-${r + 1}`;
    for (let i = 0; i < intraRackPerRack; i++) {
      const srcIdx = i % half;
      const dstIdx = half + (i % half);
      const portNum = Math.floor(i / half) + 1;
      cableIdx++;
      cables.push({
        id: `cbl-${cableIdx}`,
        from: {
          rackId,
          deviceInstanceId: `dev-r${r + 1}-d${srcIdx + 1}`,
          portId: `port_${portNum}`,
          face: 'front',
        },
        to: {
          rackId,
          deviceInstanceId: `dev-r${r + 1}-d${dstIdx + 1}`,
          portId: `port_${portNum}`,
          face: 'front',
        },
        color: colors[i % colors.length],
        category: 'copper',
        routingStyle: 'structured',
      });
    }

    const nextR = (r + 1) % rackCount;
    const nextRackId = `rack-${nextR + 1}`;
    for (let k = 0; k < crossRackPerRack; k++) {
      cableIdx++;
      cables.push({
        id: `cbl-${cableIdx}`,
        from: {
          rackId,
          deviceInstanceId: `dev-r${r + 1}-d${k + 1}`,
          portId: `uplink_${k + 49}`,
          face: 'front',
        },
        to: {
          rackId: nextRackId,
          deviceInstanceId: `dev-r${nextR + 1}-d${half + k + 1}`,
          portId: `uplink_${k + 49}`,
          face: 'front',
        },
        color: '#facc15',
        category: 'fiber',
        routingStyle: 'structured',
      });
    }
  }

  return { racks, cables };
}

function getGitInfo() {
  try {
    const branch = execSync('git branch --show-current', { cwd: ROOT, encoding: 'utf8' }).trim();
    const sha = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
    return { branch, sha };
  } catch {
    return { branch: 'unknown', sha: 'unknown' };
  }
}

async function loadEngineModules() {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: {
      alias: {
        '@': path.resolve(ROOT, 'src'),
        '@app': path.resolve(ROOT, 'src/app'),
        '@core': path.resolve(ROOT, 'src/core'),
        '@engine': path.resolve(ROOT, 'src/engine'),
      },
    },
  });

  const [spatialMod, routerMod, sceneMod, canvasMod, catalogMod, interactionMod] = await Promise.all([
    server.ssrLoadModule('/src/engine/spatial/index.ts'),
    server.ssrLoadModule('/src/engine/cabling/index.ts'),
    server.ssrLoadModule('/src/engine/scene/SceneGraph.ts'),
    server.ssrLoadModule('/src/engine/canvas/PixiCanvas.ts'),
    server.ssrLoadModule('/src/core/catalog/catalogRegistry.ts'),
    server.ssrLoadModule('/src/engine/interaction/PortInteractionController.ts'),
  ]);

  return {
    close: () => server.close(),
    buildWorldGeometryIndex: spatialMod.buildWorldGeometryIndex,
    SpatialRTree: spatialMod.SpatialRTree,
    hitTestPackedCables: spatialMod.hitTestPackedCables,
    routeCablesPacked: routerMod.routeCablesPacked,
    SceneGraph: sceneMod.SceneGraph,
    buildCableRouteInput: canvasMod.buildCableRouteInput,
    catalogRegistry: catalogMod.catalogRegistry,
    PortInteractionController: interactionMod.PortInteractionController,
  };
}

function printHumanReport(report) {
  console.log('=== Rack Studio Phase 2 Headless Engine Benchmark ===');
  console.log(`Timestamp : ${report.meta.timestamp}`);
  console.log(`Git       : ${report.meta.git.branch} @ ${report.meta.git.sha}`);
  console.log(
    `Runtime   : Node ${report.meta.nodeVersion} (${report.meta.platform}/${report.meta.arch}, ${report.meta.cpuModel})`
  );
  console.log(
    `Sampling  : ${report.meta.iterations} iterations (+${report.meta.warmup} warmup) | ${report.meta.queries} spatial queries | ${report.meta.panFrames} simulated pan/zoom frames`
  );
  console.log('');

  for (const s of report.scenarios) {
    console.log(
      `[Scale: ${s.rackCount} racks | ${s.deviceCount} devices | ${s.portCount} ports | ${s.cableCount} cables | ${s.routedVertices} vertices (${(s.vertexBufferBytes / 1024).toFixed(1)} KB)]`
    );
    const rows = [
      ['World Geometry Build', s.worldGeometryBuild],
      ['Cable Auto-Route (routeCablesPacked)', s.routeCablesPacked],
      ['Cable R-Tree Bulk Load (STR)', s.cableRTreeBulkLoad],
      ['Port R-Tree Bulk Load (STR)', s.portRTreeBulkLoad],
      ['Port geometry + index after single rack edit', s.portIndexAfterEdit],
      [`Cable R-Tree queryPoint (${report.meta.queries}x)`, s.cableQueryPoint],
      [`Port R-Tree queryPoint (${report.meta.queries}x)`, s.portQueryPoint],
      [`hitTestPackedCables (${report.meta.queries}x)`, s.hitTestPackedCables],
      ['SceneGraph.syncRacks + setCableGeometry', s.sceneInitialBuild],
      ['SceneGraph.updateViewport steady pan (culling+LOD+cables)', s.updateViewportPanZoom],
      ['SceneGraph.updateViewport LOD tier transition (4x)', s.lodTransition],
    ];
    for (const [label, stats] of rows) {
      console.log(
        `  ${label.padEnd(44)} p50=${String(stats.p50Ms).padStart(8)} ms | p95=${String(stats.p95Ms).padStart(8)} ms | max=${String(stats.maxMs).padStart(8)} ms`
      );
    }
    console.log(
      `  Culling during pan: avg visible racks=${s.panTelemetry.avgVisibleRacks}/${s.rackCount} | avg visible cable batches=${s.panTelemetry.avgVisibleCableBatches}/${s.panTelemetry.totalCableBatches} | base batch rebuilds during pan=${s.panTelemetry.batchRebuildsDuringPan}`
    );
    console.log('');
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const engine = await loadEngineModules();

  try {
    const scenarios = [];

    for (const rackCount of opts.scales) {
      const { racks, cables } = buildSyntheticTopology(
        rackCount,
        opts.devicesPerRack,
        opts.cablesPerRack
      );

      const heavyOpts = {
        iterations: Math.min(opts.iterations, 8),
        warmup: Math.min(opts.warmup, 2),
      };
      // 1. World geometry build
      let geometry = null;
      const worldGeometryBuild = measure(() => {
        geometry = engine.buildWorldGeometryIndex(racks, engine.catalogRegistry, 'front');
      }, heavyOpts);

      const portCount = geometry.portsByKey.size;
      // 2. Cable routing (`routeCablesPacked`)
      const routeInput = engine.buildCableRouteInput(geometry, cables);
      if (routeInput.cables.length !== cables.length) {
        throw new Error('Synthetic cable endpoints do not match the current catalog');
      }
      let packed = null;
      const routeCablesPacked = measure(() => {
        packed = engine.routeCablesPacked(routeInput);
      }, heavyOpts);
      // 3. R-Tree bulk load (Cables & Ports)
      const cableEntries = [];
      for (let i = 0; i < packed.cableIds.length; i++) {
        const bIdx = i * 4;
        cableEntries.push({
          minX: packed.bounds[bIdx],
          minY: packed.bounds[bIdx + 1],
          maxX: packed.bounds[bIdx + 2],
          maxY: packed.bounds[bIdx + 3],
          item: i,
        });
      }

      const portEntries = [];
      for (const port of geometry.portsByKey.values()) {
        portEntries.push({
          minX: port.x - port.width * 0.5,
          minY: port.y - port.height * 0.5,
          maxX: port.x + port.width * 0.5,
          maxY: port.y + port.height * 0.5,
          item: port,
        });
      }

      const cableTree = new engine.SpatialRTree(16);
      const cableRTreeBulkLoad = measure(() => {
        cableTree.load(cableEntries);
      }, { iterations: opts.iterations, warmup: opts.warmup });

      const portTree = new engine.SpatialRTree(16);
      const portRTreeBulkLoad = measure(() => {
        portTree.load(portEntries);
      }, heavyOpts);

      const controller = new engine.PortInteractionController();
      controller.rebuildPortIndex(racks, engine.catalogRegistry);
      const portIndexAfterEdit = measure((iteration) => {
        const [rack, ...others] = racks;
        const [device, ...devices] = rack.devices;
        const moved = { ...device, startU: 40 + iteration % 2 };
        controller.rebuildPortIndex([{ ...rack, devices: [moved, ...devices] }, ...others], engine.catalogRegistry);
      }, heavyOpts);
      controller.dispose();
      // 4. Spatial queries (1,000 deterministic points mixing on-cable, on-port, and random world points)
      const rng = createRng(1337 + rackCount);
      const worldWidth = rackCount * 754;
      const worldHeight = 42 * 32 + 64;
      const queryPoints = [];
      for (let q = 0; q < opts.queries; q++) {
        if (q % 2 === 0 && packed.cableIds.length > 0) {
          // Point near a real cable midpoint
          const cIdx = Math.floor(rng() * packed.cableIds.length);
          const vOff = packed.vertexOffsets[cIdx];
          const vCnt = packed.vertexCounts[cIdx];
          const midV = vOff + Math.floor(vCnt / 2);
          queryPoints.push({
            x: packed.vertices[midV * 2] + (rng() - 0.5) * 4,
            y: packed.vertices[midV * 2 + 1] + (rng() - 0.5) * 4,
          });
        } else {
          queryPoints.push({
            x: rng() * worldWidth,
            y: rng() * worldHeight,
          });
        }
      }

      // Warm up query paths
      for (let i = 0; i < 50; i++) {
        const pt = queryPoints[i % queryPoints.length];
        cableTree.queryPoint(pt.x, pt.y, 8);
        portTree.queryPoint(pt.x, pt.y, 4);
        engine.hitTestPackedCables(
          cableTree,
          packed.vertices,
          packed.vertexOffsets,
          packed.vertexCounts,
          pt.x,
          pt.y,
          8
        );
      }

      const cableQuerySamples = new Array(opts.queries);
      for (let i = 0; i < opts.queries; i++) {
        const pt = queryPoints[i];
        const t0 = performance.now();
        cableTree.queryPoint(pt.x, pt.y, 8);
        cableQuerySamples[i] = performance.now() - t0;
      }

      const portQuerySamples = new Array(opts.queries);
      for (let i = 0; i < opts.queries; i++) {
        const pt = queryPoints[i];
        const t0 = performance.now();
        portTree.queryPoint(pt.x, pt.y, 4);
        portQuerySamples[i] = performance.now() - t0;
      }

      const hitTestSamples = new Array(opts.queries);
      for (let i = 0; i < opts.queries; i++) {
        const pt = queryPoints[i];
        const t0 = performance.now();
        engine.hitTestPackedCables(
          cableTree,
          packed.vertices,
          packed.vertexOffsets,
          packed.vertexCounts,
          pt.x,
          pt.y,
          8
        );
        hitTestSamples[i] = performance.now() - t0;
      }
      // 5. Simulated Pan/Zoom SceneGraph.updateViewport culling + LOD + CableBatchRenderer
      const sceneGraph = new engine.SceneGraph();
      const tInit0 = performance.now();
      sceneGraph.syncRacks(racks, engine.catalogRegistry);
      sceneGraph.setCableGeometry(packed);
      const sceneInitialBuildMs = performance.now() - tInit0;
      const initialBuildGen = sceneGraph.cableBatchRenderer.getBuildGeneration();

      const screenW = 1600;
      const screenH = 1000;
      const phases = [
        { name: 'overview', zoom: 0.25, span: worldWidth },
        { name: 'standard', zoom: 0.75, span: worldWidth },
        { name: 'detailed', zoom: 1.25, span: Math.min(worldWidth, 10 * 754) },
        { name: 'micro', zoom: 2.5, span: Math.min(worldWidth, 5 * 754) },
      ];
      const framesPerPhase = Math.max(10, Math.floor(opts.panFrames / phases.length));
      const panSamples = [];
      const lodTransitionSamples = [];
      let sumVisibleRacks = 0;
      let sumVisibleBatches = 0;
      let totalCableBatches = 0;
      let measuredFrames = 0;

      for (const phase of phases) {
        const zoom = phase.zoom;
        const run = (frame, measure) => {
          const t = frame / Math.max(1, framesPerPhase - 1);
          const panWorldX = t * Math.max(0, phase.span - screenW / zoom);
          const panWorldY = Math.sin(t * Math.PI * 2) * 120;
          const t0 = performance.now();
          const res = sceneGraph.updateViewport(screenW, screenH, zoom, (sx, sy) => ({
            x: sx / zoom + panWorldX,
            y: sy / zoom + panWorldY,
          }));
          const dt = performance.now() - t0;
          if (measure) {
            panSamples.push(dt);
            sumVisibleRacks += res.culling.visibleRacks;
            sumVisibleBatches += res.cables.visibleBatches;
            totalCableBatches = res.cables.totalBatches;
            measuredFrames++;
          }
          return { dt, res };
        };
        // LOD tier transition frame (measured separately: applyLOD over all racks)
        const trans = run(0, false);
        lodTransitionSamples.push(trans.dt);
        // Unmeasured warm sweep (lazy DeviceContainer builds for newly visible racks)
        for (let f = 0; f < framesPerPhase; f++) run(f, false);
        // Measured steady-state pan sweep
        for (let f = 0; f < framesPerPhase; f++) run(f, true);
      }

      const finalBuildGen = sceneGraph.cableBatchRenderer.getBuildGeneration();
      sceneGraph.destroy();

      scenarios.push({
        rackCount,
        deviceCount: rackCount * opts.devicesPerRack,
        portCount,
        cableCount: packed.cableIds.length,
        routedVertices: packed.vertices.length / 2,
        vertexBufferBytes: packed.vertices.byteLength,
        worldGeometryBuild,
        routeCablesPacked,
        cableRTreeBulkLoad,
        portRTreeBulkLoad,
        portIndexAfterEdit,
        cableQueryPoint: summarize(cableQuerySamples, 4),
        portQueryPoint: summarize(portQuerySamples, 4),
        hitTestPackedCables: summarize(hitTestSamples, 4),
        sceneInitialBuild: summarize([sceneInitialBuildMs], 3),
        updateViewportPanZoom: summarize(panSamples, 4),
        lodTransition: summarize(lodTransitionSamples, 4),
        panTelemetry: {
          avgVisibleRacks: Number((sumVisibleRacks / measuredFrames).toFixed(1)),
          avgVisibleCableBatches: Number((sumVisibleBatches / measuredFrames).toFixed(1)),
          totalCableBatches,
          batchRebuildsDuringPan: finalBuildGen - initialBuildGen,
        },
      });
    }

    const report = {
      meta: {
        timestamp: new Date().toISOString(),
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        cpuModel: os.cpus()[0]?.model || 'unknown',
        cpuCount: os.cpus().length,
        git: getGitInfo(),
        scales: opts.scales,
        devicesPerRack: opts.devicesPerRack,
        cablesPerRack: opts.cablesPerRack,
        iterations: opts.iterations,
        warmup: opts.warmup,
        queries: opts.queries,
        panFrames: opts.panFrames,
      },
      scenarios,
    };

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport(report);
    }
  } finally {
    await engine.close();
  }
}

main().catch((err) => {
  console.error('Engine benchmark failed:', err);
  process.exitCode = 1;
});




