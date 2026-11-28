import React, { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import type { StoredSatellite, Observer } from '../types/satellite';

import { FRAME_STRIDE, X0, X1, type ResolvedFrame, type TrackResult } from '../workers/positionFrame';
import { PathLayer } from './pathLayer';

const EARTH_RADIUS_KM = 6378.137;

/**
 * Ground radius (km, measured along the surface) of the area from which a satellite
 * at the given altitude is above the horizon: R·acos(R / (R + h)).
 */
function footprintRadiusKm(altitudeKm: number): number {
  if (!(altitudeKm > 0)) return 0;
  return EARTH_RADIUS_KM * Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altitudeKm));
}

type SatPointRecord = {
  point: Cesium.PointPrimitive;
  /** User wants the marker shown (showLocation). */
  wantShow: boolean;
  /** The worker currently has a position for this satellite. */
  hasPosition: boolean;
};

type CircleRecord = {
  primitive: Cesium.PrimitiveCollection | null;
  /** Center and radius the current primitive was built with. */
  center: Cesium.Cartesian3;
  radiusM: number;
  color: string;
};

/**
 * Ground track and orbit path of one satellite. Point data comes from the worker
 * (refreshed about once a minute); drawing is done by the two PathLayers.
 */
type PathRecord = {
  ground: Cesium.Cartesian3[];
  orbit: Cesium.Cartesian3[];
  /** New point data arrived that the layers don't have yet. */
  dirty: boolean;
  inGround: boolean;
  inOrbit: boolean;
  color: string;
};

/** Minimum spacing between applying track batches from the worker. */
const TRACK_APPLY_MS = 250;
/** Render cadence while a path layer is building, so async geometry gets picked up. */
const PATH_BUILD_POLL_MS = 50;

const MIN_CIRCLE_GRANULARITY = Cesium.Math.toRadians(1);

/** Rebuild a circle once its center or radius drifts by this fraction of the radius. */
const CIRCLE_REBUILD_TOLERANCE = 0.002;

/** Camera height above the satellite when focusing on it. */
const FOCUS_HEIGHT_M = 500_000;

type FocusState = {
  id: string;
  /** pending: waiting for a position; flying: flyTo in progress; follow: locked on. */
  phase: 'pending' | 'flying' | 'follow';
  /** Satellite position at the previous follow step. */
  last: Cesium.Cartesian3 | null;
};

/** Reused for per-frame conversions whose result is copied by the receiver. */
const scratchCartesian = new Cesium.Cartesian3();
const scratchCenter = new Cesium.Cartesian3();
const scratchCartographic = new Cesium.Cartographic();
const scratchSphere = new Cesium.BoundingSphere(new Cesium.Cartesian3(), 0);

/** Re-render once the fastest visible satellite has moved this many device pixels... */
const MAX_PIXEL_STEP = 0.5;
/** ...but at least this often while anything visible is moving. */
const MAX_RENDER_INTERVAL_MS = 1000;

export interface SatelliteMapHandle {
  updateFrame: (frame: ResolvedFrame) => void;
  updateTracks: (results: TrackResult[]) => void;
}

function unpackPositions(packed: Float64Array): Cesium.Cartesian3[] {
  const out = new Array<Cesium.Cartesian3>(packed.length / 3);
  for (let i = 0; i < out.length; i++) {
    out[i] = new Cesium.Cartesian3(packed[i * 3], packed[i * 3 + 1], packed[i * 3 + 2]);
  }
  return out;
}

interface Props {
  satellites: StoredSatellite[];
  selectedId: string | null;
  focusTargetId: string | null;
  observer: Observer;
  onSelect?: (id: string) => void;
}

