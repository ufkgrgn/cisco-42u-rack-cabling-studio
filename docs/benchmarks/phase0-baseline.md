# Phase 0 Baseline Benchmark & Asset Inventory

> **Scope:** Repeatable headless CPU/memory-model baseline for Rack Studio core persistence, migration, state mutation, command undo/redo, and static asset footprint captured prior to Phase 1 modernization.
> This complements (and does not replace) browser/GPU frame benchmarks in [`tests/performance.test.cjs`](../../tests/performance.test.cjs) and [`docs/performance/pixi-faceplate-migration-baseline.md`](../performance/pixi-faceplate-migration-baseline.md).

## 1. Capture Environment & Methodology

| Field | Value |
| --- | --- |
| **Captured (UTC)** | `2026-12-11T18:44:59Z` |
| **Base Commit** | `1f8cd1c` (branch `swarm-benchmark-af6afb11`) |
| **Runtime** | Node `v26.15.0` (`win32/x64`), npm `11.21.3` |
| **CPU** | Intel(R) Core(TM) i5-8300H CPU @ 2.30GHz |
| **Harness** | [`scripts/benchmark-core.mjs`](../../scripts/benchmark-core.mjs) |
| **Synthetic Scales** | 10 racks (300 devices, 500 cables, 232.0 KB JSON), 50 racks (1,500 devices, 2,500 cables, 1.15 MB JSON), 100 racks (3,000 devices, 5,000 cables, 2.30 MB JSON) |
| **Workload Shape** | 42U racks, 30 × 1U `cisco-catalyst-9300-48p` devices per rack (U1–U30 occupied, U31–U42 vacant), 50 cables per rack (48 intra-rack copper + 2 cross-rack fiber ties), 100% port-collision-free |
| **Sampling** | Uncontended run: 20 measured iterations (+3 warmup) for mutations/commands/Immer; 10 measured iterations (+2 warmup) for full-document normalize/capture/migrate/setProject |

---

## 2. Phase 0 Verification & Toolchain Starting Baseline

| Check | Command | Exit | Result | Notes |
| --- | --- | :---: | --- | --- |
| **TypeScript (`src/` + `tests/unit/`)** | `npx.cmd tsc --noEmit` | `0` | **0 errors** | Strict mode (`strict: true`, `noUncheckedIndexedAccess: true`) passes cleanly |
| **Active Product JS Check** | `npm.cmd run check:product` | `0` | **0 errors** | `tsc -p tsconfig.active-product.json` (`js/2d/project-commands.js` + `product.d.ts`) |
| **Vitest Full Suite (uncontended)** | `npm.cmd run test:all-unit` | `1` | **31/32 files, 354/355 tests passed** (35.17 s) | All 28 `tests/unit/*.test.ts` files (**328/328 unit tests**) pass. Sole failure is a 5,000 ms Vitest timeout in `tests/benchmarks/search-scale.test.ts` (1,000 queries on 1,500 items ran in 6,768 ms; p50 = `4.79 ms`, p95 = `23.82 ms`, max = `72.59 ms`). |
| **Vitest Full Suite (under CPU contention)** | `npm.cmd run test:all-unit` | `1` | **30/32 files, 352/355 tests passed** (96.33 s) | Under parallel CPU load, 2 additional timing assertions tripped: `adversarial_m2_2.test.ts` (p99 `0.837 ms` vs `< 0.5 ms`) and `search-scale.test.ts` indexing (`286.95 ms` vs `< 250 ms`) & query p95 (`29.01 ms` vs `< 25 ms`). |
| **esbuild Status** | `node -e "import('esbuild')..."` | `0` | **`esbuild 0.25.12` operational** | `npm ci` (npm 11.21.3) emits `npm warn install-scripts esbuild@0.25.12 (postinstall: node install.js)` due to npm 11 `allowScripts` policy, but optional package `@esbuild/win32-x64` installs cleanly so Vite, Vitest, and `scripts/build-bundles.cjs` execute without error. |
| **jsdom Canvas Noise** | (during Vitest) | — | Non-fatal stderr | `pixi.js` module init logs `Error: Not implemented: HTMLCanvasElement.prototype.getContext` in jsdom across Pixi-importing test files (does not fail tests). |

