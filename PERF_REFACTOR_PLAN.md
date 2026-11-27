# Pointy Speaky: Performance & Bug-Fix Refactor Plan

This review covers the **working tree** (the last commit `98850e1` plus the uncommitted perf work in
`App.tsx`, `SatelliteMap.tsx`, `propagation.worker.ts`, and other files). `tsc --noEmit` passes.

"Performance" here means **UI smoothness**: a steady 60 fps globe, fast list scrolling and
toggling, and no main-thread stalls, even with a full CelesTrak group (Starlink/active, 7–10k objects).

---

## 1. How the app works now

```
App (owns all state, re-renders ~30x/s)
 ├─ setInterval 1 s  → setNow → COMPUTE_TELEMETRY to worker
 ├─ worker POSITION_FRAME every 33 ms → mapRef.updateLivePositions() + setSelectedPosition()
 ├─ satellites change → postMessage(LOAD_CATALOG, entire array) + JSON.stringify → localStorage
 ├─ ground tracks  → computed on MAIN thread (setTimeout), once per sat, never refreshed
 ├─ passes         → computed on MAIN thread (setTimeout), every time selectedSat object changes
 └─ SatelliteMap (Cesium, continuous render) / SatelliteList (no virtualization) / right panel
```

## 2. Biggest smoothness problems, ranked

| # | Problem | Where | Effect |
|---|---------|-------|--------|
| P1 | Every 33 ms frame loops over **all** satellites and re-parses CSS colors (`Color.fromCssColorString`) for each point | `SatelliteMap.tsx:58-92` | O(N) work 30×/s on the main thread; with 10k sats, that eats most of each frame |
| P2 | Visibility circles get **new `ConstantProperty` objects every frame**, so Cesium re-tessellates the ellipse geometry asynchronously each time | `SatelliteMap.tsx:141-147` | Heavy CPU load, flicker/lag on the circle, GC churn |
| P3 | Worker frames (33 ms setInterval) aren't synced to Cesium's render loop (continuous, ~60 fps, no `requestRenderMode`) | worker `startPositionStream`, `SatelliteMap.tsx:183` | Visible stutter: some frames show the same position twice, others skip one |
| P4 | `setSelectedPosition` runs on every frame, so **the whole App tree re-renders ~30×/s**. Each render also builds 2 `Intl.DateTimeFormat`s (header clock) | `App.tsx:318-321, 615-616` | Constant React work. Input typing and list scrolling compete with it |
| P5 | Any satellite change (color, one toggle) posts the **entire catalog** to the worker (structured clone) and runs `JSON.stringify` on it to write localStorage | `App.tsx:228-235, 350-352` | 50–200 ms stall per click with large catalogs. Throws QuotaExceeded silently |
| P6 | Worker satrec cache is a `WeakMap` keyed by object identity. Every `LOAD_CATALOG` clone creates new objects, so **all SGP4 inits are thrown away** | `propagator.ts:18, 232` | Re-parse spikes after every toggle |
| P7 | Bulk "Track" toggle on K sats → K `setTimeout`s, each computing a track **on the main thread** and calling `setGroundTracks` separately → K App renders, each running the map track/orbit effects over all N sats (O(K·N)) | `App.tsx:272-291`, `SatelliteMap.tsx:291-436` | Multi-second freeze when toggling a group |
| P8 | Pass prediction runs on the main thread and re-runs whenever the `selectedSat` object identity changes (color change, layer toggle) or on each observer-field keystroke | `App.tsx:403-422` | Jank while typing in Observer form or toggling layers |
| P9 | SatelliteList does O(N·K) lookups each render (`multiSelected.includes` per row, `satellites.find` per group member, `bulkLayerValue` ×3) and renders **every member of every group** (no cap) | `SatelliteList.tsx:159-175, 265-272, 533-535, 606` | "Select all" or a 7k-member group makes the list freeze |
| P10 | Search filters on every keystroke synchronously and doesn't defer | `SatelliteList.tsx:612-621` | Typing lag with large lists |

---

## 3. Bugs found (fix first: Phase 0)

### Crashers / data corruption
1. **Clearing a lat/lon field bricks the app.** `parseFloat('')` returns `NaN`. That gets persisted as `null` (JSON), and on the next load `observer.latitude.toFixed()` throws, so the ErrorBoundary shows on every load until localStorage is cleared. `NaN` also reaches `Cartesian3.fromDegrees` and can stop Cesium rendering. *`ObserverForm.tsx:130,142`; `App.tsx:178,832`.* **Fix:** keep raw string state in the form and commit only valid, clamped numbers. Validate/sanitize `loadFromLS` output against `DEFAULT_OBSERVER`.
2. **Keplerian epoch input shifts and can crash.** It displays a UTC ISO slice but parses the input as *local* time, so the epoch moves by the TZ offset on every edit. Clearing the field gives `new Date('').toISOString()` → `RangeError` → crash. *`SatelliteForm.tsx:288-289`.* **Fix:** parse as UTC (`value + 'Z'`) and ignore invalid dates.
3. **Imported JSON isn't validated.** Entries without `id`/`color`/`name` break keys, merge (`sat.name.trim()`), and Cesium colors. *`SatelliteList.tsx:139-141`, `App.tsx:474`.* **Fix:** add a `sanitizeSatellite()` that drops invalid rows and assigns missing ids/colors.

