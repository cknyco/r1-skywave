import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DROPPED, Player, type MediaLike } from '../../src/audio/player';

class FakeMedia extends EventTarget implements MediaLike {
  src = '';
  paused = true;
  ended = false;
  playCalls = 0;
  rejectWith: string | null = null;
  play() {
    this.playCalls++;
    this.paused = false;
    return this.rejectWith ? Promise.reject(Object.assign(new Error('x'), { name: this.rejectWith })) : Promise.resolve();
  }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(n: string) { if (n === 'src') this.src = ''; }
  fire(t: string) { this.dispatchEvent(new Event(t)); }
}

describe('Player', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('goes loading → playing', async () => {
    const m = new FakeMedia(), states: string[] = [];
    const p = new Player(m, s => states.push(s));
    const done = p.play('https://a');
    m.fire('playing');
    expect(await done).toBe('playing');
    expect(states).toEqual(['loading', 'playing']);
  });

  it('times out as error', async () => {
    const m = new FakeMedia();
    const p = new Player(m, () => {}, 12000);
    const done = p.play('https://a');
    vi.advanceTimersByTime(12001);
    expect(await done).toBe('error');
    expect(m.src).toBe('');
  });

  it('reports autoplay rejection', async () => {
    const m = new FakeMedia();
    m.rejectWith = 'NotAllowedError';
    const why: string[] = [];
    const p = new Player(m, (s, w) => { if (w) why.push(w); });
    expect(await p.play('https://a')).toBe('error');
    expect(why).toContain('NotAllowedError');
  });

  it('ignores events from a superseded station', async () => {
    const m = new FakeMedia();
    const p = new Player(m, () => {});
    const first = p.play('https://a');
    const second = p.play('https://b');
    m.fire('playing');
    expect(await second).toBe('playing');
    expect(await first).toBe('idle');
  });

  it('does not double-report when release() aborts the pending play()', async () => {
    class AbortingMedia extends EventTarget implements MediaLike {
      src = '';
      readonly paused = false;
      readonly ended = false;
      private rejectPlay: ((e: Error) => void) | null = null;
      play() {
        return new Promise<void>((_resolve, reject) => { this.rejectPlay = reject; });
      }
      pause() {}
      load() {
        // Real media elements reject the in-flight play() promise once
        // load() (or clearing src) aborts it — release() triggers this.
        this.rejectPlay?.(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        this.rejectPlay = null;
      }
      removeAttribute(n: string) { if (n === 'src') this.src = ''; }
      fire(t: string) { this.dispatchEvent(new Event(t)); }
    }
    const m = new AbortingMedia();
    const whys: (string | undefined)[] = [];
    const p = new Player(m, (s, w) => { if (s === 'error') whys.push(w); }, 12000);
    const done = p.play('https://a');
    vi.advanceTimersByTime(12001);
    expect(await done).toBe('error');
    expect(whys).toEqual(['timeout']);
  });

  it('stop() keeps the source (the lock screen keeps the station) and ignores what the element still reports', async () => {
    const m = new FakeMedia(), states: string[] = [];
    const p = new Player(m, s => states.push(s));
    void p.play('https://a');
    m.fire('playing');
    p.stop();
    for (const e of ['pause', 'error', 'ended']) m.fire(e);
    expect([p.state, m.src, m.paused]).toEqual(['idle', 'https://a', true]);
    expect(states).toEqual(['loading', 'playing', 'idle']);
  });

  it('lets go of a stopped stream after a while, so the browser stops loading it', () => {
    const m = new FakeMedia();
    const p = new Player(m, () => {}, 12000, 60000);
    void p.play('https://a');
    m.fire('playing');
    p.stop();
    vi.advanceTimersByTime(59999);
    expect(m.src).toBe('https://a');
    vi.advanceTimersByTime(1);
    expect([m.src, p.state]).toEqual(['', 'idle']);
    void p.play('https://b');          // a new play is not cut by an old stop's timer
    m.fire('playing');
    p.stop();
    void p.play('https://c');
    m.fire('playing');
    vi.advanceTimersByTime(60001);
    expect([m.src, p.state]).toEqual(['https://c', 'playing']);
  });

  it('a stream that stalls without an error is dropped after the timeout; one that goes on is not', () => {
    const m = new FakeMedia(), whys: (string | undefined)[] = [];
    const p = new Player(m, (s, w) => { if (s === 'error') whys.push(w); }, 12000);
    void p.play('https://a');
    m.fire('playing');
    m.fire('waiting');
    vi.advanceTimersByTime(11000);
    m.fire('playing');
    vi.advanceTimersByTime(20000);
    expect([p.state, whys]).toEqual(['playing', []]);
    m.fire('waiting');
    vi.advanceTimersByTime(12001);
    expect([p.state, whys]).toEqual(['error', [DROPPED]]);
  });

  it('a pause from outside (a call, headphones pulled out) is a stop', () => {
    const m = new FakeMedia();
    const p = new Player(m, () => {});
    void p.play('https://a');
    m.fire('playing');
    m.fire('pause');                  // a stale event: the element plays
    expect(p.state).toBe('playing');
    m.paused = true;
    m.fire('pause');
    expect(p.state).toBe('idle');
  });

  it('tells a stream that broke off from one that never connected', async () => {
    const m = new FakeMedia(), whys: (string | undefined)[] = [];
    const p = new Player(m, (s, w) => { if (s === 'error') whys.push(w); });
    const first = p.play('https://a');
    m.fire('error');
    expect(await first).toBe('error');
    void p.play('https://b');
    m.fire('playing');
    m.fire('waiting');
    m.fire('error');
    void p.play('https://c');
    m.fire('playing');
    Object.assign(m, { paused: true, ended: true });   // a server closing the stream: the browser pauses, then ends it
    m.fire('pause');
    m.fire('ended');
    expect(whys).toEqual(['media error', DROPPED, DROPPED]);
  });
});
