/**
 * A pressed card answers the finger (`.is-pressed` in index.css). The browser's
 * own `:active` skips a quick tap on touch screens, which is every tap that
 * opens a page, and the page may need a moment: then nothing would show that
 * the tap was felt. Set on the element, not through React, which is busy with
 * the new page by then.
 */
const CARDS = '.card-hover, .card-press';
/** A finger that starts a scroll moves within this time, and lights nothing. */
const SCROLL_MS = 40;
/** How far a finger may slip and still be a press. */
const SLIP_PX = 10;
/** Kept this long after the finger lifts, unless the page has come before. */
const LINGER_MS = 300;

export function installPressFeedback(root: Document = document): () => void {
  let release: ((linger: number) => void) | null = null;

  const down = (event: PointerEvent) => {
    release?.(0);
    const target = event.target instanceof Element ? event.target : null;
    const card = target?.closest(CARDS);
    if (!card || event.button !== 0) return;
    // A button in the card (Play, ⋯) is its own thing; the card's covering link is the card.
    const control = target!.closest('button, a');
    if (control && control !== card && card.contains(control) && !control.hasAttribute('data-card-link')) return;

    const { clientX, clientY } = event;
    const press = () => card.classList.add('is-pressed');
    const timer = setTimeout(press, SCROLL_MS);
    const move = (moved: PointerEvent) => {
      if (Math.hypot(moved.clientX - clientX, moved.clientY - clientY) > SLIP_PX) release?.(0);
    };
    root.addEventListener('pointermove', move, { passive: true });
    release = (linger) => {
      release = null;
      clearTimeout(timer);
      root.removeEventListener('pointermove', move);
      if (linger) { press(); setTimeout(() => card.classList.remove('is-pressed'), linger); }
      else card.classList.remove('is-pressed');
    };
  };
  const up = () => release?.(LINGER_MS);
  const cancel = () => release?.(0);

  root.addEventListener('pointerdown', down, { capture: true, passive: true });
  root.addEventListener('pointerup', up, { capture: true, passive: true });
  root.addEventListener('pointercancel', cancel, { capture: true, passive: true });
  return () => {
    cancel();
    root.removeEventListener('pointerdown', down, { capture: true });
    root.removeEventListener('pointerup', up, { capture: true });
    root.removeEventListener('pointercancel', cancel, { capture: true });
  };
}
