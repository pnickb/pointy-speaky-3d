/**
 * Packed position frames shared by the propagation worker and the main thread.
 *
 * The worker samples each active satellite at two instants (t0 and t1 = t0 + span)
 * a couple of times per second. The map interpolates between the two ECEF samples on
 * every render frame, so motion is smooth at the display's refresh rate while SGP4
 * runs ~15x less often than the old 33 ms stream. Linear interpolation over 1 s of
 * LEO motion is accurate to about a metre.
 */

import type { LivePosition } from '../state/liveTelemetry';
import type { LookAngles, SatellitePass } from '../types/satellite';

/** Float64 values per satellite slot. */
export const FRAME_STRIDE = 11;
// Slot layout (offsets into the slot):
export const X0 = 0; // ECEF metres at t0
export const X1 = 3; // ECEF metres at t1
export const LAT = 6; // degrees at t0
export const LON = 7;
export const ALT = 8; // km at t0
export const VEL = 9; // km/s at t0
export const SHADOW = 10; // 1 = in Earth's shadow at t0

export interface PositionFrameMsg {
  type: 'POSITION_FRAME';
  sequence: number;
  /** Echo of the SET_ACTIVE_SATELLITES version; slot i belongs to that message's ids[i]. */
  activeVersion: number;
  t0: number;
  t1: number;
  /** FRAME_STRIDE values per slot; NaN where a satellite could not be propagated. */
  data: Float64Array;
  /** Pointing data for the selected satellite at t0 (replaces the old 1 Hz request). */
  telemetry: FrameTelemetry | null;
}

export interface FrameTelemetry {
  satelliteId: string;
  position: LivePosition | null;
  lookAngles: LookAngles | null;
  isVisible: boolean;
}

/**
 * One satellite's ground track / orbit path for the next orbit from `start`, as packed
 * ECEF metres (x,y,z per point). `ground` sits a little above the surface; `orbit` is the
 * inertial orbit (a closed ellipse) placed with Earth's rotation angle at `start`.
 */
export interface TrackResult {
  id: string;
  start: number;
  ground: Float64Array;
  orbit: Float64Array;
}

export interface TracksMsg {
  type: 'TRACKS';
  results: TrackResult[];
}

export interface PassesMsg {
  type: 'PASSES';
  requestId: number;
  satelliteId: string;
  passes: SatellitePass[];
}

/** A frame resolved against the id list it was computed for. */
export interface ResolvedFrame {
  ids: string[];
  slotOf: Map<string, number>;
  t0: number;
  t1: number;
  data: Float64Array;
}

export function readLivePosition(frame: ResolvedFrame, id: string): LivePosition | null {
  const slot = frame.slotOf.get(id);
  if (slot === undefined) return null;
  const o = slot * FRAME_STRIDE;
  const lat = frame.data[o + LAT];
  if (!Number.isFinite(lat)) return null;
  return {
    lat,
    lon: frame.data[o + LON],
    alt: frame.data[o + ALT],
    velocity: frame.data[o + VEL],
    inShadow: frame.data[o + SHADOW] === 1,
  };
}
