/**
 * Orbital mechanics utilities.
 *
 * Supports two propagation modes:
 *   1. TLE / SGP4 via satellite.js
 *   2. Classical Keplerian elements with J2 secular perturbations
 */

import type { EciVec3, OMMJsonObjectV3, PositionAndVelocity, SatRec } from '../vendor/satellite-pure';
import { json2satrec, twoline2satrec, propagate } from '../vendor/satellite-pure';
import type {
  OrbitalElements,
  SatellitePosition,
  GroundTrackPoint,
  StoredSatellite,
} from '../types/satellite';

const satrecCache = new WeakMap<StoredSatellite, SatRec | null>();

// ─── Physical constants ────────────────────────────────────────────────────────
const MU = 398600.4418;       // km³/s²  — Earth gravitational parameter
const RE = 6378.137;          // km      — Earth equatorial radius
const F = 1 / 298.257223563;  // flattening
const J2 = 1.08263e-3;        // J2 coefficient
const OMEGA_E = 7.2921150e-5; // rad/s   — Earth rotation rate
const C = 299792.458;         // km/s    — speed of light

// ─── Helper math ──────────────────────────────────────────────────────────────
export const deg2rad = (d: number) => (d * Math.PI) / 180;
export const rad2deg = (r: number) => (r * 180) / Math.PI;

/** Wrap angle to [0, 2π) */
const wrap2pi = (r: number) => ((r % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

// ─── GMST ─────────────────────────────────────────────────────────────────────
/** Compute Greenwich Mean Sidereal Time (radians) for a given Date */
export function gmstRad(date: Date): number {
  const JD = 2440587.5 + date.getTime() / 86400000;
  const T = (JD - 2451545.0) / 36525;
  let gmst =
    280.46061837 +
    360.98564736629 * (JD - 2451545.0) +
    0.000387933 * T * T -
    (T * T * T) / 38710000;
  return wrap2pi(deg2rad(gmst));
}

// ─── Kepler solver ────────────────────────────────────────────────────────────
/** Solve Kepler's equation M = E − e·sin(E) for E (Newton-Raphson) */
function solveKepler(M: number, e: number): number {
  let E = M;
  for (let i = 0; i < 100; i++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-12) break;
  }
  return E;
}

// ─── Keplerian + J2 propagation ───────────────────────────────────────────────
/**
 * Propagate classical orbital elements to a given date using the J2 secular
 * perturbation model. Returns ECI position (km) and velocity (km/s).
 */
function propagateKeplerian(
  elements: OrbitalElements,
  date: Date
): { posEci: [number, number, number]; velEci: [number, number, number] } {
  const a = elements.semiMajorAxis;
  const e = elements.eccentricity;
  const i = deg2rad(elements.inclination);
  const RAAN0 = deg2rad(elements.raan);
  const omega0 = deg2rad(elements.argumentOfPerigee);
  const M0 = deg2rad(elements.meanAnomaly);
  const epoch = new Date(elements.epoch);

  const dt = (date.getTime() - epoch.getTime()) / 1000; // seconds

  // Mean motion
  const n = Math.sqrt(MU / (a * a * a));

  // J2 secular drift rates
  const p = a * (1 - e * e);
  const factor = -1.5 * n * J2 * (RE / p) ** 2;
  const raanDot = factor * Math.cos(i);
  const omegaDot = -0.5 * factor * (5 * Math.cos(i) ** 2 - 1);

  // Updated elements
  const RAAN = RAAN0 + raanDot * dt;
  const omega = omega0 + omegaDot * dt;
  const M = M0 + n * dt;

  // Solve Kepler
  const E = solveKepler(M, e);

  // True anomaly
  const cosE = Math.cos(E);
  const sinE = Math.sin(E);
  const sqrtE = Math.sqrt(1 - e * e);
  const nu = Math.atan2(sqrtE * sinE, cosE - e);

  // Radial distance and derivatives
  const r = a * (1 - e * cosE);
  const rdot = (Math.sqrt(MU * a) / r) * e * sinE;
  const rvdot = Math.sqrt(MU * p) / r;

  // Perifocal coordinates
  const cosNu = Math.cos(nu);
  const sinNu = Math.sin(nu);
  const xPf = r * cosNu;
  const yPf = r * sinNu;
  const vxPf = rdot * cosNu - rvdot * sinNu;
  const vyPf = rdot * sinNu + rvdot * cosNu;

  // Rotation matrix: perifocal → ECI
  const cosO = Math.cos(RAAN);
  const sinO = Math.sin(RAAN);
  const cosI = Math.cos(i);
  const sinI = Math.sin(i);
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);

  const Px = cosO * cosW - sinO * sinW * cosI;
  const Py = sinO * cosW + cosO * sinW * cosI;
  const Pz = sinW * sinI;
  const Qx = -cosO * sinW - sinO * cosW * cosI;
  const Qy = -sinO * sinW + cosO * cosW * cosI;
  const Qz = cosW * sinI;

  return {
    posEci: [
      Px * xPf + Qx * yPf,
      Py * xPf + Qy * yPf,
      Pz * xPf + Qz * yPf,
    ],
    velEci: [
      Px * vxPf + Qx * vyPf,
      Py * vxPf + Qy * vyPf,
      Pz * vxPf + Qz * vyPf,
    ],
  };
}

