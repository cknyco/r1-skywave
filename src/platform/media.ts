// The lock screen and headset buttons (Media Session). Without it, or for an action the browser does not know, nothing.
export interface MediaActions { play(): void; stop(): void; next(): void; prev(): void }

const ART = ['192', '512'].map(s => ({ src: `img/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png' }));

/** Binds the buttons; returns what tells the system the station, its place, and whether it is on. */
export function mediaSession(a: MediaActions): (title: string, artist: string, on: boolean) => void {
  const s = navigator.mediaSession;
  if (!s || typeof MediaMetadata === 'undefined') return () => {};
  const bind = (k: MediaSessionAction, fn: () => void) => { try { s.setActionHandler(k, fn); } catch { /* unknown here */ } };
  bind('play', a.play);
  bind('pause', a.stop);
  bind('stop', a.stop);
  bind('nexttrack', a.next);
  bind('previoustrack', a.prev);
  let told = '';
  return (title, artist, on) => {
    s.playbackState = on ? 'playing' : 'paused';
    if (told === `${title}\n${artist}`) return;
    told = `${title}\n${artist}`;
    s.metadata = new MediaMetadata({ title, artist, album: 'Skywave', artwork: ART });
  };
}