---

## 3. Current Asset & Script Footprint Inventory

Measured directly from the working tree at commit `1f8cd1c` via `node scripts/benchmark-core.mjs --json`:

### 3.1 `index.html` Tag & Referenced Payload Inventory

| Metric | Count | Bytes | Human Size |
| --- | ---: | ---: | ---: |
| `index.html` document | 1 file (1,948 lines) | 120,192 | 117.4 KB |
| External `<script src="...">` tags | **139** | 5,408,175 | 5.16 MB |
| — `js/2d/*.js` modules | 58 | — | — |
| — `js/vendor/*.js` libraries | 6 | — | — |
| — `js/pixi.min.js` runtime bundle | 1 | 912,189 | 890.8 KB |
| — Other `js/*.js` controllers / integrations / collab | 74 | — | — |
| Inline `<script>` tags (theme bootstrap) | 1 | — | — |
| `<link rel="stylesheet">` tags in `index.html` | **35** | 443,647 | 433.2 KB |

### 3.2 Directory & Compiled Bundle Footprint

| Path / Aggregate | Files | Bytes | Human Size |
| --- | ---: | ---: | ---: |
| `js/` (entire directory) | 170 | 6,613,217 | 6.31 MB |
| — `js/2d/` | 59 | 979,686 | 956.7 KB |
| — `js/vendor/` | 11 | 2,631,709 | 2.51 MB |
| — `js/src/` (3D / Yjs / Pixi bundle sources) | 21 | 206,293 | 201.5 KB |
| — Compiled bundle: `js/pixi.min.js` | 1 | 912,189 | 890.8 KB |
| — Compiled bundle: `js/workspace-yjs.js` | 1 | 260,898 | 254.8 KB |
| — Compiled bundle: `js/studio3d.js` | 1 | 149,933 | 146.4 KB |
| — Compiled bundle: `js/studio3d-ui.js` | 1 | 50,874 | 49.7 KB |
| `css/` (entire directory) | 37 | 479,387 | 468.2 KB |
| **`index.html` + `js/` total** | **171** | **6,733,409** | **6.42 MB** |
| **`index.html` + `js/` + `css/` total** | **208** | **7,212,796** | **6.88 MB** |
| `src/` (modern TypeScript architecture, reference) | 72 | 407,180 | 397.6 KB |

---

## 4. Measured Core Latency Baselines (10 / 50 / 100 Racks)

### 4.1 Legacy `ProjectDocument` Deep-Copy Cost (`js/2d/project-document.js`)

`ProjectDocument.capture(state)` performs **three** full recursive tree inspections + `JSON.stringify` + `TextEncoder` UTF-8 byte checks + `JSON.parse` revivers per call: `copy(state.projectDocument)`, `copy(state.racks)` + `copy(state.cables)` + `copy(customCatalog/overrides)`, and `normalize(document)` (which invokes `copy(document)` again) plus `ProjectRecords.validate()`.

| Operation | 10 Racks / 500 Cables (`p50 / p95 / max`) | 50 Racks / 2,500 Cables (`p50 / p95 / max`) | 100 Racks / 5,000 Cables (`p50 / p95 / max`) |
| --- | ---: | ---: | ---: |
| `ProjectDocument.normalize()` | `7.84 / 11.45 / 11.45 ms` | `30.72 / 43.93 / 43.93 ms` | `63.18 / 74.43 / 74.43 ms` |
| `ProjectDocument.capture()` | **`17.05 / 20.25 / 20.25 ms`** | **`110.97 / 176.90 / 176.90 ms`** | **`193.17 / 254.39 / 254.39 ms`** |

