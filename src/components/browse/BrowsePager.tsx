import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { prefetchForTabPath } from '../../utils/routePrefetch';
import { BROWSE_PATHS } from '../../utils/tabRouting';
import { emitBrowseSwipe } from '../../utils/browseSwipeSignal';

/** Browse's views side by side on a phone: Artists, Genres (where Browse opens), Albums. */
const PAGES = [
  { path: BROWSE_PATHS.artists, label: 'Artists' },
  { path: BROWSE_PATHS.genres, label: 'Genres' },
  { path: BROWSE_PATHS.albums, label: 'Albums' },
] as const;

/** Where the next view comes from: 1 = the one to the right, -1 = the one to the left. */
type Direction = 1 | -1;

interface SwipeState { browseSwipe?: Direction; restoreScroll?: boolean }

const AXIS_LOCK_PX = 10;
/** Starts this close to a screen edge belong to the system's own back/forward gestures. */
const EDGE_PX = 20;
/** A swipe goes through past this share of the width, or past FLICK_PX at FLICK_SPEED. */
const COMMIT_SHARE = 0.28;
const FLICK_PX = 40;
const FLICK_SPEED = 0.45; // px per ms
/** Pulling past the first or last view moves this much of the finger's way. */
const EDGE_RESISTANCE = 0.2;
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Web Animations where there are any (not in every test DOM). */
const play = (el: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
  if (typeof el.animate === 'function') el.animate(keyframes, options);
};
const stopAnimations = (el: HTMLElement) => {
  if (typeof el.getAnimations === 'function') for (const animation of el.getAnimations()) animation.cancel();
};

/** True when the touch began in something that scrolls sideways or takes drags itself. */
const ownsHorizontalDrag = (target: EventTarget | null, root: HTMLElement): boolean => {
  let el = target instanceof Element ? target : null;
  if (el?.closest('input, textarea, select, [role="slider"], [data-no-swipe]')) return true;
  while (el && el !== root) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === 'auto' || overflow === 'scroll') return true;
    }
    el = el.parentElement;
  }
  return false;
};

/**
 * On a phone, Genres, Albums and Artists are one Browse tab: tabs on top, and
 * a sideways swipe moves to the view beside (Genres in the middle, Albums to
 * the right, Artists to the left). Elsewhere it renders its children as they are.
 *
 * The page follows the finger through a transform written once a frame from
 * the pointer events, with no React state while dragging; the tabs' marker
 * follows through one CSS variable. The views beside are fetched ahead.
 */
