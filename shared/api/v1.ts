import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { RECENT_SEARCH_ID_MAX_LENGTH, RECENT_SEARCH_TYPES } from '../recentSearches';

// Attach OpenAPI metadata support before creating the shared schemas. The
// browser imports their inferred types only; the server also uses the runtime
// schemas for validation and specification generation.
extendZodWithOpenApi(z);

export const ISO_DATE_TIME = z.string().datetime({ offset: true });
export const OPAQUE_ID = z.string().min(1).max(512);

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
    requestId: z.string().min(1),
  }),
}).meta({ id: 'ApiError' });

export const apiMetaSchema = z.object({
  requestId: z.string(),
}).meta({ id: 'ApiMeta' });

export const pageSchema = z.object({
  nextCursor: z.string().nullable(),
}).meta({ id: 'CursorPage' });

export const userSchema = z.object({
  id: z.string().uuid(),
  username: z.string(),
  role: z.enum(['admin', 'user']),
}).meta({ id: 'NorsonaUser' });

export const meSchema = z.object({
  user: userSchema,
  client: z.object({
    id: z.string().describe('The calling client: the X-Norsona-Client-Id it sent, or a server-assigned id.'),
    name: z.string(),
    authKind: z.enum(['jwt', 'appKey', 'scoped']),
    scope: z.literal('listener'),
  }),
}).meta({ id: 'Me' });

export const clientSchema = z.object({
  id: z.string().uuid(),
  clientId: z.string().uuid(),
  name: z.string(),
  kind: z.enum(['desktop', 'web']),
  platform: z.string().nullable(),
  scope: z.literal('listener'),
  prefix: z.string(),
  createdAt: ISO_DATE_TIME,
  lastUsedAt: ISO_DATE_TIME.nullable(),
  revokedAt: ISO_DATE_TIME.nullable(),
}).meta({ id: 'NorsonaClient' });

export const appKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  platform: z.string().trim().max(80).optional(),
}).strict().meta({ id: 'AppKeyCreate' });

export const pairingRequestSchema = z.object({
  clientName: z.string().trim().min(1).max(120),
  platform: z.string().trim().max(80).optional(),
  verifierChallenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
}).strict().meta({ id: 'PairingRequest' });

export const pairingExchangeSchema = z.object({
  requestId: z.string().uuid(),
  requestSecret: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
  verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
}).strict().meta({ id: 'PairingExchange' });

export const trackSchema = z.object({
  id: OPAQUE_ID,
  title: z.string(),
  artist: z.string(),
  albumArtist: z.string().nullable(),
  artists: z.array(z.string()),
  album: z.string(),
  genre: z.string().nullable(),
  genres: z.array(z.string()),
  durationSeconds: z.number().nonnegative().nullable(),
  trackNumber: z.number().int().positive().nullable(),
  discNumber: z.number().int().positive().nullable(),
  year: z.number().int().nullable(),
  releaseType: z.string().nullable(),
  compilation: z.boolean(),
  bitrate: z.number().int().nonnegative().nullable(),
  format: z.string().nullable(),
  lossless: z.boolean(),
  explicit: z.boolean().nullable().optional().describe('Explicit (true) or clean (false) as the file is rated (iTunes advisory); null when not rated.'),
  fileSize: z.number().int().nonnegative().nullable(),
  mediaEtag: z.string().nullable(),
  artistId: OPAQUE_ID.nullable(),
  albumId: OPAQUE_ID.nullable(),
  genreId: OPAQUE_ID.nullable(),
  loved: z.boolean(),
  rating: z.number().int().min(0).max(5),
  playCount: z.number().int().nonnegative(),
  lastPlayedAt: ISO_DATE_TIME.nullable(),
  artworkId: z.string().nullable(),
  artworkUrl: z.string().nullable(),
  musicBrainz: z.object({
    recordingId: z.string().nullable(),
    trackId: z.string().nullable(),
    albumId: z.string().nullable(),
    artistId: z.string().nullable(),
    albumArtistId: z.string().nullable(),
    releaseGroupId: z.string().nullable(),
    workId: z.string().nullable(),
  }),
}).meta({ id: 'Track' });

export const artistSummarySchema = z.object({
  id: OPAQUE_ID,
  name: z.string(),
  imageUrl: z.string().nullable(),
  artworkUrl: z.string().nullable(),
  genres: z.array(z.string()),
  artistType: z.string().nullable(),
  area: z.string().nullable(),
  lifeSpanBegin: z.string().nullable(),
  inLibrary: z.boolean().optional()
    .describe('In the artist list: true when the artist has music of their own in the library (a track\'s main performer or an album\'s artist); false for artists who are only credited.'),
  creditRoles: z.array(z.string()).optional()
    .describe('In the artist list: roles the artist is credited for in the library, as slugs (featured, composer, writer, producer, …).'),
}).meta({ id: 'ArtistSummary' });

export const albumSummarySchema = z.object({
  id: OPAQUE_ID,
  title: z.string(),
  artistName: z.string(),
  year: z.number().int().nullable(),
  genres: z.array(z.string()),
  releaseType: z.string(),
  trackCount: z.number().int().nonnegative(),
  artworkId: z.string().nullable(),
  imageUrl: z.string().nullable(),
  compilation: z.boolean(),
  editionLabel: z.string().nullable()
    .describe('Edition or release variant such as "Deluxe Edition", when the album is one of several editions.'),
  addedAt: z.string().nullable().optional()
    .describe('When the album was first added to the library (ISO 8601).'),
}).meta({ id: 'AlbumSummary' });

export const genreSchema = z.object({
  id: OPAQUE_ID,
  name: z.string(),
  trackCount: z.number().int().nonnegative(),
  aliasCount: z.number().int().nonnegative(),
  imageUrl: z.string().nullable(),
}).meta({ id: 'Genre' });

export const playlistTrackSchema = z.object({
  track: trackSchema,
  addedAt: ISO_DATE_TIME.nullable(),
}).meta({ id: 'PlaylistTrack' });

// What produced a playlist. `isSystem`/`isGenerated` only say *that* something
// was generated; clients need the family to group playlists into their own
// rails and pick the right cover art (Wrapped recaps, artist radios, …).
export const playlistGenerationSourceSchema = z.enum([
  'manual',          // hand-built by the listener
  'hub',             // LLM hub mix
  'custom',          // LLM mix from a listener prompt
  'system',          // engine mix (genre/decade rails)
  'on-repeat',
  'repeat-rewind',
  'daylist',
  'artist-radio',
  'seasonal-rewind',
  'year-rewind',
  'wrapped',         // frozen year/season recap
]).meta({ id: 'PlaylistGenerationSource' });

export const playlistSchema = z.object({
  id: OPAQUE_ID,
  title: z.string(),
  description: z.string().nullable(),
  ownerUsername: z.string().nullable(),
  isOwner: z.boolean(),
  isSystem: z.boolean(),
  isGenerated: z.boolean(),
  generationSource: playlistGenerationSourceSchema,
  pinned: z.boolean(),
  private: z.boolean(),
  readOnly: z.boolean(),
  createdAt: ISO_DATE_TIME.nullable(),
  tracks: z.array(playlistTrackSchema),
}).meta({ id: 'Playlist' });

// A playlist as a list shows it. Its tracks come with GET /playlists/{id}.
export const playlistSummarySchema = playlistSchema.omit({ tracks: true }).extend({
  trackCount: z.number().int().nonnegative(),
  coverUrls: z.array(z.string()).max(4).describe('Signed links to the first different covers, in playlist order'),
}).meta({ id: 'PlaylistSummary' });

export const playbackDescriptorRequestSchema = z.object({
  quality: z.enum(['auto', '64k', '128k', '160k', '320k', 'source']).default('auto'),
  capabilities: z.object({
    hls: z.boolean().default(true),
    directPlay: z.boolean().default(true),
    codecs: z.array(z.string()).max(32).default([]),
  }).default({ hls: true, directPlay: true, codecs: [] }),
}).strict().meta({ id: 'PlaybackDescriptorRequest' });

export const playbackSourceSchema = z.object({
  kind: z.enum(['hls', 'direct']),
  url: z.string(),
  mimeType: z.string(),
  quality: z.string(),
  expiresAt: ISO_DATE_TIME,
}).meta({ id: 'PlaybackSource' });

export const playbackDescriptorSchema = z.object({
  track: trackSchema,
  sources: z.array(playbackSourceSchema).min(1),
  loudness: z.object({
    trackLufs: z.number().nullable(),
    albumLufs: z.number().nullable(),
    truePeakDbfs: z.number().nullable(),
  }),
  byteLength: z.number().int().nonnegative().nullable(),
  etag: z.string().nullable(),
  acceptRanges: z.literal(true),
}).meta({ id: 'PlaybackDescriptor' });