### Wrong results
4. **The visibility footprint radius is wrong.** It uses the tangent-line length `√((R+h)²−R²)` instead of the ground-arc radius `R·acos(R/(R+h))`. The error is ~5% for LEO but 4.6× for GEO (41,700 km vs 9,050 km), which makes a degenerate ellipse that wraps the globe. *`SatelliteMap.tsx:123`.* Also uses R=6378 inline; use the shared constant.
5. **Ground tracks go stale and never refresh.** A track is computed once at toggle time. After one orbit the satellite has left the drawn line. `tracksComputedRef` is never cleared when the layer is turned off, so re-enabling shows the old track. *`App.tsx:272-291`.*
6. **The orbit is really the ECEF ground track lifted to altitude.** It reuses the ground-track lat/lon/alt points, so it spirals with Earth's rotation instead of showing the inertial orbit ellipse. *`SatelliteMap.tsx:397-410`.* **Fix:** sample ECI positions and draw them in the ICRF/inertial frame (or convert with the GMST at render time).
7. **The pass list never advances.** Passes are computed once and stay listed after they're over, until something else triggers a recompute. *`App.tsx:420-422`.*
8. **A pass already in progress gets a fake AOS.** If elevation ≥ min at `start`, `prevEl=-90` makes it look like a rising edge, and the bisection between two above-threshold samples returns `start − 30 s`. *`passPrediction.ts:56-71`.* **Fix:** if the pass is in progress at start, search backward for the real AOS (or label it "in progress").
9. **Sky plot draws tracks the long way round when azimuth wraps.** For example, 350°→10° interpolates through 180°. It also linearly interpolates 3 points instead of drawing the real track. *`SkyPlot.tsx:84,88`.* **Fix:** have the worker return ~30 real az/el samples per pass.
10. **OMM↔TLE fallback is merged by name.** Duplicate names ("… DEB", "OBJECT A") attach the wrong TLE. *`celestrak.ts:203-219`.* **Fix:** merge on NORAD id (TLE line 1, cols 3-7).
11. **"Focus" often does nothing and never follows the satellite.** If the target wasn't already streaming, `livePositionsRef` has no position yet, so the effect returns early and doesn't retry. It also flies only once. *`SatelliteMap.tsx:439-453`.* **Fix:** retry on the first frame, then track the satellite (`camera.lookAt` each frame, or `viewer.trackedEntity`).

### UI / interaction bugs
12. **Shift-click range selection picks rows you can't see.** `flatDisplayOrder` ignores search filtering and the 200-row cap. *`SatelliteList.tsx:162-193`.*
13. **Search ignores group members.** Only ungrouped rows are filtered. *`SatelliteList.tsx:532-621`.*
14. **Escape while renaming a group still renames.** If blur fires on unmount, `onBlur` commits the rename. *`SatelliteList.tsx:567-577`.*
15. **The OMM badge has no style.** `CATEGORY_COLORS` has no `omm` key, so the class is `"undefined"`. *`SatelliteList.tsx:71-74,335`.*
16. **`formatDuration` can print "4m 60s".** *`PassPredictions.tsx:12-16`.*
17. **Cesium viewer cleanup doesn't clear entity/point refs.** Under StrictMode remount (dev) or any re-init, the `satPointsRef`/`trackEntitiesRef`/`circleEntitiesRef`/`orbitEntitiesRef`/`observerEntityRef` maps still point at objects from the destroyed viewer, so updates go to dead objects. *`SatelliteMap.tsx:232-239`.*
18. **Side effect inside a state updater.** `setSelectedId` is called inside the `setSatellites` updater, and StrictMode double-invokes updaters. *`App.tsx:426-434`.*
19. **Multi-delete calls `onDelete` once per id.** That's N full filters plus N group rewrites, and `handleDeleteSatellite` depends on `selectedId`/`focusTargetId`, which breaks `SatelliteList`'s memo on every selection. *`SatelliteList.tsx:670`, `App.tsx:444-460`.*
20. Minor: `ecefToGeodetic` divides by `cos(lat)` (Infinity exactly at a pole). Leftover Leaflet CSS and `@types/leaflet`. The empty-state text says "form below" but the form is a tab. The `handleLayerToggle` in SatelliteList is dead code. The `Toggle` component is defined inside `PointingInfo`'s render, so it remounts on every render.

