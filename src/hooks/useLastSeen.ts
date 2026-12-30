import { useCallback, useEffect, useRef, useState } from 'react';
import { norsonaApiRequest } from '../api/norsonaApi';
import { usePlayerStore } from '../store/index';
import { askEarly, forgetSeen, peekSeen, readSeen, rememberSeen, takeEarly } from '../utils/lastSeen';

interface Seen<T> {
  /** As last seen until the server answers, then its answer. */
  data: T | undefined;
  /** Nothing to show yet, and the answer is on its way. */
  loading: boolean;
  /** The server has answered, or failed to. */
  settled: boolean;
  /** Set only when there is nothing to show instead. */
  error: { status?: number } | null;
  /** The page had to wait for this: let it fade in. */
  waited: boolean;
  retry: () => void;
}
interface State<T> { key: string; attempt: number; data?: T; settled: boolean; error: { status?: number } | null; waited: boolean }

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * A page's answer from the server, shown as last seen at once (utils/lastSeen)
 * and replaced when the server answers. The data keeps its identity when the
 * answer is the same, so nothing is drawn again. A null key asks nothing.
 */
export function useLastSeen<T>(key: string | null, load: () => Promise<T>): Seen<T> {
  const userId = usePlayerStore((s) => s.currentUser?.id);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const [state, setState] = useState<State<T>>();
  const loadNow = useRef(load);
  loadNow.current = load;

  const current: State<T> = state && state.key === key && state.attempt === attempt ? state
    : { key: key ?? '', attempt, data: key ? peekSeen<T>(userId, key) : undefined, settled: !key, error: null, waited: false };

  useEffect(() => {
    if (!key) return;
    let live = true;
    let answered = false;
    let shown = peekSeen<T>(userId, key);
    if (shown !== undefined) setState({ key, attempt, data: shown, settled: false, error: null, waited: false });
    else {
      void readSeen<T>(userId, key).then((found) => {
        if (!live || answered || found === undefined) return;
        shown = found;
        setState({ key, attempt, data: found, settled: false, error: null, waited: false });
      });
    }
    const ask = () => loadNow.current();
    (takeEarly<T>(key)?.catch(ask) ?? ask()).then((answer) => {
      answered = true;
      if (!live) return;
      const waited = shown === undefined;
      const data = !waited && same(shown, answer) ? shown : answer;
      rememberSeen(userId, key, answer);
      setState({ key, attempt, data, settled: true, error: null, waited });
    }).catch((error: { status?: number }) => {
      answered = true;
      if (!live) return;
      const gone = error?.status === 404;
      if (gone) forgetSeen(userId, key);
      const data = gone ? undefined : shown;
      setState({ key, attempt, data, settled: true, error: data === undefined ? error ?? {} : null, waited: false });
    });
    return () => { live = false; };
  }, [key, attempt, userId]);

  return {
    data: current.data, settled: current.settled, error: current.error, waited: current.waited, retry,
    loading: !!key && current.data === undefined && !current.settled,
  };
}

/** The same for a plain JSON route outside API v1. */
export function useLastSeenJson<T>(path: string | null): Seen<T> {
  return useLastSeen<T>(path, async () => {
    const response = await fetch(path!, { headers: usePlayerStore.getState().getAuthHeader() });
    if (!response.ok) throw Object.assign(new Error(`Request failed (${response.status}).`), { status: response.status });
    return response.json() as Promise<T>;
  });
}

const requestV1 = <T>(path: string) => norsonaApiRequest<T>(path, usePlayerStore.getState().getAuthHeader());

/** The same for an API v1 path (relative to /api/v1). */
export function useLastSeenV1<T>(path: string | null): Seen<T> {
  return useLastSeen<T>(path, () => requestV1<T>(path!));
}

/** Asks for a page's API v1 answer as its card is pressed. */
export function prefetchV1(path: string): void {
  askEarly(path, () => requestV1(path));
}