export const lyricsSchema = z.object({
  trackId: OPAQUE_ID,
  documents: z.array(z.object({
    language: z.string(),
    synced: z.boolean(),
    lines: z.array(z.object({
      startMs: z.number().int().nonnegative().optional(),
      text: z.string(),
    })),
  })),
}).meta({ id: 'TrackLyrics' });

/**
 * What one track's audio is and what a stream of it carries: the file's own
 * codec, sample rate and bit depth, and what the server's HLS stream writes
 * at a quality (copied as is, or transcoded; above 48 kHz resampled to 44.1/48).
 */
export const streamFormatSchema = z.object({
  trackId: OPAQUE_ID,
  source: z.object({
    codec: z.string().nullable().describe('ffprobe codec name, e.g. "flac", "aac", "mp3", "pcm_s24le".'),
    container: z.string().nullable().describe('The scanned format, e.g. "FLAC", "MPEG", "MP4/M4A".'),
    sampleRate: z.number().int().positive().nullable(),
    bitDepth: z.number().int().positive().nullable().describe('Lossless sources only.'),
    channels: z.number().int().positive().nullable(),
    bitrate: z.number().int().positive().nullable().describe('bits/s'),
    lossless: z.boolean().nullable(),
  }),
  output: z.object({
    quality: z.string(),
    mode: z.enum(['copy', 'transcode']),
    codec: z.string(),
    bitrate: z.number().int().positive().nullable().describe('bits/s; null for Auto, which adapts between renditions.'),
    sampleRate: z.number().int().positive().nullable(),
  }),
}).meta({ id: 'StreamFormat' });

export const waveformSchema = z.object({
  trackId: z.string(),
  peaks: z.array(z.number().int().min(0).max(255)).nullable()
    .describe('The highest sample (0–255) in each of 1,200 equal parts of the track; draw the highest of those a bar covers. Null when the file has no readable sound.'),
}).meta({ id: 'Waveform' });

export const androidAppReleaseSchema = z.object({
  version: z.string().describe("The app's own version, not the server's."),
  preview: z.boolean(),
  size: z.number().int().nullable().describe('Bytes.'),
  sha256: z.string().nullable(),
  minAndroid: z.string().describe('The oldest Android it runs on, such as "8.0".'),
  changes: z.array(z.string()).describe('What changed in the app, one line each.'),
  publishedAt: z.string().nullable(),
  downloadUrl: z.string().describe('The signed APK on GitHub.'),
  releaseUrl: z.string().describe('The release it is part of, on GitHub.'),
});

export const androidAppSchema = z.object({
  enabled: z.boolean().describe("False when the server's update check is off: nothing is known, and nothing is asked."),
  checkedAt: z.string().nullable(),
  failed: z.boolean().describe("The last check couldn't reach GitHub or read its answer."),
  app: androidAppReleaseSchema.nullable(),
}).meta({ id: 'AndroidApp' });

export const QUEUE_ENTRY_ADDED_BY = ['user', 'infinity'] as const;
const queueEntryAddedBySchema = z.enum(QUEUE_ENTRY_ADDED_BY)
  .describe('infinity: an Infinity pick (by the server, or a client that chose it itself). user: anything else. Clients show Infinity picks apart until they play.');

export const queueEntrySchema = z.object({
  queueEntryId: z.string().uuid(),
  position: z.number().int().nonnegative(),
  track: trackSchema,
  addedAt: ISO_DATE_TIME,
  addedBy: queueEntryAddedBySchema,
  queuedBy: z.string().uuid().nullable().optional()
    .describe('The user who queued this entry by hand (Play next, Add to queue), or null: it came with what was started, or from Infinity. Clients play and show these as the listener\'s queue: right after the current entry, before the rest.'),
}).meta({ id: 'PlaybackQueueEntry' });

export const PLAYBACK_OUTPUT_KINDS = ['browser', 'cast', 'receiver'] as const;
const PLAYBACK_OUTPUT_KIND_DESCRIPTION = 'browser: the device plays the session itself. cast: the device sends it to a Cast device it controls; `name` is the Cast device\'s. receiver: the Cast receiver plays the session itself, with its own credential; a controller claims it, and `name` is the Cast device\'s.';

export const PLAYBACK_OUTPUT_STATES = ['playing', 'paused', 'buffering', 'stopped', 'idle', 'error'] as const;

export const playbackOutputReportStateSchema = z.object({
  seq: z.number().int().nonnegative(),
  state: z.enum(PLAYBACK_OUTPUT_STATES),
  reason: z.string().nullable(),
  queueEntryId: z.string().uuid().nullable().describe('The entry the output is playing. Position belongs to this entry only.'),
  positionMs: z.number().int().nonnegative(),
  reportedAt: ISO_DATE_TIME.describe('Server time the report was accepted; interpolate from here while playing.'),
  volume: z.number().min(0).max(1).optional()
    .describe("The output's volume, 0 to 1, when it reports one (not kept across a server restart; the next report brings it back)."),
}).meta({ id: 'PlaybackOutputReportState' });

export const playbackOutputSchema = z.object({
  id: z.string().describe('The device that plays the session (its client ID).'),
  kind: z.enum(PLAYBACK_OUTPUT_KINDS).describe(PLAYBACK_OUTPUT_KIND_DESCRIPTION),
  name: z.string().nullable(),
  generation: z.number().int().positive().describe('Grant generation; goes up on every claim.'),
  claimedAt: ISO_DATE_TIME,
  castSessionId: z.string().nullable().optional()
    .describe("kind cast: the Cast session the output sends to; kind receiver: the Cast session the receiver runs in. When the server knows it (it is not kept across a server restart)."),
  status: z.enum(['active', 'unreachable', 'ended']).describe(
    'active: reporting. unreachable: silent for over a minute, last state kept; only a report or a new claim changes it. ended: the output itself reported stopped, idle or error.',
  ),
  report: playbackOutputReportStateSchema.nullable().describe("The output's latest accepted report."),
}).meta({ id: 'PlaybackOutput' });

/**
 * What a guest may do in a shared session (docs/listen-together.md):
 * transport (play, pause, seek, next, previous, jump, volume), queue (insert, move,
 * remove, repeat, shuffle), replace (start something new, Infinity). The owner
 * may do everything, and alone chooses where it plays.
 */
export const SESSION_SCOPES = ['transport', 'queue', 'replace'] as const;
export const SESSION_VISIBILITIES = ['private', 'invite', 'discoverable'] as const;

export const playbackSessionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  ownerClientId: z.string().describe('Deprecated: the client that last created or claimed the session. A session belongs to its user; any of their devices may change it.'),
  output: playbackOutputSchema.nullable().describe('The device currently playing the session, if any.'),
  currentEntryId: z.string().uuid().nullable(),
  positionMs: z.number().int().nonnegative(),
  playbackState: z.enum(['playing', 'paused', 'stopped']),
  repeatMode: z.enum(['none', 'one', 'all']),
  shuffle: z.boolean(),
  infinity: z.boolean().describe('Infinity: the server keeps a few upcoming entries, chosen by the recommendation engine, while something plays the session.'),
  source: z.object({ kind: z.string(), id: z.string().nullable() }).nullable(),
  revision: z.number().int().positive(),
  queue: z.array(queueEntrySchema),
  visibility: z.enum(SESSION_VISIBILITIES).optional()
    .describe('Who may join (Listen together): private (nobody), invite (with a join link), discoverable (nearby users too).'),
  access: z.object({
    role: z.enum(['owner', 'guest']),
    permissions: z.array(z.enum(SESSION_SCOPES)),
  }).optional().describe("The caller's access: the owner (every scope, and alone chooses where it plays) or a guest with its scopes."),
  createdAt: ISO_DATE_TIME,
  updatedAt: ISO_DATE_TIME,
}).meta({ id: 'PlaybackSession' });

// ── Listen together (docs/listen-together.md, 6c) ─────────────────────

/** How a user is shown wherever one appears. Pictures come later: pictureUrl is null until then, and clients draw the initial. */
export const userAvatarSchema = z.object({
  userId: z.string().uuid(),
  initial: z.string().min(1).max(2),
  pictureUrl: z.string().nullable().describe('Always null for now; when set, a URL on this server.'),
}).meta({ id: 'UserAvatar' });

