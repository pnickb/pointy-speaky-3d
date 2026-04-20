import React, { useEffect, useRef } from 'react';
import {
  MapContainer,
  TileLayer,
  Polyline,
  Marker,
  Circle,
  Tooltip,
  useMap,
} from 'react-leaflet';
import L from 'leaflet';
import type { StoredSatellite, Observer, GroundTrackPoint } from '../types/satellite';
import { getSatellitePosition, splitGroundTrack } from '../utils/propagator';

// Fix Leaflet default icon path issue with Vite
delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});

interface Props {
  satellites: StoredSatellite[];
  selectedId: string | null;
  observer: Observer;
  groundTracks: Record<string, GroundTrackPoint[]>;
  currentPositions: Record<string, { lat: number; lon: number; alt: number }>;
}

function makeSatIcon(color: string, selected: boolean) {
  const size = selected ? 18 : 14;
  const glow = selected ? `box-shadow: 0 0 8px ${color};` : '';
  return L.divIcon({
    className: '',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<div style="
      width:${size}px;height:${size}px;border-radius:50%;
      background:${color};
      border:2px solid rgba(255,255,255,0.6);
      ${glow}
    "></div>`,
  });
}

function makeObserverIcon() {
  return L.divIcon({
    className: '',
    iconSize: [20, 20],
    iconAnchor: [10, 10],
    html: `<div style="
      width:20px;height:20px;
      border:2px solid #f59e0b;
      border-radius:50%;
      background:rgba(245,158,11,0.25);
      box-shadow:0 0 8px #f59e0b;
    "></div>`,
  });
}

/** Auto-pan to selected satellite when it changes */
function MapController({
  selectedPos,
}: {
  selectedPos: { lat: number; lon: number } | null;
}) {
  const map = useMap();
  const prevSelectedRef = useRef<string | null>(null);
  const selKey = selectedPos ? `${selectedPos.lat},${selectedPos.lon}` : null;

  useEffect(() => {
    if (selectedPos && selKey !== prevSelectedRef.current) {
      map.panTo([selectedPos.lat, selectedPos.lon], { animate: true, duration: 0.8 });
      prevSelectedRef.current = selKey;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey]);

  return null;
}

export default function SatelliteMap({
  satellites,
  selectedId,
  observer,
  groundTracks,
  currentPositions,
}: Props) {
  const selectedPos = selectedId ? currentPositions[selectedId] : null;

  return (
    <MapContainer
      center={[20, 0]}
      zoom={2}
      minZoom={1}
      maxZoom={8}
      style={{ height: '100%', width: '100%' }}
      worldCopyJump={false}
    >
      {/* Dark basemap from ESRI */}
      <TileLayer
        url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
        attribution='Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ'
        maxZoom={16}
      />

      {/* Fallback — CartoDB Dark */}
      {/* In case ESRI fails, CartoDB DarkMatter is a reliable alternative */}

      {/* Observer marker */}
      <Marker
        position={[observer.latitude, observer.longitude]}
        icon={makeObserverIcon()}
      >
        <Tooltip permanent={false} direction="top">
          <span style={{ color: '#f59e0b', fontFamily: 'monospace', fontSize: 12 }}>
            📡 {observer.name || 'Observer'}
            <br />
            {observer.latitude.toFixed(4)}° {observer.longitude.toFixed(4)}°
          </span>
        </Tooltip>
      </Marker>

      {/* Per-satellite ground track and position */}
      {satellites.map((sat) => {
        const track = groundTracks[sat.id] || [];
        const pos = currentPositions[sat.id];
        const isSelected = sat.id === selectedId;
        const segments = splitGroundTrack(track);

        // Satellite footprint radius (km) → visibility circle
        const footprintRadius = pos
          ? Math.sqrt(
              Math.max(0, (6378 + pos.alt) ** 2 - 6378 ** 2)
            ) * 1000 // meters
          : 0;

        return (
          <React.Fragment key={sat.id}>
            {/* Ground track segments */}
            {segments.map((seg, i) => (
              <Polyline
                key={`track-${sat.id}-${i}`}
                positions={seg.map((p) => [p.lat, p.lon])}
                color={sat.color}
                weight={isSelected ? 2 : 1}
                opacity={isSelected ? 0.85 : 0.45}
                dashArray={isSelected ? undefined : '4 4'}
              />
            ))}

            {/* Footprint circle */}
            {pos && isSelected && footprintRadius > 0 && (
              <Circle
                center={[pos.lat, pos.lon]}
                radius={footprintRadius}
                color={sat.color}
                weight={1}
                opacity={0.5}
                fillOpacity={0.05}
              />
            )}

            {/* Current position marker */}
            {pos && (
              <Marker
                position={[pos.lat, pos.lon]}
                icon={makeSatIcon(sat.color, isSelected)}
                zIndexOffset={isSelected ? 1000 : 0}
              >
                <Tooltip direction="top">
                  <span
                    style={{
                      fontFamily: 'JetBrains Mono, monospace',
                      fontSize: 11,
                      color: sat.color,
                    }}
                  >
                    🛰 {sat.name}
                    <br />
                    {pos.lat.toFixed(2)}°, {pos.lon.toFixed(2)}°
                    <br />
                    Alt: {pos.alt.toFixed(0)} km
                  </span>
                </Tooltip>
              </Marker>
            )}
          </React.Fragment>
        );
      })}

      <MapController selectedPos={selectedPos ? { lat: selectedPos.lat, lon: selectedPos.lon } : null} />
    </MapContainer>
  );
}
