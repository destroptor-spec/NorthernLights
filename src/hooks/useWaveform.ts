import { useEffect, useState } from 'react';
import type { Waveform } from '../../shared/api/v1';
import { norsonaApiRequest } from '../api/norsonaApi';
import { usePlayerStore } from '../store/index';

// Its own small store: in utils/lastSeen, one per song would push out the pages.
const KEEP = 200;
const known = new Map<string, number[] | null>();
const asked = new Map<string, Promise<number[] | null>>();

function load(trackId: string): Promise<number[] | null> {
  let request = asked.get(trackId);
  if (!request) {
    request = norsonaApiRequest<Waveform>(`/tracks/${encodeURIComponent(trackId)}/waveform`, usePlayerStore.getState().getAuthHeader())
      .then(({ peaks }) => {
        known.set(trackId, peaks);
        if (known.size > KEEP) known.delete(known.keys().next().value!);
        return peaks;
      })
      .finally(() => asked.delete(trackId));
    asked.set(trackId, request);
  }
  return request;
}

/**
 * The track's waveform as the server made it: 1,200 heights, 0–255. Null until
 * it is here, and when there is none. The next track's is fetched along, so it
 * is there when that track starts.
 */
export function useWaveform(trackId: string): number[] | null {
  const [, arrived] = useState(0);
  const nextId = usePlayerStore((state) => (state.currentIndex === null ? undefined : state.playlist[state.currentIndex + 1]?.id));

  useEffect(() => {
    let live = true;
    const ask = async (id: string | undefined) => {
      if (id && !known.has(id)) await load(id);
    };
    // The song on screen first. Without an answer the plain bar stays.
    void ask(trackId).then(() => { if (live) arrived((n) => n + 1); }, () => undefined)
      .then(() => (live ? ask(nextId) : undefined)).catch(() => undefined);
    return () => { live = false; };
  }, [trackId, nextId]);

  return known.get(trackId) ?? null;
}
