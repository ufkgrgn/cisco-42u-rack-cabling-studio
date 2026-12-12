# Organizer-Aware Cable Routing — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Structured intra-rack cables route through a mounted organizer (D-ring / brush / duct) when one is next to either endpoint, with no DOM measurement and no per-frame cost.

**Architecture:** Add the catalog category to `DeviceWorldRect`, derive a cached organizer index from the merged world geometry inside `buildCableRouteInput`, and pass the real organizer center Ys through the existing `organizerYs` worker field. Add a same-row 4-point branch to the router so a shared organizer does not force a detour to the side duct.

**Tech Stack:** TypeScript, PixiJS v8 engine layer, Vitest (node environment for engine tests).

**Spec:** `docs/superpowers/specs/2026-12-12-organizer-aware-cable-routing-design.md`

## Global Constraints

- No DOM reads and no PixiJS in `worldGeometry` / `cableRouter` / `buildCableRouteInput`.
- Organizer detection uses `catalogItem.category === 'organizer'`.
- Selection order: directly below, then directly above, then nearest edge within 3U, else none.
- Only `routingStyle === 'structured'` and same-rack cables use organizers.
- If only one endpoint resolves an organizer, that end uses it; the other keeps the device-edge Y.
- No change to `direct` routing, cross-rack tray routing, or the worker protocol.
- Do not commit: the working tree already contains unrelated uncommitted Phase 3/4 work.

## Review Focus

- A cable between two devices with an organizer between them must pass through the organizer row, not loop outside the rail.
- A device with no organizer within 3U must produce exactly today's geometry.
- Ports on the same side of the rack must not get a pointless duct out-and-back when both use the same organizer.
- Organizer devices have no ports; they must never be treated as cable endpoints.
- A 2U/3U organizer offset must still resolve, but must not pick a farther organizer over an adjacent one.

---

### Task 1: Expose the catalog category on `DeviceWorldRect`

**Files:**
- Modify: `src/engine/spatial/worldGeometry.ts` (`DeviceWorldRect`, `buildWorldGeometryIndex`)
- Test: `tests/unit/engine-spatial.test.ts`

**Interfaces:**
- Produces: `DeviceWorldRect.category?: DeviceCatalogItem['category']`

- [x] **Step 1: Write the failing test**

In `engine-spatial.test.ts`, inside the existing `builds WorldGeometryIndex...` test, add:

```ts
expect(index.devicesById.get('pp-1')!.category).toBe('patch-panel');
expect(index.devicesById.get('org-1')!.category).toBe('organizer');
```

(The test project needs a patch panel and an organizer; reuse the catalog entries already in that file, adding an organizer catalog item if missing.)

- [x] **Step 2: Run test to verify it fails**

Run: `node node_modules/vitest/vitest.mjs run tests/unit/engine-spatial.test.ts`
Expected: FAIL — `category` is `undefined`.

- [x] **Step 3: Implement**

In `buildWorldGeometryIndex`, resolve the catalog item before inserting the device rect and set:
```ts
category: catalogItem?.category,
```
Add the optional field to `DeviceWorldRect`.

- [x] **Step 4: Run test to verify it passes**

Run: `node node_modules/vitest/vitest.mjs run tests/unit/engine-spatial.test.ts`
Expected: PASS.

---

### Task 2: Derive organizer anchors and pass real Ys

**Files:**
- Modify: `src/engine/canvas/PixiCanvas.ts` (`buildCableRouteInput`)
- Test: `tests/unit/engine-interaction.test.ts`

**Interfaces:**
- Produces (internal): `interface OrganizerAnchor { instanceId: string; rackId: string; startU: number; uHeight: number; topU: number; centerY: number }`
- Produces (internal): `getOrganizerIndex(geometry: WorldGeometryIndex): { byRack: Map<string, OrganizerAnchor[]>; byDeviceId: Map<string, OrganizerAnchor> }`, cached in a module-level `WeakMap<WorldGeometryIndex, ...>`.

- [x] **Step 1: Write the failing test**

Add a test in `engine-interaction.test.ts`:

```ts
it('routes structured cables through the organizer shared by both endpoints', () => {
  const project = createOrganizerProject(); // PP U20, ORG U19, SW U18, cable pp:p1 -> sw:ge1
  const geometry = buildWorldGeometryIndex(project.racks, catalog, 'front');
  const input = buildCableRouteInput(geometry, project.cables);
  const org = geometry.devicesById.get('org-1')!;
  expect(input.cables[0]!.organizerYs).toEqual([org.y + org.height / 2, org.y + org.height / 2]);
});
```

Add three more cases: `routingStyle: 'direct'` → `undefined`; organizer 4U away → `undefined`; organizer on one end only → both Ys finite and the first equals the organizer center.

- [x] **Step 2: Run test to verify it fails**

Run: `node node_modules/vitest/vitest.mjs run tests/unit/engine-interaction.test.ts`
Expected: FAIL — `organizerYs` is a device-edge value or `undefined`.

- [x] **Step 3: Implement**

In `PixiCanvas.ts`:
```ts
function selectOrganizer(device: DeviceWorldRect, anchors: readonly OrganizerAnchor[]): OrganizerAnchor | null
```
with the Global Constraints order. Build anchors from `geometry.devicesById` where `category === 'organizer'`, grouped by `rackId`; cache the result per geometry object. In `buildCableRouteInput`, keep the existing same-rack/structured guard and replace the fabricated edge Ys with `fromOrg?.centerY ?? entry` and `toOrg?.centerY ?? exit`. When both endpoints resolve the same anchor, pass `[y, y]` without the 6px separation offset.

