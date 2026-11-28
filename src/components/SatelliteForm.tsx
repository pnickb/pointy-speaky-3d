import React, { useState } from 'react';
import type { StoredSatellite, OrbitalElements, TLEData } from '../types/satellite';
import { validateTLE, parseTLEName } from '../utils/propagator';
import { PRESET_SATELLITES } from '../data/presets';
import { v4 as uuidv4 } from 'uuid';

const COLORS = [
  '#22d3ee', '#34d399', '#f59e0b', '#f87171', '#a78bfa',
  '#fb7185', '#38bdf8', '#4ade80', '#facc15', '#e879f9',
];

interface Props {
  onAdd: (sat: StoredSatellite) => void;
  existing: StoredSatellite[];
}

const defaultElements = (): OrbitalElements => ({
  semiMajorAxis: 6778,
  eccentricity: 0.001,
  inclination: 51.6,
  raan: 0,
  argumentOfPerigee: 0,
  meanAnomaly: 0,
  epoch: new Date().toISOString(),
});

type FormTab = 'tle' | 'keplerian' | 'presets';

export default function SatelliteForm({ onAdd, existing }: Props) {
  const [tab, setTab] = useState<FormTab>('tle');
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [color, setColor] = useState(COLORS[0]);
  const [error, setError] = useState('');

  // TLE fields
  const [tleRaw, setTleRaw] = useState('');

  // Keplerian fields
  const [elements, setElements] = useState<OrbitalElements>(defaultElements);

  const updateEl = (key: keyof OrbitalElements, val: string) => {
    setElements((prev) => ({
      ...prev,
      [key]: key === 'epoch' ? val : parseFloat(val) || 0,
    }));
  };

  const handleTLEChange = (raw: string) => {
    setTleRaw(raw);
    const parsed = parseTLEName(raw);
    if (parsed && !name) setName(parsed.name);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const satName = name.trim() || 'Unnamed Satellite';
    const colorChoice = color || COLORS[existing.length % COLORS.length];

    if (tab === 'tle') {
      const parsed = parseTLEName(tleRaw);
      if (!parsed) {
        setError('Please paste a TLE (2 or 3 lines).');
        return;
      }
      const validationError = validateTLE(parsed.line1, parsed.line2);
      if (validationError) {
        setError(validationError);
        return;
      }
      const tle: TLEData = { line1: parsed.line1.trim(), line2: parsed.line2.trim() };
      const sat: StoredSatellite = {
        id: uuidv4(),
        name: satName || parsed.name,
        type: 'tle',
        tle,
        notes,
        color: colorChoice,
        showLocation: false,
        showGroundTrack: false,
        showVisibilityCircle: false,
        createdAt: new Date().toISOString(),
      };
      onAdd(sat);
      setTleRaw('');
      setName('');
      setNotes('');
    } else {
      if (elements.semiMajorAxis < 6378) {
        setError('Semi-major axis must be > Earth radius (6378 km).');
        return;
      }
      if (elements.eccentricity < 0 || elements.eccentricity >= 1) {
        setError('Eccentricity must be in [0, 1).');
        return;
      }
      const sat: StoredSatellite = {
        id: uuidv4(),
        name: satName,
        type: 'keplerian',
        elements,
        notes,
        color: colorChoice,
        showLocation: false,
        showGroundTrack: false,
        showVisibilityCircle: false,
        createdAt: new Date().toISOString(),
      };
      onAdd(sat);
      setName('');
      setNotes('');
      setElements(defaultElements());
    }
  };

  const handleAddPreset = (preset: typeof PRESET_SATELLITES[number]) => {
    const existing_ids = existing.map((s) => s.name);
    if (existing_ids.includes(preset.name)) {
      setError(`"${preset.name}" is already in your list.`);
      setTimeout(() => setError(''), 3000);
      return;
    }
    const sat: StoredSatellite = {
      id: uuidv4(),
      name: preset.name,
      type: 'tle',
      tle: { line1: preset.tle1, line2: preset.tle2 },
      notes: preset.notes,
      color: preset.color,
      showLocation: false,
      showGroundTrack: false,
      showVisibilityCircle: false,
      createdAt: new Date().toISOString(),
    };
    onAdd(sat);
  };

  const categories = [...new Set(PRESET_SATELLITES.map((p) => p.category))];

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3 p-3">
      {/* Tab selector */}
      <div className="tab-bar">
        <button
          type="button"
          className={`tab ${tab === 'tle' ? 'active' : ''}`}
          onClick={() => setTab('tle')}
        >
          TLE Input
        </button>
        <button
          type="button"
          className={`tab ${tab === 'keplerian' ? 'active' : ''}`}
          onClick={() => setTab('keplerian')}
        >
          Orbital Elements
        </button>
        <button
          type="button"
          className={`tab ${tab === 'presets' ? 'active' : ''}`}
          onClick={() => setTab('presets')}
        >
          ⚡ Presets
        </button>
      </div>

      {/* Preset quick-add */}
      {tab === 'presets' && (
        <div className="flex flex-col gap-3">
          <div className="text-[10px] text-slate-500">
            Quick-add popular satellites. TLEs are approximate — paste current TLEs from{' '}
            <span className="text-cyan-400">celestrak.org</span> for accurate tracking.
          </div>
          {error && (
            <div className="text-amber-400 text-xs bg-amber-900/20 border border-amber-500/20 rounded p-2">
              {error}
            </div>
          )}
          {categories.map((cat) => (
            <div key={cat}>
              <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
                {cat}
              </div>
              {PRESET_SATELLITES.filter((p) => p.category === cat).map((preset) => {
                const alreadyAdded = existing.some((s) => s.name === preset.name);
                return (
                  <div
                    key={preset.name}
                    className="flex items-center gap-2 py-1.5 px-2 rounded hover:bg-white/5 cursor-pointer group"
                    onClick={() => !alreadyAdded && handleAddPreset(preset)}
                  >
                    <div
                      className="w-2 h-2 rounded-full flex-shrink-0"
                      style={{ background: preset.color, boxShadow: `0 0 4px ${preset.color}` }}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-slate-200">{preset.name}</div>
                      <div className="text-[10px] text-slate-500 truncate">{preset.notes}</div>
                    </div>
                    {alreadyAdded ? (
                      <span className="text-[10px] text-green-500">✓</span>
                    ) : (
                      <span className="text-[10px] text-cyan-400 opacity-0 group-hover:opacity-100">+ Add</span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* Common fields — only for TLE and Keplerian tabs */}
      {(tab === 'tle' || tab === 'keplerian') && (
        <>
          <div className="flex gap-2">
            <div className="flex-1">
              <label className="block text-xs text-slate-400 mb-1">Satellite Name</label>
              <input
                className="dark-input"
                placeholder="e.g. ISS (ZARYA)"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Color</label>
              <div className="flex gap-1 flex-wrap w-28">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    style={{ background: c, border: c === color ? '2px solid white' : '2px solid transparent' }}
                    className="w-5 h-5 rounded-full transition-all hover:scale-110"
                  />
                ))}
              </div>
            </div>
          </div>

          {/* TLE input */}
          {tab === 'tle' && (
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                TLE Data{' '}
                <span className="text-slate-500">(paste 2 or 3 lines from Celestrak)</span>
              </label>
              <textarea
                className="dark-input"
                rows={4}
                placeholder={`ISS (ZARYA)\n1 25544U 98067A   24001.50000000  .00010000  00000-0  17000-3 0  9999\n2 25544  51.6419 208.9163 0007417  87.6813 272.5350 15.49999999435779`}
                value={tleRaw}
                onChange={(e) => handleTLEChange(e.target.value)}
              />
            </div>
          )}

          {/* Keplerian elements */}
          {tab === 'keplerian' && (
            <div className="grid grid-cols-2 gap-2">
              {[
                { key: 'semiMajorAxis', label: 'Semi-major axis (km)', step: '1' },
                { key: 'eccentricity', label: 'Eccentricity', step: '0.001' },
                { key: 'inclination', label: 'Inclination (°)', step: '0.1' },
                { key: 'raan', label: 'RAAN (°)', step: '0.1' },
                { key: 'argumentOfPerigee', label: 'Arg. Perigee (°)', step: '0.1' },
                { key: 'meanAnomaly', label: 'Mean Anomaly (°)', step: '0.1' },
              ].map(({ key, label, step }) => (
                <div key={key}>
                  <label className="block text-xs text-slate-400 mb-1">{label}</label>
                  <input
                    type="number"
                    step={step}
                    className="dark-input"
                    value={elements[key as keyof OrbitalElements] as number}
                    onChange={(e) => updateEl(key as keyof OrbitalElements, e.target.value)}
                  />
                </div>
              ))}
              <div className="col-span-2">
                <label className="block text-xs text-slate-400 mb-1">Epoch (UTC)</label>
                <input
                  type="datetime-local"
                  step="1"
                  className="dark-input"
                  value={elements.epoch.slice(0, 19)}
                  onChange={(e) => {
                    // The input shows UTC, so parse it as UTC (append 'Z'); ignore
                    // empty/partial values instead of throwing on an invalid Date.
                    const ms = Date.parse(`${e.target.value}Z`);
                    if (!Number.isNaN(ms)) updateEl('epoch', new Date(ms).toISOString());
                  }}
                />
              </div>
            </div>
          )}

          {/* Notes */}
          <div>
            <label className="block text-xs text-slate-400 mb-1">Notes (optional)</label>
            <input
              className="dark-input"
              placeholder="Uplink 145.825 MHz, Downlink 437.550 MHz"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {error && (
            <div className="text-red-400 text-xs bg-red-900/20 border border-red-500/20 rounded p-2">
              {error}
            </div>
          )}

          <button type="submit" className="btn-primary">
            + Add Satellite
          </button>
        </>
      )}
    </form>
  );
}
