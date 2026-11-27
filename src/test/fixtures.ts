/** Shared test data: three real Starlink OMM records from CelesTrak (2026-11-27). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Observer, StoredSatellite } from '../types/satellite';
import { parseOMMJsonEntries } from '../utils/celestrak';

export const sampleJsonText = readFileSync(
  fileURLToPath(new URL('./fixtures/starlink-sample.json', import.meta.url)),
  'utf8'
);

export function sampleSatellites(): StoredSatellite[] {
  return parseOMMJsonEntries(sampleJsonText).map((entry, i) => ({
    id: `sat-${i}`,
    name: entry.name,
    type: 'omm',
    omm: entry.omm,
    color: '#22d3ee',
    showLocation: false,
    showGroundTrack: false,
    showOrbit: false,
    showVisibilityCircle: false,
    createdAt: '2026-11-27T00:00:00.000Z',
  }));
}

export function sampleSatellite(name = 'STARLINK-1012'): StoredSatellite {
  const sat = sampleSatellites().find((s) => s.name === name);
  if (!sat) throw new Error(`fixture missing ${name}`);
  return sat;
}

/** Shortly after the fixture epochs, so SGP4 is at its most accurate. */
export const T0 = new Date('2026-11-27T12:00:00Z');

export const SAN_FRANCISCO: Observer = {
  latitude: 37.775,
  longitude: -122.419,
  altitude: 0.016,
  name: 'San Francisco',
  minElevation: 10,
  radioFrequency: 145.825,
};

/** The standard ISS example TLE (valid format, 2008 epoch). */
export const ISS_TLE = {
  line1: '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
  line2: '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
};
