import tzLookup from 'tz-lookup';

export function resolveObserverTimeZone(latitude: number, longitude: number): string {
  try {
    return tzLookup(latitude, longitude);
  } catch {
    return 'UTC';
  }
}

export function formatTimeInTimeZone(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const map = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== 'literal') map.set(part.type, part.value);
  }

  const year = map.get('year') ?? '0000';
  const month = map.get('month') ?? '00';
  const day = map.get('day') ?? '00';
  const hour = map.get('hour') ?? '00';
  const minute = map.get('minute') ?? '00';
  const second = map.get('second') ?? '00';

  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

export function formatUtcOffsetLabel(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'shortOffset',
    hour12: false,
  });

  const tzPart = formatter
    .formatToParts(date)
    .find((part) => part.type === 'timeZoneName')?.value;

  if (!tzPart || tzPart === 'GMT' || tzPart === 'UTC') {
    return 'UTC+00:00';
  }

  const match = tzPart.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) {
    return tzPart.replace('GMT', 'UTC');
  }

  const sign = match[1];
  const hh = match[2].padStart(2, '0');
  const mm = (match[3] ?? '00').padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}
