import {
  appKeyCreateSchema,
  nextRecommendationSchema,
  pairingExchangeSchema,
  playbackDescriptorSchema,
  playbackSessionDeleteSchema,
  playbackSessionPatchSchema,
  trackSchema,
} from './v1';

const track = {
  id: 'track-1', title: 'Night Drive', artist: 'Norsona', albumArtist: null, artists: ['Norsona'],
  album: 'North', genre: 'Electronic', genres: ['Electronic'], durationSeconds: 180,
  trackNumber: 1, discNumber: 1, year: 2026, releaseType: 'Album', compilation: false,
  bitrate: 1000, format: 'FLAC', lossless: true, fileSize: 42, mediaEtag: 'etag',
  artistId: 'artist-1', albumId: 'album-1', genreId: 'genre-1', loved: false, rating: 0,
  playCount: 0, lastPlayedAt: null, artworkId: null, artworkUrl: null,
  musicBrainz: { recordingId: null, trackId: null, albumId: null, artistId: null, albumArtistId: null, releaseGroupId: null, workId: null },
};

describe('Norsona API v1 contracts', () => {
  it('defaults recommendation context for existing clients and retains explicit zero tuning', () => {
    expect(nextRecommendationSchema.parse({})).toEqual({ sessionHistoryTrackIds: [], exclude: [], settings: {} });
    expect(nextRecommendationSchema.parse({ exclude: ['queued'], settings: { discoveryLevel: 0 } }))
      .toEqual({ sessionHistoryTrackIds: [], exclude: ['queued'], settings: { discoveryLevel: 0 } });
  });

  it('bounds recommendation context and rejects invalid tuning', () => {
    expect(nextRecommendationSchema.safeParse({ sessionHistoryTrackIds: Array(200).fill('track') }).success).toBe(true);
    expect(nextRecommendationSchema.safeParse({ sessionHistoryTrackIds: Array(201).fill('track') }).success).toBe(false);
    expect(nextRecommendationSchema.safeParse({ exclude: Array(201).fill('track') }).success).toBe(false);
    expect(nextRecommendationSchema.safeParse({ settings: { discoveryLevel: NaN } }).success).toBe(false);
    expect(nextRecommendationSchema.safeParse({ seedTrackIds: Array(50).fill('track') }).success).toBe(true);
    expect(nextRecommendationSchema.safeParse({ seedTrackIds: Array(51).fill('track') }).success).toBe(false);
    expect(nextRecommendationSchema.safeParse({ settings: { artistAmnesiaLimit: 2.5 } }).success).toBe(false);
  });

  it('strips internal file paths from track resources', () => {
    const parsed = trackSchema.parse({ ...track, path: '/music/private/album.flac', pathB64: 'secret' });
    expect(parsed).not.toHaveProperty('path');
    expect(parsed).not.toHaveProperty('pathB64');
  });

  it('rejects unknown fields in authentication requests', () => {
    expect(appKeyCreateSchema.safeParse({ name: 'Desktop', scope: 'admin' }).success).toBe(false);
    expect(pairingExchangeSchema.safeParse({ requestId: 'bad', requestSecret: 'x', verifier: 'y' }).success).toBe(false);
  });

  it('requires optimistic revisions for playback-session changes', () => {
    expect(playbackSessionPatchSchema.safeParse({
      expectedRevision: 2,
      operations: [{ type: 'setTransport', playbackState: 'playing', positionMs: 1200 }],
    }).success).toBe(true);
    expect(playbackSessionPatchSchema.safeParse({
      operations: [{ type: 'setTransport', playbackState: 'playing' }],
    }).success).toBe(false);
    expect(playbackSessionDeleteSchema.safeParse({ expectedRevision: 2 }).success).toBe(true);
    expect(playbackSessionDeleteSchema.safeParse({}).success).toBe(false);
  });

  it('accepts an index or an anchor for insert and move, never both or neither', () => {
    const entry = '00000000-0000-4000-8000-000000000001';
    const other = '00000000-0000-4000-8000-000000000002';
    const parses = (operation: unknown, extra: Record<string, unknown> = {}) =>
      playbackSessionPatchSchema.safeParse({ expectedRevision: 1, operations: [operation], ...extra }).success;
    expect(parses({ type: 'insert', index: 0, trackIds: ['a'] })).toBe(true);
    expect(parses({ type: 'insert', afterEntryId: null, trackIds: ['a'] })).toBe(true);
    expect(parses({ type: 'insert', afterEntryId: entry, trackIds: ['a', 'b'], entryIds: [other, entry] })).toBe(true);
    expect(parses({ type: 'insert', trackIds: ['a'] })).toBe(false);
    expect(parses({ type: 'insert', index: 0, afterEntryId: entry, trackIds: ['a'] })).toBe(false);
    expect(parses({ type: 'move', queueEntryId: entry, afterEntryId: other })).toBe(true);
    expect(parses({ type: 'move', queueEntryId: entry, toIndex: 2 })).toBe(true);
    expect(parses({ type: 'move', queueEntryId: entry })).toBe(false);
    expect(parses({ type: 'move', queueEntryId: entry, toIndex: 2, afterEntryId: null })).toBe(false);
    // Proposed entry IDs: one UUID per track, no repeats.
    expect(parses({ type: 'insert', index: 0, trackIds: ['a', 'b'], entryIds: [entry] })).toBe(false);
    expect(parses({ type: 'insert', index: 0, trackIds: ['a', 'b'], entryIds: [entry, entry] })).toBe(false);
    expect(parses({ type: 'replaceQueue', trackIds: ['a'], entryIds: ['queue-abc'] })).toBe(false);
    // requestId is optional and must be a UUID.
    expect(parses({ type: 'setTransport', playbackState: 'playing' }, { requestId: entry })).toBe(true);
    expect(parses({ type: 'setTransport', playbackState: 'playing' }, { requestId: 'retry-1' })).toBe(false);
  });

  it('labels measured loudness values as LUFS and true peak, never replay gain', () => {
    const descriptor = {
      track,
      sources: [{ kind: 'direct', url: '/media', mimeType: 'audio/flac', quality: 'source', expiresAt: '2026-08-30T10:00:00.000Z' }],
      loudness: { trackLufs: -14, albumLufs: -13.5, truePeakDbfs: -0.5 },
      byteLength: 42,
      etag: 'etag',
      acceptRanges: true,
    };
    expect(playbackDescriptorSchema.safeParse(descriptor).success).toBe(true);
    expect(playbackDescriptorSchema.safeParse({
      ...descriptor,
      loudness: { trackGainDb: -14, albumGainDb: -13.5, peak: -0.5 },
    }).success).toBe(false);
  });
});
