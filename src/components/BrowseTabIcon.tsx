import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Disc3, LayoutGrid, Mic2, type LucideIcon } from 'lucide-react';
import type { BrowseSection } from '../utils/tabRouting';
import { onBrowseSwipe } from '../utils/browseSwipeSignal';

/** The Browse tab shows where in Browse you are: Artists, Albums, or Browse itself (genres, styles, labels). */
const ICONS: Record<BrowseSection, LucideIcon> = { genres: LayoutGrid, albums: Disc3, artists: Mic2 };

/**
 * The ring: the pill's outline, drawn from its top centre both ways round
 * (one path from the top centre, clockwise, dashed `a gap a` so it grows
 * symmetrically). pathLength 100.
 */
const RING_PATH = 'M28 0.75H40.75A15.25 15.25 0 0 1 40.75 31.25H15.25A15.25 15.25 0 0 1 15.25 0.75Z';
const ringDash = (progress: number) => `${50 * progress} ${100 - 100 * progress} ${50 * progress}`;

const FLIP_OUT_MS = 150;
const FLIP_IN_MS = 220;
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The phone's Browse tab icon. While a Browse swipe is under way, a ring grows
 * round the pill from its top centre, closing as the swipe reaches the point
 * where letting go goes through. When the view changes (a swipe, a tab, or a
 * link to an artist or album) the icon flips on its vertical axis to the new
 * view's icon; then the ring fades. Swipe progress arrives through
 * browseSwipeSignal and is written straight to the ring: no renders while dragging.
 */
export const BrowseTabIcon: React.FC<{ section: BrowseSection; active: boolean }> = ({ section, active }) => {
  const [shown, setShown] = useState(section);
  const iconRef = useRef<HTMLSpanElement>(null);
  const ringRef = useRef<SVGPathElement>(null);
  const flipOut = useRef<Animation | null>(null);
  const fadeTimer = useRef(0);

  const fadeRing = () => {
    const ring = ringRef.current;
    window.clearTimeout(fadeTimer.current);
    if (!ring || ring.style.opacity !== '1') return;
    ring.style.transition = 'opacity 220ms ease-out';
    ring.style.opacity = '0';
    fadeTimer.current = window.setTimeout(() => {
      ring.style.transition = 'none';
      ring.style.strokeDasharray = ringDash(0);
    }, 240);
  };
  const fadeRingRef = useRef(fadeRing);
  fadeRingRef.current = fadeRing;

  // The ring follows the swipe.
  useEffect(() => {
    const unsubscribe = onBrowseSwipe(event => {
      const ring = ringRef.current;
      if (!ring) return;
      window.clearTimeout(fadeTimer.current);
      if (event.type === 'progress') {
        ring.style.transition = 'none';
        ring.style.strokeDasharray = ringDash(event.progress);
        ring.style.opacity = event.progress > 0.01 ? '1' : '0';
      } else if (event.type === 'cancel') {
        ring.style.transition = 'stroke-dasharray 220ms ease-out, opacity 220ms ease-out';
        ring.style.strokeDasharray = ringDash(0);
        ring.style.opacity = '0';
      } else {
        // Through: close the ring; it fades once the icon has flipped (or soon, if no flip comes).
        ring.style.transition = 'stroke-dasharray 140ms ease-out';
        ring.style.strokeDasharray = ringDash(1);
        ring.style.opacity = '1';
        fadeTimer.current = window.setTimeout(() => fadeRingRef.current(), 1200);
      }
    });
    return () => {
      unsubscribe();
      window.clearTimeout(fadeTimer.current);
    };
  }, []);

  // A new view: the old icon turns away to its edge…
  useEffect(() => {
    if (section === shown) return;
    const icon = iconRef.current;
    flipOut.current?.cancel();
    if (!icon || typeof icon.animate !== 'function' || reducedMotion()) {
      flipOut.current = null;
      setShown(section);
      return;
    }
    const out = icon.animate(
      [{ transform: 'perspective(120px) rotateY(0deg)' }, { transform: 'perspective(120px) rotateY(90deg)' }],
      { duration: FLIP_OUT_MS, easing: 'cubic-bezier(0.5, 0, 1, 1)', fill: 'forwards' },
    );
    flipOut.current = out;
    out.onfinish = () => { if (flipOut.current === out) setShown(section); };
  }, [section, shown]);

  // …and the new one turns in from the other edge; then the ring goes.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    const icon = iconRef.current;
    flipOut.current?.cancel();
    flipOut.current = null;
    if (!icon || typeof icon.animate !== 'function' || reducedMotion()) { fadeRingRef.current(); return; }
    const back = icon.animate(
      [{ transform: 'perspective(120px) rotateY(-90deg)' }, { transform: 'perspective(120px) rotateY(0deg)' }],
      { duration: FLIP_IN_MS, easing: 'cubic-bezier(0, 0, 0.2, 1)' },
    );
    back.onfinish = () => fadeRingRef.current();
  }, [shown]);

  const Icon = ICONS[shown];
  return (
    <>
      <svg className="mobile-tab__ring" viewBox="0 0 56 32" aria-hidden="true" focusable="false">
        <path ref={ringRef} d={RING_PATH} pathLength={100} style={{ strokeDasharray: ringDash(0), opacity: 0 }} />
      </svg>
      <span ref={iconRef} className="mobile-tab__flip" data-icon={shown}>
        <Icon size={22} strokeWidth={active ? 2.2 : 1.8} aria-hidden="true" />
      </span>
    </>
  );
};