export const sessionSharingSchema = z.object({
  visibility: z.enum(SESSION_VISIBILITIES).optional().describe('private: nobody can join (guests already in stay) and every join link stops working; invite: anyone with a join link can; discoverable: also users nearby (the same public address as one of the owner\'s devices).'),
  permissions: z.array(z.enum(SESSION_SCOPES)).min(1).optional().describe("The guests' permissions, for the working links and every guest already in, at once. The web app offers three stacked levels: Queue Editor [queue], Playback Control [queue, transport], Music Manager [queue, transport, replace]."),
}).strict().refine((value) => value.visibility !== undefined || value.permissions !== undefined, { message: 'Give visibility, permissions or both.' })
  .meta({ id: 'SessionSharing' });

export const sessionMemberSchema = z.object({
  username: z.string(),
  avatar: userAvatarSchema,
  role: z.enum(['owner', 'guest']),
  permissions: z.array(z.enum(SESSION_SCOPES)),
  joinedAt: ISO_DATE_TIME.nullable().describe('null for the owner.'),
}).meta({ id: 'SessionMember' });

export const sessionMembersSchema = z.object({
  owner: sessionMemberSchema,
  guests: z.array(sessionMemberSchema),
}).meta({ id: 'SessionMembers' });

export const sessionInviteCreateSchema = z.object({
  permissions: z.array(z.enum(SESSION_SCOPES)).min(1).optional().describe('What joining through the link grants; all scopes when left out.'),
}).strict().meta({ id: 'SessionInviteCreate' });

export const sessionInviteSchema = z.object({
  token: z.string(),
  path: z.string().describe('The join page on this server: /listen/<token>. Anyone signed in on this server who opens it can join.'),
  permissions: z.array(z.enum(SESSION_SCOPES)),
  createdAt: ISO_DATE_TIME,
}).meta({ id: 'SessionInvite' });

export const sessionInvitePromptSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(20).describe('Users of this server to prompt; each hears playbackSession.invitePrompt on /events.'),
}).strict().meta({ id: 'SessionInvitePrompt' });

export const sessionInvitePreviewSchema = z.object({
  ownerName: z.string().describe("Shown as \"{ownerName}'s session\"."),
  owner: userAvatarSchema,
  guests: z.array(userAvatarSchema).describe("The guests' avatars only: no names, and nothing about what plays, before joining."),
  sessionId: z.string().uuid(),
  joined: z.boolean().describe('The caller is already in this session (its owner, or a guest).'),
}).meta({ id: 'SessionInvitePreview' });

export const onlineUserSchema = z.object({
  username: z.string(),
  avatar: userAvatarSchema,
}).meta({ id: 'OnlineUser' });

export const playbackSessionCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  trackIds: z.array(OPAQUE_ID).max(2000).default([]),
  currentIndex: z.number().int().nonnegative().default(0),
  positionMs: z.number().int().nonnegative().default(0),
  source: z.object({ kind: z.string().max(40), id: z.string().max(512).nullable() }).nullable().optional(),
}).strict().meta({ id: 'PlaybackSessionCreate' });

// Client-proposed entry IDs: one UUID per track, so an optimistic local entry
// and the confirmed server entry share an ID from the start. Omitted, the
// server generates them.
const proposedEntryIds = (max: number) => z.array(z.string().uuid()).max(max).optional()
  .describe('Client-proposed queue entry IDs, one unique UUID per track. Omitted, the server generates them.');
const entryIdsMatchTracks = (operation: { trackIds: string[]; entryIds?: string[] }) =>
  !operation.entryIds || (operation.entryIds.length === operation.trackIds.length && new Set(operation.entryIds).size === operation.entryIds.length);
const ENTRY_IDS_MESSAGE = 'entryIds must be unique and give one ID per track.';
// Exactly one of an index or an anchor. `afterEntryId: null` means the head of
// the queue. An anchor still means the same thing after other edits, so
// first-party clients use only the anchored form; the index form stays for
// existing API v1 clients.
const oneTarget = (indexKey: 'index' | 'toIndex') => (operation: Record<string, unknown>) =>
  (operation[indexKey] === undefined) !== (operation.afterEntryId === undefined);

const queueReplaceOperation = z.object({
  type: z.literal('replaceQueue'),
  trackIds: z.array(OPAQUE_ID).max(2000),
  entryIds: proposedEntryIds(2000),
  currentIndex: z.number().int().nonnegative().optional(),
}).refine(entryIdsMatchTracks, { message: ENTRY_IDS_MESSAGE, path: ['entryIds'] });
const queueInsertOperation = z.object({
  type: z.literal('insert'),
  index: z.number().int().nonnegative().optional().describe('Legacy position form. Give exactly one of index or afterEntryId.'),
  afterEntryId: z.string().uuid().nullable().optional().describe('Insert after this entry; null inserts at the head. Give exactly one of index or afterEntryId.'),
  trackIds: z.array(OPAQUE_ID).min(1).max(200),
  entryIds: proposedEntryIds(200),
  addedBy: queueEntryAddedBySchema.optional().describe('Mark the inserted entries as Infinity picks (`infinity`). Default `user`.'),
  queued: z.boolean().optional().describe('Queued by hand (Play next, Add to queue): the caller becomes the entries\' `queuedBy`. Not with `addedBy: infinity`.'),
})
  .refine(oneTarget('index'), { message: 'Give exactly one of index or afterEntryId.' })
  .refine(entryIdsMatchTracks, { message: ENTRY_IDS_MESSAGE, path: ['entryIds'] });
const queueRemoveOperation = z.object({
  type: z.literal('remove'),
  queueEntryIds: z.array(z.string().uuid()).min(1).max(200),
});
const queueMoveOperation = z.object({
  type: z.literal('move'),
  queueEntryId: z.string().uuid(),
  toIndex: z.number().int().nonnegative().optional().describe('Legacy position form. Give exactly one of toIndex or afterEntryId.'),
  afterEntryId: z.string().uuid().nullable().optional().describe('Move after this entry; null moves to the head. Give exactly one of toIndex or afterEntryId.'),
}).refine(oneTarget('toIndex'), { message: 'Give exactly one of toIndex or afterEntryId.' });
const queueSetQueuedOperation = z.object({
  type: z.literal('setQueued'),
  queueEntryIds: z.array(z.string().uuid()).min(1).max(200),
  queued: z.boolean().describe('true: queued by hand (an entry dragged into the listener\'s queue; the caller becomes its `queuedBy` unless someone already is). false: not any more (dragged out of it).'),
});
const transportOperation = z.object({
  type: z.literal('setTransport'),
  currentEntryId: z.string().uuid().nullable().optional(),
  positionMs: z.number().int().nonnegative().optional(),
  playbackState: z.enum(['playing', 'paused', 'stopped']).optional(),
  repeatMode: z.enum(['none', 'one', 'all']).optional(),
  shuffle: z.boolean().optional(),
  infinity: z.boolean().optional(),
});

export const playbackSessionPatchSchema = z.object({
  expectedRevision: z.number().int().positive(),
  // Idempotency key for the whole patch. A retry with the same key and body
  // returns the original success instead of a conflict with itself.
  requestId: z.string().uuid().optional().describe('Idempotency key for the whole patch; kept 24 hours.'),
  operations: z.array(z.discriminatedUnion('type', [
    queueReplaceOperation,
    queueInsertOperation,
    queueRemoveOperation,
    queueMoveOperation,
    queueSetQueuedOperation,
    transportOperation,
  ])).min(1).max(50),
}).strict().meta({ id: 'PlaybackSessionPatch' });

export const playbackOutputClaimSchema = z.object({
  kind: z.enum(PLAYBACK_OUTPUT_KINDS).describe(PLAYBACK_OUTPUT_KIND_DESCRIPTION),
  name: z.string().trim().min(1).max(120).optional(),
  castSessionId: z.string().trim().min(1).max(128).optional()
    .describe('kind cast: the Cast session this device sends to, so another device can tell joining it from starting a new one. kind receiver (required): the Cast session the receiver runs in; the output ID becomes `receiver:<castSessionId>`.'),
}).strict().refine((claim) => claim.kind !== 'receiver' || !!claim.castSessionId, {
  message: 'A receiver claim names the Cast session the receiver runs in.',
  path: ['castSessionId'],
}).meta({ id: 'PlaybackOutputClaim' });