**Reported by the user, 2026-11-27 (all fixed the same day):**

21. **The pointing panel often stays on "Select a satellite".**
   - `handleSelectSatellite` *toggled* the selection, so a double-click or a second click (list or globe) deselected it. Ctrl/shift-click only changed the list's highlighted rows and never set the selected satellite.
   - **Fix:** selecting is idempotent and Esc deselects (unless typing or the fetch dialog is open). Ctrl-click adding a row and shift-click both move the pointing panel to the clicked satellite. Ctrl-click also seeds the highlighted set with the current selection, so it adds to it.
   - With the 11,187-satellite Starlink file, a click commits in 12–21 ms. *`App.tsx` `handleSelectSatellite`, `SatelliteList.tsx` `handleSatClick`.*
22. **Show/hide for a single satellite needed two or more selected.** The bulk Loc/Track/Circle bar rendered only for `multiSelected.length > 1`. **Fix:** shown for ≥ 1, e.g. a single right-clicked or ctrl-clicked row.
23. **Ground tracks never visible.**
   - `clampToGround` polylines render washed out here: a 5 px red test line came out as a faint grey hairline. The tracks were also 1–2 px with a glow material, whose bright core is only `width × glowPower` wide.
   - **Fix:** tracks are ordinary solid polylines 10 km above the ellipsoid (no terrain provider, so this looks identical), 2 px / 3 px when selected, with their own position cache. Properties are only reassigned when the track, color or width changes.
   - This also removes the async ground-primitive pipeline that Phase 1.5 planned to use. Phase 1.5 should use a `PolylineCollection` instead.

**Seen while testing with 11k satellites:** each layer toggle takes about 90 ms. It re-serialises the whole catalog to localStorage and posts all of it to the worker. Steps 3 (Phase 2.1–2.2) and 7 (Phase 5) remove this.

---

## 4. Refactor plan

### Phase 0: Bug fixes above (small, independent, low risk)
Do these first so the perf work starts from correct behavior. Items 4, 5, 6, 8, 9, 11 get fixed for free in Phases 1–2. Patch the rest directly.

**Status (2026-11-26): done** for items 1–4, 8, 10, 12–19, plus parts of 20 (`Toggle` hoisted, dead `handleLayerToggle` removed, empty-state text). New module `src/utils/sanitize.ts` validates localStorage and imported JSON. The viewer init no longer depends on the `onSelect` identity. **Left for later phases:** 5, 6, 7, 9, 11, and the rest of 20 (Leaflet leftovers, polar `cos(lat)`).

### Phase 3.1–3.2 status (2026-11-26): done
Live telemetry now lives in `src/state/liveTelemetry.ts` (a `useSyncExternalStore` store; stream positions are throttled to 4 Hz). The clock is `src/components/HeaderClock.tsx`, and `Intl.DateTimeFormat`s are cached per zone. Measured in the dev build with one selected satellite streaming: **App re-renders went from one per worker frame (~30/s) to 0/s while idle**. The remaining ~6 commits/s are the clock, pointing panel and header badge.

### Phase 1: Render loop (biggest smoothness win)
Goal: satellite motion is computed **once per Cesium render frame** and the main thread does O(active) work, not O(N).

1. **Drive positions from Cesium's clock, not a 33 ms timer.**
   - The worker returns, for each active satellite, an ECI (or ECEF) state at `t0` and `t0 + Δ` (e.g. Δ = 1 s), or a short sample window, packed into a **transferable `Float64Array`** (`[idx, x0,y0,z0, x1,y1,z1]…`).
   - On the main thread, a `scene.preUpdate` listener interpolates (Hermite or linear in ECI, then rotate by GMST) to `JulianDate.now()` and writes `point.position` in place with a reused scratch `Cartesian3`. No per-frame allocations.
   - The worker only needs to run at ~1–2 Hz. That cuts SGP4 work by ~20× and removes the timer/render-loop beat.
