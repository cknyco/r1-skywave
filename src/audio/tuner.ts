import type { StationRow } from '../data/store';
import type { PlayerState } from './player';

interface Deps {
  player: { play(url: string): Promise<PlayerState>; stop(): void; state: PlayerState };
  stations: (place: number) => Promise<StationRow[]>;
  report: (id: string) => void;
  noise?: { start(): void; stop(): void };
  fail?: (why: string) => void;   // nothing of the selected place plays
}

export class Tuner {
  place = -1;
  station: StationRow | null = null;   // on air, or the last one that was
  trying: StationRow | null = null;    // being connected
  private list: StationRow[] = [];
  private index = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private token = 0;
  private bad = new Set<string>();

  constructor(private d: Deps, private settleMs = 700) {}

  select(place: number): void {
    clearTimeout(this.timer);
    this.place = place;
    const token = ++this.token;
    this.timer = setTimeout(() => { void this.tunePlace(place, token); }, this.settleMs);
  }

  /**
   * Fetches `place`'s stations into `this.list`, without those that failed this session unless it is `keep`, the one a
   * caller asked for by id. Reports failure and returns false when it can't.
   */
  private async loadList(place: number, token: number, keep?: string): Promise<boolean> {
    let rows: StationRow[];
    try {
      rows = await this.d.stations(place);
    } catch (err) {
      if (token !== this.token) return false;
      this.list = [];
      this.giveUp(err instanceof Error ? err.message : String(err));
      return false;
    }
    if (token !== this.token) return false;
    const good = rows.filter(r => r.id === keep || !this.bad.has(r.id));
    this.list = good.length ? good : rows;   // all failed before: try them again rather than leave the place silent
    return true;
  }

  private async tunePlace(place: number, token: number): Promise<void> {
    if (!(await this.loadList(place, token))) return;
    this.index = 0;
    await this.playFrom(token);
  }

  /** Plays the station at `index`, or the next one that works in direction `dir`, up to three. */
  private async playFrom(token: number, dir: 1 | -1 = 1): Promise<void> {
    for (let tries = 0; tries < 3 && this.list[this.index]; tries++) {
      const s = this.list[this.index];
      this.trying = s;
      this.d.noise?.start();
      const result = await this.d.player.play(s.url);
      if (token !== this.token) return;
      this.d.noise?.stop();
      this.trying = null;
      if (result === 'idle') return;   // stopped from outside while it connected
      if (result === 'playing') {
        this.station = s;
        this.d.report(s.id);
        return;
      }
      this.bad.add(s.id);
      this.index += dir;
    }
    this.index -= dir;   // the last one tried: play tries it again, next and previous go on from it
    this.giveUp('no station plays');
  }

  /** Nothing of the selected place plays: whatever still does belongs to another place. */
  private giveUp(why: string): void {
    this.station = null;
    if (this.d.player.state === 'playing' || this.d.player.state === 'loading') this.d.player.stop();
    this.d.fail?.(why);
  }

  /**
   * Connects the station on air once more after its stream broke off: only it, and a failure does not count against it.
   * False when it failed; true when it plays, or when something newer has taken over.
   */
  async again(): Promise<boolean> {
    const s = this.station;
    if (!s || s.place !== this.place) return true;
    const token = ++this.token;
    this.trying = s;
    const result = await this.d.player.play(s.url);
    if (token !== this.token) return true;
    this.trying = null;
    return result !== 'error';
  }

  /** Goes to the place's next (1) or previous (-1) station; false when there is none that way, or its list is not here. */
  step(dir: 1 | -1): boolean {
    if (!this.listed()) return false;
    let i = this.index + dir;
    while (this.list[i] && this.bad.has(this.list[i].id)) i += dir;
    if (!this.list[i]) return false;
    clearTimeout(this.timer);
    this.index = i;
    void this.playFrom(++this.token, dir);
    return true;
  }

  async toggle(): Promise<void> {
    if (this.d.player.state === 'playing' || this.d.player.state === 'loading') {
      clearTimeout(this.timer);
      this.token++;
      this.trying = null;
      this.d.noise?.stop();
      this.d.player.stop();
      return;
    }
    if (this.listed() && this.list[this.index]) { await this.playFrom(++this.token); return; }   // the same station again
    if (this.place >= 0) await this.tunePlace(this.place, ++this.token);
  }

  /** Whether `list` holds the stations of the selected place. */
  private listed(): boolean { return this.list[0]?.place === this.place; }

  /**
   * Plays a specific station of `place` right away, no settle wait ("Tap to resume", a pick from a list), and cancels a
   * pending settle, so the select() that MapView.select triggers does not replace it. Asked for by id, a station is
   * tried even if it failed earlier this session; falls back to the top station when `stationId` is missing or no
   * longer in the list.
   */
  async resume(place: number, stationId?: string): Promise<void> {
    clearTimeout(this.timer);
    this.place = place;
    const token = ++this.token;
    if (!(await this.loadList(place, token, stationId))) return;
    const at = stationId ? this.list.findIndex(r => r.id === stationId) : -1;
    this.index = at >= 0 ? at : 0;
    await this.playFrom(token);
  }
}
