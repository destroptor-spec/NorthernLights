import { getWaveformPeaks, WaveformUnavailableError } from '../services/waveform.service';
import { trackStream } from '../shutdown';
import { checkAndroidApp, getAndroidAppState } from '../services/updateCheck.service';
import { SEARCH_MAX_LIMIT, SEARCH_PAGE_SIZE, parseSearchTypes, type SearchResultType } from '../../shared/librarySearch';
import { Router, type Request, type Response } from 'express';
import { playlistPermissions, type PlaylistPermissions } from '../../shared/playlistPermissions';
import { setTrackLovedAndSync } from '../services/lovedTrack.service';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { parseAudioFile } from '../utils/parseAudioFile';
import { z, type ZodType } from 'zod';
import {
  addTracksToPlaylist,
  createPlaylist,
  deletePlaylist,
  getAlbumById,
  getAlbumCardsByIds,
  getAlbumsPage,
  getArtistCardsByIds,
  getArtistsPage,
  getArtistLibraryRoles,
  getAlbumLoudness,
  getArtistById,
  getDiscoverablePlaylistsWithTracks,
  getGenreById,
  getGenresPage,
  getPlaylistByIdForUser,
  getPlaylistByIdReadable,
  getPlaylistMeta,
  getPlaylistSuggestionPool,
  getPlaylistTracks,
  getPlaylists,
  getPlaylistsForUserWithTracks,
  getPlaylistSummaries,
  getSystemSetting,
  getTrackLoudnessByIds,
  getTracksByAlbum,
  getAlbumReleaseFacts,
  getAlbumLabels,
  getLabelSummary,
  resolveLabelFilter,
  getLabelTrackIds,
  getLabelQueueTrackIds,
  listLabelArtistRows,
  listLabelReleaseRows,
  getTracksByArtist,
  getUncreditedTracksOnOwnedAlbums,
  getMemberCollabs,
  getCollabMembers,
  listCollaborations,
  getAlbumsOwnedByArtistName,
  getTracksByGenre,
  getUserSetting,
  initDB,
  recordPlaybackForUser,
  recordSkipForUser,
  searchLibrary,
  searchLibraryRanked,
  InvalidSearchCursorError,
  setPlaylistShare,
  setTrackLovedForUser,
  setTrackRatingForUser,
  setUserSetting,
  togglePlaylistPin,
  togglePlaylistPrivacy,
  updatePlaylistMeta,
  PlaylistTracksUnavailableError,
} from '../database';
import { isPathAllowed, pathToBuffer, addToSessionHistory } from '../state';
import { getHubCollections } from '../services/recommendation.service';
import { getNextInfinityTrackForUser } from '../services/infinityRequest.service';
import { clearRecentSearches, forgetRecentSearch, getRecentSearches, rememberRecentSearch } from '../services/recentSearches.service';
import { generateCustomHubPlaylist, queueLlmHubRefreshForUser, runLlmHubRegeneration } from '../services/hubRefresh.service';
import { ThinRequestError } from '../services/aiPlaylistSupport';
import {
  computeSmartHubBundle,
  evaluateArtistRadioEligibility,
  generateArtistRadio,
  queueSmartHubRefreshForUser,
} from '../services/smartHub.service';
import { createRateLimiter } from '../middleware/rateLimit';
import { getTrustedClientIp } from '../middleware/clientIp';
import {
  apiV1RequestContext,
  requireApiV1Auth,
  requireApiV1WebSession,
  sendApiV1Error,
} from '../middleware/apiV1Auth';
import {
  appKeyCreateSchema,
  listenerPreferencesSchema,
  recentSearchRequestSchema,
  nextRecommendationSchema,
  pairingExchangeSchema,
  pairingRequestSchema,
  playbackDescriptorRequestSchema,
  playbackReportSchema,
  playbackSessionCreateSchema,
  playbackSessionDeleteSchema,
  playbackSessionPatchSchema,
  playbackOutputClaimSchema,
  playbackCommandRequestSchema,
  playbackTransferRequestSchema,
  sessionSharingSchema,
  sessionInviteCreateSchema,
  sessionInvitePromptSchema,
  artworkLinksRequestSchema,
  artistImageLookupRequestSchema,
  playbackOutputRefreshSchema,
  playbackOutputReportSchema,
  OPAQUE_ID,
} from '../../shared/api/v1';
import { requestArtistImages } from '../services/artistImageEnrichment.service';
import { getAlbumArtworkImages, getAlbumRecordingPlaces, getArtistHeroImages } from '../services/metadata';
import {
  approvePairingRequest,
  cancelPairingRequest,
  createNorsonaAppKey,
  createPairingRequest,
  deleteRevokedNorsonaAppKey,
  exchangePairingRequest,
  getPairingRequestForApproval,
  listNorsonaAppKeys,
  revokeNorsonaAppKey,
  rotateNorsonaAppKey,
} from '../services/norsonaAppAuth.service';
import { getRecentlyPlayedPage } from '../services/recentlyPlayed.service';
import {
  getApiV1TrackById,
  getApiV1TracksByIds,
  getLibraryRevision,
  getCatalogRevision,
  mapAlbumSummaryV1,
  mapArtistSummaryV1,
  mapGenreV1,
  mapPlaylistSummaryV1, mapPlaylistV1,
  mapTrackV1,
  mediaEtagForTrack,
} from '../services/apiV1Dto.service';
import {
  createPlaybackSession,
  deletePlaybackSession,
  getPlaybackSession,
  handoffPlaybackSession,
  listPlaybackSessions,
  patchPlaybackSession,
  PlaybackSessionNotFoundError,
  PlaybackOutputIdentityError,
  reportPlaybackOutput,
  PlaybackSessionRevisionError,
  PlaybackSessionTrackError,
  PlaybackSessionAnchorError,
  PlaybackSessionEntryIdError,
  PlaybackSessionCurrentEntryError,
  PlaybackSessionRequestReusedError,
  PlaybackOutputGrantReplacedError,
  claimPlaybackOutput,
  getCurrentOutputGrant,
  issuePlaybackCommand,
  PlaybackOutputNotActiveError,
  PlaybackOutputUnreachableError,
  PlaybackSessionOwnerOnlyError,
  PlaybackSessionScopeError,
  guestSessionOwner,
} from '../services/playbackSession.service';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import {
  createSessionInvite,
  endListeningTogether,
  joinSessionByInvite,
  listOnlineUsers,
  listSessionInvites,
  listSessionMembers,
  previewSessionInvite,
  promptSessionInvite,
  removeSessionMember,
  revokeSessionInvite,
  SessionInviteNotFoundError,
  SessionNotJoinableError,
  SessionSyncOffError,
  setSessionSharing,
  listNearbyGigs,
  joinNearbyGig,
} from '../services/sessionMembers.service';
import { isPlaybackSyncEnabledFor } from '../services/playbackSync.service';
import {
  BROWSE_PAGE_ENTITIES,
  getAlbumStyleProfile,
  getArtistStyleProfile,
  getLabelStyleProfile,
  getBrowseGenre,
  getBrowseStyle,
  getBrowseUnsorted,
  listBrowseAlbumRows,
  listBrowseArtistRows,
  listBrowseGenres,
  listBrowseTrackIds,
  pickBrowseMix,
  searchBrowseStyles,
  listBrowseLabelRows,
  browseLabelItem,
  type BrowseFilter,
  type BrowseNarrowing,
} from '../services/browse.service';
import { getLabelPopularTracks } from '../services/popularTracks.service';
import { labelRadioGate, labelRadioTitle, labelRadioTrackIds } from '../services/labelRadio.service';
import type { LabelFilter, ResolvedLabelFilter } from '../database/labels';
import { getLabelAbout } from '../services/labelEnrichment.service';
import { getArtistLabels } from '../services/artistLabels.service';
import { isRateLimitError } from '../services/metadata/errors';
import type { BrowseAlbum, BrowseArtist } from '../../shared/api/v1';
import { getTrackRays } from '../services/trackRays.service';
import { getSoundMapView } from '../services/soundMap.service';
import { hlsOutputSampleRate, probeSourceAudio } from '../services/sourceAudio.service';
import { normalizeTargetCodec, planHlsOutput } from '../services/hlsStream.service';
import { publishApiV1Event, replayApiV1Events, subscribeApiV1Events, noteClientListening, listConnectedDevices, isClientListening as isDeviceConnected } from '../services/apiV1Events.service';
import { topUpSessionInfinity } from '../services/sessionInfinity.service';
import { forgetSessionListen, noteSessionReport } from '../services/sessionListens.service';
import { reportedListenStartS, scrobblePlaybackReport } from '../services/scrobbleProviders.service';
import {
  generateEphemeralScopedToken,
  generateOutputCredential,
  generateReceiverCredential,
  verifyScopedToken,
  type OutputGrantClaims,
} from '../services/scopedToken.service';
import { generateNorsonaApiDocument } from '../api/v1/openapi';
import { signedArtworkLinks } from '../middleware/signedArtwork';
import { artworkUrlFor } from '../services/artworkLink.service';
import { artCachePath, DEFAULT_ART_SIZE, isValidArtSize } from '../services/artCache';
import { MOOD_NAMES, VOCALS, type Mood } from '../../shared/descriptors';
import { APP_ROOT } from '../config/appRoot';

const router = Router();
const startedAt = new Date().toISOString();
const packageJson = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as { version?: string };
const SERVER_VERSION = packageJson.version || 'unknown';
const LIST_DEFAULT = 50;
const LIST_MAX = 200;
const MIME_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
  m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', aiff: 'audio/aiff', aif: 'audio/aiff', aifc: 'audio/aiff', wma: 'audio/x-ms-wma',
};
const OPENAPI_DOCUMENT = generateNorsonaApiDocument();

router.use(apiV1RequestContext);

const publicLimiter = createRateLimiter({ keyPrefix: 'api-v1-public', windowMs: 60_000, max: 120 });
const pairingRequestLimiter = createRateLimiter({ keyPrefix: 'api-v1-pairing-request', windowMs: 15 * 60_000, max: 30 });
// A request lives for ten minutes and clients are instructed to poll every
// three seconds (200 polls). Give each pairing request its own full-lifetime
// budget, with a separate high IP ceiling to retain public-endpoint abuse
// protection without unrelated clients consuming one another's quota.
const pairingExchangeIpLimiter = createRateLimiter({ keyPrefix: 'api-v1-pairing-exchange-ip', windowMs: 10 * 60_000, max: 1200 });
const pairingExchangeLimiter = createRateLimiter({
  keyPrefix: 'api-v1-pairing-exchange',
  windowMs: 10 * 60_000,
  max: 240,
  keyGenerator: (req) => typeof req.body?.requestId === 'string' ? `request:${req.body.requestId}` : 'invalid-request',
});
const listenerLimiter = createRateLimiter({ keyPrefix: 'api-v1-listener', windowMs: 60_000, max: 1200 });
// Join links are bearer links within the server: looking them up and joining
// are limited per user (Listen together, 6c).
const sessionInviteLimiter = createRateLimiter({
  keyPrefix: 'api-v1-session-invite',
  windowMs: 60_000,
  max: 30,
  keyGenerator: (req) => `user:${req.apiV1?.userId ?? 'unknown'}`,
});
// Media streaming is registered before the router-wide listener limiter, so it
// needs its own. Range requests make it the highest-frequency endpoint here, and
// its own bucket stops a heavy stream from consuming a client's API quota.
const mediaLimiter = createRateLimiter({ keyPrefix: 'api-v1-media', windowMs: 60_000, max: 1800 });
// Sign-in runs before the listener limiter (that one counts per user, and a
// request has no user until it signs in), so failed sign-ins were never
// counted, and a junk app key cost a database lookup each (#260). This counts
// only 401s, per client IP, and refuses an IP with too many before it tries
// again. 120 a minute is far above a household of stale tabs (an event stream
// with a dead token retries every 15 s: 4 a minute) and caps a flood at two
// lookups a second per address. Requests that sign in are never counted.
const signInFailureLimiter = createRateLimiter({
  keyPrefix: 'api-v1-sign-in-failures',
  windowMs: 60_000,
  max: 120,
  count: 'failures',
  // Explicitly the address: before sign-in there is no user to count by.
  keyGenerator: (req) => `ip:${getTrustedClientIp(req)}`,
  onLimited: (req, res) => {
    sendApiV1Error(req, res, 429, 'TOO_MANY_FAILED_SIGN_INS', 'Too many requests with an invalid or expired credential. Try again later.');
  },
});

function parseBody<T>(schema: ZodType<T>, req: Request, res: Response): T | null {
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    sendApiV1Error(req, res, 400, 'VALIDATION_FAILED', 'The request payload is invalid.', parsed.error.flatten());
    return null;
  }
  return parsed.data;
}

function routeParam(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? value[0] : value;
}

function dataResponse(req: Request, res: Response, data: unknown, status = 200, meta: Record<string, unknown> = {}) {
  return res.status(status).json({ data, meta: { requestId: req.requestId, ...meta } });
}

type EntityCursor = { sort: string; id: string };