export const playbackOutputReportSchema = z.object({
  seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).describe('Increases with every report within one grant; a report not above the last accepted one is dropped.'),
  state: z.enum(PLAYBACK_OUTPUT_STATES),
  reason: z.string().trim().min(1).max(40).optional().describe('Why the output stopped, e.g. "shutdown".'),
  queueEntryId: z.string().uuid().nullable(),
  positionMs: z.number().int().nonnegative(),
  volume: z.number().min(0).max(1).optional().describe("The output's volume, 0 to 1. Optional; an output that sends it can be given setVolume commands."),
  outputId: z.string().max(160).optional().describe('Optional; must match the output credential.'),
  outputGeneration: z.number().int().positive().optional().describe('Optional; must match the output credential.'),
}).strict().meta({ id: 'PlaybackOutputReport' });

export const playbackOutputReportResultSchema = z.object({
  accepted: z.boolean().describe('False when the report was older than one already accepted (by seq) and was dropped.'),
  revision: z.number().int().positive(),
}).meta({ id: 'PlaybackOutputReportResult' });

export const playbackOutputRefreshSchema = z.object({
  outputId: z.string().min(1).max(160),
  generation: z.number().int().positive(),
}).strict().meta({ id: 'PlaybackOutputRefresh' });

export const playbackOutputCredentialSchema = z.object({
  token: z.string().describe('Output credential: a short-lived token bound to this session and grant. Keep it in memory only. For a receiver output, a receiver credential, which the receiver itself uses.'),
  expiresAt: ISO_DATE_TIME,
  outputId: z.string(),
  generation: z.number().int().positive(),
  renewableUntil: ISO_DATE_TIME.optional()
    .describe('Receiver credentials only: the receiver may renew its own credential (POST …/output/renew) until then, 24 hours after a controller issued it.'),
  mediaToken: z.string().optional()
    .describe('Renewals only (POST …/output/renew): a fresh 12-hour media token for the receiver\'s stream and artwork URLs, so it never needs the owner\'s login media token.'),
}).meta({ id: 'PlaybackOutputCredential' });

export const playbackOutputClaimResultSchema = z.object({
  session: playbackSessionSchema,
  credential: playbackOutputCredentialSchema,
}).meta({ id: 'PlaybackOutputClaimResult' });

// Remote control: another of the user's devices asks the session's output to
// act. The output carries the command out and its next report confirms it.
export const playbackCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('play') }).strict(),
  z.object({ type: z.literal('pause') }).strict(),
  z.object({ type: z.literal('next') }).strict(),
  z.object({ type: z.literal('previous') }).strict(),
  z.object({ type: z.literal('seek'), positionMs: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('jump'), entryId: z.string().uuid().describe('Play this queue entry from its start.') }).strict(),
  z.object({ type: z.literal('setVolume'), level: z.number().min(0).max(1).describe('0 to 1.') }).strict()
    .describe('Change the output\'s volume. Sent only to an output that reports its volume.'),
  z.object({
    type: z.literal('load'),
    revision: z.number().int().positive().describe('The output first adopts the session queue at this revision or later.'),
    entryId: z.string().uuid().describe('Then plays this entry from its start.'),
  }).strict(),
]).meta({ id: 'PlaybackCommand' });

export const playbackCommandRequestSchema = z.object({
  requestId: z.string().uuid().describe('A repeated requestId is accepted once.'),
  outputId: z.string().min(1).max(160).describe("The output this command is for: the session's current output.id."),
  outputGeneration: z.number().int().positive().describe("Its current output.generation; a newer claim makes the command stale."),
  command: playbackCommandSchema,
}).strict().meta({ id: 'PlaybackCommandRequest' });

export const playbackCommandResultSchema = z.object({
  accepted: z.boolean().describe('True when sent to the output; false for a repeated requestId.'),
}).meta({ id: 'PlaybackCommandResult' });

export const CONNECTED_DEVICE_KINDS = ['browser', 'receiver', 'app'] as const;
export const connectedDeviceSchema = z.object({
  clientId: z.string().describe("The device's client ID (X-Norsona-Client-Id, or the event stream's clientId)."),
  name: z.string().nullable().describe('The name the device gave itself ("Chrome on Linux"), when it gave one.'),
  kind: z.enum(CONNECTED_DEVICE_KINDS).describe('browser: the web app. receiver: a Cast receiver following a session. app: another API v1 client.'),
}).meta({ id: 'ConnectedDevice' });

export const artworkLinksRequestSchema = z.object({
  ids: z.array(z.string().regex(/^[0-9a-f]{1,64}$/)).min(1).max(500)
    .describe('Artwork IDs (a track\'s artworkId) to sign links for.'),
}).strict().meta({ id: 'ArtworkLinksRequest' });

export const artworkLinksSchema = z.object({
  links: z.record(z.string(), z.string()).describe('Each artwork ID with its signed link (`/api/v1/artwork/<id>?sig=…`), which opens that one image with no credential.'),
}).meta({ id: 'ArtworkLinks' });

export const artistImageLookupRequestSchema = z.object({
  names: z.array(z.string().trim().min(1).max(500)).min(1).max(100)
    .describe('Artists the client shows without a picture, by name as the library lists them.'),
}).strict().meta({ id: 'ArtistImageLookupRequest' });

export const artistImageLookupSchema = z.object({
  artists: z.array(z.object({
    name: z.string(),
    status: z.enum(['found', 'queued', 'none', 'unknown']).describe('found: imageUrl is its picture. queued: it is looked up in the background; ask again later. none: no provider has one (asked again after a week). unknown: no such artist.'),
    imageUrl: z.string().nullable(),
  })),
}).meta({ id: 'ArtistImageLookups' });

export const playbackTransferRequestSchema = z.object({
  targetClientId: z.string().min(8).max(128).describe('A device from GET /devices: it takes the session over and plays it from where it is.'),
}).strict().meta({ id: 'PlaybackTransferRequest' });

export const playbackSessionDeleteSchema = z.object({
  expectedRevision: z.number().int().positive(),
}).strict().meta({ id: 'PlaybackSessionDelete' });

export const playbackReportSchema = z.object({
  eventId: z.string().uuid(),
  trackId: OPAQUE_ID,
  kind: z.enum(['nowPlaying', 'played', 'skipped']),
  occurredAt: ISO_DATE_TIME.optional(),
  positionMs: z.number().int().nonnegative().optional(),
}).strict().meta({ id: 'PlaybackReport' });

export const infinitySettingsSchema = z.object({
  discoveryLevel: z.number().min(0).max(100).optional(),
  genreStrictness: z.number().min(0).max(100).optional()
    .describe('Style match: how much sharing styles with the queue lifts a close-sounding track (β from 0 to 0.2). Changing genre never counts against a track.'),
  artistAmnesiaLimit: z.number().int().min(0).max(200).optional(),
}).passthrough().meta({
  id: 'InfinitySettings',
  description: 'Per-request overrides for saved user tuning. Omitted values use saved settings or engine defaults.',
});

export const nextRecommendationSchema = z.object({
  sessionHistoryTrackIds: z.array(OPAQUE_ID).max(200).default([])
    .describe('Playback-start history, oldest to newest, including the playing track. Merged after older server history; does not record plays.'),
  exclude: z.array(OPAQUE_ID).max(200).default([])
    .describe('Track IDs already queued or otherwise excluded. Exclusions survive similarity relaxation and fallback.'),
  seedTrackIds: z.array(OPAQUE_ID).max(50).optional()
    .describe('The end of the play queue, oldest to newest, ending with the track the recommendation will follow. When present it steers the recommendation instead of playback history; history still prevents repeats. Only the last 10 are used.'),
  settings: infinitySettingsSchema.default({}),
}).strict().meta({ id: 'NextRecommendationRequest' });


export const listenerPreferencesSchema = z.object({
  streamingQuality: z.enum(['auto', '64k', '128k', '160k', '320k', 'source']),
  prebufferPolicy: z.enum(['off', 'conservative', 'aggressive']),
  playedThresholdPercent: z.number().min(1).max(100),
  loudnessNormEnabled: z.boolean(),
  loudnessTargetLufs: z.number().min(-30).max(-5),
  loudnessPreampDb: z.number().min(-12).max(12),
  loudnessMode: z.enum(['track', 'album']),
  subsonicProviderScrobbleEnabled: z.boolean(),
  subsonicProviderLoveSyncEnabled: z.boolean()
    .describe('Mirror stars from OpenSubsonic clients to Last.fm and MusicBrainz. Defaults to true.'),
  newBrowseEnabled: z.boolean()
    .describe('Deprecated: always true. Norsona\'s genres and styles are the only Genres view; a value sent is ignored.'),
}).meta({ id: 'ListenerPreferences' });

export const hubRegenerationSchema = z.object({
  skipped: z.boolean().describe('True when nothing was generated, for example because a refresh is already running or no LLM is configured.'),
  reason: z.string().nullable().describe('Why the regeneration was skipped.'),
  generated: z.number().int().nonnegative().describe('Number of hub playlists created.'),
}).meta({ id: 'HubRegeneration' });