- [x] **Step 4: Run test to verify it passes**

Run: `node node_modules/vitest/vitest.mjs run tests/unit/engine-interaction.test.ts`
Expected: PASS.

---

### Task 3: Same-organizer 4-point route

**Files:**
- Modify: `src/engine/cabling/cableRouter.ts`
- Test: `tests/unit/engine-cable-router.test.ts`

- [x] **Step 1: Write the failing test**

Add to the organizer test:

```ts
const sameOrgPts = getCableVertices(geo, 1); // organizerYs: [y, y], ports both left of the duct
expect(Math.min(...sameOrgPts.map((p) => p.x))).toBeGreaterThan(LEFT_DUCT_OFFSET + 20);
expect(sameOrgPts.some((p) => Math.abs(p.y - organizerY) < 0.5)).toBe(true);
```

- [x] **Step 2: Run test to verify it fails**

Run: `node node_modules/vitest/vitest.mjs run tests/unit/engine-cable-router.test.ts`
Expected: FAIL — the path still detours to `LEFT_DUCT_OFFSET`.

- [x] **Step 3: Implement**

In the `orgYs` branch, when `Math.abs(entryY - exitY) < 0.5`, emit:
```
(x1,y1) -> (x1,entryY) -> (x2,entryY) -> (x2,y2)
```
with `pushFilletedPolyline(..., 4, ...)`. Keep the existing 6-point path when the Ys differ.

- [x] **Step 4: Run test to verify it passes**

Run: `node node_modules/vitest/vitest.mjs run tests/unit/engine-cable-router.test.ts`
Expected: PASS.

---

### Task 4: Verification

- [x] **Step 1:** `node node_modules/typescript/bin/tsc --noEmit` → exit 0.
- [x] **Step 2:** `node node_modules/vitest/vitest.mjs run tests/unit/engine-spatial.test.ts tests/unit/engine-cable-router.test.ts tests/unit/engine-interaction.test.ts` → all pass.
- [x] **Step 3:** Build once (`node node_modules/vite/bin/vite.js build`) and run the 3-viewport E2E (`node scripts/verify-studio-e2e.mjs`).
- [x] **Step 4:** Import a PP(U36)/ORG(U35)/SW(U34) project, zoom to 319%, screenshot: cable must run through the organizer row and stay inside the rack.

## Result (2026-12-12)

- `tsc --noEmit` exit 0.
- `vitest run tests/unit/` → 44 files, 489 tests; 488 pass. The 100-rack
  command benchmark failed once under parallel CPU load and passes alone
  (p50 0.12–0.23 ms, p95 0.79–1.91 ms).
- `vite build` → 10.6s; `scripts/verify-studio-e2e.mjs` → Desktop/Tablet/Mobile passed.
- Live route probe (PP U36 / ORG U35 / SW U34, 319% zoom): `organizerYs = [272, 272]`,
  path vertices run from the PP port (x≈106) along y=272 to the switch port (x≈259),
  no side-duct detour (`minX 105.8`, `maxX 259.4`). Screenshot:
  `%TEMP%/opencode/studio-probe/organizer-route.png`.
- Not committed: the working tree already contains unrelated uncommitted Phase 3/4 work.

## D-ring correction (2026-12-12)

The first cut routed every shared organizer directly across the row. The
product rule is:

- **D-ring** organizers must send the cable into the organizer, out to the
  rack's left/right side channel, along the side, back into the organizer,
  then to the other port.
- **Brush panel, metal ring, duct and finger-duct** organizers may use the
  direct row path.

Implementation: `worldGeometry` now sets `DeviceWorldRect.organizerMode`
(`side` for D-ring ids/modelTags/names, `direct` otherwise). `buildCableRouteInput`
sets `viaSideDuct` and offsets the return row by 6 px for a shared D-ring so the
side trip does not collapse. The router keeps the 4-point row path only when
`viaSideDuct` is false.

Verified live at 319% with `organizer-dring-1u` between PP-01 and SW-01:
`organizerMode='side'`, `organizerYs=[272,266]`, `viaSideDuct=true`,
`minX=26` (left duct), 22 vertices. Screenshot:
`%TEMP%/opencode/studio-probe/dring-route.png`.

## Catalog availability correction (2026-12-12)

The D-ring definition lived only in the generated `legacyCatalog.json`
snapshot (untracked), so `catalogRegistry` could resolve the ID but
`BUILT_IN_CATALOG` and `catalogSearchEngine` never indexed it. The catalog UI
therefore could not show or mount it.

Fix: added `organizer-dring-1u` to `src/core/catalog/data/accessories.ts` with
the legacy spec (name, modelTag `1U 5x D-RING ORGANIZER`, desc, 1U, organizer).
It is now built-in and searchable. Added a `catalog.test.ts` assertion for the
built-in list and a `d-ring` search hit.

Live verification (dev server, 1440x900): search `D-Ring` finds one card,
`Mount` adds `organizer-dring-1u` to the project, and the `Düzenleyici`
category filter lists it. `catalog.test.ts` 11/11, `tsc` 0, build + 3-viewport
E2E pass. Screenshot: `%TEMP%/opencode/studio-probe/dring-catalog.png`.
