import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ZOOM_DEFAULT } from '../src/config';
import { smallPlaces } from './data';
import { fakeStreams, newStations, offline } from './net';
import { noIntro, tuneIn } from './ui';

// The app on a phone. Nothing leaves localhost (e2e/net.ts): map tiles come from a fixture, streams are faked, and
// data/new.json is absent unless a test serves one.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'de-DE' });

const app = (page: Page) => page.evaluate(() => {
  const a = (window as any).__app, v = (window as any).__view;
  return { place: a.place() as number, name: a.places.name[a.place()] as string, station: a.station()?.id as string | undefined,
    state: a.state() as string, src: a.audio.src as string, z: v.cam.z as number };
});
const settled = (page: Page) => page.waitForFunction(() => !(window as any).__view.moving);
const now = (page: Page) => page.locator('#now .name');
const live = (page: Page) => expect(now(page)).toHaveClass(/live/);
const rows = (page: Page) => page.locator('#sheet .row');

test.beforeEach(async ({ page }) => {
  await offline(page);
  await fakeStreams(page);
  await newStations(page);
});

test('a tap on the gate plays the start place; play/stop; nothing forbidden is asked and nothing fails', async ({ page }) => {
  const hosts: string[] = [], errors: string[] = [];
  page.on('request', r => hosts.push(new URL(r.url()).hostname));
  page.on('pageerror', e => errors.push(e.message));
  await tuneIn(page);
  await expect(page.locator('#now .where')).toHaveText(/^Berlin · Germany · \d\d:\d\d · live$/);
  await live(page);
  await page.tap('#bplay');
  await expect(page.locator('#now .where')).toHaveText(/^Berlin · Germany · \d\d:\d\d$/);
  await expect(page.locator('#bplay')).toHaveAccessibleName('Play');
  const before = await app(page);
  await page.tap('#bplay');
  await live(page);
  expect((await app(page)).station).toBe(before.station);
  await expect(page.locator('#bplay')).toHaveAccessibleName('Stop');
  expect(hosts.filter(h => h.includes('garden'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('next and previous go through the stations of the city, and past its ends to the neighbouring city', async ({ page }) => {
  await tuneIn(page);
  await live(page);
  const a = await app(page);
  await page.tap('#bnext');
  await expect.poll(async () => (await app(page)).station).not.toBe(a.station);
  await live(page);
  expect((await app(page)).place).toBe(a.place);
  await page.tap('#bprev');
  await expect.poll(async () => (await app(page)).station).toBe(a.station);
  await page.tap('#bprev');   // before the first station: another city
  await expect.poll(async () => (await app(page)).place).not.toBe(a.place);
  await live(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press(' ');
  await expect.poll(async () => (await app(page)).state).toBe('idle');
});

test('the station list: all of them, a tap plays one, its ♥ keeps it as a favourite over a reload', async ({ page }) => {
  await tuneIn(page);
  await live(page);
  await page.tap('#now');
  const n = await rows(page).count();
  await expect(page.locator('#sheet h1')).toHaveText(`Berlin · ${n} stations`);
  expect(n).toBeGreaterThan(20);
  await expect(page.locator('#sheet .row.on')).toHaveCount(1);
  const row = rows(page).nth(15), id = await row.getAttribute('data-id'), name = await row.locator('.n').textContent();
  await row.locator('.like').tap();
  await expect(rows(page).first()).toHaveAttribute('data-id', id!);   // favourites first
  await rows(page).first().locator('.pick').tap();
  await expect(page.locator('#sheet')).toBeHidden();
  await expect(now(page)).toHaveText(name!);
  await live(page);
  await expect(page.locator('#bheart')).toHaveAttribute('aria-pressed', 'true');

  await page.goto(`/${noIntro('')}`);
  await expect(page.locator('#start')).toContainText('Tap to resume');
  await expect(page.locator('#start')).toContainText(name!);
  await page.tap('#start');
  await live(page);
  expect((await app(page)).station).toBe(id);
  await page.tap('#bheart');   // the player's ♥ takes it off again
  await page.tap('#bfav');
  await expect(page.locator('#sheet .empty')).toContainText('No favourites yet');
});

test('a favourite in another city flies there and plays exactly that station, and it stays', async ({ page, request }) => {
  const s = (await smallPlaces(request)).out[0];
  expect(s).toBeDefined();
  await page.addInitScript(f => localStorage.setItem('favs2', JSON.stringify({ v: 2, items: [f] })),
    { id: s.id, name: s.station, place: s.place, placeName: s.placeName, cc: s.cc });
  await tuneIn(page);
  await page.tap('#bfav');
  await rows(page).first().locator('.pick').tap();
  await expect.poll(async () => (await app(page)).station, { timeout: 8000 }).toBe(s.id);
  await settled(page);
  await page.waitForTimeout(1000);   // at rest: a big city next to it must not take over
  expect(await app(page)).toMatchObject({ place: s.place, station: s.id, state: 'playing', z: ZOOM_DEFAULT });
});

test('new stations worldwide: listed with their place, a pick plays it', async ({ page, request }) => {
  const s = (await smallPlaces(request)).out[0];
  await newStations(page, { date: '2027-01-01', stations: [{ id: s.id, name: s.station, place: s.place, placeName: s.placeName, cc: s.cc }] });
  await tuneIn(page);
  await page.tap('#bnew');
  await expect(page.locator('#sheet h1')).toHaveText('New stations worldwide · 1');
  await rows(page).first().locator('.pick').tap();
  await expect.poll(async () => (await app(page)).station, { timeout: 8000 }).toBe(s.id);
});

test('the search: a city while typing, a country in the phone\'s language, Enter takes the first', async ({ page }) => {
  await tuneIn(page);
  await page.tap('#q');
  await page.locator('#q').pressSequentially('toky');
  await expect(rows(page).first()).toContainText('Japan');
  await rows(page).first().locator('.pick').tap();
  await expect.poll(async () => (await app(page)).name).toBe('Tokyo');
  await expect(page.locator('#q')).toHaveValue('');
  await settled(page);
  expect((await app(page)).z).toBe(ZOOM_DEFAULT);
  await live(page);

  await page.tap('#q');
  await page.locator('#q').fill('Spanien');
  await expect(rows(page).first()).toContainText('Spain');
  await page.keyboard.press('Enter');
  await expect(page.locator('#sheet')).toBeHidden();
  await expect(page.locator('#now .where')).toContainText('· Spain ·');

  await page.tap('#q');
  await page.locator('#q').fill('xqzzy');
  await expect(page.locator('#sheet .empty')).toContainText('Nothing found');
  await page.keyboard.press('Escape');
  await expect(page.locator('#sheet')).toBeHidden();
});

test('the phone\'s back closes what is open, and only on the plain map leaves; the history never grows', async ({ page }) => {
  await tuneIn(page);
  const n = await page.evaluate(() => history.length);
  const sheet = page.locator('#sheet');
  for (const open of ['#now', '#bnew', '#bfav', '#binfo', '#q']) {
    await page.tap(open);
    await expect(sheet).toBeVisible();
    await page.goBack();
    await expect(sheet).toBeHidden();
  }
  for (const open of ['#blist', '#binfo']) {
    await page.tap(open);
    await expect(sheet).toBeVisible();
    await page.tap('#bclose');
    await expect(sheet).toBeHidden();
    await expect.poll(() => page.evaluate(() => history.state)).toBeNull();
  }
  expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(n + 1);
  await page.goBack();
  expect(page.url()).toBe('about:blank');
});

/** Fingers from `from` to `to`, each a list of [x, y], in ten steps. */
async function fingers(page: Page, from: number[][], to: number[][]): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const at = (k: number) => from.map(([x, y], i) => ({ x: x + (to[i][0] - x) * k, y: y + (to[i][1] - y) * k, id: i }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let k = 1; k <= 10; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(k / 10) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('fingers on the map: drag tunes another city, a pinch and a double tap zoom and keep the station', async ({ page }) => {
  await tuneIn(page);
  await live(page);
  const a = await app(page);
  await fingers(page, [[150, 400], [240, 400]], [[60, 400], [330, 400]]);   // three times as far apart
  await expect.poll(async () => (await app(page)).z).toBeCloseTo(a.z + Math.log2(3), 1);
  await fingers(page, [[100, 400], [290, 400]], [[170, 400], [220, 400]]);
  await expect.poll(async () => (await app(page)).z).toBeLessThan(a.z);
  const z = (await app(page)).z;
  await page.touchscreen.tap(195, 300);
  await page.touchscreen.tap(195, 300);
  await expect.poll(async () => (await app(page)).z).toBe(z + 1);
  await page.mouse.move(195, 300);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await app(page)).z).toBeGreaterThan(z + 1.2);
  await page.waitForTimeout(500);
  expect(await app(page)).toMatchObject({ place: a.place, station: a.station, state: 'playing' });

  await fingers(page, [[195, 420]], [[60, 560]]);
  await expect.poll(async () => (await app(page)).place).not.toBe(a.place);
  await settled(page);
  await live(page);
});

test('a tap on a light flies to it and tunes it; a tap on dark ground does nothing', async ({ page }) => {
  await tuneIn(page);
  await live(page);
  const a = await app(page);
  const spots = await page.evaluate(() => {
    const v = (window as any).__view, dots = v.dots as { i: number; x: number; y: number }[];
    const free = dots.filter(d => d.i !== v.current && d.x > 40 && d.x < 300 && d.y > 120 && d.y < 600);
    let dark = { x: 0, y: 0 };
    for (let y = 120; y < 600 && !dark.x; y += 8) for (let x = 20; x < 300; x += 8) if (dots.every(d => Math.hypot(d.x - x, d.y - y) > 30)) { dark = { x, y }; break; }
    return { light: free[0], dark };
  });
  expect(spots.dark.x).toBeGreaterThan(0);
  await page.touchscreen.tap(spots.dark.x, spots.dark.y);
  await page.waitForTimeout(500);
  expect((await app(page)).place).toBe(a.place);
  await page.touchscreen.tap(spots.light.x, spots.light.y);
  await expect.poll(async () => (await app(page)).place).toBe(spots.light.i);
  await settled(page);
  await live(page);
});

test('the lock screen: station and city, and its buttons work', async ({ page }) => {
  await page.addInitScript(() => {
    const keys: Record<string, () => void> = (window as any).__keys = {};
    MediaSession.prototype.setActionHandler = (k: string, fn: unknown) => { keys[k] = fn as () => void; };
  });
  await tuneIn(page);
  await live(page);
  const meta = () => page.evaluate(() => {
    const s = navigator.mediaSession;
    return { title: s.metadata?.title, artist: s.metadata?.artist, art: s.metadata?.artwork.length, state: s.playbackState };
  });
  const press = (k: string) => page.evaluate(k => (window as any).__keys[k](), k);
  expect(await meta()).toEqual({ title: await now(page).textContent(), artist: 'Berlin', art: 2, state: 'playing' });
  const a = await app(page);
  await press('nexttrack');
  await expect.poll(async () => (await app(page)).station).not.toBe(a.station);
  expect((await meta()).title).toBe(await now(page).textContent());
  await press('pause');
  expect((await meta()).state).toBe('paused');
  expect((await app(page)).src).not.toBe('');   // kept, so the phone keeps the controls
  await press('pause');   // already stopped: nothing
  expect((await app(page)).state).toBe('idle');
  await press('play');
  await live(page);
});

test('a stream that breaks off is tuned again; a pause from outside stops and stays stopped', async ({ page }) => {
  await tuneIn(page);
  await live(page);
  const a = await app(page);
  await page.evaluate(() => (window as any).__app.audio.dispatchEvent(new Event('ended')));
  await live(page);
  expect(await app(page)).toMatchObject({ station: a.station, state: 'playing' });

  await page.context().setOffline(true);
  await page.evaluate(() => (window as any).__app.audio.dispatchEvent(new Event('error')));
  await expect(page.locator('#now .where')).toContainText('offline');
  await page.context().setOffline(false);   // back online: the radio comes back by itself
  await live(page);
  expect((await app(page)).station).toBe(a.station);

  await page.evaluate(() => { const el = (window as any).__app.audio; el.pause(); el.dispatchEvent(new Event('pause')); });
  await page.waitForTimeout(500);
  expect((await app(page)).state).toBe('idle');
});

test('a station that always breaks off is given up after a few tries, with one click counted; a stop ends the tries', async ({ page }) => {
  await page.clock.install();
  const clicks: string[] = [];
  page.on('request', r => { if (r.url().includes('/json/url/')) clicks.push(r.url()); });
  await tuneIn(page);
  await page.clock.runFor(2000);
  await live(page);
  const a = await app(page);
  await page.evaluate(() => {   // from now on every stream ends right after it began
    const el = (window as any).__app.audio as HTMLAudioElement;
    (window as any).__plays = 0;
    el.addEventListener('playing', () => { (window as any).__plays++; setTimeout(() => el.dispatchEvent(new Event('ended')), 300); });
    el.dispatchEvent(new Event('ended'));
  });
  await page.clock.runFor(8000);
  await expect(page.locator('#now .where')).toContainText('reconnecting');
  await expect(page.locator('#bplay')).toHaveAccessibleName('Stop');
  await page.clock.runFor(200_000);
  await expect(page.locator('#now .where')).toContainText('no signal');
  await expect(page.locator('#bplay')).toHaveAccessibleName('Play');
  expect(await page.evaluate(() => (window as any).__plays)).toBe(6);
  expect(clicks).toHaveLength(1);

  await page.tap('#bplay');   // the same station again; it breaks off, and a stop between two tries ends them
  await page.clock.runFor(3000);
  expect((await app(page)).station).toBe(a.station);
  await expect(page.locator('#now .where')).toContainText('reconnecting');
  const plays = await page.evaluate(() => (window as any).__plays);
  await page.tap('#bplay');
  await expect(page.locator('#bplay')).toHaveAccessibleName('Play');
  await page.clock.runFor(200_000);
  expect(await page.evaluate(() => (window as any).__plays)).toBe(plays);
});

test('on the way: next keeps the zoom it flies to, a double tap keeps the place it flies to', async ({ page }) => {
  await tuneIn(page);
  await live(page);
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => { const v = (window as any).__view, a = (window as any).__app; v.select((a.place() + 700) % a.places.n); });
    await page.waitForTimeout(400);   // in the middle of a far flight, far out
  }
  await settled(page);
  expect((await app(page)).z).toBe(ZOOM_DEFAULT);

  await page.tap('#q');
  await page.locator('#q').fill('Sydney');
  await rows(page).first().locator('.pick').tap();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => (window as any).__view.moving)).toBe(true);
  await page.touchscreen.tap(195, 300);
  await page.touchscreen.tap(195, 300);
  await expect.poll(async () => (await app(page)).z, { timeout: 8000 }).toBe(ZOOM_DEFAULT + 1);
  await settled(page);
  const at = await page.evaluate(() => {
    const v = (window as any).__view, a = (window as any).__app, i = a.place();
    return { name: a.places.name[i], off: Math.hypot(v.cam.lon - a.places.lon[i], v.cam.lat - a.places.lat[i]) };
  });
  expect(at.name).toBe('Sydney');
  expect(at.off).toBeLessThan(1e-6);
});

test('the open list follows when next changes the city', async ({ page }) => {
  await tuneIn(page);
  await live(page);
  await page.tap('#now');
  await expect(page.locator('#sheet h1')).toContainText('Berlin');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 800 });   // here the player stays beside the open list
  await page.locator('#now').tap();
  await page.locator('#bprev').tap();
  await expect(page.locator('#sheet h1')).not.toContainText('Berlin');
  const name = (await app(page)).name;
  await expect(page.locator('#sheet h1')).toContainText(name);
});

