/**
 * Pass prediction engine.
 * Finds AOS (Acquisition of Signal), TCA (Time of Closest Approach / max elevation),
 * and LOS (Loss of Signal) for a satellite as seen from an observer.
 */

import type { StoredSatellite, Observer, SatellitePass, PassEvent } from '../types/satellite';
import {
  getSatelliteEci,
  getLookAngles,
  dopplerShift,
  orbitalPeriod,
  sunEci,
  inEarthShadow,
} from './propagator';

const VISUAL_MIN_ELEVATION_DEG = 10;

/** Sun elevation above observer's horizon */
function sunElevation(observer: Observer, date: Date): number {
  // Use the actual Sun ECI position (~149,597,870 km from Earth centre).
  // It must be passed at its true distance so that it is much farther than
  // the observer radius (~6378 km); only then does (sun - obs) ≈ sun direction
  // and the look-angle computation returns the correct elevation.
  const sun = sunEci(date); // [x, y, z] in km, magnitude ~1.5 × 10^8 km
  const sunSat = {
    posEci: sun as [number, number, number],
    velEci: [0, 0, 0] as [number, number, number],
  };
  const angles = getLookAngles(sunSat, observer, date);
  return angles.elevation;
}

/**
 * Predict satellite passes visible from observer within the given time window.
 *
 * @param sat      - satellite to predict
 * @param observer - observer location
 * @param start    - search window start
 * @param hours    - number of hours to search
 * @param maxPasses - max number of passes to return
 */
export function predictPasses(
  sat: StoredSatellite,
  observer: Observer,
  start: Date,
  hours: number = 24,
  maxPasses: number = 10
): SatellitePass[] {
  const minEl = observer.minElevation;
  const period = orbitalPeriod(sat);
  const step = Math.min(30, period / 60); // coarse step ≤30 s
  const endTime = start.getTime() + hours * 3600 * 1000;
  const passes: SatellitePass[] = [];
  let t = start.getTime();
  let prevEl = -90;
  let inPass = false;
  let passStart = 0;

  // If the satellite is already above minEl at the start, the pass began earlier:
  // walk backwards to find the real AOS instead of reporting one at `start`.
  const elevationAt = (ms: number): number | null => {
    const d = new Date(ms);
    const eci = getSatelliteEci(sat, d);
    return eci ? getLookAngles(eci, observer, d).elevation : null;
  };
  const startEl = elevationAt(t);
  if (startEl !== null && startEl >= minEl) {
    inPass = true;
    passStart = t;
    const maxLookbackMs = Math.min(period, 2 * 3600) * 1000;
    for (let back = t - step * 1000; back >= t - maxLookbackMs; back -= step * 1000) {
      const el = elevationAt(back);
      if (el === null) break;
      if (el < minEl) {
        passStart = refineTime(sat, observer, back, back + step * 1000, minEl, 'rise');
        break;
      }
    }
  }

  while (t <= endTime && passes.length < maxPasses) {
    const date = new Date(t);
    const eci = getSatelliteEci(sat, date);
    if (eci) {
      const look = getLookAngles(eci, observer, date);
      const el = look.elevation;

      if (!inPass && prevEl < minEl && el >= minEl) {
        // Rising edge — refine AOS
        const aos = refineTime(sat, observer, t - step * 1000, t, minEl, 'rise');
        passStart = aos;
        inPass = true;
      }

      if (inPass && prevEl >= minEl && el < minEl) {
        // Falling edge — refine LOS
        const los = refineTime(sat, observer, t - step * 1000, t, minEl, 'set');
        const pass = buildPass(sat, observer, passStart, los);
        if (pass) passes.push(pass);
        inPass = false;
      }

      prevEl = el;
    }
    t += step * 1000;
  }

  return passes;
}

/** Binary-search for the time when elevation crosses minEl */
function refineTime(
  sat: StoredSatellite,
  observer: Observer,
  t0: number,
  t1: number,
  minEl: number,
  edge: 'rise' | 'set'
): number {
  let lo = t0;
  let hi = t1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    const eci = getSatelliteEci(sat, new Date(mid));
    if (!eci) break;
    const el = getLookAngles(eci, observer, new Date(mid)).elevation;
    if (edge === 'rise') {
      if (el < minEl) lo = mid;
      else hi = mid;
    } else {
      if (el >= minEl) lo = mid;
      else hi = mid;
    }
  }
  return (lo + hi) / 2;
}

/** Build a SatellitePass from AOS to LOS timestamps */
function buildPass(
  sat: StoredSatellite,
  observer: Observer,
  aosMs: number,
  losMs: number
): SatellitePass | null {
  if (losMs <= aosMs) return null;

  // Sample the pass to find max elevation
  const steps = 60;
  const dt = (losMs - aosMs) / steps;
  let maxEl = -90;
  let tcaMs = aosMs;
  let isVisualPass = false;
  const track: SatellitePass['track'] = [];

  for (let i = 0; i <= steps; i++) {
    const t = aosMs + i * dt;
    const d = new Date(t);
    const eci = getSatelliteEci(sat, d);
    if (!eci) continue;
    const look = getLookAngles(eci, observer, d);
    const el = look.elevation;
    track.push({ azimuth: look.azimuth, elevation: el });
    if (el > maxEl) {
      maxEl = el;
      tcaMs = t;
    }

    if (!isVisualPass && el >= VISUAL_MIN_ELEVATION_DEG) {
      const sunEl = sunElevation(observer, d);
      if (sunEl < -6 && !inEarthShadow(eci.posEci, sunEci(d))) {
        isVisualPass = true;
      }
    }
  }

  const makeEvent = (ms: number): PassEvent => {
    const d = new Date(ms);
    const eci = getSatelliteEci(sat, d);
    if (!eci) return { time: d, azimuth: 0, elevation: 0 };
    const look = getLookAngles(eci, observer, d);
    return { time: d, azimuth: look.azimuth, elevation: look.elevation };
  };

  const riseEvent = makeEvent(aosMs);
  const tcaEvent = makeEvent(tcaMs);
  const setEvent = makeEvent(losMs);

  // Doppler at key times
  const dopplerAt = (ms: number): number => {
    const d = new Date(ms);
    const eci = getSatelliteEci(sat, d);
    if (!eci) return 0;
    const look = getLookAngles(eci, observer, d);
    return dopplerShift(look.rangeRate, observer.radioFrequency);
  };

  return {
    rise: riseEvent,
    maxEl: tcaEvent,
    set: setEvent,
    maxElevation: maxEl,
    durationSeconds: (losMs - aosMs) / 1000,
    isVisualPass,
    dopplerRise: dopplerAt(aosMs),
    dopplerTCA: dopplerAt(tcaMs),
    dopplerSet: dopplerAt(losMs),
    track,
  };
}