> **Impact:** At 100 racks / 5,000 cables, a single `ProjectDocument.capture()` stalls the main thread for **~193–254 ms** (**11.6×–15.3×** a 16.67 ms 60 FPS frame budget). Even at 10 racks, `capture()` already exceeds one 60 FPS frame (`17.05 ms` p50).

### 4.2 Modern `src/core` Persistence & Migration (`migration.ts`, `projectStore.ts`)

| Operation | 10 Racks / 500 Cables (`p50 / p95 / max`) | 50 Racks / 2,500 Cables (`p50 / p95 / max`) | 100 Racks / 5,000 Cables (`p50 / p95 / max`) |
| --- | ---: | ---: | ---: |
| `migrateToV3()` (v2 -> v3 + Zod) | `6.75 / 14.25 / 14.25 ms` | `64.92 / 93.38 / 93.38 ms` | `82.84 / 143.25 / 143.25 ms` |
| `useProjectStore.setProject()` (Zod boundary) | `3.88 / 9.94 / 9.94 ms` | `44.92 / 57.61 / 57.61 ms` | `81.77 / 185.57 / 185.57 ms` |

> **Note:** `migrateToV3()` and `setProject()` execute only at import/load trust boundaries (not per-edit), and are ~2.3× faster than legacy `ProjectDocument.capture()` at 100 racks while running full Zod schema + collision + port-mutual-exclusion validation.

### 4.3 Modern `src/core` Mutation & Command Undo/Redo Latency (Phase 0 vs. Immer Reference)

In Phase 0, `src/core/state/projectStore.ts` (`mutate()`, line 130) executes `JSON.parse(JSON.stringify(state.project))` on **every** mutation and command execute/undo/redo, and `AddCableCommand` / `MoveDeviceCommand` perform linear scans across `project.racks` and `project.cables`.

| Operation | 10 Racks / 500 Cables (`p50 / p95 / max`) | 50 Racks / 2,500 Cables (`p50 / p95 / max`) | 100 Racks / 5,000 Cables (`p50 / p95 / max`) |
| --- | ---: | ---: | ---: |
| `useProjectStore.mutate()` **(Phase 0 deep-clone)** | `0.77 / 1.75 / 1.95 ms` | `10.88 / 14.89 / 17.99 ms` | **`30.42 / 58.64 / 85.70 ms`** |
| `AddCableCommand` execute | `0.89 / 2.11 / 2.43 ms` | `10.56 / 15.44 / 18.83 ms` | **`35.35 / 46.47 / 46.78 ms`** |
| `AddCableCommand` undo | `1.27 / 2.83 / 3.09 ms` | `14.77 / 21.42 / 23.70 ms` | **`47.81 / 84.53 / 157.94 ms`** |
| `AddCableCommand` redo | `0.96 / 2.27 / 2.55 ms` | `10.69 / 14.77 / 20.21 ms` | **`35.14 / 51.63 / 58.04 ms`** |
| `MoveDeviceCommand` execute | `1.00 / 2.49 / 2.53 ms` | `6.50 / 10.01 / 10.11 ms` | **`27.01 / 49.80 / 52.25 ms`** |
| `MoveDeviceCommand` undo | `0.98 / 2.56 / 4.70 ms` | `6.05 / 9.68 / 10.86 ms` | **`30.33 / 40.51 / 44.85 ms`** |
| `MoveDeviceCommand` redo | `0.99 / 2.89 / 3.23 ms` | `6.19 / 8.37 / 9.51 ms` | **`28.52 / 47.06 / 60.43 ms`** |
| **Reference `immer` `produce()` (target model)** | `0.030 / 0.072 / 0.107 ms` | `0.042 / 0.065 / 0.073 ms` | **`0.071 / 0.147 / 0.242 ms`** |
| **Structural sharing (`after.racks[1] === before.racks[1]`)** | Current: `false` \| Immer: `true` | Current: `false` \| Immer: `true` | Current: `false` \| Immer: `true` |

