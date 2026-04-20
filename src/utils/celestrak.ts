/**
 * Fetch TLE data from Celestrak (or a CORS proxy).
 * If the fetch fails (e.g. no network), returns null.
 */

export interface TLEEntry {
  name: string;
  line1: string;
  line2: string;
}

const CELESTRAK_BASE = 'https://celestrak.org/GPTF/gp.php';
const CORS_PROXY = ''; // Leave empty; fetch directly from Celestrak

/**
 * Fetch TLE for a single satellite by NORAD ID.
 */
export async function fetchTLEByNorad(noradId: number): Promise<TLEEntry | null> {
  try {
    const url = `${CELESTRAK_BASE}?CATNR=${noradId}&FORMAT=TLE`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return null;
    const text = await resp.text();
    return parseTLEText(text);
  } catch {
    return null;
  }
}

/**
 * Fetch TLEs for a named group (e.g. 'stations', 'amateur', 'weather').
 */
export async function fetchTLEGroup(
  group: string
): Promise<TLEEntry[]> {
  try {
    const url = `https://celestrak.org/GPTF/gp.php?GROUP=${group}&FORMAT=TLE`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!resp.ok) return [];
    const text = await resp.text();
    return parseTLEBatch(text);
  } catch {
    return [];
  }
}

function parseTLEText(text: string): TLEEntry | null {
  const entries = parseTLEBatch(text);
  return entries[0] ?? null;
}

function parseTLEBatch(text: string): TLEEntry[] {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const entries: TLEEntry[] = [];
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
