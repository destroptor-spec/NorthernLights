import { useEffect, useRef } from 'react';

// What lies open over the page, in the order it was opened.
const layers: { current: () => void }[] = [];

/**
 * While `open`, Android's Back closes this (a dialog, menu, sheet or the
 * search) before it leaves the page. Every overlay calls it, next to where it
 * handles Escape.
 */
export function useCloseOnBack(open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    layers.push(latest);
    return () => { layers.splice(layers.indexOf(latest), 1); };
  }, [open]);
}

/** Closes what was opened last. False when nothing is open. */
export function closeTopLayer(): boolean {
  const top = layers.at(-1);
  top?.current();
  return !!top;
}
