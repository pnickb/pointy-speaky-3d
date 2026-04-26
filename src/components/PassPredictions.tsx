import React from 'react';
import type { SatellitePass } from '../types/satellite';
import { formatTimeInTimeZone, formatUtcOffsetLabel } from '../utils/timezone';

interface Props {
  passes: SatellitePass[];
  loading: boolean;
  onRefresh: () => void;
  observerTimeZone: string;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function formatAz(az: number): string {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const label = dirs[Math.round(az / 22.5) % 16];
  return `${az.toFixed(0)}° (${label})`;
}

function elClass(el: number): string {
  if (el >= 60) return 'text-green-400';
  if (el >= 30) return 'text-cyan-400';
  if (el >= 10) return 'text-amber-400';
  return 'text-slate-400';
}

export default function PassPredictions({ passes, loading, onRefresh, observerTimeZone }: Props) {
  const offsetLabel = formatUtcOffsetLabel(new Date(), observerTimeZone);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-24 text-slate-500 text-xs gap-2">
        <span className="live-dot" />
        Computing passes…
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
          Upcoming Passes (24 h, {offsetLabel})
        </span>
        <button className="btn-secondary text-xs py-0.5 px-2" onClick={onRefresh}>
          ↻ Refresh
        </button>
      </div>

      {passes.length === 0 ? (
        <div className="text-xs text-slate-500 text-center py-4">
          No passes found in the next 24 hours above minimum elevation.
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {passes.map((pass, idx) => (
            <div
              key={idx}
              className="border border-cyan-900/20 rounded-lg p-2 text-xs"
              style={{
                background: pass.isVisualPass
                  ? 'rgba(245,158,11,0.04)'
                  : 'rgba(15,22,40,0.5)',
              }}
            >
              {/* Header */}
              <div className="flex items-center gap-2 mb-1">
                <span className="font-semibold text-slate-200">Pass #{idx + 1}</span>
                <span className="badge bg-cyan-900/30 text-cyan-500">📡 RADIO</span>
                {pass.isVisualPass && (
                  <span className="badge bg-amber-900/40 text-amber-400">👁 VISUAL</span>
                )}
                <span className="ml-auto font-mono text-slate-300">
                  Max{' '}
                  <span className={`font-bold ${elClass(pass.maxElevation)}`}>
                    {pass.maxElevation.toFixed(1)}°
                  </span>
                </span>
              </div>

              {/* Times */}
              <div className="grid grid-cols-3 gap-1 text-[10px] mb-1">
                <div>
                  <div className="text-slate-500">AOS</div>
                  <div className="text-slate-300 font-mono">{formatTimeInTimeZone(pass.rise.time, observerTimeZone)}</div>
                  <div className="text-slate-500">{formatAz(pass.rise.azimuth)}</div>
                </div>
                <div>
                  <div className="text-slate-500">TCA</div>
                  <div className="text-slate-300 font-mono">{formatTimeInTimeZone(pass.maxEl.time, observerTimeZone)}</div>
                  <div className={elClass(pass.maxElevation)}>{pass.maxEl.elevation.toFixed(1)}° el</div>
                </div>
                <div>
                  <div className="text-slate-500">LOS</div>
                  <div className="text-slate-300 font-mono">{formatTimeInTimeZone(pass.set.time, observerTimeZone)}</div>
                  <div className="text-slate-500">{formatAz(pass.set.azimuth)}</div>
                </div>
              </div>

              {/* Duration + Doppler */}
              <div className="flex gap-3 text-[10px] text-slate-400 border-t border-cyan-900/15 pt-1">
                <span>⏱ {formatDuration(pass.durationSeconds)}</span>
                <span>
                  Doppler: {pass.dopplerRise >= 0 ? '+' : ''}{pass.dopplerRise.toFixed(0)} →{' '}
                  {pass.dopplerTCA >= 0 ? '+' : ''}{pass.dopplerTCA.toFixed(0)} →{' '}
                  {pass.dopplerSet >= 0 ? '+' : ''}{pass.dopplerSet.toFixed(0)} Hz
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