2. **Separate per-frame updates from style updates.** `syncSatelliteEntities` handles add/remove/style only when `satellites`/`selectedId` change. It caches a `Cesium.Color` per satellite id, keyed on the color string. The frame loop touches only `position`.
3. **Index by stable integer slots.** Keep `id → slot` and `slot → PointPrimitive` arrays so frame data is applied by index, with no `Record<string,…>` built per frame.
4. **Visibility circles:** create each once with a `CallbackProperty` for position and radius (or update an existing `ConstantProperty` with `.setValue()`). Don't replace property objects. Better: draw footprints as a single `PolylineCollection` ring per satellite, updated in place, so there's no ground-ellipse tessellation.
5. **Tracks/orbits as primitives:** use a single `PolylineCollection` (orbits) and `GroundPolylinePrimitive` (tracks). Swap positions only when the worker sends a new track. Drop `splitGroundTrack(...).flat()` on the 3D globe (the split result is re-flattened anyway).
6. **Viewer settings:** `requestRenderMode: true` with `maximumRenderTimeChange: Infinity`. Request a render from the preUpdate driver only while anything is moving or the camera is moving, so an idle tab doesn't burn GPU. Consider `msaaSamples: 1` and `resolutionScale` on low-end hardware. Optionally lazy-load Cesium (`React.lazy`) so the panels appear before the 3D engine finishes loading.
7. **Focus = follow:** in the same preUpdate hook, if `focusTargetId` is set, keep the camera locked to the satellite (`camera.lookAt` with a stored offset). Fly in on the first available frame.

**Status (2026-11-27, later): 1.1, 1.3 and 1.6 done; also 2.6's per-frame sun/GMST.** All numbers were measured with the 11,187-satellite Starlink file and the pane visible.
- **1.1 Frames:** the worker sends a `POSITION_FRAME` every 500 ms (was every 33 ms).
  - It is a transferred `Float64Array` with `FRAME_STRIDE` = 11 values per satellite: ECEF metres at t0 and at t1 = t0 + 1 s, plus lat/lon/alt, speed and shadow at t0. The layout lives in `src/workers/positionFrame.ts`.
  - The map interpolates linearly in ECEF to `Date.now()` in `scene.preUpdate`, so positions are computed inside Cesium's own frame. Over 1 s of LEO motion the error is about 1 m.
  - Sun position and GMST are computed once per frame, not once per satellite.
- **1.3 Slots:** `SET_ACTIVE_SATELLITES` carries a `version`, and frames echo it. App keeps `version → {ids, slotOf}`, so no per-frame `Record<string,…>` is built.
  - The map caches the point record for each slot and only rebuilds that cache when the ids or the set of points change.
  - Satellites that drop out of the active set are hidden.
- **1.6 Render on demand:** `requestRenderMode: true`, `maximumRenderTimeChange: Infinity`.
  - After each render, `scheduleNextRender` estimates the fastest visible satellite's screen speed: the max ECEF speed from the frame, divided by `camera.getPixelSize` at the nearest visible satellite. It then schedules the next render when that satellite will have moved 0.5 device px, at most 1 s later.
  - With nothing visible moving, nothing renders until the camera or the data changes.
  - Track, orbit, observer and circle changes call `requestRender`.
- **Results:**
  - Whole-globe view: **0.8–1 renders/s** (was continuous rendering, 60 fps on a normal display).
  - Zoomed to 300 km from a satellite: the rate rises to the pane's cap of about 10/s.
  - Smoothness: every render moved the point, with zero repeated frames, and the apparent speed stayed at 7.4 km/s ±1%.
  - Worker cost: 17 ms per frame for all 11k satellites, so ~35 ms of CPU per second, against ~260 ms/s for the old 30 Hz stream.
  - All 11k shown: main thread 8% busy, bulk toggle 30 ms, and clicking a point on the globe selects the right satellite.
- **Not done:** 1.7 (camera follow; focus still flies there once). 1.5 was done with step 5, below.

**Status (2026-11-27): 1.2 and 1.4 done; 1.3 deferred to 1.1.**
- **1.2 Points:** `applyPointStyles()` (runs on `satellites`/`selectedId` change) does add/remove/style, with a per-color-string `Cesium.Color` cache. The per-frame `updatePointPositions()` only writes `position`, through one scratch `Cartesian3`, and skips hidden markers. When a satellite has no position, its marker is hidden instead of being destroyed and re-created.
- **1.4 Circles: the plan's `CallbackProperty` idea was tried and rejected after measuring.** It makes Cesium rebuild the ellipse geometry on the main thread on *every render frame*. Four circles added about 6.5 points of main-thread busy time at 15 fps in the preview pane, so roughly 25% projected at 60 fps. Larger granularity barely helped.
  - **Shipped instead:** each circle is its own synchronously built `Primitive` (fill + outline) in a dedicated `PrimitiveCollection`. It is rebuilt only when its center or radius drifts by more than 0.2% of the radius, which is about 0.8 rebuilds/s per circle in testing. Granularity scales with the radius.
  - Four circles now cost the same as none (6.5–7.2% vs 6–8.5% busy), and the longest main-thread block went from ~15 ms to ~7 ms.
  - The old code (new `ConstantProperty` objects every 33 ms) restarted Cesium's async static-batch build for all circles on each update. In the preview pane the circles **never rendered at all**; on faster machines they lag or flicker.
  - Circle color changes are now applied too; before, they weren't.