function pageCursor(cursor: EntityCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodePageCursor(raw: unknown): EntityCursor | null | false {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || raw.length > 1024) return false;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { sort?: unknown; id?: unknown };
    return typeof parsed.sort === 'string' && typeof parsed.id === 'string' && parsed.id.length > 0
      ? { sort: parsed.sort, id: parsed.id }
      : false;
  } catch {
    return false;
  }
}

function paginationRequest(req: Request) {
  const after = decodePageCursor(req.query.cursor);
  if (after === false) return null;
  const requested = typeof req.query.limit === 'string' ? Number(req.query.limit) : LIST_DEFAULT;
  const limit = Math.min(LIST_MAX, Math.max(1, Number.isFinite(requested) ? Math.trunc(requested) : LIST_DEFAULT));
  return { after, limit };
}

function databasePage<T extends { id: unknown }>(values: T[], limit: number, sortValue: (value: T) => string) {
  const hasMore = values.length > limit;
  const items = hasMore ? values.slice(0, limit) : values;
  const last = items.at(-1);
  return {
    items,
    page: {
      nextCursor: hasMore && last ? pageCursor({ sort: sortValue(last), id: String(last.id) }) : null,
    },
  };
}

function stripServerFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripServerFields);
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (/^(path|decoded_path|password_hash|key_hash)$/i.test(key) || /secret|accessToken|refreshToken/i.test(key)) continue;
    result[key] = stripServerFields(child);
  }
  return result;
}

async function hydrateTrackContainers(value: unknown, userId: string): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((item) => hydrateTrackContainers(item, userId)));
  if (!value || typeof value !== 'object') return value;
  const input = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(input)) {
    if (/^(path|decoded_path|password_hash|key_hash)$/i.test(key) || /secret|accessToken|refreshToken/i.test(key)) continue;
    if (key === 'tracks' && Array.isArray(child)) {
      result.tracks = await getApiV1TracksByIds(userId, child.map((track: any) => String(track?.id || '')).filter(Boolean));
    } else if (key === 'track' && child && typeof child === 'object' && (child as any).id) {
      result.track = await getApiV1TrackById(userId, String((child as any).id));
    } else {
      result[key] = await hydrateTrackContainers(child, userId);
    }
  }
  return result;
}

function webVerificationUri(req: Request, userCode: string) {
  return `${req.protocol}://${req.get('host')}/pair?code=${encodeURIComponent(userCode)}`;
}

// Public server discovery and pairing bootstrap.
router.get('/openapi.json', publicLimiter, (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(OPENAPI_DOCUMENT);
});

router.get('/meta', publicLimiter, async (req, res) => {
  dataResponse(req, res, {
    name: 'Norsona',
    serverVersion: SERVER_VERSION,
    apiVersion: '1.0',
    openApiUrl: '/api/v1/openapi.json',
    startedAt,
    libraryRevision: await getLibraryRevision(),
    authentication: ['norsonaAppKey', 'norsonaWebSession'],
    capabilities: {
      library: true,
      search: true,
      hub: true,
      playlists: true,
      playbackSessions: true,
      eventStream: true,
      offlineDownloads: false,
      desktopCast: false,
    },
  });
});

// The Android app to install or update to (services/updateCheck.service.ts).
// Public, as the page that offers it is opened on a phone before signing in;
// all of it is on GitHub.
router.get('/android-app', publicLimiter, async (req, res) => {
  dataResponse(req, res, await getAndroidAppState());
});

router.post('/pairing/requests', pairingRequestLimiter, async (req, res) => {
  const input = parseBody(pairingRequestSchema, req, res);
  if (!input) return;
  try {
    const request = await createPairingRequest(input);
    dataResponse(req, res, { ...request, verificationUri: webVerificationUri(req, request.userCode) }, 201);
  } catch (error) {
    console.error('[API v1] pairing request error:', error);
    sendApiV1Error(req, res, 500, 'PAIRING_REQUEST_FAILED', 'Could not start device pairing.');
  }
});

router.post('/pairing/exchange', pairingExchangeIpLimiter, pairingExchangeLimiter, async (req, res) => {
  const input = parseBody(pairingExchangeSchema, req, res);
  if (!input) return;
  try {
    const result = await exchangePairingRequest(input);
    if (result.status === 'pending') return dataResponse(req, res, { status: 'pending' }, 202);
    if (result.status === 'expired') return sendApiV1Error(req, res, 410, 'PAIRING_EXPIRED', 'The pairing request has expired.');
    if (result.status === 'cancelled') return sendApiV1Error(req, res, 410, 'PAIRING_CANCELLED', 'The pairing request was cancelled.');
    if (result.status === 'invalid') return sendApiV1Error(req, res, 401, 'PAIRING_INVALID', 'The pairing request is invalid.');
    if (result.status === 'ok') {
      return dataResponse(req, res, { status: 'authorized', key: result.key, client: result.record });
    }
    return sendApiV1Error(req, res, 409, 'PAIRING_NOT_READY', 'The pairing request is not ready to exchange.');
  } catch (error) {
    console.error('[API v1] pairing exchange error:', error);
    sendApiV1Error(req, res, 500, 'PAIRING_EXCHANGE_FAILED', 'Could not complete device pairing.');
  }
});

async function authenticateMediaRequest(req: Request, res: Response): Promise<boolean> {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  const payload = token ? await verifyScopedToken(token, 'media') : null;
  if (!payload) {
    sendApiV1Error(req, res, 401, 'INVALID_MEDIA_TOKEN', 'The media token is invalid or expired.');
    return false;
  }
  req.user = payload;
  return true;
}

// URL-safe direct stream, addressed by track ID rather than a server path.
router.get('/media/tracks/:id', mediaLimiter, async (req, res) => {
  if (!(await authenticateMediaRequest(req, res))) return;
  try {
    const db = await initDB();
    const result = await db.query('SELECT id, path, file_mtime, file_size, format FROM tracks WHERE id = $1', [req.params.id]);
    const row = result.rows[0];
    if (!row) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
    const file = pathToBuffer(row.path);
    if (!fs.existsSync(file) || !(await isPathAllowed(file))) {
      return sendApiV1Error(req, res, 404, 'MEDIA_NOT_FOUND', 'The track media is unavailable.');
    }
    const stat = fs.statSync(file);
    const etag = mediaEtagForTrack({ ...row, file_mtime: stat.mtimeMs, file_size: stat.size });
    if (etag) res.setHeader('ETag', etag);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    const ext = path.extname(file.toString('utf8')).slice(1).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const range = req.headers.range;
    if (!range && etag && req.headers['if-none-match'] === etag) return res.status(304).end();
    if (!range) {
      res.status(200).setHeader('Content-Length', stat.size);
      res.setHeader('Content-Type', mime);
      fs.createReadStream(file).pipe(res);
      return;
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) return res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
    const suffixLength = !match[1] && match[2] ? Number(match[2]) : null;
    const start = suffixLength === null ? Number(match[1]) : Math.max(0, stat.size - suffixLength);
    const end = suffixLength === null && match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= stat.size) {
      return res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', end - start + 1);
    res.setHeader('Content-Type', mime);
    fs.createReadStream(file, { start, end }).pipe(res);
  } catch (error) {
    console.error('[API v1] media stream error:', error);
    if (!res.headersSent) sendApiV1Error(req, res, 500, 'MEDIA_FAILED', 'The media stream could not be opened.');
  }
});

// A signed artwork link opens its one image with no credential (6a-4).
router.use('/artwork', signedArtworkLinks(serveArtwork));

router.use(signInFailureLimiter, requireApiV1Auth, listenerLimiter);

// Playback sessions exist for "Sync playback across devices". When that is
// off for the account (the admin's choice, or the user's where delegated),
// every client gets the same answer: the web app, the PWA and other API v1
// clients alike.
router.post('/android-app/check', async (req, res) => {
  dataResponse(req, res, await checkAndroidApp());
});

router.use('/playback-sessions', async (req, res, next) => {
  try {
    if (await isPlaybackSyncEnabledFor(req.apiV1!.userId)) return next();
    // A guest in someone's session goes by the owner's setting, not its own
    // (Listen together); with sync off server-wide it is off for everyone.
    const sessionId = req.path.split('/')[1] || '';
    if (UUID_PATTERN.test(sessionId)) {
      const ownerId = await guestSessionOwner(req.apiV1!.userId, sessionId);
      if (ownerId && await isPlaybackSyncEnabledFor(ownerId)) return next();
    }
    sendApiV1Error(req, res, 403, 'PLAYBACK_SYNC_DISABLED', 'Playback sync across devices is turned off for this account.');
  } catch (error) {
    next(error);
  }
});

// Signed links for artwork a client holds unsigned (a queue saved before
// links were signed): Cast puts them where every sender sees them (6a-4).
// Nothing new is opened: the caller can open any artwork with its own token.
router.post('/artwork/links', (req, res) => {
  const input = parseBody(artworkLinksRequestSchema, req, res);
  if (!input) return;
  const links: Record<string, string> = {};
  for (const id of new Set(input.ids)) links[id] = artworkUrlFor(id);
  dataResponse(req, res, { links });
});

// Artists the client shows without a picture: their pictures, or a place in
// the background lookup (a few seconds per artist; ask again for the queued).
router.post('/artists/image-lookups', async (req, res) => {
  const input = parseBody(artistImageLookupRequestSchema, req, res);
  if (!input) return;
  try {
    dataResponse(req, res, { artists: await requestArtistImages(input.names) });
  } catch (err) {
    console.error('[API v1] artist image lookups failed:', err);
    sendApiV1Error(req, res, 500, 'ARTIST_IMAGE_LOOKUP_FAILED', 'Could not look up artist pictures.');
  }
});

router.get('/artwork/:hash', (req, res) => {
  const hash = routeParam(req, 'hash');
  if (!/^[0-9a-f]{1,64}$/.test(hash)) return sendApiV1Error(req, res, 400, 'INVALID_ARTWORK_ID', 'The artwork ID is invalid.');
  serveArtwork(req, res, hash);
});

function serveArtwork(req: Request, res: Response, hash: string) {
  const requestedSize = typeof req.query.size === 'string' ? Number(req.query.size) : DEFAULT_ART_SIZE;
  const size = isValidArtSize(requestedSize) ? requestedSize : DEFAULT_ART_SIZE;
  const file = artCachePath(hash, size);
  try {
    const stat = fs.statSync(file);
    if (stat.size <= 0) throw new Error('empty artwork');
    res.setHeader('Content-Type', 'image/avif');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    fs.createReadStream(file).pipe(res);
  } catch {
    sendApiV1Error(req, res, 404, 'ARTWORK_NOT_FOUND', 'Artwork not found.');
  }
}

router.get('/me', (req, res) => dataResponse(req, res, {
  user: { id: req.apiV1!.userId, username: req.apiV1!.username, role: req.apiV1!.role },
  client: { id: req.apiV1!.clientId, name: req.apiV1!.clientName, authKind: req.apiV1!.authKind, scope: 'listener' },
}));

// App-key lifecycle is intentionally restricted to a normal web session.
router.get('/app-keys', requireApiV1WebSession, async (req, res) => {
  dataResponse(req, res, await listNorsonaAppKeys(req.apiV1!.userId));
});

router.post('/app-keys', requireApiV1WebSession, async (req, res) => {
  const input = parseBody(appKeyCreateSchema, req, res);
  if (!input) return;
  const created = await createNorsonaAppKey(req.apiV1!.userId, input.name, input.platform);
  dataResponse(req, res, { key: created.key, client: created.record }, 201);
});

router.post('/app-keys/:id/rotate', requireApiV1WebSession, async (req, res) => {
  const rotated = await rotateNorsonaAppKey(req.apiV1!.userId, routeParam(req, 'id'));
  if (!rotated) return sendApiV1Error(req, res, 404, 'APP_KEY_NOT_FOUND', 'Active app key not found.');
  dataResponse(req, res, { key: rotated.key, clientId: rotated.clientId });
});

router.delete('/app-keys/:id', requireApiV1WebSession, async (req, res) => {
  const keys = await listNorsonaAppKeys(req.apiV1!.userId);
  const record = keys.find((key) => key.id === routeParam(req, 'id'));
  if (!record) return sendApiV1Error(req, res, 404, 'APP_KEY_NOT_FOUND', 'App key not found.');
  const changed = record.revokedAt
    ? await deleteRevokedNorsonaAppKey(req.apiV1!.userId, routeParam(req, 'id'))
    : await revokeNorsonaAppKey(req.apiV1!.userId, routeParam(req, 'id'));
  if (!changed) return sendApiV1Error(req, res, 404, 'APP_KEY_NOT_FOUND', 'App key not found.');
  dataResponse(req, res, { status: record.revokedAt ? 'deleted' : 'revoked' });
});

router.get('/pairing/requests/:code', requireApiV1WebSession, async (req, res) => {
  const request = await getPairingRequestForApproval(routeParam(req, 'code'));
  if (!request) return sendApiV1Error(req, res, 404, 'PAIRING_NOT_FOUND', 'Pairing request not found.');
  dataResponse(req, res, request);
});

