import React from 'react';
import type { StoredSatellite } from '../types/satellite';

interface Props {
  satellites: StoredSatellite[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onExport: () => void;
  onImport: (satellites: StoredSatellite[]) => void;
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
  onExport,
  onImport,
}: Props) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);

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
              className={`sat-item flex items-center gap-2 px-3 py-2 cursor-pointer border-l-2 transition-all ${
                selectedId === sat.id ? 'selected' : 'border-transparent'
              }`}
              style={selectedId === sat.id ? { borderLeftColor: sat.color } : {}}
              onClick={() => onSelect(sat.id)}
            >
              {/* Color dot */}
              <div
                className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                style={{ background: sat.color, boxShadow: `0 0 6px ${sat.color}` }}
              />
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
