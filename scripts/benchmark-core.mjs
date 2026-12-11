#!/usr/bin/env node
/**
 * Headless Core Benchmark & Asset Footprint Inventory
 *
 * Benchmarks synthetic 10, 50, and 100-rack topologies (up to 5,000 cables) for:
 *  1. Legacy `ProjectDocument.capture()` and `ProjectDocument.normalize()` deep-copy latency
 *  2. Modern `src/core` `migrateToV3()`, `useProjectStore` (`setProject`, `mutate`),
 *     `useHistoryStore` (`AddCableCommand`, `MoveDeviceCommand` execute/undo/redo),
 *     and reference Immer `produce()` structural-sharing latency
 *  3. Current asset/script footprint (`index.html`, `<script>` tags, CSS files, `js/` bytes)
 *
 * Usage:
 *   node scripts/benchmark-core.mjs
 *   node scripts/benchmark-core.mjs --json
 *   node scripts/benchmark-core.mjs --scales=10,50,100 --iterations=20
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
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
    iterations: 20,
    warmup: 3,
  };
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg.startsWith('--scales=')) {
      opts.scales = arg.slice('--scales='.length).split(',').map((s) => Number.parseInt(s, 10)).filter((n) => n > 0);
    } else if (arg.startsWith('--devices-per-rack=')) {
      opts.devicesPerRack = Math.max(2, Number.parseInt(arg.slice('--devices-per-rack='.length), 10) || 30);
    } else if (arg.startsWith('--cables-per-rack=')) {
      opts.cablesPerRack = Math.max(1, Number.parseInt(arg.slice('--cables-per-rack='.length), 10) || 50);
    } else if (arg.startsWith('--iterations=')) {
      opts.iterations = Math.max(3, Number.parseInt(arg.slice('--iterations='.length), 10) || 25);
    } else if (arg.startsWith('--warmup=')) {
      opts.warmup = Math.max(0, Number.parseInt(arg.slice('--warmup='.length), 10) || 3);
    }
  }
  return opts;
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const percentile = (p) => {
    if (n === 0) return 0;
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
    return sorted[idx];
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    n,
    minMs: Number(sorted[0].toFixed(3)),
    p50Ms: Number(percentile(50).toFixed(3)),
    p95Ms: Number(percentile(95).toFixed(3)),
    maxMs: Number(sorted[n - 1].toFixed(3)),
    meanMs: Number((sum / n).toFixed(3)),
  };
}

function measure(fn, { iterations, warmup }) {
  for (let i = 0; i < warmup; i++) {
    fn(i, true);
  }
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    fn(i, false);
    samples.push(performance.now() - start);
  }
  return summarize(samples);
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}

function sumBytes(files) {
  let total = 0;
  for (const f of files) {
    if (fs.existsSync(f)) total += fs.statSync(f).size;
  }
  return total;
}

function collectAssetFootprint() {
  const indexHtmlPath = path.join(ROOT, 'index.html');
  const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  const indexHtmlBytes = Buffer.byteLength(indexHtml, 'utf8');

  const scriptSrcMatches = [...indexHtml.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]);
  const allScriptTagCount = (indexHtml.match(/<script\b/gi) || []).length;
  const inlineScriptCount = allScriptTagCount - scriptSrcMatches.length;

  const cssHrefMatches = [
    ...indexHtml.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi),
    ...indexHtml.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']stylesheet["'][^>]*>/gi),
  ].map((m) => m[1]);
  const uniqueCssHrefs = [...new Set(cssHrefMatches)];

  const scriptBreakdown = {
    totalExternal: scriptSrcMatches.length,
    inline: inlineScriptCount,
    js2d: scriptSrcMatches.filter((s) => s.startsWith('js/2d/')).length,
    jsVendor: scriptSrcMatches.filter((s) => s.startsWith('js/vendor/')).length,
    jsPixiBundle: scriptSrcMatches.filter((s) => s === 'js/pixi.min.js').length,
    jsOther: scriptSrcMatches.filter((s) => !s.startsWith('js/2d/') && !s.startsWith('js/vendor/') && s !== 'js/pixi.min.js').length,
  };

  const referencedScriptFiles = scriptSrcMatches.map((rel) => path.join(ROOT, rel));
  const referencedCssFiles = uniqueCssHrefs.map((rel) => path.join(ROOT, rel));

  const jsAllFiles = walkFiles(path.join(ROOT, 'js'));
  const js2dFiles = walkFiles(path.join(ROOT, 'js', '2d'));
  const jsVendorFiles = walkFiles(path.join(ROOT, 'js', 'vendor'));
  const jsSrcFiles = walkFiles(path.join(ROOT, 'js', 'src'));
  const cssAllFiles = walkFiles(path.join(ROOT, 'css'));
  const srcAllFiles = walkFiles(path.join(ROOT, 'src'));

  const compiledBundles = ['js/pixi.min.js', 'js/studio3d.js', 'js/studio3d-ui.js', 'js/workspace-yjs.js']
    .map((rel) => {
      const full = path.join(ROOT, rel);
      return { file: rel, bytes: fs.existsSync(full) ? fs.statSync(full).size : 0 };
    });

  const jsTotalBytes = sumBytes(jsAllFiles);
  const cssTotalBytes = sumBytes(cssAllFiles);
  const srcTotalBytes = sumBytes(srcAllFiles);

  return {
    indexHtmlBytes,
    indexHtmlLines: indexHtml.split(/\r?\n/).length,
    scripts: scriptBreakdown,
    referencedScriptBytes: sumBytes(referencedScriptFiles),
    cssLinksInIndexHtml: uniqueCssHrefs.length,
    referencedCssBytes: sumBytes(referencedCssFiles),
    directories: {
      js: { fileCount: jsAllFiles.length, bytes: jsTotalBytes },
      js2d: { fileCount: js2dFiles.length, bytes: sumBytes(js2dFiles) },
      jsVendor: { fileCount: jsVendorFiles.length, bytes: sumBytes(jsVendorFiles) },
      jsSrc: { fileCount: jsSrcFiles.length, bytes: sumBytes(jsSrcFiles) },
      css: { fileCount: cssAllFiles.length, bytes: cssTotalBytes },
      src: { fileCount: srcAllFiles.length, bytes: srcTotalBytes },
    },
    compiledBundles,
    totals: {
      indexHtmlPlusJsBytes: indexHtmlBytes + jsTotalBytes,
      indexHtmlPlusJsPlusCssBytes: indexHtmlBytes + jsTotalBytes + cssTotalBytes,
    },
  };
}

/**
 * Generates deterministic, physically valid multi-rack topologies compatible
 * with both legacy ProjectDocument (v4.0-studio) and modern ProjectSchemaV3.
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
      const uPos = d + 1; // U1..U30 occupied; U31..U42 free for placement/move tests
      devices.push({
        instanceId: `dev-r${r + 1}-d${d + 1}`,
        catalogKey: 'cisco-catalyst-9300-48p',
        catalogId: 'cisco-catalyst-9300-48p',
        rackId,
        topU: uPos,
        startU: uPos,
        uHeight: 1,
        face: 'front',
        hostname: `SW-R${String(r + 1).padStart(3, '0')}-U${String(uPos).padStart(2, '0')}`,
        ipAddress: `10.${Math.floor(r / 250) + 1}.${(r % 250) + 1}.${d + 10}`,
        customLabel: `R${r + 1}-D${d + 1}`,
      });
    }
    racks.push({
      id: rackId,
      name: `Rack ${r + 1}`,
      heightU: 42,
      totalU: 42,
      widthMm: 600,
      depthMm: 1000,
      maxLoadKg: 1000,
      positionX: r * 750,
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
      const portNum = Math.floor(i / half) + 1; // p1..p4
      cableIdx++;
      cables.push({
        id: `cbl-${cableIdx}`,
        from: {
          rackId,
          instanceId: `dev-r${r + 1}-d${srcIdx + 1}`,
          deviceInstanceId: `dev-r${r + 1}-d${srcIdx + 1}`,
          portId: `p${portNum}`,
          face: 'front',
        },
        to: {
          rackId,
          instanceId: `dev-r${r + 1}-d${dstIdx + 1}`,
          deviceInstanceId: `dev-r${r + 1}-d${dstIdx + 1}`,
          portId: `p${portNum}`,
          face: 'front',
        },
        color: colors[i % colors.length],
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5 + (i % 4) * 0.5,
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
          instanceId: `dev-r${r + 1}-d${k + 1}`,
          deviceInstanceId: `dev-r${r + 1}-d${k + 1}`,
          portId: 'sfp1',
          face: 'front',
        },
        to: {
          rackId: nextRackId,
          instanceId: `dev-r${nextR + 1}-d${half + k + 1}`,
          deviceInstanceId: `dev-r${nextR + 1}-d${half + k + 1}`,
          portId: 'sfp1',
          face: 'front',
        },
        color: '#f59e0b',
        category: 'fiber',
        routingStyle: 'structured',
        lengthMeters: 5.0,
      });
    }
  }

  return {
    version: '4.0-studio',
    timestamp: '2026-12-11T00:00:00.000Z',
    id: `proj-bench-${rackCount}r`,
    name: `Benchmark ${rackCount} Racks`,
    activeRackId: racks[0].id,
    viewMode: 'multi',
    cableRoutingMode: 'structured',
    customCatalog: {},
    racks,
    cables,
  };
}

function loadLegacyProjectDocument() {
  let uuidCounter = 0;
  const context = vm.createContext({
    TextEncoder,
    window: {
      RackStudio: {},
      crypto: { randomUUID: () => `bench-project-${++uuidCounter}` },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/2d/project-records.js'), 'utf8'), context, { filename: 'js/2d/project-records.js' });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/2d/project-document.js'), 'utf8'), context, { filename: 'js/2d/project-document.js' });
  return context.window.RackStudio.ProjectDocument;
}

async function loadModernCore() {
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

  const [migrationMod, projectStoreMod, historyStoreMod, selectionStoreMod, addCableMod, moveDeviceMod, immerMod] =
    await Promise.all([
      server.ssrLoadModule('/src/core/persistence/migration.ts'),
      server.ssrLoadModule('/src/core/state/projectStore.ts'),
      server.ssrLoadModule('/src/core/state/historyStore.ts'),
      server.ssrLoadModule('/src/core/state/selectionStore.ts'),
      server.ssrLoadModule('/src/core/history/commands/AddCableCommand.ts'),
      server.ssrLoadModule('/src/core/history/commands/MoveDeviceCommand.ts'),
      import('immer'),
    ]);

  return {
    close: () => server.close(),
    migrateToV3: migrationMod.migrateToV3,
    useProjectStore: projectStoreMod.useProjectStore,
    useHistoryStore: historyStoreMod.useHistoryStore,
    useSelectionStore: selectionStoreMod.useSelectionStore,
    AddCableCommand: addCableMod.AddCableCommand,
    MoveDeviceCommand: moveDeviceMod.MoveDeviceCommand,
    produce: immerMod.produce,
  };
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

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function printHumanReport(report) {
  console.log('=== Rack Studio Phase 0 Core Benchmark & Asset Footprint ===');
  console.log(`Timestamp : ${report.meta.timestamp}`);
  console.log(`Git       : ${report.meta.git.branch} @ ${report.meta.git.sha}`);
  console.log(`Runtime   : Node ${report.meta.nodeVersion} (${report.meta.platform}/${report.meta.arch}, ${report.meta.cpuModel})`);
  console.log(`Iterations: ${report.meta.iterations} measured (+${report.meta.warmup} warmup)`);
  console.log('');

  console.log('--- 1. Asset & Script Footprint ---');
  const f = report.footprint;
  console.log(`index.html           : ${formatBytes(f.indexHtmlBytes)} (${f.indexHtmlLines} lines)`);
  console.log(`External <script>    : ${f.scripts.totalExternal} (js/2d: ${f.scripts.js2d}, vendor: ${f.scripts.jsVendor}, pixi: ${f.scripts.jsPixiBundle}, other: ${f.scripts.jsOther}; inline: ${f.scripts.inline})`);
  console.log(`Stylesheet <link>    : ${f.cssLinksInIndexHtml} files (${formatBytes(f.referencedCssBytes)} referenced; css/ dir: ${f.directories.css.fileCount} files, ${formatBytes(f.directories.css.bytes)})`);
  console.log(`js/ directory        : ${f.directories.js.fileCount} files, ${formatBytes(f.directories.js.bytes)} (js/2d: ${f.directories.js2d.fileCount} files / ${formatBytes(f.directories.js2d.bytes)})`);
  console.log(`index.html + js/     : ${formatBytes(f.totals.indexHtmlPlusJsBytes)} (${f.totals.indexHtmlPlusJsBytes.toLocaleString('en-US')} bytes)`);
  console.log(`index.html+js/+css/  : ${formatBytes(f.totals.indexHtmlPlusJsPlusCssBytes)} (${f.totals.indexHtmlPlusJsPlusCssBytes.toLocaleString('en-US')} bytes)`);
  console.log(`Compiled bundles     : ${f.compiledBundles.map((b) => `${b.file} (${formatBytes(b.bytes)})`).join(', ')}`);
  console.log(`src/ directory       : ${f.directories.src.fileCount} files, ${formatBytes(f.directories.src.bytes)}`);
  console.log('');

  console.log('--- 2. Topology Benchmarks (ms: p50 / p95 / max) ---');
  for (const s of report.scenarios) {
    console.log(`\n[Scale: ${s.rackCount} racks | ${s.deviceCount} devices | ${s.cableCount} cables | payload ${formatBytes(s.payloadBytes)}]`);
    const rows = [
      ['Legacy ProjectDocument.normalize()', s.legacy.normalize],
      ['Legacy ProjectDocument.capture()', s.legacy.capture],
      ['Modern migrateToV3()', s.modern.migrateToV3],
      ['Modern store.setProject() (Zod)', s.modern.setProject],
      ['Modern store.mutate() [current]', s.modern.storeMutate],
      ['Modern AddCableCommand execute', s.modern.addCable.execute],
      ['Modern AddCableCommand undo', s.modern.addCable.undo],
      ['Modern AddCableCommand redo', s.modern.addCable.redo],
      ['Modern MoveDeviceCommand execute', s.modern.moveDevice.execute],
      ['Modern MoveDeviceCommand undo', s.modern.moveDevice.undo],
      ['Modern MoveDeviceCommand redo', s.modern.moveDevice.redo],
      ['Reference Immer produce() (target)', s.modern.immerProduceReference],
    ];
    for (const [label, stats] of rows) {
      console.log(
        `  ${label.padEnd(36)} p50=${String(stats.p50Ms).padStart(8)} ms | p95=${String(stats.p95Ms).padStart(8)} ms | max=${String(stats.maxMs).padStart(8)} ms | mean=${String(stats.meanMs).padStart(8)} ms`
      );
    }
    console.log(
      `  Structural sharing (racks[1] === prev): current store=${s.modern.structuralSharingCurrentStore} | Immer reference=${s.modern.structuralSharingImmerRef}`
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const footprint = collectAssetFootprint();
  const LegacyProjectDocument = loadLegacyProjectDocument();
  const core = await loadModernCore();

  try {
    const scenarios = [];
    for (const rackCount of opts.scales) {
      const legacyV2 = buildSyntheticTopology(rackCount, opts.devicesPerRack, opts.cablesPerRack);
      const payloadBytes = Buffer.byteLength(JSON.stringify(legacyV2), 'utf8');

      const heavyOpts = { iterations: Math.min(opts.iterations, 10), warmup: Math.min(opts.warmup, 2) };

      // 1. Legacy ProjectDocument normalize & capture
      const legacyNormalizeStats = measure(() => {
        LegacyProjectDocument.normalize(legacyV2);
      }, heavyOpts);

      const initialDoc = LegacyProjectDocument.normalize(legacyV2);
      const legacyState = {
        racks: legacyV2.racks,
        cables: legacyV2.cables,
        customCatalog: legacyV2.customCatalog,
        activeRackId: legacyV2.activeRackId,
        viewMode: legacyV2.viewMode,
        cableRoutingMode: legacyV2.cableRoutingMode,
        projectDocument: initialDoc,
      };
      const legacyCaptureStats = measure(() => {
        LegacyProjectDocument.capture(legacyState);
      }, heavyOpts);

      // 2. Modern migrateToV3
      let migratedV3 = null;
      const migrateStats = measure(() => {
        migratedV3 = core.migrateToV3(legacyV2);
      }, heavyOpts);

      // 3. Modern store.setProject()
      const setProjectStats = measure(() => {
        core.useProjectStore.getState().setProject(migratedV3);
      }, heavyOpts);

      // Ensure clean store + history state
      core.useProjectStore.getState().setProject(migratedV3);
      core.useSelectionStore.getState().clearSelection();
      core.useHistoryStore.getState().clearHistory();

      // 4. Check structural sharing on current useProjectStore.mutate()
      const beforeMutateRacks = core.useProjectStore.getState().project.racks;
      core.useProjectStore.getState().mutate((draft) => {
        draft.racks[0].devices[0].customLabel = 'sharing-probe';
      });
      const afterMutateRacks = core.useProjectStore.getState().project.racks;
      const structuralSharingCurrentStore =
        beforeMutateRacks.length > 1 ? beforeMutateRacks[1] === afterMutateRacks[1] : false;

      // 5. Modern store.mutate() latency
      const storeMutateStats = measure((i) => {
        core.useProjectStore.getState().mutate((draft) => {
          draft.racks[0].devices[0].customLabel = `lbl-${i}`;
        });
      }, { iterations: opts.iterations, warmup: opts.warmup });

      // 6. Modern AddCableCommand execute / undo / redo latency
      core.useProjectStore.getState().setProject(migratedV3);
      core.useHistoryStore.getState().clearHistory();
      const addExecSamples = [];
      const addUndoSamples = [];
      const addRedoSamples = [];
      const totalAddRuns = opts.warmup + opts.iterations;
      for (let i = 0; i < totalAddRuns; i++) {
        const cmd = new core.AddCableCommand({
          id: `bench-add-cbl-${i}`,
          from: { rackId: 'rack-1', deviceInstanceId: 'dev-r1-d1', portId: 'p20', face: 'front' },
          to: { rackId: 'rack-1', deviceInstanceId: 'dev-r1-d2', portId: 'p20', face: 'front' },
          color: '#2563eb',
          category: 'copper',
          routingStyle: 'structured',
          lengthMeters: 2.0,
        });
        const t0 = performance.now();
        const rExec = core.useHistoryStore.getState().executeCommand(cmd);
        const dtExec = performance.now() - t0;
        if (!rExec.success) throw new Error(`AddCableCommand execute failed: ${rExec.error}`);

        const t1 = performance.now();
        const rUndo = core.useHistoryStore.getState().undo();
        const dtUndo = performance.now() - t1;
        if (!rUndo.success) throw new Error(`AddCableCommand undo failed: ${rUndo.error}`);

        const t2 = performance.now();
        const rRedo = core.useHistoryStore.getState().redo();
        const dtRedo = performance.now() - t2;
        if (!rRedo.success) throw new Error(`AddCableCommand redo failed: ${rRedo.error}`);

        // Restore clean port vacancy for next iteration
        const rClean = core.useHistoryStore.getState().undo();
        if (!rClean.success) throw new Error(`AddCableCommand cleanup undo failed: ${rClean.error}`);

        if (i >= opts.warmup) {
          addExecSamples.push(dtExec);
          addUndoSamples.push(dtUndo);
          addRedoSamples.push(dtRedo);
        }
      }

      // 7. Modern MoveDeviceCommand execute / undo / redo latency
      core.useProjectStore.getState().setProject(migratedV3);
      core.useHistoryStore.getState().clearHistory();
      const moveExecSamples = [];
      const moveUndoSamples = [];
      const moveRedoSamples = [];
      const totalMoveRuns = opts.warmup + opts.iterations;
      for (let i = 0; i < totalMoveRuns; i++) {
        const cmd = new core.MoveDeviceCommand({
          instanceId: 'dev-r1-d1',
          targetRackId: 'rack-1',
          targetStartU: 40,
        });
        const t0 = performance.now();
        const rExec = core.useHistoryStore.getState().executeCommand(cmd);
        const dtExec = performance.now() - t0;
        if (!rExec.success) throw new Error(`MoveDeviceCommand execute failed: ${rExec.error}`);

        const t1 = performance.now();
        const rUndo = core.useHistoryStore.getState().undo();
        const dtUndo = performance.now() - t1;
        if (!rUndo.success) throw new Error(`MoveDeviceCommand undo failed: ${rUndo.error}`);

        const t2 = performance.now();
        const rRedo = core.useHistoryStore.getState().redo();
        const dtRedo = performance.now() - t2;
        if (!rRedo.success) throw new Error(`MoveDeviceCommand redo failed: ${rRedo.error}`);

        // Restore device back to U1 for next iteration
        const rClean = core.useHistoryStore.getState().undo();
        if (!rClean.success) throw new Error(`MoveDeviceCommand cleanup undo failed: ${rClean.error}`);

        if (i >= opts.warmup) {
          moveExecSamples.push(dtExec);
          moveUndoSamples.push(dtUndo);
          moveRedoSamples.push(dtRedo);
        }
      }

      // 8. Reference Immer produce() structural sharing latency
      let immerState = migratedV3;
      const immerBeforeRacks = immerState.racks;
      immerState = core.produce(immerState, (draft) => {
        draft.racks[0].devices[0].customLabel = 'immer-probe';
      });
      const structuralSharingImmerRef =
        immerBeforeRacks.length > 1 ? immerBeforeRacks[1] === immerState.racks[1] : false;

      const immerProduceStats = measure((i) => {
        immerState = core.produce(immerState, (draft) => {
          draft.racks[0].devices[0].customLabel = `immer-${i}`;
        });
      }, { iterations: opts.iterations, warmup: opts.warmup });

      scenarios.push({
        rackCount,
        deviceCount: rackCount * opts.devicesPerRack,
        cableCount: legacyV2.cables.length,
        payloadBytes,
        legacy: {
          normalize: legacyNormalizeStats,
          capture: legacyCaptureStats,
        },
        modern: {
          migrateToV3: migrateStats,
          setProject: setProjectStats,
          storeMutate: storeMutateStats,
          addCable: {
            execute: summarize(addExecSamples),
            undo: summarize(addUndoSamples),
            redo: summarize(addRedoSamples),
          },
          moveDevice: {
            execute: summarize(moveExecSamples),
            undo: summarize(moveUndoSamples),
            redo: summarize(moveRedoSamples),
          },
          immerProduceReference: immerProduceStats,
          structuralSharingCurrentStore,
          structuralSharingImmerRef,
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
      },
      footprint,
      scenarios,
    };

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport(report);
    }
  } finally {
    await core.close();
  }
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exitCode = 1;
});
