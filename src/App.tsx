import React, { useState, useEffect, useCallback, useRef, useMemo, startTransition } from 'react';
import type {
  StoredSatellite,
  SatelliteGroup,
  Observer,
  SatellitePass,
  GroundTrackPoint,
  LookAngles,
} from './types/satellite';
import {
  getSatelliteEci,
  getLookAngles,
  computeGroundTrack,
  inEarthShadow,
  sunEci,
} from './utils/propagator';
import { predictPasses } from './utils/passPrediction';
import SatelliteMap from './components/SatelliteMap';
import SatelliteList from './components/SatelliteList';
import SatelliteForm from './components/SatelliteForm';
import ObserverForm from './components/ObserverForm';
import PointingInfo from './components/PointingInfo';
import PassPredictions from './components/PassPredictions';
import SkyPlot from './components/SkyPlot';
import TLEFetchModal from './components/TLEFetchModal';
import {
  formatTimeInTimeZone,
  formatUtcOffsetLabel,
  resolveObserverTimeZone,
} from './utils/timezone';

// ─── Persistence keys ─────────────────────────────────────────────────────────
const LS_SATELLITES = 'ps_satellites';
const LS_OBSERVER = 'ps_observer';
const LS_SELECTED = 'ps_selected';
const LS_GROUPS = 'ps_groups';
const LS_DISPLAY_TOGGLES_MIGRATED = 'ps_display_toggles_migrated_v1';

const DEFAULT_OBSERVER: Observer = {
  latitude: 37.7749,
  longitude: -122.4194,
  altitude: 30,
  name: 'San Francisco',
  minElevation: 5,
  radioFrequency: 145.825,
};

function loadFromLS<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function withDisplayDefaults(sat: StoredSatellite): StoredSatellite {
  return {
    ...sat,
    showLocation: sat.showLocation === true,
    showGroundTrack: sat.showGroundTrack === true,
    showVisibilityCircle: sat.showVisibilityCircle === true,
  };
}

type RightTab = 'pointing' | 'passes' | 'skyplot';
type LeftTab = 'satellites' | 'add' | 'observer';