test('inside another page (a widget) the sheets leave that page\'s history alone', async ({ page }) => {
  await page.route('**/host.html', r => r.fulfill({ contentType: 'text/html', body: '<iframe src="/?place=Berlin&intro=0" style="width:320px;height:240px;border:0" allow="autoplay"></iframe>' }));
  await page.goto('/host.html');
  const f = page.frameLocator('iframe');
  await f.locator('#start').tap();
  const n = await page.evaluate(() => history.length);
  await f.locator('#now').tap();
  await expect(f.locator('#sheet')).toBeVisible();
  await f.locator('#bclose').tap();
  await expect(f.locator('#sheet')).toBeHidden();
  expect(await page.evaluate(() => history.length)).toBe(n);
});

test('About names the sources and the renderer', async ({ page }) => {
  await tuneIn(page);
  await page.tap('#binfo');
  const about = page.locator('#sheet .about');
  for (const s of ['Radio Browser', 'GeoNames', 'EOX IT Services GmbH', 'NASA']) await expect(about).toContainText(s);
  await expect(about.locator('.tech')).toHaveText(/^globe: /);
});

for (const [name, width, height] of [['phone', 390, 844], ['small phone', 320, 568], ['phone on its side', 844, 390],
  ['widget', 320, 240], ['small widget', 220, 180], ['desktop', 1280, 800]] as const) {
  test(`every control fits and none covers another: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await tuneIn(page);
    await live(page);
    const boxes = async () => page.evaluate(() => Array.from(document.querySelectorAll('#app button, #top label, #attr, #ring'))
      .filter(e => e.id !== 'start' && !e.closest('#sheet')).map(e => ({ id: e.id || e.tagName, r: e.getBoundingClientRect() }))
      .filter(b => b.r.width > 0).map(b => ({ id: b.id, x: b.r.x, y: b.r.y, r: b.r.right, b: b.r.bottom })));
    for (const open of [false, true]) {
      if (open) await page.locator('#now').tap();
      const all = await boxes();
      expect(all.map(b => b.id)).toContain('bplay');
      for (const a of all) {
        expect([a.x >= 0, a.y >= 0, a.r <= width, a.b <= height], `${a.id} on screen`).toEqual([true, true, true, true]);
        if (!/ring|attr|now/.test(a.id)) expect(Math.min(a.r - a.x, a.b - a.y), `${a.id} big enough`).toBeGreaterThanOrEqual(40);
        for (const b of all) if (a.id < b.id) expect(a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b, `${a.id} over ${b.id}`).toBe(false);
      }
    }
    await expect(rows(page).first()).toBeVisible();
    await page.tap('#bclose');
    await expect(page.locator('#sheet')).toBeHidden();
  });
}

test('turning the phone resizes the map', async ({ page }) => {
  await tuneIn(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => page.evaluate(() => { const c = document.getElementById('map') as HTMLCanvasElement; return [c.width, c.height]; })).toEqual([1688, 780]);
});

test('before app.js has run: the dark background and no bare default buttons', async ({ page }) => {
  await page.route(/\/app\.js/, r => r.abort());   // the stylesheet comes with app.js, so this is a slow first load frozen
  await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(6, 8, 13)');
  await expect(page.locator('#start')).toBeHidden();
});

test('without its data the app says so', async ({ page }) => {
  await page.route('**/data/places.json', r => r.fulfill({ status: 503, body: '' }));
  await page.goto('/');
  await page.tap('#start');
  await expect(page.locator('#now')).toContainText('HTTP 503');
});

test('the home-screen app: a manifest with icons of the sizes it names', async ({ page, request }) => {
  await page.goto('/');
  const href = await page.locator('link[rel=manifest]').getAttribute('href');
  const m = await (await request.get(`/${href}`)).json();
  expect(m).toMatchObject({ name: 'Skywave', display: 'standalone', start_url: './' });
  for (const i of m.icons) {
    const png = await (await request.get(`/${i.src}`)).body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(i.sizes);
  }
  expect(readFileSync('index.html', 'utf8')).toContain('noindex');
});
