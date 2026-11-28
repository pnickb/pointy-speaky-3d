import React from 'react';
import type { StoredSatellite, SatelliteGroup } from '../types/satellite';
import { sanitizeSatellites } from '../utils/sanitize';

interface Props {
  satellites: StoredSatellite[];
  /** The saved catalog is still loading (shown instead of the empty state). */
  catalogLoading?: boolean;
  groups: SatelliteGroup[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onDeleteMany: (ids: string[]) => void;
  onChangeColor: (id: string, color: string) => void;
  onToggleLayer: (id: string, layer: 'location' | 'groundTrack' | 'visibilityCircle') => void;
  onBulkToggleLayer: (
    ids: string[],
    layer: 'location' | 'groundTrack' | 'visibilityCircle',
    value: boolean
  ) => void;
  onCreateGroup: (name: string, satelliteIds: string[]) => void;
  onDeleteGroup: (groupId: string) => void;
  onToggleGroupCollapse: (groupId: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onRemoveSatelliteFromGroup: (groupId: string, satId: string) => void;
  onExport: () => void;
  onImport: (satellites: StoredSatellite[]) => void;
}

const SAT_COLORS = [
  '#22d3ee', '#06b6d4', '#0891b2', '#38bdf8', '#0ea5e9', '#0284c7',
  '#34d399', '#10b981', '#059669', '#4ade80', '#22c55e', '#16a34a',
  '#f59e0b', '#f97316', '#ea580c', '#facc15', '#eab308', '#ca8a04',
  '#f87171', '#ef4444', '#dc2626', '#fb7185', '#f43f5e', '#e11d48',
  '#a78bfa', '#8b5cf6', '#7c3aed', '#e879f9', '#d946ef', '#c026d3',
];

function LayerSwitch({
  label,
  enabled,
  onToggle,
}: {
  label: string;
  enabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 cursor-pointer"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={label}
      aria-label={label}
      aria-pressed={enabled}
    >
      <span className="text-[10px] text-slate-400">{label}</span>
      <span
        className={`relative inline-flex h-3.5 w-6 items-center rounded-full transition-colors ${
          enabled ? 'bg-cyan-500/70' : 'bg-slate-700'
        }`}
      >
        <span
          className={`inline-block h-2.5 w-2.5 transform rounded-full bg-white transition-transform ${
            enabled ? 'translate-x-3' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}

const CATEGORY_COLORS: Record<string, string> = {
  tle: 'bg-cyan-500/20 text-cyan-400',
  omm: 'bg-emerald-500/20 text-emerald-400',
  keplerian: 'bg-amber-500/20 text-amber-400',
};

interface ContextMenu {
  x: number;
  y: number;
  type: 'satellite' | 'group';
  id: string;
}

// ─── Virtualized row model ─────────────────────────────────────────────────────
// Groups and ungrouped satellites are flattened into one list of fixed-height rows.
// Only the rows inside the scroll viewport (plus OVERSCAN_PX either side) are mounted,
// so the list costs the same at 50 or 50,000 satellites and every row is reachable.

const SAT_ROW_H = 51;
const GROUP_ROW_H = 30;
const OVERSCAN_PX = 400;

type GroupInfo = {
  group: SatelliteGroup;
  allMembers: StoredSatellite[];
  members: StoredSatellite[];
  expanded: boolean;
};

type Row =
  | { kind: 'group'; key: string; info: GroupInfo }
  | { kind: 'sat'; key: string; sat: StoredSatellite; groupId?: string };

const rowHeight = (row: Row) => (row.kind === 'group' ? GROUP_ROW_H : SAT_ROW_H);

/** Lower-case names cached per satellite object (objects are replaced on every edit). */
const lowerNameCache = new WeakMap<StoredSatellite, string>();
function lowerName(sat: StoredSatellite): string {
  let name = lowerNameCache.get(sat);
  if (name === undefined) {
    name = sat.name.toLowerCase();
    lowerNameCache.set(sat, name);
  }
  return name;
}

/** Index of the last row whose top is <= y. */
function rowAt(offsets: number[], y: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

interface SatRowProps {
  sat: StoredSatellite;
  groupId?: string;
  top: number;
  isMulti: boolean;
  isPrimary: boolean;
  onClick: (e: React.MouseEvent, satId: string) => void;
  onContextMenu: (e: React.MouseEvent, satId: string) => void;
  onPaletteToggle: (satId: string) => void;
  onRemoveFromGroup: (groupId: string, satId: string) => void;
  onDelete: (sat: StoredSatellite) => void;
}

/**
 * One satellite row. Memoized on primitive/stable props, so selecting or toggling
 * re-renders only the rows whose own state changed.
 */
const SatRow = React.memo(function SatRow({
  sat,
  groupId,
  top,
  isMulti,
  isPrimary,
  onClick,
  onContextMenu,
  onPaletteToggle,
  onRemoveFromGroup,
  onDelete,
}: SatRowProps) {
  return (
    <div
      className={`sat-item group absolute left-0 right-0 flex items-center gap-2 px-3 cursor-pointer border-l-2 transition-colors select-none ${
        groupId ? 'pl-6' : ''
      } ${isMulti ? 'border-l-indigo-500 bg-indigo-900/20' : isPrimary ? 'selected' : 'border-transparent'}`}
      style={{
        top,
        height: SAT_ROW_H,
        ...(isPrimary && !isMulti ? { borderLeftColor: sat.color } : {}),
      }}
      data-sat-id={sat.id}
      onClick={(e) => onClick(e, sat.id)}
      onContextMenu={(e) => onContextMenu(e, sat.id)}
    >
      <button
        type="button"
        data-palette-toggle
        className="w-2.5 h-2.5 rounded-full flex-shrink-0 outline-none"
        style={{ background: sat.color, boxShadow: `0 0 6px ${sat.color}` }}
        onClick={(e) => {
          e.stopPropagation();
          onPaletteToggle(sat.id);
        }}
        title="Change satellite color"
        aria-label="Change satellite color"
      />

      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-slate-200 truncate">{sat.name}</div>
        <div className="flex items-center gap-1 mt-0.5">
          <span className={`badge text-[10px] ${CATEGORY_COLORS[sat.type]}`}>{sat.type.toUpperCase()}</span>
          {sat.notes && <span className="text-[10px] text-slate-500 truncate">{sat.notes}</span>}
        </div>
      </div>

      <div className="flex items-center gap-1 flex-shrink-0">
        {groupId && (
          <button
            className="btn-secondary text-[10px] px-1.5 py-0.5 opacity-0 group-hover:opacity-100"
            title="Remove from group"
            onClick={(e) => {
              e.stopPropagation();
              onRemoveFromGroup(groupId, sat.id);
            }}
          >
            ⤴
          </button>
        )}
        <button
          className="btn-danger text-[10px] px-2 py-0.5 opacity-0 group-hover:opacity-100"
          style={{ opacity: isPrimary ? 1 : undefined }}
          onClick={(e) => {
            e.stopPropagation();
            onDelete(sat);
          }}
        >
          ✕
        </button>
      </div>
    </div>
  );
});

function SatelliteList({
  satellites,
  catalogLoading = false,
  groups,
  selectedId,
  onSelect,
  onDelete,
  onDeleteMany,
  onChangeColor,
  onToggleLayer,
  onBulkToggleLayer,
  onCreateGroup,
  onDeleteGroup,
  onToggleGroupCollapse,
  onRenameGroup,
  onRemoveSatelliteFromGroup,
  onExport,
  onImport,
}: Props) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const paletteRef = React.useRef<HTMLDivElement>(null);
  const [paletteOpenFor, setPaletteOpenFor] = React.useState<string | null>(null);
  const [multiSelected, setMultiSelected] = React.useState<string[]>([]);
  const [lastClickedId, setLastClickedId] = React.useState<string | null>(null);
  const [contextMenu, setContextMenu] = React.useState<ContextMenu | null>(null);
  const [renamingGroupId, setRenamingGroupId] = React.useState<string | null>(null);
  const [renameValue, setRenameValue] = React.useState('');
  // Set when Escape is pressed so the blur that follows doesn't commit the rename.
  const renameCancelledRef = React.useRef(false);
  const [creatingGroupName, setCreatingGroupName] = React.useState(false);
  const [pendingGroupIds, setPendingGroupIds] = React.useState<string[]>([]);
  const [groupNameInput, setGroupNameInput] = React.useState('');
  const [search, setSearch] = React.useState('');
  // Filtering 11k names runs at lower priority, so typing stays responsive.
  const deferredSearch = React.useDeferredValue(search);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = React.useState(0);
  const [viewportH, setViewportH] = React.useState(800);

  React.useEffect(() => {
    const onDocMouseDown = (event: MouseEvent) => {
      if (!paletteRef.current) return;
      const target = event.target as Element;
      // The color dots toggle the palette themselves.
      if (target.closest?.('[data-palette-toggle]')) return;
      if (!paletteRef.current.contains(target)) {
        setPaletteOpenFor(null);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, []);

  React.useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [contextMenu]);

  const handleImportClick = () => fileInputRef.current?.click();

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = JSON.parse(ev.target?.result as string);
        if (!Array.isArray(data)) {
          alert('Invalid file format. Expected a JSON array of satellites.');
          return;
        }
        const { satellites: valid, rejected } = sanitizeSatellites(data);
        if (valid.length > 0) onImport(valid);
        if (rejected > 0) {
          alert(
            `Imported ${valid.length} satellite(s); skipped ${rejected} entr${rejected === 1 ? 'y' : 'ies'} with missing or invalid orbit data.`
          );
        }
      } catch {
        alert('Failed to parse JSON file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const groupedIds = React.useMemo(
    () => new Set(groups.flatMap((g) => g.satelliteIds)),
    [groups]
  );

  const satById = React.useMemo(
    () => new Map(satellites.map((sat) => [sat.id, sat])),
    [satellites]
  );

  const allSatelliteIds = React.useMemo(() => satellites.map((sat) => sat.id), [satellites]);
  const allSelected = satellites.length > 0 && multiSelected.length === satellites.length;

  const multiSet = React.useMemo(() => new Set(multiSelected), [multiSelected]);

  const searchTerm = deferredSearch.trim().toLowerCase();
  const matchesSearch = React.useCallback(
    (sat: StoredSatellite) => !searchTerm || lowerName(sat).includes(searchTerm),
    [searchTerm]
  );

  // Groups with their (search-filtered) members. While searching, groups with no
  // matches are hidden and matching members are shown even if the group is collapsed.
  const groupRows = React.useMemo(
    () =>
      groups
        .map((group): GroupInfo => {
          const allMembers = group.satelliteIds
            .map((id) => satById.get(id))
            .filter((s): s is StoredSatellite => !!s);
          const members = searchTerm ? allMembers.filter(matchesSearch) : allMembers;
          const expanded = searchTerm ? true : !group.collapsed;
          return { group, allMembers, members, expanded };
        })
        .filter((row) => row.allMembers.length > 0 && (!searchTerm || row.members.length > 0)),
    [groups, satById, searchTerm, matchesSearch]
  );

  const ungroupedMatches = React.useMemo(
    () => satellites.filter((s) => !groupedIds.has(s.id) && matchesSearch(s)),
    [satellites, groupedIds, matchesSearch]
  );

  // The flattened rows, their top offsets, and the satellite order the user sees
  // (used for shift-click ranges, so a range never includes hidden rows).
  const { rows, offsets, totalHeight, flatDisplayOrder, rowIndexBySat } = React.useMemo(() => {
    const rows: Row[] = [];
    for (const info of groupRows) {
      rows.push({ kind: 'group', key: `g:${info.group.id}`, info });
      if (info.expanded) {
        for (const sat of info.members) {
          rows.push({ kind: 'sat', key: `${info.group.id}:${sat.id}`, sat, groupId: info.group.id });
        }
      }
    }
    for (const sat of ungroupedMatches) rows.push({ kind: 'sat', key: sat.id, sat });
    const offsets = new Array<number>(rows.length);
    const flatDisplayOrder: string[] = [];
    const rowIndexBySat = new Map<string, number>();
    let y = 0;
    rows.forEach((row, i) => {
      offsets[i] = y;
      y += rowHeight(row);
      if (row.kind === 'sat') {
        flatDisplayOrder.push(row.sat.id);
        if (!rowIndexBySat.has(row.sat.id)) rowIndexBySat.set(row.sat.id, i);
      }
    });
    return { rows, offsets, totalHeight: y, flatDisplayOrder, rowIndexBySat };
  }, [groupRows, ungroupedMatches]);

  // Track the viewport size of the scroll container.
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportH(el.clientHeight);
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [satellites.length === 0]);

  // When the list shrinks (search, delete, collapse) the browser clamps scrollTop,
  // sometimes without a scroll event; re-read it so the window isn't stale.
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollTop !== scrollTop) setScrollTop(el.scrollTop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalHeight]);

  // A selection made elsewhere (e.g. clicking the globe) scrolls its row into view.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el || !selectedId) return;
    const index = rowIndexBySat.get(selectedId);
    if (index === undefined) return;
    const top = offsets[index];
    if (top < el.scrollTop || top + SAT_ROW_H > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - (el.clientHeight - SAT_ROW_H) / 2);
      // Don't wait for the scroll event (it's delivered on the next animation frame).
      setScrollTop(el.scrollTop);
    }
    // Only when the selection changes, not on every list update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Latest values for the stable row callbacks below.
  const latest = React.useRef({ multiSelected, lastClickedId, flatDisplayOrder, selectedId, onSelect, onDelete });
  latest.current = { multiSelected, lastClickedId, flatDisplayOrder, selectedId, onSelect, onDelete };

  const handleSatClick = React.useCallback((e: React.MouseEvent, satId: string) => {
    const { multiSelected, lastClickedId, flatDisplayOrder, selectedId, onSelect } = latest.current;
    if (e.shiftKey && lastClickedId) {
      const fromIdx = flatDisplayOrder.indexOf(lastClickedId);
      const toIdx = flatDisplayOrder.indexOf(satId);
      if (fromIdx !== -1 && toIdx !== -1) {
        const [lo, hi] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
        const rangeIds = flatDisplayOrder.slice(lo, hi + 1);
        setMultiSelected((prev) => {
          const next = new Set(prev);
          rangeIds.forEach((id) => next.add(id));
          return [...next];
        });
      }
      // The pointing panel follows the most recently clicked satellite.
      onSelect(satId);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      // Start the multi-selection from the current primary so ctrl-click adds to it.
      const base =
        multiSelected.length === 0 && selectedId && selectedId !== satId ? [selectedId] : multiSelected;
      const removing = base.includes(satId);
      setMultiSelected(removing ? base.filter((id) => id !== satId) : [...base, satId]);
      setLastClickedId(satId);
      if (!removing) onSelect(satId); // the pointing panel follows the satellite just added
      return;
    }
    setMultiSelected([]);
    setLastClickedId(satId);
    onSelect(satId);
  }, []);

  const handleSatContextMenu = React.useCallback((e: React.MouseEvent, satId: string) => {
    e.preventDefault();
    if (!latest.current.multiSelected.includes(satId)) {
      setMultiSelected([satId]);
      setLastClickedId(satId);
    }
    setContextMenu({ x: e.clientX, y: e.clientY, type: 'satellite', id: satId });
  }, []);

  const handlePaletteToggle = React.useCallback((satId: string) => {
    setPaletteOpenFor((prev) => (prev === satId ? null : satId));
  }, []);

  const handleRowDelete = React.useCallback((sat: StoredSatellite) => {
    if (confirm(`Remove "${sat.name}"?`)) latest.current.onDelete(sat.id);
  }, []);

  const handleGroupContextMenu = (e: React.MouseEvent, groupId: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, type: 'group', id: groupId });
  };

  const startCreateGroup = (ids: string[]) => {
    setPendingGroupIds(ids);
    setGroupNameInput('New Group');
    setCreatingGroupName(true);
    setContextMenu(null);
  };

  const confirmCreateGroup = () => {
    const name = groupNameInput.trim();
    if (name) onCreateGroup(name, pendingGroupIds);
    setCreatingGroupName(false);
    setGroupNameInput('');
    setPendingGroupIds([]);
    setMultiSelected([]);
  };

  // Computed once per render for the bulk bar instead of once per switch and click.
  const bulkValues = React.useMemo(() => {
    const all = (key: 'showLocation' | 'showGroundTrack' | 'showVisibilityCircle') =>
      multiSelected.length > 0 && multiSelected.every((id) => satById.get(id)?.[key] === true);
    return {
      location: all('showLocation'),
      groundTrack: all('showGroundTrack'),
      visibilityCircle: all('showVisibilityCircle'),
    };
  }, [multiSelected, satById]);

  const deleteMultiSelected = () => {
    const ids = multiSelected;
    if (ids.length === 0) return;
    const label = ids.length === 1 ? `"${satById.get(ids[0])?.name ?? ids[0]}"` : `${ids.length} satellites`;
    if (!confirm(`Remove ${label}? This can't be undone.`)) return;
    onDeleteMany(ids);
    setMultiSelected([]);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-3 py-2 border-b border-cyan-900/30">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
            Saved Satellites
          </span>
          <span className="badge bg-cyan-900/40 text-cyan-400">{satellites.length}</span>
        </div>
        <div className="flex gap-1 mt-2">
          <button
            className="btn-secondary text-xs flex-1 py-1"
            onClick={() => {
              setMultiSelected(allSatelliteIds);
              if (allSatelliteIds.length > 0) {
                setLastClickedId(allSatelliteIds[allSatelliteIds.length - 1]);
              }
            }}
            disabled={satellites.length === 0 || allSelected}
          >
            Select all
          </button>
          <button
            className="btn-secondary text-xs flex-1 py-1"
            onClick={() => setMultiSelected([])}
            disabled={multiSelected.length === 0}
          >
            Clear selected
          </button>
        </div>
        <div className="flex gap-1 mt-2">
          <button className="btn-secondary text-xs flex-1 py-1" onClick={onExport}>
            ↓ Export
          </button>
          <button className="btn-secondary text-xs flex-1 py-1" onClick={handleImportClick}>
            ↑ Import
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={handleFileChange}
          />
        </div>
        {satellites.length > 0 && (
          <div className="mt-2">
            <input
              className="dark-input w-full text-xs"
              placeholder={`Search ${satellites.length} satellites…`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        )}
      </div>

      {/* Multi-selection bulk actions bar */}
      {multiSelected.length > 0 && (
        <div className="px-3 py-2 border-b border-indigo-500/30 bg-indigo-900/20 flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-indigo-300 font-semibold">
              {multiSelected.length} selected
            </span>
            <button
              className="text-[10px] text-slate-400 hover:text-slate-200"
              onClick={() => setMultiSelected([])}
            >
              Clear
            </button>
          </div>
          <div className="flex items-center gap-3">
            <LayerSwitch
              label="Loc"
              enabled={bulkValues.location}
              onToggle={() => onBulkToggleLayer(multiSelected, 'location', !bulkValues.location)}
            />
            <LayerSwitch
              label="Track"
              enabled={bulkValues.groundTrack}
              onToggle={() => onBulkToggleLayer(multiSelected, 'groundTrack', !bulkValues.groundTrack)}
            />
            <LayerSwitch
              label="Circle"
              enabled={bulkValues.visibilityCircle}
              onToggle={() => onBulkToggleLayer(multiSelected, 'visibilityCircle', !bulkValues.visibilityCircle)}
            />
            <button
              className="btn-secondary text-[10px] px-2 py-0.5 ml-auto"
              onClick={() => startCreateGroup(multiSelected)}
            >
              📁 Group
            </button>
            <button
              className="btn-danger text-[10px] px-2 py-0.5"
              onClick={deleteMultiSelected}
              title="Delete the highlighted satellites"
            >
              ✕ Delete {multiSelected.length}
            </button>
          </div>
        </div>
      )}

      {/* Group name input prompt */}
      {creatingGroupName && (
        <div className="px-3 py-2 border-b border-indigo-500/30 bg-indigo-900/20 flex gap-2 items-center">
          <input
            autoFocus
            className="flex-1 bg-slate-800 text-xs text-slate-200 rounded px-2 py-1 outline-none border border-indigo-500/50"
            placeholder="Group name…"
            value={groupNameInput}
            onChange={(e) => setGroupNameInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') confirmCreateGroup();
              if (e.key === 'Escape') {
                setCreatingGroupName(false);
                setGroupNameInput('');
              }
            }}
          />
          <button className="btn-primary text-[10px] px-2 py-1" onClick={confirmCreateGroup}>
            OK
          </button>
          <button
            className="btn-secondary text-[10px] px-2 py-1"
            onClick={() => {
              setCreatingGroupName(false);
              setGroupNameInput('');
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* List (virtualized) */}
      {satellites.length === 0 && catalogLoading ? (
        <div className="flex-1 p-4 text-center text-slate-500 text-xs">Loading saved satellites…</div>
      ) : satellites.length === 0 ? (
        <div className="flex-1 p-4 text-center text-slate-500 text-xs">
          <div className="text-3xl mb-2 opacity-40">🛰️</div>
          No satellites yet.
          <br />
          Use the "+ Add" tab or "↓ Fetch OMM/TLE".
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          {searchTerm && rows.length === 0 && (
            <div className="p-4 text-center text-slate-500 text-xs">No satellites match “{deferredSearch.trim()}”.</div>
          )}
          <div className="relative" style={{ height: totalHeight }}>
            {(() => {
              if (rows.length === 0) return null;
              const top = Math.min(scrollTop, Math.max(0, totalHeight - viewportH));
              const first = rowAt(offsets, Math.max(0, top - OVERSCAN_PX));
              const last = rowAt(offsets, top + viewportH + OVERSCAN_PX);
              const out: React.ReactNode[] = [];
              for (let i = first; i <= last; i++) {
                const row = rows[i];
                if (row.kind === 'sat') {
                  out.push(
                    <SatRow
                      key={row.key}
                      sat={row.sat}
                      groupId={row.groupId}
                      top={offsets[i]}
                      isMulti={multiSet.has(row.sat.id)}
                      isPrimary={selectedId === row.sat.id}
                      onClick={handleSatClick}
                      onContextMenu={handleSatContextMenu}
                      onPaletteToggle={handlePaletteToggle}
                      onRemoveFromGroup={onRemoveSatelliteFromGroup}
                      onDelete={handleRowDelete}
                    />
                  );
                  continue;
                }
                const { group, allMembers, members } = row.info;
                out.push(
                  <div
                    key={row.key}
                    className="group absolute left-0 right-0 flex items-center gap-2 px-3 bg-slate-800/60 border-b border-cyan-900/20 cursor-pointer select-none hover:bg-slate-800/80"
                    style={{ top: offsets[i], height: GROUP_ROW_H }}
                    onContextMenu={(e) => handleGroupContextMenu(e, group.id)}
                    onClick={() => {
                      const memberIds = allMembers.map((m) => m.id);
                      setMultiSelected(memberIds);
                      if (memberIds.length > 0) setLastClickedId(memberIds[memberIds.length - 1]);
                    }}
                  >
                    <button
                      type="button"
                      className="text-slate-400 text-[10px] w-3 leading-none flex-shrink-0 hover:text-slate-200 focus:outline-none"
                      title={group.collapsed ? 'Expand group' : 'Collapse group'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleGroupCollapse(group.id);
                      }}
                    >
                      {group.collapsed ? '▶' : '▼'}
                    </button>

                    {renamingGroupId === group.id ? (
                      <input
                        autoFocus
                        className="flex-1 bg-slate-700 text-xs text-slate-200 rounded px-1 py-0.5 outline-none border border-cyan-500/50"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onFocus={() => {
                          renameCancelledRef.current = false;
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.currentTarget.blur();
                          }
                          if (e.key === 'Escape') {
                            renameCancelledRef.current = true;
                            setRenamingGroupId(null);
                          }
                        }}
                        onBlur={() => {
                          if (!renameCancelledRef.current) {
                            onRenameGroup(group.id, renameValue.trim() || group.name);
                          }
                          renameCancelledRef.current = false;
                          setRenamingGroupId(null);
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <span
                        className="flex-1 text-xs font-semibold text-slate-300 truncate"
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setRenamingGroupId(group.id);
                          setRenameValue(group.name);
                        }}
                      >
                        {group.name}
                      </span>
                    )}

                    <span className="text-[10px] text-slate-500">
                      {searchTerm ? `${members.length}/${allMembers.length}` : allMembers.length}
                    </span>
                    <button
                      type="button"
                      className="text-slate-600 hover:text-red-400 text-[10px] opacity-0 group-hover:opacity-100 ml-1"
                      title="Disband group"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirm(`Disband group "${group.name}"?`)) onDeleteGroup(group.id);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                );
              }
              return out;
            })()}

            {/* One shared palette, positioned under the row it belongs to. */}
            {(() => {
              if (!paletteOpenFor) return null;
              const index = rowIndexBySat.get(paletteOpenFor);
              const sat = satById.get(paletteOpenFor);
              if (index === undefined || !sat) return null;
              return (
                <div
                  ref={paletteRef}
                  className="absolute left-2 z-30 glass-panel rounded-md p-3 w-[28rem] max-w-[70vw]"
                  style={{ top: offsets[index] + SAT_ROW_H / 2 + 8, border: '1px solid rgba(34,211,238,0.25)' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="grid grid-cols-[repeat(15,minmax(0,1fr))] gap-1.5">
                    {SAT_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        className="w-6 h-6 rounded-full"
                        style={{
                          background: color,
                          border: sat.color === color ? '2px solid white' : '2px solid transparent',
                        }}
                        onClick={() => {
                          onChangeColor(sat.id, color);
                          setPaletteOpenFor(null);
                        }}
                        title={color}
                        aria-label={`Set color ${color}`}
                      />
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Context menu */}
      {contextMenu && (
        <div
          className="fixed z-[6000] glass-panel rounded-md py-1 min-w-[160px] shadow-xl"
          style={{
            left: contextMenu.x,
            top: contextMenu.y,
            border: '1px solid rgba(34,211,238,0.2)',
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {contextMenu.type === 'satellite' && (
            <>
              <button
                className="w-full text-left text-xs px-3 py-1.5 text-slate-200 hover:bg-indigo-600/40"
                onClick={() =>
                  startCreateGroup(
                    multiSelected.length > 0 ? multiSelected : [contextMenu.id]
                  )
                }
              >
                📁 Create group
              </button>
              <div className="border-t border-cyan-900/30 my-1" />
              <button
                className="w-full text-left text-xs px-3 py-1.5 text-red-400 hover:bg-red-600/20"
                onClick={() => {
                  const ids = multiSelected.length > 0 ? multiSelected : [contextMenu.id];
                  const names = ids
                    .map((id) => satById.get(id)?.name ?? id)
                    .join(', ');
                  if (
                    confirm(
                      `Remove ${ids.length > 1 ? `${ids.length} satellites` : `"${names}"`}?`
                    )
                  ) {
                    onDeleteMany(ids);
                    setMultiSelected([]);
                  }
                  setContextMenu(null);
                }}
              >
                ✕ Delete{' '}
                {multiSelected.length > 1
                  ? `${multiSelected.length} satellites`
                  : 'satellite'}
              </button>
            </>
          )}
          {contextMenu.type === 'group' &&
            (() => {
              const group = groups.find((g) => g.id === contextMenu.id);
              if (!group) return null;
              return (
                <>
                  <button
                    className="w-full text-left text-xs px-3 py-1.5 text-slate-200 hover:bg-cyan-600/20"
                    onClick={() => {
                      setRenamingGroupId(group.id);
                      setRenameValue(group.name);
                      setContextMenu(null);
                    }}
                  >
                    ✏️ Rename group
                  </button>
                  <button
                    className="w-full text-left text-xs px-3 py-1.5 text-slate-200 hover:bg-cyan-600/20"
                    onClick={() => {
                      onToggleGroupCollapse(group.id);
                      setContextMenu(null);
                    }}
                  >
                    {group.collapsed ? '▶ Expand' : '▼ Collapse'}
                  </button>
                  <div className="border-t border-cyan-900/30 my-1" />
                  <button
                    className="w-full text-left text-xs px-3 py-1.5 text-red-400 hover:bg-red-600/20"
                    onClick={() => {
                      if (confirm(`Disband group "${group.name}"?`)) onDeleteGroup(group.id);
                      setContextMenu(null);
                    }}
                  >
                    ✕ Disband group
                  </button>
                </>
              );
            })()}
        </div>
      )}
    </div>
  );
}

export default React.memo(SatelliteList);
