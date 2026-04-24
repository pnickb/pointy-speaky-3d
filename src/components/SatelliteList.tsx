import React from 'react';
import type { StoredSatellite } from '../types/satellite';

interface Props {
  satellites: StoredSatellite[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onChangeColor: (id: string, color: string) => void;
  onToggleLayer: (id: string, layer: 'location' | 'groundTrack' | 'visibilityCircle') => void;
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

export default function SatelliteList({
  satellites,
  selectedId,
  onSelect,
  onDelete,
  onChangeColor,
  onToggleLayer,
  onExport,
  onImport,
}: Props) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const paletteRef = React.useRef<HTMLDivElement>(null);
  const [paletteOpenFor, setPaletteOpenFor] = React.useState<string | null>(null);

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

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-3 py-2 border-b border-cyan-900/30">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
            Saved Satellites
          </span>
          <span className="badge bg-cyan-900/40 text-cyan-400">
            {satellites.length}
          </span>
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
      </div>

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
          satellites.map((sat) => (
            <div
              key={sat.id}
              className={`sat-item group flex items-center gap-2 px-3 py-2 cursor-pointer border-l-2 transition-all ${
                selectedId === sat.id ? 'selected' : 'border-transparent'
              }`}
              style={selectedId === sat.id ? { borderLeftColor: sat.color } : {}}
              onClick={() => onSelect(sat.id)}
            >
              {/* Color dot */}
              <div className="relative" ref={paletteOpenFor === sat.id ? paletteRef : null}>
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
                <div className="flex items-center gap-2 mt-1 text-[10px] text-slate-400">
                  <LayerSwitch
                    label="Loc"
                    enabled={sat.showLocation === true}
                    onToggle={() => onToggleLayer(sat.id, 'location')}
                  />
                  <LayerSwitch
                    label="Track"
                    enabled={sat.showGroundTrack === true}
                    onToggle={() => onToggleLayer(sat.id, 'groundTrack')}
                  />
                  <LayerSwitch
                    label="Circle"
                    enabled={sat.showVisibilityCircle === true}
                    onToggle={() => onToggleLayer(sat.id, 'visibilityCircle')}
                  />
                </div>
              </div>
              <button
                className="btn-danger text-[10px] px-2 py-0.5 flex-shrink-0 opacity-0 group-hover:opacity-100 hover:opacity-100"
                style={{ opacity: selectedId === sat.id ? 1 : undefined }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirm(`Remove "${sat.name}"?`)) onDelete(sat.id);
                }}
              >
                ✕
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
