/**
 * The orbital part of a satellite: what propagation needs. Display flags, color and
 * notes are deliberately excluded so the worker never has to hear about UI toggles.
 */

import type { StoredSatellite } from '../types/satellite';

export type OrbitalRecord = Pick<StoredSatellite, 'id' | 'name' | 'type' | 'tle' | 'omm' | 'elements'>;

export function toOrbitalRecord(sat: StoredSatellite): OrbitalRecord {
  return { id: sat.id, name: sat.name, type: sat.type, tle: sat.tle, omm: sat.omm, elements: sat.elements };
}

/** Changes exactly when the propagated orbit would change. */
export function satelliteOrbitSignature(sat: StoredSatellite): string {
  if (sat.omm) {
    return [
      'omm',
      sat.omm.EPOCH,
      sat.omm.ELEMENT_SET_NO,
      sat.omm.MEAN_MOTION,
      sat.omm.ECCENTRICITY,
      sat.omm.INCLINATION,
      sat.omm.RA_OF_ASC_NODE,
      sat.omm.ARG_OF_PERICENTER,
      sat.omm.MEAN_ANOMALY,
      sat.tle?.line1 ?? '',
      sat.tle?.line2 ?? '',
    ].join('|');
  }
  if (sat.tle) {
    return `tle|${sat.tle.line1}|${sat.tle.line2}`;
  }
  if (sat.elements) {
    return [
      'keplerian',
      sat.elements.epoch,
      sat.elements.semiMajorAxis,
      sat.elements.eccentricity,
      sat.elements.inclination,
      sat.elements.raan,
      sat.elements.argumentOfPerigee,
      sat.elements.meanAnomaly,
    ].join('|');
  }
  return `type:${sat.type}`;
}

/** Signature including the element type, which decides how the satrec is built. */
export function orbitKey(sat: Pick<StoredSatellite, 'type' | 'tle' | 'omm' | 'elements'>): string {
  return `${sat.type}#${satelliteOrbitSignature(sat as StoredSatellite)}`;
}
