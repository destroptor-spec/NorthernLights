import type { TrackInfo } from './fileSystem';
import { formatTime } from './formatTime';

// Add edition details only where the visible artist/title/album labels collide.
export function searchRecordingDetails(tracks: TrackInfo[]) {
  const groups = new Map<string, TrackInfo[]>();
  for (const track of tracks) {
    const key = JSON.stringify([track.artist, track.title, track.album].map(value => value?.trim().toLowerCase()));
    const group = groups.get(key);
    if (group) group.push(track);
    else groups.set(key, [track]);
  }
  const details = new Map<string, string>();
  for (const group of groups.values()) {
    const yearsDiffer = new Set(group.map(track => track.year)).size > 1;
    const durationsDiffer = new Set(group.map(track => formatTime(track.duration ?? 0))).size > 1;
    for (const track of group) {
      const parts = [track.album];
      if (yearsDiffer && track.year) parts.push(String(track.year));
      if (durationsDiffer && track.duration) parts.push(formatTime(track.duration));
      details.set(track.id, parts.filter(Boolean).join(' · '));
    }
  }
  return details;
}
