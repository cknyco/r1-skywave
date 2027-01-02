import { describe, expect, it } from 'vitest';
import type { PlayerState } from '../../src/audio/player';
import type { Places, StationRow } from '../../src/data/store';
import { favOf, unresolved } from '../../src/ui/favs';
import {
  ABOUT, NOTE, countryName, foundRows, lastOf, localTime, msToNextMinute, placeRows, playable, startPlace, stationCount,
  statusText, stripModel, viewport, worldRows,
} from '../../src/app/logic';

const places: Places = {
  v: 't', n: 5,
  lat: Float32Array.from([52.5, 48.1, 35.7, -23.5, 40.7]),
  lon: Float32Array.from([13.4, 11.6, 139.7, -46.6, -74.0]),
  count: Uint16Array.from([68, 30, 50, 40, 90]),
  name: ['Berlin', 'Munich', 'Tokyo', 'São Paulo', 'New York'],
  cc: ['DE', 'DE', 'JP', 'BR', 'US'],
  tz: ['Europe/Berlin', 'Europe/Berlin', 'Asia/Tokyo', 'America/Sao_Paulo', 'America/New_York'],
};

const row = (id: string, place = 0, url = `https://${id}.example/stream`): StationRow =>
  ({ place, id, name: id.toUpperCase(), url, codec: 'MP3', bitrate: 128, tags: [] });

const at = new Date('2026-09-26T12:34:00Z');

describe('start place', () => {
  it('takes ?place= first, folding case and accents', () => {
    expect(startPlace(places, 'Berlin', null, '')).toBe(0);
    expect(startPlace(places, 'munich', { place: 2 }, '')).toBe(1);
    expect(startPlace(places, 'Sao Paulo', null, '')).toBe(3);
  });

  it('falls back to the saved place when the query matches nothing', () => {
    expect(startPlace(places, 'Atlantis', { place: 2, name: 'Tokyo', cc: 'JP' }, 'Europe/Berlin')).toBe(2);
    expect(startPlace(places, null, { place: 1 }, 'Europe/Berlin')).toBe(1);
  });

  it('finds the saved place by name when the nightly data moved its index', () => {
    expect(startPlace(places, null, { place: 2, name: 'Munich', cc: 'DE' }, '')).toBe(1);
  });

  it('ignores a saved place that is out of range or gone', () => {
    expect(startPlace(places, null, { place: 99 }, 'Asia/Tokyo')).toBe(2);
    expect(startPlace(places, null, { place: -1 }, 'Asia/Tokyo')).toBe(2);
    expect(startPlace(places, null, { place: 2, name: 'Gone', cc: 'JP' }, 'America/Sao_Paulo')).toBe(3);
  });

  it('then takes the biggest place in the device time zone', () => {
    expect(startPlace(places, null, null, 'Europe/Berlin')).toBe(0);
    expect(startPlace(places, null, null, 'Asia/Tokyo')).toBe(2);
  });

  it('then the biggest place overall, not simply the first one', () => {
    expect(startPlace(places, null, null, 'Pacific/Fiji')).toBe(4);
    expect(startPlace(places, null, null, '')).toBe(4);
  });

  it('saves the name with the index so a later dataset can find it again', () => {
    expect(lastOf(places, 2)).toEqual({ place: 2, name: 'Tokyo', cc: 'JP' });
  });
});