// ─── ECI → ECEF → Geodetic ────────────────────────────────────────────────────
function eciToEcef(
  posEci: [number, number, number],
  gmst: number
): [number, number, number] {
  const c = Math.cos(gmst);
  const s = Math.sin(gmst);
  return [
    posEci[0] * c + posEci[1] * s,
    -posEci[0] * s + posEci[1] * c,
    posEci[2],
  ];
}

/**
 * Convert ECEF (km) to geodetic lat/lon/alt using Bowring's method.
 * Returns { lat, lon } in degrees, alt in km.
 */
function ecefToGeodetic(ecef: [number, number, number]): {
  lat: number;
  lon: number;
  alt: number;
} {
  const [x, y, z] = ecef;
  const lon = rad2deg(Math.atan2(y, x));
  const p = Math.sqrt(x * x + y * y);
  const b = RE * (1 - F);
  const e2 = 1 - (b / RE) ** 2;
  const ep2 = (RE / b) ** 2 - 1;
  const theta = Math.atan2(z * RE, p * b);
  const lat = Math.atan2(
    z + ep2 * b * Math.sin(theta) ** 3,
    p - e2 * RE * Math.cos(theta) ** 3
  );
  const sinLat = Math.sin(lat);
  const N = RE / Math.sqrt(1 - e2 * sinLat * sinLat);
  const alt = p / Math.cos(lat) - N;
  return { lat: rad2deg(lat), lon, alt };
}

// ─── Sun position (simplified) ────────────────────────────────────────────────
/**
 * Approximate ECI position of the Sun (km) using a low-precision formula.
 */
export function sunEci(date: Date): [number, number, number] {
  const JD = 2440587.5 + date.getTime() / 86400000;
  const n = JD - 2451545.0;
  const L = deg2rad(280.46 + 0.9856474 * n);
  const g = deg2rad(357.528 + 0.9856003 * n);
  const lambda = L + deg2rad(1.915) * Math.sin(g) + deg2rad(0.02) * Math.sin(2 * g);
  const eps = deg2rad(23.439 - 0.0000004 * n);
  const R = 149597870.7; // km — 1 AU
  return [
    R * Math.cos(lambda),
    R * Math.cos(eps) * Math.sin(lambda),
    R * Math.sin(eps) * Math.sin(lambda),
  ];
}

/**
 * Returns true if the satellite (ECI pos in km) is in Earth's shadow.
 * Uses a cylindrical shadow model.
 */
export function inEarthShadow(
  satEci: [number, number, number],
  sunEciPos: [number, number, number]
): boolean {
  // Direction to sun (unit vector)
  const sunMag = Math.sqrt(sunEciPos[0] ** 2 + sunEciPos[1] ** 2 + sunEciPos[2] ** 2);
  const sunDir: [number, number, number] = [
    sunEciPos[0] / sunMag,
    sunEciPos[1] / sunMag,
    sunEciPos[2] / sunMag,
  ];
  // Project satellite onto sun direction
  const dot = satEci[0] * sunDir[0] + satEci[1] * sunDir[1] + satEci[2] * sunDir[2];
  if (dot > 0) return false; // Satellite on sun side
  // Perpendicular distance from satellite to sun-Earth axis
  const perpSq =
    (satEci[0] - dot * sunDir[0]) ** 2 +
    (satEci[1] - dot * sunDir[1]) ** 2 +
    (satEci[2] - dot * sunDir[2]) ** 2;
  return perpSq < RE * RE;
}

// ─── Public propagation API ───────────────────────────────────────────────────

