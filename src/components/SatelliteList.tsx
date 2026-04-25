import React from 'react';
import type { StoredSatellite, SatelliteGroup } from '../types/satellite';

interface Props {
  satellites: StoredSatellite[];
  groups: SatelliteGroup[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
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
  keplerian: 'bg-amber-500/20 text-amber-400',
};

interface ContextMenu {
  x: number;
  y: number;
  type: 'satellite' | 'group';
  id: string;
}

function SatelliteList({
  satellites,
  groups,
  selectedId,
  onSelect,
  onDelete,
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
  const [creatingGroupName, setCreatingGroupName] = React.useState(false);
  const [pendingGroupIds, setPendingGroupIds] = React.useState<string[]>([]);
  const [groupNameInput, setGroupNameInput] = React.useState('');
  const [search, setSearch] = React.useState('');

  React.useEffect(() => {
    const onDocMouseDown = (event: MouseEvent) => {
      if (!paletteRef.current) return;
      if (!paletteRef.current.contains(event.target as Node)) {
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
        if (Array.isArray(data)) {
          onImport(data as StoredSatellite[]);
        } else {
          alert('Invalid file format. Expected a JSON array of satellites.');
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

  const allSatelliteIds = React.useMemo(() => satellites.map((sat) => sat.id), [satellites]);
  const allSelected = satellites.length > 0 && multiSelected.length === satellites.length;

  // Flat ordered list of visible satellite IDs for shift-click range selection
  const flatDisplayOrder = React.useMemo(() => {
    const order: string[] = [];
    for (const group of groups) {
      if (!group.collapsed) {
        for (const id of group.satelliteIds) {
          if (satellites.find((s) => s.id === id)) order.push(id);
        }
      }
    }
    for (const sat of satellites) {
      if (!groupedIds.has(sat.id)) order.push(sat.id);
    }
    return order;
  }, [groups, satellites, groupedIds]);

  // Cap how many ungrouped rows we render at once to avoid a huge DOM.
  const MAX_VISIBLE = 200;

  const handleSatClick = (e: React.MouseEvent, satId: string) => {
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
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setMultiSelected((prev) =>
        prev.includes(satId) ? prev.filter((id) => id !== satId) : [...prev, satId]
      );
      setLastClickedId(satId);
      return;
    }
    setMultiSelected([]);
    setLastClickedId(satId);
    onSelect(satId);
  };

  const handleSatContextMenu = (e: React.MouseEvent, satId: string) => {
    e.preventDefault();
    if (!multiSelected.includes(satId)) {
      setMultiSelected([satId]);
      setLastClickedId(satId);
    }
    setContextMenu({ x: e.clientX, y: e.clientY, type: 'satellite', id: satId });
  };

  const handleGroupContextMenu = (e: React.MouseEvent, groupId: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, type: 'group', id: groupId });
  };

  const handleLayerToggle = (
    sat: StoredSatellite,
    layer: 'location' | 'groundTrack' | 'visibilityCircle'
  ) => {
    const affectedIds = multiSelected.includes(sat.id) ? multiSelected : [sat.id];
    if (affectedIds.length > 1) {
      const currentValue =
        layer === 'location'
          ? sat.showLocation === true
          : layer === 'groundTrack'
          ? sat.showGroundTrack === true
          : sat.showVisibilityCircle === true;
      onBulkToggleLayer(affectedIds, layer, !currentValue);
    } else {
      onToggleLayer(sat.id, layer);
    }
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

  const bulkLayerValue = (
    ids: string[],
    layer: 'location' | 'groundTrack' | 'visibilityCircle'
  ): boolean => {
    const key =
      layer === 'location'
        ? 'showLocation'
        : layer === 'groundTrack'
        ? 'showGroundTrack'
        : 'showVisibilityCircle';
    return ids.every((id) => {
      const sat = satellites.find((s) => s.id === id);
      return sat ? sat[key] === true : false;
    });
  };

  const renderSatRow = (sat: StoredSatellite, groupId?: string, indented = false) => {
    const isMulti = multiSelected.includes(sat.id);
    const isPrimary = selectedId === sat.id;
    return (
      <div
        key={sat.id}
        className={`sat-item group flex items-center gap-2 px-3 py-2 cursor-pointer border-l-2 transition-all select-none ${
          indented ? 'pl-6' : ''
        } ${
          isMulti
            ? 'border-l-indigo-500 bg-indigo-900/20'
            : isPrimary
            ? 'selected'
            : 'border-transparent'
        }`}
        style={isPrimary && !isMulti ? { borderLeftColor: sat.color } : {}}
        onClick={(e) => handleSatClick(e, sat.id)}
        onContextMenu={(e) => handleSatContextMenu(e, sat.id)}
      >
        {/* Color dot */}
        <div className="relative flex-shrink-0" ref={paletteOpenFor === sat.id ? paletteRef : null}>
          <button
            type="button"
            className="w-2.5 h-2.5 rounded-full flex-shrink-0 outline-none"
            style={{ background: sat.color, boxShadow: `0 0 6px ${sat.color}` }}
            onClick={(e) => {
              e.stopPropagation();
              setPaletteOpenFor((prev) => (prev === sat.id ? null : sat.id));
            }}
            title="Change satellite color"
            aria-label="Change satellite color"
          />
          {paletteOpenFor === sat.id && (
            <div
              className="absolute left-0 top-4 z-30 glass-panel rounded-md p-3 w-[28rem] max-w-[70vw]"
              style={{ border: '1px solid rgba(34,211,238,0.25)' }}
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
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="text-xs font-medium text-slate-200 truncate">{sat.name}</div>
          <div className="flex items-center gap-1 mt-0.5">
            <span className={`badge text-[10px] ${CATEGORY_COLORS[sat.type]}`}>
              {sat.type.toUpperCase()}
            </span>
            {sat.notes && (
              <span className="text-[10px] text-slate-500 truncate">{sat.notes}</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          {groupId && (
            <button
              className="btn-secondary text-[10px] px-1.5 py-0.5 opacity-0 group-hover:opacity-100"
              title="Remove from group"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveSatelliteFromGroup(groupId, sat.id);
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
              if (confirm(`Remove "${sat.name}"?`)) onDelete(sat.id);
            }}
          >
            ✕
          </button>
        </div>
      </div>
    );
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
      {multiSelected.length > 1 && (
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
              enabled={bulkLayerValue(multiSelected, 'location')}
              onToggle={() =>
                onBulkToggleLayer(
                  multiSelected,
                  'location',
                  !bulkLayerValue(multiSelected, 'location')
                )
              }
            />
            <LayerSwitch
              label="Track"
              enabled={bulkLayerValue(multiSelected, 'groundTrack')}
              onToggle={() =>
                onBulkToggleLayer(
                  multiSelected,
                  'groundTrack',
                  !bulkLayerValue(multiSelected, 'groundTrack')
                )
              }
            />
            <LayerSwitch
              label="Circle"
              enabled={bulkLayerValue(multiSelected, 'visibilityCircle')}
              onToggle={() =>
                onBulkToggleLayer(
                  multiSelected,
                  'visibilityCircle',
                  !bulkLayerValue(multiSelected, 'visibilityCircle')
                )
              }
            />
            <button
              className="btn-secondary text-[10px] px-2 py-0.5 ml-auto"
              onClick={() => startCreateGroup(multiSelected)}
            >
              📁 Group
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

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {satellites.length === 0 ? (
          <div className="p-4 text-center text-slate-500 text-xs">
            <div className="text-3xl mb-2 opacity-40">🛰️</div>
            No satellites yet.
            <br />
            Add one using the form below.
          </div>
        ) : (
          <>
            {/* Groups */}
            {groups.map((group) => {
              const members = group.satelliteIds
                .map((id) => satellites.find((s) => s.id === id))
                .filter(Boolean) as StoredSatellite[];
              if (members.length === 0) return null;
              return (
                <div key={group.id} className="border-b border-cyan-900/20">
                  <div
                    className="group flex items-center gap-2 px-3 py-1.5 bg-slate-800/60 cursor-pointer select-none hover:bg-slate-800/80"
                    onContextMenu={(e) => handleGroupContextMenu(e, group.id)}
                    onClick={() => {
                      const memberIds = members.map((m) => m.id);
                      setMultiSelected(memberIds);
                      if (memberIds.length > 0)
                        setLastClickedId(memberIds[memberIds.length - 1]);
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
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            onRenameGroup(group.id, renameValue.trim() || group.name);
                            setRenamingGroupId(null);
                          }
                          if (e.key === 'Escape') setRenamingGroupId(null);
                        }}
                        onBlur={() => {
                          onRenameGroup(group.id, renameValue.trim() || group.name);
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

                    <span className="text-[10px] text-slate-500">{members.length}</span>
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
                  {!group.collapsed && members.map((sat) => renderSatRow(sat, group.id, true))}
                </div>
              );
            })}

            {/* Ungrouped satellites – capped and searchable */}
            {(search.trim()
              ? satellites.filter(
                  (s) =>
                    !groupedIds.has(s.id) &&
                    s.name.toLowerCase().includes(search.toLowerCase())
                )
              : satellites.filter((s) => !groupedIds.has(s.id))
            )
              .slice(0, MAX_VISIBLE)
              .map((sat) => renderSatRow(sat))}
            {!search.trim() &&
              satellites.filter((s) => !groupedIds.has(s.id)).length > MAX_VISIBLE && (
                <div className="text-center text-[10px] text-slate-500 py-2 px-3 border-t border-cyan-900/20">
                  Showing {MAX_VISIBLE} of{' '}
                  {satellites.filter((s) => !groupedIds.has(s.id)).length} — use the search box
                  above to filter
                </div>
              )}
          </>
        )}
      </div>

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
                    .map((id) => satellites.find((s) => s.id === id)?.name ?? id)
                    .join(', ');
                  if (
                    confirm(
                      `Remove ${ids.length > 1 ? `${ids.length} satellites` : `"${names}"`}?`
                    )
                  ) {
                    ids.forEach((id) => onDelete(id));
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
