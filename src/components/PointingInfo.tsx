import React from 'react';
import type { LookAngles, StoredSatellite } from '../types/satellite';
import { dopplerShift } from '../utils/propagator';

interface Props {
  satName: string;
  satColor: string;
  lookAngles: LookAngles | null;
  position: { lat: number; lon: number; alt: number; velocity: number; inShadow: boolean } | null;
  radioFrequency: number;
  isVisible: boolean;
  selectedSat?: StoredSatellite | null;
  isFocused?: boolean;
  onToggleLayer?: (id: string, layer: 'location' | 'groundTrack' | 'orbit' | 'visibilityCircle') => void;
  onToggleFocus?: (id: string) => void;
}

function CompassRose({ azimuth, elevation }: { azimuth: number; elevation: number }) {
  const size = 120;
  const cx = size / 2;
  const cy = size / 2;
  const r = 50;

  // Needle direction
  const az = (azimuth * Math.PI) / 180;
  const nx = cx + r * 0.8 * Math.sin(az);
  const ny = cy - r * 0.8 * Math.cos(az);

  // Elevation arc: 0° = edge, 90° = center
  const elRad = (elevation * Math.PI) / 180;
  const elDist = r * (1 - elRad / (Math.PI / 2));
  const ex = cx + elDist * Math.sin(az);
  const ey = cy - elDist * Math.cos(az);

  const cardinals = [
    { label: 'N', angle: 0 },
    { label: 'E', angle: 90 },
    { label: 'S', angle: 180 },
    { label: 'W', angle: 270 },
  ];

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {/* Rings */}
      {[1, 0.67, 0.33].map((frac, i) => (
        <circle
          key={i}
          cx={cx}
          cy={cy}
          r={r * frac}
          fill="none"
          stroke="rgba(34,211,238,0.15)"
          strokeWidth="1"
        />
      ))}
      {/* Tick marks */}
      {Array.from({ length: 36 }).map((_, i) => {
        const a = (i * 10 * Math.PI) / 180;
        const len = i % 9 === 0 ? 6 : 3;
        return (
          <line
            key={i}
            x1={cx + (r - len) * Math.sin(a)}
            y1={cy - (r - len) * Math.cos(a)}
            x2={cx + r * Math.sin(a)}
            y2={cy - r * Math.cos(a)}
            stroke="rgba(34,211,238,0.3)"
            strokeWidth="1"
          />
        );
      })}
      {/* Cardinal labels */}
      {cardinals.map(({ label, angle }) => {
        const a = (angle * Math.PI) / 180;
        return (
          <text
            key={label}
            x={cx + (r + 8) * Math.sin(a)}
            y={cy - (r + 8) * Math.cos(a) + 4}
            textAnchor="middle"
            fill="rgba(34,211,238,0.7)"
            fontSize="9"
            fontFamily="JetBrains Mono, monospace"
          >
            {label}
          </text>
        );
      })}
      {/* Azimuth needle */}
      <line
        x1={cx}
        y1={cy}
        x2={nx}
        y2={ny}
        stroke="#22d3ee"
        strokeWidth="2"
        strokeLinecap="round"
        className="compass-needle"
      />
      {/* Elevation dot */}
      <circle cx={ex} cy={ey} r="4" fill="#f59e0b" opacity="0.9" />
      <circle cx={cx} cy={cy} r="3" fill="rgba(34,211,238,0.5)" />
    </svg>
  );
}

function InfoRow({
  label,
  value,
  unit,
  highlight,
}: {
  label: string;
  value: string;
  unit?: string;
  highlight?: boolean;
}) {
  return (
    <div className="flex justify-between items-baseline py-0.5">
      <span className="text-xs text-slate-400">{label}</span>
      <span
        className={`font-mono text-xs ${highlight ? 'text-cyan-400' : 'text-slate-200'}`}
      >
        {value}
        {unit && <span className="text-slate-500 ml-0.5">{unit}</span>}
      </span>
    </div>
  );
}

