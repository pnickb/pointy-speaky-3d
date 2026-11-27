import { describe, expect, it } from 'vitest';
import {
  applyJournal,
  diffCatalog,
  mergeImportedSatellites,
  parseJournal,
  satelliteIdentityKey,
  withDisplayDefaults,
} from './catalog';
import { ISS_TLE, sampleSatellites } from '../test/fixtures';
import type { StoredSatellite } from '../types/satellite';

const [s1012, s1094, s2147] = sampleSatellites().sort((a, b) => a.name.localeCompare(b.name));

/** The same satellite as a fresh import would produce it: new id, default color and toggles. */
const reimport = (sat: StoredSatellite, changes: Partial<StoredSatellite> = {}): StoredSatellite => ({
  ...sat,
  id: `new-${sat.id}`,
  color: '#ffffff',
  showLocation: false,
  showGroundTrack: false,
  showOrbit: undefined,
  showVisibilityCircle: false,
  ...changes,
});

describe('withDisplayDefaults', () => {
  it('returns the same object when every flag is already set', () => {
    expect(withDisplayDefaults(s1012)).toBe(s1012);
  });

  it('fills in missing flags with false', () => {
    const out = withDisplayDefaults({ ...s1012, showOrbit: undefined });
    expect(out).not.toBe(s1012);
    expect(out.showOrbit).toBe(false);
  });
});

describe('satelliteIdentityKey', () => {
  it('uses the NORAD id from OMM, or from TLE line 1, else the name', () => {
    expect(satelliteIdentityKey(s1012)).toBe('norad:44718');
    expect(satelliteIdentityKey({ ...s1012, type: 'tle', omm: undefined, tle: ISS_TLE })).toBe('norad:25544');
    expect(satelliteIdentityKey({ ...s1012, omm: undefined, name: ' my sat ' })).toBe('name:MY SAT');
  });
});

describe('mergeImportedSatellites', () => {
  const existing = [{ ...s1012, color: '#ff0000', showLocation: true }, s1094];

  it('skips duplicates and keeps the existing objects (identity)', () => {
    const merged = mergeImportedSatellites(existing, [reimport(s1012), reimport(s1094)]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toBe(existing[0]);
    expect(merged[1]).toBe(existing[1]);
  });

  it('adds new satellites at the front', () => {
    const merged = mergeImportedSatellites(existing, [reimport(s2147)]);
    expect(merged.map((s) => s.name)).toEqual(['STARLINK-2147', 'STARLINK-1012', 'STARLINK-1094']);
  });

  it('updates the orbit of a known satellite but keeps its id, color and toggles', () => {
    const newer = reimport(s1012, { omm: { ...s1012.omm!, EPOCH: '2026-11-28T00:00:00', MEAN_ANOMALY: 1 } });
    const merged = mergeImportedSatellites(existing, [newer]);
    expect(merged).toHaveLength(2);
    const updated = merged.find((s) => s.name === 'STARLINK-1012')!;
    expect(updated.omm!.EPOCH).toBe('2026-11-28T00:00:00');
    expect(updated.id).toBe(existing[0].id);
    expect(updated.color).toBe('#ff0000');
    expect(updated.showLocation).toBe(true);
  });

  it('collapses duplicates within one import', () => {
    expect(mergeImportedSatellites([], [reimport(s2147), reimport(s2147)])).toHaveLength(1);
  });
});

describe('diffCatalog', () => {
  const list = [s1012, s1094, s2147];

  it('writes everything when nothing is known yet', () => {
    const d = diffCatalog(null, list);
    expect(d.puts).toHaveLength(3);
    expect(d.orderChanged).toBe(true);
  });

  it('finds nothing when the list is unchanged', () => {
    const d = diffCatalog(diffCatalog(null, list).snapshot, [...list]);
    expect(d.puts).toEqual([]);
    expect(d.deletes).toEqual([]);
    expect(d.orderChanged).toBe(false);
  });

  it('a toggle writes exactly one record', () => {
    const prev = diffCatalog(null, list).snapshot;
    const toggled = { ...s1094, showLocation: true };
    const d = diffCatalog(prev, [s1012, toggled, s2147]);
    expect(d.puts).toEqual([toggled]);
    expect(d.orderChanged).toBe(false);
  });

  it('reports deletions and order changes', () => {
    const prev = diffCatalog(null, list).snapshot;
    const d = diffCatalog(prev, [s2147, s1012]);
    expect(d.deletes).toEqual([s1094.id]);
    expect(d.puts).toEqual([]);
    expect(d.orderChanged).toBe(true);
    expect(d.snapshot.order).toEqual([s2147.id, s1012.id]);
  });
});

describe('journal', () => {
  const list = [s1012, s1094, s2147];

  it('survives a JSON round trip and rejects junk', () => {
    const journal = { puts: [{ ...s1094, showLocation: true }], deletes: [s2147.id], order: null };
    expect(parseJournal(JSON.parse(JSON.stringify(journal)))?.puts[0].showLocation).toBe(true);
    expect(parseJournal(null)).toBeNull();
    expect(parseJournal({ puts: 'x' })).toBeNull();
  });

  it('applies puts and deletes, keeping the order', () => {
    const toggled = { ...s1094, showLocation: true };
    const out = applyJournal(list, { puts: [toggled], deletes: [s2147.id], order: null });
    expect(out).toEqual([s1012, toggled]);
  });

  it('applies a new order, putting satellites missing from it first', () => {
    const extra = { ...s1012, id: 'extra' };
    const out = applyJournal(list, { puts: [extra], deletes: [], order: [s2147.id, s1012.id, s1094.id] });
    expect(out.map((s) => s.id)).toEqual(['extra', s2147.id, s1012.id, s1094.id]);
  });

  it('a reset journal replaces the list', () => {
    const out = applyJournal(list, { puts: [s2147], deletes: [], order: [s2147.id], reset: true });
    expect(out).toEqual([s2147]);
  });

  it('diff → journal → apply reproduces the new list', () => {
    const prev = diffCatalog(null, list).snapshot;
    const next = [{ ...s2147, color: '#00ff00' }, s1012];
    const d = diffCatalog(prev, next);
    const out = applyJournal(list, { puts: d.puts, deletes: d.deletes, order: d.orderChanged ? d.snapshot.order : null });
    expect(out).toEqual(next);
  });
});