function satrecFromStoredSatellite(sat: StoredSatellite): SatRec | null {
  const cached = satrecCache.get(sat);
  if (cached !== undefined) return cached;

  if (sat.type === 'tle' && sat.tle) {
    const satrec = twoline2satrec(sat.tle.line1, sat.tle.line2);
    satrecCache.set(sat, satrec);
    return satrec;
  }

  if (sat.type === 'omm' && sat.omm) {
    try {
      const satrec = json2satrec(sat.omm as OMMJsonObjectV3);
      satrecCache.set(sat, satrec);
      return satrec;
    } catch {
      if (sat.tle) {
        const satrec = twoline2satrec(sat.tle.line1, sat.tle.line2);
        satrecCache.set(sat, satrec);
        return satrec;
      }
    }
  }

  satrecCache.set(sat, null);
  return null;
}

/** Get ECI position and velocity for a satellite at a given time */
export function getSatelliteEci(
  sat: StoredSatellite,
  date: Date
): { posEci: [number, number, number]; velEci: [number, number, number] } | null {
  const satrec = satrecFromStoredSatellite(sat);
  if (satrec) {
    const result = propagate(satrec, date) as
      | PositionAndVelocity
      | null
      | undefined;
    if (!result?.position || !result?.velocity || typeof result.position === 'boolean') return null;
    const pos = result.position as EciVec3<number>;
    const vel = result.velocity as EciVec3<number>;
    return {
      posEci: [pos.x, pos.y, pos.z],
      velEci: [vel.x, vel.y, vel.z],
    };
  }
  if (sat.type === 'keplerian' && sat.elements) {
    return propagateKeplerian(sat.elements, date);
  }
  return null;
}

/** Get geodetic position and derived info for a satellite at a given time */
export function getSatellitePosition(
  sat: StoredSatellite,
  date: Date
): SatellitePosition | null {
  const eciResult = getSatelliteEci(sat, date);
  if (!eciResult) return null;

  const { posEci, velEci } = eciResult;
  const gmst = gmstRad(date);
  const ecef = eciToEcef(posEci, gmst);
  const { lat, lon, alt } = ecefToGeodetic(ecef);

  const velocity = Math.sqrt(velEci[0] ** 2 + velEci[1] ** 2 + velEci[2] ** 2);
  const sun = sunEci(date);
  const inShadow = inEarthShadow(posEci, sun);

  return { latitude: lat, longitude: lon, altitude: alt, velocity, timestamp: date, inShadow };
}

/** Compute look angles (azimuth, elevation, range, range-rate) from observer to satellite */
export function getLookAngles(
  satPos: { posEci: [number, number, number]; velEci: [number, number, number] },
  observer: { latitude: number; longitude: number; altitude: number },
  date: Date
): { azimuth: number; elevation: number; range: number; rangeRate: number } {
  const gmst = gmstRad(date);

  // Observer ECEF position
  const lat = deg2rad(observer.latitude);
  const lon = deg2rad(observer.longitude);
  const altKm = observer.altitude / 1000;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const e2 = 2 * F - F * F;
  const N = RE / Math.sqrt(1 - e2 * sinLat * sinLat);
  const obsEcef: [number, number, number] = [
    (N + altKm) * cosLat * Math.cos(lon),
    (N + altKm) * cosLat * Math.sin(lon),
    (N * (1 - e2) + altKm) * sinLat,
  ];

  // Observer ECI position
  const c = Math.cos(gmst);
  const s = Math.sin(gmst);
  const obsEci: [number, number, number] = [
    obsEcef[0] * c - obsEcef[1] * s,
    obsEcef[0] * s + obsEcef[1] * c,
    obsEcef[2],
  ];

  // Range vector in ECI
  const rangeEci: [number, number, number] = [
    satPos.posEci[0] - obsEci[0],
    satPos.posEci[1] - obsEci[1],
    satPos.posEci[2] - obsEci[2],
  ];
  const range = Math.sqrt(rangeEci[0] ** 2 + rangeEci[1] ** 2 + rangeEci[2] ** 2);

  // Range rate (observer velocity = Earth rotation × observer)
  const obsVelEci: [number, number, number] = [
    -OMEGA_E * obsEci[1],
    OMEGA_E * obsEci[0],
    0,
  ];
  const rangeVelEci: [number, number, number] = [
    satPos.velEci[0] - obsVelEci[0],
    satPos.velEci[1] - obsVelEci[1],
    satPos.velEci[2] - obsVelEci[2],
  ];
  const rangeRate =
    (rangeEci[0] * rangeVelEci[0] +
      rangeEci[1] * rangeVelEci[1] +
      rangeEci[2] * rangeVelEci[2]) /
    range;

  // Convert range to SEZ (South-East-Z) topocentric
  const rangeEcef = eciToEcef(rangeEci, gmst);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const S =
    sinLat * cosLon * rangeEcef[0] +
    sinLat * sinLon * rangeEcef[1] -
    cosLat * rangeEcef[2];
  const E = -sinLon * rangeEcef[0] + cosLon * rangeEcef[1];
  const Z =
    cosLat * cosLon * rangeEcef[0] +
    cosLat * sinLon * rangeEcef[1] +
    sinLat * rangeEcef[2];

  const elevation = rad2deg(Math.asin(Z / range));
  let azimuth = rad2deg(Math.atan2(E, -S));
  if (azimuth < 0) azimuth += 360;

  return { azimuth, elevation, range, rangeRate };
}

