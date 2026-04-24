/**
 * Fetch TLE data from Celestrak (or a CORS proxy).
 * If the fetch fails (e.g. no network), returns null.
 */

export interface TLEEntry {
  name: string;
  line1: string;
  line2: string;
}

const CELESTRAK_BASE = 'https://celestrak.org/NORAD/elements/gp.php';
const CORS_PROXY = 'https://api.allorigins.win/raw?url=';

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
      if (text.trim().length > 0) return text;
    } catch {
      // Try the next endpoint if this one fails (e.g. CORS, timeout, network).
    }
  }

  return null;
}

/**
 * Fetch TLE for a single satellite by NORAD ID.
 */
export async function fetchTLEByNorad(noradId: number): Promise<TLEEntry | null> {
  const url = `${CELESTRAK_BASE}?CATNR=${noradId}&FORMAT=TLE`;
  const text = await fetchTextWithFallback(url, 10000);
  if (!text) return null;
  return parseTLEText(text);
}

/**
 * Fetch TLEs for a named group (e.g. 'stations', 'amateur', 'weather').
 */
export async function fetchTLEGroup(
  group: string
): Promise<TLEEntry[]> {
  const url = `${CELESTRAK_BASE}?GROUP=${group}&FORMAT=TLE`;
  const text = await fetchTextWithFallback(url, 15000);
  if (!text) return [];
  return parseTLEBatch(text);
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