export const BrowsePager: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const phone = useMediaQuery('(max-width: 767px)');
  const index = PAGES.findIndex(page => page.path === location.pathname);
  const active = phone && index >= 0;

  const rootRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const live = useRef({ active, index, navigate });
  live.current = { active, index, navigate };

  // Warm the views beside so a swipe doesn't wait on their code.
  useEffect(() => {
    if (!active) return;
    for (const near of [PAGES[index - 1], PAGES[index + 1]]) if (near) prefetchForTabPath(near.path);
  }, [active, index]);

  /** Slide the shown page out towards `dir`, then open the view there. */
  const go = useCallback((dir: Direction) => {
    const { index: from, navigate: nav } = live.current;
    const next = PAGES[from + dir];
    const root = rootRef.current;
    const page = pageRef.current;
    if (!next || !root || !page) return;
    // The marker moves now; it settles on the new tab when the route arrives.
    root.style.setProperty('--browse-drag', String(dir));
    if (!reducedMotion()) {
      const current = getComputedStyle(page);
      play(page,
        [
          { transform: current.transform === 'none' ? 'translate3d(0,0,0)' : current.transform, opacity: current.opacity },
          { transform: `translate3d(${-dir * 32}%,0,0)`, opacity: 0 },
        ],
        { duration: 180, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
      );
    }
    page.style.transform = '';
    page.style.opacity = '';
    nav(next.path, { replace: true, state: { browseSwipe: dir, restoreScroll: true } satisfies SwipeState });
  }, []);

  // The new view comes in from the side the swipe went to.
  const arrivedFrom = (location.state as SwipeState | null)?.browseSwipe;
  useLayoutEffect(() => {
    const root = rootRef.current;
    const page = pageRef.current;
    if (!root || !page) return;
    root.style.setProperty('--browse-drag', '0');
    stopAnimations(page);
    if (!active || !arrivedFrom || reducedMotion()) return;
    play(page,
      [{ transform: `translate3d(${arrivedFrom * 24}%,0,0)`, opacity: 0 }, { transform: 'translate3d(0,0,0)', opacity: 1 }],
      { duration: 320, easing: EASE },
    );
    // Only when the route itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  // The gesture: native listeners bound once, reading the live route through a ref.
  useEffect(() => {
    const root = rootRef.current;
    const page = pageRef.current;
    if (!root || !page) return;

    let drag: { id: number; x0: number; y0: number; t0: number; dx: number; width: number; axis: 'x' | 'y' | null } | null = null;
    let frame = 0;
    let swallowClicksUntil = 0;

    const offsetFor = (dx: number) => {
      const { index: at } = live.current;
      const hasNext = dx < 0 ? !!PAGES[at + 1] : !!PAGES[at - 1];
      return hasNext ? dx : dx * EDGE_RESISTANCE;
    };
    const paint = () => {
      frame = 0;
      if (!drag || drag.axis !== 'x') return;
      const offset = offsetFor(drag.dx);
      const share = Math.min(Math.abs(offset) / drag.width, 1);
      page.style.transform = `translate3d(${offset}px,0,0)`;
      page.style.opacity = String(1 - share * 0.35);
      root.style.setProperty('--browse-drag', String(-offset / drag.width));
      // The bottom bar's Browse tab rings up as the swipe nears going through.
      const { index: at } = live.current;
      const hasNext = drag.dx < 0 ? !!PAGES[at + 1] : !!PAGES[at - 1];
      emitBrowseSwipe({ type: 'progress', progress: hasNext ? Math.min(Math.abs(drag.dx) / (drag.width * COMMIT_SHARE), 1) : 0 });
    };
    const settleBack = () => {
      emitBrowseSwipe({ type: 'cancel' });
      root.removeAttribute('data-dragging');
      root.style.setProperty('--browse-drag', '0');
      const from = page.style.transform;
      const opacity = page.style.opacity;
      page.style.transform = '';
      page.style.opacity = '';
      if (from && !reducedMotion()) {
        play(page, [{ transform: from, opacity: opacity || '1' }, { transform: 'translate3d(0,0,0)', opacity: 1 }], { duration: 240, easing: EASE });
      }
    };

    const onDown = (event: PointerEvent) => {
      if (!live.current.active || event.pointerType !== 'touch' || !event.isPrimary) return;
      if (event.clientX < EDGE_PX || event.clientX > window.innerWidth - EDGE_PX) return;
      if (ownsHorizontalDrag(event.target, root)) return;
      drag = { id: event.pointerId, x0: event.clientX, y0: event.clientY, t0: event.timeStamp, dx: 0, width: root.clientWidth || window.innerWidth, axis: null };
    };
    const onMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x0;
      const dy = event.clientY - drag.y0;
      if (!drag.axis) {
        if (Math.hypot(dx, dy) < AXIS_LOCK_PX) return;
        drag.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
        if (drag.axis === 'y') { drag = null; return; }
        stopAnimations(page);
        root.setAttribute('data-dragging', '');
      }
      drag.dx = dx;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onEnd = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const ended = drag;
      drag = null;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      if (ended.axis !== 'x') return;
      swallowClicksUntil = performance.now() + 400;
      const speed = Math.abs(ended.dx) / Math.max(event.timeStamp - ended.t0, 1);
      const dir: Direction = ended.dx < 0 ? 1 : -1;
      const far = Math.abs(ended.dx) > ended.width * COMMIT_SHARE || (Math.abs(ended.dx) > FLICK_PX && speed > FLICK_SPEED);
      if (event.type === 'pointerup' && far && PAGES[live.current.index + dir]) {
        root.removeAttribute('data-dragging');
        emitBrowseSwipe({ type: 'commit' });
        go(dir);
      } else {
        settleBack();
      }
    };
    // A swipe that ends on a card isn't a tap on it.
    const onClick = (event: MouseEvent) => {
      if (performance.now() < swallowClicksUntil) {
        event.preventDefault();
        event.stopPropagation();
        swallowClicksUntil = 0;
      }
    };

    root.addEventListener('pointerdown', onDown, { passive: true });
    root.addEventListener('pointermove', onMove, { passive: true });
    root.addEventListener('pointerup', onEnd, { passive: true });
    root.addEventListener('pointercancel', onEnd, { passive: true });
    root.addEventListener('click', onClick, true);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerup', onEnd);
      root.removeEventListener('pointercancel', onEnd);
      root.removeEventListener('click', onClick, true);
    };
  }, [go]);

  return (
    <div
      ref={rootRef}
      className={active ? 'browse-pager is-active' : 'browse-pager'}
      style={active ? ({ '--browse-index': index } as React.CSSProperties) : undefined}
    >
      {active && (
        <div className="browse-pager__tabs" role="tablist" aria-label="Browse">
          <span className="browse-pager__marker" aria-hidden="true" />
          {PAGES.map((page, i) => (
            <button
              key={page.path}
              type="button"
              role="tab"
              aria-selected={i === index}
              className="queue-tab"
              onClick={() => {
                if (i === index) return;
                // A jump of two (Artists ↔ Albums) passes Genres on the way.
                const dir: Direction = i > index ? 1 : -1;
                if (Math.abs(i - index) === 1) go(dir);
                else navigate(page.path, { replace: true, state: { browseSwipe: dir, restoreScroll: true } satisfies SwipeState });
              }}
            >
              {page.label}
            </button>
          ))}
        </div>
      )}
      <div ref={pageRef} className="browse-pager__page">
        {children}
      </div>
    </div>
  );
};