- **1.3** (integer slots) only pays off once the worker sends packed arrays, so it moves to step 4 (Phase 1.1).

### Phase 2: Worker as the single compute engine
Goal: no orbital math on the main thread. Catalog sync costs O(changes), not O(N).

1. **Split orbital data from display state.**
   - `catalog: Map<id, OrbitalRecord>` (tle/omm/elements, name). Changes only on add, delete, or refresh.
   - `display: Map<id, {color, showLocation, showGroundTrack, showOrbit, showVisibilityCircle}>`. Changes on every click and **never goes to the worker**. The worker only needs the active-id list.
2. **Incremental worker protocol:** `UPSERT_SATS`, `REMOVE_SATS`, `SET_ACTIVE`, `SET_OBSERVER`, `REQUEST_TRACKS(ids)`, `REQUEST_PASSES(id, signature)`. Key the worker's satrec cache by **id + orbit signature** (reuse `satelliteOrbitSignature`), not object identity.
3. **Move ground-track and orbit sampling into the worker.** Batch requests: one message for K satellites, one reply. Refresh each visible track when the satellite passes ~50% of its drawn span, or every period/4.
4. **Move pass prediction into the worker.** Recompute only when `(sat id, orbit signature, observer lat/lon/alt/minEl)` changes. Debounce observer edits by ~300 ms. Roll the list forward by dropping passes whose LOS < now, and top up in the background. Return real az/el samples per pass for the SkyPlot.
5. **Telemetry with the frame data:** at 2–4 Hz, include the selected satellite's look angles, range-rate, and visibility in the worker message. Remove the separate 1 s `now`→`COMPUTE_TELEMETRY` round trip and the duplicate `selectedPosition` source.
6. Micro-optimizations in the worker: compute `sunEci`/GMST once per frame, not once per satellite (`propagator.ts:293-299`). Remove the pointless `frameInProgress` recursion guard.

**Status (2026-11-27): 2.1 (worker side) and 2.2 (catalog part) done, plus debounced persistence pulled forward from Phase 5.** All numbers were measured with the 11,187-satellite Starlink file.
- **Profiled first.** A layer toggle's first task was 57 ms, made up of:
  - `JSON.stringify` of the catalog: 12 ms
  - `localStorage.setItem`: 13 ms
  - `LOAD_CATALOG` structured clone to the worker: 16 ms
  - React/map work: ~16 ms

  The worker also rebuilt every active satrec, because its catalog objects were new after each clone.
- **Worker protocol:** `LOAD_CATALOG` is replaced by `SYNC_CATALOG {reset, upserts, removes}`.
  - App diffs the new list against the last one it sent by object identity (O(N) pointer compares). It sends only rows whose `orbitKey` (type + `satelliteOrbitSignature`) or name changed, as `OrbitalRecord`s (id/name/type/tle/omm/elements).
  - Display toggles send **nothing**. A new worker (StrictMode remount) gets a full `reset`.
  - In the worker, an upsert with the same `orbitKey` keeps the existing object, so the identity-keyed satrec cache stays warm.
  - Shared helpers live in `src/utils/orbitalRecord.ts`.
- **Persistence:** the `ps_satellites` write is debounced by 750 ms, so a burst of toggles costs one write, off the click path. It is flushed on `pagehide`, on `visibilitychange` to hidden, and on unmount; a toggle followed by an immediate reload was verified to persist.
- **Result:** toggle first task **57 → 12–16 ms**. Four rapid toggles cost one localStorage write and zero worker messages.
- Verified: telemetry keeps updating; a delete sends `removes: [id]`; an import sends exactly one upsert with orbital fields only, and the new satellite propagates.
- **Still open:**
  - The remaining 12–16 ms is React plus the map effects walking all 11k satellites. The full display/orbital state split in App (2.1 main-thread side) and the virtualised list (Phase 4) take this down.
  - `SET_ACTIVE`, `SET_OBSERVER`, `REQUEST_TRACKS` and `REQUEST_PASSES` are still to do (2.3–2.5).
  - The debounced write still costs ~25 ms once it fires; IndexedDB in Phase 5 removes that.

