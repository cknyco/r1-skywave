export type PlayerState = 'idle' | 'loading' | 'playing' | 'error';

export interface MediaLike extends EventTarget {
  src: string;
  readonly paused: boolean;
  readonly ended: boolean;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
}

/** Why a state is 'error' when the stream had been playing. */
export const DROPPED = 'dropped';

export class Player {
  state: PlayerState = 'idle';
  private gen = 0;
  private settle: ((s: PlayerState) => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;   // of a stalled stream, or of a stopped one's source

  constructor(
    private el: MediaLike,
    private onState: (s: PlayerState, why?: string) => void,
    private timeoutMs = 12000,
    private keepMs = 180000,   // how long a stopped stream's source is kept for the lock screen
  ) {
    el.addEventListener('playing', () => this.finish('playing'));
    el.addEventListener('waiting', () => {   // the data ran out; a dead connection may never say more
      if (this.state !== 'playing') return;
      this.set('loading');
      this.timer = setTimeout(() => this.broke(), this.timeoutMs);
    });
    el.addEventListener('error', () => this.broke());
    el.addEventListener('ended', () => this.broke());   // a live stream has no end: its server closed it
    // Paused from outside: a phone call, headphones pulled out, another app's sound. At a stream's end 'ended' follows.
    el.addEventListener('pause', () => {
      if (el.paused && !el.ended && (this.state === 'playing' || this.state === 'loading')) this.stop();
    });
  }

  private set(s: PlayerState, why?: string) {
    clearTimeout(this.timer);
    this.state = s;
    this.onState(s, why);
  }

  /** The stream failed: while it connected ('media error'), or after it had been playing (DROPPED). */
  private broke() {
    if (this.state !== 'idle' && this.state !== 'error') this.finish('error', this.settle ? 'media error' : DROPPED);
  }

  private finish(s: PlayerState, why?: string) {
    if (this.state === 'playing' && s === 'playing') return;
    this.set(s, why);
    if (s === 'error') { this.gen++; this.release(); }
    const f = this.settle;
    this.settle = null;
    f?.(s);
  }

  private release() {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
  }

  play(url: string): Promise<PlayerState> {
    const gen = ++this.gen;
    this.settle?.('idle');
    return new Promise(resolve => {
      this.settle = resolve;
      this.set('loading');
      const timer = setTimeout(() => { if (gen === this.gen && this.state === 'loading') this.finish('error', 'timeout'); }, this.timeoutMs);
      const clear = () => clearTimeout(timer);
      this.el.addEventListener('playing', clear, { once: true });
      this.el.src = url;
      this.el.play().catch((e: Error) => {
        if (gen !== this.gen) return;
        clear();
        this.finish('error', e.name);
      });
    });
  }

  /**
   * Stops. The element keeps its source for keepMs, so the phone keeps the station on the lock screen to start it again;
   * then it lets go, and the browser cannot go on loading the stream.
   */
  stop(): void {
    this.gen++;
    const f = this.settle;
    this.settle = null;
    this.set('idle');
    this.el.pause();
    this.timer = setTimeout(() => this.release(), this.keepMs);
    f?.('idle');
  }
}