router.post('/pairing/requests/:code/approve', requireApiV1WebSession, async (req, res) => {
  const approved = await approvePairingRequest(req.apiV1!.userId, routeParam(req, 'code'));
  if (!approved) return sendApiV1Error(req, res, 409, 'PAIRING_NOT_PENDING', 'The pairing request is expired or no longer pending.');
  dataResponse(req, res, { status: 'approved' });
});

router.delete('/pairing/requests/:code', requireApiV1WebSession, async (req, res) => {
  const cancelled = await cancelPairingRequest(req.apiV1!.userId, routeParam(req, 'code'));
  if (!cancelled) return sendApiV1Error(req, res, 404, 'PAIRING_NOT_FOUND', 'Approved pairing request not found.');
  dataResponse(req, res, { status: 'cancelled' });
});

router.post('/auth/scoped-token', async (req, res) => {
  // No 'receiver': a receiver credential is bound to a session's output grant
  // and comes only from claiming the output for a receiver.
  const schema = z.object({ scope: z.enum(['media', 'sse']), expiresIn: z.enum(['5m', '15m', '1h', '12h']).default('15m') }).strict();
  const input = parseBody(schema, req, res);
  if (!input) return;
  const token = await generateEphemeralScopedToken(input.scope, {
    userId: req.apiV1!.userId,
    username: req.apiV1!.username,
    role: req.apiV1!.role,
  }, input.expiresIn);
  const seconds = input.expiresIn === '5m' ? 300
    : input.expiresIn === '1h' ? 3600
    : input.expiresIn === '12h' ? 43200
    : 900;
  dataResponse(req, res, { token, scope: input.scope, expiresAt: new Date(Date.now() + seconds * 1000).toISOString() });
});

// Recently played, newest first: each track once, at its last play on any device.
router.get('/me/recently-played', async (req, res) => {
  const pagination = paginationRequest(req);
  if (!pagination) return sendApiV1Error(req, res, 400, 'INVALID_CURSOR', 'The pagination cursor is invalid.');
  const userId = req.apiV1!.userId;
  const after = pagination.after ? { playedAt: pagination.after.sort, trackId: pagination.after.id } : null;
  let rows: Array<{ trackId: string; playedKey: string }>;
  try {
    rows = await getRecentlyPlayedPage(userId, { limit: pagination.limit + 1, after });
  } catch {
    // A cursor whose timestamp Postgres can't read.
    return sendApiV1Error(req, res, 400, 'INVALID_CURSOR', 'The pagination cursor is invalid.');
  }
  const page = databasePage(rows.map((row) => ({ ...row, id: row.trackId })), pagination.limit, (row) => row.playedKey);
  const tracks = await getApiV1TracksByIds(userId, page.items.map((row) => row.trackId));
  res.json({ data: tracks, page: page.page, meta: { requestId: req.requestId } });
});

// "Your last searches": the results the user chose from searches, newest
// first, at most 30, the same on every device (services/recentSearches.service.ts).
// Each answer is the list as it now stands, every result as it is now.
router.get('/me/recent-searches', async (req, res) => {
  dataResponse(req, res, { searches: await getRecentSearches(req.apiV1!.userId) });
});

router.post('/me/recent-searches', async (req, res) => {
  const input = parseBody(recentSearchRequestSchema, req, res);
  if (!input) return;
  dataResponse(req, res, { searches: await rememberRecentSearch(req.apiV1!.userId, input) });
});

// ?type=&id= forgets that one result; with neither, all of them.
router.delete('/me/recent-searches', async (req, res) => {
  const userId = req.apiV1!.userId;
  if (req.query.type === undefined && req.query.id === undefined) {
    return dataResponse(req, res, { searches: await clearRecentSearches(userId) });
  }
  const parsed = recentSearchRequestSchema.safeParse({ type: req.query.type, id: req.query.id });
  if (!parsed.success) {
    return sendApiV1Error(req, res, 400, 'VALIDATION_FAILED', 'Give both type and id of one result, or neither.', parsed.error.flatten());
  }
  dataResponse(req, res, { searches: await forgetRecentSearch(userId, parsed.data) });
});

router.get('/catalog/revision', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  dataResponse(req, res, { revision: await getCatalogRevision() });
});

router.get('/artists', async (req, res) => {
  const pagination = paginationRequest(req);
  if (!pagination) return sendApiV1Error(req, res, 400, 'INVALID_CURSOR', 'The pagination cursor is invalid.');
  const [rows, libraryRoles] = await Promise.all([
    getArtistsPage({ limit: pagination.limit + 1, after: pagination.after }),
    getArtistLibraryRoles(),
  ]);
  const page = databasePage(rows, pagination.limit, (row: any) => String(row.name || ''));
  const data = page.items.map((row: any) => ({
    ...mapArtistSummaryV1(row),
    inLibrary: libraryRoles.inLibrary.has(String(row.id)),
    creditRoles: libraryRoles.roles.get(String(row.id)) ?? [],
  }));
  res.json({ data, page: page.page, meta: { requestId: req.requestId } });
});

// Collaborations and their members, for menus that list a track's artists
// ("Macklemore & Ryan Lewis", then Macklemore and Ryan Lewis).
router.get('/artists/collaborations', async (req, res) => {
  try {
    dataResponse(req, res, { collaborations: await listCollaborations(await initDB()) });
  } catch (err) {
    console.error('[API v1] collaborations failed:', err);
    sendApiV1Error(req, res, 500, 'COLLABORATIONS_FAILED', 'Could not list collaborations.');
  }
});

router.get('/artists/:id', async (req, res) => {
  const artist = await getArtistById(req.params.id);
  if (!artist) return sendApiV1Error(req, res, 404, 'ARTIST_NOT_FOUND', 'Artist not found.');
  const userId = req.apiV1!.userId;
  // Same shape as the legacy artist page: DJ mixes and compilations the
  // artist owns as album artist without a performer credit are appended after
  // the credited tracks; the Various Artists pseudo-artist owns hundreds of
  // comps, so it gets album rows instead of their tracks.
  const isVaPseudo = Boolean(artist.is_va_pseudo);
  const db = await initDB();
  const artistId = String(artist.id);
  const [creditedTracks, ownedAlbumTracks, ownedAlbumRows, collaborations, collabMembers] = await Promise.all([
    getTracksByArtist(artistId, userId),
    isVaPseudo ? Promise.resolve([]) : getUncreditedTracksOnOwnedAlbums(artistId, artist.name, userId),
    isVaPseudo ? getAlbumsOwnedByArtistName(artist.name) : Promise.resolve([]),
    getMemberCollabs(db, artistId),
    getCollabMembers(db, artistId),
  ]);
  // A collaboration's releases are its members' own too ("Macklemore &
  // Ryan Lewis" on Macklemore's page): its tracks come after the artist's,
  // and `collaborations` says which artist ids they belong to.
  const collabTracks = (await Promise.all(collaborations.flatMap(collab => [
    getTracksByArtist(collab.id, userId),
    getUncreditedTracksOnOwnedAlbums(collab.id, collab.name, userId),
  ]))).flat();
  const trackIds = [...new Set([...creditedTracks, ...ownedAlbumTracks, ...collabTracks].map((track: any) => String(track.id)))];
  const tracks = await getApiV1TracksByIds(userId, trackIds);
  dataResponse(req, res, {
    artist: mapArtistSummaryV1(artist),
    details: stripServerFields({
      bio: artist.bio || null,
      disambiguation: artist.disambiguation || null,
      musicBrainzId: artist.mbid || null,
      links: artist.links || null,
      lifeSpanEnd: artist.lifespan_end || null,
    }),
    tracks,
    ownedAlbums: ownedAlbumRows.map(mapAlbumSummaryV1),
    // The collaborations it is in, with their members; for a collaboration, its members.
    collaborations,
    collaborationMembers: collabMembers,
  });
});

router.get('/albums', async (req, res) => {
  const pagination = paginationRequest(req);
  if (!pagination) return sendApiV1Error(req, res, 400, 'INVALID_CURSOR', 'The pagination cursor is invalid.');
  const rows = await getAlbumsPage({ limit: pagination.limit + 1, after: pagination.after });
  const page = databasePage(rows, pagination.limit, (row: any) => String(row.title || ''));
  res.json({ data: page.items.map(mapAlbumSummaryV1), page: page.page, meta: { requestId: req.requestId } });
});

router.get('/albums/:id', async (req, res) => {
  const album = await getAlbumById(req.params.id);
  if (!album) return sendApiV1Error(req, res, 404, 'ALBUM_NOT_FOUND', 'Album not found.');
  const [rawTracks, facts, labels] = await Promise.all([
    getTracksByAlbum(req.params.id, req.apiV1!.userId),
    getAlbumReleaseFacts(req.params.id),
    getAlbumLabels(req.params.id),
  ]);
  const release = { ...facts, labels };
  const tracks = await getApiV1TracksByIds(req.apiV1!.userId, rawTracks.map((track: any) => String(track.id)));
  dataResponse(req, res, {
    album: mapAlbumSummaryV1(album),
    details: stripServerFields({
      description: album.description || null,
      tags: album.tags || null,
      musicBrainzId: album.mbid || album.mb_release_group_id || null,
      editionLabel: album.edition_label || null,
      release,
    }),
    tracks,
  });
});

// Where the album was recorded. Its own request, after the album page has
// loaded: the first one per album asks MusicBrainz (about a second).
router.get('/albums/:id/recording-places', async (req, res) => {
  const album = await getAlbumById(req.params.id);
  if (!album) return sendApiV1Error(req, res, 404, 'ALBUM_NOT_FOUND', 'Album not found.');
  dataResponse(req, res, { places: await getAlbumRecordingPlaces(req.params.id) });
});

// Pictures for the About cards' carousels. Their own requests after the page
// has loaded: the first per artist or album asks the providers.
router.get('/artists/:id/hero-images', async (req, res) => {
  const images = await getArtistHeroImages(req.params.id);
  if (!images) return sendApiV1Error(req, res, 404, 'ARTIST_NOT_FOUND', 'Artist not found.');
  dataResponse(req, res, { images });
});

router.get('/albums/:id/artwork-images', async (req, res) => {
  const images = await getAlbumArtworkImages(req.params.id);
  if (!images) return sendApiV1Error(req, res, 404, 'ALBUM_NOT_FOUND', 'Album not found.');
  dataResponse(req, res, { images });
});

router.get('/genres', async (req, res) => {
  const pagination = paginationRequest(req);
  if (!pagination) return sendApiV1Error(req, res, 400, 'INVALID_CURSOR', 'The pagination cursor is invalid.');
  const rows = await getGenresPage({ limit: pagination.limit + 1, after: pagination.after });
  const page = databasePage(rows, pagination.limit, (row: any) => String(row.name || ''));
  res.json({ data: page.items.map(mapGenreV1), page: page.page, meta: { requestId: req.requestId } });
});

router.get('/genres/:id', async (req, res) => {
  const genre = await getGenreById(req.params.id);
  if (!genre) return sendApiV1Error(req, res, 404, 'GENRE_NOT_FOUND', 'Genre not found.');
  const rawTracks = await getTracksByGenre(req.params.id, genre.name, req.apiV1!.userId);
  const tracks = await getApiV1TracksByIds(req.apiV1!.userId, rawTracks.map((track: any) => String(track.id)));
  dataResponse(req, res, { genre: mapGenreV1(genre), tracks });
});

// ── Browse: Genre → Style → music (genre redesign, phase 2) ──────────────
// Offset cursors: rankings change with every fusion run, so a keyset over
// (strength, id) would not be stable either.

const offsetCursor = (offset: number) => Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
function readOffsetCursor(value: unknown): number | null {
  if (value === undefined) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    return Number.isInteger(parsed?.o) && parsed.o >= 0 ? parsed.o : null;
  } catch {
    return null;
  }
}

