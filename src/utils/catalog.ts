/**
 * Pure catalog helpers: merging imports into the saved list, diffing two versions
 * of the list by object identity (what to write to storage), and the page-hide
 * journal. Kept free of React and storage so they can be unit tested.
 */

import type { StoredSatellite } from '../types/satellite';
import { satelliteOrbitSignature } from './orbitalRecord';
import { sanitizeSatellites } from './sanitize';

export function withDisplayDefaults(sat: StoredSatellite): StoredSatellite {
  // Keep the object when nothing changes: identity tells the worker sync and the
  // catalog store which satellites changed.
  if (
    typeof sat.showLocation === 'boolean' &&
    typeof sat.showGroundTrack === 'boolean' &&
    typeof sat.showOrbit === 'boolean' &&
    typeof sat.showVisibilityCircle === 'boolean'
  ) {
    return sat;
  }
  return {
    ...sat,
    showLocation: sat.showLocation === true,
    showGroundTrack: sat.showGroundTrack === true,
    showOrbit: sat.showOrbit === true,
    showVisibilityCircle: sat.showVisibilityCircle === true,
  };
}

function extractNoradFromTle(line1?: string): string | null {
  if (!line1) return null;
  const match = line1.match(/^1\s+(\d{1,5})/);
  if (!match?.[1]) return null;
  const normalized = match[1].replace(/^0+/, '');
  return normalized || '0';
}

export function satelliteIdentityKey(sat: StoredSatellite): string {
  if (typeof sat.omm?.NORAD_CAT_ID === 'number' && Number.isFinite(sat.omm.NORAD_CAT_ID)) {
    return `norad:${sat.omm.NORAD_CAT_ID}`;
  }
  const tleNorad = extractNoradFromTle(sat.tle?.line1);
  if (tleNorad) return `norad:${tleNorad}`;
  return `name:${sat.name.trim().toUpperCase()}`;
}

export function mergeImportedSatellites(prev: StoredSatellite[], incoming: StoredSatellite[]): StoredSatellite[] {
  const existing = prev.map(withDisplayDefaults);
  const additions: StoredSatellite[] = [];
  const existingLocByKey = new Map<string, { source: 'existing' | 'additions'; index: number }>();

  existing.forEach((sat, index) => {
    existingLocByKey.set(satelliteIdentityKey(sat), { source: 'existing', index });
  });

  for (const rawSat of incoming) {
    const sat = withDisplayDefaults(rawSat);
    const key = satelliteIdentityKey(sat);
    const loc = existingLocByKey.get(key);

    if (!loc) {
      additions.push(sat);
      existingLocByKey.set(key, { source: 'additions', index: additions.length - 1 });
      continue;
    }

    const current = loc.source === 'existing' ? existing[loc.index] : additions[loc.index];
    if (satelliteOrbitSignature(current) === satelliteOrbitSignature(sat)) {
      continue;
    }

    if (loc.source === 'existing') {
      existing[loc.index] = {
        ...current,
        ...sat,
        id: current.id,
        color: current.color,
        notes: current.notes,
        showLocation: current.showLocation,
        showGroundTrack: current.showGroundTrack,
        showOrbit: current.showOrbit,
        showVisibilityCircle: current.showVisibilityCircle,
        createdAt: current.createdAt,
      };
    } else {
      additions[loc.index] = sat;
    }
  }

  return [...additions, ...existing];
}

// ─── Diffing and the page-hide journal ────────────────────────────────────────

export type CatalogSnapshot = { byId: Map<string, StoredSatellite>; order: string[] };
export type CatalogJournal = { puts: StoredSatellite[]; deletes: string[]; order: string[] | null; reset?: boolean };

/** Changes from `prev` to `list` by object identity (O(N) pointer compares). */
export function diffCatalog(prev: CatalogSnapshot | null, list: StoredSatellite[]) {
  const byId = new Map<string, StoredSatellite>();
  const order = new Array<string>(list.length);
  const puts: StoredSatellite[] = [];
  let orderChanged = !prev || prev.order.length !== list.length;
  list.forEach((sat, i) => {
    byId.set(sat.id, sat);
    order[i] = sat.id;
    if (!orderChanged && prev!.order[i] !== sat.id) orderChanged = true;
    if (prev?.byId.get(sat.id) !== sat) puts.push(sat);
  });
  const deletes: string[] = [];
  if (prev) for (const id of prev.byId.keys()) if (!byId.has(id)) deletes.push(id);
  return { snapshot: { byId, order }, puts, deletes, orderChanged };
}

/** Validates a journal read from storage; null if it isn't one. */
export function parseJournal(raw: unknown): CatalogJournal | null {
  if (!raw || typeof raw !== 'object') return null;
  const j = raw as Partial<CatalogJournal>;
  if (!Array.isArray(j.puts) || !Array.isArray(j.deletes)) return null;
  return {
    puts: sanitizeSatellites(j.puts).satellites,
    deletes: j.deletes.filter((id): id is string => typeof id === 'string'),
    order: Array.isArray(j.order) ? j.order.filter((id): id is string => typeof id === 'string') : null,
    reset: j.reset === true,
  };
}

/** Applies a journal on top of a loaded catalog. */
export function applyJournal(list: StoredSatellite[], journal: CatalogJournal): StoredSatellite[] {
  const byId = new Map(journal.reset ? [] : list.map((sat) => [sat.id, sat]));
  for (const id of journal.deletes) byId.delete(id);
  for (const sat of journal.puts) byId.set(sat.id, sat);
  const order = journal.order ?? list.map((sat) => sat.id);
  const out: StoredSatellite[] = [];
  for (const id of order) {
    const sat = byId.get(id);
    if (sat) {
      out.push(sat);
      byId.delete(id);
    }
  }
  return [...byId.values(), ...out]; // anything not in the order is new: newest first
}
