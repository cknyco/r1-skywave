// The place search: places of the dataset, the world's big cities (./cities.ts) and countries, found while typing by the
// start of any word, whatever the case or accents.
import type { Places } from '../data/store';
import { distanceKm } from '../geo/sphere';
import { fold } from './fold';

/** Common names of countries next to their display names (Intl.DisplayNames), and of big cities. */
const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'US', america: 'US', 'united states of america': 'US', uk: 'GB', britain: 'GB', 'great britain': 'GB',
  england: 'GB', holland: 'NL', turkey: 'TR', turkiye: 'TR', 'czech republic': 'CZ', korea: 'KR', 'ivory coast': 'CI',
  burma: 'MM', swaziland: 'SZ', 'cape verde': 'CV', drc: 'CD', palestine: 'PS', macao: 'MO', uae: 'AE', 'east timor': 'TL',
};
const CITY_ALIASES: Record<string, string> = {
  'new york': 'new york city', nyc: 'new york city', bombay: 'mumbai', calcutta: 'kolkata', madras: 'chennai', saigon: 'ho chi minh city',
  peking: 'beijing', kiev: 'kyiv', cologne: 'koln', munich: 'munchen', vienna: 'wien',
};
/** How many places of a country its name lists. */
const PER_COUNTRY = 12;

/** The places `text` finds, best first. */
export type Search = (text: string, max?: number) => number[];

function countryNames(cc: string, langs: readonly string[]): string[] {
  const out: string[] = [];
  for (const l of langs) {
    try {
      const n = new Intl.DisplayNames([l], { type: 'region' }).of(cc);
      if (n) out.push(n.replace(/\s*\(.*\)/, '').replace(/ SAR China$/, ''));
    } catch { /* a language tag the browser does not know */ }
  }
  return out;
}

/**
 * `cities` is the list of ./cities.ts, '' while it has not loaded; `langs` the languages country names are typed in.
 * Order: a place of exactly that name, a country of exactly that name, places starting with the text, countries
 * starting with it (from 3 letters), places with a later word starting with it; then the most stations first.
 */
export function createSearch(places: Places, cities: string, langs: readonly string[] = ['en']): Search {
  const names = places.name.map(fold);
  const byCountry = new Map<string, number[]>();
  for (let i = 0; i < places.n; i++) {
    const l = byCountry.get(places.cc[i]);
    if (l) l.push(i); else byCountry.set(places.cc[i], [i]);
  }
  const countries: [string, string][] = Object.entries(COUNTRY_ALIASES);
  for (const [cc, l] of byCountry) {
    l.sort((a, b) => places.count[b] - places.count[a]);
    for (const n of countryNames(cc, langs)) countries.push([fold(n), cc]);
  }
  const towns = cities.split(';').filter(Boolean).map(e => {
    const [name, cc, lat, lon] = e.split(',');
    return { name: fold(name), cc, lat: Number(lat) / 10, lon: Number(lon) / 10, place: -2 };
  });

  /** The dataset's place for a big city: the one of its name within 50 km, else the biggest within 50 km; -1 for none. */
  function townPlace(t: typeof towns[number]): number {
    if (t.place !== -2) return t.place;
    let best = -1;
    for (const i of byCountry.get(t.cc) ?? []) {   // most stations first
      if (distanceKm(t.lon, t.lat, places.lon[i], places.lat[i]) > 50) continue;
      if (names[i] === t.name) { best = i; break; }
      if (best < 0) best = i;
    }
    return t.place = best;
  }

  const rankOf = (name: string, q: string) => (name === q ? 0 : name.startsWith(q) ? 2 : name.includes(` ${q}`) ? 4 : -1);

  return (text, max = 40) => {
    const q = fold(text);
    if (!q) return [];
    const rank = new Map<number, number>();
    const add = (p: number, r: number) => { if (p >= 0 && r >= 0 && r < (rank.get(p) ?? 9)) rank.set(p, r); };
    const city = (name: string) => {
      names.forEach((n, i) => add(i, rankOf(n, name)));
      for (const t of towns) { const r = rankOf(t.name, name); if (r >= 0) add(townPlace(t), r); }
    };
    city(q);
    for (const [alias, name] of Object.entries(CITY_ALIASES)) if (q.length > 2 && alias.startsWith(q)) city(name);
    for (const [name, cc] of countries) {
      const r = name === q ? 1 : q.length > 2 && name.startsWith(q) ? 3 : -1;
      if (r >= 0) for (const p of (byCountry.get(cc) ?? []).slice(0, PER_COUNTRY)) add(p, r);
    }
    return [...rank].sort(([a, x], [b, y]) => x - y || places.count[b] - places.count[a]).slice(0, max).map(([p]) => p);
  };
}