export default function App() {
  // State
  const [satellites, setSatellites] = useState<StoredSatellite[]>(() =>
    loadFromLS<StoredSatellite[]>(LS_SATELLITES, []).map(withDisplayDefaults)
  );
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    loadFromLS<string | null>(LS_SELECTED, null)
  );
  const [groups, setGroups] = useState<SatelliteGroup[]>(() =>
    loadFromLS<SatelliteGroup[]>(LS_GROUPS, [])
  );
  const [observer, setObserver] = useState<Observer>(() =>
    loadFromLS<Observer>(LS_OBSERVER, DEFAULT_OBSERVER)
  );

  const [leftTab, setLeftTab] = useState<LeftTab>('satellites');
  const [rightTab, setRightTab] = useState<RightTab>('pointing');
  const [showFetchModal, setShowFetchModal] = useState(false);

  const [groundTracks, setGroundTracks] = useState<Record<string, GroundTrackPoint[]>>({});
  const [currentPositions, setCurrentPositions] = useState<
    Record<string, { lat: number; lon: number; alt: number; velocity: number; inShadow: boolean }>
  >({});
  const [currentLookAngles, setCurrentLookAngles] = useState<LookAngles | null>(null);
  const [passes, setPasses] = useState<SatellitePass[]>([]);
  const [passesLoading, setPassesLoading] = useState(false);
  const [now, setNow] = useState(new Date());
  const [focusTargetId, setFocusTargetId] = useState<string | null>(null);

  // Track which satellites have had their tracks computed
  const tracksComputedRef = useRef<Set<string>>(new Set());

  const selectedSat = useMemo(
    () => satellites.find((sat) => sat.id === selectedId) ?? null,
    [satellites, selectedId]
  );

  const activePositionSatelliteIds = useMemo(() => {
    const ids = new Set<string>();
    if (selectedId) ids.add(selectedId);
    if (focusTargetId) ids.add(focusTargetId);
    for (const sat of satellites) {
      if (sat.showLocation === true || sat.showVisibilityCircle === true) {
        ids.add(sat.id);
      }
    }
    return [...ids];
  }, [satellites, selectedId, focusTargetId]);

  // ─── Propagation worker references ─────────────────────────────────────────
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const pendingRequestRef = useRef<number | null>(null);

  // ─── Persist to localStorage ────────────────────────────────────────────────
  useEffect(() => {
    try {
      localStorage.setItem(LS_SATELLITES, JSON.stringify(satellites));
    } catch {
      // QuotaExceededError — list is too large to persist (e.g. dev load of
      // Starlink group). Data remains in memory for this session only.
    }
  }, [satellites]);

  // One-time migration: set all currently saved satellites to display-off defaults.
  useEffect(() => {
    if (localStorage.getItem(LS_DISPLAY_TOGGLES_MIGRATED) === '1') return;
    setSatellites((prev) =>
      prev.map((sat) => ({
        ...sat,
        showLocation: false,
        showGroundTrack: false,
        showVisibilityCircle: false,
      }))
    );
    localStorage.setItem(LS_DISPLAY_TOGGLES_MIGRATED, '1');
  }, []);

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

  // ─── Real-time tick ─────────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // ─── Compute ground tracks only when the layer is actually enabled ─────────
  useEffect(() => {
    satellites.forEach((sat) => {
      if (sat.showGroundTrack !== true || tracksComputedRef.current.has(sat.id)) return;
      tracksComputedRef.current.add(sat.id);
      setTimeout(() => {
        const track = computeGroundTrack(sat, new Date(), 1);
        setGroundTracks((prev) => ({ ...prev, [sat.id]: track }));
      }, 0);
    });
    // Cleanup removed satellites
    const ids = new Set(satellites.map((s) => s.id));
    tracksComputedRef.current.forEach((id) => {
      if (!ids.has(id)) tracksComputedRef.current.delete(id);
    });
  }, [satellites]);

  // ─── Propagation worker: initialize once ────────────────────────────────────
  useEffect(() => {
    const worker = new Worker(
      new URL('./workers/propagation.worker.ts', import.meta.url),
      { type: 'module' }
    );
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as {
        type: string;
        requestId: number;
        results: Array<{ id: string; lat: number; lon: number; alt: number; velocity: number; inShadow: boolean }>;
      };
      if (msg.type === 'POSITIONS' && msg.requestId === pendingRequestRef.current) {
        pendingRequestRef.current = null;
        const map: Record<string, { lat: number; lon: number; alt: number; velocity: number; inShadow: boolean }> = {};
        for (const r of msg.results) map[r.id] = r;
        startTransition(() => setCurrentPositions(map));
      }
    };
    workerRef.current = worker;
    return () => worker.terminate();
  }, []);

  // ─── Sync satellite catalog to worker whenever it changes ────────────────────
  useEffect(() => {
    workerRef.current?.postMessage({ type: 'LOAD_CATALOG', satellites });
  }, [satellites]);

  // ─── Adaptive position ticker: rate scales with catalog size ─────────────────
  // 1 s for ≤100 sats, 2 s for ≤1 000, 5 s for >1 000.
  useEffect(() => {
    if (activePositionSatelliteIds.length === 0) {
      setCurrentPositions((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      pendingRequestRef.current = null;
      return;
    }

    const activeCount = activePositionSatelliteIds.length;
    const rate = activeCount > 1000 ? 5000 : activeCount > 100 ? 2000 : 1000;
    const computePositions = () => {
      const id = ++requestIdRef.current;
      pendingRequestRef.current = id;
      workerRef.current?.postMessage({
        type: 'COMPUTE_POSITIONS',
        time: Date.now(),
        requestId: id,
        satelliteIds: activePositionSatelliteIds,
      });
    };
    computePositions();
    const timer = setInterval(computePositions, rate);
    return () => clearInterval(timer);
  }, [activePositionSatelliteIds]);

  // ─── Update look angles for selected satellite ───────────────────────────────
  useEffect(() => {
    if (!selectedId) {
      setCurrentLookAngles(null);
      return;
    }
    if (!selectedSat) {
      setCurrentLookAngles(null);
      return;
    }
    const eci = getSatelliteEci(selectedSat, now);
    if (!eci) {
      setCurrentLookAngles(null);
      return;
    }
    const look = getLookAngles(eci, observer, now);
    setCurrentLookAngles(look);
  }, [now, selectedId, selectedSat, observer]);

  // ─── Predict passes when selected satellite or observer changes ──────────────
  const computePasses = useCallback(() => {
    if (!selectedId) {
      setPasses([]);
      return;
    }
    if (!selectedSat) {
      setPasses([]);
      return;
    }
    setPassesLoading(true);
    setTimeout(() => {
      const result = predictPasses(selectedSat, observer, new Date(), 24, 10);
      setPasses(result);
      setPassesLoading(false);
    }, 50);
  }, [selectedId, selectedSat, observer]);

  useEffect(() => {
    computePasses();
  }, [computePasses]);

  // ─── Handlers ───────────────────────────────────────────────────────────────
  const handleAddSatellites = useCallback((newSats: StoredSatellite[]) => {
    setSatellites((prev) => {
      const existingIds = new Set(prev.map((s) => s.id));
      const toAdd = newSats
        .map(withDisplayDefaults)
        .filter((s) => !existingIds.has(s.id));
      return [...toAdd, ...prev];
    });
    if (newSats.length === 1) {
      setSelectedId(newSats[0].id);
      setLeftTab('satellites');
    }
  }, []);

  const handleAddSatellite = useCallback((sat: StoredSatellite) => {
    handleAddSatellites([sat]);
  }, [handleAddSatellites]);

  const handleDeleteSatellite = useCallback((id: string) => {
    setSatellites((prev) => prev.filter((s) => s.id !== id));
    if (selectedId === id) setSelectedId(null);
    if (focusTargetId === id) setFocusTargetId(null);
    tracksComputedRef.current.delete(id);
    setGroundTracks((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    // Remove satellite from any groups it belongs to; drop empty groups
    setGroups((prev) =>
      prev
        .map((g) => ({ ...g, satelliteIds: g.satelliteIds.filter((sid) => sid !== id) }))
        .filter((g) => g.satelliteIds.length > 0)
    );
  }, [focusTargetId, selectedId]);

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
      const existingIds = new Set(prev.map((s) => s.id));
      const newSats = imported
        .map(withDisplayDefaults)
        .filter((s) => !existingIds.has(s.id));
      return [...newSats, ...prev];
    });
  }, []);

  const handleToggleLayer = useCallback((
    id: string,
    layer: 'location' | 'groundTrack' | 'visibilityCircle'
  ) => {
    setSatellites((prev) =>
      prev.map((sat) => {
        if (sat.id !== id) return sat;
        if (layer === 'location') {
          const nextLocation = sat.showLocation !== true;
          // Location gates track and circle visibility.
          return {
            ...sat,
            showLocation: nextLocation,
            showGroundTrack: nextLocation ? sat.showGroundTrack === true : false,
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

  const handleSelectSatellite = useCallback((id: string) => {
    setSelectedId((prev) => (prev === id ? null : id));
    setRightTab('pointing');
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

  const selPos = selectedId ? currentPositions[selectedId] : null;
  const observerTimeZone = useMemo(
    () => resolveObserverTimeZone(observer.latitude, observer.longitude),
    [observer.latitude, observer.longitude]
  );
  const observerTimeLabel = formatUtcOffsetLabel(now, observerTimeZone);
  const observerTime = formatTimeInTimeZone(now, observerTimeZone);

  // Is the selected satellite currently visually observable?
  const isCurrentlyVisible = (() => {
    if (!selectedId || !selPos || !selectedSat) return false;
    const sun = sunEci(now); // km, ~150 million km from Earth
    const eci = getSatelliteEci(selectedSat, now);
    if (!eci) return false;
    const illuminated = !inEarthShadow(eci.posEci, sun);
    // Pass the actual sun position (>> observer radius) so range vector ≈ sun direction
    const sunLook = getLookAngles(
      { posEci: sun as [number, number, number], velEci: [0, 0, 0] },
      observer,
      now
    );
    return illuminated && sunLook.elevation < -6 && (currentLookAngles?.elevation ?? -90) > 0;
  })();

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
        <div className="flex items-center gap-1.5 ml-2">
          <span className="live-dot" />
          <span className="font-mono text-xs text-slate-300">
            {observerTime} {observerTimeLabel}
          </span>
        </div>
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
            {currentLookAngles && (
              <span
                className={`badge ml-1 ${
                  currentLookAngles.elevation > 0
                    ? 'bg-green-900/40 text-green-400'
                    : 'bg-slate-800 text-slate-500'
                }`}
              >
                {currentLookAngles.elevation > 0
                  ? `↑ ${currentLookAngles.elevation.toFixed(1)}°`
                  : `↓ ${currentLookAngles.elevation.toFixed(1)}°`}
              </span>
            )}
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
                satellites={satellites}
                groups={groups}
                selectedId={selectedId}
                onSelect={handleSelectSatellite}
                onDelete={handleDeleteSatellite}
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
            satellites={satellites}
            selectedId={selectedId}
            focusTargetId={focusTargetId}
            observer={observer}
            groundTracks={groundTracks}
            currentPositions={currentPositions}
            onSelect={handleSelectSatellite}
          />

          {/* Map overlay hints */}
          {satellites.length === 0 && (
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
              <PointingInfo
                satName={selectedSat?.name ?? ''}
                satColor={selectedSat?.color ?? '#22d3ee'}
                lookAngles={currentLookAngles}
                position={selPos ?? null}
                radioFrequency={observer.radioFrequency}
                isVisible={isCurrentlyVisible}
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
                onRefresh={computePasses}
                observerTimeZone={observerTimeZone}
              />
            )}
            {rightTab === 'skyplot' && (
              <div className="flex flex-col gap-3">
                <div className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                  Sky Plot — Pass Tracks
                </div>
                {selectedSat ? (
                  <SkyPlot
                    passes={passes}
                    satColor={selectedSat.color}
                    observer={observer}
                    sat={selectedSat}
                    currentAzimuth={currentLookAngles?.azimuth}
                    currentElevation={currentLookAngles?.elevation}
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
