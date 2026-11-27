import React, { useEffect, useState } from 'react';
import type { Observer } from '../types/satellite';

interface Props {
  observer: Observer;
  onChange: (obs: Observer) => void;
}

type NumericKey = 'latitude' | 'longitude' | 'altitude' | 'minElevation' | 'radioFrequency';

/**
 * Numeric input that keeps its own text while the user edits, and only commits
 * finite values inside [min, max]. Empty or partial input ("", "-", "1e") never
 * reaches observer state, so NaN can't be persisted or sent to Cesium.
 */
function NumberField({
  label,
  value,
  step,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  step: string;
  min?: number;
  max?: number;
  onCommit: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));

  // Follow external changes (e.g. GPS button) unless the draft already means the same number.
  useEffect(() => {
    setText((prev) => (Number(prev) === value && prev.trim() !== '' ? prev : String(value)));
  }, [value]);

  const isValid = (n: number) =>
    Number.isFinite(n) && (min === undefined || n >= min) && (max === undefined || n <= max);

  const parsed = text.trim() === '' ? NaN : Number(text);
  const invalid = !isValid(parsed);

  return (
    <div>
      <label className="block text-xs text-slate-400 mb-1">{label}</label>
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        className="dark-input"
        style={invalid ? { borderColor: 'rgba(239,68,68,0.6)' } : undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = e.target.value.trim() === '' ? NaN : Number(e.target.value);
          if (isValid(n)) onCommit(n);
        }}
        onBlur={() => {
          if (invalid) setText(String(value));
        }}
      />
    </div>
  );
}

export default function ObserverForm({ observer, onChange }: Props) {
  const update = (key: NumericKey | 'name', val: string | number) => {
    onChange({ ...observer, [key]: val });
  };

  const useGPS = () => {
    if (!navigator.geolocation) {
      alert('Geolocation is not supported by your browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onChange({
          ...observer,
          latitude: parseFloat(pos.coords.latitude.toFixed(6)),
          longitude: parseFloat(pos.coords.longitude.toFixed(6)),
          altitude: pos.coords.altitude ?? observer.altitude,
          name: observer.name || 'My Location',
        });
      },
      (err) => alert(`GPS error: ${err.message}`)
    );
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      {/* Location name */}
      <div>
        <label className="block text-xs text-slate-400 mb-1">Location Name</label>
        <input
          className="dark-input"
          placeholder="e.g. Home QTH"
          value={observer.name || ''}
          onChange={(e) => update('name', e.target.value)}
        />
      </div>

      {/* Lat/lon */}
      <div className="grid grid-cols-2 gap-2">
        <NumberField
          label="Latitude (°)"
          step="0.0001"
          min={-90}
          max={90}
          value={observer.latitude}
          onCommit={(v) => update('latitude', v)}
        />
        <NumberField
          label="Longitude (°)"
          step="0.0001"
          min={-180}
          max={180}
          value={observer.longitude}
          onCommit={(v) => update('longitude', v)}
        />
      </div>

      {/* Altitude */}
      <div className="grid grid-cols-2 gap-2">
        <NumberField
          label="Altitude (m)"
          step="1"
          min={-500}
          max={10000}
          value={observer.altitude}
          onCommit={(v) => update('altitude', v)}
        />
        <NumberField
          label="Min. Elevation (°)"
          step="1"
          min={0}
          max={30}
          value={observer.minElevation}
          onCommit={(v) => update('minElevation', v)}
        />
      </div>

      {/* Radio frequency */}
      <div>
        <NumberField
          label="Radio Frequency (MHz)"
          step="0.001"
          min={0.001}
          value={observer.radioFrequency}
          onCommit={(v) => update('radioFrequency', v)}
        />
        <div className="text-[10px] text-slate-500 mt-0.5">Used for Doppler shift calculations</div>
      </div>

      {/* GPS button */}
      <button type="button" className="btn-secondary" onClick={useGPS}>
        📍 Use My GPS Location
      </button>
    </div>
  );
}
