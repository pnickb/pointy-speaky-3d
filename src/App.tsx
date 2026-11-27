import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type {
  StoredSatellite,
  SatelliteGroup,
  Observer,
  SatellitePass,
} from './types/satellite';
import SatelliteMap, { type SatelliteMapHandle } from './components/SatelliteMap';
import SatelliteList from './components/SatelliteList';
import SatelliteForm from './components/SatelliteForm';
import ObserverForm from './components/ObserverForm';
import PointingInfo from './components/PointingInfo';
import PassPredictions from './components/PassPredictions';
import SkyPlot from './components/SkyPlot';
import TLEFetchModal from './components/TLEFetchModal';
import HeaderClock from './components/HeaderClock';
import { liveTelemetry, useLiveTelemetry, useLiveTelemetryValue } from './state/liveTelemetry';
import {
  sanitizeGroups,
  sanitizeObserver,
  sanitizeSatellites,
} from './utils/sanitize';
import {
  resolveObserverTimeZone,
} from './utils/timezone';
import {
  readLivePosition,
  type PassesMsg,
  type PositionFrameMsg,
  type ResolvedFrame,
  type TracksMsg,
} from './workers/positionFrame';
import { orbitKey, satelliteOrbitSignature, toOrbitalRecord } from './utils/orbitalRecord';
import { loadCatalog, writeCatalogChanges } from './state/catalogStore';

// ─── Persistence keys ─────────────────────────────────────────────────────────
/** Legacy catalog key: migrated to IndexedDB, still used if IndexedDB is unavailable. */
const LS_SATELLITES = 'ps_satellites';
/** Quiet period before catalog changes are written. */
const PERSIST_DEBOUNCE_MS = 750;
const LS_OBSERVER = 'ps_observer';
const LS_SELECTED = 'ps_selected';
const LS_GROUPS = 'ps_groups';
const LS_DISPLAY_TOGGLES_MIGRATED = 'ps_display_toggles_migrated_v1';
/**
 * Catalog changes not yet confirmed in IndexedDB, written synchronously when the page
 * is hidden: an IndexedDB transaction started during unload can be aborted, so without
 * this a toggle followed by an immediate reload or close was lost. Applied on next load.
 */
const LS_CATALOG_JOURNAL = 'ps_catalog_journal';
/** Worker frame interval; each frame carries two samples 1 s apart, interpolated per render. */
const POSITION_STREAM_INTERVAL_MS = 500;

