// The line under a release card on an artist page: its type and year
// ("Album 2026"), after the collaboration it belongs to when it is one
// ("Macklemore & Ryan Lewis · Album 2012").

/** The year most of the release's tracks carry; null when none has one. */
export function releaseYear(tracks: ReadonlyArray<{ year?: number | null }>): number | null {
  const counts = new Map<number, number>();
  for (const track of tracks) {
    if (typeof track.year === 'number' && track.year > 0) counts.set(track.year, (counts.get(track.year) || 0) + 1);
  }
  let best: number | null = null;
  for (const [year, count] of counts) {
    if (best === null || count > counts.get(best)! || (count === counts.get(best)! && year < best)) best = year;
  }
  return best;
}

export function releaseSubtitle(type: string, year: number | null | undefined, collab?: string | null): string {
  const kind = year ? `${type} ${year}` : type;
  return collab ? `${collab} · ${kind}` : kind;
}
