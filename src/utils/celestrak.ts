/**
 * Fetch orbital data from CelesTrak.
 * Prefer OMM JSON (modern CCSDS/DigitalArsenal-aligned format),
 * then fall back to legacy TLE if needed.
 */

import type { OMMData } from '../types/satellite';

export interface OrbitEntry {
  name: string;
  omm?: OMMData;
  line1?: string;
  line2?: string;
}

export interface RawGroupJsonResult {
  text: string | null;
  status: number | null;
  rateLimited: boolean;
}

const CELESTRAK_BASE = 'https://celestrak.org/NORAD/elements/gp.php';
const CORS_PROXY = 'https://api.allorigins.win/raw?url=';

function isCelestrakRateLimitMessage(text: string): boolean {
  return /GP data has not updated since your last successful/i.test(text);
}

async function fetchTextWithFallback(url: string, timeoutMs: number): Promise<string | null> {
  const urls = [
    url,
    `${CORS_PROXY}${encodeURIComponent(url)}`,
  ];

  for (const attemptUrl of urls) {
    try {
      const resp = await fetch(attemptUrl, { signal: AbortSignal.timeout(timeoutMs) });
      if (!resp.ok) continue;
      const text = await resp.text();
      const trimmed = text.trim();
      if (trimmed.length === 0) continue;
      if (isCelestrakRateLimitMessage(trimmed)) continue;
      return text;
    } catch {
      // Try the next endpoint if this one fails (e.g. CORS, timeout, network).
    }
  }

  return null;
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Parse CelesTrak OMM JSON into a normalized structure.
 */
export function parseOMMJsonEntries(text: string): OrbitEntry[] {
  return parseOMMJson(text);
}

function parseOMMJson(text: string): OrbitEntry[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return [];

    const entries: Array<OrbitEntry | null> = parsed.map((raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const row = raw as Record<string, unknown>;

      const name = typeof row.OBJECT_NAME === 'string' ? row.OBJECT_NAME.trim() : '';
      const epoch = typeof row.EPOCH === 'string' ? row.EPOCH.trim() : '';
      const meanMotion = toNumber(row.MEAN_MOTION);
      const eccentricity = toNumber(row.ECCENTRICITY);
      const inclination = toNumber(row.INCLINATION);
      const raan = toNumber(row.RA_OF_ASC_NODE);
      const argPer = toNumber(row.ARG_OF_PERICENTER);
      const meanAnomaly = toNumber(row.MEAN_ANOMALY);
      const noradCatId = toNumber(row.NORAD_CAT_ID);
      const elementSetNo = toNumber(row.ELEMENT_SET_NO);
      const bstar = toNumber(row.BSTAR);
      const meanMotionDot = toNumber(row.MEAN_MOTION_DOT);
      const meanMotionDdot = toNumber(row.MEAN_MOTION_DDOT);
      const objectId = typeof row.OBJECT_ID === 'string' ? row.OBJECT_ID : undefined;

      if (
        !name ||
        !objectId ||
        !epoch ||
        meanMotion === undefined ||
        eccentricity === undefined ||
        inclination === undefined ||
        raan === undefined ||
        argPer === undefined ||
        meanAnomaly === undefined ||
        noradCatId === undefined ||
        elementSetNo === undefined ||
        bstar === undefined ||
        meanMotionDot === undefined ||
        meanMotionDdot === undefined
      ) {
        return null;
      }

      const omm: OMMData = {
        OBJECT_NAME: name,
        OBJECT_ID: objectId,
        EPOCH: epoch,
        MEAN_MOTION: meanMotion,
        ECCENTRICITY: eccentricity,
        INCLINATION: inclination,
        RA_OF_ASC_NODE: raan,
        ARG_OF_PERICENTER: argPer,
        MEAN_ANOMALY: meanAnomaly,
        EPHEMERIS_TYPE: toNumber(row.EPHEMERIS_TYPE),
        CLASSIFICATION_TYPE:
          typeof row.CLASSIFICATION_TYPE === 'string' ? row.CLASSIFICATION_TYPE : undefined,
        NORAD_CAT_ID: noradCatId,
        ELEMENT_SET_NO: elementSetNo,
        REV_AT_EPOCH: toNumber(row.REV_AT_EPOCH),
        BSTAR: bstar,
        MEAN_MOTION_DOT: meanMotionDot,
        MEAN_MOTION_DDOT: meanMotionDdot,
      };

      return { name, omm };
    });

    return entries.filter((entry): entry is OrbitEntry => entry !== null);
  } catch {
    return [];
  }
}

/**
 * Fetch orbital data for one satellite by NORAD ID.
 */