const browseFilterQuery = z.object({
  genre: z.string().min(1).max(100).optional(),
  style: z.coerce.number().int().positive().optional(),
  noStyle: z.enum(['true', 'false']).optional(),
  decade: z.coerce.number().int().min(1000).max(2990).optional(),
  country: z.string().regex(/^[A-Za-z]{2}$/).transform(c => c.toUpperCase()).optional(),
  vocals: z.enum(VOCALS).optional(),
  mood: z.enum(MOOD_NAMES as [Mood, ...Mood[]]).optional(),
  unsorted: z.enum(['true', 'false']).optional(),
  tag: z.string().min(1).max(200).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/** The filter of a browse list request, or null after answering 400. */
function browseFilter(req: Request, res: Response, { tracks }: { tracks: boolean }): { filter: BrowseFilter; offset: number; limit: number } | null {
  const parsed = browseFilterQuery.safeParse(req.query);
  const offset = parsed.success ? readOffsetCursor(parsed.data.cursor) : null;
  if (!parsed.success || offset === null) {
    sendApiV1Error(req, res, 400, 'INVALID_BROWSE_FILTER', 'The browse filter or cursor is invalid.');
    return null;
  }
  const q = parsed.data;
  const filter: BrowseFilter = {
    genre: q.genre, styleId: q.style, noStyle: q.noStyle === 'true', decade: q.decade, country: q.country, vocals: q.vocals, mood: q.mood,
    unsorted: q.unsorted === 'true', tag: q.tag,
  };
  const scoped = filter.styleId !== undefined || filter.genre !== undefined || (tracks && filter.unsorted);
  if (!scoped) {
    sendApiV1Error(req, res, 400, 'INVALID_BROWSE_FILTER', tracks ? 'Name a genre, a style or unsorted.' : 'Name a genre or a style.');
    return null;
  }
  return { filter, offset, limit: q.limit ?? (tracks ? LIST_DEFAULT : BROWSE_PAGE_ENTITIES) };
}

async function browseAlbums(filter: BrowseFilter, offset = 0, limit = BROWSE_PAGE_ENTITIES) {
  const { rows, hasMore } = await listBrowseAlbumRows(await initDB(), filter, offset, limit);
  const cards = new Map((await getAlbumCardsByIds(rows.map(r => r.albumId))).map((card: any) => [String(card.id), card]));
  const items: BrowseAlbum[] = rows.filter(r => cards.has(r.albumId))
    .map(r => ({ album: mapAlbumSummaryV1(cards.get(r.albumId)), share: Math.min(1, r.share), trackCount: r.tracks }));
  return { items, hasMore };
}

async function browseArtists(filter: BrowseFilter, offset = 0, limit = BROWSE_PAGE_ENTITIES) {
  const { rows, hasMore } = await listBrowseArtistRows(await initDB(), filter, offset, limit);
  const cards = new Map((await getArtistCardsByIds(rows.map(r => r.artistId))).map((card: any) => [String(card.id), card]));
  const items: BrowseArtist[] = rows.filter(r => cards.has(r.artistId))
    .map(r => ({ artist: mapArtistSummaryV1(cards.get(r.artistId)), share: Math.min(1, r.share), albumCount: r.albums }));
  return { items, hasMore };
}

const browseLoaders = {
  albums: async (filter: BrowseFilter) => (await browseAlbums(filter)).items,
  artists: async (filter: BrowseFilter) => (await browseArtists(filter)).items,
};

router.get('/browse/genres', async (req, res) => {
  dataResponse(req, res, await listBrowseGenres(await initDB(), { includeHidden: req.query.hidden === 'true' }));
});

/** The decade, country, vocals and mood a genre or style page is narrowed to, or null after answering 400. */
function browseNarrowing(req: Request, res: Response): BrowseNarrowing | null {
  const parsed = browseFilterQuery.pick({ decade: true, country: true, vocals: true, mood: true }).safeParse(req.query);
  if (!parsed.success) {
    sendApiV1Error(req, res, 400, 'INVALID_BROWSE_FILTER', 'The browse filter is invalid.');
    return null;
  }
  const { decade, country, vocals, mood } = parsed.data;
  return { decade, country, vocals, mood };
}

router.get('/browse/genres/:genre', async (req, res) => {
  const narrowing = browseNarrowing(req, res);
  if (!narrowing) return;
  const detail = await getBrowseGenre(await initDB(), routeParam(req, 'genre'), browseLoaders, narrowing);
  if (!detail) return sendApiV1Error(req, res, 404, 'GENRE_NOT_FOUND', 'Genre not found.');
  dataResponse(req, res, detail);
});

router.get('/browse/styles/:id', async (req, res) => {
  const narrowing = browseNarrowing(req, res);
  if (!narrowing) return;
  const id = Number(routeParam(req, 'id'));
  const detail = Number.isInteger(id) && id > 0 ? await getBrowseStyle(await initDB(), id, browseLoaders, narrowing) : null;
  if (!detail) return sendApiV1Error(req, res, 404, 'STYLE_NOT_FOUND', 'Style not found.');
  dataResponse(req, res, detail);
});

router.get('/browse/tracks', async (req, res) => {
  const request = browseFilter(req, res, { tracks: true });
  if (!request) return;
  const { ids, hasMore } = await listBrowseTrackIds(await initDB(), request.filter, request.offset, request.limit);
  const byId = new Map((await getApiV1TracksByIds(req.apiV1!.userId, ids)).map(track => [track.id, track]));
  res.json({
    data: ids.map(id => byId.get(id)).filter(Boolean),
    page: { nextCursor: hasMore ? offsetCursor(request.offset + request.limit) : null },
    meta: { requestId: req.requestId },
  });
});

// What Shuffle plays: a random handful (15-30, or all of a small one) of the
// strongest members, spread over artists. Infinity mode, when on, continues.
router.get('/browse/mix', async (req, res) => {
  const request = browseFilter(req, res, { tracks: true });
  if (!request) return;
  const ids = await pickBrowseMix(await initDB(), request.filter);
  const byId = new Map((await getApiV1TracksByIds(req.apiV1!.userId, ids)).map(track => [track.id, track]));
  dataResponse(req, res, ids.map(id => byId.get(id)).filter(Boolean));
});

router.get('/browse/albums', async (req, res) => {
  const request = browseFilter(req, res, { tracks: false });
  if (!request) return;
  const { items, hasMore } = await browseAlbums(request.filter, request.offset, request.limit);
  res.json({ data: items, page: { nextCursor: hasMore ? offsetCursor(request.offset + request.limit) : null }, meta: { requestId: req.requestId } });
});

router.get('/browse/artists', async (req, res) => {
  const request = browseFilter(req, res, { tracks: false });
  if (!request) return;
  const { items, hasMore } = await browseArtists(request.filter, request.offset, request.limit);
  res.json({ data: items, page: { nextCursor: hasMore ? offsetCursor(request.offset + request.limit) : null }, meta: { requestId: req.requestId } });
});

router.get('/browse/labels', async (req, res) => {
  const request = browseFilter(req, res, { tracks: false });
  if (!request) return;
  const { rows, hasMore } = await listBrowseLabelRows(await initDB(), request.filter, request.offset, request.limit);
  res.json({
    data: rows.map(browseLabelItem),
    page: { nextCursor: hasMore ? offsetCursor(request.offset + request.limit) : null },
    meta: { requestId: req.requestId },
  });
});

router.get('/browse/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!q || q.length > 100) return sendApiV1Error(req, res, 400, 'INVALID_SEARCH', 'Search needs 1 to 100 characters.');
  dataResponse(req, res, await searchBrowseStyles(await initDB(), q));
});

// The night sky behind a Rays page: a stable sample of the sound map and the
// genres' places on it. Starts the map the first time (status 'building').
router.get('/browse/sound-map', async (req, res) => {
  dataResponse(req, res, await getSoundMapView());
});

router.get('/browse/unsorted', async (req, res) => {
  dataResponse(req, res, await getBrowseUnsorted(await initDB()));
});

router.get('/albums/:id/styles', async (req, res) => {
  const album = await getAlbumById(routeParam(req, 'id')).catch(() => null);
  if (!album) return sendApiV1Error(req, res, 404, 'ALBUM_NOT_FOUND', 'Album not found.');
  dataResponse(req, res, await getAlbumStyleProfile(await initDB(), String(album.id)));
});

router.get('/artists/:id/labels', async (req, res) => {
  const artist = await getArtistById(routeParam(req, 'id')).catch(() => null);
  if (!artist) return sendApiV1Error(req, res, 404, 'ARTIST_NOT_FOUND', 'Artist not found.');
  const labels = await getArtistLabels(String(artist.id));
  if (!labels) return sendApiV1Error(req, res, 404, 'ARTIST_NOT_FOUND', 'Artist not found.');
  dataResponse(req, res, labels);
});

router.get('/artists/:id/styles', async (req, res) => {
  const artist = await getArtistById(routeParam(req, 'id')).catch(() => null);
  if (!artist) return sendApiV1Error(req, res, 404, 'ARTIST_NOT_FOUND', 'Artist not found.');
  dataResponse(req, res, await getArtistStyleProfile(await initDB(), String(artist.id)));
});

// ── Record labels (docs/record-labels.md): from the files alone ──────────

const LABEL_QUEUE_MAX = 500;
const labelPageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(LIST_MAX).optional(),
});

/** The label named in the path, or a 404 sent. With a filter, its counts are the filtered part's. */
async function labelOr404(req: Request, res: Response, filter?: LabelFilter | null) {
  const label = await getLabelSummary(routeParam(req, 'id'), filter);
  if (!label) sendApiV1Error(req, res, 404, 'LABEL_NOT_FOUND', 'Label not found.');
  return label;
}

const labelFilterQuery = z.object({
  genre: z.string().trim().min(1).max(200).optional(),
  style: z.coerce.number().int().positive().optional(),
});

/**
 * The genre or style a label request is narrowed to (?genre= or ?style=, as
 * Genre Browse links): { filter: null } without one, undefined after a 400
 * for one that doesn't exist. A style wins over a genre.
 */
async function labelFilter(req: Request, res: Response): Promise<{ filter: LabelFilter | null; resolved: ResolvedLabelFilter | null } | undefined> {
  const parsed = labelFilterQuery.safeParse(req.query);
  const asked: LabelFilter | null = !parsed.success ? null
    : parsed.data.style !== undefined ? { styleId: parsed.data.style }
    : parsed.data.genre !== undefined ? { genre: parsed.data.genre } : null;
  const given = req.query.genre !== undefined || req.query.style !== undefined;
  if (!given) return { filter: null, resolved: null };
  const resolved = asked ? await resolveLabelFilter(asked) : null;
  if (!asked || !resolved) {
    sendApiV1Error(req, res, 400, 'INVALID_LABEL_FILTER', 'The genre or style filter is invalid.');
    return undefined;
  }
  return { filter: asked, resolved };
}

/** Offset paging, as Browse: null after a 400 has been sent. */
function labelPage(req: Request, res: Response, defaultLimit: number) {
  const parsed = labelPageQuery.safeParse(req.query);
  const offset = parsed.success ? readOffsetCursor(parsed.data.cursor) : null;
  if (!parsed.success || offset === null) {
    sendApiV1Error(req, res, 400, 'INVALID_CURSOR', 'The pagination cursor or limit is invalid.');
    return null;
  }
  return { offset, limit: parsed.data.limit ?? defaultLimit };
}

router.get('/labels/:id', async (req, res) => {
  const narrowed = await labelFilter(req, res);
  if (!narrowed) return;
  const label = await labelOr404(req, res, narrowed.filter);
  if (!label) return;
  const radio = await labelRadioGate(label.id, narrowed.filter);
  dataResponse(req, res, {
    label: { id: label.id, name: label.name },
    trackCount: label.tracks,
    releaseCount: label.releases,
    artistCount: label.artists,
    artworkId: label.artworkId,
    filter: narrowed.resolved,
    radioAvailable: radio.available,
  });
});

// Label Radio: the label's sound and styles, offered when radioAvailable.
router.post('/labels/:id/radio', async (req, res) => {
  const narrowed = await labelFilter(req, res);
  if (!narrowed) return;
  const label = await labelOr404(req, res);
  if (!label) return;
  if (!(await labelRadioGate(label.id, narrowed.filter)).available) {
    return sendApiV1Error(req, res, 409, 'LABEL_RADIO_UNAVAILABLE', 'This label has no radio: too few analysed tracks, or too many different sounds.');
  }
  const ids = await labelRadioTrackIds(req.apiV1!.userId, label.id, label.name, narrowed.filter);
  dataResponse(req, res, {
    title: labelRadioTitle(label.name, narrowed.resolved),
    tracks: await getApiV1TracksByIds(req.apiV1!.userId, ids),
  });
});

router.get('/labels/:id/releases', async (req, res) => {
  const paging = labelPage(req, res, BROWSE_PAGE_ENTITIES);
  if (!paging) return;
  const narrowed = await labelFilter(req, res);
  if (!narrowed) return;
  const label = await labelOr404(req, res);
  if (!label) return;
  const { rows, hasMore } = await listLabelReleaseRows(label.id, paging.offset, paging.limit, narrowed.filter);
  const cards = new Map((await getAlbumCardsByIds(rows.map(r => r.albumId))).map((card: any) => [String(card.id), card]));
  const data = rows.filter(r => cards.has(r.albumId)).map(r => ({ album: mapAlbumSummaryV1(cards.get(r.albumId)), trackCount: r.tracks }));
  res.json({ data, page: { nextCursor: hasMore ? offsetCursor(paging.offset + paging.limit) : null }, meta: { requestId: req.requestId } });
});

router.get('/labels/:id/artists', async (req, res) => {
  const paging = labelPage(req, res, BROWSE_PAGE_ENTITIES);
  if (!paging) return;
  const narrowed = await labelFilter(req, res);
  if (!narrowed) return;
  const label = await labelOr404(req, res);
  if (!label) return;
  const { rows, hasMore } = await listLabelArtistRows(label.id, paging.offset, paging.limit, narrowed.filter);
  const cards = new Map((await getArtistCardsByIds(rows.map(r => r.artistId))).map((card: any) => [String(card.id), card]));
  const data = rows.filter(r => cards.has(r.artistId))
    .map(r => ({ artist: mapArtistSummaryV1(cards.get(r.artistId)), releaseCount: r.releases, trackCount: r.tracks }));
  res.json({ data, page: { nextCursor: hasMore ? offsetCursor(paging.offset + paging.limit) : null }, meta: { requestId: req.requestId } });
});

