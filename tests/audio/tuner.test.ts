import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Tuner } from '../../src/audio/tuner';
import type { StationRow } from '../../src/data/store';

const row = (place: number, id: string): StationRow => ({ place, id, name: id, url: `https://s/${id}`, codec: 'MP3', bitrate: 128, tags: [] });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function deps(results: Record<string, 'playing' | 'error' | 'idle'> = {}) {
  const played: string[] = [], reported: string[] = [];
  const player = {
    state: 'idle',
    play: vi.fn(async (url: string) => { played.push(url); return results[url] ?? 'playing'; }),
    stop: vi.fn(),
  };
  const stations = async (p: number) => [row(p, `${p}a`), row(p, `${p}b`), row(p, `${p}c`)];
  return { player, stations, report: (id: string) => reported.push(id), played, reported };
}

describe('Tuner', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('only the last selected place is tuned', async () => {
    const d = deps();
    const t = new Tuner(d as never, 700);
    for (let p = 0; p < 20; p++) { t.select(p); vi.advanceTimersByTime(100); }
    await vi.advanceTimersByTimeAsync(700);
    await flush();
    expect(d.played).toEqual(['https://s/19a']);
    expect(d.reported).toEqual(['19a']);
  });

  it('skips a station that times out', async () => {
    const d = deps({ 'https://s/3a': 'error' });
    const t = new Tuner(d as never, 0);
    t.select(3);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(d.played).toEqual(['https://s/3a', 'https://s/3b']);
    expect(t.station?.id).toBe('3b');
  });

  it('gives up after three failures in a place', async () => {
    const d = deps({ 'https://s/4a': 'error', 'https://s/4b': 'error', 'https://s/4c': 'error' });
    const t = new Tuner(d as never, 0);
    t.select(4);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(d.played).toHaveLength(3);
    expect(t.station).toBeNull();
  });

  it('resumes the same station after a stop', async () => {
    const d = deps();
    const t = new Tuner(d as never, 0);
    t.select(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    t.step(1);
    await flush();
    d.player.state = 'playing';
    await t.toggle();
    d.player.state = 'idle';
    await t.toggle();
    expect(d.played[d.played.length - 1]).toBe('https://s/1b');
  });

  it('step() goes through the stations of the place and says when there is none that way', async () => {
    const d = deps();
    const t = new Tuner(d as never, 0);
    expect(t.step(1)).toBe(false);   // nothing tuned yet
    await t.resume(1);
    expect(t.step(-1)).toBe(false);
    expect([t.step(1), t.trying?.id]).toEqual([true, '1b']);
    await flush();
    expect([t.station?.id, t.trying]).toEqual(['1b', null]);
    t.step(1);
    await flush();
    expect(t.station?.id).toBe('1c');
    expect(t.step(1)).toBe(false);
    t.step(-1);
    await flush();
    expect(t.station?.id).toBe('1b');
  });

  it('step() passes over a station that failed, in its own direction', async () => {
    const d = deps({ 'https://s/1b': 'error' });
    const t = new Tuner(d as never, 0);
    await t.resume(1);
    t.step(1);
    await flush();
    expect(t.station?.id).toBe('1c');   // 1b failed on the way
    d.played.length = 0;
    t.step(-1);
    await flush();
    expect([d.played, t.station?.id]).toEqual([['https://s/1a'], '1a']);
  });

  it('step() belongs to the selected place, not to the one still playing', async () => {
    const d = deps();
    const t = new Tuner(d as never, 700);
    await t.resume(1);
    t.select(2);
    expect(t.step(1)).toBe(false);
  });

  it('a stop while the map still settles keeps it stopped', async () => {
    const d = deps();
    const t = new Tuner(d as never, 700);
    await t.resume(1);
    d.player.state = 'playing';
    t.select(2);
    await t.toggle();
    await vi.advanceTimersByTimeAsync(700);
    await flush();
    expect(d.played).toEqual(['https://s/1a']);
  });

  it('reports a failure instead of leaving stale state when stations() rejects', async () => {
    const played: string[] = [];
    const player = { state: 'idle', play: vi.fn(async (url: string) => { played.push(url); return 'playing' as const; }), stop: vi.fn() };
    const stations = vi.fn(async () => { throw new TypeError('offline'); });
    const failures: string[] = [];
    const t = new Tuner({ player, stations, report: () => {}, fail: (why: string) => failures.push(why) } as never, 0);
    t.select(2);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(failures).toEqual(['offline']);
    expect(t.station).toBeNull();
    expect(played).toEqual([]);
  });

  it('play tries the last station again after all failed, and so does coming back to the place', async () => {
    const results: Record<string, 'playing' | 'error'> = { 'https://s/1a': 'error' };
    const d = deps(results);
    const t = new Tuner({ ...d, stations: async (p: number) => [row(p, `${p}a`)] } as never, 0);   // a one-station city
    await t.resume(1);
    expect(t.station).toBeNull();
    await t.toggle();
    expect(d.played).toEqual(['https://s/1a', 'https://s/1a']);
    results['https://s/1a'] = 'playing';
    t.select(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(t.station?.id).toBe('1a');
  });

  it('a place where nothing plays silences the place before it', async () => {
    const d = deps({ 'https://s/2a': 'error', 'https://s/2b': 'error', 'https://s/2c': 'error' });
    const t = new Tuner({ ...d, stations: async (p: number) => { if (p === 3) throw new Error('offline'); return d.stations(p); } } as never, 0);
    await t.resume(1);
    d.player.state = 'playing';
    await t.resume(3);   // its list does not load: the old stream still runs
    expect([d.player.stop.mock.calls.length, t.station]).toEqual([1, null]);
  });

  it('after three failures next goes on with the fourth station', async () => {
    const d = deps({ 'https://s/a': 'error', 'https://s/b': 'error', 'https://s/c': 'error' });
    const t = new Tuner({ ...d, stations: async () => ['a', 'b', 'c', 'd'].map(id => row(1, id)) } as never, 0);
    await t.resume(1);
    expect(t.station).toBeNull();
    expect(t.step(1)).toBe(true);
    await flush();
    expect(t.station?.id).toBe('d');
  });

  it('stopped from outside while it connects: no other station starts, and it stays a good one', async () => {
    const results: Record<string, 'playing' | 'idle'> = { 'https://s/1a': 'idle' };
    const d = deps(results);
    const t = new Tuner(d as never, 0);
    await t.resume(1);
    expect([d.played, t.trying, t.station]).toEqual([['https://s/1a'], null, null]);
    results['https://s/1a'] = 'playing';
    await t.toggle();
    expect(t.station?.id).toBe('1a');
  });

  it('a superseded tune leaves the newer one\'s noise on', async () => {
    let on = 0;
    const ends: (() => void)[] = [];
    const player = { state: 'idle', play: () => new Promise(r => { ends.push(() => r('playing')); }), stop: vi.fn() };
    const noise = { start: () => { on++; }, stop: () => { on = 0; } };
    const d = deps();
    const t = new Tuner({ ...d, player, noise } as never, 0);
    void t.resume(1);
    await flush();
    t.step(1);
    ends[0]();   // the first one's answer comes late
    await flush();
    expect(on).toBeGreaterThan(0);
    ends[1]();
    await flush();
    expect(on).toBe(0);
  });

  describe('again', () => {
    it('connects only the station that broke off, counts no click and no failure against it', async () => {
      const results: Record<string, 'playing' | 'error'> = {};
      const d = deps(results);
      const t = new Tuner(d as never, 0);
      await t.resume(1, '1b');
      results['https://s/1b'] = 'error';
      expect([await t.again(), t.station?.id]).toEqual([false, '1b']);
      results['https://s/1b'] = 'playing';
      expect(await t.again()).toBe(true);
      expect([d.played, d.reported]).toEqual([['https://s/1b', 'https://s/1b', 'https://s/1b'], ['1b']]);
      t.step(-1);
      await flush();
      t.step(1);   // not passed over as bad
      await flush();
      expect(t.station?.id).toBe('1b');
    });

    it('does nothing once another place is selected', async () => {
      const d = deps();
      const t = new Tuner(d as never, 700);
      await t.resume(1);
      t.select(2);
      expect(await t.again()).toBe(true);
      expect(d.played).toEqual(['https://s/1a']);
    });
  });

  describe('resume', () => {
    it('plays the saved station by id immediately, no settle wait', async () => {
      const d = deps();
      const t = new Tuner(d as never, 700);
      await t.resume(7, '7b');
      await flush();
      expect(d.played).toEqual(['https://s/7b']);
      expect(t.station?.id).toBe('7b');
      expect(d.reported).toEqual(['7b']);
    });

    it('falls back to the top station when the saved id is gone', async () => {
      const d = deps();
      const t = new Tuner(d as never, 700);
      await t.resume(8, 'not-there-anymore');
      await flush();
      expect(d.played).toEqual(['https://s/8a']);
      expect(t.station?.id).toBe('8a');
    });

    it('plays the top station when no id is given', async () => {
      const d = deps();
      const t = new Tuner(d as never, 700);
      await t.resume(9);
      await flush();
      expect(t.station?.id).toBe('9a');
    });

    it('reports a failure like select() does when stations() rejects', async () => {
      const player = { state: 'idle', play: vi.fn(async () => 'playing' as const), stop: vi.fn() };
      const stations = vi.fn(async () => { throw new TypeError('offline'); });
      const failures: string[] = [];
      const t = new Tuner({ player, stations, report: () => {}, fail: (why: string) => failures.push(why) } as never, 0);
      await t.resume(2, 'x');
      expect(failures).toEqual(['offline']);
      expect(t.station).toBeNull();
      expect(player.play).not.toHaveBeenCalled();
    });

    it('cancels a pending settle from select() first', async () => {
      const d = deps();
      const t = new Tuner(d as never, 700);
      t.select(10);
      await t.resume(11, '11b');
      await vi.advanceTimersByTimeAsync(700);
      await flush();
      expect(d.played).toEqual(['https://s/11b']);   // the settle for place 10 never fires
    });

    it('plays a station picked from the new-stations list, not the first one the select() settle would', async () => {
      const d = deps();
      const t = new Tuner(d as never, 700);
      t.select(2);                 // what MapView.select → onPick does first
      await t.resume(2, '2c');
      await vi.advanceTimersByTimeAsync(700);
      await flush();
      expect(d.played).toEqual(['https://s/2c']);
      expect(t.station?.id).toBe('2c');
      expect(t.step(1)).toBe(false);   // 2c is the last one
    });

    it('tries the requested station again even after it failed earlier this session', async () => {
      const d = deps({ 'https://s/3a': 'error' });
      const t = new Tuner(d as never, 0);
      t.select(3);
      await vi.advanceTimersByTimeAsync(1);
      await flush();               // 3a failed and is remembered as bad; 3b plays
      d.played.length = 0;
      await t.resume(3, '3a');
      expect(d.played).toEqual(['https://s/3a', 'https://s/3b']);   // asked for 3a: tried first, then the place order
      expect(t.station?.id).toBe('3b');
    });
  });
});