/** Reads raw JSON from localStorage; callers must validate the result. */
function loadFromLS(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

function withDisplayDefaults(sat: StoredSatellite): StoredSatellite {
  // Keep the object when nothing changes: identity tells the worker sync and the
  // catalog store which satellites changed.
  if (
    typeof sat.showLocation === 'boolean' &&
    typeof sat.showGroundTrack === 'boolean' &&
    typeof sat.showOrbit === 'boolean' &&
    typeof sat.showVisibilityCircle === 'boolean'
  ) {
    return sat;
  }
  return {
    ...sat,
    showLocation: sat.showLocation === true,
    showGroundTrack: sat.showGroundTrack === true,
    showOrbit: sat.showOrbit === true,
    showVisibilityCircle: sat.showVisibilityCircle === true,
  };
}

function extractNoradFromTle(line1?: string): string | null {
  if (!line1) return null;
  const match = line1.match(/^1\s+(\d{1,5})/);
  if (!match?.[1]) return null;
  const normalized = match[1].replace(/^0+/, '');
  return normalized || '0';
}

function satelliteIdentityKey(sat: StoredSatellite): string {
  if (typeof sat.omm?.NORAD_CAT_ID === 'number' && Number.isFinite(sat.omm.NORAD_CAT_ID)) {
    return `norad:${sat.omm.NORAD_CAT_ID}`;
  }
  const tleNorad = extractNoradFromTle(sat.tle?.line1);
  if (tleNorad) return `norad:${tleNorad}`;
  return `name:${sat.name.trim().toUpperCase()}`;
}

function mergeImportedSatellites(prev: StoredSatellite[], incoming: StoredSatellite[]): StoredSatellite[] {
  const existing = prev.map(withDisplayDefaults);
  const additions: StoredSatellite[] = [];
  const existingLocByKey = new Map<string, { source: 'existing' | 'additions'; index: number }>();

  existing.forEach((sat, index) => {
    existingLocByKey.set(satelliteIdentityKey(sat), { source: 'existing', index });
  });

  for (const rawSat of incoming) {
    const sat = withDisplayDefaults(rawSat);
    const key = satelliteIdentityKey(sat);
    const loc = existingLocByKey.get(key);

    if (!loc) {
      additions.push(sat);
      existingLocByKey.set(key, { source: 'additions', index: additions.length - 1 });
      continue;
    }

    const current = loc.source === 'existing' ? existing[loc.index] : additions[loc.index];
    if (satelliteOrbitSignature(current) === satelliteOrbitSignature(sat)) {
      continue;
    }

    if (loc.source === 'existing') {
      existing[loc.index] = {
        ...current,
        ...sat,
        id: current.id,
        color: current.color,
        notes: current.notes,
        showLocation: current.showLocation,
        showGroundTrack: current.showGroundTrack,
        showOrbit: current.showOrbit,
        showVisibilityCircle: current.showVisibilityCircle,
        createdAt: current.createdAt,
      };
    } else {
      additions[loc.index] = sat;
    }
  }

  return [...additions, ...existing];
}

// ─── Catalog diffing / journal ────────────────────────────────────────────────

type CatalogSnapshot = { byId: Map<string, StoredSatellite>; order: string[] };
type CatalogJournal = { puts: StoredSatellite[]; deletes: string[]; order: string[] | null; reset?: boolean };

/** Changes from `prev` to `list` by object identity (O(N) pointer compares). */
function diffCatalog(prev: CatalogSnapshot | null, list: StoredSatellite[]) {
  const byId = new Map<string, StoredSatellite>();
  const order = new Array<string>(list.length);
  const puts: StoredSatellite[] = [];
  let orderChanged = !prev || prev.order.length !== list.length;
  list.forEach((sat, i) => {
    byId.set(sat.id, sat);
    order[i] = sat.id;
    if (!orderChanged && prev!.order[i] !== sat.id) orderChanged = true;
    if (prev?.byId.get(sat.id) !== sat) puts.push(sat);
  });
  const deletes: string[] = [];
  if (prev) for (const id of prev.byId.keys()) if (!byId.has(id)) deletes.push(id);
  return { snapshot: { byId, order }, puts, deletes, orderChanged };
}

function readJournal(): CatalogJournal | null {
  const raw = loadFromLS(LS_CATALOG_JOURNAL);
  if (!raw || typeof raw !== 'object') return null;
  const j = raw as Partial<CatalogJournal>;
  if (!Array.isArray(j.puts) || !Array.isArray(j.deletes)) return null;
  return {
    puts: sanitizeSatellites(j.puts).satellites,
    deletes: j.deletes.filter((id): id is string => typeof id === 'string'),
    order: Array.isArray(j.order) ? j.order.filter((id): id is string => typeof id === 'string') : null,
    reset: j.reset === true,
  };
}

function applyJournal(list: StoredSatellite[], journal: CatalogJournal): StoredSatellite[] {
  const byId = new Map(journal.reset ? [] : list.map((sat) => [sat.id, sat]));
  for (const id of journal.deletes) byId.delete(id);
  for (const sat of journal.puts) byId.set(sat.id, sat);
  const order = journal.order ?? list.map((sat) => sat.id);
  const out: StoredSatellite[] = [];
  for (const id of order) {
    const sat = byId.get(id);
    if (sat) {
      out.push(sat);
      byId.delete(id);
    }
  }
  return [...byId.values(), ...out]; // anything not in the order is new: newest first
}

type RightTab = 'pointing' | 'passes' | 'skyplot';
type LeftTab = 'satellites' | 'add' | 'observer';

/** Pass prediction window and size. */
const PASS_WINDOW_HOURS = 24;
const MAX_PASSES = 10;
/** Re-predict at least this often even if no pass has ended (window keeps moving). */
const PASS_REFRESH_MAX_MS = 60 * 60 * 1000;
/** Pause after the last observer edit before passes are re-predicted. */
const OBSERVER_PASS_DEBOUNCE_MS = 300;

/** Header badge with the selected satellite's elevation; re-renders only when the 0.1° value changes. */
function SelectedElevationBadge() {
  const elevation = useLiveTelemetryValue((t) =>
    t.lookAngles ? Math.round(t.lookAngles.elevation * 10) / 10 : null
  );
  if (elevation === null) return null;
  return (
    <span
      className={`badge ml-1 ${
        elevation > 0 ? 'bg-green-900/40 text-green-400' : 'bg-slate-800 text-slate-500'
      }`}
    >
      {elevation > 0 ? `↑ ${elevation.toFixed(1)}°` : `↓ ${elevation.toFixed(1)}°`}
    </span>
  );
}

type PointingPanelProps = Omit<
  React.ComponentProps<typeof PointingInfo>,
  'lookAngles' | 'position' | 'isVisible'
>;

/** PointingInfo fed from the live telemetry store instead of App state. */
function LivePointingInfo(props: PointingPanelProps) {
  const t = useLiveTelemetry();
  const own = t.satelliteId !== null && t.satelliteId === props.selectedSat?.id;
  return (
    <PointingInfo
      {...props}
      lookAngles={own ? t.lookAngles : null}
      position={own ? t.position : null}
      isVisible={own && t.isVisible}
    />
  );
}

type SkyPlotPanelProps = Omit<React.ComponentProps<typeof SkyPlot>, 'currentAzimuth' | 'currentElevation'> & {
  satId: string;
};

/** SkyPlot whose live marker comes from the telemetry store (redraws at ~2 Hz). */
function LiveSkyPlot({ satId, ...props }: SkyPlotPanelProps) {
  const t = useLiveTelemetry();
  const own = t.satelliteId !== null && t.satelliteId === satId;
  return (
    <SkyPlot
      {...props}
      currentAzimuth={own ? t.lookAngles?.azimuth : undefined}
      currentElevation={own ? t.lookAngles?.elevation : undefined}
    />
  );
}

export default function App() {
  // State
  // Loaded asynchronously from IndexedDB (see the catalog load effect).
  const [satellites, setSatellites] = useState<StoredSatellite[]>([]);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const raw = loadFromLS(LS_SELECTED);
    return typeof raw === 'string' ? raw : null;
  });
  const [groups, setGroups] = useState<SatelliteGroup[]>(() =>
    sanitizeGroups(loadFromLS(LS_GROUPS))
  );
  const [observer, setObserver] = useState<Observer>(() =>
    sanitizeObserver(loadFromLS(LS_OBSERVER))
  );

  const [leftTab, setLeftTab] = useState<LeftTab>('satellites');
  const [rightTab, setRightTab] = useState<RightTab>('pointing');
  const [showFetchModal, setShowFetchModal] = useState(false);
  const showFetchModalRef = useRef(false);
  showFetchModalRef.current = showFetchModal;

  const [passes, setPasses] = useState<SatellitePass[]>([]);
  const [passesLoading, setPassesLoading] = useState(false);
  /** Bumped to re-predict passes (refresh button, or the first listed pass ended). */
  const [passesEpoch, setPassesEpoch] = useState(0);
  const [focusTargetId, setFocusTargetId] = useState<string | null>(null);

  const latestFrameRef = useRef<ResolvedFrame | null>(null);
  const activeVersionRef = useRef(0);
  const activeIdsByVersionRef = useRef(new Map<number, { ids: string[]; slotOf: Map<string, number> }>());
  const mapRef = useRef<SatelliteMapHandle | null>(null);
  const selectedIdRef = useRef<string | null>(selectedId);
  // Identity key of a just-added satellite to select once the merge has been applied.
  const pendingSelectKeyRef = useRef<string | null>(null);

  const selectedSat = useMemo(
    () => satellites.find((sat) => sat.id === selectedId) ?? null,
    [satellites, selectedId]
  );

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // Keeps its identity while the contents are unchanged (e.g. a track or color toggle),
  // so the worker isn't sent the same list and doesn't recompute a frame for nothing.
  const lastActiveIdsRef = useRef<string[]>([]);
  const activePositionSatelliteIds = useMemo(() => {
    const ids = new Set<string>();
    if (selectedId) ids.add(selectedId);
    if (focusTargetId) ids.add(focusTargetId);
    for (const sat of satellites) {
      if (sat.showLocation === true || sat.showVisibilityCircle === true) {
        ids.add(sat.id);
      }
    }
    const next = [...ids];
    const prev = lastActiveIdsRef.current;
    if (prev.length === next.length && prev.every((id, i) => id === next[i])) return prev;
    lastActiveIdsRef.current = next;
    return next;
  }, [satellites, selectedId, focusTargetId]);

  // ─── Propagation worker references ─────────────────────────────────────────
  const workerRef = useRef<Worker | null>(null);
  const latestPositionFrameSeqRef = useRef(0);
  const passesRequestIdRef = useRef(0);
  /** Last tracked-id list sent to the worker; null after a new worker is created. */
  const trackedSentRef = useRef<string[] | null>(null);

  // ─── Catalog persistence (IndexedDB) ─────────────────────────────────────────
  // Changes are debounced, then diffed against what was last written by object
  // identity: a toggle writes one record, an import writes the new/changed ones plus
  // the order. Writes go through a promise chain so they apply in order. When the page
  // is hidden, anything not yet confirmed is also journaled to localStorage.
  const persistModeRef = useRef<'idb' | 'ls'>('idb');
  /** State sent to the store; null means unknown (the next write replaces everything). */
  const persistedRef = useRef<CatalogSnapshot | null>(null);
  /** State the store has confirmed committing. */
  const committedRef = useRef<CatalogSnapshot | null>(null);
  const latestSatellitesRef = useRef<StoredSatellite[] | null>(null);
  const pendingSatellitesRef = useRef<StoredSatellite[] | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());

  const writeLocalStorage = (list: StoredSatellite[]) => {
    try {
      localStorage.setItem(LS_SATELLITES, JSON.stringify(list));
    } catch {
      // QuotaExceededError: too large for localStorage; kept in memory for this session.
    }
  };

  const flushSatellites = useCallback(() => {
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const pending = pendingSatellitesRef.current;
    if (!pending) return;
    pendingSatellitesRef.current = null;
    if (persistModeRef.current === 'ls') {
      writeLocalStorage(pending);
      return;
    }

    const prev = persistedRef.current;
    const diff = diffCatalog(prev, pending);
    persistedRef.current = diff.snapshot;
    if (prev && diff.puts.length === 0 && diff.deletes.length === 0 && !diff.orderChanged) return;

    const snapshot = diff.snapshot;
    const changes = {
      puts: diff.puts,
      deletes: diff.deletes,
      order: diff.orderChanged ? snapshot.order : null,
      reset: !prev,
    };
    writeChainRef.current = writeChainRef.current
      .then(() => writeCatalogChanges(changes))
      .then((ok) => {
        if (!ok) {
          persistModeRef.current = 'ls';
          writeLocalStorage(pending);
          return;
        }
        committedRef.current = snapshot;
        // Everything sent so far is committed, so the journal is redundant.
        if (persistedRef.current === snapshot) localStorage.removeItem(LS_CATALOG_JOURNAL);
      })
      .catch((err) => {
        console.warn('Saving satellites failed; will retry with a full write.', err);
        persistedRef.current = null;
      });
  }, []);

  /** On hide: queue pending changes, and journal everything not yet committed. */
  const flushOnHide = useCallback(() => {
    flushSatellites();
    const latest = latestSatellitesRef.current;
    if (persistModeRef.current !== 'idb' || !latest) return;
    const diff = diffCatalog(committedRef.current, latest);
    if (committedRef.current && diff.puts.length === 0 && diff.deletes.length === 0 && !diff.orderChanged) {
      localStorage.removeItem(LS_CATALOG_JOURNAL);
      return;
    }
    const journal: CatalogJournal = committedRef.current
      ? { puts: diff.puts, deletes: diff.deletes, order: diff.orderChanged ? diff.snapshot.order : null }
      : { puts: latest, deletes: [], order: diff.snapshot.order, reset: true };
    try {
      localStorage.setItem(LS_CATALOG_JOURNAL, JSON.stringify(journal));
    } catch {
      // Too big (e.g. thousands of unsaved changes): rely on the IndexedDB write.
    }
  }, [flushSatellites]);

  // Load the catalog once. Older versions kept it in localStorage: that is migrated
  // into IndexedDB and the localStorage copy removed after the write succeeds.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadCatalog();
      if (cancelled) return;
      let list: StoredSatellite[];
      let migrate = false;
      if (stored === null) {
        persistModeRef.current = 'ls';
        list = sanitizeSatellites(loadFromLS(LS_SATELLITES)).satellites;
      } else if (stored.length === 0) {
        list = sanitizeSatellites(loadFromLS(LS_SATELLITES)).satellites;
        migrate = list.length > 0;
      } else {
        list = sanitizeSatellites(stored).satellites;
      }
      // One-time migration: saved satellites start with every display layer off.
      let togglesReset = false;
      if (localStorage.getItem(LS_DISPLAY_TOGGLES_MIGRATED) !== '1') {
        list = list.map((sat) => ({
          ...sat,
          showLocation: false,
          showGroundTrack: false,
          showOrbit: false,
          showVisibilityCircle: false,
        }));
        localStorage.setItem(LS_DISPLAY_TOGGLES_MIGRATED, '1');
        togglesReset = true;
      }

      const order = list.map((sat) => sat.id);
      if (persistModeRef.current === 'idb') {
        persistedRef.current = { byId: new Map(list.map((sat) => [sat.id, sat])), order };
        committedRef.current = migrate || togglesReset ? null : persistedRef.current;
        // Changes journaled at the last page hide that may not have reached the store.
        // They're applied on top; the normal diff then writes them, and the journal is
        // removed once that commits.
        const journal = readJournal();
        if (journal && !migrate && !togglesReset) list = applyJournal(list, journal);
        else localStorage.removeItem(LS_CATALOG_JOURNAL);
        if (migrate || togglesReset) {
          writeChainRef.current = writeChainRef.current
            .then(() => writeCatalogChanges({ puts: list, deletes: [], order, reset: true }))
            .then((ok) => {
              if (ok && migrate) localStorage.removeItem(LS_SATELLITES);
            })
            .catch((err) => {
              console.warn('Migrating satellites to IndexedDB failed.', err);
              persistedRef.current = null;
            });
        }
      }
      // Anything added before the load finished is merged in rather than lost.
      setSatellites((prev) => (prev.length > 0 ? mergeImportedSatellites(list, prev) : list));
      setCatalogLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!catalogLoaded) return;
    latestSatellitesRef.current = satellites;
    pendingSatellitesRef.current = satellites;
    if (persistTimerRef.current !== null) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(flushSatellites, PERSIST_DEBOUNCE_MS);
  }, [satellites, catalogLoaded, flushSatellites]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushOnHide();
    };
    window.addEventListener('pagehide', flushOnHide);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', flushOnHide);
      document.removeEventListener('visibilitychange', onHide);
      flushSatellites();
    };
  }, [flushSatellites, flushOnHide]);

  useEffect(() => {
    localStorage.setItem(LS_OBSERVER, JSON.stringify(observer));
  }, [observer]);

  useEffect(() => {
    localStorage.setItem(LS_GROUPS, JSON.stringify(groups));
  }, [groups]);

  useEffect(() => {
    if (selectedId) localStorage.setItem(LS_SELECTED, JSON.stringify(selectedId));
    else localStorage.removeItem(LS_SELECTED);
  }, [selectedId]);

  // ─── Propagation worker: initialize once ────────────────────────────────────
  useEffect(() => {
    const worker = new Worker(
      new URL('./workers/propagation.worker.ts', import.meta.url),
      { type: 'module' }
    );
    worker.onmessage = (e: MessageEvent<PositionFrameMsg | TracksMsg | PassesMsg>) => {
      const msg = e.data;
      if (msg.type === 'POSITION_FRAME') {
        const frameMsg = msg;
        if (frameMsg.sequence <= latestPositionFrameSeqRef.current) return;
        latestPositionFrameSeqRef.current = frameMsg.sequence;

        const active = activeIdsByVersionRef.current.get(frameMsg.activeVersion);
        if (!active) return; // computed for an id list we no longer know about
        // Older id lists can't be referenced by any later frame.
        for (const v of activeIdsByVersionRef.current.keys()) {
          if (v < frameMsg.activeVersion) activeIdsByVersionRef.current.delete(v);
        }
        const frame: ResolvedFrame = {
          ids: active.ids,
          slotOf: active.slotOf,
          t0: frameMsg.t0,
          t1: frameMsg.t1,
          data: frameMsg.data,
        };
        latestFrameRef.current = frame;
        mapRef.current?.updateFrame(frame);
        // No React state here: the store notifies only its subscribers.
        const t = frameMsg.telemetry;
        if (t && t.satelliteId === selectedIdRef.current) liveTelemetry.pushTelemetry(t.satelliteId, t);
        return;
      }

      if (msg.type === 'TRACKS') {
        mapRef.current?.updateTracks(msg.results);
        return;
      }

      if (msg.type === 'PASSES' && msg.requestId === passesRequestIdRef.current) {
        setPasses(msg.passes);
        setPassesLoading(false);
      }
    };
    workerRef.current = worker;
    workerCatalogRef.current = null; // a new worker needs the full catalog
    trackedSentRef.current = null; // ...and the tracked list
    worker.postMessage({
      type: 'START_POSITION_STREAM',
      intervalMs: POSITION_STREAM_INTERVAL_MS,
    });

    return () => {
      worker.postMessage({ type: 'STOP_POSITION_STREAM' });
      worker.terminate();
    };
  }, []);

  // ─── Sync satellite catalog to worker (incrementally) ────────────────────────
  // Display toggles replace one satellite object, so an identity diff finds the
  // changed rows in O(N) pointer compares. Only rows whose *orbit* changed are sent;
  // the worker never hears about color or visibility flags. Before, every toggle
  // structured-cloned the whole catalog (~16 ms at 11k satellites) and made the worker
  // rebuild every active satrec.
  const workerCatalogRef = useRef<Map<string, StoredSatellite> | null>(null);

  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) return;
    const prev = workerCatalogRef.current;
    const next = new Map<string, StoredSatellite>();
    const upserts = [];
    for (const sat of satellites) {
      next.set(sat.id, sat);
      const old = prev?.get(sat.id);
      if (old === sat) continue;
      if (old && orbitKey(old) === orbitKey(sat) && old.name === sat.name) continue;
      upserts.push(toOrbitalRecord(sat));
    }
    const removes: string[] = [];
    if (prev) {
      for (const id of prev.keys()) if (!next.has(id)) removes.push(id);
    }
    workerCatalogRef.current = next;
    if (prev && upserts.length === 0 && removes.length === 0) return;
    worker.postMessage({ type: 'SYNC_CATALOG', reset: prev === null, upserts, removes });
  }, [satellites]);

  // ─── Position stream filters ─────────────────────────────────────────────────
  // The worker continuously produces frames. The main thread only updates which
  // satellites participate in that stream.
  // Each id list gets a version; frames echo it so packed slots map back to ids.
  useEffect(() => {
    const version = ++activeVersionRef.current;
    const ids = activePositionSatelliteIds;
    activeIdsByVersionRef.current.set(version, {
      ids,
      slotOf: new Map(ids.map((id, slot) => [id, slot])),
    });
    workerRef.current?.postMessage({ type: 'SET_ACTIVE_SATELLITES', version, satelliteIds: ids });
  }, [activePositionSatelliteIds]);

  // ─── Selected satellite telemetry (off the main thread, outside React state) ──
  const selectedSatId = selectedSat?.id ?? null;

  useEffect(() => {
    liveTelemetry.select(
      selectedSatId,
      selectedSatId && latestFrameRef.current ? readLivePosition(latestFrameRef.current, selectedSatId) : null
    );
  }, [selectedSatId]);

  // The worker attaches pointing telemetry for this satellite/observer to every frame.
  useEffect(() => {
    workerRef.current?.postMessage({ type: 'SET_SELECTION', satelliteId: selectedSatId, observer });
  }, [selectedSatId, observer]);

  // ─── Ground tracks / orbit paths (computed and refreshed in the worker) ──────
  useEffect(() => {
    const ids: string[] = [];
    for (const sat of satellites) {
      if (sat.showGroundTrack === true || sat.showOrbit === true) ids.push(sat.id);
    }
    const prev = trackedSentRef.current;
    if (prev && prev.length === ids.length && prev.every((id, i) => id === ids[i])) return;
    trackedSentRef.current = ids;
    workerRef.current?.postMessage({ type: 'SET_TRACKED', satelliteIds: ids });
  }, [satellites]);

  // ─── Pass predictions (in the worker) ────────────────────────────────────────
  // Keyed on the orbit, not the satellite object, so color/display toggles don't
  // re-predict. Re-run once the first listed pass is over so the list never goes stale.
  const selectedOrbitKey = selectedSat ? orbitKey(selectedSat) : null;
  const passesSatRef = useRef<string | null>(null);
  // Typing in the observer form changes the observer on every keystroke; wait for a
  // pause before re-predicting a day of passes (the worker would queue each one).
  const [passObserver, setPassObserver] = useState(observer);
  useEffect(() => {
    const timer = setTimeout(() => setPassObserver(observer), OBSERVER_PASS_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [observer]);

  useEffect(() => {
    if (!selectedSatId || !selectedOrbitKey) {
      passesRequestIdRef.current++;
      passesSatRef.current = null;
      setPasses([]);
      setPassesLoading(false);
      return;
    }
    if (passesSatRef.current !== selectedSatId) {
      passesSatRef.current = selectedSatId;
      setPasses([]); // don't show the previous satellite's passes while waiting
    }
    const requestId = ++passesRequestIdRef.current;
    setPassesLoading(true);
    workerRef.current?.postMessage({
      type: 'REQUEST_PASSES',
      requestId,
      satelliteId: selectedSatId,
      observer: passObserver,
      start: Date.now(),
      hours: PASS_WINDOW_HOURS,
      maxPasses: MAX_PASSES,
    });
  }, [selectedSatId, selectedOrbitKey, passObserver, passesEpoch]);

  useEffect(() => {
    if (!selectedSatId || passesLoading) return;
    const firstEnd = passes[0]?.set.time.getTime();
    const delay = firstEnd !== undefined ? firstEnd - Date.now() + 1000 : PASS_REFRESH_MAX_MS;
    const timer = setTimeout(
      () => setPassesEpoch((n) => n + 1),
      Math.max(1000, Math.min(PASS_REFRESH_MAX_MS, delay))
    );
    return () => clearTimeout(timer);
  }, [passes, passesLoading, selectedSatId]);

  const refreshPasses = useCallback(() => setPassesEpoch((n) => n + 1), []);

  // ─── Handlers ───────────────────────────────────────────────────────────────
  const handleAddSatellites = useCallback((newSats: StoredSatellite[]) => {
    // Keep the state updater pure (StrictMode may call it twice); selection of a
    // single added satellite is resolved in the effect below once the merge lands.
    if (newSats.length === 1) {
      pendingSelectKeyRef.current = satelliteIdentityKey(newSats[0]);
      setLeftTab('satellites');
    }
    setSatellites((prev) => mergeImportedSatellites(prev, newSats));
  }, []);

  useEffect(() => {
    const key = pendingSelectKeyRef.current;
    if (!key) return;
    pendingSelectKeyRef.current = null;
    const resolved = satellites.find((sat) => satelliteIdentityKey(sat) === key);
    if (resolved) setSelectedId(resolved.id);
  }, [satellites]);

  const handleAddSatellite = useCallback((sat: StoredSatellite) => {
    handleAddSatellites([sat]);
  }, [handleAddSatellites]);

  // Stable identity (functional updates only) so memoized children don't re-render
  // every time the selection changes.
  const handleDeleteSatellites = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setSatellites((prev) => prev.filter((s) => !idSet.has(s.id)));
    setSelectedId((prev) => (prev && idSet.has(prev) ? null : prev));
    setFocusTargetId((prev) => (prev && idSet.has(prev) ? null : prev));
    // Remove satellites from any groups they belong to; drop empty groups
    setGroups((prev) =>
      prev
        .map((g) => ({ ...g, satelliteIds: g.satelliteIds.filter((sid) => !idSet.has(sid)) }))
        .filter((g) => g.satelliteIds.length > 0)
    );
  }, []);

  const handleDeleteSatellite = useCallback(
    (id: string) => handleDeleteSatellites([id]),
    [handleDeleteSatellites]
  );

  const handleExport = useCallback(() => {
    const blob = new Blob([JSON.stringify(satellites, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `satellites-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [satellites]);

  const handleImport = useCallback((imported: StoredSatellite[]) => {
    setSatellites((prev) => {
      return mergeImportedSatellites(prev, imported);
    });
  }, []);

  const handleToggleLayer = useCallback((
    id: string,
    layer: 'location' | 'groundTrack' | 'orbit' | 'visibilityCircle'
  ) => {
    setSatellites((prev) =>
      prev.map((sat) => {
        if (sat.id !== id) return sat;
        if (layer === 'location') {
          const nextLocation = sat.showLocation !== true;
          // Location gates track, orbit, and circle visibility.
          return {
            ...sat,
            showLocation: nextLocation,
            showGroundTrack: nextLocation ? sat.showGroundTrack === true : false,
            showOrbit: nextLocation ? sat.showOrbit === true : false,
            showVisibilityCircle: nextLocation ? sat.showVisibilityCircle === true : false,
          };
        }
        if (layer === 'groundTrack') {
          const nextTrack = sat.showGroundTrack !== true;
          return {
            ...sat,
            showGroundTrack: nextTrack,
            // If turning track on while location is off, force location on.
            showLocation: nextTrack ? true : sat.showLocation === true,
          };
        }
        if (layer === 'orbit') {
          const nextOrbit = sat.showOrbit !== true;
          return {
            ...sat,
            showOrbit: nextOrbit,
            // If turning orbit on while location is off, force location on.
            showLocation: nextOrbit ? true : sat.showLocation === true,
          };
        }
        const nextCircle = sat.showVisibilityCircle !== true;
        return {
          ...sat,
          showVisibilityCircle: nextCircle,
          // If turning circle on while location is off, force location on.
          showLocation: nextCircle ? true : sat.showLocation === true,
        };
      })
    );
  }, []);

  const handleChangeSatelliteColor = useCallback((id: string, color: string) => {
    setSatellites((prev) => prev.map((sat) => (sat.id === id ? { ...sat, color } : sat)));
  }, []);

  // Selecting is idempotent: a toggle here meant a double-click (or a second click on
  // the globe) silently deselected and the pointing panel went blank. Esc deselects.
  const handleSelectSatellite = useCallback((id: string) => {
    setSelectedId(id);
    setRightTab('pointing');
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (showFetchModalRef.current) return; // Esc there closes the dialog instead
      setSelectedId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleToggleFocus = useCallback((id: string) => {
    setFocusTargetId((prev) => (prev === id ? null : id));
  }, []);

  // ─── Group handlers ──────────────────────────────────────────────────────────
  const handleCreateGroup = useCallback((name: string, satelliteIds: string[]) => {
    const group: SatelliteGroup = {
      id: crypto.randomUUID(),
      name,
      satelliteIds,
      collapsed: false,
    };
    setGroups((prev) => [...prev, group]);
  }, []);

  const handleDeleteGroup = useCallback((groupId: string) => {
    setGroups((prev) => prev.filter((g) => g.id !== groupId));
  }, []);

  const handleToggleGroupCollapse = useCallback((groupId: string) => {
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, collapsed: !g.collapsed } : g))
    );
  }, []);

  const handleRenameGroup = useCallback((groupId: string, name: string) => {
    setGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, name } : g)));
  }, []);

  const handleRemoveSatelliteFromGroup = useCallback((groupId: string, satId: string) => {
    setGroups((prev) =>
      prev
        .map((g) =>
          g.id === groupId ? { ...g, satelliteIds: g.satelliteIds.filter((id) => id !== satId) } : g
        )
        .filter((g) => g.satelliteIds.length > 0)
    );
  }, []);

  // ─── Bulk layer toggle ───────────────────────────────────────────────────────
  const handleBulkToggleLayer = useCallback((
    ids: string[],
    layer: 'location' | 'groundTrack' | 'visibilityCircle',
    value: boolean
  ) => {
    const idSet = new Set(ids);
    setSatellites((prev) =>
      prev.map((sat) => {
        if (!idSet.has(sat.id)) return sat;
        if (layer === 'location') {
          return {
            ...sat,
            showLocation: value,
            showGroundTrack: value ? sat.showGroundTrack === true : false,
            showOrbit: value ? sat.showOrbit === true : false,
            showVisibilityCircle: value ? sat.showVisibilityCircle === true : false,
          };
        }
        if (layer === 'groundTrack') {
          return {
            ...sat,
            showGroundTrack: value,
            showLocation: value ? true : sat.showLocation === true,
          };
        }
        return {
          ...sat,
          showVisibilityCircle: value,
          showLocation: value ? true : sat.showLocation === true,
        };
      })
    );
  }, []);

  const observerTimeZone = useMemo(
    () => resolveObserverTimeZone(observer.latitude, observer.longitude),
    [observer.latitude, observer.longitude]
  );

  return (
    <div className="flex flex-col h-screen bg-space-950 overflow-hidden">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <header
        className="flex items-center gap-3 px-4 py-2 border-b flex-shrink-0"
        style={{ borderColor: 'rgba(34,211,238,0.12)', background: 'rgba(10,14,26,0.95)' }}
      >
        <div className="flex items-center gap-2">
          <span className="text-lg">🛰️</span>
          <span className="font-bold text-cyan-400 glow-cyan tracking-tight text-base">
            Pointy Speaky
          </span>
          <span className="text-slate-500 text-xs hidden sm:block">Satellite Tracker</span>
        </div>
        <div className="flex-1" />
        {/* Celestrak fetch button */}
        <button
          className="btn-secondary text-xs py-1 px-3 hidden sm:block"
          onClick={() => setShowFetchModal(true)}
        >
          ↓ Fetch OMM/TLE
        </button>
        {/* Observer local clock */}
        <HeaderClock timeZone={observerTimeZone} />
        {selectedSat && (
          <div className="flex items-center gap-1.5 ml-2 border-l border-cyan-900/30 pl-3">
            <div
              className="w-2 h-2 rounded-full"
              style={{
                background: selectedSat.color,
                boxShadow: `0 0 6px ${selectedSat.color}`,
              }}
            />
            <span className="text-xs text-slate-300 hidden md:block">{selectedSat.name}</span>
            <SelectedElevationBadge />
          </div>
        )}
      </header>

      {/* ── Main layout ────────────────────────────────────────────────────── */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left panel */}
        <div
          className="flex flex-col w-72 flex-shrink-0 border-r overflow-hidden"
          style={{ borderColor: 'rgba(34,211,238,0.1)', background: 'rgba(10,14,26,0.95)' }}
        >
          {/* Left tab bar */}
          <div className="tab-bar px-3 pt-1">
            {(['satellites', 'add', 'observer'] as LeftTab[]).map((t) => (
              <button
                key={t}
                className={`tab ${leftTab === t ? 'active' : ''}`}
                onClick={() => setLeftTab(t)}
              >
                {t === 'satellites' ? '🛰 List' : t === 'add' ? '+ Add' : '📍 Observer'}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto">
            {leftTab === 'satellites' && (
              <SatelliteList
                catalogLoading={!catalogLoaded}
                satellites={satellites}
                groups={groups}
                selectedId={selectedId}
                onSelect={handleSelectSatellite}
                onDelete={handleDeleteSatellite}
                onDeleteMany={handleDeleteSatellites}
                onChangeColor={handleChangeSatelliteColor}
                onToggleLayer={handleToggleLayer}
                onBulkToggleLayer={handleBulkToggleLayer}
                onCreateGroup={handleCreateGroup}
                onDeleteGroup={handleDeleteGroup}
                onToggleGroupCollapse={handleToggleGroupCollapse}
                onRenameGroup={handleRenameGroup}
                onRemoveSatelliteFromGroup={handleRemoveSatelliteFromGroup}
                onExport={handleExport}
                onImport={handleImport}
              />
            )}
            {leftTab === 'add' && (
              <SatelliteForm onAdd={handleAddSatellite} existing={satellites} />
            )}
            {leftTab === 'observer' && (
              <ObserverForm observer={observer} onChange={setObserver} />
            )}
          </div>
        </div>

        {/* Center — Map */}
        <div className="flex-1 relative overflow-hidden">
          <SatelliteMap
            ref={mapRef}
            satellites={satellites}
            selectedId={selectedId}
            focusTargetId={focusTargetId}
            observer={observer}
            onSelect={handleSelectSatellite}
          />

          {/* Map overlay hints */}
          {catalogLoaded && satellites.length === 0 && (
            <div
              className="absolute bottom-4 left-1/2 -translate-x-1/2 glass-panel rounded-lg px-4 py-2 text-xs text-slate-400"
              style={{ pointerEvents: 'none' }}
            >
              Use "+ Add" to track a satellite or "↓ Fetch OMM/TLE" for live data
            </div>
          )}
          {satellites.length > 0 && !selectedSat && (
            <div
              className="absolute bottom-4 left-1/2 -translate-x-1/2 glass-panel rounded-lg px-4 py-2 text-xs text-slate-400"
              style={{ pointerEvents: 'none' }}
            >
              Click a satellite in the list to select it
            </div>
          )}
        </div>

        {/* Right panel */}
        <div
          className="flex flex-col w-80 flex-shrink-0 border-l overflow-hidden"
          style={{ borderColor: 'rgba(34,211,238,0.1)', background: 'rgba(10,14,26,0.95)' }}
        >
          {/* Right tab bar */}
          <div className="tab-bar px-3 pt-1">
            {(['pointing', 'passes', 'skyplot'] as RightTab[]).map((t) => (
              <button
                key={t}
                className={`tab ${rightTab === t ? 'active' : ''}`}
                onClick={() => setRightTab(t)}
              >
                {t === 'pointing' ? '📡 Pointing' : t === 'passes' ? '📅 Passes' : '🌐 Sky'}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {rightTab === 'pointing' && (
              <LivePointingInfo
                satName={selectedSat?.name ?? ''}
                satColor={selectedSat?.color ?? '#22d3ee'}
                radioFrequency={observer.radioFrequency}
                selectedSat={selectedSat}
                isFocused={selectedSat?.id === focusTargetId}
                onToggleLayer={handleToggleLayer}
                onToggleFocus={handleToggleFocus}
              />
            )}
            {rightTab === 'passes' && (
              <PassPredictions
                passes={passes}
                loading={passesLoading}
                onRefresh={refreshPasses}
                observerTimeZone={observerTimeZone}
              />
            )}
            {rightTab === 'skyplot' && (
              <div className="flex flex-col gap-3">
                <div className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                  Sky Plot — Pass Tracks
                </div>
                {selectedSat ? (
                  <LiveSkyPlot
                    passes={passes}
                    satColor={selectedSat.color}
                    satId={selectedSat.id}
                  />
                ) : (
                  <div className="text-xs text-slate-500 text-center py-6">
                    Select a satellite to see sky plot
                  </div>
                )}
                {selectedSat && (
                  <div className="text-[10px] text-slate-500 text-center">
                    ● Current position &nbsp;|&nbsp; Lines = upcoming passes
                    <br />
                    {passes.length > 0 && `${passes.length} passes in next 24 hours`}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Observer quick-info footer */}
          <div
            className="px-3 py-2 border-t text-[10px] text-slate-500 flex items-center gap-2 flex-shrink-0"
            style={{ borderColor: 'rgba(34,211,238,0.08)' }}
          >
            <span>📍</span>
            <span className="font-mono">
              {observer.latitude.toFixed(3)}°, {observer.longitude.toFixed(3)}°
            </span>
            {observer.name && (
              <span className="text-slate-600 truncate">{observer.name}</span>
            )}
            <span className="ml-auto">{observer.radioFrequency} MHz</span>
          </div>
        </div>
      </div>

      {/* TLE Fetch Modal */}
      {showFetchModal && (
        <TLEFetchModal
          onAdd={handleAddSatellites}
          onClose={() => setShowFetchModal(false)}
          existing={satellites}
        />
      )}
    </div>
  );
}