router.get('/labels/:id/tracks', async (req, res) => {
  const paging = labelPage(req, res, LIST_DEFAULT);
  if (!paging) return;
  const narrowed = await labelFilter(req, res);
  if (!narrowed) return;
  const label = await labelOr404(req, res);
  if (!label) return;
  const ids = await getLabelTrackIds(label.id, narrowed.filter);
  const tracks = await getApiV1TracksByIds(req.apiV1!.userId, ids.slice(paging.offset, paging.offset + paging.limit));
  const hasMore = ids.length > paging.offset + paging.limit;
  res.json({ data: tracks, page: { nextCursor: hasMore ? offsetCursor(paging.offset + paging.limit) : null }, meta: { requestId: req.requestId } });
});

// What Play and Shuffle queue: the catalogue in order, or a random sample of it.
router.get('/labels/:id/play', async (req, res) => {
  const narrowed = await labelFilter(req, res);
  if (!narrowed) return;
  const label = await labelOr404(req, res);
  if (!label) return;
  const ids = await getLabelQueueTrackIds(label.id, req.query.shuffle === 'true', LABEL_QUEUE_MAX, narrowed.filter);
  dataResponse(req, res, await getApiV1TracksByIds(req.apiV1!.userId, ids));
});

router.get('/labels/:id/popular', async (req, res) => {
  const narrowed = await labelFilter(req, res);
  if (!narrowed) return;
  const label = await labelOr404(req, res);
  if (!label) return;
  const requested = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
  try {
    const popular = await getLabelPopularTracks(label.id, { limit: Number.isFinite(requested) ? requested : 10, filter: narrowed.filter });
    const byId = new Map((await getApiV1TracksByIds(req.apiV1!.userId, popular.tracks.map(t => t.trackId))).map(t => [t.id, t]));
    dataResponse(req, res, {
      source: popular.source,
      tracks: popular.tracks.filter(t => byId.has(t.trackId))
        .map(t => ({ track: byId.get(t.trackId)!, listens: t.listens, listeners: t.listeners })),
    });
  } catch (err: any) {
    // Rate limits and outages are expected now and then: no log line per page.
    if (!isRateLimitError(err)) console.error('[Labels] Popular tracks failed:', err?.message || err);
    res.set('Retry-After', '60');
    sendApiV1Error(req, res, 503, 'POPULAR_TRACKS_UNAVAILABLE', 'Popular tracks are unavailable right now.');
  }
});

router.get('/labels/:id/about', async (req, res) => {
  const label = await labelOr404(req, res);
  if (!label) return;
  const about = await getLabelAbout(label.id);
  if (!about) return sendApiV1Error(req, res, 404, 'LABEL_NOT_FOUND', 'Label not found.');
  dataResponse(req, res, about);
});

router.get('/labels/:id/styles', async (req, res) => {
  const label = await labelOr404(req, res);
  if (!label) return;
  dataResponse(req, res, await getLabelStyleProfile(await initDB(), label.id));
});

router.get('/tracks/:id', async (req, res) => {
  const track = await getApiV1TrackById(req.apiV1!.userId, req.params.id);
  if (!track) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  dataResponse(req, res, track);
});

// "Norsona rays from {title}": credits, genres and styles with their sources,
// sound, album and artist context, what it sounds close to, and other albums
// with the recording.
router.get('/tracks/:id/rays', async (req, res) => {
  const id = routeParam(req, 'id');
  const [track, rays] = await Promise.all([getApiV1TrackById(req.apiV1!.userId, id), getTrackRays(await initDB(), id)]);
  if (!track || !rays) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  const near = rays.soundsCloseTo;
  const nearTracks = near?.trackIds.length ? await getApiV1TracksByIds(req.apiV1!.userId, near.trackIds) : [];
  const nearById = new Map(nearTracks.map(t => [t.id, t]));
  dataResponse(req, res, {
    track,
    ...rays,
    soundsCloseTo: near ? { styles: near.styles, tracks: near.trackIds.map(t => nearById.get(t)).filter(Boolean) } : null,
  });
});

router.get('/tracks/:id/lyrics', async (req, res) => {
  const id = routeParam(req, 'id');
  const db = await initDB();
  const result = await db.query('SELECT id, path FROM tracks WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  const file = pathToBuffer(row.path);
  if (!fs.existsSync(file) || !(await isPathAllowed(file))) {
    return sendApiV1Error(req, res, 404, 'MEDIA_NOT_FOUND', 'The track media is unavailable.');
  }
  try {
    const metadata = await parseAudioFile(file.toString('utf8'), { duration: false });
    const tags = (metadata.common.lyrics || []) as any[];
    const documents = tags.flatMap((tag: any) => {
      const language = typeof tag?.language === 'string' && /^[a-z]{2,3}$/i.test(tag.language)
        ? tag.language.toLowerCase()
        : 'und';
      if (Array.isArray(tag?.syncText) && tag.syncText.length > 0) {
        return [{
          language,
          synced: true,
          lines: tag.syncText.map((line: any) => ({
            startMs: Math.max(0, Math.round(Number(line?.timestamp) || 0)),
            text: String(line?.text ?? ''),
          })),
        }];
      }
      if (tag?.text && String(tag.text).trim()) {
        return [{
          language,
          synced: false,
          lines: String(tag.text).replace(/\r\n?/g, '\n').split('\n').map((text: string) => ({ text })),
        }];
      }
      return [];
    });
    dataResponse(req, res, { trackId: id, documents });
  } catch (error) {
    console.warn('[API v1] embedded lyrics read failed:', error instanceof Error ? error.message : error);
    dataResponse(req, res, { trackId: id, documents: [] });
  }
});

const STREAM_FORMAT_QUALITIES = new Set(['64k', '128k', '160k', '192k', '256k', '320k', 'source', 'auto']);
const STREAM_FORMAT_CODECS = new Set(['aac', 'mp3', 'ac3', 'eac3']);

// What comes in and what goes out: the file's own audio, and what the HLS
// stream at this quality writes (the same plan the transcode follows).
router.get('/tracks/:id/stream-format', async (req, res) => {
  const id = routeParam(req, 'id');
  const quality = typeof req.query.quality === 'string' && STREAM_FORMAT_QUALITIES.has(req.query.quality) ? req.query.quality : '128k';
  const requestedCodec = typeof req.query.codec === 'string' && STREAM_FORMAT_CODECS.has(req.query.codec) ? req.query.codec : 'aac';
  const db = await initDB();
  const result = await db.query('SELECT id, path, bitrate, format, lossless FROM tracks WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  const file = pathToBuffer(row.path);
  if (!fs.existsSync(file) || !(await isPathAllowed(file))) {
    return sendApiV1Error(req, res, 404, 'MEDIA_NOT_FOUND', 'The track media is unavailable.');
  }
  const probe = await probeSourceAudio(file.toString('utf8'));
  const sourceBitrate = probe?.bitrate ?? (Number.isFinite(Number(row.bitrate)) && Number(row.bitrate) > 0 ? Number(row.bitrate) : null);
  const source = {
    codec: probe?.codec ?? null,
    container: typeof row.format === 'string' ? row.format : null,
    sampleRate: probe?.sampleRate ?? null,
    bitDepth: probe?.bitDepth ?? null,
    channels: probe?.channels ?? null,
    bitrate: sourceBitrate,
    lossless: probe?.lossless ?? (typeof row.lossless === 'boolean' ? row.lossless : null),
  };
  let output;
  if (quality === 'auto') {
    // Auto adapts between AAC renditions; all share one sample rate.
    output = { quality, mode: 'transcode' as const, codec: 'aac', bitrate: null, sampleRate: hlsOutputSampleRate(probe?.sampleRate) };
  } else {
    const plan = planHlsOutput(quality, row.bitrate ?? null, row.format ?? null, normalizeTargetCodec(requestedCodec, quality), probe);
    output = {
      quality,
      mode: plan.mode,
      codec: plan.codec,
      bitrate: plan.bitrateKbps ? plan.bitrateKbps * 1000 : null,
      sampleRate: plan.sampleRate,
    };
  }
  dataResponse(req, res, { trackId: id, source, output });
});

// The player bar's waveform, about 1.5 KB. Made now when the background work hasn't reached it.
router.get('/tracks/:id/waveform', async (req, res) => {
  const id = routeParam(req, 'id');
  try {
    const peaks = await getWaveformPeaks(id);
    if (peaks === undefined) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
    // Kept by the browser, so it is there at once the next time.
    if (peaks) res.setHeader('Cache-Control', 'private, max-age=604800');
    dataResponse(req, res, { trackId: id, peaks: peaks && [...peaks] });
  } catch (error) {
    if (error instanceof WaveformUnavailableError) return sendApiV1Error(req, res, 404, 'MEDIA_NOT_FOUND', 'The track media is unavailable.');
    throw error;
  }
});

/** A search limit from the query string, clamped to 1–100; `fallback` when absent or unusable. */
function searchLimit(raw: unknown, fallback: number): number {
  const requested = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Math.min(SEARCH_MAX_LIMIT, Math.max(1, Number.isFinite(requested) ? Math.trunc(requested) : fallback));
}

router.get('/search', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const types = parseSearchTypes(req.query.types);
  const withLabels = types.includes('label');
  if (!query) return dataResponse(req, res, { artists: [], albums: [], tracks: [], ...(withLabels ? { labels: [] } : {}) });
  // `limit` applies to every type; artistLimit/albumLimit/trackLimit/labelLimit
  // override it per type, so a quick-search dropdown can ask for 5 / 5 / 10.
  const limit = searchLimit(req.query.limit, 50);
  const limitFor = (type: SearchResultType, raw: unknown) => (types.includes(type) ? searchLimit(raw, limit) : 0);
  const result = await searchLibrary(query, req.apiV1!.userId, {
    artistLimit: limitFor('artist', req.query.artistLimit),
    albumLimit: limitFor('album', req.query.albumLimit),
    trackLimit: limitFor('track', req.query.trackLimit),
    labelLimit: limitFor('label', req.query.labelLimit),
  });
  dataResponse(req, res, {
    artists: result.artists.map(mapArtistSummaryV1),
    albums: result.albums.map(mapAlbumSummaryV1),
    tracks: await getApiV1TracksByIds(req.apiV1!.userId, result.tracks.map(track => track.id)),
    ...(withLabels ? { labels: result.labels.map(l => ({ id: String(l.id), name: String(l.name) })) } : {}),
  });
});

/**
 * One relevance-ordered list across artists, albums and tracks, paginated by
 * an opaque cursor — what the full search results page shows. Items use the
 * same DTOs as GET /search; track hits go through the v1 track lookup, so the
 * ranking query needs only their IDs.
 */
router.get('/search/ranked', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!query) return dataResponse(req, res, { results: [], nextCursor: null });
  const cursor = typeof req.query.cursor === 'string' && req.query.cursor !== '' ? req.query.cursor : undefined;
  let ranked;
  try {
    ranked = await searchLibraryRanked(query, req.apiV1!.userId, {
      limit: searchLimit(req.query.limit, SEARCH_PAGE_SIZE), cursor, types: parseSearchTypes(req.query.types),
    });
  } catch (error) {
    if (error instanceof InvalidSearchCursorError) {
      return sendApiV1Error(req, res, 400, 'INVALID_CURSOR', 'This search page is no longer valid.');
    }
    throw error;
  }
  const trackIds = ranked.results.filter((hit) => hit.type === 'track').map((hit) => hit.item.id);
  const tracks = new Map((await getApiV1TracksByIds(req.apiV1!.userId, trackIds)).map((track) => [track.id, track]));
  type RankedHit =
    | { type: 'artist'; relevance: number; item: ReturnType<typeof mapArtistSummaryV1> }
    | { type: 'album'; relevance: number; item: ReturnType<typeof mapAlbumSummaryV1> }
    | { type: 'track'; relevance: number; item: Awaited<ReturnType<typeof getApiV1TracksByIds>>[number] }
    | { type: 'label'; relevance: number; item: { id: string; name: string } };
  const results = ranked.results.flatMap((hit): RankedHit[] => {
    const item = hit.item;
    if (hit.type === 'artist') return [{ type: 'artist', relevance: hit.relevance, item: mapArtistSummaryV1(item) }];
    if (hit.type === 'album') return [{ type: 'album', relevance: hit.relevance, item: mapAlbumSummaryV1(item) }];
    if (hit.type === 'label') return [{ type: 'label', relevance: hit.relevance, item: { id: String(item.id), name: String(item.name) } }];
    const track = tracks.get(item.id);
    return track ? [{ type: 'track', relevance: hit.relevance, item: track }] : [];
  });
  dataResponse(req, res, { results, nextCursor: ranked.nextCursor });
});

