/**
 * Propagation Web Worker
 *
 * All orbital math runs here, off the main thread:
 * - a continuous stream of packed two-sample position frames for the map, carrying
 *   pointing telemetry for the selected satellite;
 * - ground tracks / orbit paths for the satellites that show them, refreshed as they age;
 * - pass predictions on request.
 * Position frames are sequence-numbered so the main thread can consume newest-frame-wins.
 */

import {
  ecefToGeodetic,
  eciToEcef,
  geodeticToEcef,
  getLookAngles,
  getSatelliteEci,
  gmstRad,
  inEarthShadow,
  orbitalPeriod,
  sunEci,
} from '../utils/propagator';
import { predictPasses } from '../utils/passPrediction';
import {
  ALT,
  FRAME_STRIDE,
  LAT,
  LON,
  SHADOW,
  VEL,
  X0,
  X1,
  type FrameTelemetry,
  type PassesMsg,
  type PositionFrameMsg,
  type TrackResult,
  type TracksMsg,
} from './positionFrame';
import type { Observer, StoredSatellite } from '../types/satellite';
import { orbitKey, type OrbitalRecord } from '../utils/orbitalRecord';

// ─── Message types ─────────────────────────────────────────────────────────────

/**
 * Incremental catalog update. `reset` replaces the whole catalog (first sync or a
 * new worker); otherwise upserts/removes are applied to what the worker already has.
 * Records carry orbital data only; display state never reaches the worker.
 */
interface SyncCatalogMsg {
  type: 'SYNC_CATALOG';
  reset: boolean;
  upserts: OrbitalRecord[];
  removes: string[];
}

interface StartPositionStreamMsg {
  type: 'START_POSITION_STREAM';
  intervalMs?: number;
}

interface StopPositionStreamMsg {
  type: 'STOP_POSITION_STREAM';
}

interface SetActiveSatellitesMsg {
  type: 'SET_ACTIVE_SATELLITES';
  /** Echoed in frames so the main thread can map slots back to ids. */
  version: number;
  satelliteIds: string[];
}

/** Selected satellite and observer: frames carry pointing telemetry for this pair. */
interface SetSelectionMsg {
  type: 'SET_SELECTION';
  satelliteId: string | null;
  observer: Observer;
}

/** Satellites whose ground track or orbit path is shown. */
interface SetTrackedMsg {
  type: 'SET_TRACKED';
  satelliteIds: string[];
}

interface RequestPassesMsg {
  type: 'REQUEST_PASSES';
  requestId: number;
  satelliteId: string;
  observer: Observer;
  start: number;
  hours: number;
  maxPasses: number;
}

type InMsg =
  | SyncCatalogMsg
  | StartPositionStreamMsg
  | StopPositionStreamMsg
  | SetActiveSatellitesMsg
  | SetSelectionMsg
  | SetTrackedMsg
  | RequestPassesMsg;

// ─── Worker state ──────────────────────────────────────────────────────────────

// propagator's satrec cache is keyed by object identity, so a record is only replaced
// when its orbit actually changed; that keeps its satrec warm across renames etc.
let catalogById = new Map<string, StoredSatellite>();
let activeSatelliteIds: string[] = [];
let activeVersion = 0;
let selectedId: string | null = null;
let observer: Observer | null = null;
let isStreaming = false;
/** How often a new two-sample frame is produced. */
let streamIntervalMs = 500;
/** Distance between the two samples in a frame; must exceed the interval plus latency. */
const SAMPLE_SPAN_MS = 1000;
let streamTimer: number | null = null;
let frameSequence = 0;

// Cast self so TypeScript is happy with the worker-scope postMessage signature.
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<InMsg>) => void) | null;
  postMessage: (msg: PositionFrameMsg | TracksMsg | PassesMsg, transfer?: Transferable[]) => void;
};

// ─── Position frames ───────────────────────────────────────────────────────────

function computeTelemetry(date: Date, sun: [number, number, number]): FrameTelemetry | null {
  if (!selectedId || !observer) return null;
  const sat = catalogById.get(selectedId);
  const empty: FrameTelemetry = { satelliteId: selectedId, position: null, lookAngles: null, isVisible: false };
  if (!sat) return empty;
  const eci = getSatelliteEci(sat, date);
  if (!eci) return empty;
  const geo = ecefToGeodetic(eciToEcef(eci.posEci, gmstRad(date)));
  if (!Number.isFinite(geo.lat)) return empty;
  const inShadow = inEarthShadow(eci.posEci, sun);
  const lookAngles = getLookAngles(eci, observer, date);
  const sunLook = getLookAngles({ posEci: sun, velEci: [0, 0, 0] }, observer, date);
  return {
    satelliteId: selectedId,
    position: {
      lat: geo.lat,
      lon: geo.lon,
      alt: geo.alt,
      velocity: Math.hypot(eci.velEci[0], eci.velEci[1], eci.velEci[2]),
      inShadow,
    },
    lookAngles,
    isVisible: !inShadow && sunLook.elevation < -6 && lookAngles.elevation > 0,
  };
}

