import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { StoredSatellite } from '../types/satellite';
import {
  fetchOrbitByNorad,
  fetchOrbitGroup,
  fetchRawGroupJson,
  fetchRawGroupJsonWithStatus,
  parseOMMJsonEntries,
} from '../utils/celestrak';
import { v4 as uuidv4 } from 'uuid';

const COLORS = [
  '#22d3ee', '#34d399', '#f59e0b', '#f87171', '#a78bfa',
  '#fb7185', '#38bdf8', '#4ade80', '#facc15', '#e879f9',
];

const GROUPS = [
  { id: 'stations', label: 'Space Stations' },
  { id: 'active', label: 'Active Satellites' },
  { id: 'amateur', label: 'Amateur Radio' },
  { id: 'weather', label: 'Weather' },
  { id: 'gps-ops', label: 'GPS' },
  { id: 'starlink', label: 'Starlink' },
];

interface Props {
  onAdd: (sats: StoredSatellite[]) => void;
  onClose: () => void;
  existing: StoredSatellite[];
}

export default function TLEFetchModal({ onAdd, onClose, existing }: Props) {
  const [noradId, setNoradId] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const existingNames = new Set(existing.map((s) => s.name));

  const downloadJsonText = (raw: string, fileName: string) => {
    const blob = new Blob([raw], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleNoradFetch = async () => {
    const id = parseInt(noradId.trim());
    if (isNaN(id) || id <= 0) {
      setError('Enter a valid NORAD catalog number (e.g. 25544 for ISS).');
      return;
    }
    setLoading(true);
    setError('');
    setStatus('Fetching from Celestrak…');
    try {
      const entry = await fetchOrbitByNorad(id);
      if (!entry) {
        setError('Not found or network unreachable. Check NORAD ID and try again.');
      } else {
        const color = COLORS[existing.length % COLORS.length];
        const usingOmm = !!entry.omm;
        const sat: StoredSatellite = {
          id: uuidv4(),
          name: entry.name,
          type: usingOmm ? 'omm' : 'tle',
          omm: entry.omm,
          tle: entry.line1 && entry.line2 ? { line1: entry.line1, line2: entry.line2 } : undefined,
          color,
          showLocation: false,
          showGroundTrack: false,
          showVisibilityCircle: false,
          createdAt: new Date().toISOString(),
        };
        onAdd([sat]);
        setStatus(`Added: ${entry.name} (${usingOmm ? 'OMM' : 'TLE'}).`);
        setNoradId('');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGroupFetch = async (groupId: string, groupLabel: string) => {
    setLoading(true);
    setError('');
    setStatus(`Fetching ${groupLabel} group from Celestrak…`);
    try {
      const shouldAutoSaveRaw = groupId === 'starlink' || groupId === 'active';
      let entries = [] as ReturnType<typeof parseOMMJsonEntries>;
      let autoSavedFile: string | null = null;

      if (shouldAutoSaveRaw) {
        const rawResult = await fetchRawGroupJsonWithStatus(groupId);

        if (rawResult.status === 403) {
          setError(`${groupLabel} is currently rate-limited (HTTP 403). Please upload your saved local JSON file.`);
          if (confirm('Celestrak returned HTTP 403. Upload your saved local JSON file now?')) {
            fileInputRef.current?.click();
          }
          return;
        }

        if (rawResult.text) {
          entries = parseOMMJsonEntries(rawResult.text);
          const dateStamp = new Date().toISOString().slice(0, 10);
          autoSavedFile = `${groupId}-${dateStamp}.json`;
          downloadJsonText(rawResult.text, autoSavedFile);
        }
      }

      if (!entries.length) {
        entries = await fetchOrbitGroup(groupId);
      }

      if (!entries.length) {
        setError('No orbital data returned. Check your internet connection.');
      } else {
        const uniqueEntries = entries.filter((e) => !existingNames.has(e.name));
        const skippedCount = entries.length - uniqueEntries.length;
        const newSats: StoredSatellite[] = uniqueEntries
          .map((e, i) => {
            const usingOmm = !!e.omm;
            return {
              id: uuidv4(),
              name: e.name,
              type: usingOmm ? ('omm' as const) : ('tle' as const),
              omm: e.omm,
              tle: e.line1 && e.line2 ? { line1: e.line1, line2: e.line2 } : undefined,
              color: COLORS[(existing.length + i) % COLORS.length],
              showLocation: false,
              showGroundTrack: false,
              showVisibilityCircle: false,
              createdAt: new Date().toISOString(),
            };
          });
        if (newSats.length === 0) {
          setStatus(
            skippedCount > 0
              ? `${groupLabel} is already fully imported (${skippedCount} duplicates skipped).`
              : `No new satellites were added from ${groupLabel}.`
          );
          return;
        }
        onAdd(newSats);
        setStatus(
          skippedCount > 0
            ? `Added ${newSats.length} satellites from ${groupLabel} (${skippedCount} duplicates skipped).${autoSavedFile ? ` Saved ${autoSavedFile}.` : ''}`
            : `Added ${newSats.length} satellites from ${groupLabel}.${autoSavedFile ? ` Saved ${autoSavedFile}.` : ''}`
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const handleLoadLocalFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoading(true);
    setError('');
    setStatus(`Reading ${file.name}…`);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = reader.result as string;
        const entries = parseOMMJsonEntries(text);
        if (!entries.length) {
          setError('No valid OMM entries found in file.');
          return;
        }
        const uniqueEntries = entries.filter((en) => !existingNames.has(en.name));
        const skipped = entries.length - uniqueEntries.length;
        const newSats: StoredSatellite[] = uniqueEntries.map((en, i) => ({
          id: uuidv4(),
          name: en.name,
          type: en.omm ? ('omm' as const) : ('tle' as const),
          omm: en.omm,
          tle: en.line1 && en.line2 ? { line1: en.line1, line2: en.line2 } : undefined,
          color: COLORS[(existing.length + i) % COLORS.length],
          showLocation: false,
          showGroundTrack: false,
          showVisibilityCircle: false,
          createdAt: new Date().toISOString(),
        }));
        if (!newSats.length) {
          setStatus(`All ${skipped} entries already imported.`);
        } else {
          onAdd(newSats);
          setStatus(
            skipped > 0
              ? `Added ${newSats.length} satellites from file (${skipped} duplicates skipped).`
              : `Added ${newSats.length} satellites from ${file.name}.`
          );
        }
      } catch (err) {
        setError('Parse error: ' + (err instanceof Error ? err.message : String(err)));
      } finally {
        setLoading(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    reader.onerror = () => {
      setError('Failed to read file.');
      setLoading(false);
    };
    reader.readAsText(file);
  };

  const handleSaveStarlinkJson = async () => {
    setLoading(true);
    setError('');
    setStatus('Fetching Starlink group from Celestrak…');
    try {
      const raw = await fetchRawGroupJson('starlink');
      if (!raw) {
        setError('No data returned. Try changing your IP/VPN and retry.');
        return;
      }
      downloadJsonText(raw, 'starlink-dev.json');
      const count = (raw.match(/OBJECT_NAME/g) ?? []).length;
      setStatus(`Downloaded starlink-dev.json (${count} satellites).`);
    } catch (e) {
      setError('Download failed: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  };

  const modal = (
    <div className="fixed inset-0 z-[5000] flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div
        className="relative glass-panel rounded-xl p-5 w-full max-w-md mx-4"
        style={{ border: '1px solid rgba(34,211,238,0.25)' }}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-semibold text-cyan-400">Fetch OMM/TLE from Celestrak</h2>
          <button
            className="text-slate-500 hover:text-slate-200 text-lg leading-none"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {/* NORAD ID lookup */}
        <div className="mb-4">
          <label className="block text-xs text-slate-400 mb-1">NORAD Catalog Number</label>
          <div className="flex gap-2">
            <input
              className="dark-input flex-1"
              placeholder="e.g. 25544 (ISS)"
              value={noradId}
              onChange={(e) => setNoradId(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleNoradFetch()}
              disabled={loading}
            />
            <button
              className="btn-primary whitespace-nowrap"
              onClick={handleNoradFetch}
              disabled={loading}
            >
              {loading ? '…' : 'Fetch'}
            </button>
          </div>
        </div>

        {/* Group fetch */}
        <div className="mb-4">
          <div className="text-xs text-slate-400 mb-2">Or fetch an entire group:</div>
          <div className="grid grid-cols-2 gap-1.5">
            {GROUPS.map(({ id, label }) => (
              <button
                key={id}
                className="btn-secondary text-xs py-1"
                disabled={loading}
                onClick={() => handleGroupFetch(id, label)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Dev: download raw Starlink JSON */}
        <div className="mb-4 border-t border-slate-700/50 pt-3">
          <div className="text-xs text-slate-500 mb-2">
            Dev tools — saves raw data locally (not added to app):
          </div>
          <button
            className="btn-secondary text-xs py-1 w-full"
            disabled={loading}
            onClick={handleSaveStarlinkJson}
          >
            {loading ? '…' : '⬇ Save Starlink JSON to file'}
          </button>
          <div className="text-[10px] text-slate-600 mt-1">
            Celestrak rate-limits this group. Change your IP/VPN if it fails.
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={handleLoadLocalFile}
          />
          <button
            className="btn-secondary text-xs py-1 w-full mt-1"
            disabled={loading}
            onClick={() => fileInputRef.current?.click()}
          >
            {loading ? '…' : '📂 Load local JSON into app'}
          </button>
        </div>

        {/* Status / error */}
        {status && !error && (
          <div className="text-xs text-green-400 bg-green-900/20 border border-green-500/20 rounded p-2">
            {status}
          </div>
        )}
        {error && (
          <div className="text-xs text-red-400 bg-red-900/20 border border-red-500/20 rounded p-2">
            {error}
          </div>
        )}

        <div className="text-[10px] text-slate-600 mt-3">
          Data from{' '}
          <a
            href="https://celestrak.org"
            target="_blank"
            rel="noopener noreferrer"
            className="text-cyan-600 hover:text-cyan-400"
          >
            celestrak.org
          </a>{' '}
          — prefers OMM (CCSDS standard), falls back to TLE when needed.
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
