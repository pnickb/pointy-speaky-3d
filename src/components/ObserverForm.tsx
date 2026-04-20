import React from 'react';
import type { Observer } from '../types/satellite';

interface Props {
  observer: Observer;
  onChange: (obs: Observer) => void;
}

export default function ObserverForm({ observer, onChange }: Props) {
  const update = (key: keyof Observer, val: string | number) => {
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
        <div>
          <label className="block text-xs text-slate-400 mb-1">Latitude (°)</label>
          <input
            type="number"
            step="0.0001"
            min="-90"
            max="90"
            className="dark-input"
            value={observer.latitude}
            onChange={(e) => update('latitude', parseFloat(e.target.value))}
          />
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Longitude (°)</label>
          <input
            type="number"
            step="0.0001"
            min="-180"
            max="180"
            className="dark-input"
            value={observer.longitude}
            onChange={(e) => update('longitude', parseFloat(e.target.value))}
          />
        </div>
      </div>

      {/* Altitude */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-xs text-slate-400 mb-1">Altitude (m)</label>
          <input
            type="number"
            step="1"
            className="dark-input"
            value={observer.altitude}
            onChange={(e) => update('altitude', parseFloat(e.target.value) || 0)}
          />
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Min. Elevation (°)</label>
          <input
            type="number"
            step="1"
            min="0"
            max="30"
            className="dark-input"
            value={observer.minElevation}
            onChange={(e) => update('minElevation', parseFloat(e.target.value) || 0)}
          />
        </div>
      </div>

      {/* Radio frequency */}
      <div>
        <label className="block text-xs text-slate-400 mb-1">Radio Frequency (MHz)</label>
        <input
          type="number"
          step="0.001"
          className="dark-input"
          value={observer.radioFrequency}
          onChange={(e) => update('radioFrequency', parseFloat(e.target.value) || 145.8)}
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