/**
 * Compute Doppler shift in Hz for a given range rate and nominal frequency.
 * rangeRate in km/s (positive = moving away), freq in MHz.
 * Returns shift in Hz (positive = frequency is lower than nominal).
 */
export function dopplerShift(rangeRate: number, freqMHz: number): number {
  const freq = freqMHz * 1e6; // Hz
  return -freq * (rangeRate / C);
}

/** Compute the nominal orbital period in seconds */
export function orbitalPeriod(sat: StoredSatellite): number {
  const satrec = satrecFromStoredSatellite(sat);
  if (satrec) {
    // satellite.js stores mean motion as `no` in rad/min (converted from TLE revs/day).
    const n = satrec.no; // rad/min
    if (!n) return 5400;
    // period (seconds) = (2π / n [rad/min]) * 60 (sec/min)
    return (2 * Math.PI) / n * 60; // seconds
  }
  if (sat.type === 'keplerian' && sat.elements) {
    const a = sat.elements.semiMajorAxis;
    return 2 * Math.PI * Math.sqrt(a ** 3 / MU);
  }
  return 5400;
}

// ─── Ground track ─────────────────────────────────────────────────────────────
/**
 * Compute ground track points over a specified number of orbits.
 * Returns positions sampled every ~30 seconds.
 */
export function computeGroundTrack(
  sat: StoredSatellite,
  startDate: Date,
  numOrbits: number = 2
): GroundTrackPoint[] {
  const period = orbitalPeriod(sat);
  const totalSeconds = period * numOrbits;
  const step = Math.max(15, period / 200); // ~200 points per orbit
  const points: GroundTrackPoint[] = [];

  for (let t = 0; t <= totalSeconds; t += step) {
    const date = new Date(startDate.getTime() + t * 1000);
    const pos = getSatellitePosition(sat, date);
    if (pos) {
      points.push({ lat: pos.latitude, lon: pos.longitude, alt: pos.altitude, timestamp: date });
    }
  }
  return points;
}

/**
 * Split a ground track into sub-tracks at antimeridian crossings so that
 * Leaflet polylines don't draw across the world.
 */
export function splitGroundTrack(
  points: GroundTrackPoint[]
): GroundTrackPoint[][] {
  if (points.length === 0) return [];
  const tracks: GroundTrackPoint[][] = [];
  let current: GroundTrackPoint[] = [points[0]];

  for (let i = 1; i < points.length; i++) {
    const dLon = points[i].lon - points[i - 1].lon;
    if (Math.abs(dLon) > 180) {
      tracks.push(current);
      current = [];
    }
    current.push(points[i]);
  }
  tracks.push(current);
  return tracks.filter((t) => t.length > 0);
}

/** Validate a TLE string pair — returns error message or null */
export function validateTLE(line1: string, line2: string): string | null {
  if (!line1.trim() || !line2.trim()) return 'Both TLE lines are required.';
  if (line1.trim().length < 60) return 'TLE Line 1 appears too short.';
  if (line2.trim().length < 60) return 'TLE Line 2 appears too short.';
  try {
    const satrec = twoline2satrec(line1.trim(), line2.trim());
    if (satrec.error) return `TLE parse error code ${satrec.error}.`;
  } catch {
    return 'Failed to parse TLE.';
  }
  return null;
}

/** Extract satellite name from TLE line 0 (if provided) */
export function parseTLEName(rawText: string): {
  name: string;
  line1: string;
  line2: string;
} | null {
  const lines = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length >= 3) {
    return { name: lines[0], line1: lines[1], line2: lines[2] };
  }
  if (lines.length === 2) {
    return { name: 'Unknown Satellite', line1: lines[0], line2: lines[1] };
  }
  return null;
}
