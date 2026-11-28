import { describe, expect, it } from 'vitest';
import { DEFAULT_OBSERVER, sanitizeGroups, sanitizeObserver, sanitizeSatellite, sanitizeSatellites } from './sanitize';
import { ISS_TLE, sampleSatellite } from '../test/fixtures';

describe('sanitizeObserver', () => {
  it('keeps valid values', () => {
    const o = { latitude: 10, longitude: 20, altitude: 100, name: 'Here', minElevation: 15, radioFrequency: 437.5 };
    expect(sanitizeObserver(o)).toEqual(o);
  });

  it('replaces NaN, null, out-of-range and missing fields with defaults (bug 1)', () => {
    const o = sanitizeObserver({ latitude: null, longitude: NaN, altitude: 'x', minElevation: 120 });
    expect(o.latitude).toBe(DEFAULT_OBSERVER.latitude);
    expect(o.longitude).toBe(DEFAULT_OBSERVER.longitude);
    expect(o.altitude).toBe(DEFAULT_OBSERVER.altitude);
    expect(o.minElevation).toBe(DEFAULT_OBSERVER.minElevation);
    expect(o.radioFrequency).toBe(DEFAULT_OBSERVER.radioFrequency);
  });

  it('falls back entirely for non-objects', () => {
    expect(sanitizeObserver(undefined)).toEqual(DEFAULT_OBSERVER);
    expect(sanitizeObserver([1, 2])).toEqual(DEFAULT_OBSERVER);
  });
});

describe('sanitizeSatellite', () => {
  it('keeps a valid OMM satellite as-is', () => {
    const sat = sampleSatellite();
    const out = sanitizeSatellite(sat)!;
    expect(out.id).toBe(sat.id);
    expect(out.type).toBe('omm');
    expect(out.omm).toEqual(sat.omm);
  });

  it('rejects rows with no usable orbit data', () => {
    expect(sanitizeSatellite({ id: 'x', name: 'Nothing' })).toBeNull();
    expect(sanitizeSatellite({ tle: { line1: 'garbage', line2: 'garbage' } })).toBeNull();
    expect(sanitizeSatellite(null)).toBeNull();
  });

  it('fills in a missing id, name and color (bug 3)', () => {
    const out = sanitizeSatellite({ type: 'tle', tle: ISS_TLE, color: 'not-a-color' }, 2)!;
    expect(out.id).toMatch(/[0-9a-f-]{36}/);
    expect(out.name).toBe('Unnamed Satellite');
    expect(out.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(out.showLocation).toBe(false);
  });

  it('falls back to the data that exists when the declared type has none', () => {
    expect(sanitizeSatellite({ type: 'omm', tle: ISS_TLE })!.type).toBe('tle');
  });
});

describe('sanitizeSatellites', () => {
  it('drops invalid rows, counts them, and makes ids unique', () => {
    const a = sampleSatellite('STARLINK-1012');
    const b = { ...sampleSatellite('STARLINK-1094'), id: a.id };
    const { satellites, rejected } = sanitizeSatellites([a, { name: 'bad' }, b, 'nope']);
    expect(rejected).toBe(2);
    expect(satellites).toHaveLength(2);
    expect(new Set(satellites.map((s) => s.id)).size).toBe(2);
  });

  it('returns nothing for non-arrays', () => {
    expect(sanitizeSatellites({})).toEqual({ satellites: [], rejected: 0 });
  });
});

describe('sanitizeGroups', () => {
  it('keeps well-formed groups and filters bad member ids', () => {
    const groups = sanitizeGroups([
      { id: 'g1', name: 'Mine', satelliteIds: ['a', 2, 'b'], collapsed: true },
      { name: 'no id', satelliteIds: [] },
    ]);
    expect(groups).toEqual([{ id: 'g1', name: 'Mine', satelliteIds: ['a', 'b'], collapsed: true }]);
  });
});