router.get('/playlists', async (req, res) => {
  const playlists = await getPlaylistsForUserWithTracks(req.apiV1!.userId);
  const trackIds = playlists.flatMap((playlist: any) => (playlist.tracks || []).map((track: any) => String(track.id)));
  const tracks = await getApiV1TracksByIds(req.apiV1!.userId, trackIds);
  const byId = new Map(tracks.map(track => [track.id, track]));
  dataResponse(req, res, await Promise.all(playlists.map((playlist: any) => mapPlaylistV1(playlist, req.apiV1!.userId, byId))));
});

router.get('/playlists/discover', async (req, res) => {
  const playlists = await getDiscoverablePlaylistsWithTracks(req.apiV1!.userId);
  const trackIds = playlists.flatMap((playlist: any) => (playlist.tracks || []).map((track: any) => String(track.id)));
  const tracks = await getApiV1TracksByIds(req.apiV1!.userId, trackIds);
  const byId = new Map(tracks.map(track => [track.id, track]));
  dataResponse(req, res, await Promise.all(playlists.map((playlist: any) => mapPlaylistV1(playlist, req.apiV1!.userId, byId))));
});

// Before /playlists/:id, which would take "summaries" for an id.
router.get('/playlists/summaries', async (req, res) => {
  const rows = await getPlaylistSummaries(req.apiV1!.userId, 'own');
  dataResponse(req, res, rows.map((row) => mapPlaylistSummaryV1(row, req.apiV1!.userId)));
});

router.get('/playlists/discover/summaries', async (req, res) => {
  const rows = await getPlaylistSummaries(req.apiV1!.userId, 'discover');
  dataResponse(req, res, rows.map((row) => mapPlaylistSummaryV1(row, req.apiV1!.userId)));
});

