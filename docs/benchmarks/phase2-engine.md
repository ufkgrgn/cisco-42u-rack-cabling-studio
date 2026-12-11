# Phase 2 Engine Benchmark (Headless 2D Spatial / Cabling / SceneGraph)

> **Scope:** Headless Node measurements of the Phase 2 2D engine pipeline: parametric world geometry, pure-TS cable auto-router, STR R-Tree bulk load + point queries, packed polyline hit-testing, and `SceneGraph.updateViewport` (rack frustum culling + 3-tier LOD + `CableBatchRenderer` batch culling).
> GPU rasterization is NOT measured here (no WebGL/WebGPU in Node); these numbers are the CPU-side per-frame cost.

| Field | Value |
| --- | --- |
| **Captured (UTC)** | `2026-12-11T19:35:11Z` |
| **Base Commit** | `b9ecfea` (master, Wave 1 landed) + Wave 2 integration |
| **Runtime** | Node `v26.15.0` (win32/x64), Intel(R) Core(TM) i5-8300H CPU @ 2.30GHz |
| **Harness** | [`scripts/benchmark-engine.mjs`](../../scripts/benchmark-engine.mjs) |
| **Workload** | 42U racks, 30 x 1U `cisco-catalyst-9300-48p` per rack (52 ports each), 50 cables/rack (48 intra-rack copper + 2 inter-rack fiber) |
| **Sampling** | 10 iterations (+2 warmup) for builds; 8 iterations for geometry/ports; 1,000 deterministic queries (half near real cable midpoints, half random); 30 measured steady pan frames per LOD tier (3 tiers) + 1 tier-transition frame per tier |

## Raw results

~~~text
=== Rack Studio Phase 2 Headless Engine Benchmark ===
Timestamp : 2026-12-11T19:35:11.272Z
Git       : master @ b9ecfea
Runtime   : Node v26.15.0 (win32/x64, Intel(R) Core(TM) i5-8300H CPU @ 2.30GHz)
Sampling  : 10 iterations (+2 warmup) | 1000 spatial queries | 120 simulated pan/zoom frames

[Scale: 10 racks | 300 devices | 15600 ports | 500 cables | 6200 vertices (48.4 KB)]
  World Geometry Build                         p50=   7.373 ms | p95=  11.414 ms | max=  11.414 ms
  Cable Auto-Route (routeCablesPacked)         p50=   0.574 ms | p95=   3.051 ms | max=   3.051 ms
  Cable R-Tree Bulk Load (STR)                 p50=   0.204 ms | p95=    0.32 ms | max=    0.32 ms
  Port R-Tree Bulk Load (STR)                  p50=   6.784 ms | p95=  14.389 ms | max=  14.389 ms
  Cable R-Tree queryPoint (1000x)              p50=  0.0015 ms | p95=  0.0043 ms | max=   0.082 ms
  Port R-Tree queryPoint (1000x)               p50=  0.0007 ms | p95=  0.0024 ms | max=  0.0108 ms
  hitTestPackedCables (1000x)                  p50=  0.0042 ms | p95=  0.0134 ms | max=  0.0658 ms
  SceneGraph.syncRacks + setCableGeometry      p50=  39.718 ms | p95=  39.718 ms | max=  39.718 ms
  SceneGraph.updateViewport steady pan (culling+LOD+cables) p50=   0.005 ms | p95=  0.0132 ms | max=  0.0522 ms
  SceneGraph.updateViewport LOD tier transition (3x) p50=  1.2763 ms | p95= 15.6938 ms | max= 15.6938 ms
  Culling during pan: avg visible racks=5.4/10 | avg visible cable batches=6/11 | base batch rebuilds during pan=0

[Scale: 50 racks | 1500 devices | 78000 ports | 2500 cables | 31000 vertices (242.2 KB)]
  World Geometry Build                         p50=  54.145 ms | p95=  75.114 ms | max=  75.114 ms
  Cable Auto-Route (routeCablesPacked)         p50=   2.084 ms | p95=   4.327 ms | max=   4.327 ms
  Cable R-Tree Bulk Load (STR)                 p50=   0.882 ms | p95=  11.942 ms | max=  11.942 ms
  Port R-Tree Bulk Load (STR)                  p50=  41.037 ms | p95=  80.384 ms | max=  80.384 ms
  Cable R-Tree queryPoint (1000x)              p50=  0.0013 ms | p95=  0.0025 ms | max=  0.0365 ms
  Port R-Tree queryPoint (1000x)               p50=  0.0013 ms | p95=  0.0022 ms | max=  0.0035 ms
  hitTestPackedCables (1000x)                  p50=  0.0027 ms | p95=  0.0068 ms | max=  0.0246 ms
  SceneGraph.syncRacks + setCableGeometry      p50= 131.948 ms | p95= 131.948 ms | max= 131.948 ms
  SceneGraph.updateViewport steady pan (culling+LOD+cables) p50=  0.0068 ms | p95=  0.0202 ms | max=  0.0378 ms
  SceneGraph.updateViewport LOD tier transition (3x) p50=  0.3694 ms | p95=  13.698 ms | max=  13.698 ms
  Culling during pan: avg visible racks=5.4/50 | avg visible cable batches=6/51 | base batch rebuilds during pan=0

