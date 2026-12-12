# Organizer-Aware Cable Routing — Design (Short)

Date: 2026-12-12
Status: implemented (2026-12-12)

## Intent

When a structured cable connects two devices in the same rack and an organizer
(D-ring / brush / duct / finger-duct) is mounted next to either device, route the
cable through the organizer row instead of looping around the device edge or the
outer rail. Same capability as the legacy studio, without its costs: no DOM
measurement per organizer, no per-cable layout reads, no full SVG re-render.

## Goals

- Cables visually pass through the mounted organizer when one is present.
- Path stays inside the rack's side channels; no loop outside the rail.
- O(1) per cable; organizer anchors are computed once per geometry build.
- `routingStyle: 'direct'` is unchanged (shortest path, no organizer detour).
- Cross-rack cables keep the existing overhead-tray route.

## Non-goals

- One-to-one behavioural parity with `js/2d/cable-routing.js`.
- Routing through individual D-ring brackets (legacy had 5 rings per 1U unit).
  The organizer's center row is the routing target.
- Automatic organizer insertion, or manual waypoint editing.
- Changing the geometry/R-Tree rebuild policy (separate performance work).

## Approaches

**A. Precomputed organizer anchors + existing router (chosen).**
`buildWorldGeometryIndex` already resolves each device's catalog item, so it now
also records the resolved category on `DeviceWorldRect`. `buildCableRouteInput`
derives organizer anchors and each device's preferred organizer Y once per
geometry revision (cached in a WeakMap) and passes the two Y values as the
existing `organizerYs` worker field. The router already supports that field. One
extra branch handles the common "both ends share one organizer" case without a
pointless detour to the side duct.
Trades: +1 geometry map, ~60 LOC total; no per-frame or per-cable cost.

**B. Rack channel graph (ducts, organizers, rails) + shortest path.**
Correct for arbitrary racks and future cable-tray work, but adds a graph build,
path-finding, and new tests for a case the current single-rack router already
handles. Rejected for now.

**C. Manual organizer waypoints in the UI.**
Does not meet "automatic when an organizer exists"; adds authoring work.
Rejected.

## Behaviour spec (A)

Selection for each cable endpoint device (same rack only):
1. Organizer directly below: `org.topU === device.startU - 1`.
2. Otherwise organizer directly above: `org.startU === device.startU + device.uHeight`.
3. Otherwise nearest organizer whose edge is within 3U of either device edge.
4. Otherwise `null`.

Organizer detection uses catalog `category === 'organizer'` and matches the
device's mounting face (a front cable never enters a rear organizer). Each endpoint resolves
its own organizer; if only one resolves, only that end uses the organizer row and
the other keeps its device edge. If neither resolves one, today's duct route is
unchanged.

Organizer type decides the shape of the path:

- **D-ring** (`id`/`modelTag`/`name` contains `D-RING`): the cable enters the
  organizer at the port, runs to the rack's left or right side channel, follows
  it, and re-enters the organizer before the other port. When both endpoints
  share one D-ring row, the return leg is offset by 6 px so the side trip stays
  visible instead of collapsing into a straight line.
- **Brush / metal-ring / duct / finger-duct**: a direct path across the
  organizer row is acceptable.

If both direct-type endpoints resolve the same organizer, route:

`port A -> vertical to organizer center Y -> horizontal to port B X -> vertical to port B`

If they resolve different organizers, keep the existing side-duct path between
the two organizer rows. If they are more than one rack apart, no organizer.

## Files

- `src/engine/spatial/worldGeometry.ts` — category + `organizerMode` on `DeviceWorldRect`.
- `src/engine/canvas/PixiCanvas.ts` (`buildCableRouteInput`) — organizer index, real Ys, side flag.
- `src/engine/cabling/types.ts` — `viaSideDuct` routing flag.
- `src/engine/cabling/cableRouter.ts` — direct 4-point and side-channel 6-point paths.
- `tests/unit/engine-spatial.test.ts`, `tests/unit/engine-cable-router.test.ts`.

## Tests

- Anchor math: center Y, below/above/nearest/none, non-organizer ignored.
- Direct-type same organizer produces a 4-point path with no side-duct detour.
- D-ring same organizer produces a 6-point path that reaches the side duct.
- Different organizers still use the duct; `direct` and cross-rack unchanged.
- Path bounds stay inside the rack width.

## Performance

Anchor build is O(devices x organizers per rack) once per geometry rebuild
(few thousand comparisons at 100 racks). Routing lookup is a Map get per cable.
Worker payload grows by nothing (the field already exists).