> **Key Finding:** Replacing `JSON.parse(JSON.stringify(state.project))` with Immer structural sharing (`produce()`) delivers an empirical **~428× p50 speedup** (`30.42 ms` -> `0.071 ms`) and **~399× p95 speedup** (`58.64 ms` -> `0.147 ms`) on 100-rack / 5,000-cable mutations on this exact CPU, with **2,720×** lower latency than legacy `ProjectDocument.capture()` (`193.17 ms` -> `0.071 ms`).

---

## 5. Phase 0 Baseline vs. Gold Standard Phase 0 / Phase 1 Targets

| Capability / Metric | Phase 0 Measured Baseline | Gold Standard Target | Gap / Status | Target Phase |
| --- | --- | --- | --- | --- |
| **TypeScript strict check (`tsc --noEmit`)** | `0` errors | `0` errors | Met | Phase 0 |
| **Vitest `tests/unit/` pass rate** | `328/328` passing (`354/355` incl. benchmarks) | 100% passing (no flaky timeouts) | 1 benchmark timeout (`search-scale.test.ts`) | Phase 0 |
| **Canonical schema `v1` <-> `v3` lossless migration** | `migration.ts` lacks `schemaVersion: 1` `ProjectDocument` + 6 field collections | 100% lossless `v1 <-> v3` round-trip + security guards | In progress (`@schema`) | Phase 0 |
| **100-rack / 5,000-cable state mutation (`p50 / p95`)** | `30.42 ms / 58.64 ms` (`JSON.parse(JSON.stringify)`) | **`p50 < 2.0 ms`, `p95 < 5.0 ms`** | **15.2× slower (p50) / 11.7× slower (p95)** | Phase 1 (`@state`) |
| **100-rack / 5,000-cable command undo/redo (`p50 / p95`)** | `AddCable` undo `47.81 / 84.53 ms`; `MoveDevice` undo `30.33 / 40.51 ms` | **`p50 < 2.0 ms`, `p95 < 5.0 ms`** | **15×–24× slower** | Phase 1 (`@state`) |
| **Structural sharing across untouched racks** | `false` (`racks[1]` identity invalidated on rack 0 edit) | `true` (`racks[1] === prev.racks[1]`) | Missing (deep clone) | Phase 1 (`@state`) |
| **Persistence write amplification (100 racks)** | Legacy `ProjectDocument.capture()` = `193.17 ms` p50 / `254.39 ms` p95 (2.30 MB full rewrite) | Incremental IndexedDB WAL deltas + periodic checkpointing (every ~50 ops) | Full-document re-copy on every edit | Phase 1 (`@state`) |
| **Headless pure TS domain engine (`src/core/domain/`)** | Domain rules scattered across `js/` with `window.RackStudio` coupling | 100% pure headless TS (`networkRules`, `powerBudget`, `circuitTrace`, `projectDiff`, `engineeringChecks`) | Zero-DOM extraction (`@domain`) | Phase 1 (`@domain`) |
| **Parametric catalog & NetBox YAML import** | DOM faceplate measurement required in legacy 2D; no NetBox YAML importer | Parametric `(xPct, yPct)` layout + NetBox `devicetype-library` YAML importer | Extraction (`@catalog`) | Phase 1 (`@catalog`) |
| **Static script / stylesheet fan-out (`index.html`)** | `139` external `<script>` + `35` CSS `<link>` (`6.88 MB` total `html+js+css`) | Bundled ESM / Vite module graph (single-digit chunk requests, tree-shaken) | Deferred to post-Phase 1 cutover | Phase 2+ |

---

## 6. Reference Browser Smoke Context (`tests/performance.test.cjs`)

For completeness, [`tests/performance.test.cjs`](../../tests/performance.test.cjs) enforces headless Edge 1600×1000 smoke gates on 10 racks (30 devices/rack, 200 cables/rack = 2,000 cables) in Pixi v2 retained mode:
- Pan frame interval `p95 <= 40 ms`; camera commit average `<= 8 ms`, `p95 <= 16.7 ms`
- Retained cable re-render average `<= 5 ms` (0 DOM rect reads, 0 display allocations)
- Pointer cable hit-test picking across 500 samples (0 misses, 0 canvas layout reads)
- Incremental single-cable mutation `<= 40 ms`, bulk 12-cable transaction `<= 60 ms`, removal `<= 50 ms`, style update `<= 30 ms`