export async function fetchOrbitByNorad(noradId: number): Promise<OrbitEntry | null> {
  const ommUrl = `${CELESTRAK_BASE}?CATNR=${noradId}&FORMAT=JSON`;
  const ommText = await fetchTextWithFallback(ommUrl, 10000);
  if (ommText) {
    const ommEntries = parseOMMJson(ommText);
    if (ommEntries.length > 0) {
      const tleUrl = `${CELESTRAK_BASE}?CATNR=${noradId}&FORMAT=TLE`;
      const tleText = await fetchTextWithFallback(tleUrl, 10000);
      const tleEntries = tleText ? parseTLEBatch(tleText) : [];
      return mergeOmmWithTle(ommEntries, tleEntries)[0] ?? ommEntries[0];
    }
  }

  const tleUrl = `${CELESTRAK_BASE}?CATNR=${noradId}&FORMAT=TLE`;
  const tleText = await fetchTextWithFallback(tleUrl, 10000);
  if (!tleText) return null;
  return parseTLEBatch(tleText)[0] ?? null;
}

/**
 * Fetch orbital data for a named group.
 */
export async function fetchOrbitGroup(group: string): Promise<OrbitEntry[]> {
  const ommUrl = `${CELESTRAK_BASE}?GROUP=${group}&FORMAT=JSON`;
  const ommText = await fetchTextWithFallback(ommUrl, 15000);
  if (ommText) {
    const ommEntries = parseOMMJson(ommText);
    if (ommEntries.length > 0) {
      const tleUrl = `${CELESTRAK_BASE}?GROUP=${group}&FORMAT=TLE`;
      const tleText = await fetchTextWithFallback(tleUrl, 15000);
      const tleEntries = tleText ? parseTLEBatch(tleText) : [];
      return mergeOmmWithTle(ommEntries, tleEntries);
    }
  }

  const tleUrl = `${CELESTRAK_BASE}?GROUP=${group}&FORMAT=TLE`;
  const tleText = await fetchTextWithFallback(tleUrl, 15000);
  if (!tleText) return [];
  return parseTLEBatch(tleText);
}

function parseTLEBatch(text: string): OrbitEntry[] {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const entries: OrbitEntry[] = [];
  for (let i = 0; i + 2 < lines.length; i += 3) {
    const name = lines[i];
    const line1 = lines[i + 1];
    const line2 = lines[i + 2];
    if (line1.startsWith('1 ') && line2.startsWith('2 ')) {
      entries.push({ name, line1, line2 });
    }
  }
  return entries;
}

/** NORAD catalog number from TLE line 1 (columns 3-7), or undefined. */
function noradFromTleLine1(line1: string | undefined): number | undefined {
  if (!line1) return undefined;
  const n = Number(line1.slice(2, 7).trim());
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * Attach a fallback TLE to each OMM entry. Matches on NORAD catalog number,
 * because object names are not unique (e.g. many "... DEB" or "OBJECT A" rows).
 */
function mergeOmmWithTle(ommEntries: OrbitEntry[], tleEntries: OrbitEntry[]): OrbitEntry[] {
  if (ommEntries.length === 0) return [];
  if (tleEntries.length === 0) return ommEntries;

  const byNorad = new Map<number, OrbitEntry>();
  tleEntries.forEach((entry) => {
    const norad = noradFromTleLine1(entry.line1);
    if (norad !== undefined) byNorad.set(norad, entry);
  });

  return ommEntries.map((entry) => {
    const norad = entry.omm?.NORAD_CAT_ID;
    const tleMatch = norad !== undefined ? byNorad.get(norad) : undefined;
    return {
      ...entry,
      line1: tleMatch?.line1,
      line2: tleMatch?.line2,
    };
  });
}

/**
 * Fetch the raw OMM JSON text for a group without parsing or storing it.
 * Used for downloading the data locally as a dev fixture file.
 * Only attempts the direct Celestrak URL (no CORS proxy) so the browser
 * handles the request directly — the caller is responsible for VPN/IP rotation.
 */
export async function fetchRawGroupJson(group: string): Promise<string | null> {
  const result = await fetchRawGroupJsonWithStatus(group);
  return result.text;
}

export async function fetchRawGroupJsonWithStatus(group: string): Promise<RawGroupJsonResult> {
  const url = `${CELESTRAK_BASE}?GROUP=${group}&FORMAT=JSON`;
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok) {
      return { text: null, status: resp.status, rateLimited: false };
    }
    const text = await resp.text();
    const trimmed = text.trim();
    if (!trimmed) return { text: null, status: resp.status, rateLimited: false };
    if (isCelestrakRateLimitMessage(trimmed)) {
      return { text: null, status: resp.status, rateLimited: true };
    }
    return { text, status: resp.status, rateLimited: false };
  } catch {
    return { text: null, status: null, rateLimited: false };
  }
}