export const artistRadioEligibilitySchema = z.object({
  eligible: z.boolean(),
  reason: z.string().nullable().describe('Why no radio can be built, when not eligible.'),
  targetLength: z.number().int().nonnegative().nullable(),
}).meta({ id: 'ArtistRadioEligibility' });

const collabArtistSchema = z.object({
  id: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
}).meta({ id: 'CollabArtist' });

export const artistCollaborationListSchema = z.object({
  collaborations: z.array(z.object({
    id: z.string(),
    name: z.string(),
    members: z.array(z.object({ id: z.string(), name: z.string() })),
  })).describe('Every collaboration ("Macklemore & Ryan Lewis") with its members in order.'),
}).meta({ id: 'ArtistCollaborationList' });
export type ArtistCollaborationList = z.infer<typeof artistCollaborationListSchema>;

export const artistDetailSchema = z.object({
  artist: artistSummarySchema,
  details: z.object({
    bio: z.string().nullable(),
    disambiguation: z.string().nullable(),
    musicBrainzId: z.string().nullable(),
    links: z.unknown().nullable(),
    lifeSpanEnd: z.string().nullable(),
  }),
  tracks: z.array(trackSchema)
    .describe('Credited tracks first, then tracks on albums the artist owns as album artist without a performer credit.'),
  ownedAlbums: z.array(albumSummarySchema)
    .describe('Albums owned by the Various Artists pseudo-artist. Always empty for real artists.'),
  collaborations: z.array(collabArtistSchema.extend({ members: z.array(collabArtistSchema) }).meta({ id: 'ArtistCollaboration' }))
    .describe('Collaborations the artist is a member of ("Macklemore & Ryan Lewis" for Macklemore), each with its members in order. Their tracks are in `tracks` after the artist\'s own: a collaboration\'s releases are its members\' releases too.'),
  collaborationMembers: z.array(collabArtistSchema)
    .describe('For a collaboration, its members in order; empty otherwise.'),
}).meta({ id: 'ArtistDetail' });

export const labelRefSchema = z.object({
  id: OPAQUE_ID,
  name: z.string().describe('The label as most of its releases spell it.'),
}).meta({ id: 'LabelRef' });

/** One of "Your last searches": a result the user chose from a search, as it is now. */
export const recentSearchSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('artist'), item: artistSummarySchema }),
  z.object({ type: z.literal('album'), item: albumSummarySchema }),
  z.object({ type: z.literal('track'), item: trackSchema }),
  z.object({ type: z.literal('label'), item: labelRefSchema }),
]).meta({ id: 'RecentSearch' });

/** "Your last searches": the results the user chose from searches, newest first, at most 30, on any device. */
export const recentSearchesSchema = z.object({
  searches: z.array(recentSearchSchema),
}).meta({ id: 'RecentSearches' });

/** A result the user chose from a search: which kind, and its id. */
export const recentSearchRequestSchema = z.object({
  type: z.enum(RECENT_SEARCH_TYPES),
  id: z.string().min(1).max(RECENT_SEARCH_ID_MAX_LENGTH),
}).strict().meta({ id: 'RecentSearchRequest' });

export const albumDetailSchema = z.object({
  album: albumSummarySchema,
  details: z.object({
    description: z.string().nullable(),
    tags: z.unknown().nullable(),
    musicBrainzId: z.string().nullable(),
    editionLabel: z.string().nullable(),
    release: z.object({
      label: z.string().nullable().describe('The record label, as most of its files tag it.'),
      labels: z.array(labelRefSchema).describe('Every record label its files name, the one on most tracks first: one for most releases, several for a co-release. Each opens with GET /labels/{id}. Publisher credits and "no label" are left out.'),
      releaseDate: z.string().nullable().describe('This release\'s date as tagged: "2011-04-12", "2011-04" or "2011".'),
      originalDate: z.string().nullable().describe('When the music first came out, as tagged; differs from releaseDate for a reissue.'),
      media: z.string().nullable().describe('The medium as tagged: "CD", "12\\" Vinyl", "Digital Media".'),
      catalogNumber: z.string().nullable(),
      barcode: z.string().nullable().describe('UPC or EAN, digits only.'),
      releaseStatus: z.string().nullable().describe('MusicBrainz\'s release status, lowercase: official, promotion, bootleg, pseudo-release.'),
      copyright: z.string().nullable().describe('The ℗ / © line.'),
      discSubtitles: z.array(z.object({ disc: z.number().int(), subtitle: z.string() })).describe('Subtitles of the discs that have one ("Disc 2: B-Sides").'),
    }).describe('The release as its files tag it; each field is what most of its tracks say. Null until the files have been read.'),
  }),
  tracks: z.array(trackSchema),
}).meta({ id: 'AlbumDetail' });

export const albumRecordingPlacesSchema = z.object({
  places: z.array(z.object({
    name: z.string(),
    area: z.string().nullable(),
    tracks: z.number().int().describe('How many of the album\'s tracks were recorded there.'),
  })).nullable().describe('MusicBrainz\'s "recorded at" places, most tracks first; [] when none are entered; null when it can\'t say now (MusicBrainz off or unreachable).'),
}).meta({ id: 'AlbumRecordingPlaces' });

export const providerImagesSchema = z.object({
  images: z.array(z.object({
    url: z.string().describe('The provider\'s image URL; show it through the external image proxy.'),
    provider: z.string().nullable().describe('fanarttv, theaudiodb or musicbrainz (the Cover Art Archive); null for the banner the artist lookup chose.'),
    label: z.string().nullable().describe('What the picture is ("Back", "Booklet", "Disc"), when the provider says.'),
  })).nullable().describe('In the admin\'s provider order, at most 10; [] when there are none.'),
}).meta({ id: 'ProviderImages' });

export const genreDetailSchema = z.object({
  genre: genreSchema,
  tracks: z.array(trackSchema),
}).meta({ id: 'GenreDetail' });

// ── Browse: Genre → Style (docs/Aurora genre and style redesign.md) ──────
// Norsona's own 15 genres and 400 styles. Style ids are numbers; a style name
// can exist under two genres ("Trip Hop" in Electronic and Hip Hop).

export const browseStyleRefSchema = z.object({
  id: z.number().int(),
  genre: z.string(),
  name: z.string(),
  trackCount: z.number().int().nonnegative(),
}).meta({ id: 'BrowseStyleRef' });

export const browseGenreSchema = z.object({
  name: z.string(),
  hidden: z.boolean().describe('Hidden from Browse by default (Non-Music).'),
  trackCount: z.number().int().nonnegative(),
  styles: z.array(browseStyleRefSchema).describe('The 3 styles with the most tracks.'),
  artworkIds: z.array(z.string()).describe('Covers of up to 4 albums that are most this genre.'),
}).meta({ id: 'BrowseGenre' });

export const browseGenresSchema = z.object({
  genres: z.array(browseGenreSchema),
  unsorted: z.object({
    trackCount: z.number().int().nonnegative().describe('Tracks with no genre yet.'),
    tagCount: z.number().int().nonnegative().describe('Their genre tags that match no genre or style.'),
  }),
}).meta({ id: 'BrowseGenres' });

export const browseAlbumSchema = z.object({
  album: albumSummarySchema,
  share: z.number().min(0).max(1).describe('Share of the album\'s tracks in this genre or style.'),
  trackCount: z.number().int().nonnegative().describe('Its tracks in this genre or style.'),
}).meta({ id: 'BrowseAlbum' });

export const browseArtistSchema = z.object({
  artist: artistSummarySchema,
  share: z.number().min(0).max(1).describe('Share of the artist\'s music in this genre or style, each album counted once.'),
  albumCount: z.number().int().nonnegative(),
}).meta({ id: 'BrowseArtist' });

export const browseLabelSchema = z.object({
  label: labelRefSchema,
  releaseCount: z.number().int().nonnegative().describe('Its releases with tracks in this genre or style; a compilation counts once.'),
  trackCount: z.number().int().nonnegative().describe('Its tracks in this genre or style.'),
  artworkId: z.string().nullable().describe('The cover of its newest release here (GET /artwork/{hash}).'),
}).meta({ id: 'BrowseLabel' });

export const browseDecadeSchema = z.object({
  decade: z.number().int().describe('1990 for the 1990s: by the original release year, else the year, else the artist\'s era tag.'),
  trackCount: z.number().int().nonnegative(),
}).meta({ id: 'BrowseDecade' });

