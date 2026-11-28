import { describe, expect, it } from 'vitest';
import {
  dopplerShift,
  ecefToGeodetic,
  eciToEcef,
  geodeticToEcef,
  getLookAngles,
  getSatelliteEci,
  getSatellitePosition,
  gmstRad,
  inEarthShadow,
  orbitalPeriod,
  parseTLEName,
  sunEci,
  validateTLE,
} from './propagator';
import { ISS_TLE, T0, sampleSatellite } from '../test/fixtures';
import type { Observer } from '../types/satellite';

const norm = (v: number[]) => Math.hypot(v[0], v[1], v[2]);

describe('geodetic conversions', () => {
  it.each([
    [0, 0, 0],
    [37.7, -122.4, 0.1],
    [51.6, 10, 550],
    [-89.9, 45, 800],
    [90, 0, 550], // the old altitude formula divided by cos(lat) and returned Infinity here
    [-90, 0, 35786],
  ])('round-trips lat %f lon %f alt %f km', (lat, lon, alt) => {
    const g = ecefToGeodetic(geodeticToEcef(lat, lon, alt));
    expect(g.lat).toBeCloseTo(lat, 6);
    expect(g.alt).toBeCloseTo(alt, 4);
    if (Math.abs(lat) < 90) expect(g.lon).toBeCloseTo(lon, 6);
  });

  it('places the equator/prime meridian on the x axis at Earth radius', () => {
    const [x, y, z] = geodeticToEcef(0, 0, 0);
    expect(x).toBeCloseTo(6378.137, 3);
    expect(y).toBeCloseTo(0, 6);
    expect(z).toBeCloseTo(0, 6);
  });
});

describe('Earth rotation', () => {
  it('GMST at the J2000 epoch is 280.4606°', () => {
    const deg = (gmstRad(new Date('2000-01-01T12:00:00Z')) * 180) / Math.PI;
    expect(deg).toBeCloseTo(280.4606, 2);
  });

  it('ECI→ECEF is a pure rotation about z', () => {
    const p: [number, number, number] = [7000, 1000, 2000];
    const e = eciToEcef(p, 1.234);
    expect(norm(e)).toBeCloseTo(norm(p), 9);
    expect(e[2]).toBeCloseTo(p[2], 9);
    expect(eciToEcef(p, 0)).toEqual(p);
  });
});

describe('SGP4 propagation (STARLINK-1012)', () => {
  const sat = sampleSatellite('STARLINK-1012');

  it('gives a plausible LEO state', () => {
    const pos = getSatellitePosition(sat, T0)!;
    expect(pos).not.toBeNull();
    expect(pos.altitude).toBeGreaterThan(300);
    expect(pos.altitude).toBeLessThan(600);
    expect(pos.velocity).toBeGreaterThan(7.4);
    expect(pos.velocity).toBeLessThan(7.9);
    expect(Math.abs(pos.latitude)).toBeLessThanOrEqual(sat.omm!.INCLINATION + 0.5);
  });

  it('period matches the mean motion', () => {
    const expected = (1440 / sat.omm!.MEAN_MOTION) * 60;
    expect(orbitalPeriod(sat)).toBeCloseTo(expected, -1); // within ~5 s
  });

  it('returns to (nearly) the same inertial position after one period', () => {
    const period = orbitalPeriod(sat);
    const a = getSatelliteEci(sat, T0)!.posEci;
    const b = getSatelliteEci(sat, new Date(T0.getTime() + period * 1000))!.posEci;
    // Only J2 drift and drag in one orbit: tens of km at most, vs ~13,000 km diameter.
    expect(norm([a[0] - b[0], a[1] - b[1], a[2] - b[2]])).toBeLessThan(100);
  });
});

describe('look angles', () => {
  const sat = sampleSatellite('STARLINK-1012');

  it('a satellite straight overhead is at ~90° elevation and range ≈ altitude', () => {
    const pos = getSatellitePosition(sat, T0)!;
    const overhead: Observer = {
      latitude: pos.latitude,
      longitude: pos.longitude,
      altitude: 0,
      minElevation: 10,
      radioFrequency: 145.8,
    };
    const look = getLookAngles(getSatelliteEci(sat, T0)!, overhead, T0);
    expect(look.elevation).toBeGreaterThan(89.5);
    expect(look.range).toBeCloseTo(pos.altitude, -1);
  });

  it('a satellite on the far side of Earth is below the horizon', () => {
    const pos = getSatellitePosition(sat, T0)!;
    const antipode: Observer = {
      latitude: -pos.latitude,
      longitude: pos.longitude > 0 ? pos.longitude - 180 : pos.longitude + 180,
      altitude: 0,
      minElevation: 10,
      radioFrequency: 145.8,
    };
    expect(getLookAngles(getSatelliteEci(sat, T0)!, antipode, T0).elevation).toBeLessThan(-80);
  });
});

describe('sun, shadow and Doppler', () => {
  it('the Sun is about 1 AU away', () => {
    const d = norm(sunEci(T0));
    expect(d).toBeGreaterThan(1.47e8);
    expect(d).toBeLessThan(1.53e8);
  });

  it('a point behind Earth is in shadow, one in front is not', () => {
    const sun = sunEci(T0);
    const unit = sun.map((c) => c / norm(sun)) as [number, number, number];
    const behind = unit.map((c) => -c * 7000) as [number, number, number];
    const front = unit.map((c) => c * 7000) as [number, number, number];
    expect(inEarthShadow(behind, sun)).toBe(true);
    expect(inEarthShadow(front, sun)).toBe(false);
  });

  it('an approaching satellite shifts the frequency up', () => {
    expect(dopplerShift(-7, 145.825)).toBeGreaterThan(0);
    expect(dopplerShift(7, 145.825)).toBeLessThan(0);
    expect(dopplerShift(-7, 145.825)).toBeCloseTo((145.825e6 * 7) / 299792.458, 3);
  });
});

describe('TLE helpers', () => {
  it('accepts a valid TLE and rejects a truncated one', () => {
    expect(validateTLE(ISS_TLE.line1, ISS_TLE.line2)).toBeNull();
    expect(validateTLE(ISS_TLE.line1.slice(0, 40), ISS_TLE.line2)).toMatch(/too short/);
    expect(validateTLE('', ISS_TLE.line2)).toMatch(/required/);
  });

  it('reads the name line of a 3-line TLE', () => {
    const parsed = parseTLEName(`ISS (ZARYA)\n${ISS_TLE.line1}\n${ISS_TLE.line2}`);
    expect(parsed?.name).toBe('ISS (ZARYA)');
    expect(parsed?.line1).toBe(ISS_TLE.line1);
  });
});
