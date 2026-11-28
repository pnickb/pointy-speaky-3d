import { describe, expect, it } from 'vitest';
import { parseOMMJsonEntries } from './celestrak';
import { sampleJsonText } from '../test/fixtures';

describe('parseOMMJsonEntries', () => {
  it('parses CelesTrak OMM JSON into typed entries', () => {
    const entries = parseOMMJsonEntries(sampleJsonText);
    expect(entries.map((e) => e.name).sort()).toEqual(['STARLINK-1012', 'STARLINK-1094', 'STARLINK-2147']);
    const e = entries.find((x) => x.name === 'STARLINK-1012')!;
    expect(e.omm?.NORAD_CAT_ID).toBe(44718);
    expect(typeof e.omm?.MEAN_MOTION).toBe('number');
    expect(typeof e.omm?.BSTAR).toBe('number');
  });

  it('accepts numeric fields given as strings', () => {
    const rows = JSON.parse(sampleJsonText);
    rows[0].MEAN_MOTION = String(rows[0].MEAN_MOTION);
    const [first] = parseOMMJsonEntries(JSON.stringify(rows.slice(0, 1)));
    expect(typeof first.omm?.MEAN_MOTION).toBe('number');
  });

  it('skips rows missing required fields', () => {
    const rows = JSON.parse(sampleJsonText);
    delete rows[0].EPOCH;
    rows[1].MEAN_MOTION = 'not a number';
    expect(parseOMMJsonEntries(JSON.stringify(rows))).toHaveLength(1);
  });

  it('returns [] for invalid JSON or a non-array', () => {
    expect(parseOMMJsonEntries('{not json')).toEqual([]);
    expect(parseOMMJsonEntries('{"a":1}')).toEqual([]);
  });
});
