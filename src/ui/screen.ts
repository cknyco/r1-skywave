import { ABOUT, type Row, type Sheet, type StripModel } from '../app/logic';

const byId = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

function el(parent: Element, tag: string, cls: string, text = ''): HTMLElement {
  const d = document.createElement(tag);
  d.className = cls;
  d.textContent = text;
  parent.appendChild(d);
  return d;
}

function use(svg: Element, icon: string): void { svg.querySelector('use')!.setAttribute('href', `#i-${icon}`); }

/** What the user can ask for. */
export interface Actions {
  sheet(s: Sheet | null): void;   // open it (the same one again: close it), or close what is open
  query(text: string): void;
  go(): void;                     // the search's Enter
  pick(id: string): void;         // a row
  like(id: string): void;         // a row's ♥
  toggle(): void;
  step(dir: 1 | -1): void;
  heart(): void;                  // the player's ♥
}

/**
 * The app's DOM in index.html's #app: the map canvases and the ring, the search bar with the ★ ♥ ⓘ buttons, the player,
 * the sheet that covers the map with a list or About, and the "Tap to tune in" gate. Text goes in via textContent only:
 * station names are third-party data.
 */
export class AppScreen {
  readonly canvas = byId<HTMLCanvasElement>('map');
  readonly glCanvas = byId<HTMLCanvasElement>('globe');   // the WebGL globe's, over the map and shown only while it draws
  private app = byId('app');
  private ring = byId('ring');
  private attr = byId('attr');
  private name = document.querySelector('#now .name') as HTMLElement;
  private where = document.querySelector('#now .where') as HTMLElement;
  private play = byId('bplay');
  private heart = byId<HTMLButtonElement>('bheart');
  private q = byId<HTMLInputElement>('q');
  private sheet = byId('sheet');
  private title = this.sheet.querySelector('h1') as HTMLElement;
  private rows = this.sheet.querySelector('.rows') as HTMLElement;
  private about = this.sheet.querySelector('.about') as HTMLElement;
  private tech: HTMLElement;
  private gate = byId('gate');

  constructor() {
    for (const line of ABOUT) el(this.about, 'p', '', line);
    this.tech = el(this.about, 'p', 'tech');
  }

  /** Sizes #app, which MapView measures when it is created. */
  fit(w: number, h: number): void {
    this.app.style.width = `${w}px`;
    this.app.style.height = `${h}px`;
  }

  /** Runs `fn` once, on the first tap on the gate, inside that tap's user activation. */
  onGate(fn: () => void): void {
    this.gate.addEventListener('click', () => { this.gate.hidden = true; fn(); }, { once: true });
  }

  /** Offers to resume the station remembered from last time instead of the default label. */
  offerResume(station: string): void {
    const btn = byId('start');
    btn.textContent = 'Tap to resume';
    el(btn, 'span', 'resume-station', station);
  }

  bind(a: Actions): void {
    const on = (id: string, fn: () => void) => byId(id).addEventListener('click', e => {
      if (e.detail) (e.currentTarget as HTMLElement).blur();   // a mouse click: the space bar stays play/stop
      fn();
    });
    on('bnew', () => a.sheet('new'));
    on('bfav', () => a.sheet('favs'));
    on('binfo', () => a.sheet('about'));
    on('bclose', () => a.sheet(null));
    on('now', () => a.sheet('place'));
    on('blist', () => a.sheet('place'));
    on('bprev', () => a.step(-1));
    on('bnext', () => a.step(1));
    on('bplay', a.toggle);
    on('bheart', a.heart);
    this.q.addEventListener('focus', () => a.sheet('search'));
    this.q.addEventListener('input', () => a.query(this.q.value));
    byId('top').addEventListener('submit', e => { e.preventDefault(); a.go(); });
    this.rows.addEventListener('click', e => {
      const b = (e.target as Element).closest('button');
      const id = b?.parentElement?.dataset.id;
      if (id === undefined) return;
      if (b!.classList.contains('like')) a.like(id); else a.pick(id);
    });
  }

  render(m: StripModel, on: boolean, fav: boolean | null): void {
    this.name.textContent = m.name;
    this.name.classList.toggle('live', m.live);
    this.where.textContent = m.where;
    this.ring.className = m.ring;
    use(this.play, on ? 'stop' : 'play');
    this.play.setAttribute('aria-label', on ? 'Stop' : 'Play');
    this.heart.disabled = fav === null;
    this.heart.setAttribute('aria-pressed', String(!!fav));
  }

  /** The tile attribution while tiles show; '' while the globe does. */
  setAttribution(text: string): void {
    if (this.attr.textContent === text && this.attr.hidden === !text) return;
    this.attr.textContent = text;
    this.attr.hidden = !text;
  }

  /** Opens a sheet at its top, or closes it (and with it the search's keyboard). */
  openSheet(s: Sheet | null): void {
    this.sheet.hidden = !s;
    if (s) this.app.dataset.sheet = s; else delete this.app.dataset.sheet;
    if (s !== 'search') { this.q.value = ''; this.q.blur(); }
    this.rows.hidden = s === 'about';
    this.about.hidden = s !== 'about';
    this.rows.replaceChildren();
    this.title.textContent = '';
    this.about.scrollTop = 0;
  }

  /** Fills the open sheet's list, keeping its scroll position; `empty` stands for no rows. */
  showRows(title: string, rows: Row[], empty: string): void {
    const top = this.rows.scrollTop;
    this.title.textContent = title;
    this.rows.replaceChildren();
    for (const r of rows) {
      const d = el(this.rows, 'div', r.on ? 'row on' : 'row');
      d.dataset.id = r.id;
      const pick = el(d, 'button', 'pick');
      el(pick, 'span', 'n', r.name);
      if (r.sub) el(pick, 'span', 's', r.sub);
      if (r.fav === null) continue;
      const like = el(d, 'button', 'like');
      like.setAttribute('aria-label', 'Favourite');
      like.setAttribute('aria-pressed', String(r.fav));
      like.appendChild(this.heart.querySelector('svg')!.cloneNode(true));
    }
    if (!rows.length && empty) el(this.rows, 'div', 'empty', empty);
    this.rows.scrollTop = top;
  }

  /** About's last line: the renderer the map uses, and why. */
  showTech(line: string): void { this.title.textContent = 'Skywave'; this.tech.textContent = line; }

  fail(message: string): void {
    this.name.textContent = 'no data';
    this.where.textContent = message;
  }
}