export const browseCountrySchema = z.object({
  country: z.string().length(2).describe('ISO 3166-1 alpha-2: where the artists are from (MusicBrainz, artist tags, or the release country).'),
  trackCount: z.number().int().nonnegative(),
}).meta({ id: 'BrowseCountry' });

export const browseDescriptorCountSchema = z.object({
  value: z.string().describe('vocals: female or male; mood: chill, party, uplifting, melancholic, dark, atmospheric, romantic, energetic or funky.'),
  trackCount: z.number().int().nonnegative(),
}).meta({ id: 'BrowseDescriptorCount' });

export const browseGenreDetailSchema = z.object({
  genre: z.object({ name: z.string(), hidden: z.boolean(), trackCount: z.number().int().nonnegative() }),
  selectionTrackCount: z.number().int().nonnegative().optional()
    .describe('With decade, country, vocals or mood: how many of its tracks match. The styles, albums, artists and labels are narrowed the same way; decades, countries, vocals and moods stay the whole page\'s choices.'),
  styles: z.array(browseStyleRefSchema).describe('Every style with tracks, most tracks first.'),
  noStyleTrackCount: z.number().int().nonnegative().describe('Tracks in the genre without a specific style.'),
  albums: z.array(browseAlbumSchema),
  artists: z.array(browseArtistSchema),
  labels: z.array(browseLabelSchema)
    .describe('The record labels with the most releases here (at most 12), most first. Open one filtered to this genre or style with GET /labels/{id}?genre= or ?style=; GET /browse/labels lists them all.'),
  labelCount: z.number().int().nonnegative().describe('How many record labels have releases here.'),
  decades: z.array(browseDecadeSchema),
  countries: z.array(browseCountrySchema).describe('The countries with at least 3 tracks here, most tracks first, at most 12.'),
  vocals: z.array(browseDescriptorCountSchema).describe('Female and male vocals by the artists\' tags, with at least 3 tracks.'),
  moods: z.array(browseDescriptorCountSchema).describe('Moods by the artists\' tags with at least 3 tracks here, most tracks first.'),
}).meta({ id: 'BrowseGenreDetail' });

export const browseStyleDetailSchema = z.object({
  style: browseStyleRefSchema,
  selectionTrackCount: z.number().int().nonnegative().optional()
    .describe('With decade, country, vocals or mood: how many of its tracks match. The styles, albums, artists and labels are narrowed the same way; decades, countries, vocals and moods stay the whole page\'s choices.'),
  albums: z.array(browseAlbumSchema),
  artists: z.array(browseArtistSchema),
  labels: z.array(browseLabelSchema)
    .describe('The record labels with the most releases here (at most 12), most first. Open one filtered to this genre or style with GET /labels/{id}?genre= or ?style=; GET /browse/labels lists them all.'),
  labelCount: z.number().int().nonnegative().describe('How many record labels have releases here.'),
  decades: z.array(browseDecadeSchema),
  countries: z.array(browseCountrySchema).describe('The countries with at least 3 tracks here, most tracks first, at most 12.'),
  vocals: z.array(browseDescriptorCountSchema).describe('Female and male vocals by the artists\' tags, with at least 3 tracks.'),
  moods: z.array(browseDescriptorCountSchema).describe('Moods by the artists\' tags with at least 3 tracks here, most tracks first.'),
  soundsCloseTo: z.array(browseStyleRefSchema)
    .describe('The styles that sound nearest, from any genre, nearest first (by the centroids of their tagged tracks\' audio embeddings). Empty until the style has a centroid: at least 8 tagged tracks by 3 artists.'),
}).meta({ id: 'BrowseStyleDetail' });

export const browseSearchResultSchema = z.object({
  genre: z.string(),
  styleId: z.number().int().nullable().describe('null: the genre itself.'),
  label: z.string().describe('"Trip Hop · Electronic", or the genre name.'),
  matchedAlias: z.string().nullable().describe('The tag that matched when it was not the name ("Drum & Bass").'),
  trackCount: z.number().int().nonnegative(),
}).meta({ id: 'BrowseSearchResult' });

export const browseUnsortedSchema = z.object({
  tags: z.array(z.object({ tag: z.string(), trackCount: z.number().int().nonnegative() }))
    .describe('Genre tags on tracks without a genre, most tracks first.'),
  untaggedTrackCount: z.number().int().nonnegative().describe('Tracks without a genre and without any genre tag.'),
}).meta({ id: 'BrowseUnsorted' });

export const styleProfileEntrySchema = z.object({
  genre: z.string(),
  styleId: z.number().int().nullable(),
  style: z.string().nullable(),
  share: z.number().min(0).max(1),
  trackCount: z.number().int().nonnegative(),
}).meta({ id: 'StyleProfileEntry' });

export const albumStyleProfileSchema = z.object({
  entries: z.array(styleProfileEntrySchema)
    .describe('Genres and styles of at least 20 % of the album\'s tracks, or among its 3 strongest; strongest first.'),
}).meta({ id: 'AlbumStyleProfile' });

export const artistStyleProfileSchema = z.object({
  entries: z.array(styleProfileEntrySchema.extend({ albumCount: z.number().int().nonnegative() }))
    .describe('As for albums, with each of the artist\'s albums counted once.'),
  listenerTags: z.array(z.string()).describe('What listeners tag the artist with on Last.fm and MusicBrainz; empty without provider data.'),
}).meta({ id: 'ArtistStyleProfile' });

export const labelStyleProfileSchema = z.object({
  entries: z.array(styleProfileEntrySchema.extend({ albumCount: z.number().int().nonnegative() }))
    .describe('As for artists: the label\'s tracks, each of its releases counted once.'),
}).meta({ id: 'LabelStyleProfile' });

export const labelFilterSchema = z.object({
  genre: z.string().describe('The genre: the filter\'s own, or its style\'s.'),
  styleId: z.number().int().nullable().describe('null: the whole genre.'),
  style: z.string().nullable(),
}).meta({ id: 'LabelFilter' });

export const labelDetailSchema = z.object({
  label: labelRefSchema,
  trackCount: z.number().int().nonnegative().describe('Tracks in the library whose files name the label (with a filter: those in its genre or style).'),
  releaseCount: z.number().int().nonnegative().describe('Albums with at least one of those tracks; a compilation counts once.'),
  artistCount: z.number().int().nonnegative().describe('Performers on those tracks, Various Artists aside.'),
  artworkId: z.string().nullable().describe('The cover of its newest release that has one (GET /artwork/{hash}).'),
  filter: labelFilterSchema.nullable().describe('The genre or style the request was narrowed to (?genre= or ?style=), as Genre Browse links to it; null for the whole catalogue. The releases, artists, tracks, play, popular and radio requests take the same parameters.'),
  radioAvailable: z.boolean().describe('Whether POST /labels/{id}/radio can play: enough analysed tracks, and a sound close enough together (a label of one sound, not a major\'s catalogue). Worked out over the filter\'s tracks when there is one.'),
}).meta({ id: 'LabelDetail' });

export const labelRadioSchema = z.object({
  title: z.string().describe('"Liquicity Radio", or "Columbia · Drum n Bass Radio" with a filter.'),
  tracks: z.array(trackSchema).describe('Some of the label\'s own tracks, spread through, and music that sounds and styles like them from anywhere in the library. Different on every request.'),
}).meta({ id: 'LabelRadio' });

export const labelReleaseSchema = z.object({
  album: albumSummarySchema,
  trackCount: z.number().int().nonnegative().describe('Its tracks on this label: fewer than album.trackCount on a compilation of several labels.'),
}).meta({ id: 'LabelRelease' });

export const labelArtistSchema = z.object({
  artist: artistSummarySchema,
  releaseCount: z.number().int().nonnegative().describe('The label\'s releases the artist performs on.'),
  trackCount: z.number().int().nonnegative(),
}).meta({ id: 'LabelArtist' });

export const labelPopularTracksSchema = z.object({
  source: z.enum(['lastfm', 'listenbrainz']).nullable().describe('Where the counts come from: the first provider on the admin\'s Popular tracks list that has any; null when none does (the section is then hidden).'),
  tracks: z.array(z.object({
    track: trackSchema,
    listens: z.number().int().nonnegative().describe('Plays (Last.fm) or listens (ListenBrainz).'),
    listeners: z.number().int().nonnegative().nullable(),
  })).describe('Most popular first, one version of each song: the share of its artist\'s listeners who played it, weighted by the artist\'s size (as on artist pages).'),
}).meta({ id: 'LabelPopularTracks' });

const relatedLabelSchema = z.object({
  name: z.string(),
  labelId: z.string().nullable().describe('The label\'s page in this library, when the library has it.'),
});

