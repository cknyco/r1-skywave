import { describe, expect, it } from 'vitest';
import type { Places } from '../../src/data/store';
import { CITIES } from '../../src/search/cities';
import { fold } from '../../src/search/fold';
import { createSearch } from '../../src/search/search';

// A small world shaped like the real dataset: Tokyo's stations sit in "Aoi" and "Fujisawa", "New York" is a one-station
// place upstate next to "New York City", "Russia" is also a tiny place, and there are two Londons and two Parises.
const P = [
  ['Aoi', 'JP', 35.77, 139.81, 1], ['Fujisawa', 'JP', 35.35, 139.44, 1], ['Osaka', 'JP', 34.64, 135.5, 1],
  ['New York City', 'US', 40.71, -74.01, 32], ['New York', 'US', 43.0, -75.0, 1], ['St. Louis', 'US', 38.63, -90.2, 2],
  ['Reading', 'US', 40.34, -75.93, 1],
  ['Russia', 'US', 40.2, -84.4, 1], ['Moscow', 'RU', 55.76, 37.62, 58],
  ['São Paulo', 'BR', -23.55, -46.63, 19], ['Rio de Janeiro', 'BR', -22.91, -43.17, 6],
  ['London', 'GB', 51.51, -0.13, 56], ['London', 'CA', 42.98, -81.25, 4],
  ['Paris', 'FR', 48.85, 2.35, 63], ['Paris', 'US', 33.66, -95.56, 1],
  ['Köln', 'DE', 50.94, 6.96, 35], ['Berlin', 'DE', 52.52, 13.4, 68], ['Nice', 'FR', 43.7, 7.27, 9],
  ['Jackson', 'US', 32.3, -90.18, 2], ['Houston', 'US', 29.76, -95.37, 6], ['Denver', 'US', 39.74, -104.99, 4],
  ['Van', 'TR', 38.5, 43.38, 1], ['Florence', 'IT', 43.77, 11.25, 2], ['Malé', 'MV', 4.18, 73.51, 2],
  ['Paradise', 'US', 36.1, -115.15, 1], ['Bath', 'GB', 51.38, -2.36, 1], ['Surprise', 'US', 33.63, -112.37, 1],
  ['Americana', 'BR', -22.74, -47.33, 1], ['Glasgow', 'GB', 55.86, -4.25, 7],
] as const;

const places: Places = {
  v: 't', n: P.length,
  name: P.map(p => p[0]), cc: P.map(p => p[1]),
  lat: Float32Array.from(P.map(p => p[2])), lon: Float32Array.from(P.map(p => p[3])),
  count: Uint16Array.from(P.map(p => p[4])), tz: P.map(() => ''),
};

describe('fold', () => {
  it('drops case, accents and punctuation, and reads saint as st', () => {
    expect(fold('São Paulo')).toBe('sao paulo');
    expect(fold('Ürümqi')).toBe('urumqi');
    expect(fold('  Köln!? ')).toBe('koln');
    expect(fold('St. Petersburg')).toBe(fold('Saint Petersburg'));
    expect(fold('Łódź')).toBe('lodz');
    expect(fold('Straße')).toBe('strasse');
    expect(fold('Bosnia & Herzegovina')).toBe('bosnia and herzegovina');
    expect(fold('İstanbul')).toBe('istanbul');
  });
});

describe('place search', () => {
  const search = createSearch(places, CITIES, ['en', 'es', 'de']);
  const names = (q: string, max?: number) => search(q, max).map(i => `${places.name[i]} ${places.cc[i]}`);

  it('finds places by the start of a word, whatever the case and accents, most stations first', () => {
    expect(names('SAO')).toEqual(['São Paulo BR']);
    expect(names('lon')).toEqual(['London GB', 'London CA']);
    expect(names('jan')).toEqual(['Rio de Janeiro BR', ...names('jan').slice(1)]);
    expect(names('york').slice(0, 2)).toEqual(['New York City US', 'New York US']);
  });

  it('puts the exact name before longer ones, and "New York" means the city', () => {
    expect(names('paris')).toEqual(['Paris FR', 'Paris US']);
    expect(names('new york').slice(0, 2)).toEqual(['New York City US', 'New York US']);
  });

  it('a country lists its places, in English, in the phone\'s languages and by a common name', () => {
    for (const q of ['Germany', 'alemania', 'Deutschland', 'deutsch']) expect(names(q)).toEqual(['Berlin DE', 'Köln DE']);
    expect(names('usa', 2)).toEqual(['New York City US', 'Houston US']);
    expect(names('ge')).toEqual([]);   // two letters are not a country yet
  });

  it('a big city without a place of its own finds the biggest place within 50 km', () => {
    expect(names('tokyo')).toEqual(['Aoi JP']);
    expect(names('kiev')).toEqual([]);   // none of its country here
  });

  it('knows other names of cities', () => {
    expect(names('cologne')).toEqual(['Köln DE']);
  });

  it('works without the city list, and finds nothing for nothing', () => {
    expect(createSearch(places, '')('berlin')).toEqual([16]);
    for (const q of ['', '  ', '¿?', 'atlantis']) expect(names(q)).toEqual([]);
  });
});

describe('the generated city list', () => {
  it('has capitals and big cities as "name,cc,lat×10,lon×10", no districts', () => {
    const entries = CITIES.split(';').map(e => e.split(','));
    expect(entries.length).toBeGreaterThan(600);
    for (const e of entries) {
      expect(e).toHaveLength(4);
      expect(e[1]).toMatch(/^[A-Z]{2}$/);
      expect(Math.abs(Number(e[2]))).toBeLessThanOrEqual(900);
      expect(Math.abs(Number(e[3]))).toBeLessThanOrEqual(1800);
    }
    const names = entries.map(e => e[0]);
    for (const c of ['Tokyo', 'New York City', 'Berlin', 'Canberra', 'Reykjavík']) expect(names).toContain(c);
    expect(names).not.toContain('Kowloon');   // PPLX districts are left out
  });
});
