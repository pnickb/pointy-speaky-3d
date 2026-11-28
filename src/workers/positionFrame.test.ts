import { describe, expect, it } from 'vitest';
import { ALT, FRAME_STRIDE, LAT, LON, SHADOW, VEL, readLivePosition, type ResolvedFrame } from './positionFrame';

function frameWith(ids: string[], fill: (slot: number, d: Float64Array, o: number) => void): ResolvedFrame {
  const data = new Float64Array(ids.length * FRAME_STRIDE).fill(NaN);
  ids.forEach((_, slot) => fill(slot, data, slot * FRAME_STRIDE));
  return { ids, slotOf: new Map(ids.map((id, i) => [id, i])), t0: 0, t1: 1000, data };
}

describe('readLivePosition', () => {
  it('reads a slot by satellite id', () => {
    const frame = frameWith(['a', 'b'], (slot, d, o) => {
      d[o + LAT] = 10 + slot;
      d[o + LON] = 20 + slot;
      d[o + ALT] = 550;
      d[o + VEL] = 7.6;
      d[o + SHADOW] = slot;
    });
    expect(readLivePosition(frame, 'b')).toEqual({ lat: 11, lon: 21, alt: 550, velocity: 7.6, inShadow: true });
    expect(readLivePosition(frame, 'a')?.inShadow).toBe(false);
  });

  it('returns null for unknown ids and slots that could not be propagated', () => {
    const frame = frameWith(['a'], () => {});
    expect(readLivePosition(frame, 'a')).toBeNull();
    expect(readLivePosition(frame, 'zzz')).toBeNull();
  });
});
