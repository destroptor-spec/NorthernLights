// Browse's phone swipe (BrowsePager) tells the bottom bar's Browse tab how far
// it has gone, so the tab can draw it, without React state on either side:
// listeners write to the DOM themselves, once a frame at most.

export type BrowseSwipeEvent =
  /** How far towards going through, 0–1 (1 = letting go now goes to the view beside). */
  | { type: 'progress'; progress: number }
  /** The swipe went through; the route changes next. */
  | { type: 'commit' }
  /** The swipe sprang back. */
  | { type: 'cancel' };

type Listener = (event: BrowseSwipeEvent) => void;
const listeners = new Set<Listener>();

export const emitBrowseSwipe = (event: BrowseSwipeEvent): void => {
  for (const listener of listeners) listener(event);
};

export const onBrowseSwipe = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
