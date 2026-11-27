import { describe, expect, it } from 'vitest';
import { orbitKey, toOrbitalRecord } from './orbitalRecord';
import { sampleSatellite } from '../test/fixtures';

describe('orbitKey', () => {
  const sat = sampleSatellite();

  it('ignores display state, color and name', () => {
    const restyled = { ...sat, name: 'Renamed', color: '#ff0000', showLocation: true, showOrbit: true, notes: 'hi' };
    expect(orbitKey(restyled)).toBe(orbitKey(sat));
  });

  it('changes when the orbit changes', () => {
    expect(orbitKey({ ...sat, omm: { ...sat.omm!, EPOCH: '2026-11-28T00:00:00' } })).not.toBe(orbitKey(sat));
    expect(orbitKey({ ...sat, omm: { ...sat.omm!, MEAN_MOTION: 15 } })).not.toBe(orbitKey(sat));
    expect(orbitKey({ ...sat, type: 'tle' })).not.toBe(orbitKey(sat));
  });
});

describe('toOrbitalRecord', () => {
  it('keeps only what the worker needs', () => {
    const record = toOrbitalRecord({ ...sampleSatellite(), showLocation: true, notes: 'x' });
    expect(Object.keys(record).sort()).toEqual(['elements', 'id', 'name', 'omm', 'tle', 'type']);
  });
});