router.get('/playlists/:id', async (req, res) => {
  const meta = await getPlaylistByIdReadable(req.params.id, req.apiV1!.userId);
  if (!meta) return sendApiV1Error(req, res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found.');
  const tracks = await getPlaylistTracks(req.params.id, req.apiV1!.userId);
  dataResponse(req, res, await mapPlaylistV1({ ...meta, tracks }, req.apiV1!.userId));
});

router.get('/playlists/:id/suggestions', async (req, res) => {
  const meta = await getPlaylistByIdForUser(routeParam(req, 'id'), req.apiV1!.userId);
  if (!meta) return sendApiV1Error(req, res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found.');
  const raw = await getPlaylistSuggestionPool(req.params.id, req.apiV1!.userId);
  dataResponse(req, res, await getApiV1TracksByIds(req.apiV1!.userId, raw.map((track: any) => String(track.id))));
});

router.post('/playlists', async (req, res) => {
  const schema = z.object({ title: z.string().trim().min(1).max(200), description: z.string().max(2000).nullable().optional() }).strict();
  const input = parseBody(schema, req, res);
  if (!input) return;
  const id = `user_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await createPlaylist(id, input.title, input.description || null, false, req.apiV1!.userId);
  const meta = await getPlaylistByIdReadable(id, req.apiV1!.userId);
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: id, action: 'created' });
  dataResponse(req, res, await mapPlaylistV1({ ...meta, tracks: [] }, req.apiV1!.userId), 201);
});

/**
 * Load the caller's own playlist and check the requested actions against the
 * shared rule in shared/playlistPermissions.ts — the same rule the web client
 * uses to decide which controls to show.
 *
 * This used to refuse every change to any system or AI-generated playlist,
 * while the web UI (following the legacy routes) offered edits, sharing,
 * pinning and deletion on AI playlists and pinning on system ones; once the
 * web client moved those calls onto v1 they failed as read-only.
 */
async function ownedPlaylistAllowing(req: Request, res: Response, actions: Array<keyof PlaylistPermissions>) {
  const meta = await getPlaylistByIdForUser(routeParam(req, 'id'), req.apiV1!.userId);
  if (!meta) {
    sendApiV1Error(req, res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found.');
    return null;
  }
  const permissions = playlistPermissions({
    isOwner: true,
    isSystem: Boolean(meta.isSystem),
    isLlmGenerated: Boolean(meta.isLlmGenerated),
    generationSource: meta.generationSource,
  });
  if (!actions.every((action) => permissions[action])) {
    sendApiV1Error(req, res, 403, 'PLAYLIST_READ_ONLY', 'This playlist does not allow that change.');
    return null;
  }
  return meta;
}

router.put('/playlists/:id/tracks', async (req, res) => {
  const input = parseBody(z.object({ trackIds: z.array(z.string().min(1)).max(10_000) }).strict(), req, res);
  if (!input || !(await ownedPlaylistAllowing(req, res, ['editTracks']))) return;
  try {
    await addTracksToPlaylist(req.params.id, input.trackIds);
  } catch (error) {
    if (error instanceof PlaylistTracksUnavailableError) {
      return sendApiV1Error(req, res, 409, 'TRACKS_UNAVAILABLE', 'One or more playlist tracks are unavailable.', {
        missingIds: error.missingIds,
      });
    }
    throw error;
  }
  const meta = await getPlaylistByIdReadable(req.params.id, req.apiV1!.userId);
  const tracks = await getPlaylistTracks(req.params.id, req.apiV1!.userId);
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: req.params.id, action: 'tracksReplaced' });
  dataResponse(req, res, await mapPlaylistV1({ ...meta, tracks }, req.apiV1!.userId));
});

router.patch('/playlists/:id', async (req, res) => {
  const input = parseBody(z.object({ title: z.string().trim().min(1).max(200).optional(), description: z.string().max(2000).nullable().optional() }).strict().refine((value) => Object.keys(value).length > 0), req, res);
  if (!input || !(await ownedPlaylistAllowing(req, res, ['rename']))) return;
  await updatePlaylistMeta(req.params.id, req.apiV1!.userId, input);
  const meta = await getPlaylistByIdReadable(req.params.id, req.apiV1!.userId);
  const tracks = await getPlaylistTracks(req.params.id, req.apiV1!.userId);
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: req.params.id, action: 'updated' });
  dataResponse(req, res, await mapPlaylistV1({ ...meta, tracks }, req.apiV1!.userId));
});

router.patch('/playlists/:id/state', async (req, res) => {
  const input = parseBody(z.object({ pinned: z.boolean().optional(), private: z.boolean().optional() }).strict().refine((value) => Object.keys(value).length > 0), req, res);
  if (!input) return;
  const stateActions: Array<keyof PlaylistPermissions> = [];
  if (input.pinned !== undefined) stateActions.push('pin');
  if (input.private !== undefined) stateActions.push('setPrivacy');
  if (!(await ownedPlaylistAllowing(req, res, stateActions))) return;
  if (input.pinned !== undefined) await togglePlaylistPin(req.params.id, req.apiV1!.userId, input.pinned);
  if (input.private !== undefined) await togglePlaylistPrivacy(req.params.id, req.apiV1!.userId, input.private);
  const meta = await getPlaylistByIdReadable(req.params.id, req.apiV1!.userId);
  const tracks = await getPlaylistTracks(req.params.id, req.apiV1!.userId);
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: req.params.id, action: 'stateUpdated' });
  dataResponse(req, res, await mapPlaylistV1({ ...meta, tracks }, req.apiV1!.userId));
});

router.post('/playlists/:id/share', async (req, res) => {
  const input = parseBody(z.object({ enabled: z.boolean() }).strict(), req, res);
  if (!input || !(await ownedPlaylistAllowing(req, res, ['share']))) return;
  const result = await setPlaylistShare(req.params.id, req.apiV1!.userId, input.enabled, crypto.randomBytes(18).toString('base64url'));
  if (!result) return sendApiV1Error(req, res, 404, 'PLAYLIST_NOT_FOUND', 'Playlist not found.');
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: req.params.id, action: 'shareUpdated' });
  dataResponse(req, res, {
    enabled: result.isPublic,
    sharePath: result.isPublic && result.shareToken ? `/share/${result.shareToken}` : null,
  });
});

router.delete('/playlists/:id', async (req, res) => {
  if (!(await ownedPlaylistAllowing(req, res, ['delete']))) return;
  await deletePlaylist(req.params.id, req.apiV1!.userId);
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: req.params.id, action: 'deleted' });
  res.status(204).end();
});

router.get('/hub', async (req, res) => {
  // A background re-poll passes queueRefresh=false: it only wants the
  // collections a refresh queued by the first view has produced since.
  if (req.query.queueRefresh !== 'false') {
    queueLlmHubRefreshForUser(req.apiV1!.userId, 'hub-view');
    queueSmartHubRefreshForUser(req.apiV1!.userId);
  }
  const collections = await getHubCollections([], req.apiV1!.userId);
  dataResponse(req, res, await hydrateTrackContainers(collections, req.apiV1!.userId));
});

router.get('/hub/smart', async (req, res) => {
  dataResponse(req, res, await hydrateTrackContainers(await computeSmartHubBundle(req.apiV1!.userId), req.apiV1!.userId));
});

router.post('/hub/regenerate', async (req, res) => {
  const input = parseBody(z.object({ force: z.boolean().optional() }).strict(), req, res);
  if (!input) return;
  const result: { skipped?: boolean; reason?: string; generated?: number } =
    await runLlmHubRegeneration(req.apiV1!.userId, { force: input.force === true, source: 'manual' });
  dataResponse(req, res, {
    skipped: result.skipped === true,
    reason: result.reason ?? null,
    generated: result.generated ?? 0,
  });
});

router.get('/hub/artist-radio/eligibility', async (req, res) => {
  const artistId = typeof req.query.artistId === 'string' ? req.query.artistId : '';
  if (!artistId) return sendApiV1Error(req, res, 400, 'VALIDATION_FAILED', 'artistId is required.');
  const { eligible, reason, targetLength } = await evaluateArtistRadioEligibility(req.apiV1!.userId, artistId);
  dataResponse(req, res, { eligible, reason: reason ?? null, targetLength: targetLength ?? null });
});

router.post('/hub/artist-radio', async (req, res) => {
  const input = parseBody(z.object({ artistId: z.string().min(1), limit: z.number().int().min(1).max(200).optional() }).strict(), req, res);
  if (!input) return;
  const eligibility = await evaluateArtistRadioEligibility(req.apiV1!.userId, input.artistId);
  if (!eligibility.eligible) return sendApiV1Error(req, res, 409, 'ARTIST_RADIO_UNAVAILABLE', eligibility.reason || 'Artist radio is unavailable.');
  const generated = await generateArtistRadio(req.apiV1!.userId, input.artistId, { forceRefresh: true, limit: input.limit });
  const meta = await getPlaylistByIdReadable(generated.id, req.apiV1!.userId);
  const tracks = await getPlaylistTracks(generated.id, req.apiV1!.userId);
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: generated.id, action: 'generated' });
  dataResponse(req, res, await mapPlaylistV1({ ...meta, tracks }, req.apiV1!.userId));
});

router.post('/hub/custom', async (req, res) => {
  const input = parseBody(z.object({ prompt: z.string().trim().min(1).max(1000), count: z.number().int().min(1).max(100).optional() }).strict(), req, res);
  if (!input) return;
  let playlist;
  try {
    playlist = await generateCustomHubPlaylist(req.apiV1!.userId, input.prompt, { tracksPerPlaylist: input.count });
  } catch (error) {
    if (!(error instanceof ThinRequestError)) throw error;
    const { songs, artists, needed, theme } = error.support;
    return sendApiV1Error(req, res, 422, 'CUSTOM_PLAYLIST_TOO_THIN', error.message, { songs, artists, needed, theme });
  }
  if (!playlist) return sendApiV1Error(req, res, 503, 'CUSTOM_PLAYLIST_FAILED', 'Norsona could not match that prompt to the library. Try rephrasing it.');
  const meta = await getPlaylistByIdReadable(playlist.id, req.apiV1!.userId);
  const tracks = await getPlaylistTracks(playlist.id, req.apiV1!.userId);
  publishApiV1Event(req.apiV1!.userId, 'playlist.changed', { playlistId: playlist.id, action: 'generated' });
  dataResponse(req, res, await mapPlaylistV1({ ...meta, tracks }, req.apiV1!.userId), 201);
});

router.post('/recommendations/next', async (req, res) => {
  const input = parseBody(nextRecommendationSchema, req, res);
  if (!input) return;
  const track = await getNextInfinityTrackForUser(req.apiV1!.userId, input);
  dataResponse(req, res, track ? await getApiV1TrackById(req.apiV1!.userId, String((track as any).id)) : null);
});

router.put('/tracks/:id/loved', async (req, res) => {
  const input = parseBody(z.object({ loved: z.boolean() }).strict(), req, res);
  if (!input) return;
  const track = await getApiV1TrackById(req.apiV1!.userId, req.params.id);
  if (!track) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  // Same path as the web route: stores the flag, then mirrors it to Last.fm
  // and MusicBrainz. Provider failures are reported, never fatal.
  const providers = await setTrackLovedAndSync(req.apiV1!.userId, req.params.id, input.loved);
  if (!providers) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  dataResponse(req, res, { trackId: req.params.id, loved: input.loved, providers });
});

router.put('/tracks/:id/rating', async (req, res) => {
  const input = parseBody(z.object({ rating: z.number().int().min(0).max(5) }).strict(), req, res);
  if (!input) return;
  const track = await getApiV1TrackById(req.apiV1!.userId, req.params.id);
  if (!track) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  await setTrackRatingForUser(req.apiV1!.userId, req.params.id, input.rating);
  publishApiV1Event(req.apiV1!.userId, 'annotation.changed', { trackId: req.params.id, rating: input.rating });
  dataResponse(req, res, { trackId: req.params.id, rating: input.rating });
});

router.post('/playback/reports', async (req, res) => {
  const input = parseBody(playbackReportSchema, req, res);
  if (!input) return;
  if (!(await getApiV1TrackById(req.apiV1!.userId, input.trackId))) {
    return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  }
  const db = await initDB();
  const inserted = await db.query(`
    INSERT INTO api_playback_events (event_id, user_id, track_id, kind, occurred_at)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING event_id
  `, [input.eventId, req.apiV1!.userId, input.trackId, input.kind, input.occurredAt || new Date().toISOString()]);
  if ((inserted.rowCount || 0) > 0) {
    try {
      if (input.kind === 'played') await recordPlaybackForUser(req.apiV1!.userId, input.trackId, input.occurredAt ? new Date(input.occurredAt) : undefined);
      if (input.kind === 'skipped') await recordSkipForUser(req.apiV1!.userId, input.trackId);
      if (input.kind !== 'skipped') addToSessionHistory(req.apiV1!.userId, input.trackId);
    } catch (error) {
      // Let a client safely retry if the actual playback-state write failed
      // after reserving its idempotency key.
      await db.query('DELETE FROM api_playback_events WHERE event_id = $1 AND user_id = $2', [input.eventId, req.apiV1!.userId]);
      throw error;
    }
    // Once per eventId, like the play count; providers are not waited for.
    if (input.kind !== 'skipped') {
      void scrobblePlaybackReport(req.apiV1!.userId, input.trackId, input.kind, reportedListenStartS(Date.now(), input.occurredAt, input.positionMs));
    }
  }
  dataResponse(req, res, { status: (inserted.rowCount || 0) > 0 ? 'recorded' : 'duplicate' });
});

const preferenceDefaults = {
  streamingQuality: 'auto', prebufferPolicy: 'conservative', playedThresholdPercent: 50,
  loudnessNormEnabled: false, loudnessTargetLufs: -18, loudnessPreampDb: 0,
  loudnessMode: 'track', subsonicProviderScrobbleEnabled: false, subsonicProviderLoveSyncEnabled: true,
} as const;

async function listenerPreferences(userId: string) {
  // newBrowseEnabled: Norsona's genres and styles are the only Genres view now; kept for older clients.
  const result: Record<string, unknown> = { ...preferenceDefaults, newBrowseEnabled: true };
  for (const key of Object.keys(preferenceDefaults)) {
    const value = await getUserSetting(userId, key);
    if (value !== null) result[key] = value;
  }
  return listenerPreferencesSchema.parse(result);
}

router.get('/preferences', async (req, res) => {
  dataResponse(req, res, await listenerPreferences(req.apiV1!.userId));
});

router.patch('/preferences', async (req, res) => {
  const input = parseBody(listenerPreferencesSchema.partial().strict().refine((value) => Object.keys(value).length > 0), req, res);
  if (!input) return;
  await Promise.all(Object.entries(input)
    .filter(([key]) => key !== 'newBrowseEnabled')
    .map(([key, value]) => setUserSetting(req.apiV1!.userId, key, value)));
  dataResponse(req, res, await listenerPreferences(req.apiV1!.userId));
});

router.post('/tracks/:id/playback', async (req, res) => {
  const input = parseBody(playbackDescriptorRequestSchema, req, res);
  if (!input) return;
  const track = await getApiV1TrackById(req.apiV1!.userId, req.params.id);
  if (!track) return sendApiV1Error(req, res, 404, 'TRACK_NOT_FOUND', 'Track not found.');
  const db = await initDB();
  const mediaResult = await db.query('SELECT id, path FROM tracks WHERE id = $1', [req.params.id]);
  const mediaFile = mediaResult.rows[0]?.path ? pathToBuffer(mediaResult.rows[0].path) : null;
  if (!mediaFile || !fs.existsSync(mediaFile) || !(await isPathAllowed(mediaFile))) {
    return sendApiV1Error(req, res, 404, 'MEDIA_NOT_FOUND', 'The track media is unavailable.');
  }
  const mediaStat = fs.statSync(mediaFile);
  const mediaEtag = mediaEtagForTrack({ id: track.id, file_mtime: mediaStat.mtimeMs, file_size: mediaStat.size });
  const mediaExtension = path.extname(mediaFile.toString('utf8')).slice(1).toLowerCase();
  const directMimeType = MIME_TYPES[mediaExtension] || 'application/octet-stream';
  const directCodecAccepted = input.capabilities.codecs.length === 0
    || input.capabilities.codecs.some(codec => codec.toLowerCase() === directMimeType || codec.toLowerCase() === mediaExtension);
  const token = await generateEphemeralScopedToken('media', {
    userId: req.apiV1!.userId,
    username: req.apiV1!.username,
    role: req.apiV1!.role,
  }, '15m');
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  const quality = input.quality;
  const sources: Array<{ kind: 'hls' | 'direct'; url: string; mimeType: string; quality: string; expiresAt: string }> = [];
  if (input.capabilities.hls) {
    sources.push({
      kind: 'hls',
      url: `/api/stream/${encodeURIComponent(track.id)}/playlist.m3u8?quality=${encodeURIComponent(quality)}&token=${encodeURIComponent(token)}`,
      mimeType: 'application/vnd.apple.mpegurl',
      quality,
      expiresAt,
    });
  }
  if (input.capabilities.directPlay && directCodecAccepted && quality === 'source' && mediaExtension !== 'wma') {
    sources.push({
      kind: 'direct',
      url: `/api/v1/media/tracks/${encodeURIComponent(track.id)}?token=${encodeURIComponent(token)}`,
      mimeType: directMimeType,
      quality: 'source',
      expiresAt,
    });
  }
  if (sources.length === 0) return sendApiV1Error(req, res, 406, 'NO_PLAYABLE_SOURCE', 'No compatible playback source is available.');
  const [trackLoudness, albumLoudness] = await Promise.all([
    getTrackLoudnessByIds([track.id]),
    track.albumId ? getAlbumLoudness(track.albumId) : Promise.resolve(null),
  ]);
  const loudness = trackLoudness[0] || null;
  dataResponse(req, res, {
    track,
    sources,
    loudness: {
      trackLufs: loudness ? loudness.loudness_lufs : null,
      albumLufs: albumLoudness?.lufs ?? null,
      truePeakDbfs: loudness?.true_peak_dbfs ?? null,
    },
    byteLength: mediaStat.size,
    etag: mediaEtag,
    acceptRanges: true,
  });
});

router.get('/playback-sessions', async (req, res) => dataResponse(req, res, await listPlaybackSessions(req.apiV1!.userId)));

router.post('/playback-sessions', async (req, res) => {
  const input = parseBody(playbackSessionCreateSchema, req, res);
  if (!input) return;
  try {
    dataResponse(req, res, await createPlaybackSession({
      userId: req.apiV1!.userId,
      clientId: req.apiV1!.clientId,
      ...input,
      source: input.source || null,
    }), 201);
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

// Gigs nearby (Listen together, 6e): before /:id, which would take "nearby" for an ID.
router.get('/playback-sessions/nearby', async (req, res) => {
  dataResponse(req, res, await listNearbyGigs(req.apiV1!.userId, getTrustedClientIp(req)));
});

router.post('/playback-sessions/:id/join', sessionInviteLimiter, async (req, res) => {
  if (!parseBody(z.object({}).strict(), req, res)) return;
  try {
    dataResponse(req, res, await joinNearbyGig(req.apiV1!.userId, routeParam(req, 'id'), getTrustedClientIp(req)));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.get('/playback-sessions/:id', async (req, res) => {
  const session = await getPlaybackSession(req.apiV1!.userId, req.params.id);
  if (!session) return sendApiV1Error(req, res, 404, 'PLAYBACK_SESSION_NOT_FOUND', 'Playback session not found.');
  dataResponse(req, res, session);
});

router.patch('/playback-sessions/:id', async (req, res) => {
  const patch = parseBody(playbackSessionPatchSchema, req, res);
  if (!patch) return;
  try {
    const result = await patchPlaybackSession({
      userId: req.apiV1!.userId,
      clientId: req.apiV1!.clientId,
      sessionId: req.params.id,
      patch,
    });
    // A replayed requestId answers with the current session plus the revision
    // the original attempt produced.
    dataResponse(req, res, result.session, 200, { appliedRevision: result.appliedRevision, replayed: result.replayed });
    // Infinity switched on, or the queue shortened: the server tops it up.
    if (!result.replayed) void topUpSessionInfinity(result.ownerId, result.session.id);
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

/**
 * The credential for a grant: an output credential, or for a receiver output
 * a receiver credential with a new 24-hour renewal cap.
 */
async function credentialForGrant(req: Request, kind: string, grant: OutputGrantClaims) {
  if (kind !== 'receiver') return generateOutputCredential(req.apiV1!, grant);
  const credential = await generateReceiverCredential(req.apiV1!, grant);
  if (!credential) throw new Error('A new receiver credential has no time left.');
  return { token: credential.token, expiresAt: credential.expiresAt, renewableUntil: credential.cap };
}

// "Play here": the calling device becomes the session's output and receives
// the output credential for its grant. Any of the owner's devices may claim at
// any time, so moving playback between them needs no confirmation. With kind
// `receiver` it makes the Cast receiver it casts to the output instead, and
// receives the receiver's credential to hand over.
router.post('/playback-sessions/:id/output', async (req, res) => {
  const output = parseBody(playbackOutputClaimSchema, req, res);
  if (!output) return;
  try {
    const session = await claimPlaybackOutput({
      userId: req.apiV1!.userId,
      clientId: req.apiV1!.clientId,
      sessionId: req.params.id,
      output,
    });
    const credential = await credentialForGrant(req, output.kind, {
      sid: session.id, oid: session.output!.id, gen: session.output!.generation,
    });
    void topUpSessionInfinity(req.apiV1!.userId, session.id);
    dataResponse(req, res, {
      session,
      credential: { ...credential, outputId: session.output!.id, generation: session.output!.generation },
    });
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

// A fresh credential for the session's current grant. Any of the owner's
// devices may ask (a phone renews its Cast receiver's credential this way, which
// also sets a new 24-hour renewal cap), but a replaced grant is never revived.
router.post('/playback-sessions/:id/output/refresh', async (req, res) => {
  const input = parseBody(playbackOutputRefreshSchema, req, res);
  if (!input) return;
  try {
    const { kind, ...grant } = await getCurrentOutputGrant({ userId: req.apiV1!.userId, sessionId: req.params.id, ...input });
    const credential = await credentialForGrant(req, kind, grant);
    dataResponse(req, res, { ...credential, outputId: grant.oid, generation: grant.gen });
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

// A receiver renews its own credential while its grant is current, up to the
// cap a controller last set; past that, only a controller's refresh helps.
// Only a receiver credential for this session gets here (the middleware).
router.post('/playback-sessions/:id/output/renew', async (req, res) => {
  const principal = req.apiV1!;
  const own = principal.scope === 'receiver' ? principal.outputGrant : undefined;
  if (!own || principal.receiverCap === undefined) {
    return sendApiV1Error(req, res, 403, 'RECEIVER_CREDENTIAL_REQUIRED', 'Only the receiver playing this session renews its credential, with that credential.');
  }
  if (!parseBody(z.object({}).strict(), req, res)) return;
  try {
    const { kind: _kind, ...grant } = await getCurrentOutputGrant({
      userId: principal.userId, sessionId: own.sid, outputId: own.oid, generation: own.gen,
    });
    const credential = await generateReceiverCredential(principal, grant, principal.receiverCap);
    if (!credential) return sendApiV1Error(req, res, 401, 'RECEIVER_RENEWAL_EXPIRED', 'This receiver credential can no longer be renewed; a controller must refresh it.');
    // The receiver streams with a 12-hour media token, never the owner's
    // login one (docs/listen-together.md, 6a-2), and renews it here with its
    // credential: a receiver credential may not mint tokens itself.
    const mediaToken = await generateEphemeralScopedToken('media', {
      userId: principal.userId, username: principal.username, role: principal.role,
    }, '12h');
    dataResponse(req, res, {
      token: credential.token,
      expiresAt: credential.expiresAt,
      renewableUntil: credential.cap,
      outputId: grant.oid,
      generation: grant.gen,
      mediaToken,
    });
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

// What the output is actually playing. Only an output or receiver credential
// for this session gets here (the middleware checks the scope and the
// session), and the output's identity comes from that credential, never from
// the body.
router.post('/playback-sessions/:id/reports', async (req, res) => {
  const scope = req.apiV1!.scope;
  const grant = scope === 'output' || scope === 'receiver' ? req.apiV1!.outputGrant : undefined;
  if (!grant) return sendApiV1Error(req, res, 403, 'OUTPUT_CREDENTIAL_REQUIRED', 'Only the device playing this session can report, with its output credential.');
  const report = parseBody(playbackOutputReportSchema, req, res);
  if (!report) return;
  try {
    const { accepted, revision, entryChanged } = await reportPlaybackOutput({ userId: req.apiV1!.userId, grant, sessionId: req.params.id, report });
    dataResponse(req, res, { accepted, revision });
    // Plays, skips and scrobbles are counted here, whatever plays the session.
    if (accepted) void noteSessionReport(req.apiV1!.userId, req.params.id, report);
    // The output moved to another entry: the server keeps Infinity ahead of it.
    if (entryChanged) void topUpSessionInfinity(req.apiV1!.userId, req.params.id);
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

// The user's devices with Norsona open now (an event stream open). The list
// changes live through devices.changed on /events.
router.get('/devices', (req, res) => {
  dataResponse(req, res, listConnectedDevices(req.apiV1!.userId));
});

// Move the session to another of the user's devices: that device takes the
// output over and plays from where the session is (it hears
// playbackSession.transferRequested on /events). Only a device with Norsona
// open can be asked; a Cast receiver is reached by casting instead.
router.post('/playback-sessions/:id/transfer', async (req, res) => {
  const input = parseBody(playbackTransferRequestSchema, req, res);
  if (!input) return;
  const userId = req.apiV1!.userId;
  const session = await getPlaybackSession(userId, req.params.id);
  if (!session) return sendApiV1Error(req, res, 404, 'PLAYBACK_SESSION_NOT_FOUND', 'Playback session not found.');
  // Where it plays is the owner's alone.
  if (session.access?.role !== 'owner') return sendApiV1Error(req, res, 403, 'SESSION_OWNER_ONLY', "Only the session's owner can do this.");
  const target = listConnectedDevices(userId).find((device) => device.clientId === input.targetClientId);
  if (!target || target.kind === 'receiver' || !isDeviceConnected(userId, input.targetClientId)) {
    return sendApiV1Error(req, res, 409, 'DEVICE_NOT_CONNECTED', 'That device does not have Norsona open.');
  }
  publishApiV1Event(userId, 'playbackSession.transferRequested', {
    sessionId: session.id,
    revision: session.revision,
    targetClientId: input.targetClientId,
    requestedBy: req.apiV1!.clientId,
  }, { transient: true });
  dataResponse(req, res, { accepted: true }, 202);
});

// ── Listen together (docs/listen-together.md, 6c) ──────────────────────
// The owner manages visibility, guests and join links; a guest may leave.
// A join link works for anyone signed in on this server.

router.patch('/playback-sessions/:id/sharing', async (req, res) => {
  const input = parseBody(sessionSharingSchema, req, res);
  if (!input) return;
  try {
    dataResponse(req, res, await setSessionSharing(req.apiV1!.userId, req.params.id, input));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.get('/playback-sessions/:id/members', async (req, res) => {
  try {
    dataResponse(req, res, await listSessionMembers(req.apiV1!.userId, req.params.id));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.delete('/playback-sessions/:id/members/:userId', async (req, res) => {
  try {
    await removeSessionMember(req.apiV1!.userId, req.params.id, routeParam(req, 'userId'));
    res.status(204).end();
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.get('/playback-sessions/:id/invites', async (req, res) => {
  try {
    dataResponse(req, res, await listSessionInvites(req.apiV1!.userId, req.params.id));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.post('/playback-sessions/:id/invites', async (req, res) => {
  const input = parseBody(sessionInviteCreateSchema, req, res);
  if (!input) return;
  try {
    dataResponse(req, res, await createSessionInvite(req.apiV1!.userId, req.params.id, input.permissions), 201);
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.delete('/playback-sessions/:id/invites/:token', async (req, res) => {
  try {
    await revokeSessionInvite(req.apiV1!.userId, req.params.id, routeParam(req, 'token'));
    res.status(204).end();
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.post('/playback-sessions/:id/invites/:token/prompt', async (req, res) => {
  const input = parseBody(sessionInvitePromptSchema, req, res);
  if (!input) return;
  try {
    dataResponse(req, res, await promptSessionInvite(req.apiV1!.userId, req.params.id, routeParam(req, 'token'), input.userIds));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.post('/playback-sessions/:id/together/end', async (req, res) => {
  if (!parseBody(z.object({}).strict(), req, res)) return;
  try {
    dataResponse(req, res, await endListeningTogether(req.apiV1!.userId, req.params.id));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.get('/session-invites/:token', sessionInviteLimiter, async (req, res) => {
  try {
    dataResponse(req, res, await previewSessionInvite(req.apiV1!.userId, routeParam(req, 'token')));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.post('/session-invites/:token/join', sessionInviteLimiter, async (req, res) => {
  if (!parseBody(z.object({}).strict(), req, res)) return;
  try {
    dataResponse(req, res, await joinSessionByInvite(req.apiV1!.userId, routeParam(req, 'token')));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.get('/users/online', async (req, res) => {
  dataResponse(req, res, await listOnlineUsers(req.apiV1!.userId));
});

// Legacy alias for claiming the output as a browser, at an expected revision.
router.post('/playback-sessions/:id/commands', async (req, res) => {
  const request = parseBody(playbackCommandRequestSchema, req, res);
  if (!request) return;
  try {
    const result = await issuePlaybackCommand({
      userId: req.apiV1!.userId,
      clientId: req.apiV1!.clientId,
      sessionId: req.params.id,
      request,
    });
    dataResponse(req, res, result, 202);
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.post('/playback-sessions/:id/handoff', async (req, res) => {
  const input = parseBody(z.object({ expectedRevision: z.number().int().positive() }).strict(), req, res);
  if (!input) return;
  try {
    dataResponse(req, res, await handoffPlaybackSession({
      userId: req.apiV1!.userId,
      clientId: req.apiV1!.clientId,
      clientName: req.apiV1!.clientName,
      sessionId: req.params.id,
      expectedRevision: input.expectedRevision,
    }));
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

router.delete('/playback-sessions/:id', async (req, res) => {
  const input = parseBody(playbackSessionDeleteSchema, req, res);
  if (!input) return;
  try {
    await deletePlaybackSession(req.apiV1!.userId, req.params.id, input.expectedRevision);
    forgetSessionListen(req.params.id);
    res.status(204).end();
  } catch (error) {
    handleSessionError(req, res, error);
  }
});

function handleSessionError(req: Request, res: Response, error: unknown) {
  if (error instanceof PlaybackSessionNotFoundError) return sendApiV1Error(req, res, 404, 'PLAYBACK_SESSION_NOT_FOUND', 'Playback session not found.');
  if (error instanceof PlaybackSessionOwnerOnlyError) return sendApiV1Error(req, res, 403, 'SESSION_OWNER_ONLY', "Only the session's owner can do this.");
  if (error instanceof SessionInviteNotFoundError) return sendApiV1Error(req, res, 404, 'SESSION_INVITE_NOT_FOUND', 'This join link does not work (any more).');
  if (error instanceof SessionNotJoinableError) return sendApiV1Error(req, res, 409, 'SESSION_NOT_JOINABLE', 'This session is private right now.');
  if (error instanceof SessionSyncOffError) return sendApiV1Error(req, res, 403, 'PLAYBACK_SYNC_DISABLED', "Playback sync across devices is turned off for this session's owner.");
  if (error instanceof PlaybackSessionScopeError) return sendApiV1Error(req, res, 403, 'SESSION_SCOPE_DENIED', "This session's owner has not allowed that.", { need: error.need });
  if (error instanceof PlaybackOutputIdentityError) return sendApiV1Error(req, res, 422, 'OUTPUT_IDENTITY_MISMATCH', 'The report names a different output or generation than its credential.');
  if (error instanceof PlaybackOutputUnreachableError) return sendApiV1Error(req, res, 409, 'OUTPUT_UNREACHABLE', 'The device playing the session is not connected right now.', { current: error.current });
  if (error instanceof PlaybackOutputNotActiveError) return sendApiV1Error(req, res, 409, 'OUTPUT_NOT_ACTIVE', 'Nothing is playing the session right now.', { current: error.current });
  if (error instanceof PlaybackOutputGrantReplacedError) return sendApiV1Error(req, res, 409, 'OUTPUT_GRANT_REPLACED', 'Another device has since started playing this session.', { current: error.current });
  if (error instanceof PlaybackSessionRevisionError) return sendApiV1Error(req, res, 409, 'REVISION_CONFLICT', 'The playback session changed on another client.', { current: error.current });
  if (error instanceof PlaybackSessionTrackError) return sendApiV1Error(req, res, 409, 'TRACKS_UNAVAILABLE', 'One or more queue tracks are unavailable.', { missingIds: error.missingIds });
  if (error instanceof PlaybackSessionAnchorError) return sendApiV1Error(req, res, 409, 'ANCHOR_NOT_FOUND', 'The entry to insert or move after is no longer in the queue.', { anchorEntryId: error.anchorEntryId, current: error.current });
  if (error instanceof PlaybackSessionEntryIdError) return sendApiV1Error(req, res, 409, 'ENTRY_ID_CONFLICT', 'A proposed queue entry ID is already in use.', { entryIds: error.entryIds, current: error.current });
  if (error instanceof PlaybackSessionCurrentEntryError) return sendApiV1Error(req, res, 409, 'CURRENT_ENTRY_PLAYING', 'The entry that plays cannot be removed from the queue; skip it instead.', { entryId: error.entryId, current: error.current });
  if (error instanceof PlaybackSessionRequestReusedError) return sendApiV1Error(req, res, 422, 'IDEMPOTENCY_KEY_REUSED', 'This requestId was already used for a different change.');
  console.error('[API v1] playback session error:', error);
  return sendApiV1Error(req, res, 500, 'PLAYBACK_SESSION_FAILED', 'The playback session could not be updated.');
}

function isReceiverSessionEvent(event: { type: string; data: unknown }, sessionId: string): boolean {
  if (event.type === 'playbackSync.changed') return true;
  const data = event.data as { sessionId?: unknown } | null;
  return event.type.startsWith('playbackSession.') && data?.sessionId === sessionId;
}

router.get('/events', async (req, res) => {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  trackStream(res);
  const write = (event: { id: string; type: string; data: unknown }) => {
    res.write(`id: ${event.id}\n`);
    res.write(`event: ${event.type}\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const lastEventId = typeof req.headers['last-event-id'] === 'string'
    ? req.headers['last-event-id']
    : typeof req.query.lastEventId === 'string' ? req.query.lastEventId : undefined;
  // A receiver hears its own session only (and whether sync is on at all),
  // never the user's other sessions, playlists or ratings.
  const receiverSession = req.apiV1!.scope === 'receiver' ? req.apiV1!.outputGrant?.sid : undefined;
  const send = receiverSession === undefined ? write : (event: { id: string; type: string; data: unknown }) => {
    if (isReceiverSessionEvent(event, receiverSession)) write(event);
  };
  const replay = replayApiV1Events(req.apiV1!.userId, lastEventId);
  if (replay === null) {
    write({ id: crypto.randomUUID(), type: 'resync.required', data: { reason: 'eventHistoryUnavailable' } });
  } else {
    replay.forEach(send);
  }
  const unsubscribe = subscribeApiV1Events(req.apiV1!.userId, send);
  // Which device this stream belongs to, so remote commands are only sent
  // to devices that can hear them. A browser's EventSource names itself in
  // the query (it cannot send headers); others send X-Norsona-Client-Id.
  const queryClientId = typeof req.query.clientId === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(req.query.clientId)
    ? req.query.clientId : null;
  const streamClientId = req.apiV1!.scope === 'sse' ? queryClientId : req.apiV1!.clientId;
  // And what to call it in the user's device list (GET /devices).
  const queryClientName = typeof req.query.clientName === 'string'
    ? req.query.clientName.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || null
    : null;
  const device = req.apiV1!.scope === 'sse' ? { kind: 'browser' as const, name: queryClientName }
    : req.apiV1!.scope === 'receiver' ? { kind: 'receiver' as const, name: null }
      : { kind: 'app' as const, name: req.apiV1!.clientName || null };
  // Its address finds gigs nearby (Listen together, 6e).
  const stopListening = streamClientId
    ? noteClientListening(req.apiV1!.userId, streamClientId, { ...device, ip: getTrustedClientIp(req) || null })
    : () => undefined;
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(keepalive);
    unsubscribe();
    stopListening();
  });
});

router.use((req, res) => sendApiV1Error(req, res, 404, 'ENDPOINT_NOT_FOUND', 'API endpoint not found.'));

router.use((error: unknown, req: Request, res: Response, _next: unknown) => {
  console.error('[API v1] unhandled error:', error);
  if (!res.headersSent) sendApiV1Error(req, res, 500, 'INTERNAL_ERROR', 'Norsona could not complete the request.');
});

export default router;
