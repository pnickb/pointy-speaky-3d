import React, { memo, useEffect, useRef } from 'react';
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
import { splitGroundTrack } from '../utils/propagator';
import SatelliteCanvasLayer from './SatelliteCanvasLayer';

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
  onSelect?: (id: string) => void;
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
  selectedId,
  selectedPos,
  shouldFocus,
}: {
  selectedId: string | null;
  selectedPos: { lat: number; lon: number } | null;
  shouldFocus: boolean;
}) {
  const map = useMap();
  const prevSelectedIdRef = useRef<string | null>(null);

  useEffect(() => {
    const isSelectionChange = selectedId !== prevSelectedIdRef.current;
    if (isSelectionChange && selectedPos && shouldFocus) {
      const target = L.latLng(selectedPos.lat, selectedPos.lon);
      const alreadyVisible = map.getBounds().contains(target);
      if (!alreadyVisible) {
        map.panTo([selectedPos.lat, selectedPos.lon], { animate: true, duration: 0.8 });
      }
    }
    prevSelectedIdRef.current = selectedId;
  }, [selectedId, selectedPos, shouldFocus, map]);

  return null;
}

function SatelliteMap({
  satellites,
  selectedId,
  observer,
  groundTracks,
  currentPositions,
  onSelect,
}: Props) {
  const selectedPos = selectedId ? currentPositions[selectedId] : null;
  const selectedSat = selectedId ? satellites.find((sat) => sat.id === selectedId) ?? null : null;
  const shouldFocusSelected = selectedSat?.showLocation === true;

  return (
    <MapContainer
      center={[20, 0]}
      zoom={2}
      minZoom={1}
      maxZoom={8}
      style={{ height: '100%', width: '100%' }}
      worldCopyJump={false}
    >
      <TileLayer
        url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
        subdomains="abcd"
        noWrap={false}
        maxZoom={19}
      />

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

      {/* Canvas-based fast dot renderer — replaces per-satellite DOM Markers */}
      <SatelliteCanvasLayer
        satellites={satellites}
        positions={currentPositions}
        selectedId={selectedId}
        onSelect={onSelect}
      />

      {/* Ground tracks — only rendered for satellites that have the layer enabled */}
      {satellites
        .filter((s) => s.showGroundTrack === true)
        .map((sat) => {
          const track = groundTracks[sat.id] || [];
          const isSelected = sat.id === selectedId;
          const segments = splitGroundTrack(track);
          return segments.map((seg, i) => (
            <Polyline
              key={`track-${sat.id}-${i}`}
              positions={seg.map((p) => [p.lat, p.lon] as [number, number])}
              color={sat.color}
              weight={isSelected ? 2 : 1}
              opacity={isSelected ? 0.85 : 0.45}
              dashArray={isSelected ? undefined : '4 4'}
            />
          ));
        })}

      {/* Visibility circles — only for satellites that have the layer enabled */}
      {satellites
        .filter((s) => s.showVisibilityCircle === true)
        .map((sat) => {
          const pos = currentPositions[sat.id];
          if (!pos) return null;
          const footprintRadius =
            Math.sqrt(Math.max(0, (6378 + pos.alt) ** 2 - 6378 ** 2)) * 1000;
          return (
            <Circle
              key={`circle-${sat.id}`}
              center={[pos.lat, pos.lon]}
              radius={footprintRadius}
              color={sat.color}
              weight={1}
              opacity={0.5}
              fillOpacity={0.05}
            />
          );
        })}

      {/* Single DOM Marker only for the selected satellite — provides tooltip */}
      {selectedSat && selectedPos && selectedSat.showLocation === true && (
        <Marker
          position={[selectedPos.lat, selectedPos.lon]}
          icon={makeSatIcon(selectedSat.color, true)}
          zIndexOffset={1000}
        >
          <Tooltip direction="top" permanent={false}>
            <span style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: 11, color: selectedSat.color }}>
              🛰 {selectedSat.name}<br />
              {selectedPos.lat.toFixed(2)}°, {selectedPos.lon.toFixed(2)}°<br />
              Alt: {selectedPos.alt.toFixed(0)} km
            </span>
          </Tooltip>
        </Marker>
      )}

      <MapController
        selectedId={selectedId}
        selectedPos={selectedPos ? { lat: selectedPos.lat, lon: selectedPos.lon } : null}
        shouldFocus={shouldFocusSelected}
      />
    </MapContainer>
  );
}

export default memo(SatelliteMap);
