/**
 * Well-known satellites with illustrative TLE data for quick-add.
 * ⚠️  WARNING: These TLEs are stale placeholder data for demonstration only.
 * For accurate real-time tracking you MUST fetch current TLEs from Celestrak
 * (use the "↓ Fetch TLEs" button or visit celestrak.org).
 */

export interface PresetSatellite {
  name: string;
  category: string;
  tle1: string;
  tle2: string;
  notes: string;
  color: string;
}

export const PRESET_SATELLITES: PresetSatellite[] = [
  {
    name: 'ISS (ZARYA)',
    category: 'Space Station',
    tle1: '1 25544U 98067A   24358.50000000  .00010000  00000-0  17000-3 0  9996',
    tle2: '2 25544  51.6419 208.9163 0007417  87.6813 272.5350 15.49999999435779',
    notes: 'Downlink 145.800 MHz FM, Uplink 144.490 MHz',
    color: '#22d3ee',
  },
  {
    name: 'TIANGONG (CSS)',
    category: 'Space Station',
    tle1: '1 48274U 21035A   24358.50000000  .00010000  00000-0  17000-3 0  9992',
    tle2: '2 48274  41.4748  93.0000 0009000  45.0000 315.0000 15.61000000179432',
    notes: 'Chinese Space Station',
    color: '#f59e0b',
  },
  {
    name: 'NOAA 19',
    category: 'Weather',
    tle1: '1 33591U 09005A   24358.50000000  .00000037  00000-0  45000-4 0  9994',
    tle2: '2 33591  99.1904  47.0000 0013000 310.0000  50.0000 14.12000000793524',
    notes: 'APT Downlink 137.100 MHz',
    color: '#34d399',
  },
  {
    name: 'METEOR-M 2',
    category: 'Weather',
    tle1: '1 40069U 14037A   24358.50000000  .00000020  00000-0  20000-4 0  9993',
    tle2: '2 40069  98.6881  47.0000 0005000 180.0000 180.0000 14.20000000543297',
    notes: 'LRPT Downlink 137.100 MHz',
    color: '#a78bfa',
  },
  {
    name: 'FUNCUBE-1 (AO-73)',
    category: 'Amateur Radio',
    tle1: '1 39444U 13066AE  24358.50000000  .00000066  00000-0  80000-4 0  9994',
    tle2: '2 39444  97.7815  47.0000 0056000  83.0000 277.0000 14.82000000573297',
    notes: 'Downlink 145.935 MHz, Uplink 435.150 MHz',
    color: '#fb7185',
  },
  {
    name: 'SO-50 (SAUDISAT 1C)',
    category: 'Amateur Radio',
    tle1: '1 27607U 02058C   24358.50000000  .00000060  00000-0  80000-4 0  9996',
    tle2: '2 27607  64.5620  47.0000 0048000 270.0000  90.0000 14.66000000112358',
    notes: 'Downlink 436.795 MHz FM, Uplink 145.850 MHz (67Hz CTCSS)',
    color: '#38bdf8',
  },
  {
    name: 'GPS BIIR-2  (PRN 13)',
    category: 'Navigation',
    tle1: '1 24876U 97035A   24358.50000000  .00000009  00000-0  00000-0 0  9999',
    tle2: '2 24876  55.4423  47.0000 0123000 300.0000  60.0000  2.00563180196432',
    notes: 'GPS L1: 1575.42 MHz, L2: 1227.60 MHz',
    color: '#facc15',
  },
];