function SatelliteMapInner({
  satellites,
  selectedId,
  focusTargetId,
  observer,
  onSelect,
}: Props, ref: React.ForwardedRef<SatelliteMapHandle>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const dataSourceRef = useRef<Cesium.CustomDataSource | null>(null);
  const satPointsRef = useRef<Map<string, SatPointRecord>>(new Map());
  const colorCacheRef = useRef<Map<string, Cesium.Color>>(new Map());
  const pointCollectionRef = useRef<Cesium.PointPrimitiveCollection | null>(null);
  const circleCollectionRef = useRef<Cesium.PrimitiveCollection | null>(null);
  const groundLayerRef = useRef<PathLayer | null>(null);
  const orbitLayerRef = useRef<PathLayer | null>(null);
  /** Wider copy of the selected satellite's paths, drawn over the batched layers. */
  const highlightCollectionRef = useRef<Cesium.PolylineCollection | null>(null);
  const pathsRef = useRef<Map<string, PathRecord>>(new Map());
  const circleEntitiesRef = useRef<Map<string, CircleRecord>>(new Map());
  const observerEntityRef = useRef<Cesium.Entity | null>(null);
  const frameRef = useRef<ResolvedFrame | null>(null);
  const satByIdRef = useRef<Map<string, StoredSatellite>>(new Map());
  /** Point record per slot of the current frame (rebuilt when ids or points change). */
  const slotRecordsRef = useRef<(SatPointRecord | null)[]>([]);
  const slotRecordsDirtyRef = useRef(true);
  const wantedCirclesRef = useRef<StoredSatellite[]>([]);
  const maxSpeedRef = useRef(0);
  const focusRef = useRef<FocusState | null>(null);
  const scratchFocus = useRef(new Cesium.Cartesian3()).current;
  const satellitesRef = useRef<StoredSatellite[]>(satellites);
  const selectedIdRef = useRef<string | null>(selectedId);
  // Read through a ref so a new onSelect identity never tears down the viewer.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ─── Positions: interpolated per render frame ───────────────────────────────
  // The worker sends two ECEF samples per satellite (t0, t1) every ~500 ms. Each
  // rendered frame, positionAt() interpolates to Date.now(), so motion is smooth at the
  // display rate no matter when frames arrive (no 33 ms timer beating against vsync).

  /** Writes the interpolated ECEF position of `slot` into `result`; false if unknown. */
  const positionAt = (frame: ResolvedFrame, slot: number, now: number, result: Cesium.Cartesian3): boolean => {
    const d = frame.data;
    const o = slot * FRAME_STRIDE;
    const x0 = d[o + X0];
    if (!Number.isFinite(x0)) return false;
    const u = (now - frame.t0) / (frame.t1 - frame.t0);
    result.x = x0 + (d[o + X1] - x0) * u;
    result.y = d[o + X0 + 1] + (d[o + X1 + 1] - d[o + X0 + 1]) * u;
    result.z = d[o + X0 + 2] + (d[o + X1 + 2] - d[o + X0 + 2]) * u;
    return true;
  };

  /** Current position of a satellite, or undefined if it isn't in the latest frame. */
  const positionOf = (id: string, result = new Cesium.Cartesian3()): Cesium.Cartesian3 | undefined => {
    const frame = frameRef.current;
    const slot = frame?.slotOf.get(id);
    if (!frame || slot === undefined) return undefined;
    return positionAt(frame, slot, Date.now(), result) ? result : undefined;
  };

  // ─── Satellite points ───────────────────────────────────────────────────────
  // Style (color, size, outline, visibility) only changes when the satellite list or
  // selection changes (applyPointStyles). The per-render path only moves points.

  const colorFor = (css: string): Cesium.Color => {
    let color = colorCacheRef.current.get(css);
    if (!color) {
      color = Cesium.Color.fromCssColorString(css) ?? Cesium.Color.WHITE;
      colorCacheRef.current.set(css, color);
    }
    return color;
  };

  const createPoint = (sat: StoredSatellite, position: Cesium.Cartesian3): SatPointRecord => {
    const point = pointCollectionRef.current!.add({ id: { satId: sat.id }, position });
    const record: SatPointRecord = { point, wantShow: false, hasPosition: true };
    styleRecord(record, sat);
    satPointsRef.current.set(sat.id, record);
    slotRecordsDirtyRef.current = true;
    return record;
  };

  const styleRecord = (record: SatPointRecord, sat: StoredSatellite) => {
    const isSelected = sat.id === selectedIdRef.current;
    const { point } = record;
    record.wantShow = sat.showLocation === true;
    point.show = record.wantShow && record.hasPosition;
    point.pixelSize = isSelected ? 10 : 6;
    point.color = colorFor(sat.color);
    point.outlineColor = isSelected ? Cesium.Color.WHITE : Cesium.Color.TRANSPARENT;
    point.outlineWidth = isSelected ? 2 : 0;
  };

  /** Runs when satellites or selection change: add/remove points and restyle them. */
  const applyPointStyles = () => {
    const pointCollection = pointCollectionRef.current;
    if (!pointCollection) return;

    const satById = new Map(satellitesRef.current.map((sat) => [sat.id, sat]));
    satByIdRef.current = satById;
    for (const [id, record] of satPointsRef.current) {
      if (!satById.has(id)) {
        pointCollection.remove(record.point);
        satPointsRef.current.delete(id);
        slotRecordsDirtyRef.current = true;
      }
    }

    for (const sat of satellitesRef.current) {
      const record = satPointsRef.current.get(sat.id);
      if (record) {
        styleRecord(record, sat);
      } else {
        const pos = positionOf(sat.id, scratchCartesian);
        if (pos) createPoint(sat, pos);
      }
    }
  };

  /** Per render: move visible points to their interpolated positions. */
  const updatePointPositions = (frame: ResolvedFrame, now: number) => {
    if (!pointCollectionRef.current) return;
    if (slotRecordsDirtyRef.current) {
      slotRecordsRef.current = frame.ids.map((id) => satPointsRef.current.get(id) ?? null);
      slotRecordsDirtyRef.current = false;
    }
    const records = slotRecordsRef.current;

    for (let slot = 0; slot < frame.ids.length; slot++) {
      const record = records[slot];
      if (!record) {
        // First position for a satellite without a marker yet.
        const sat = satByIdRef.current.get(frame.ids[slot]);
        if (sat && positionAt(frame, slot, now, scratchCartesian)) createPoint(sat, scratchCartesian);
        continue;
      }
      const known = positionAt(frame, slot, now, scratchCartesian);
      if (known !== record.hasPosition) {
        record.hasPosition = known;
        record.point.show = record.wantShow && known;
      }
      // PointPrimitive copies the value, so one scratch Cartesian3 serves every point.
      if (known && record.wantShow) record.point.position = scratchCartesian;
    }
  };

  /** A new frame arrived: hide markers that dropped out of the active set, find max speed. */
  const onFrame = (frame: ResolvedFrame) => {
    const prev = frameRef.current;
    frameRef.current = frame;
    if (!prev || prev.ids !== frame.ids) {
      slotRecordsDirtyRef.current = true;
      for (const [id, record] of satPointsRef.current) {
        if (!frame.slotOf.has(id) && record.hasPosition) {
          record.hasPosition = false;
          record.point.show = false;
        }
      }
    }
    // Fastest moving visible thing (m/s), used to pick a render rate.
    const d = frame.data;
    const dt = (frame.t1 - frame.t0) / 1000;
    let maxSpeed = 0;
    for (let slot = 0; slot < frame.ids.length; slot++) {
      const id = frame.ids[slot];
      const visible =
        satPointsRef.current.get(id)?.wantShow || circleEntitiesRef.current.has(id) || focusRef.current?.id === id;
      if (!visible) continue;
      const o = slot * FRAME_STRIDE;
      const v = Math.hypot(d[o + X1] - d[o + X0], d[o + X1 + 1] - d[o + X0 + 1], d[o + X1 + 2] - d[o + X0 + 2]) / dt;
      if (v > maxSpeed) maxSpeed = v;
    }
    maxSpeedRef.current = maxSpeed;
    kickRender();
  };

  // ─── Visibility circles ─────────────────────────────────────────────────────
  // Each circle is its own synchronously built Primitive (fill + outline). It is
  // rebuilt only when the sub-satellite point or footprint radius has drifted by more
  // than CIRCLE_REBUILD_TOLERANCE of the radius. That is invisible on screen (a few km
  // for LEO) and means about one rebuild per second instead of one per frame.
  // The old entity approach swapped in new ConstantProperty objects on every update;
  // each swap restarted Cesium's asynchronous static-batch build for all circles, so
  // circles lagged, flickered, or (on slower machines) never appeared.

  const buildCirclePrimitive = (center: Cesium.Cartesian3, radiusM: number, css: string) => {
    const color = colorFor(css);
    const geometryOptions = {
      center,
      semiMajorAxis: radiusM,
      semiMinorAxis: radiusM,
      height: 0,
      // Fill vertex count grows with area; ~24 steps per radius keeps big footprints cheap.
      granularity: Math.max(MIN_CIRCLE_GRANULARITY, radiusM / (EARTH_RADIUS_KM * 1000) / 24),
    };
    const collection = new Cesium.PrimitiveCollection();
    collection.add(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({
        geometry: new Cesium.EllipseGeometry({
          ...geometryOptions,
          vertexFormat: Cesium.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
        }),
        attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(color.withAlpha(0.2)) },
      }),
      appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: true }),
      asynchronous: false,
      allowPicking: false,
    }));
    collection.add(new Cesium.Primitive({
      geometryInstances: new Cesium.GeometryInstance({
        geometry: new Cesium.EllipseOutlineGeometry(geometryOptions),
        attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(color) },
      }),
      appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: false }),
      asynchronous: false,
      allowPicking: false,
    }));
    return collection;
  };

  const rebuildCircle = (record: CircleRecord) => {
    const circles = circleCollectionRef.current!;
    const next = buildCirclePrimitive(record.center, record.radiusM, record.color);
    circles.add(next);
    if (record.primitive) circles.remove(record.primitive); // collection destroys it
    record.primitive = next;
    requestSceneRender();
  };

  /** Sub-satellite point (into `center`) and footprint radius for an ECEF position. */
  const footprintOf = (position: Cesium.Cartesian3, center: Cesium.Cartesian3): number | undefined => {
    const carto = Cesium.Cartographic.fromCartesian(position, Cesium.Ellipsoid.WGS84, scratchCartographic);
    if (!carto) return undefined;
    Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0, Cesium.Ellipsoid.WGS84, center);
    return Math.max(footprintRadiusKm(carto.height / 1000) * 1000, 1);
  };

  const createCircle = (sat: StoredSatellite, position: Cesium.Cartesian3) => {
    const center = new Cesium.Cartesian3();
    const radiusM = footprintOf(position, center);
    if (radiusM === undefined) return;
    const record: CircleRecord = { primitive: null, center, radiusM, color: sat.color };
    rebuildCircle(record);
    circleEntitiesRef.current.set(sat.id, record);
  };

  const removeCircle = (id: string, record: CircleRecord) => {
    if (record.primitive) circleCollectionRef.current?.remove(record.primitive);
    circleEntitiesRef.current.delete(id);
  };

  /** Runs when satellites change: add/remove circles and update their colors. */
  const applyCircleStyles = () => {
    if (!circleCollectionRef.current) return;

    const wanted = satellitesRef.current.filter((sat) => sat.showVisibilityCircle === true);
    wantedCirclesRef.current = wanted;
    const wantedIds = new Set(wanted.map((sat) => sat.id));
    for (const [id, record] of circleEntitiesRef.current) {
      if (!wantedIds.has(id)) removeCircle(id, record);
    }

    for (const sat of wanted) {
      const record = circleEntitiesRef.current.get(sat.id);
      if (record) {
        if (record.color !== sat.color) {
          record.color = sat.color;
          rebuildCircle(record);
        }
      } else {
        const pos = positionOf(sat.id, scratchCartesian);
        if (pos) createCircle(sat, pos);
      }
    }
  };

  /** Per render: rebuild a circle only once it has drifted visibly from its last build. */
  const updateCirclePositions = (frame: ResolvedFrame, now: number) => {
    if (!circleCollectionRef.current) return;

    for (const sat of wantedCirclesRef.current) {
      const slot = frame.slotOf.get(sat.id);
      if (slot === undefined || !positionAt(frame, slot, now, scratchCartesian)) continue;
      const record = circleEntitiesRef.current.get(sat.id);
      if (!record) {
        createCircle(sat, scratchCartesian);
        continue;
      }
      const radiusM = footprintOf(scratchCartesian, scratchCenter);
      if (radiusM === undefined) continue;
      const tolerance = CIRCLE_REBUILD_TOLERANCE * record.radiusM;
      if (
        Math.abs(radiusM - record.radiusM) > tolerance ||
        Cesium.Cartesian3.distance(scratchCenter, record.center) > tolerance
      ) {
        Cesium.Cartesian3.clone(scratchCenter, record.center);
        record.radiusM = radiusM;
        rebuildCircle(record);
      }
    }
  };

  // ─── Render scheduling (requestRenderMode) ──────────────────────────────────
  // Cesium only renders when asked (plus camera moves and tile loads, which it handles
  // itself). After each render we schedule the next one from how fast the fastest
  // visible satellite moves *on screen*: zoomed in that is every display frame;
  // zoomed out a LEO satellite crosses well under a pixel per second, so the globe is
  // redrawn about once a second instead of 60 times. Nothing visible moving means no
  // renders at all until the camera or the data changes.

  const renderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const requestSceneRender = () => {
    viewerRef.current?.scene.requestRender();
  };

  /** Render soon unless a render is already scheduled. */
  const kickRender = () => {
    if (renderTimerRef.current === null) requestSceneRender();
  };

  const scheduleNextRender = () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (renderTimerRef.current !== null) {
      clearTimeout(renderTimerRef.current);
      renderTimerRef.current = null;
    }
    if (groundLayerRef.current?.busy || orbitLayerRef.current?.busy) {
      renderTimerRef.current = setTimeout(() => {
        renderTimerRef.current = null;
        viewerRef.current?.scene.requestRender();
      }, PATH_BUILD_POLL_MS);
      return;
    }
    const speed = maxSpeedRef.current;
    const frame = frameRef.current;
    if (!(speed > 0) || !frame) return;

    // Nearest visible satellite to the camera sets the worst-case pixel size.
    const scene = viewer.scene;
    const camPos = scene.camera.positionWC;
    const now = Date.now();
    let nearest = Infinity;
    for (let slot = 0; slot < frame.ids.length; slot++) {
      const id = frame.ids[slot];
      if (!(satPointsRef.current.get(id)?.wantShow || circleEntitiesRef.current.has(id) || focusRef.current?.id === id)) {
        continue;
      }
      if (!positionAt(frame, slot, now, scratchCartesian)) continue;
      const dist = Cesium.Cartesian3.distance(camPos, scratchCartesian);
      if (dist < nearest) {
        nearest = dist;
        Cesium.Cartesian3.clone(scratchCartesian, scratchSphere.center);
      }
    }
    if (nearest === Infinity) return;
    const metresPerPixel = scene.camera.getPixelSize(
      scratchSphere,
      scene.drawingBufferWidth,
      scene.drawingBufferHeight
    );
    const pixelsPerSecond = speed / Math.max(metresPerPixel, 1e-6);
    const delayMs = Math.min(MAX_RENDER_INTERVAL_MS, (MAX_PIXEL_STEP / pixelsPerSecond) * 1000);
    if (delayMs <= 16) {
      scene.requestRender(); // picked up by the next animation frame
    } else {
      renderTimerRef.current = setTimeout(() => {
        renderTimerRef.current = null;
        viewerRef.current?.scene.requestRender();
      }, delayMs);
    }
  };

  /** Runs inside Cesium's frame, right before primitives update. */
  const onPreUpdate = () => {
    groundLayerRef.current?.tick();
    orbitLayerRef.current?.tick();
    const frame = frameRef.current;
    if (!frame) return;
    const now = Date.now();
    updatePointPositions(frame, now);
    updateCirclePositions(frame, now);
    updateFocus();
  };

  // ─── Focus: fly to the satellite, then follow it ────────────────────────────
  // Following moves the camera by the satellite's displacement each frame, so it
  // stays put on screen while the user can still rotate and zoom around freely.
  const updateFocus = () => {
    const focus = focusRef.current;
    const viewer = viewerRef.current;
    if (!focus || !viewer) return;
    const pos = positionOf(focus.id, scratchFocus);
    if (!pos) return; // no frame for it yet: retried every frame until one arrives

    if (focus.phase === 'pending') {
      focus.phase = 'flying';
      const carto = Cesium.Cartographic.fromCartesian(pos, undefined, scratchCartographic);
      if (!carto) return;
      // Aim where the satellite will be when the flight lands.
      const startFollow = () => {
        if (focusRef.current !== focus) return;
        focus.phase = 'follow';
        focus.last = positionOf(focus.id) ?? null;
        requestSceneRender();
      };
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, carto.height + FOCUS_HEIGHT_M),
        duration: 1.5,
        easingFunction: Cesium.EasingFunction.QUADRATIC_OUT,
        complete: startFollow,
        cancel: startFollow,
      });
      return;
    }

    if (focus.phase === 'follow') {
      const camera = viewer.camera;
      if (focus.last && camera.transform.equals(Cesium.Matrix4.IDENTITY)) {
        const delta = Cesium.Cartesian3.subtract(pos, focus.last, scratchCartesian);
        Cesium.Cartesian3.add(camera.position, delta, camera.position);
      }
      focus.last = Cesium.Cartesian3.clone(pos, focus.last ?? undefined);
    }
  };

  // ─── Ground tracks and orbit paths ──────────────────────────────────────────
  // Each kind is one batched PathLayer (see pathLayer.ts); the selected satellite's
  // paths are also drawn wider in a tiny PolylineCollection on top, so changing the
  // selection never rebuilds a batch.

  const syncHighlight = () => {
    const highlight = highlightCollectionRef.current;
    if (!highlight) return;
    highlight.removeAll();
    const id = selectedIdRef.current;
    const rec = id ? pathsRef.current.get(id) : undefined;
    const sat = id ? satByIdRef.current.get(id) : undefined;
    if (!rec || !sat) return;
    const color = colorFor(sat.color);
    if (rec.inGround && rec.ground.length >= 2) {
      highlight.add({
        positions: rec.ground,
        width: 3,
        material: Cesium.Material.fromType('Color', { color: color.withAlpha(0.95) }),
        id: { satId: sat.id },
      });
    }
    if (rec.inOrbit && rec.orbit.length >= 2) {
      highlight.add({
        positions: rec.orbit,
        width: 2.5,
        material: Cesium.Material.fromType('PolylineGlow', { glowPower: 0.12, color: color.withAlpha(0.95) }),
        id: { satId: sat.id },
      });
    }
  };

  const syncPaths = () => {
    const groundLayer = groundLayerRef.current;
    const orbitLayer = orbitLayerRef.current;
    if (!groundLayer || !orbitLayer) return;
    const wanted = new Set<string>();
    for (const sat of satellitesRef.current) {
      const wantGround = sat.showGroundTrack === true;
      const wantOrbit = sat.showOrbit === true;
      if (!wantGround && !wantOrbit) continue;
      wanted.add(sat.id);
      const rec = pathsRef.current.get(sat.id);
      if (!rec) continue; // the worker hasn't sent this path yet
      const colorChanged = rec.color !== sat.color;
      const color = colorFor(sat.color);
      if (wantGround) {
        if (!rec.inGround || rec.dirty) groundLayer.setPositions(sat.id, rec.ground, color.withAlpha(0.9));
        else if (colorChanged) groundLayer.setColor(sat.id, color.withAlpha(0.9));
      } else if (rec.inGround) {
        groundLayer.remove(sat.id);
      }
      if (wantOrbit) {
        if (!rec.inOrbit || rec.dirty) orbitLayer.setPositions(sat.id, rec.orbit, color.withAlpha(0.8));
        else if (colorChanged) orbitLayer.setColor(sat.id, color.withAlpha(0.8));
      } else if (rec.inOrbit) {
        orbitLayer.remove(sat.id);
      }
      rec.inGround = wantGround;
      rec.inOrbit = wantOrbit;
      rec.color = sat.color;
      rec.dirty = false;
    }
    for (const [id, rec] of pathsRef.current) {
      if (wanted.has(id)) continue;
      if (rec.inGround) groundLayer.remove(id);
      if (rec.inOrbit) orbitLayer.remove(id);
      pathsRef.current.delete(id);
    }
    syncHighlight();
    requestSceneRender();
  };

  // Batches arriving from the worker are applied at most every TRACK_APPLY_MS: each
  // application makes the PolylineCollections rebuild their buffers on the next render,
  // and a big bulk toggle streams in many small batches.
  const pendingTracksRef = useRef<TrackResult[]>([]);
  const trackApplyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTrackApplyRef = useRef(0);

  const onTracks = (results: TrackResult[]) => {
    pendingTracksRef.current.push(...results);
    if (trackApplyTimerRef.current !== null) return;
    const wait = Math.max(0, lastTrackApplyRef.current + TRACK_APPLY_MS - performance.now());
    trackApplyTimerRef.current = setTimeout(applyPendingTracks, wait);
  };

  const applyPendingTracks = () => {
    trackApplyTimerRef.current = null;
    lastTrackApplyRef.current = performance.now();
    const results = pendingTracksRef.current;
    pendingTracksRef.current = [];
    for (const r of results) {
      const rec = pathsRef.current.get(r.id);
      const ground = unpackPositions(r.ground);
      const orbit = unpackPositions(r.orbit);
      if (rec) {
        rec.ground = ground;
        rec.orbit = orbit;
        rec.dirty = true;
      } else {
        pathsRef.current.set(r.id, { ground, orbit, dirty: true, inGround: false, inOrbit: false, color: '' });
      }
    }
    syncPaths();
  };

  useImperativeHandle(ref, () => ({
    updateFrame(frame) {
      onFrame(frame);
    },
    updateTracks(results) {
      onTracks(results);
    },
  }), []);

  // ─── Initialize Cesium viewer ───────────────────────────────────────────────
  useEffect(() => {
    setIsLoading(true);
    setError(null);

    if (!containerRef.current) {
      console.error('SatelliteMap: container ref not available');
      setError('Container not available');
      setIsLoading(false);
      return;
    }

    try {
      // Disable ion-dependent defaults; this app uses public OSM tiles only.
      Cesium.Ion.defaultAccessToken = '';
      const osm = new Cesium.OpenStreetMapImageryProvider({
        url: 'https://tile.openstreetmap.org/',
      });

      const viewer = new Cesium.Viewer(containerRef.current, {
        animation: false,
        baseLayerPicker: false,
        geocoder: false,
        homeButton: false,
        navigationHelpButton: false,
        fullscreenButton: false,
        infoBox: false,
        timeline: false,
        selectionIndicator: true,
        scene3DOnly: false,
        baseLayer: new Cesium.ImageryLayer(osm),
        // Render only on request; see scheduleNextRender. Cesium still renders on its
        // own for camera movement and tile loads.
        requestRenderMode: true,
        maximumRenderTimeChange: Infinity,
      } as any);

      viewer.imageryLayers.addImageryProvider(
        new Cesium.UrlTemplateImageryProvider({
          url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        })
      );

      // Configure lighting
      viewer.scene.globe.enableLighting = true;
      viewer.scene.globe.showGroundAtmosphere = true;

      // Create a custom data source for satellites
      const dataSource = new Cesium.CustomDataSource('satellites');
      viewer.dataSources.add(dataSource);
      // Circles go below the points so markers draw on top of their footprints.
      const circleCollection = viewer.scene.primitives.add(new Cesium.PrimitiveCollection());
      const groundCollection = viewer.scene.primitives.add(new Cesium.PrimitiveCollection());
      const orbitCollection = viewer.scene.primitives.add(new Cesium.PrimitiveCollection());
      const highlightCollection = viewer.scene.primitives.add(new Cesium.PolylineCollection());
      const pointCollection = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());

      viewerRef.current = viewer;
      dataSourceRef.current = dataSource;
      pointCollectionRef.current = pointCollection;
      circleCollectionRef.current = circleCollection;
      groundLayerRef.current = new PathLayer(groundCollection, 2);
      orbitLayerRef.current = new PathLayer(orbitCollection, 1.5);
      highlightCollectionRef.current = highlightCollection;
      syncPaths(); // paths kept from a previous viewer (StrictMode remount)

      // ─── Handle entity clicks ───────────────────────────────────────────────────
      const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        const picked = viewer.scene.pick(click.position);
        const pickedId = Cesium.defined(picked)
          ? (picked as { id?: unknown; primitive?: { id?: unknown } }).id ??
            (picked as { primitive?: { id?: unknown } }).primitive?.id
          : null;
        if (pickedId && typeof pickedId === 'object' && 'satId' in pickedId) {
          onSelectRef.current?.((pickedId as { satId: string }).satId);
        }
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

      const removePreUpdate = viewer.scene.preUpdate.addEventListener(onPreUpdate);
      const removePostRender = viewer.scene.postRender.addEventListener(scheduleNextRender);

      setIsLoading(false);

      // Cleanup
      return () => {
        removePreUpdate();
        removePostRender();
        if (renderTimerRef.current !== null) {
          clearTimeout(renderTimerRef.current);
          renderTimerRef.current = null;
        }
        if (trackApplyTimerRef.current !== null) {
          clearTimeout(trackApplyTimerRef.current);
          trackApplyTimerRef.current = null;
          applyPendingTracks(); // keep the data; there are no collections to draw into
        }
        handler.destroy();
        viewer.destroy();
        viewerRef.current = null;
        dataSourceRef.current = null;
        pointCollectionRef.current = null;
        circleCollectionRef.current = null;
        groundLayerRef.current = null;
        orbitLayerRef.current = null;
        highlightCollectionRef.current = null;
        // These all belong to the destroyed viewer; a re-init (e.g. StrictMode
        // remount) must start empty or updates would go to dead objects.
        satPointsRef.current.clear();
        slotRecordsDirtyRef.current = true;
        circleEntitiesRef.current.clear();
        observerEntityRef.current = null;
        // A flight on the old camera never completes; fly in again on the new viewer.
        if (focusRef.current) focusRef.current = { id: focusRef.current.id, phase: 'pending', last: null };
        // Keep path data (it comes from the worker) but drop the dead polylines.
        for (const rec of pathsRef.current.values()) {
          rec.inGround = rec.inOrbit = false;
          rec.color = '';
        }
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Failed to initialize Cesium viewer:', err);
      setError(`Cesium failed: ${msg}`);
      setIsLoading(false);
    }
  }, []);

  // ─── Update observer marker ────────────────────────────────────────────────────
  useEffect(() => {
    if (!dataSourceRef.current) return;

    const dataSource = dataSourceRef.current;

    // Remove old observer entity if exists
    if (observerEntityRef.current) {
      dataSource.entities.remove(observerEntityRef.current);
    }

    // Create observer position entity
    const observerEntity = new Cesium.Entity({
      position: Cesium.Cartesian3.fromDegrees(observer.longitude, observer.latitude, observer.altitude * 1000),
      point: {
        pixelSize: 10,
        color: Cesium.Color.fromCssColorString('#f59e0b'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
      },
      label: {
        text: observer.name || 'Observer',
        font: '12px monospace',
        fillColor: Cesium.Color.fromCssColorString('#f59e0b'),
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('rgba(10, 14, 26, 0.8)'),
        pixelOffset: new Cesium.Cartesian2(0, -15),
      },
    });

    dataSource.entities.add(observerEntity);
    observerEntityRef.current = observerEntity;
    requestSceneRender();
  }, [observer]);

  // ─── Update satellite entities ──────────────────────────────────────────────────
  useEffect(() => {
    satellitesRef.current = satellites;
    selectedIdRef.current = selectedId;
    applyPointStyles();
    requestSceneRender();
  }, [satellites, selectedId]);

  // ─── Update visibility circles ──────────────────────────────────────────────────
  useEffect(() => {
    satellitesRef.current = satellites;
    applyCircleStyles();
    requestSceneRender();
  }, [satellites]);

  // ─── Update ground tracks / orbit paths ──────────────────────────────────────
  useEffect(() => {
    satellitesRef.current = satellites;
    selectedIdRef.current = selectedId;
    syncPaths();
  }, [satellites, selectedId]);

  // ─── Focus target ───────────────────────────────────────────────────────────────
  // The fly-in starts on the first frame that has a position for the target (before,
  // focusing a satellite that wasn't streaming yet silently did nothing).
  useEffect(() => {
    focusRef.current = focusTargetId ? { id: focusTargetId, phase: 'pending', last: null } : null;
    requestSceneRender();
  }, [focusTargetId]);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        background: '#060912',
      }}
    >
      {isLoading && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          color: '#e2e8f0',
          fontSize: '14px',
          zIndex: 100,
        }}>
          Initializing Cesium viewer...
        </div>
      )}
      {error && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          color: '#ef4444',
          fontSize: '14px',
          zIndex: 100,
          textAlign: 'center',
        }}>
          <div>Error initializing map:</div>
          <div style={{ fontSize: '12px', marginTop: '8px' }}>{error}</div>
        </div>
      )}
    </div>
  );
}

const SatelliteMap = memo(forwardRef(SatelliteMapInner));

export default SatelliteMap;
