// The app's pure logic: the start place, the player's texts, and the rows of the lists.
import type { PlayerState } from '../audio/player';
import type { Places, StationRow } from '../data/store';
import { favIds, type Fav } from '../ui/favs';
import { fold } from '../search/fold';

export const NOTE = { noData: 'no signal', noPlace: 'place unknown', again: 'reconnecting…', offline: 'offline, waiting…' };

/** About screen: the attribution text. */
export const ABOUT = [
  'Live radio from places around the world. Drag the map or tap a light to tune in.',
  'No account, no ads. Your favourites stay on this device. A station sees your IP address while you listen, as on its own page.',
  'Station data: Radio Browser (public domain).',
  'Place names: GeoNames (CC BY 4.0).',
  'Map imagery: EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel '
    + 'data 2016), CC BY 4.0, https://maps.eox.at. Tiles tinted.',
  "Globe imagery: We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services "
    + "(GIBS), part of NASA's Earth Science Data and Information System (ESDIS).",
];

/** Storage key 'last'. `id` is the station that was on air. */
export interface Last { place: number; name?: string; cc?: string; id?: string }

/** The player at the bottom and the ring. */
export interface StripModel { name: string; where: string; live: boolean; ring: '' | 'tuning' | 'live' }

/** What covers the map: a list (the place's stations, the new ones worldwide, the favourites, a search) or About. */
export type Sheet = 'place' | 'new' | 'favs' | 'search' | 'about';

/** One row of a list; `fav` is null where a ♥ makes no sense (a place found by the search). */
export interface Row { id: string; name: string; sub: string; fav: boolean | null; on: boolean }

/** Index of the place with the most stations among those `pick` accepts; -1 when none. */
export function biggest(places: Places, pick: (i: number) => boolean): number {
  let best = -1;
  for (let i = 0; i < places.n; i++) if (pick(i) && (best < 0 || places.count[i] > places.count[best])) best = i;
  return best;
}

function resolveLast(places: Places, last: Last | null): number {
  if (!last || typeof last.place !== 'number') return -1;
  const p = last.place;
  const inRange = Number.isInteger(p) && p >= 0 && p < places.n;
  if (inRange && (last.name === undefined || places.name[p] === last.name)) return p;
  if (typeof last.name !== 'string') return -1;
  return biggest(places, i => places.name[i] === last.name && (!last.cc || places.cc[i] === last.cc));
}

/** ?place= query, then the saved place, then the biggest place in the device time zone, then the biggest overall. */
export function startPlace(places: Places, query: string | null, last: Last | null, deviceTz: string): number {
  if (query) {
    const q = fold(query);
    const named = biggest(places, i => fold(places.name[i]) === q);
    if (named >= 0) return named;
  }
  const l = resolveLast(places, last);
  if (l >= 0) return l;
  const t = deviceTz ? biggest(places, i => places.tz[i] === deviceTz) : -1;
  return t >= 0 ? t : biggest(places, () => true);
}

/** What goes into storage key 'last': the index plus the name, which finds the place again in a new dataset. */
export function lastOf(places: Places, p: number): Last {
  return { place: p, name: places.name[p], cc: places.cc[p] };
}

let regions: Intl.DisplayNames | null = null;

export function countryName(cc: string): string {
  try {
    regions ??= new Intl.DisplayNames(['en'], { type: 'region' });
    return regions.of(cc) ?? cc;
  } catch {
    return cc;
  }
}

export function localTime(tz: string, now: Date): string {
  if (!tz) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(now);
  } catch {
    return '';
  }
}

export const stationCount = (n: number) => `${n} station${n === 1 ? '' : 's'}`;

export function statusText(s: PlayerState): string {
  return s === 'playing' ? 'live' : s === 'loading' ? 'tuning…' : s === 'error' ? 'no signal' : '';
}

export const msToNextMinute = (nowMs: number) => 60000 - (nowMs % 60000);

/** The app's CSS size: the window's, or a small phone's while it reports none yet. */
export const viewport = (w: number, h: number) => ({ w: w > 0 ? w : 360, h: h > 0 ? h : 640 });

/**
 * The player: the station on air or being tuned (amber while live) or the place's station count, then
 * "Place · Country · HH:MM · state"; a note stands in for the state.
 */
export function stripModel(
  places: Places, place: number, state: PlayerState, station: StationRow | null, note: string, now: Date,
): StripModel {
  if (place < 0) return { name: '', where: note, live: false, ring: '' };
  const here = station && station.place === place ? station : null;
  const live = state === 'playing' && here !== null;
  return {
    name: here ? here.name : stationCount(places.count[place]),
    where: [places.name[place], countryName(places.cc[place]), localTime(places.tz[place], now), note || statusText(state)]
      .filter(Boolean).join(' · '),
    live,
    ring: live ? 'live' : state === 'loading' ? 'tuning' : '',
  };
}

function allowedUrl(u: string): boolean {
  try {
    const { protocol, hostname } = new URL(u);
    return protocol === 'https:' && hostname !== 'radio.garden' && !hostname.endsWith('.radio.garden');
  } catch {
    return false;
  }
}

/** Defence in depth over the build filters: https streams only, and never a radio.garden host. */
export const playable = (rows: StationRow[]) => rows.filter(r => allowedUrl(r.url));

/** The place's stations, favourites first; `on` is the id of the station on air. */
export function placeRows(rows: StationRow[], favs: Fav[], on: string | undefined): Row[] {
  const ids = favIds(favs);
  const row = (r: StationRow): Row => ({ id: r.id, name: r.name, sub: r.tags.slice(0, 2).join(' · '), fav: ids.has(r.id), on: r.id === on });
  return [...rows.filter(r => ids.has(r.id)), ...rows.filter(r => !ids.has(r.id))].map(row);
}

/** The favourites or the new stations worldwide, in the order given, each with its place. */
export function worldRows(items: Fav[], favs: Fav[], on: string | undefined): Row[] {
  const ids = favIds(favs);
  return items.map(f => ({
    id: f.id,
    name: f.name || 'Saved station',
    sub: f.placeName ? `${f.placeName}, ${countryName(f.cc)}` : 'place unknown',
    fav: ids.has(f.id),
    on: f.id === on,
  }));
}

/** The places a search found; a row's id is the place's index. */
export const foundRows = (places: Places, found: number[]): Row[] => found.map(p => ({
  id: String(p), name: places.name[p], sub: `${countryName(places.cc[p])} · ${stationCount(places.count[p])}`, fav: null, on: false,
}));