describe('text', () => {
  it('names countries in English and falls back to the code', () => {
    expect(countryName('DE')).toBe('Germany');
    expect(countryName('JP')).toBe('Japan');
    expect(countryName('X1')).toBe('X1');
    expect(countryName('')).toBe('');
  });

  it('formats the local time of a time zone as HH:MM', () => {
    expect(localTime('Europe/Berlin', at)).toBe('14:34');
    expect(localTime('Asia/Tokyo', at)).toBe('21:34');
    expect(localTime('America/New_York', at)).toBe('08:34');
    expect(localTime('Europe/Berlin', new Date('2026-09-26T22:05:00Z'))).toBe('00:05');
  });

  it('leaves the time out for a missing or unknown time zone', () => {
    expect(localTime('', at)).toBe('');
    expect(localTime('Not/AZone', at)).toBe('');
  });

  it('counts stations', () => {
    expect(stationCount(1)).toBe('1 station');
    expect(stationCount(68)).toBe('68 stations');
  });

  it('maps player states to the status line', () => {
    const s: Record<PlayerState, string> = { idle: '', loading: 'tuning…', playing: 'live', error: 'no signal' };
    for (const k of Object.keys(s) as PlayerState[]) expect(statusText(k)).toBe(s[k]);
  });

  it('never mentions the forbidden name in UI text', () => {
    for (const s of [...Object.values(NOTE), ...ABOUT]) expect(s.toLowerCase()).not.toContain('garden');
  });

  it('credits every data and imagery source on the About screen (A.8)', () => {
    const text = ABOUT.join(' ');
    for (const s of ['Radio Browser (public domain)', 'GeoNames (CC BY 4.0)', 'EOX IT Services GmbH',
      'Copernicus Sentinel data 2016', 'CC BY 4.0, https://maps.eox.at', "NASA's Global Imagery Browse Services (GIBS)"]) {
      expect(text).toContain(s);
    }
  });

  it('refreshes the clock on the next minute boundary', () => {
    expect(msToNextMinute(0)).toBe(60000);
    expect(msToNextMinute(59999)).toBe(1);
    expect(msToNextMinute(120500)).toBe(59500);
  });

  it('fills the window, with a small phone when the size is unknown', () => {
    expect(viewport(412, 915)).toEqual({ w: 412, h: 915 });
    expect(viewport(0, 0)).toEqual({ w: 360, h: 640 });
  });
});

describe('player texts', () => {
  it('is empty before a place is known', () => {
    expect(stripModel(places, -1, 'idle', null, '', at)).toEqual({ name: '', where: '', live: false, ring: '' });
  });

  it('shows the live station, then place, country, local time and state', () => {
    expect(stripModel(places, 0, 'playing', row('dlf', 0), '', at))
      .toEqual({ name: 'DLF', where: 'Berlin · Germany · 14:34 · live', live: true, ring: 'live' });
  });

  it('shows the station count while nothing of this place plays, and a spinning ring while connecting', () => {
    expect(stripModel(places, 2, 'loading', row('dlf', 0), '', at))
      .toEqual({ name: '50 stations', where: 'Tokyo · Japan · 21:34 · tuning…', live: false, ring: 'tuning' });
  });

  it('keeps a stopped station, without the live colour', () => {
    expect(stripModel(places, 0, 'idle', row('dlf', 0), '', at)).toEqual({ name: 'DLF', where: 'Berlin · Germany · 14:34', live: false, ring: '' });
  });

  it('a note stands in for the state', () => {
    expect(stripModel(places, 0, 'idle', null, NOTE.noPlace, at).where).toBe('Berlin · Germany · 14:34 · place unknown');
  });
});

describe('stations the app may play', () => {
  it('keeps https streams only and never a radio.garden host', () => {
    const rows = [
      row('ok'),
      row('plain', 0, 'http://plain.example/stream'),
      row('rg', 0, 'https://radio.garden/api/listen/x'),
      row('rg2', 0, 'https://cdn.radio.garden/x'),
      row('bad', 0, 'not a url'),
    ];
    expect(playable(rows).map(r => r.id)).toEqual(['ok']);
  });
});

describe('list rows', () => {
  const favs = [favOf(row('b'), places), unresolved('x')];

  it('a place lists its favourites first, two tags each, and marks the station on air', () => {
    const rows = placeRows([{ ...row('a'), tags: ['jazz', 'soul', 'funk'] }, row('b')], favs, 'a');
    expect(rows).toEqual([
      { id: 'b', name: 'B', sub: '', fav: true, on: false },
      { id: 'a', name: 'A', sub: 'jazz · soul', fav: false, on: true },
    ]);
  });

  it('a worldwide list names the place; a favourite without one says so', () => {
    expect(worldRows(favs, favs, undefined)).toEqual([
      { id: 'b', name: 'B', sub: 'Berlin, Germany', fav: true, on: false },
      { id: 'x', name: 'Saved station', sub: 'place unknown', fav: true, on: false },
    ]);
  });

  it('a found place has its country and station count, and no ♥', () => {
    expect(foundRows(places, [2])).toEqual([{ id: '2', name: 'Tokyo', sub: 'Japan · 50 stations', fav: null, on: false }]);
  });
});