**Status (2026-11-27, step 5): 2.3–2.5 done, plus 1.5 and bugs 5, 6 and 7.** All numbers were measured with the 11,187-satellite Starlink file and the pane visible.
- **Telemetry (2.5):** every position frame carries the selected satellite's position, look angles and visibility (`telemetry` in `PositionFrameMsg`), computed by the worker from `SET_SELECTION {satelliteId, observer}`. The 1 Hz `COMPUTE_TELEMETRY` round trip is gone, and the pointing panel updates at the frame rate (2 Hz). `liveTelemetry` lost its position throttle.
- **Passes (2.4):** `REQUEST_PASSES` runs `predictPasses` in the worker. App re-requests only when the satellite id, its `orbitKey` or the observer changes, so a color or display toggle no longer re-predicts (it used to block the main thread every time). When the first listed pass ends, the list re-predicts itself, at most an hour apart (**bug 7 fixed**). The Refresh button does the same.
- **Tracks (2.3):** App sends `SET_TRACKED {ids}` (only when the list changes). The worker computes each path for one orbit from now and **recomputes it once it is 60 s old** or its orbit changes (**bug 5 fixed**). The work is time-sliced (8 ms slices) so frames keep flowing, and each refresh goes out as one `TRACKS` message with transferred buffers. `computeGroundTrack`, `splitGroundTrack`, `GroundTrackPoint` and App's `groundTracks` state were removed.
- **Orbit shape (bug 6 fixed):** the orbit is the inertial path, with all ECI samples rotated by the Earth angle at the start, so it is a closed ellipse the satellite moves along. End-to-start gap for STARLINK-1012: **13 km**, versus 1,817 km for the old ground track lifted to altitude.
- **Drawing (1.5):** `PolylineCollection` was tried first. With 1,000 tracks it cost **17–56 ms on every render** even when nothing changed, because it serialises each polyline's material and merges bounding spheres every frame. Instead, `src/components/pathLayer.ts` draws each kind as one batched `Primitive`:
  - per-satellite colors are instance attributes, so recoloring doesn't rebuild;
  - geometry builds asynchronously on Cesium's workers, and the old primitive stays up until the new one is ready;
  - a build in flight is never restarted.

  The selected satellite's paths are also drawn wider in a small `PolylineCollection` on top, so selecting doesn't rebuild either. Orbits lost their glow (per-instance color needs `PolylineColorAppearance`), except the selected satellite's overlay.
- **Results:**

  | | Before | Now |
  |---|---|---|
  | Per-render cost of 1,000 tracks | 17–56 ms (`PolylineCollection`) | ~0 ms |
  | 60 s refresh of 1,000 tracks | several stalls of 60–600 ms | one ~110 ms vertex-array upload |
  | Color change | pass re-prediction on the main thread | no worker messages |
  | Toggling a track/orbit, or a color | `SET_ACTIVE_SATELLITES` re-sent | nothing sent |

  - 1,000 tracks appear about 3 s after the worker's batch arrives.
  - A toggle that doesn't change the visible-satellite list no longer re-sends `SET_ACTIVE_SATELLITES`, since the list keeps its identity when unchanged.
- **Still open:**
  - The vertex-array upload scales with track count (~110 ms per minute at 1,000 tracks, so ~10 ms at 100). Splitting a layer into several primitives would spread it out.
  - Tracks for all 11k satellites at once would need hundreds of MB of geometry; it probably needs a cap or reduced resolution.
  - SkyPlot still interpolates 3 points per pass (bug 9).
  - Observer edits aren't debounced.
  - Clicking a track or orbit to select its satellite should work through the instance ids but wasn't tested.

### Phase 3: React render isolation
Goal: high-frequency data never re-renders the App tree.

1. **Move live telemetry out of App state** into a small external store (`useSyncExternalStore`, or a tiny pub/sub on a ref). Only `PointingInfo`, the header elevation badge, and `SkyPlot` subscribe, throttled to ~4 Hz for text. The compass needle can update at frame rate through a ref (no React).
2. **Clock component:** own `setInterval` inside a `<HeaderClock tz=…>` component. App stops ticking. Cache `Intl.DateTimeFormat` instances per time zone (`Map<tz, formatter>`) in `utils/timezone.ts`.
3. **Stable callbacks:** read `selectedId`/`focusTargetId` from refs or functional updates in `handleDeleteSatellite` so its identity is stable and `SatelliteList`/`SatelliteMap` memos hold. Add a `handleBulkDelete(ids)`.
4. **Narrow props:** pass `selectedSat` fields that the right panel needs instead of the whole object, and memoize `PointingInfo`, `PassPredictions`, and `SkyPlot`. Hoist `Toggle` out of `PointingInfo`.
5. Consider `useReducer` (or Zustand) for satellites/groups/display state with id-indexed maps. That turns `toggleLayer` into O(1) instead of `prev.map` over N.

### Phase 4: Satellite list at scale
1. **Virtualize** the list, groups and ungrouped rows together, as one flattened row model (`{kind:'group'|'sat', …}`), using `react-window` / `@tanstack/react-virtual` or a small hand-rolled windower. Remove `MAX_VISIBLE`, so every satellite is reachable without search.
2. **Data structures:** `multiSelected: Set<string>`, `satById: Map`, and memoized `members` per group. `bulkLayerValue` computed once per render through `useMemo`.
3. **Search:** `useDeferredValue(search)` and a precomputed lower-case name index. Filter group members too. Range selection uses the *visible* row model (fixes bug 12).
4. Extract `SatRow` as a `React.memo` component with primitive props (`isMulti`, `isPrimary`, `color`, `name`, `type`). The palette popover renders once at list level, positioned at the clicked row.
5. Add a "Delete N selected" action that calls the bulk handler.

