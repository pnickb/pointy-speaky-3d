import { describe, expect, it } from 'vitest';
import { predictPasses } from './passPrediction';
import { getLookAngles, getSatelliteEci } from './propagator';
import { SAN_FRANCISCO, T0, sampleSatellite } from '../test/fixtures';

const sat = sampleSatellite('STARLINK-1012');
const passes = predictPasses(sat, SAN_FRANCISCO, T0, 24, 10);

const elevationAt = (time: Date) => getLookAngles(getSatelliteEci(sat, time)!, SAN_FRANCISCO, time).elevation;

describe('predictPasses', () => {
  it('finds passes over a day', () => {
    expect(passes.length).toBeGreaterThan(0);
    expect(passes.length).toBeLessThanOrEqual(10);
  });

  it('returns passes in order, without overlap, inside the window', () => {
    const end = T0.getTime() + 24 * 3600 * 1000;
    passes.forEach((p, i) => {
      expect(p.rise.time.getTime()).toBeLessThan(p.maxEl.time.getTime() + 1);
      expect(p.maxEl.time.getTime()).toBeLessThan(p.set.time.getTime() + 1);
      expect(p.set.time.getTime()).toBeLessThanOrEqual(end + 60_000);
      if (i > 0) expect(p.rise.time.getTime()).toBeGreaterThan(passes[i - 1].set.time.getTime());
    });
  });

  it('rise and set are where the elevation crosses the minimum', () => {
    for (const p of passes) {
      expect(elevationAt(p.rise.time)).toBeCloseTo(SAN_FRANCISCO.minElevation, 0);
      expect(elevationAt(p.set.time)).toBeCloseTo(SAN_FRANCISCO.minElevation, 0);
      expect(p.maxElevation).toBeGreaterThanOrEqual(SAN_FRANCISCO.minElevation);
      expect(p.durationSeconds).toBeCloseTo((p.set.time.getTime() - p.rise.time.getTime()) / 1000, 3);
    }
  });

  it('includes a sampled sky track from rise to set', () => {
    for (const p of passes) {
      expect(p.track.length).toBeGreaterThan(30);
      const first = p.track[0];
      const last = p.track[p.track.length - 1];
      expect(first.azimuth).toBeCloseTo(p.rise.azimuth, 0);
      expect(last.azimuth).toBeCloseTo(p.set.azimuth, 0);
      const peak = Math.max(...p.track.map((t) => t.elevation));
      expect(peak).toBeCloseTo(p.maxElevation, 1);
      for (const t of p.track) {
        expect(t.azimuth).toBeGreaterThanOrEqual(0);
        expect(t.azimuth).toBeLessThan(360);
      }
    }
  });

  it('a pass already in progress keeps its real rise time (bug 8)', () => {
    const first = passes[0];
    const midPass = first.maxEl.time;
    const fromMid = predictPasses(sat, SAN_FRANCISCO, midPass, 24, 10);
    expect(Math.abs(fromMid[0].rise.time.getTime() - first.rise.time.getTime())).toBeLessThan(2000);
    expect(fromMid[0].maxElevation).toBeCloseTo(first.maxElevation, 1);
  });

  it('respects the requested maximum', () => {
    expect(predictPasses(sat, SAN_FRANCISCO, T0, 72, 2)).toHaveLength(2);
  });
});