function computePositionFrame(): void {
  if (!isStreaming) return;

  const t0 = Date.now();
  const t1 = t0 + SAMPLE_SPAN_MS;
  const d0 = new Date(t0);
  const d1 = new Date(t1);
  // Shared per frame rather than per satellite.
  const gmst0 = gmstRad(d0);
  const gmst1 = gmstRad(d1);
  const sun0 = sunEci(d0);

  const ids = activeSatelliteIds;
  const data = new Float64Array(ids.length * FRAME_STRIDE).fill(NaN);

  for (let slot = 0; slot < ids.length; slot++) {
    const sat = catalogById.get(ids[slot]);
    if (!sat) continue;
    const a = getSatelliteEci(sat, d0);
    const b = getSatelliteEci(sat, d1);
    if (!a || !b) continue;
    const e0 = eciToEcef(a.posEci, gmst0);
    const e1 = eciToEcef(b.posEci, gmst1);
    if (!Number.isFinite(e0[0]) || !Number.isFinite(e1[0])) continue;
    const geo = ecefToGeodetic(e0);
    const o = slot * FRAME_STRIDE;
    data[o + X0] = e0[0] * 1000;
    data[o + X0 + 1] = e0[1] * 1000;
    data[o + X0 + 2] = e0[2] * 1000;
    data[o + X1] = e1[0] * 1000;
    data[o + X1 + 1] = e1[1] * 1000;
    data[o + X1 + 2] = e1[2] * 1000;
    data[o + LAT] = geo.lat;
    data[o + LON] = geo.lon;
    data[o + ALT] = geo.alt;
    data[o + VEL] = Math.hypot(a.velEci[0], a.velEci[1], a.velEci[2]);
    data[o + SHADOW] = inEarthShadow(a.posEci, sun0) ? 1 : 0;
  }

  frameSequence += 1;
  const msg: PositionFrameMsg = {
    type: 'POSITION_FRAME',
    sequence: frameSequence,
    activeVersion,
    t0,
    t1,
    data,
    telemetry: computeTelemetry(d0, sun0),
  };
  ctx.postMessage(msg, [data.buffer]); // transfer, don't copy
}

function stopPositionStream(): void {
  isStreaming = false;
  if (streamTimer !== null) {
    clearInterval(streamTimer);
    streamTimer = null;
  }
}

function startPositionStream(intervalMs?: number): void {
  if (typeof intervalMs === 'number' && Number.isFinite(intervalMs)) {
    streamIntervalMs = Math.max(100, Math.min(SAMPLE_SPAN_MS - 200, Math.floor(intervalMs)));
  }

  if (isStreaming && streamTimer !== null) {
    clearInterval(streamTimer);
    streamTimer = null;
  }

  isStreaming = true;
  computePositionFrame();
  streamTimer = setInterval(() => {
    computePositionFrame();
  }, streamIntervalMs) as unknown as number;
}

// ─── Ground tracks / orbit paths ──────────────────────────────────────────────
// Each tracked satellite's path covers one orbit from when it was computed. Paths are
// recomputed when they are TRACK_REFRESH_MS old (so they keep starting at the
// satellite instead of going stale after an orbit) or when the orbit changes. Work is
// time-sliced so position frames keep flowing while many tracks are computed.

const TRACK_REFRESH_MS = 60_000;
const TRACK_CHECK_MS = 5_000;
const TRACK_SLICE_MS = 8;
/** Ground tracks are drawn this high (km) so they are not hidden by the globe surface. */
const GROUND_TRACK_HEIGHT_KM = 10;

let trackedIds = new Set<string>();
/** Catalog object (identity = orbit) and start time each sent track was computed for. */
const trackState = new Map<string, { sat: StoredSatellite; start: number }>();
let trackQueue: string[] = [];
// Results are held until the queue drains and then sent in one message: each message
// makes the map rebuild a batched primitive, so a refresh of many tracks should cost one
// rebuild, not one per time slice.
let trackOutbox: TrackResult[] = [];
let trackOutboxTransfer: Transferable[] = [];
let trackWorkTimer: number | null = null;
let trackCheckTimer: number | null = null;

function computeTrack(id: string, sat: StoredSatellite, startMs: number): TrackResult | null {
  const period = orbitalPeriod(sat);
  if (!Number.isFinite(period) || period <= 0) return null;
  const step = Math.max(15, period / 200); // ~200 points per orbit
  const n = Math.floor(period / step) + 1;
  const ground = new Float64Array(n * 3);
  const orbit = new Float64Array(n * 3);
  // The orbit is the inertial path: every ECI sample is rotated by the *current* Earth
  // angle, so it's a closed ellipse the satellite moves along (it turns with the stars,
  // 0.25°/min relative to the ground; refreshes keep it aligned). The ground track uses
  // each sample's own Earth angle, i.e. where on Earth the satellite will be overhead.
  const gmstStart = gmstRad(new Date(startMs));
  let k = 0;
  for (let i = 0; i < n; i++) {
    const date = new Date(startMs + i * step * 1000);
    const eci = getSatelliteEci(sat, date);
    if (!eci) continue;
    const e = eciToEcef(eci.posEci, gmstRad(date));
    const inertial = eciToEcef(eci.posEci, gmstStart);
    if (!Number.isFinite(e[0]) || !Number.isFinite(inertial[0])) continue;
    const geo = ecefToGeodetic(e);
    const g = geodeticToEcef(geo.lat, geo.lon, GROUND_TRACK_HEIGHT_KM);
    const o = k * 3;
    orbit[o] = inertial[0] * 1000;
    orbit[o + 1] = inertial[1] * 1000;
    orbit[o + 2] = inertial[2] * 1000;
    ground[o] = g[0] * 1000;
    ground[o + 1] = g[1] * 1000;
    ground[o + 2] = g[2] * 1000;
    k++;
  }
  if (k < 2) return null;
  return {
    id,
    start: startMs,
    ground: k === n ? ground : ground.slice(0, k * 3),
    orbit: k === n ? orbit : orbit.slice(0, k * 3),
  };
}