**Status (2026-11-27, step 6): Phase 4 done.** Measured with the 11,187-satellite Starlink file.
- **Windowing (4.1):** groups and satellites are flattened into one row model with fixed heights (51 px satellite rows, 30 px group headers) and prefix-sum offsets. Only rows within the viewport ±400 px are mounted (26 at a time), absolutely positioned inside a spacer of the full height. `MAX_VISIBLE` is gone: every satellite is reachable by scrolling (verified down to the last, STARLINK-40125). Hand-rolled; no new dependency.
- **Rows (4.4):** `SatRow` is a `React.memo` component with stable callbacks (read through a `latest` ref), so selecting or highlighting re-renders only the rows whose state changed. A single shared color palette is positioned under its row.
- **Data/search (4.2–4.3):** `multiSelected` has a `Set` for lookups; bulk layer values are memoized once per render; search uses `useDeferredValue` and a per-object lower-case name cache. Shift-click ranges use the visible row order (bug 12). Group members were already searched (bug 13, Phase 0).
- **Bulk delete (4.5):** "✕ Delete N" in the bulk bar, with a confirmation.
- **Extra:** selecting a satellite elsewhere (e.g. clicking it on the globe) scrolls its row to the middle of the list if it's out of view.
- **Results:**
  - Rendered rows: 200 → 26.
  - Row click to the row showing as selected: about **3 ms** (was 12–21 ms).
  - Scrolling end to end in 40 jumps: no long tasks.
- **Gotcha fixed during testing:** when the list shrinks, or the code scrolls it, the browser may clamp or change `scrollTop` without a timely scroll event (events are delivered on animation frames). The window clamps to the content height during render and re-reads `scrollTop` when the height changes or after a programmatic scroll.
- **Not tested:** real wheel/touch scrolling in a visible window (the pane was hidden, so tests set `scrollTop` directly), and the context menu on virtual rows.

### Phase 5: Persistence & big imports
1. **Persist orbital catalog in IndexedDB** (structured clone, no stringify, no 5 MB quota). Keep only small UI state (observer, selection, groups, display toggles) in localStorage.
2. **Debounce/idle writes:** `requestIdleCallback` (with a timeout fallback) plus a 500 ms debounce, so a burst of toggles produces one write.
3. **Parse big CelesTrak JSON in the worker** (or with `JSON.parse` in a worker then transfer). Map to `StoredSatellite` there and merge in O(N) with the NORAD-keyed map.
4. Show progress/skeleton states during the fetch → parse → merge pipeline.

**Status (2026-11-27, step 7): 5.1 and 5.2 done; 5.3 and 5.4 measured and not needed.** Measured with the 11,187-satellite Starlink file.
- **IndexedDB (5.1):** `src/state/catalogStore.ts` stores one record per satellite plus an `order` id array.
  - App diffs by object identity against what it last sent, so a toggle writes **one record**. Before, it re-serialised the whole list into localStorage: 7.4 M characters, close to the quota, and a second large group would have silently stopped saving.
  - Writes are chained, so they apply in order. Writes over 1,000 records are chunked, with a yield between chunks: a full 11k write blocks the main thread for at most **12 ms at a time** (88–91 ms as one transaction).
  - The catalog loads asynchronously. The list shows "Loading saved satellites…" and is ready about 0.6 s after navigation.
  - The old `ps_satellites` key was migrated automatically and removed after the write succeeded (verified: 11,187 records, order and flags intact).
  - If IndexedDB is unavailable, it falls back to localStorage.
  - Small UI state (observer, selection, groups) stays in localStorage.
- **Unload safety:** an IndexedDB transaction started while the page is unloading can be aborted. A toggle followed by an immediate reload **was lost** in testing.
  - Fix: on page hide, everything not yet confirmed committed is also written synchronously to a small localStorage journal (`ps_catalog_journal`). It's applied on the next load and removed once the store confirms the write.
  - Verified both ways: the toggle-then-reload case now keeps the change, and a hand-written journal is applied and cleared on load.
