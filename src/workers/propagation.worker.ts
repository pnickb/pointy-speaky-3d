/**
 * Propagation Web Worker
 *
 * Receives the full satellite catalog once (LOAD_CATALOG) and then computes
 * geodetic positions for all satellites on demand (COMPUTE_POSITIONS).
 * Running this off the main thread keeps the UI responsive even for 10k sats.
 */

import { getSatellitePosition } from '../utils/propagator';
import type { StoredSatellite } from '../types/satellite';

// ─── Message types ─────────────────────────────────────────────────────────────

interface LoadCatalogMsg {
  type: 'LOAD_CATALOG';
  satellites: StoredSatellite[];
}

interface ComputePositionsMsg {
  type: 'COMPUTE_POSITIONS';
  /** Unix timestamp (ms) for which to compute positions */
  time: number;
  /** Echoed back in the response so the caller can discard stale results */
  requestId: number;
  /** Optional subset of satellite IDs to compute */
  satelliteIds?: string[];
}

type InMsg = LoadCatalogMsg | ComputePositionsMsg;

export interface PositionResult {
  id: string;
  lat: number;
  lon: number;
  alt: number;
  velocity: number;
  inShadow: boolean;
}

interface PositionsOutMsg {
  type: 'POSITIONS';
  requestId: number;
  results: PositionResult[];
}

// ─── Worker state ──────────────────────────────────────────────────────────────

let catalog: StoredSatellite[] = [];
let catalogById = new Map<string, StoredSatellite>();

// ─── Message handler ───────────────────────────────────────────────────────────

// Cast self so TypeScript is happy with the worker-scope postMessage signature.
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<InMsg>) => void) | null;
  postMessage: (msg: PositionsOutMsg) => void;
};

ctx.onmessage = (e: MessageEvent<InMsg>) => {
  const msg = e.data;

  if (msg.type === 'LOAD_CATALOG') {
    catalog = msg.satellites;
    catalogById = new Map(catalog.map((sat) => [sat.id, sat]));
    return;
  }

  if (msg.type === 'COMPUTE_POSITIONS') {
    const now = new Date(msg.time);
    const results: PositionResult[] = [];
    const sats = msg.satelliteIds?.length
      ? msg.satelliteIds
          .map((id) => catalogById.get(id))
          .filter((sat): sat is StoredSatellite => Boolean(sat))
      : catalog;

    for (const sat of sats) {
      const pos = getSatellitePosition(sat, now);
      if (pos) {
        results.push({
          id: sat.id,
          lat: pos.latitude,
          lon: pos.longitude,
          alt: pos.altitude,
          velocity: pos.velocity,
          inShadow: pos.inShadow,
        });
      }
    }

    ctx.postMessage({ type: 'POSITIONS', requestId: msg.requestId, results });
  }
};