function Toggle({
  label,
  enabled,
  onClick,
}: {
  label: string;
  enabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="flex items-center gap-1 cursor-pointer flex-shrink-0"
      onClick={onClick}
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

export default function PointingInfo({
  satName,
  satColor,
  lookAngles,
  position,
  radioFrequency,
  isVisible,
  selectedSat,
  isFocused,
  onToggleLayer,
  onToggleFocus,
}: Props) {
  if (!lookAngles || !position) {
    return (
      <div className="flex items-center justify-center h-32 text-slate-500 text-xs">
        Select a satellite to see pointing info
      </div>
    );
  }

  const doppler = dopplerShift(lookAngles.rangeRate, radioFrequency);
  const tunedFreq = radioFrequency + doppler / 1e6;
  const aboveHorizon = lookAngles.elevation > 0;

  const compassLabel = (az: number) => {
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round(az / 22.5) % 16];
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Satellite name + status */}
      <div className="flex items-center gap-2">
        <div
          className="w-2.5 h-2.5 rounded-full flex-shrink-0"
          style={{ background: satColor, boxShadow: `0 0 6px ${satColor}` }}
        />
        <span className="text-sm font-semibold text-slate-200 truncate">{satName}</span>
        <div className="flex gap-1 ml-auto">
          {aboveHorizon ? (
            <span className="badge bg-green-900/40 text-green-400">ABOVE HORIZON</span>
          ) : (
            <span className="badge bg-slate-800 text-slate-500">BELOW HORIZON</span>
          )}
          {isVisible && (
            <span className="badge bg-amber-900/40 text-amber-400 blink">VISUAL</span>
          )}
        </div>
      </div>

      {/* Layer toggles for selected satellite */}
      {selectedSat && onToggleLayer && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-cyan-900/20 rounded-lg px-3 py-2">
          <span className="text-[10px] text-slate-400 uppercase tracking-wider mr-1">Display</span>
          <Toggle
            label="Loc"
            enabled={selectedSat.showLocation === true}
            onClick={() => onToggleLayer(selectedSat.id, 'location')}
          />
          <Toggle
            label="Track"
            enabled={selectedSat.showGroundTrack === true}
            onClick={() => onToggleLayer(selectedSat.id, 'groundTrack')}
          />
          <Toggle
            label="Orbit"
            enabled={selectedSat.showOrbit === true}
            onClick={() => onToggleLayer(selectedSat.id, 'orbit')}
          />
          <Toggle
            label="Circle"
            enabled={selectedSat.showVisibilityCircle === true}
            onClick={() => onToggleLayer(selectedSat.id, 'visibilityCircle')}
          />
          <Toggle
            label="Focus"
            enabled={isFocused === true}
            onClick={() => onToggleFocus?.(selectedSat.id)}
          />
        </div>
      )}

      {/* Compass + elevation */}
      <div className="flex items-center gap-3">
        <CompassRose azimuth={lookAngles.azimuth} elevation={lookAngles.elevation} />
        <div className="flex-1 flex flex-col gap-1">
          <InfoRow label="Azimuth" value={`${lookAngles.azimuth.toFixed(1)}°`} unit={compassLabel(lookAngles.azimuth)} highlight={aboveHorizon} />
          <InfoRow label="Elevation" value={`${lookAngles.elevation.toFixed(1)}°`} highlight={aboveHorizon} />
          <InfoRow label="Range" value={lookAngles.range.toFixed(0)} unit="km" />
          <InfoRow label="Range rate" value={(lookAngles.rangeRate >= 0 ? '+' : '') + lookAngles.rangeRate.toFixed(3)} unit="km/s" />
        </div>
      </div>

      {/* Satellite state */}
      <div className="border border-cyan-900/20 rounded-lg p-2">
        <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">Satellite State</div>
        <InfoRow label="Latitude" value={`${position.lat.toFixed(4)}°`} />
        <InfoRow label="Longitude" value={`${position.lon.toFixed(4)}°`} />
        <InfoRow label="Altitude" value={position.alt.toFixed(1)} unit="km" highlight />
        <InfoRow label="Velocity" value={position.velocity.toFixed(3)} unit="km/s" />
        <InfoRow label="Shadow" value={position.inShadow ? 'In Eclipse' : 'Sunlit'} highlight={!position.inShadow} />
      </div>

      {/* Doppler */}
      <div className="border border-cyan-900/20 rounded-lg p-2">
        <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">Doppler Correction</div>
        <InfoRow label="Nominal freq." value={radioFrequency.toFixed(3)} unit="MHz" />
        <InfoRow label="Shift" value={(doppler >= 0 ? '+' : '') + doppler.toFixed(0)} unit="Hz" highlight={Math.abs(doppler) > 100} />
        <InfoRow label="Tune to" value={tunedFreq.toFixed(6)} unit="MHz" highlight />
        <div className="text-[10px] text-slate-500 mt-1">
          {lookAngles.rangeRate < 0
            ? '▲ Approaching — frequency shifted up'
            : '▼ Receding — frequency shifted down'}
        </div>
      </div>
    </div>
  );
}
