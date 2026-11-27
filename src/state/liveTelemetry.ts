/**
 * External store for telemetry of the selected satellite.
 *
 * Every worker position frame (~2 Hz) carries the selected satellite's position and
 * pointing data. Keeping it in App state re-rendered the whole tree on every frame;
 * instead it lives here and only the few components that show it subscribe (via
 * useSyncExternalStore).
 */

import { useSyncExternalStore } from 'react';
import type { LookAngles } from '../types/satellite';

export type LivePosition = { lat: number; lon: number; alt: number; velocity: number; inShadow: boolean };

export interface LiveTelemetry {
  /** Satellite this telemetry belongs to; consumers ignore data for other ids. */
  satelliteId: string | null;
  position: LivePosition | null;
  lookAngles: LookAngles | null;
  isVisible: boolean;
}

const EMPTY: LiveTelemetry = { satelliteId: null, position: null, lookAngles: null, isVisible: false };

let snapshot: LiveTelemetry = EMPTY;
const listeners = new Set<() => void>();

function emit(next: LiveTelemetry) {
  snapshot = next;
  listeners.forEach((l) => l());
}

export const liveTelemetry = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  getSnapshot(): LiveTelemetry {
    return snapshot;
  },

  /** Switch to a new selection (or none). Clears data that belonged to the old one. */
  select(satelliteId: string | null, position: LivePosition | null = null) {
    if (snapshot.satelliteId === satelliteId) return;
    emit({ ...EMPTY, satelliteId, position });
  },

  /** Telemetry for the selected satellite from a worker frame. */
  pushTelemetry(
    satelliteId: string,
    data: { position: LivePosition | null; lookAngles: LookAngles | null; isVisible: boolean }
  ) {
    if (satelliteId !== snapshot.satelliteId) return;
    emit({ satelliteId, ...data });
  },
};

/** Subscribe to the whole telemetry snapshot. */
export function useLiveTelemetry(): LiveTelemetry {
  return useSyncExternalStore(liveTelemetry.subscribe, liveTelemetry.getSnapshot);
}

/**
 * Subscribe to a derived primitive (e.g. rounded elevation). The component only
 * re-renders when the selected value changes, not on every snapshot.
 */
export function useLiveTelemetryValue<T extends string | number | boolean | null | undefined>(
  select: (t: LiveTelemetry) => T
): T {
  return useSyncExternalStore(liveTelemetry.subscribe, () => select(liveTelemetry.getSnapshot()));
}
