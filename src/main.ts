// Skywave: live radio on a globe, for the phone (docs/superpowers/specs/2027-01-02-skywave-phone-design.md). It began as a
// rabbit r1 creation; that version is in the git history up to 2027-01-02. The map fills the screen, the ring in its
// middle tunes the place under it, and the player at the bottom steps through stations. The place search's city list
// (cities.js) and the WebGL globe (globe-gl.js) are files of their own, loaded when needed.
import css from './ui/styles.css';
import {
  NOTE, foundRows, lastOf, msToNextMinute, placeRows, playable, startPlace, stationCount, stripModel, viewport, worldRows,
  type Last, type Sheet,
} from './app/logic';
import { introZoom, landingZoom, wantsIntro } from './app/intro';
import { DROPPED, Player } from './audio/player';
import { createStatic, type Static } from './audio/static';
import { Tuner } from './audio/tuner';
import { CONNECT_TIMEOUT_MS, GL_PROBE_FRAMES, INTRO_DIVE_MS, INTRO_MS, RB_BASE, SETTLE_MS, TEXTURE_URL } from './config';
import { DataStore, type NewStation, type StationRow } from './data/store';
import { bindGestures } from './input/gestures';
import { globeMode, loadGlGlobe, probeVerdict } from './map/gl-load';
import { Globe, loadTexture } from './map/globe';
import { minCountForZoom } from './map/lod';
import { TILE_SOURCE } from './map/tile-source';
import { mercatorBase, TileLayer } from './map/tiles';
import { MapView, viewSize } from './map/view';
import { buildWalk, stepWalk } from './map/walk';
import { lazyImport } from './platform/lazy';
import { mediaSession } from './platform/media';
import { loadJson, saveJson } from './platform/storage';
import { createSearch, type Search } from './search/search';
import { favOf, favsDoc, FAVS_KEY, LEGACY_FAVS_KEY, loadFavs, resolveFavs, toggleFav, type Fav } from './ui/favs';
import { AppScreen } from './ui/screen';

/** A tap this close to a light (px) picks it. */
const TAP_RADIUS = 24;
/** The waits (s) before each try to get a broken stream back; then the app gives up. STEADY_S of play start them over. */
const RETRY_S = [0, 2, 5, 15, 30, 60];
const STEADY_S = 60;
/** After this long (s) without a network the radio does not start again by itself. */
const OFFLINE_S = 600;

const style = document.createElement('style');
style.textContent = css;
document.head.appendChild(style);

const screen = new AppScreen();
const size = viewport(window.innerWidth, window.innerHeight);
screen.fit(size.w, size.h);   // before MapView measures #app

const audio = new Audio();
audio.preload = 'none';
let noise: Static | undefined;