---

## 7. How to Reproduce

```powershell
# Default human-readable report (10, 50, 100 racks; 20 iterations + 3 warmup)
& "C:\Program Files\nodejs\node.exe" scripts/benchmark-core.mjs

# Machine-readable JSON output for automated phase-to-phase diffing
& "C:\Program Files\nodejs\node.exe" scripts/benchmark-core.mjs --json

# Custom scale / quick smoke check
& "C:\Program Files\nodejs\node.exe" scripts/benchmark-core.mjs --scales=10,100 --iterations=10
```

---

## 8. Phase 1 Post-Merge Results (Before vs After)

Measured uncontended on the merged Phase 0 + Phase 1 tree (`master @ 835ac94`, `2026-12-11T19:00:37Z`, Node `v26.15.0`, Intel i5-8300H, 100 racks / 3,000 devices / 5,000 cables / 2.30 MB JSON, 20 iterations + 3 warmup):

| Operation (100 Racks / 3,000 Devices / 5,000 Cables) | Phase 0 Before (`p50 / p95`) | Phase 1 After (`p50 / p95`) | Speedup (`p50 / p95`) | Gold Target (`p50 / p95`) |
| --- | ---: | ---: | ---: | :---: |
| `useProjectStore.mutate()` | `30.42 / 58.64 ms` | **`0.105 / 0.514 ms`** | **290× / 114×** | `< 2 / < 5 ms` (PASS) |
| `AddCableCommand` execute | `35.35 / 46.47 ms` | **`0.705 / 1.530 ms`** | **50.1× / 30.4×** | `< 2 / < 5 ms` (PASS) |
| `AddCableCommand` undo | `47.81 / 84.53 ms` | **`0.684 / 1.766 ms`** | **69.9× / 47.9×** | `< 2 / < 5 ms` (PASS) |
| `AddCableCommand` redo | `35.14 / 51.63 ms` | **`0.659 / 1.647 ms`** | **53.3× / 31.3×** | `< 2 / < 5 ms` (PASS) |
| `MoveDeviceCommand` execute | `27.01 / 49.80 ms` | **`0.078 / 0.108 ms`** | **346× / 461×** | `< 2 / < 5 ms` (PASS) |
| `MoveDeviceCommand` undo | `30.33 / 40.51 ms` | **`0.072 / 0.094 ms`** | **421× / 431×** | `< 2 / < 5 ms` (PASS) |
| `MoveDeviceCommand` redo | `28.52 / 47.06 ms` | **`0.076 / 0.121 ms`** | **375× / 389×** | `< 2 / < 5 ms` (PASS) |
| `useProjectStore.setProject()` (trust boundary) | `81.77 / 185.57 ms` | `71.92 / 90.83 ms` | 1.14× / 2.04× | Load-only boundary |
| `migrateToV3()` (v1/v2 -> v3 + security guards) | `82.84 / 143.25 ms` | `141.30 / 180.07 ms` | 0.59× / 0.80× | Import-only boundary |
| Structural sharing (`racks[1] === prev.racks[1]`) | `false` | **`true`** | Identity preserved | `true` (PASS) |

> **Notes:**
> - Every hot-path mutation and command execute/undo/redo clears the Gold Standard `< 2 ms` p50 and `< 5 ms` p95 targets by **2.8×–27.8×** on 100-rack / 5,000-cable topologies, while `src/` grew from 72 files (397.6 KB) to 80 files (661.3 KB) with `js/` and `index.html` completely untouched.
> - `migrateToV3()` latency reflects the added Phase 0 security & integrity guards (`assertSafeProjectPayload`, UTF-8 32 MB limit, prototype-pollution/cycle/depth checks, and full v1 relational collections) executed strictly at import boundaries.
