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

/**
 * CCSDS OMM-like JSON fields used by CelesTrak and modern space data standards.
 * Numeric fields are normalized to numbers for direct use with satellite.js json2satrec.
 */
export interface OMMData {
  OBJECT_NAME: string;
  OBJECT_ID: string;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY: number;
  INCLINATION: number;
  RA_OF_ASC_NODE: number;
  ARG_OF_PERICENTER: number;
  MEAN_ANOMALY: number;
  EPHEMERIS_TYPE?: number;
  CLASSIFICATION_TYPE?: string;
  NORAD_CAT_ID: number;
  ELEMENT_SET_NO: number;
  REV_AT_EPOCH?: number;
  BSTAR: number;
  MEAN_MOTION_DOT: number;
  MEAN_MOTION_DDOT: number;
}

export type SatelliteInputType = 'tle' | 'omm' | 'keplerian';

export interface StoredSatellite {
  id: string;
  name: string;
  type: SatelliteInputType;
  tle?: TLEData;
  omm?: OMMData;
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

export interface SatelliteGroup {
  id: string;
  name: string;
  satelliteIds: string[];
  collapsed: boolean;
}

export interface AppState {
  satellites: StoredSatellite[];
  selectedSatelliteId: string | null;
  observer: Observer;
}
