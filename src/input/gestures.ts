// Fingers and mouse on the map: one finger drags, two pinch, a tap picks a light, a double tap zooms in, the wheel zooms.
export interface MapGestures {
  hold(on: boolean): void;
  panBy(dx: number, dy: number): void;
  zoom(dz: number): void;      // at once, by dz levels
  tap(x: number, y: number): void;
  doubleTap(): void;
}

/** A finger moves this far (px) before a tap becomes a drag. */
const SLOP = 6;
const DOUBLE_MS = 280;

export function bindGestures(el: HTMLElement, g: MapGestures): void {
  const at = new Map<number, { x: number; y: number }>();
  let moved = false;
  let gap = 0;   // the distance between the two fingers
  let tapped: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  const fingers = () => { const [a, b] = [...at.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

  el.addEventListener('pointerdown', e => {
    if (at.size === 2 || e.button > 0) return;
    el.setPointerCapture(e.pointerId);
    at.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = at.size === 2;
    if (at.size === 2) gap = fingers(); else g.hold(true);
  });
  el.addEventListener('pointermove', e => {
    const p = at.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!moved && Math.hypot(dx, dy) < SLOP) return;
    moved = true;
    if (tapped) { clearTimeout(tapped.timer); tapped = null; }   // the map moves away under a tap still waiting
    at.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (at.size === 1) { g.panBy(dx, dy); return; }
    const d = fingers();
    if (gap > 0 && d > 0) g.zoom(Math.log2(d / gap));
    gap = d;
  });
  const up = (e: PointerEvent, cancelled: boolean) => {
    if (!at.delete(e.pointerId) || at.size) return;
    g.hold(false);
    if (moved || cancelled) return;
    const { clientX: x, clientY: y } = e;
    if (tapped && Math.hypot(tapped.x - x, tapped.y - y) < 40) {
      clearTimeout(tapped.timer);
      tapped = null;
      g.doubleTap();
      return;
    }
    if (tapped) clearTimeout(tapped.timer);
    tapped = { x, y, timer: setTimeout(() => { tapped = null; g.tap(x, y); }, DOUBLE_MS) };
  };
  el.addEventListener('pointerup', e => up(e, false));
  el.addEventListener('pointercancel', e => up(e, true));
  el.addEventListener('wheel', e => {
    e.preventDefault();
    g.zoom(Math.max(-1, Math.min(1, -e.deltaY * (e.deltaMode ? 0.05 : 0.0025))));
  }, { passive: false });
}
