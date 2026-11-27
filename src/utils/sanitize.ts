/**
 * Validation for data that comes from outside the type system:
 * localStorage (may be stale or corrupted) and user-imported JSON files.
 */

import type {
  Observer,
  OrbitalElements,
  OMMData,
  SatelliteGroup,
  StoredSatellite,
  TLEData,
} from '../types/satellite';

export const DEFAULT_OBSERVER: Observer = {
  latitude: 37.7749,
  longitude: -122.4194,
  altitude: 30,
  name: 'San Francisco',
  minElevation: 5,
  radioFrequency: 145.825,
};

const FALLBACK_COLORS = [
  '#22d3ee', '#34d399', '#f59e0b', '#f87171', '#a78bfa',
  '#fb7185', '#38bdf8', '#4ade80', '#facc15', '#e879f9',
];

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteIn(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
}

export function sanitizeObserver(raw: unknown): Observer {
  if (!isRecord(raw)) return { ...DEFAULT_OBSERVER };
  return {
    latitude: finiteIn(raw.latitude, -90, 90) ?? DEFAULT_OBSERVER.latitude,
    longitude: finiteIn(raw.longitude, -180, 180) ?? DEFAULT_OBSERVER.longitude,
    altitude: finiteIn(raw.altitude, -500, 10000) ?? DEFAULT_OBSERVER.altitude,
    name: typeof raw.name === 'string' ? raw.name : DEFAULT_OBSERVER.name,
    minElevation: finiteIn(raw.minElevation, 0, 90) ?? DEFAULT_OBSERVER.minElevation,
    radioFrequency:
      finiteIn(raw.radioFrequency, 0.001, Number.MAX_VALUE) ?? DEFAULT_OBSERVER.radioFrequency,
  };
}

function sanitizeTle(raw: unknown): TLEData | undefined {
  if (!isRecord(raw)) return undefined;
  const { line1, line2 } = raw;
  if (typeof line1 !== 'string' || typeof line2 !== 'string') return undefined;
  const l1 = line1.trim();
  const l2 = line2.trim();
  if (!l1.startsWith('1 ') || !l2.startsWith('2 ')) return undefined;
  return { line1: l1, line2: l2 };
}

function sanitizeOmm(raw: unknown): OMMData | undefined {
  if (!isRecord(raw)) return undefined;
  const required = [
    'MEAN_MOTION', 'ECCENTRICITY', 'INCLINATION', 'RA_OF_ASC_NODE', 'ARG_OF_PERICENTER',
    'MEAN_ANOMALY', 'NORAD_CAT_ID', 'BSTAR',
  ] as const;
  for (const key of required) {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) return undefined;
  }
  if (typeof raw.EPOCH !== 'string' || !raw.EPOCH) return undefined;
  return raw as unknown as OMMData;
}

function sanitizeElements(raw: unknown): OrbitalElements | undefined {
  if (!isRecord(raw)) return undefined;
  const a = finiteIn(raw.semiMajorAxis, 6378, 1e7);
  const e = finiteIn(raw.eccentricity, 0, 0.999999);
  const i = finiteIn(raw.inclination, -360, 360);
  const raan = finiteIn(raw.raan, -360, 360);
  const w = finiteIn(raw.argumentOfPerigee, -360, 360);
  const m = finiteIn(raw.meanAnomaly, -360, 360);
  const epoch = typeof raw.epoch === 'string' && !Number.isNaN(Date.parse(raw.epoch)) ? raw.epoch : undefined;
  if (a === undefined || e === undefined || i === undefined || raan === undefined ||
      w === undefined || m === undefined || epoch === undefined) {
    return undefined;
  }
  return { semiMajorAxis: a, eccentricity: e, inclination: i, raan, argumentOfPerigee: w, meanAnomaly: m, epoch };
}

/**
 * Returns a valid StoredSatellite, or null if the row has no usable orbit data.
 * Missing ids/colors/names are filled in rather than rejected.
 */
export function sanitizeSatellite(raw: unknown, index = 0): StoredSatellite | null {
  if (!isRecord(raw)) return null;

  const tle = sanitizeTle(raw.tle);
  const omm = sanitizeOmm(raw.omm);
  const elements = sanitizeElements(raw.elements);

  let type: StoredSatellite['type'];
  if (raw.type === 'omm' && omm) type = 'omm';
  else if (raw.type === 'tle' && tle) type = 'tle';
  else if (raw.type === 'keplerian' && elements) type = 'keplerian';
  else if (omm) type = 'omm';
  else if (tle) type = 'tle';
  else if (elements) type = 'keplerian';
  else return null;

  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : omm?.OBJECT_NAME ?? 'Unnamed Satellite';

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : crypto.randomUUID(),
    name,
    type,
    tle,
    omm,
    elements,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    color:
      typeof raw.color === 'string' && HEX_COLOR.test(raw.color)
        ? raw.color
        : FALLBACK_COLORS[index % FALLBACK_COLORS.length],
    showLocation: raw.showLocation === true,
    showGroundTrack: raw.showGroundTrack === true,
    showOrbit: raw.showOrbit === true,
    showVisibilityCircle: raw.showVisibilityCircle === true,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
  };
}

/** Sanitizes a list and guarantees ids are unique within it. */
export function sanitizeSatellites(raw: unknown): { satellites: StoredSatellite[]; rejected: number } {
  if (!Array.isArray(raw)) return { satellites: [], rejected: 0 };
  const seen = new Set<string>();
  const satellites: StoredSatellite[] = [];
  let rejected = 0;
  raw.forEach((row, i) => {
    const sat = sanitizeSatellite(row, i);
    if (!sat) {
      rejected += 1;
      return;
    }
    if (seen.has(sat.id)) sat.id = crypto.randomUUID();
    seen.add(sat.id);
    satellites.push(sat);
  });
  return { satellites, rejected };
}

export function sanitizeGroups(raw: unknown): SatelliteGroup[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((g): SatelliteGroup[] => {
    if (!isRecord(g) || typeof g.id !== 'string' || !Array.isArray(g.satelliteIds)) return [];
    return [{
      id: g.id,
      name: typeof g.name === 'string' ? g.name : 'Group',
      satelliteIds: g.satelliteIds.filter((id): id is string => typeof id === 'string'),
      collapsed: g.collapsed === true,
    }];
  });
}