- **Merge fix:** `withDisplayDefaults` now returns the same object when nothing changes. Before, every import copied all existing satellites, which defeated the identity diffs (worker sync and storage).
- **5.3 (parse in a worker) skipped, with numbers.** `JSON.parse` of the 4.7 MB Starlink file takes 6 ms. Building entries and satellites takes ~23 ms, and orbit signatures ~11 ms. Sending the parsed objects back from a worker would cost ~20 ms of structured clone, so it would be slower. The remaining ~70 ms chunks during an import are React and map work over 11k satellites, the same as any big catalog change.
- **5.4 (progress UI) not needed:** a local 11k import completes in ~100 ms. Network fetches already show a status line.
- **Still open:**
  - With two tabs open, a stale journal from one tab could override newer changes from the other.
  - The journal is skipped if the unsaved changes are too big for localStorage (e.g. a bulk change to thousands of satellites, then closing within 0.75 s).

### Phase 6: Cleanup
Remove Leaflet CSS and `@types/leaflet`. Delete dead code (`handleLayerToggle`, unused `observer`/`sat` props in `SkyPlot`, `AppState` type). Make the SkyPlot canvas DPR-aware for crisp rendering. Note that `tile.openstreetmap.org` has a usage policy that discourages app-scale traffic, so consider a different tile provider or caching.

**Status (2026-11-27, step 8): Phase 6 done, plus 1.7 and bugs 9, 11 and the rest of 20.**
- **Sky plot (bug 9):**
  - Each pass now carries its real sampled path (61 az/el points, from `buildPass`'s existing max-elevation scan, so no extra propagation). The plot draws that path instead of interpolating three az/el values. Paths curve correctly and no longer take the long way round when the azimuth wraps through north.
  - The max-elevation dot sits at the true point of closest approach.
  - The canvas is DPR-aware (288 px backing store at 1.6×) and redraws when the pixel ratio changes.
  - The grid and paths are on a static layer; only the live-marker layer redraws with telemetry.
  - Unused `observer`/`sat` props were removed.
- **Focus follows (1.7, bug 11):**
  - The fly-in starts on the first frame that has a position for the target (before, focusing a satellite that wasn't streaming did nothing).
  - Then the camera is moved by the satellite's displacement every frame, so the satellite stays in place while the user can still rotate and zoom.
  - The render scheduler counts the focus target as visible.
  - Verified by driving frames by hand: 1.5 s flight, then the camera stayed at exactly 500 km from the satellite while it moved.
- **Cleanup:**
  - Leaflet CSS overrides and `@types/leaflet` removed (package.json and lockfile).
  - Unused `AppState` type removed (`computeGroundTrack`, `splitGroundTrack` and `GroundTrackPoint` went in step 5).
  - `ecefToGeodetic` computes altitude as `p·cosφ + z·sinφ − a²/N`, which is exact at the poles; the old `p/cosφ − N` gave infinity. Round-trip checked at 0°, 37.7°, 51.6°, ±89.9° and ±90°.
  - Pass predictions wait 300 ms after the last observer edit, so typing coordinates doesn't queue a day of predictions per keystroke.
- **Not changed:** the map still uses `tile.openstreetmap.org`, whose usage policy discourages heavy app traffic. Switching provider or adding caching is a product decision.

---

## 5. Suggested order & checkpoints

| Step | Scope | Risk | Expected win |
|------|-------|------|--------------|
| 0 | Bug fixes 1–3, 10, 12–19 | Low | Correctness, no crashes |
| 1 | Phase 3.1–3.2 (telemetry store + clock isolation) | Low | Removes 30 Hz App re-render immediately |
| 2 | Phase 1.2–1.4 (style vs. position split, circle fix) | Low–Med | Large CPU drop per frame |
| 3 | Phase 2.1–2.2 (split display state, incremental worker sync, signature-keyed satrec cache) | Med | Clicks stop stalling on big catalogs |
| 4 | Phase 1.1 + 1.6 (preUpdate interpolation, requestRenderMode) | Med | Smooth 60 fps motion, idle GPU |
| 5 | Phase 2.3–2.5 (tracks/passes/telemetry in worker) | Med | No main-thread math. Fixes stale tracks/passes |
| 6 | Phase 4 (virtualized list) | Med | List usable at 10k |
| 7 | Phase 5 (IndexedDB, worker parsing) | Med | Large imports without freezes or quota loss |

**Measure before and after each step** with a fixed scenario: load Starlink from a saved JSON, show Loc for all, Track for a 100-sat group, select one satellite, and type in the search box. Record:
- Chrome Performance panel: long tasks (> 50 ms) count, main-thread busy % over 10 s
- Cesium FPS (`viewer.scene.debugShowFramesPerSecond = true`)
- React Profiler: commits/s while idle (target: ~0–4/s, currently ~30/s)
- Time from clicking "Track" on 100 sats to the tracks appearing

There's no test suite. Add unit tests (Vitest) for `propagator`, `passPrediction`, `mergeImportedSatellites`, and the footprint radius before touching them in Phases 0–2.