const labelLogoSchema = z.object({
  url: z.string().describe('On assets.fanart.tv or Wikimedia; both allow cross-origin use.'),
  monochrome: z.boolean().describe('One colour over transparency (often white-only): draw it as a mask in the text colour so it reads on any background.'),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  provider: z.enum(['fanarttv', 'wikimedia']),
});

export const labelAboutSchema = z.object({
  movedTo: z.string().nullable().describe('Set when this label turned out to be one with another label (the same MusicBrainz id) and was merged into it: open that label instead.'),
  musicBrainzId: z.string().nullable(),
  logo: labelLogoSchema.nullable(),
  type: z.string().nullable().describe('MusicBrainz\'s label type: Original Production, Imprint, Holding, Distributor, …'),
  area: z.string().nullable(),
  founded: z.string().nullable().describe('YYYY, YYYY-MM or YYYY-MM-DD.'),
  dissolved: z.string().nullable(),
  labelCode: z.number().int().positive().nullable().describe('The LC number, without its "LC" prefix.'),
  description: z.object({
    text: z.string(),
    source: z.enum(['wikipedia', 'lastfm']),
    url: z.string().describe('The text\'s page, for credit.'),
  }).nullable(),
  links: z.array(z.object({ url: z.string(), type: z.string().describe('MusicBrainz\'s link type ("official site", "bandcamp", "social network", …), or "musicbrainz".') })),
  partOf: z.array(relatedLabelSchema).describe('The labels or companies that own it today.'),
  formerly: z.array(relatedLabelSchema),
  renamedTo: z.array(relatedLabelSchema),
  imprints: z.array(z.object({ name: z.string(), labelId: z.string() })).describe('Labels it owns or owned that are in this library.'),
  founders: z.array(z.object({ name: z.string(), artistId: z.string().nullable() })).describe('Its founders, and the artist whose personal label it is; artistId when the library has them.'),
  signedArtists: z.array(z.object({
    name: z.string(),
    artistId: z.string(),
    from: z.string().nullable().describe('YYYY, YYYY-MM or YYYY-MM-DD, when known.'),
    to: z.string().nullable().describe('Null while the contract runs, or when not known.'),
  })).describe('Library artists signed to it: MusicBrainz recording contracts and Wikidata\'s record label, from either side.'),
}).meta({ id: 'LabelAbout' });

export const artistLabelsSchema = z.object({
  labels: z.array(z.object({
    labelId: z.string(),
    name: z.string(),
    releases: z.number().int().nonnegative().describe('The artist\'s releases on it in the library, from the files; 0 when only the providers relate them.'),
    relations: z.array(z.object({
      kind: z.enum(['founder', 'own', 'signed']).describe('founder; own: the artist\'s personal label; signed: a recording contract (MusicBrainz) or record label (Wikidata).'),
      from: z.string().nullable().describe('For signed: YYYY, YYYY-MM or YYYY-MM-DD, when known.'),
      to: z.string().nullable(),
    })),
    names: z.array(z.string()).describe('The names it goes by (the files\' spellings, the providers\' names, also with "Records"), never the artist\'s own: link these in the artist\'s bio, and only a name that belongs to one label.'),
  })).describe('Labels of its own releases first (most first), then labels only the providers relate it to. Only labels in the library.'),
}).meta({ id: 'ArtistLabels' });

const libraryRanksSchema = z.object({
  energy: z.number().min(0).max(1).nullable(),
  danceability: z.number().min(0).max(1).nullable(),
  acousticness: z.number().min(0).max(1).nullable(),
  instrumentalness: z.number().min(0).max(1).nullable(),
  brightness: z.number().min(0).max(1).nullable(),
  percussiveness: z.number().min(0).max(1).nullable(),
  loudness: z.number().min(0).max(1).nullable().describe('null when the track\'s loudness hasn\'t been measured.'),
});

export const soundMapSchema = z.object({
  status: z.enum(['ready', 'building', 'empty']).describe('building: the first map is being made (ask again shortly); empty: nothing is analysed yet.'),
  builtAt: ISO_DATE_TIME.nullable(),
  trackCount: z.number().int().nonnegative().describe('Tracks on the map.'),
  points: z.array(z.tuple([z.number(), z.number()])).describe('A stable sample of the map (up to 5,000 tracks) for drawing the sky; coordinates are the same as TrackRays.soundMap.'),
  labels: z.array(z.object({ genre: z.string(), x: z.number(), y: z.number(), trackCount: z.number().int() }))
    .describe('Where each main genre sits: the median position of its tracks; genres with few tracks are left out.'),
}).meta({ id: 'SoundMap' });

/** "Norsona rays from {title}": everything Norsona knows about one track. */
const raysArtistSchema = z.object({
  id: z.string(), name: z.string(),
  imageUrl: z.string().nullable(), artworkUrl: z.string().nullable(),
  musicBrainzId: z.string().nullable(),
  entries: z.array(styleProfileEntrySchema.extend({ albumCount: z.number().int().nonnegative() })),
  listenerTags: z.array(z.string()),
});

export const trackRaysSchema = z.object({
  track: trackSchema,
  credits: z.array(z.object({
    role: z.string().describe('artist and featured (the billed artists, from the artist tag), then composer, producer, lyricist, performer, …'),
    artistId: z.string().nullable().describe('null for a billed name the library has no artist for.'),
    name: z.string(),
    detail: z.string().nullable().describe('An instrument for performers, when known.'),
    imageUrl: z.string().nullable().describe('A stored artist image, when the library has one (no provider lookup).'),
  })).describe('Every stored credit, in role order (performer, composer, conductor, lyricist, producer, …).'),
  tags: z.array(z.string()).describe('The genre tags in the file, as written.'),
  styles: z.array(z.object({
    genre: z.string(),
    styleId: z.number().int().nullable().describe('null: the genre row.'),
    style: z.string().nullable(),
    source: z.enum(['tag', 'audio', 'artist', 'override'])
      .describe('tag: a genre tag in the file; audio: the sound; artist: the artist\'s tags on Last.fm or MusicBrainz; override: set by hand.'),
    strength: z.number().min(0).max(1),
    fromTags: z.array(z.string()).describe('With source tag: the file tags that map here.'),
    disputed: z.boolean().describe('A tagged style the sound contradicts (a near-zero score, and far from the style\'s other tracks): kept, but waiting for an admin to Keep or Remove it.'),
  })).describe('The track\'s genres and styles, genre rows first, strongest first.'),
  sound: z.object({
    energy: z.number().min(0).max(1),
    danceability: z.number().min(0).max(1),
    acousticness: z.number().min(0).max(1),
    instrumentalness: z.number().min(0).max(1),
    brightness: z.number().min(0).max(1).describe('Spectral centroid, scaled 0 (dark) to 1 (bright).'),
    percussiveness: z.number().min(0).max(1),
    bpm: z.number().int().nullable(),
    closestStyles: z.array(z.object({ genre: z.string(), styleId: z.number().int(), style: z.string(), score: z.number() }))
      .describe('The 12 styles the audio model scores highest (raw scores, 0-1; a track can score high on several).'),
    genreMix: z.array(z.object({ genre: z.string(), share: z.number().min(0).max(1) }))
      .describe('Each genre\'s share of the summed scores over all 400 styles, largest first.'),
  }).nullable().describe('null before analysis, or for a track analysed without real audio.'),
  album: z.object({
    id: z.string(), title: z.string(),
    artworkId: z.string().nullable().describe('Cover art of the album, as for AlbumSummary.'),
    entries: z.array(styleProfileEntrySchema),
  }).nullable(),
  artist: raysArtistSchema.nullable().describe('The track\'s own artist.'),
  labels: z.array(z.object({
    id: z.string(),
    name: z.string(),
    otherReleaseCount: z.number().int().positive().describe('The label\'s releases in the library besides this track\'s.'),
    logo: labelLogoSchema.nullable().describe('The label\'s logo, as GET /labels/{id}/about has it: read when the label\'s page first opens, and only while its provider is on the admin\'s Label logo list. Never a release cover; without a logo, show the name\'s initials.'),
    entries: z.array(styleProfileEntrySchema).describe('The label\'s genres and styles, as GET /labels/{id}/styles.'),
  })).describe('"The label" cards: the track\'s labels with another release in the library, in the file\'s order.'),
  otherArtists: z.array(raysArtistSchema.extend({
    role: z.enum(['artist', 'featured', 'remixer']).describe('artist: billed alongside the track\'s own artist.'),
  })).describe('The other billed artists, the featured artists and the remixers, in that order, each once; only artists in the library, at most 10.'),
  soundsCloseTo: z.object({
    styles: z.array(browseStyleRefSchema).describe('Styles whose centroids sit nearest the track\'s sound, its own styles left out, nearest first.'),
    tracks: z.array(trackSchema).describe('The nearest tracks by sound: none from its album or recording, one version of a song, at most two per artist; up to 12.'),
  }).nullable().describe('null for a track without a real audio embedding.'),
  fingerprint: z.object({
    ranks: libraryRanksSchema.describe('Where the track ranks in the library on each axis: the share of analysed tracks below it (0–1).'),
    genre: z.object({
      name: z.string().describe('The track\'s main genre: its strongest genre row.'),
      trackCount: z.number().int().nonnegative().describe('Analysed tracks with this main genre.'),
      ranks: libraryRanksSchema.describe('Their average rank on each axis.'),
    }).nullable(),
  }).nullable().describe('null before analysis, or for a track analysed without real audio.'),
  soundMap: z.object({
    x: z.number(), y: z.number(),
    near: z.array(z.object({ trackId: z.string(), x: z.number(), y: z.number() }))
      .describe('Where the tracks in soundsCloseTo sit, for those on the map.'),
  }).nullable().describe('The track on the library\'s sound map (GET /browse/sound-map); null until the map includes it.'),
  release: z.object({
    label: z.string().nullable().describe('The record label, as the file tags it.'),
    labels: z.array(labelRefSchema).describe('Every record label the file names, in its order. Publisher credits and "no label" are left out.'),
    releaseDate: z.string().nullable().describe('This release\'s date as tagged: "2011-04-12", "2011-04" or "2011".'),
    originalDate: z.string().nullable().describe('When the music first came out, as tagged; differs from releaseDate for a reissue.'),
    media: z.string().nullable().describe('The medium as tagged: "CD", "12\\" Vinyl", "Digital Media".'),
    catalogNumber: z.string().nullable(),
    barcode: z.string().nullable().describe('UPC or EAN, digits only.'),
    releaseStatus: z.string().nullable().describe('MusicBrainz\'s release status, lowercase: official, promotion, bootleg, withdrawn, pseudo-release.'),
    copyright: z.string().nullable().describe('The ℗ / © line.'),
    discSubtitle: z.string().nullable().describe('The subtitle of the track\'s disc ("B-Sides").'),
    isrc: z.string().nullable().describe('The recording\'s ISRC.'),
    links: z.array(z.object({ url: z.string(), type: z.string() }))
      .describe('Every link in the file (artist and label sites too); a client picks the ones about the release or the track.'),
  }).describe('The release as the track\'s file tags it. Fields are null until the file has been read or when the tag is missing.'),
  otherAlbums: z.array(z.object({
    trackId: z.string(),
    albumId: z.string().nullable(),
    albumTitle: z.string(),
    artistName: z.string(),
    year: z.number().int().nullable(),
    artworkId: z.string().nullable(),
  })).describe('Other albums in the library with this recording (by MusicBrainz recording id, else artist and title).'),
}).meta({ id: 'TrackRays' });

