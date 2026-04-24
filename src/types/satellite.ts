// Core satellite and orbital types

export interface OrbitalElements {
  /** Semi-major axis in km */
  semiMajorAxis: number;
  /** Eccentricity (0 = circular, <1 = elliptical) */
  eccentricity: number;
  /** Inclination in degrees */
  inclination: number;
  /** Right Ascension of the Ascending Node in degrees */
  raan: number;
  /** Argument of Perigee in degrees */
  argumentOfPerigee: number;
  /** Mean Anomaly at epoch in degrees */
  meanAnomaly: number;
  /** Epoch (ISO string) */
  epoch: string;
}

export interface TLEData {
  line1: string;
  line2: string;
}

export type SatelliteInputType = 'tle' | 'keplerian';

export interface StoredSatellite {
  id: string;
  name: string;
  type: SatelliteInputType;
  tle?: TLEData;
  elements?: OrbitalElements;
  notes?: string;
  color: string;
  /** Show current location marker (dot) on map */
  showLocation?: boolean;
  /** Show ground-track polyline on map */
  showGroundTrack?: boolean;
  /** Show visibility footprint circle when selected */
  showVisibilityCircle?: boolean;
  createdAt: string;
}

export interface Observer {
  latitude: number;   // degrees
  longitude: number;  // degrees
  altitude: number;   // meters above sea level
  name?: string;
  /** Minimum elevation angle for pass prediction in degrees */
  minElevation: number;
  /** Nominal radio frequency in MHz */
  radioFrequency: number;
}

export interface SatellitePosition {
  latitude: number;   // degrees
  longitude: number;  // degrees
  altitude: number;   // km
  velocity: number;   // km/s
  timestamp: Date;
  /** True if in Earth's shadow */
  inShadow: boolean;
}

export interface LookAngles {
  azimuth: number;    // degrees, 0=N clockwise
  elevation: number;  // degrees above horizon
  range: number;      // km
  rangeRate: number;  // km/s (positive = moving away)
}

export interface PassEvent {
  time: Date;
  azimuth: number;    // degrees
  elevation: number;  // degrees
}

export interface SatellitePass {
  rise: PassEvent;
  maxEl: PassEvent;
  set: PassEvent;
  maxElevation: number;  // degrees
  durationSeconds: number;
  /** True if satellite will be visually observable */
  isVisualPass: boolean;
  /** Doppler shift in Hz at rise (for configured frequency) */
  dopplerRise: number;
  /** Doppler shift in Hz at TCA */
  dopplerTCA: number;
  /** Doppler shift in Hz at set */
  dopplerSet: number;
}

export interface GroundTrackPoint {
  lat: number;
  lon: number;
  alt: number;
  timestamp: Date;
}

export interface AppState {
  satellites: StoredSatellite[];
  selectedSatelliteId: string | null;
  observer: Observer;
}