[Scale: 100 racks | 3000 devices | 156000 ports | 5000 cables | 62000 vertices (484.4 KB)]
  World Geometry Build                         p50= 109.994 ms | p95= 213.923 ms | max= 213.923 ms
  Cable Auto-Route (routeCablesPacked)         p50=   4.803 ms | p95=   9.386 ms | max=   9.386 ms
  Cable R-Tree Bulk Load (STR)                 p50=   2.347 ms | p95=   10.51 ms | max=   10.51 ms
  Port R-Tree Bulk Load (STR)                  p50=  84.274 ms | p95=  95.375 ms | max=  95.375 ms
  Cable R-Tree queryPoint (1000x)              p50=  0.0018 ms | p95=  0.0032 ms | max=  0.0081 ms
  Port R-Tree queryPoint (1000x)               p50=  0.0021 ms | p95=  0.0032 ms | max=  0.0097 ms
  hitTestPackedCables (1000x)                  p50=  0.0032 ms | p95=  0.0081 ms | max=  0.0318 ms
  SceneGraph.syncRacks + setCableGeometry      p50= 277.825 ms | p95= 277.825 ms | max= 277.825 ms
  SceneGraph.updateViewport steady pan (culling+LOD+cables) p50=  0.0245 ms | p95=  0.0498 ms | max=  0.0859 ms
  SceneGraph.updateViewport LOD tier transition (3x) p50=  0.4082 ms | p95= 14.2073 ms | max= 14.2073 ms
  Culling during pan: avg visible racks=5.4/100 | avg visible cable batches=6/101 | base batch rebuilds during pan=0


~~~

## Summary vs Gold Standard (100 racks / 3,000 devices / 156,000 ports / 5,000 cables)

| Metric | p50 | p95 | Target | Status |
| --- | ---: | ---: | :---: | :---: |
| `SceneGraph.updateViewport` steady pan (culling + LOD + cable batches) | **0.0245 ms** | **0.0498 ms** | <= 8 ms | PASS |
| `SceneGraph.updateViewport` LOD tier transition frames (3 samples, includes lazy DeviceContainer builds) | 0.408 ms | 14.21 ms | <= 8 ms | p95 exceeds on first tier switch only (3 samples; one-time lazy build) |
| Cable R-Tree `queryPoint` | 0.0018 ms | 0.0032 ms | < 0.5 ms | PASS |
| Port R-Tree `queryPoint` | 0.0021 ms | 0.0032 ms | < 0.5 ms | PASS |
| `hitTestPackedCables` | 0.0032 ms | 0.0081 ms | < 0.5 ms | PASS |
| `routeCablesPacked` (5,000 cables) | 4.8 ms | 9.4 ms | off-main-thread in worker | PASS |
| Cable R-Tree bulk load (5,000) | 2.35 ms | 10.5 ms | < 25 ms | PASS |
| Port R-Tree bulk load (156,000 ports) | 84.3 ms | 95.4 ms | rebuild-on-change only | OK (not per-frame) |
| World geometry build | 110.0 ms | 213.9 ms | rebuild-on-change only | OK (not per-frame) |

Notes:
- Port index and world geometry are rebuilt only when racks/devices/face change, never per frame; cable routing runs in a Web Worker (`CableWorkerClient`) with latest-wins sequencing.
- Zero base cable-batch rebuilds occurred during pan/zoom (`batchRebuildsDuringPan = 0`): culling and LOD only toggle visibility/alpha.
- Only ~5.4 of 100 racks and ~6 of 101 cable batches are visible at a 1600x1000 viewport.

## How to reproduce

~~~powershell
& "C:\Program Files\nodejs\node.exe" scripts/benchmark-engine.mjs
& "C:\Program Files\nodejs\node.exe" scripts/benchmark-engine.mjs --json --scales=10,50,100
~~~
