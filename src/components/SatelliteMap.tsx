import React, { memo, useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import type { StoredSatellite, Observer, GroundTrackPoint } from '../types/satellite';
import { splitGroundTrack } from '../utils/propagator';

interface Props {
  satellites: StoredSatellite[];
  selectedId: string | null;
  focusTargetId: string | null;
  observer: Observer;
  groundTracks: Record<string, GroundTrackPoint[]>;
  currentPositions: Record<string, { lat: number; lon: number; alt: number }>;
  onSelect?: (id: string) => void;
}

function SatelliteMap({
  satellites,
  selectedId,
  focusTargetId,
  observer,
  groundTracks,
  currentPositions,
  onSelect,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const dataSourceRef = useRef<Cesium.CustomDataSource | null>(null);
  const satEntitiesRef = useRef<Map<string, Cesium.Entity>>(new Map());
  const trackEntitiesRef = useRef<Map<string, Cesium.Entity>>(new Map());
  const trackPositionsCacheRef = useRef<Map<string, { trackRef: GroundTrackPoint[]; positions: Cesium.Cartesian3[] }>>(new Map());
  const circleEntitiesRef = useRef<Map<string, Cesium.Entity>>(new Map());
  const observerEntityRef = useRef<Cesium.Entity | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ─── Initialize Cesium viewer ───────────────────────────────────────────────
  useEffect(() => {
    setIsLoading(true);
    setError(null);

    if (!containerRef.current) {
      console.error('SatelliteMap: container ref not available');
      setError('Container not available');
      setIsLoading(false);
      return;
    }

    try {
      // Disable ion-dependent defaults; this app uses public OSM tiles only.
      Cesium.Ion.defaultAccessToken = '';
      const osm = new Cesium.OpenStreetMapImageryProvider({
        url: 'https://tile.openstreetmap.org/',
      });

      const viewer = new Cesium.Viewer(containerRef.current, {
        animation: false,
        baseLayerPicker: false,
        geocoder: false,
        homeButton: false,
        navigationHelpButton: false,
        fullscreenButton: false,
        infoBox: false,
        timeline: false,
        selectionIndicator: true,
        scene3DOnly: false,
        baseLayer: new Cesium.ImageryLayer(osm),
      } as any);

      viewer.imageryLayers.addImageryProvider(
        new Cesium.UrlTemplateImageryProvider({
          url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        })
      );

      // Configure lighting
      viewer.scene.globe.enableLighting = true;
      viewer.scene.globe.showGroundAtmosphere = true;

      // Create a custom data source for satellites
      const dataSource = new Cesium.CustomDataSource('satellites');
      viewer.dataSources.add(dataSource);

      viewerRef.current = viewer;
      dataSourceRef.current = dataSource;

      // ─── Handle entity clicks ───────────────────────────────────────────────────
      const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      handler.setInputAction((click: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        const picked = viewer.scene.pick(click.position);
        if (Cesium.defined(picked) && picked.id && 'satId' in picked.id) {
          const entity = picked.id as any;
          onSelect?.(entity.satId);
        }
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

      setIsLoading(false);

      // Cleanup
      return () => {
        handler.destroy();
        viewer.destroy();
        viewerRef.current = null;
        dataSourceRef.current = null;
        trackPositionsCacheRef.current.clear();
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Failed to initialize Cesium viewer:', err);
      setError(`Cesium failed: ${msg}`);
      setIsLoading(false);
    }
  }, [onSelect]);

  // ─── Update observer marker ────────────────────────────────────────────────────
  useEffect(() => {
    if (!dataSourceRef.current) return;

    const dataSource = dataSourceRef.current;

    // Remove old observer entity if exists
    if (observerEntityRef.current) {
      dataSource.entities.remove(observerEntityRef.current);
    }

    // Create observer position entity
    const observerEntity = new Cesium.Entity({
      position: Cesium.Cartesian3.fromDegrees(observer.longitude, observer.latitude, observer.altitude * 1000),
      point: {
        pixelSize: 10,
        color: Cesium.Color.fromCssColorString('#f59e0b'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
      },
      label: {
        text: observer.name || 'Observer',
        font: '12px monospace',
        fillColor: Cesium.Color.fromCssColorString('#f59e0b'),
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('rgba(10, 14, 26, 0.8)'),
        pixelOffset: new Cesium.Cartesian2(0, -15),
      },
    });

    dataSource.entities.add(observerEntity);
    observerEntityRef.current = observerEntity;
  }, [observer]);

  // ─── Update satellite entities ──────────────────────────────────────────────────
  useEffect(() => {
    if (!dataSourceRef.current) return;

    const dataSource = dataSourceRef.current;
    const currentSatIds = new Set(satellites.map((s) => s.id));

    // Remove satellites that no longer exist
    for (const [id, entity] of satEntitiesRef.current) {
      if (!currentSatIds.has(id)) {
        dataSource.entities.remove(entity);
        satEntitiesRef.current.delete(id);
      }
    }

    // Update or create satellite entities
    for (const sat of satellites) {
      const pos = currentPositions[sat.id];
      if (!pos) {
        // Satellite has no position yet, remove if exists
        if (satEntitiesRef.current.has(sat.id)) {
          const entity = satEntitiesRef.current.get(sat.id)!;
          dataSource.entities.remove(entity);
          satEntitiesRef.current.delete(sat.id);
        }
        continue;
      }

      const isSelected = sat.id === selectedId;
      const entityPosition = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, pos.alt * 1000);

      let entity = satEntitiesRef.current.get(sat.id);
      if (!entity) {
        // Create new satellite entity
        entity = new Cesium.Entity({
          satId: sat.id, // Custom property for click picking
          position: new Cesium.ConstantPositionProperty(entityPosition),
          point: {
            pixelSize: new Cesium.ConstantProperty(isSelected ? 10 : 6),
            color: new Cesium.ConstantProperty(Cesium.Color.fromCssColorString(sat.color)),
            outlineColor: new Cesium.ConstantProperty(isSelected ? Cesium.Color.WHITE : Cesium.Color.TRANSPARENT),
            outlineWidth: new Cesium.ConstantProperty(isSelected ? 2 : 0),
          },
          show: sat.showLocation === true,
        } as any);
        dataSource.entities.add(entity);
        satEntitiesRef.current.set(sat.id, entity);
      } else {
        // Update existing entity
        entity.position = new Cesium.ConstantPositionProperty(entityPosition);
        entity.show = sat.showLocation === true;
        if (entity.point) {
          (entity.point.pixelSize as any) = new Cesium.ConstantProperty(isSelected ? 10 : 6);
          (entity.point.outlineColor as any) = new Cesium.ConstantProperty(isSelected ? Cesium.Color.WHITE : Cesium.Color.TRANSPARENT);
          (entity.point.outlineWidth as any) = new Cesium.ConstantProperty(isSelected ? 2 : 0);
        }
      }
    }
  }, [satellites, selectedId, currentPositions]);

  // ─── Update ground tracks ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!dataSourceRef.current) return;

    const dataSource = dataSourceRef.current;
    const currentTrackIds = new Set(
      satellites.filter((s) => s.showGroundTrack === true).map((s) => s.id)
    );

    // Remove old tracks
    for (const [id, entity] of trackEntitiesRef.current) {
      if (!currentTrackIds.has(id)) {
        dataSource.entities.remove(entity);
        trackEntitiesRef.current.delete(id);
        trackPositionsCacheRef.current.delete(id);
      }
    }

    // Create/update ground tracks
    for (const sat of satellites) {
      if (sat.showGroundTrack !== true) {
        if (trackEntitiesRef.current.has(sat.id)) {
          const entity = trackEntitiesRef.current.get(sat.id)!;
          dataSource.entities.remove(entity);
          trackEntitiesRef.current.delete(sat.id);
          trackPositionsCacheRef.current.delete(sat.id);
        }
        continue;
      }

      const track = groundTracks[sat.id] || [];
      if (track.length === 0) continue;

      // Avoid recomputing Cartesian positions for unchanged tracks.
      const cached = trackPositionsCacheRef.current.get(sat.id);
      let positions: Cesium.Cartesian3[];
      if (cached && cached.trackRef === track) {
        positions = cached.positions;
      } else {
        const segments = splitGroundTrack(track);
        positions = segments
          .flat()
          .map((p) => Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.alt * 1000));
        trackPositionsCacheRef.current.set(sat.id, { trackRef: track, positions });
      }

      if (positions.length < 2) continue;

      const isSelected = sat.id === selectedId;
      let entity = trackEntitiesRef.current.get(sat.id);

      if (!entity) {
        entity = new Cesium.Entity({
          polyline: {
            positions,
            material: new Cesium.PolylineGlowMaterialProperty({
              glowPower: 0.2,
              color: Cesium.Color.fromCssColorString(sat.color),
            }),
            width: new Cesium.ConstantProperty(isSelected ? 2 : 1),
            clampToGround: true,
          },
        } as any);
        dataSource.entities.add(entity);
        trackEntitiesRef.current.set(sat.id, entity);
      } else if (entity.polyline) {
        (entity.polyline.positions as any) = positions;
        (entity.polyline.width as any) = new Cesium.ConstantProperty(isSelected ? 2 : 1);
      }
    }
  }, [satellites, groundTracks, selectedId]);

  // ─── Update visibility circles ──────────────────────────────────────────────────
  useEffect(() => {
    if (!dataSourceRef.current) return;

    const dataSource = dataSourceRef.current;
    const currentCircleIds = new Set(
      satellites.filter((s) => s.showVisibilityCircle === true).map((s) => s.id)
    );

    // Remove old circles
    for (const [id, entity] of circleEntitiesRef.current) {
      if (!currentCircleIds.has(id)) {
        dataSource.entities.remove(entity);
        circleEntitiesRef.current.delete(id);
      }
    }

    // Create/update visibility circles
    for (const sat of satellites) {
      if (sat.showVisibilityCircle !== true) {
        if (circleEntitiesRef.current.has(sat.id)) {
          const entity = circleEntitiesRef.current.get(sat.id)!;
          dataSource.entities.remove(entity);
          circleEntitiesRef.current.delete(sat.id);
        }
        continue;
      }

      const pos = currentPositions[sat.id];
      if (!pos) continue;

      // Footprint radius in km
      const footprintRadiusKm = Math.sqrt(Math.max(0, (6378 + pos.alt) ** 2 - 6378 ** 2));

      let entity = circleEntitiesRef.current.get(sat.id);

      if (!entity) {
        entity = new Cesium.Entity({
          position: new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, pos.alt * 1000)),
          ellipse: {
            semiMinorAxis: new Cesium.ConstantProperty(footprintRadiusKm * 1000),
            semiMajorAxis: new Cesium.ConstantProperty(footprintRadiusKm * 1000),
            material: new Cesium.ColorMaterialProperty(Cesium.Color.fromCssColorString(sat.color).withAlpha(0.2)),
            outline: true,
            outlineColor: new Cesium.ConstantProperty(Cesium.Color.fromCssColorString(sat.color)),
            outlineWidth: 1,
          },
        } as any);
        dataSource.entities.add(entity);
        circleEntitiesRef.current.set(sat.id, entity);
      } else if (entity.ellipse) {
        const radius = footprintRadiusKm * 1000;
        (entity.ellipse.semiMinorAxis as any) = new Cesium.ConstantProperty(radius);
        (entity.ellipse.semiMajorAxis as any) = new Cesium.ConstantProperty(radius);
        entity.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, pos.alt * 1000));
      }
    }
  }, [satellites, currentPositions, selectedId]);

  // ─── Auto-focus on the current focus target ─────────────────────────────────────
  useEffect(() => {
    if (!viewerRef.current || !focusTargetId) return;

    const viewer = viewerRef.current;
    const pos = currentPositions[focusTargetId];
    if (!pos) return;

    const target = Cesium.Cartesian3.fromDegrees(pos.lon, pos.lat, pos.alt * 1000 + 500000);

    viewer.camera.flyTo({
      destination: target,
      duration: 1,
      easingFunction: Cesium.EasingFunction.QUADRATIC_OUT,
    });
  }, [focusTargetId, currentPositions]);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        background: '#060912',
      }}
    >
      {isLoading && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          color: '#e2e8f0',
          fontSize: '14px',
          zIndex: 100,
        }}>
          Initializing Cesium viewer...
        </div>
      )}
      {error && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          color: '#ef4444',
          fontSize: '14px',
          zIndex: 100,
          textAlign: 'center',
        }}>
          <div>Error initializing map:</div>
          <div style={{ fontSize: '12px', marginTop: '8px' }}>{error}</div>
        </div>
      )}
    </div>
  );
}

export default memo(SatelliteMap);