async function boot(): Promise<() => void> {
  const data = new DataStore('data/');
  const [places, texture] = await Promise.all([data.load(), loadTexture(TEXTURE_URL)]);
  const walk = buildWalk(places.lon, places.lat);
  const last = loadJson<Last | null>('last', null);
  // Favourites with their names and places; ids saved by an old version are carried over unresolved.
  let favs: Fav[] = loadFavs(loadJson<unknown>(FAVS_KEY, null), loadJson<unknown>(LEGACY_FAVS_KEY, null), places);
  const query = new URLSearchParams(location.search).get('place');
  const first = startPlace(places, query, last, Intl.DateTimeFormat().resolvedOptions().timeZone);
  const landZ = landingZoom(location.search);
  const intro = wantsIntro(location.search);    // the whole globe first (not with ?intro=0)

  let cur = -1;              // the selected place; only onPick (the view's report) sets it
  let started = false;       // the gate was tapped: audio is unlocked, a pick tunes
  let want: { place: number; id: string } | null = null;   // a station chosen in a worldwide list, played when its place is picked
  let note = '';
  let globeLine = 'globe: starting';   // About's last line: the renderer the globe uses, and why
  let sheet: Sheet | null = null;  // what covers the map (openSheet)
  let listed: StationRow[] = [];   // the place list's rows, as shown
  let news: NewStation[] = [];
  let found: number[] = [];        // the search's places, as shown
  let typed = '';
  let fillReq = 0;                 // the latest request for rows: an older one that arrives late is dropped
  let popping = 0;                 // our own history.back() calls whose popstate is still to come

  // A carried-over favourite is resolved when a country's list holding it loads.
  data.onRows = rows => {
    const next = resolveFavs(favs, rows, places);
    if (!next) return;
    favs = next;
    saveJson(FAVS_KEY, favsDoc(favs));
    if (sheet === 'favs') void fill();
  };

  // The exact station last playing, if it is still in that place's list: the gate offers to resume it.
  let resumeStation: StationRow | null = null;
  if (first >= 0 && last?.id) {
    try {
      resumeStation = playable(await data.stationsFor(first)).find(r => r.id === last.id) ?? null;
    } catch { /* no list yet: no offer, the start place still stands */ }
  }
  if (resumeStation) screen.offerResume(resumeStation.name);

  /** The station on air, being connected, or last heard, when it is one of the selected place. */
  const station = () => [tuner.trying, tuner.station].find(s => s?.place === cur) ?? null;
  const isOn = () => player.state === 'playing' || player.state === 'loading' || lost > 0;
  const isFav = (id: string) => favs.some(f => f.id === id);
  const render = () => {
    const m = stripModel(places, cur, player.state, station(), note, new Date());
    const s = station();
    screen.render(m, isOn(), s && isFav(s.id));
    if (started && cur >= 0) tellSystem(m.name, places.name[cur], isOn());
  };

  // A stream that breaks off (its server, or the phone changing networks) is connected again, a few times and ever later;
  // without a network it waits for one. `lost` is when it broke off, 0 while nothing is being brought back.
  let lost = 0;
  let tries = 0;
  let since = 0;   // when the stream last began to play
  let retry: ReturnType<typeof setTimeout> | undefined;
  const settle = () => { lost = 0; clearTimeout(retry); };
  const bringBack = () => {
    clearTimeout(retry);
    if (!navigator.onLine) { note = NOTE.offline; render(); return; }
    if (tries >= RETRY_S.length) { settle(); note = NOTE.noData; render(); return; }
    note = NOTE.again;
    render();
    retry = setTimeout(() => { void tuner.again().then(ok => { if (!ok && lost) bringBack(); }); }, RETRY_S[tries++] * 1000);
  };
  window.addEventListener('online', () => {
    if (!lost) return;
    if (Date.now() - lost > OFFLINE_S * 1000) { settle(); note = ''; render(); return; }
    tries = 0;
    bringBack();
  });
  const player = new Player(audio, (s, why) => {
    note = '';
    if (why === DROPPED) {
      if (Date.now() - since > STEADY_S * 1000) tries = 0;
      lost ||= Date.now();
      bringBack();
      return;
    }
    if (s === 'playing') { settle(); since = Date.now(); } else if (s === 'idle') settle(); else if (lost) note = NOTE.again;
    render();
  }, CONNECT_TIMEOUT_MS);
  const tuner = new Tuner({
    player,
    stations: p => data.stationsFor(p).then(playable),
    // Called right after the tuner has set its station: counts the click, as Radio Browser asks its clients to.
    report: id => {
      void fetch(`${RB_BASE}/json/url/${encodeURIComponent(id)}`).catch(() => {});
      persistLast();
      render();
      if (sheet && sheet !== 'search') void fill();   // the list marks the station on air
    },
    noise: { start() { noise?.start(); }, stop() { noise?.stop(); } },
    fail: () => { note = NOTE.noData; render(); },
  }, SETTLE_MS);
  const persistLast = () => {
    if (cur < 0) return;
    saveJson('last', { ...lastOf(places, cur), id: tuner.station?.place === cur ? tuner.station.id : undefined });
  };

  const { w, h } = viewSize(screen.canvas);
  const globe = new Globe(texture.tex, texture.TW, texture.TH, w, h);
  const tiles = new TileLayer(TILE_SOURCE, () => map.wake());   // a tile only loads after the map asked for it
  tiles.base = mercatorBase(texture.tex, texture.TW, texture.TH);   // the globe's imagery under the tiles: never black
  const map = new MapView(screen.canvas, places, globe, tiles, p => onPick(p));
  map.onFrame = g => screen.setAttribution(g ? '' : TILE_SOURCE.attribution);
  // The WebGL globe: forced by ?globe=gl or ?globe=mediump, or in auto mode where its probe (GL_PROBE_FRAMES frames on
  // the still hidden canvas, usually behind the gate) finds it fast enough. Until it is decided, and whenever it cannot
  // draw, the Canvas 2D globe does. About names the choice in `globeLine`, once per run. Only the texture's data goes
  // along (a view of the same buffer, no copy), so nothing here keeps `texture` alive. The Canvas 2D globe lets go of
  // the untinted data once tinted; a WebGL globe in use keeps it, to rebuild after a lost context.
  const glMode = globeMode(location.search);
  const fallback = (why: string) => { globeLine = `globe: Canvas 2D, ${why}`; };
  void loadGlGlobe(__GL_JS__, screen.glCanvas, glMode, { data: new Uint8Array(texture.tex.buffer), w: texture.TW, h: texture.TH }, map.glow)
    .then(async g => {
      let line = `globe: ${g.info}, forced`;
      g.onState = ok => { if (ok) globeLine = line; else fallback('context lost'); map.wake(); };   // a loss in the probe too
      if (glMode === 'auto') {
        let why = '';   // an error in the probe's frames
        const v = probeVerdict(await g.probe(GL_PROBE_FRAMES, () => map.drawProbe(g)).catch((e: Error) => { why = `probe: ${e.message}`; return []; }));
        if (why || !v.ok || !g.ok) { fallback(why || (g.ok ? `slow (${v.median.toFixed(1)} ms)` : 'context lost')); g.dispose(); return; }
        line = `globe: ${g.info}, ${v.median.toFixed(1)} ms`;
      }
      globeLine = line;
      map.useGl(g);
    }, (e: Error) => fallback(e.message));

  /** `globeLine` with the median time of the last globe frames, once the globe has drawn: whether it is smooth here. */
  const techLine = () => {
    const ms = map.frameMs.filter((_, i) => map.frameGlobe[i]).sort((a, b) => a - b);
    return ms.length ? `${globeLine}, frames ${ms[ms.length >> 1].toFixed(1)} ms` : globeLine;
  };

  const go = (p: number, id?: string) => {
    cur = p;
    note = '';
    settle();
    tries = 0;
    if (id) void tuner.resume(p, id); else tuner.select(p);
    render();
    persistLast();   // the place only for now; a play fills in the station
    if (sheet === 'place') void fill();   // next and previous may change the city under its open list
  };

  // The view reports every selection: an explicit one (map.select) at once, a drag when the map settles.
  const onPick = (p: number) => {
    const id = want && want.place === p ? want.id : undefined;
    want = null;
    if (started) go(p, id);
    else { cur = p; render(); }   // before the gate tap: the player follows; nothing tunes, nothing is saved
  };

  /** The search and the worldwide lists jump anywhere: the map arcs there and lands at the landing zoom or closer. */
  const jump = (p: number) => map.select(p, Math.max(map.targetZ, landZ));

  // The start (src/app/intro.ts): the whole globe for INTRO_MS, then the dive. Any input meanwhile ends it where the map
  // is: never fight the user.
  let introTimer: ReturnType<typeof setTimeout> | undefined;
  const endIntro = () => {
    clearTimeout(introTimer);
    for (const e of ['pointerdown', 'keydown', 'wheel']) window.removeEventListener(e, endIntro, true);
  };
  const startIntro = (p: number) => {
    const lon = places.lon[p], lat = places.lat[p];
    map.show({ lon, lat, z: introZoom(lat, map.w, map.h) });
    for (const e of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(e, endIntro, true);
    introTimer = setTimeout(() => { endIntro(); map.flyTo(lon, lat, landZ, false, INTRO_DIVE_MS); }, INTRO_MS);
  };

  const toggle = () => {
    const waiting = lost > 0 && player.state === 'error';   // between two tries: nothing to stop but the next one
    settle();
    tries = 0;
    note = '';
    if (!waiting) void tuner.toggle();
    render();
  };
  /** The place's next or previous station; past the ends, the next or previous place the map shows at this zoom. */
  const step = (dir: 1 | -1) => {
    endIntro();
    settle();
    tries = 0;
    if (tuner.step(dir)) return;
    const min = minCountForZoom(map.targetZ);
    const p = stepWalk(walk, cur, dir, i => places.count[i] >= min);
    if (p >= 0) map.select(p);
  };
  const like = (f: Fav) => {
    favs = toggleFav(favs, f);
    saveJson(FAVS_KEY, favsDoc(favs));
    render();
    if (sheet) void fill();
  };

  // The sheet: one list, or About, over the map. While it is open one history entry stands for it, so the phone's back
  // gesture closes the sheet and not the app. Closing it any other way takes the entry off again (history.back(), whose
  // popstate `popping` counts), so the history never grows. Inside another page (a widget) the history is that page's.
  const framed = window !== window.top;
  const openSheet = (s: Sheet | null) => {
    if (s === sheet && s !== 'search') s = null;   // its own button closes it
    if (s === sheet) return;
    const was = sheet;
    sheet = s;
    fillReq++;
    screen.openSheet(s);
    if (!framed && s && !was) history.pushState('sheet', '');
    else if (!framed && !s && was && history.state === 'sheet') { popping++; history.back(); }
    if (s === 'about') screen.showTech(techLine()); else if (s === 'search') { typed = ''; void loadCities(); search(); } else if (s) void fill();
  };
  window.addEventListener('popstate', () => {
    if (popping) { popping--; return; }   // our own step back
    if (!sheet) return;
    sheet = null;
    fillReq++;
    screen.openSheet(null);
  });

  /** Fills the open station list. */
  const fill = async () => {
    const req = ++fillReq, on = tuner.station?.id;
    if (sheet === 'place') {
      const at = cur;
      listed = at >= 0 ? await data.stationsFor(at).then(playable).catch((): StationRow[] => []) : [];
      if (req !== fillReq) return;
      screen.showRows(`${places.name[at]} · ${stationCount(listed.length)}`, placeRows(listed, favs, on), 'No stations loaded. Are you online?');
    } else if (sheet === 'new') {
      news = await data.newStations().catch((): NewStation[] => news);
      if (req !== fillReq) return;
      screen.showRows(`New stations worldwide · ${news.length}`, worldRows(news, favs, on), 'No new stations yet. The list fills every night.');
    } else if (sheet === 'favs') {
      screen.showRows(`My favourites · ${favs.length}`, worldRows(favs, favs, on), 'No favourites yet. Tap the ♥ of a station to add it.');
    }
  };

  let finder: Search | null = null;
  const langs = [...new Set(['en', ...navigator.languages])];
  let citiesLoad: Promise<void> | undefined;
  /** Without the city list (still loading, or failed: then the next search tries again) places and countries are found. */
  const loadCities = () => citiesLoad ??= lazyImport<{ CITIES: string }>(__CITIES_JS__).then(m => {
    finder = createSearch(places, m.CITIES, langs);
    if (sheet === 'search') search();
  }, () => { citiesLoad = undefined; });
  const search = () => {
    finder ??= createSearch(places, '', langs);
    found = finder(typed);
    screen.showRows('', foundRows(places, found), typed.trim() ? 'Nothing found. Try the name in English.' : '');
  };

  /**
   * Plays a station of a worldwide list: the rows have no stream URL, so the tuner plays it by id once the map picks its
   * place. A favourite whose place is not known (yet) cannot fly anywhere.
   */
  const playWorld = (f: Fav) => {
    if (f.place < 0) { note = NOTE.noPlace; render(); return; }
    want = { place: f.place, id: f.id };
    jump(f.place);
  };

  const pick = (id: string) => {
    const s = sheet;
    openSheet(null);
    if (s === 'search') jump(Number(id));
    else if (s === 'place') {
      const r = listed.find(x => x.id === id);
      if (r?.place === cur) go(cur, r.id); else if (r) playWorld(favOf(r, places));   // the city changed under the list
    } else {
      const f = (s === 'new' ? news : favs).find(x => x.id === id);
      if (f) playWorld(f);
    }
  };

  const tellSystem = mediaSession({
    play: () => { if (!isOn()) toggle(); },
    stop: () => { if (isOn()) toggle(); },
    next: () => step(1),
    prev: () => step(-1),
  });

  window.addEventListener('resize', () => {
    const s = viewport(window.innerWidth, window.innerHeight);
    screen.fit(s.w, s.h);
    const v = viewSize(screen.canvas);
    map.resize(v.w, v.h);
  });

  Object.assign(window, {   // for the browser tests
    __view: map,
    __app: {
      places,
      place: () => cur,
      station: () => tuner.station,
      state: () => player.state,
      audio,
      favs: () => favs,
      globe: techLine,
    },
  });

  if (first >= 0) {
    map.cam = { lon: places.lon[first], lat: places.lat[first], z: landZ };   // behind the gate: the landing's tiles load
    map.select(first);   // onPick sets `cur`; the gate tap tunes it
  }
  map.wake();
  const tick = () => { render(); setTimeout(tick, msToNextMinute(Date.now())); };
  tick();

  return () => {   // after the gate tap: the controls and the first tune
    started = true;
    screen.bind({
      sheet: openSheet,
      query: text => { typed = text; search(); },
      go: () => { if (found.length) pick(String(found[0])); },
      pick,
      like: id => {
        const row = listed.find(r => r.id === id);
        const f = sheet === 'place' ? row && favOf(row, places) : (sheet === 'new' ? news : favs).find(x => x.id === id);
        if (f) like(f);
      },
      toggle,
      step,
      heart: () => { const s = station(); if (s) like(favOf(s, places)); },
    });
    bindGestures(screen.canvas, {
      hold: on => map.hold(on),
      panBy: (dx, dy) => map.panBy(dx, dy),
      zoom: dz => map.zoomLive(dz),
      tap: (x, y) => { const p = map.placeAt(x, y, TAP_RADIUS); if (p >= 0 && p !== cur) map.select(p); },
      doubleTap: () => map.zoomBy(1),
    });
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') { openSheet(null); return; }
      if (sheet || e.ctrlKey || e.metaKey || e.altKey) return;
      const key: Record<string, () => void> = {
        ArrowRight: () => step(1), ArrowLeft: () => step(-1), '+': () => map.zoomBy(1), '-': () => map.zoomBy(-1),
      };
      if (e.key === ' ' && !(e.target as Element).closest('button')) { e.preventDefault(); toggle(); } else key[e.key]?.();
    });
    if (cur >= 0 && intro) startIntro(cur);
    if (cur >= 0) go(cur, resumeStation?.id);
  };
}

const ready = boot();
ready.catch((e: Error) => screen.fail(e.message));

screen.onGate(() => {
  noise = createStatic();              // the AudioContext must be created inside the gesture
  void audio.play().catch(() => {});   // unlocks the element while the gesture's activation lasts
  void ready.then(start => start(), () => {});
});