export type TrackRays = z.infer<typeof trackRaysSchema>;
export type Waveform = z.infer<typeof waveformSchema>;
export type AndroidAppRelease = z.infer<typeof androidAppReleaseSchema>;
export type AndroidAppState = z.infer<typeof androidAppSchema>;
export type StreamFormat = z.infer<typeof streamFormatSchema>;
export type BrowseStyleRef = z.infer<typeof browseStyleRefSchema>;
export type BrowseGenre = z.infer<typeof browseGenreSchema>;
export type BrowseGenres = z.infer<typeof browseGenresSchema>;
export type BrowseAlbum = z.infer<typeof browseAlbumSchema>;
export type BrowseArtist = z.infer<typeof browseArtistSchema>;
export type BrowseLabel = z.infer<typeof browseLabelSchema>;
export type BrowseDecade = z.infer<typeof browseDecadeSchema>;
export type BrowseCountry = z.infer<typeof browseCountrySchema>;
export type BrowseDescriptorCount = z.infer<typeof browseDescriptorCountSchema>;
export type BrowseGenreDetail = z.infer<typeof browseGenreDetailSchema>;
export type BrowseStyleDetail = z.infer<typeof browseStyleDetailSchema>;
export type BrowseSearchResult = z.infer<typeof browseSearchResultSchema>;
export type BrowseUnsorted = z.infer<typeof browseUnsortedSchema>;
export type SoundMap = z.infer<typeof soundMapSchema>;
export type StyleProfileEntry = z.infer<typeof styleProfileEntrySchema>;
export type AlbumStyleProfile = z.infer<typeof albumStyleProfileSchema>;
export type ArtistStyleProfile = z.infer<typeof artistStyleProfileSchema>;
export type LabelStyleProfile = z.infer<typeof labelStyleProfileSchema>;
export type LabelRef = z.infer<typeof labelRefSchema>;
export type LabelDetail = z.infer<typeof labelDetailSchema>;
export type LabelFilter = z.infer<typeof labelFilterSchema>;
export type LabelRadio = z.infer<typeof labelRadioSchema>;
export type LabelRelease = z.infer<typeof labelReleaseSchema>;
export type LabelArtist = z.infer<typeof labelArtistSchema>;
export type LabelPopularTracks = z.infer<typeof labelPopularTracksSchema>;
export type LabelAbout = z.infer<typeof labelAboutSchema>;
export type ArtistLabels = z.infer<typeof artistLabelsSchema>;

export type ApiError = z.infer<typeof apiErrorSchema>;
export type NorsonaUser = z.infer<typeof userSchema>;
export type Me = z.infer<typeof meSchema>;
export type NorsonaClient = z.infer<typeof clientSchema>;
export type Track = z.infer<typeof trackSchema>;
export type ArtistSummary = z.infer<typeof artistSummarySchema>;
export type AlbumSummary = z.infer<typeof albumSummarySchema>;
export type Genre = z.infer<typeof genreSchema>;
export type ArtistDetail = z.infer<typeof artistDetailSchema>;
export type AlbumRecordingPlaces = z.infer<typeof albumRecordingPlacesSchema>;
export type ProviderImages = z.infer<typeof providerImagesSchema>;
export type AlbumDetail = z.infer<typeof albumDetailSchema>;
export type GenreDetail = z.infer<typeof genreDetailSchema>;
export type PlaylistGenerationSource = z.infer<typeof playlistGenerationSourceSchema>;
export type Playlist = z.infer<typeof playlistSchema>;
export type PlaylistSummary = z.infer<typeof playlistSummarySchema>;
export type PlaybackDescriptor = z.infer<typeof playbackDescriptorSchema>;
export type TrackLyrics = z.infer<typeof lyricsSchema>;
export type PlaybackSession = z.infer<typeof playbackSessionSchema>;
export type UserAvatar = z.infer<typeof userAvatarSchema>;
export type SessionMembers = z.infer<typeof sessionMembersSchema>;
export type SessionMember = z.infer<typeof sessionMemberSchema>;
export type SessionInvite = z.infer<typeof sessionInviteSchema>;
export type SessionInvitePreview = z.infer<typeof sessionInvitePreviewSchema>;
export type OnlineUser = z.infer<typeof onlineUserSchema>;
export type PlaybackSessionPatch = z.infer<typeof playbackSessionPatchSchema>;
export type PlaybackOutput = z.infer<typeof playbackOutputSchema>;
export type PlaybackOutputClaim = z.infer<typeof playbackOutputClaimSchema>;
export type PlaybackOutputReport = z.infer<typeof playbackOutputReportSchema>;
export type PlaybackOutputCredential = z.infer<typeof playbackOutputCredentialSchema>;
export type PlaybackCommand = z.infer<typeof playbackCommandSchema>;
export type PlaybackCommandRequest = z.infer<typeof playbackCommandRequestSchema>;
export type ConnectedDevice = z.infer<typeof connectedDeviceSchema>;
export type PlaybackTransferRequest = z.infer<typeof playbackTransferRequestSchema>;
export type ArtworkLinks = z.infer<typeof artworkLinksSchema>;
export type ArtistImageLookups = z.infer<typeof artistImageLookupSchema>;
export type ArtistImageLookupStatus = ArtistImageLookups['artists'][number]['status'];
export type ListenerPreferences = z.infer<typeof listenerPreferencesSchema>;
export type RecentSearches = z.infer<typeof recentSearchesSchema>;
export type RecentSearch = z.infer<typeof recentSearchSchema>;
export type NextRecommendationRequest = z.input<typeof nextRecommendationSchema>;