function isTrackDue(id: string, now: number): boolean {
  const sat = catalogById.get(id);
  if (!sat) return false;
  const state = trackState.get(id);
  return !state || state.sat !== sat || now - state.start >= TRACK_REFRESH_MS;
}

function processTracks(): void {
  trackWorkTimer = null;
  const now = Date.now();
  if (trackQueue.length === 0) {
    for (const id of trackedIds) if (isTrackDue(id, now)) trackQueue.push(id);
  }
  const deadline = performance.now() + TRACK_SLICE_MS;
  while (trackQueue.length > 0 && performance.now() < deadline) {
    const id = trackQueue.pop()!;
    if (!trackedIds.has(id) || !isTrackDue(id, now)) continue;
    const sat = catalogById.get(id)!;
    trackState.set(id, { sat, start: now });
    const result = computeTrack(id, sat, now);
    if (!result) continue;
    trackOutbox.push(result);
    trackOutboxTransfer.push(result.ground.buffer, result.orbit.buffer);
  }
  if (trackQueue.length > 0) {
    scheduleTrackWork();
  } else if (trackOutbox.length > 0) {
    ctx.postMessage({ type: 'TRACKS', results: trackOutbox }, trackOutboxTransfer);
    trackOutbox = [];
    trackOutboxTransfer = [];
  }
}

function scheduleTrackWork(): void {
  if (trackWorkTimer === null) trackWorkTimer = setTimeout(processTracks, 0) as unknown as number;
}

function setTracked(ids: string[]): void {
  trackedIds = new Set(ids);
  for (const id of trackState.keys()) if (!trackedIds.has(id)) trackState.delete(id);
  trackQueue = [];
  if (trackedIds.size > 0) {
    scheduleTrackWork();
    if (trackCheckTimer === null) {
      trackCheckTimer = setInterval(scheduleTrackWork, TRACK_CHECK_MS) as unknown as number;
    }
  } else if (trackCheckTimer !== null) {
    clearInterval(trackCheckTimer);
    trackCheckTimer = null;
  }
}

// ─── Message handler ───────────────────────────────────────────────────────────

ctx.onmessage = (e: MessageEvent<InMsg>) => {
  const msg = e.data;

  switch (msg.type) {
    case 'SYNC_CATALOG': {
      const previous = catalogById;
      if (msg.reset) catalogById = new Map();
      for (const id of msg.removes) catalogById.delete(id);
      for (const record of msg.upserts) {
        const old = previous.get(record.id);
        if (old && orbitKey(old) === orbitKey(record)) {
          old.name = record.name; // same orbit: keep the object (and its cached satrec)
          catalogById.set(record.id, old);
        } else {
          catalogById.set(record.id, record as StoredSatellite);
        }
      }
      if (isStreaming) computePositionFrame();
      if (trackedIds.size > 0) {
        trackQueue = []; // rescan: changed orbits make tracks due
        scheduleTrackWork();
      }
      return;
    }

    case 'START_POSITION_STREAM':
      startPositionStream(msg.intervalMs);
      return;

    case 'STOP_POSITION_STREAM':
      stopPositionStream();
      if (trackCheckTimer !== null) clearInterval(trackCheckTimer);
      if (trackWorkTimer !== null) clearTimeout(trackWorkTimer);
      trackCheckTimer = trackWorkTimer = null;
      return;

    case 'SET_ACTIVE_SATELLITES':
      activeSatelliteIds = msg.satelliteIds;
      activeVersion = msg.version;
      if (isStreaming) computePositionFrame();
      return;

    case 'SET_SELECTION':
      selectedId = msg.satelliteId;
      observer = msg.observer;
      if (isStreaming) computePositionFrame();
      return;

    case 'SET_TRACKED':
      setTracked(msg.satelliteIds);
      return;

    case 'REQUEST_PASSES': {
      const sat = catalogById.get(msg.satelliteId);
      const passes = sat ? predictPasses(sat, msg.observer, new Date(msg.start), msg.hours, msg.maxPasses) : [];
      ctx.postMessage({ type: 'PASSES', requestId: msg.requestId, satelliteId: msg.satelliteId, passes });
      return;
    }
  }
};
