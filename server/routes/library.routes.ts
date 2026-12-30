import { logScanner, logAnalyzer, logLoudness } from '../services/loggingConfig';
import { decideStaleRemoval, partitionStaleByFailures, walkAudioFiles, type RemovalSkipReason, type WalkedFile } from '../services/libraryWalk';
import { getLibraryDirectoryStats } from '../database';
import { analysisWorkerCount } from '../services/analysisResources';
import { Request, Router, Response } from 'express';
import fs from 'fs';
import { libraryFolderProblem } from '../utils/folderAccess';
import path from 'path';
import { ChildProcessPool, workerScript } from '../workers/processPool';
import { parseAudioFile } from '../utils/parseAudioFile';
import { addDirectory, addTrack, addTrackFeatures, getTracksWithoutFeatures, getTracksWithSimulatedFeatures, getSimulatedFeatureTracks, getAllTracks, getDirectories, getDirectoryEntries, renameDirectory, removeDirectory, removeTracksByDirectory, getOrCreateArtist, getOrCreateAlbum, getOrCreateGenre, getAllArtists, getAllAlbums, getAllGenres, getPathsWithMeta, countTracksByArtHash, deleteTracksByPaths, getTracksForMoveMatching, moveTrackPaths, purgeOrphanedEntities, recordUnparsedTrack, purgeOrphanedTracks, getSystemSetting, getPrimaryArtistName, setSystemSetting, setTrackCredits, alignArtistMbidsWithTracks, runArtistCreditSplitInBackground, setTrackLoudness, getTracksWithoutLoudness, getTracksWithFailedLoudness } from '../database';
import { measureLoudness } from '../services/loudness.service';
import { keepWaveform, WaveformBuilder } from '../services/waveform.service';
import { cleanupOrphanArt } from '../services/artCache';
import { scanStatus, scanClients, broadcastScanStatus } from '../state';
import { requireAdmin } from '../middleware/auth';
import { enrichArtistImages, enrichArtistImagesInBackground } from '../services/artistImageEnrichment.service';
import { resolveTrackArtists } from '../utils/trackArtists';
import { refreshArtistAudioProfiles, getExistingTrackIds } from '../database';
import { createRateLimiter } from '../middleware/rateLimit';
import { areAnalysisModelsReady, whenModelsReady } from '../services/downloadModels';
import { publishApiV1LibraryRevision } from '../services/apiV1Events.service';
import { detectMoves, type NewFile } from '../services/moveDetection';
import { isShuttingDown, trackStream } from '../shutdown';
import { WALK_PENDING_SETTING, walksToResume, withPendingWalk } from '../services/libraryResume';

const router = Router();

// Library scan/add/enrich routes drive filesystem walks and DB writes. Apply a
// per-user/IP rate limit across every route on this router.
router.use(createRateLimiter({
  keyPrefix: 'library',
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many library requests. Try again later.',
}));

// Mime type map
const MIME_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg',
  m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
  aiff: 'audio/aiff', aif: 'audio/aiff', aifc: 'audio/aiff',
  wma: 'audio/x-ms-wma',
};

// ─── Scan status SSE ─────────────────────────────────────────────────
router.get('/scan/status', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  scanClients.add(res);
  trackStream(res);
  res.write(`data: ${JSON.stringify(scanStatus)}\n\n`);

  const heartbeat = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    scanClients.delete(res);
  });
});

// Manual merge — used when the auto-detector doesn't cluster two rows
// (e.g. "DJ Tiësto" vs "Tiësto") but the user knows they're the same.
router.post('/artists/manual-merge', requireAdmin, async (req, res) => {
  try {
    const { canonicalArtistId, duplicateArtistIds } = req.body || {};
    if (!canonicalArtistId || !Array.isArray(duplicateArtistIds) || duplicateArtistIds.length < 1) {
      return res.status(400).json({ error: 'canonicalArtistId and duplicateArtistIds are required' });
    }
    const cleanedDuplicates = duplicateArtistIds
      .map(String)
      .filter(id => id && id !== String(canonicalArtistId));
    if (cleanedDuplicates.length < 1) {
      return res.status(400).json({ error: 'At least one duplicate artist id distinct from the canonical is required' });
    }
    const { mergeArtistsManually, purgeOrphanedEntities } = await import('../database');
    await mergeArtistsManually({
      canonicalArtistId: String(canonicalArtistId),
      duplicateArtistIds: cleanedDuplicates,
      userId: req.user?.userId || null,
    });
    await purgeOrphanedEntities();
    void runArtistCreditSplitInBackground();
    res.json({ status: 'merged' });
  } catch (error: any) {
    console.error('[ArtistDuplicates] manual merge error:', error);
    res.status(500).json({ error: error.message || 'Failed to merge artists' });
  }
});

// The artist review queue (Settings → Library entities). See
// server/database/artistReviews.ts.
router.get('/artist-reviews', requireAdmin, async (_req, res) => {
  try {
    const { getArtistReviewEntries } = await import('../database');
    res.json({ entries: await getArtistReviewEntries() });
  } catch (error: any) {
    console.error('[ArtistReviews] list error:', error);
    res.status(500).json({ error: error.message || 'Failed to load the artist review queue' });
  }
});

router.get('/artist-reviews/preview', requireAdmin, async (req, res) => {
  try {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!key) return res.status(400).json({ error: 'key is required' });
    const { getArtistReviewPreview } = await import('../database');
    const preview = await getArtistReviewPreview(key);
    if (!preview) return res.status(404).json({ error: 'This entry is no longer in the queue' });
    res.json(preview);
  } catch (error: any) {
    console.error('[ArtistReviews] preview error:', error);
    res.status(500).json({ error: error.message || 'Failed to preview the entry' });
  }
});

router.post('/artist-reviews/decide', requireAdmin, async (req, res) => {
  try {
    const { key, signature, outcomeId } = req.body || {};
    if (!key || !signature || !outcomeId) {
      return res.status(400).json({ error: 'key, signature and outcomeId are required' });
    }
    const { decideArtistReview } = await import('../database');
    if (outcomeId === 'collab' && scanStatus.isScanning) {
      // A collaboration merged away earlier gets its tracks back by re-reading their files.
      return res.status(409).json({ error: 'A scan is running; try again when it is done' });
    }
    const { decisionId, trackIdsToReread } = await decideArtistReview({ key: String(key), signature: String(signature), outcomeId: String(outcomeId), userId: req.user?.userId || null });
    if (trackIdsToReread.length > 0) {
      void refreshTrackFiles(trackIdsToReread).catch(e => console.error('[ArtistReviews] re-read after a collaboration failed:', e));
    } else {
      await publishApiV1LibraryRevision({ source: 'artistReview' });
    }
    res.json({ status: 'decided', decisionId, rereading: trackIdsToReread.length });
  } catch (error: any) {
    console.error('[ArtistReviews] decide error:', error);
    res.status(409).json({ error: error.message || 'Failed to apply the decision' });
  }
});

// "Analyze with AI": the AI set up in Settings → GenAI suggests an outcome.
// Nothing is applied. Closing the question in the browser cancels the request.
function analyzeRoute(scope: 'artist' | 'label', logTag: string) {
  return async (req: Request, res: Response) => {
    const { key, signature, fresh } = req.body || {};
    if (!key || !signature) return res.status(400).json({ error: 'key and signature are required' });
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    const { analyzeArtistReview, analyzeLabelReview, ReviewAnalysisError } = await import('../services/reviewAnalysis.service');
    const analyze = scope === 'artist' ? analyzeArtistReview : analyzeLabelReview;
    try {
      res.json(await analyze(String(key), String(signature), controller.signal, { fresh: fresh === true }));
    } catch (error: any) {
      if (controller.signal.aborted) return;
      const known = error instanceof ReviewAnalysisError;
      if (!known) console.error(`${logTag} analyze error:`, error);
      res.status(known ? error.status : 500).json({ error: known ? error.message : 'Failed to analyze the question', code: error?.code });
    }
  };
}

router.post('/artist-reviews/analyze', requireAdmin, analyzeRoute('artist', '[ArtistReviews]'));
router.post('/label-reviews/analyze', requireAdmin, analyzeRoute('label', '[LabelReviews]'));

router.get('/artist-reviews/decisions', requireAdmin, async (_req, res) => {
  try {
    const { getRecentArtistReviewDecisions } = await import('../database');
    res.json({ decisions: await getRecentArtistReviewDecisions() });
  } catch (error: any) {
    console.error('[ArtistReviews] decisions error:', error);
    res.status(500).json({ error: error.message || 'Failed to load recent decisions' });
  }
});

router.post('/artist-reviews/decisions/:id/undo', requireAdmin, async (req, res) => {
  // Undoing a merge or a split re-reads files, which waits for a running scan.
  if (scanStatus.isScanning) return res.status(409).json({ error: 'A scan is running; try again when it is done' });
  try {
    const { undoArtistReviewDecision } = await import('../database');
    const { trackIdsToReread } = await undoArtistReviewDecision(String(req.params.id));
    if (trackIdsToReread.length > 0) {
      void refreshTrackFiles(trackIdsToReread).catch(e => console.error('[ArtistReviews] re-read after undo failed:', e));
    } else {
      await publishApiV1LibraryRevision({ source: 'artistReview' });
    }
    res.json({ status: 'undone', rereading: trackIdsToReread.length });
  } catch (error: any) {
    console.error('[ArtistReviews] undo error:', error);
    res.status(409).json({ error: error.message || 'Failed to undo the decision' });
  }
});

// The label review queue (Settings → Library entities → Labels). See
// server/services/labelReview.service.ts.
const labelReviewError = (res: Response, error: any, fallback: string) => {
  const known = error?.name === 'LabelReviewError';
  if (!known) console.error('[LabelReviews]', fallback, error);
  res.status(known ? 409 : 500).json({ error: known ? error.message : fallback, code: error?.code });
};

router.get('/label-reviews', requireAdmin, async (_req, res) => {
  try {
    const [{ getLabelReviewEntries }, { initDB }] = await Promise.all([import('../services/labelReview.service'), import('../database')]);
    res.json({ entries: await getLabelReviewEntries(await initDB()) });
  } catch (error: any) {
    labelReviewError(res, error, 'Failed to load the label review queue');
  }
});

router.get('/label-reviews/preview', requireAdmin, async (req, res) => {
  try {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!key) return res.status(400).json({ error: 'key is required' });
    const [{ getLabelReviewPreview }, { initDB }] = await Promise.all([import('../services/labelReview.service'), import('../database')]);
    const preview = await getLabelReviewPreview(await initDB(), key);
    if (!preview) return res.status(404).json({ error: 'This entry is no longer in the queue' });
    res.json(preview);
  } catch (error: any) {
    labelReviewError(res, error, 'Failed to preview the entry');
  }
});

router.post('/label-reviews/decide', requireAdmin, async (req, res) => {
  const { key, signature, outcomeId } = req.body || {};
  if (typeof key !== 'string' || typeof signature !== 'string' || typeof outcomeId !== 'string' || !key || !signature || !outcomeId) {
    return res.status(400).json({ error: 'key, signature and outcomeId are required' });
  }
  try {
    const [{ decideLabelReview }, { initDB }] = await Promise.all([import('../services/labelReview.service'), import('../database')]);
    const { decisionId } = await decideLabelReview(await initDB(), { key, signature, outcomeId, userId: req.user?.userId || null });
    await publishApiV1LibraryRevision({ source: 'labelReview' });
    res.json({ status: 'decided', decisionId });
  } catch (error: any) {
    labelReviewError(res, error, 'Failed to apply the decision');
  }
});

router.get('/label-reviews/decisions', requireAdmin, async (_req, res) => {
  try {
    const [{ getRecentLabelReviewDecisions }, { initDB }] = await Promise.all([import('../services/labelReview.service'), import('../database')]);
    res.json({ decisions: await getRecentLabelReviewDecisions(await initDB()) });
  } catch (error: any) {
    labelReviewError(res, error, 'Failed to load recent decisions');
  }
});

router.post('/label-reviews/decisions/:id/undo', requireAdmin, async (req, res) => {
  try {
    const [{ undoLabelReviewDecision }, { initDB }] = await Promise.all([import('../services/labelReview.service'), import('../database')]);
    await undoLabelReviewDecision(await initDB(), String(req.params.id));
    await publishApiV1LibraryRevision({ source: 'labelReview' });
    res.json({ status: 'undone' });
  } catch (error: any) {
    labelReviewError(res, error, 'Failed to undo the decision');
  }
});

// The genre review queue (Settings → Library entities → Genres). See
// server/services/genreTaxonomy/review.ts. Spellings still group the old genre
// list, so the old engine follows the answers until phase 4.
const genreReviewError = (res: Response, error: any, fallback: string) => {
  const known = error?.name === 'GenreReviewError';
  if (!known) console.error('[GenreReviews]', fallback, error);
  res.status(known ? 409 : 500).json({ error: error?.message || fallback, code: error?.code });
};

router.get('/genre-reviews', requireAdmin, async (_req, res) => {
  try {
    const { getGenreReviewState } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    res.json(await getGenreReviewState(await initDB()));
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to load the genre review queue');
  }
});

router.get('/genre-reviews/preview', requireAdmin, async (req, res) => {
  try {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!key) return res.status(400).json({ error: 'key is required' });
    const { getGenreReviewEvidence } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    const evidence = await getGenreReviewEvidence(await initDB(), key);
    if (!evidence) return res.status(404).json({ error: 'This entry is no longer in the queue' });
    res.json(evidence);
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to preview the entry');
  }
});

router.get('/genre-reviews/tags', requireAdmin, async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
    const { searchGenreTags } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    res.json({ entries: await searchGenreTags(await initDB(), q) });
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to search tags');
  }
});

router.get('/genre-reviews/taxonomy', requireAdmin, async (_req, res) => {
  try {
    const { listTaxonomy } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    res.json(await listTaxonomy(await initDB()));
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to load the genre list');
  }
});

const afterGenreDecision = async () => {
  const { invalidateGenreEntityCache } = await import('../database');
  invalidateGenreEntityCache();
  // Review answers change mappings: rebuild genres and styles soon.
  void import('../services/genreTaxonomy').then(m => m.scheduleFusion(5000)).catch(() => {});
  await publishApiV1LibraryRevision({ source: 'genreReview' });
};

// Disputed tags (phase 3): tagged styles the sound contradicts, for an admin
// to Keep or Remove through the hand corrections below.
router.get('/track-styles/disputed', requireAdmin, async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  try {
    const { listDisputedStyles } = await import('../services/genreTaxonomy');
    const { initDB } = await import('../database');
    res.json(await listDisputedStyles(await initDB(), { limit, offset }));
  } catch (error) {
    console.error('[TrackStyles] Disputed list failed:', error);
    res.status(500).json({ error: 'Could not load disputed tags.' });
  }
});

// A hand correction of one track's genres and styles ("Norsona rays from
// {title}"): add or remove a genre or style. Admin: it changes the library
// for everyone. The track is fused again before the answer.
router.post('/track-styles/:trackId', requireAdmin, async (req, res) => {
  const { genre, styleId, action } = req.body || {};
  if (typeof genre !== 'string' || !(styleId === null || Number.isInteger(styleId)) || !['add', 'remove'].includes(action)) {
    return res.status(400).json({ error: 'Send genre, styleId (a number or null) and action (add or remove).' });
  }
  try {
    const { setTrackStyleOverride } = await import('../services/genreTaxonomy');
    const { initDB } = await import('../database');
    await setTrackStyleOverride(await initDB(), {
      trackId: String(req.params.trackId), genre, styleId, action, userId: (req as any).user?.userId ?? null,
    });
    await publishApiV1LibraryRevision({ source: 'trackStyles' });
    res.json({ status: 'saved' });
  } catch (error: any) {
    if (error?.name === 'TrackStyleOverrideError') return res.status(error.status).json({ error: error.message });
    console.error('[TrackStyles] Override failed:', error);
    res.status(500).json({ error: 'Could not save the change.' });
  }
});

router.post('/genre-reviews/decide', requireAdmin, async (req, res) => {
  try {
    const { key, signature, outcomeId, targets, acknowledgeConflict } = req.body || {};
    if (!key || !signature || !outcomeId) {
      return res.status(400).json({ error: 'key, signature and outcomeId are required' });
    }
    const { decideGenreReview } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    const result = await decideGenreReview(await initDB(), {
      key: String(key), signature: String(signature), outcomeId: String(outcomeId), targets,
      acknowledgeConflict: acknowledgeConflict === true, userId: req.user?.userId || null,
    });
    await afterGenreDecision();
    res.json({ status: 'decided', ...result });
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to apply the decision');
  }
});

router.post('/genre-reviews/accept-exact', requireAdmin, async (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const { acceptExactMatches } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    const result = await acceptExactMatches(await initDB(), { items, userId: req.user?.userId || null });
    await afterGenreDecision();
    res.json({ status: 'decided', ...result });
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to accept the matches');
  }
});

router.post('/genre-reviews/groups/:aliasId/separate', requireAdmin, async (req, res) => {
  try {
    const { separateGenreSpelling } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    const result = await separateGenreSpelling(await initDB(), { aliasGenreId: String(req.params.aliasId), userId: req.user?.userId || null });
    await afterGenreDecision();
    res.json({ status: 'decided', ...result });
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to separate the spelling');
  }
});

router.get('/genre-reviews/decisions', requireAdmin, async (_req, res) => {
  try {
    const { getRecentGenreReviewDecisions } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    res.json({ decisions: await getRecentGenreReviewDecisions(await initDB()) });
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to load recent decisions');
  }
});

router.post('/genre-reviews/decisions/:id/undo', requireAdmin, async (req, res) => {
  try {
    const { undoGenreReviewDecision } = await import('../services/genreTaxonomy/review');
    const { initDB } = await import('../database');
    await undoGenreReviewDecision(await initDB(), String(req.params.id));
    await afterGenreDecision();
    res.json({ status: 'undone' });
  } catch (error: any) {
    genreReviewError(res, error, 'Failed to undo the decision');
  }
});

// ─── Credit imports from external providers ─────────────────────────
// Norsona's role-credit table is filled from on-disk tags during every scan;
// MusicBrainz and Genius add rows on top through automatic server imports
// (services/creditsEnrichment.service.ts). Nothing to start: this reports an
// import's progress for its settings tab, and nudges it to start when it has
// work (a key was just added, or new tracks arrived).
router.get('/credits/import/:provider', requireAdmin, async (req, res) => {
  const provider = String(req.params.provider);
  if (provider !== 'musicbrainz' && provider !== 'genius') return res.status(404).json({ error: 'Unknown provider' });
  try {
    const { ensureCreditsImport, getCreditsImportStatus } = await import('../services/creditsEnrichment.service');
    await ensureCreditsImport(provider);
    res.json(await getCreditsImportStatus(provider));
  } catch (err: any) {
    console.error('[Credits] status error:', err);
    res.status(500).json({ error: err?.message || 'Failed to read the credit import' });
  }
});

// Backfill artist pictures for the whole library using the configured artist-image
// provider. No-ops (skipped: 'no_provider') when no metadata provider is set up.
router.post('/artist-images/enrich', requireAdmin, async (_req, res) => {
  try {
    const result = await enrichArtistImages();
    res.json(result);
  } catch (err: any) {
    console.error('[ArtistImages] enrichment error:', err);
    res.status(500).json({ error: err?.message || 'Artist image enrichment failed' });
  }
});

// ─── Phase 1: Recursive directory walk ────────────────────────────────
// ─── Phase 2: Parallel metadata extraction (ID3 tags only, no audio analysis) ─
async function getScannerConcurrency(): Promise<number> {
  try {
    const { getSystemSetting } = await import('../database');
    const setting = await getSystemSetting('scannerConcurrency');
    switch (setting) {
      case 'HDD': return 4;
      case 'NVMe': return 12;
      case 'SSD':
      default: return 10;
    }
  } catch {
    return 10;
  }
}

interface ScanItem {
  buf: Buffer;
  mtime?: number | null;
  size?: number | null;
  knownArtHash?: string | null;
}

// Accepts either raw Buffers (refresh-metadata path) or ScanItems carrying
// mtime + the previously-stored art hash (incremental scan path).
async function processMetadataBatch(input: Array<Buffer | ScanItem>, concurrency: number): Promise<void> {
  const items: ScanItem[] = input.map((it) => (Buffer.isBuffer(it) ? { buf: it } : it));
  const startTime = Date.now();
  let errorCount = 0;
  const { settingsEmitter } = await import('../state');
  let index = 0;
  const activeMap = new Map<number, string>();
  const total = items.length;
  // Old art hashes displaced by a re-encode (changed cover). Cleaned up after
  // all upserts complete, so the refcount reflects the final state.
  const displacedArtHashes = new Set<string>();

  let currentConcurrency = Math.min(concurrency, total);
  const pool = new ChildProcessPool(workerScript('scanTrack'), currentConcurrency, undefined, 'scanner');
  await pool.init();

  let activeLoops = 0;
  let orchestrationActive = true;
  const activePromises = new Set<Promise<void>>();

  const runWorkerLoop = async () => {
    activeLoops++;
    try {
      while (orchestrationActive && !isShuttingDown() && activeLoops <= currentConcurrency && index < total) {
        const i = index++;
        if (i >= total) break;

        // Graceful degradation: pause if DB is down
        const { dbConnected } = await import('../state');
        if (!dbConnected) {
          console.warn('[Scanner] Database disconnected. Pausing metadata batch...');
          while (!(await import('../state')).dbConnected && orchestrationActive) {
            await new Promise(r => setTimeout(r, 5000));
          }
          if (!orchestrationActive) break;
          logScanner('[Scanner] Database reconnected. Resuming metadata batch.');
        }

        const item = items[i];
        const fullBuf = item.buf;
        const dbPath = fullBuf.toString('base64');
        const utf8StringPath = fullBuf.toString('utf8');
        const nameStr = path.basename(utf8StringPath);
        let activeLabel = nameStr;

        activeMap.set(i, activeLabel);
        scanStatus.activeFiles = Array.from(activeMap.values());
        scanStatus.currentFile = activeLabel;
        scanStatus.scannedFiles++;
        try {
          const jobPromise = pool.runJob({
            id: dbPath,
            label: nameStr,
            payload: {
              id: dbPath,
              filePathBase64: dbPath,
              nameStr: nameStr,
              processArt: true,
              knownArtHash: item.knownArtHash ?? null,
            }
          });

          scanStatus.activeWorkers = pool.getActiveCount();
          broadcastScanStatus();

          const result = await jobPromise;

          if (result.metadata) {
            const metadata = result.metadata;
            const displayArtist = metadata.artist || metadata.albumartist;
            const displayTitle = metadata.title || nameStr;
            activeLabel = displayArtist ? `${displayArtist} - ${displayTitle}` : nameStr;
            
            activeMap.set(i, activeLabel);
            scanStatus.activeFiles = Array.from(activeMap.values());
            scanStatus.currentFile = activeLabel;
            broadcastScanStatus();

            const rawArtist = metadata.artist;
            const trackArtists = resolveTrackArtists({
              artistPeople: metadata.artistPeople,
              artists: metadata.artists,
              artist: rawArtist,
              mbArtistId: metadata.mbArtistId,
            });
            const finalArtists = trackArtists.people.map(person => person.name);
            const albumArtistName = getPrimaryArtistName(metadata.albumartist, rawArtist, finalArtists);
            const albumTitle = metadata.album || null;

            // Split genres
            let finalGenres: string[] = [];
            const rawGenreLine = metadata.genre && metadata.genre.length > 0 ? metadata.genre[0] : null;
            if (rawGenreLine) {
              const { splitGenreNames } = await import('../database');
              finalGenres = splitGenreNames(rawGenreLine);
            }
            const primaryGenreName = finalGenres.length > 0 ? finalGenres[0] : null;

            let artistId = null;
            let albumId = null;
            let genreId = null;
            // The track belongs to its first listed performer, each person with
            // the MusicBrainz id the file gives them (see resolveTrackArtists).
            // The album keys off the album-artist credit, so a compilation or a
            // joint album still groups as one release.
            const primaryArtist = trackArtists.primary || (albumArtistName ? { name: albumArtistName, mbid: null } : null);
            if (primaryArtist) {
              try { artistId = await getOrCreateArtist(primaryArtist.name, primaryArtist.mbid); } catch (e) {
                console.warn(`[Scanner] Failed to get/create artist "${primaryArtist.name}" for ${nameStr}:`, e);
              }
            }
            for (const person of trackArtists.people) {
              try { await getOrCreateArtist(person.name, person.mbid); } catch (e) {
                console.warn(`[Scanner] Failed to get/create artist "${person.name}" for ${nameStr}:`, e);
              }
            }
            try {
              albumId = await getOrCreateAlbum(albumTitle, albumArtistName, {
                mbReleaseGroupId: metadata.mbReleaseGroupId || null,
                year: metadata.year || null,
                releaseType: metadata.releaseType || null,
                isCompilation: metadata.isCompilation || false,
              });
            } catch (e) {
              console.warn(`[Scanner] Failed to get/create album "${albumTitle}" for ${nameStr}:`, e);
            }
            try { genreId = await getOrCreateGenre(primaryGenreName); } catch (e) {
              console.warn(`[Scanner] Failed to get/create genre "${primaryGenreName}" for ${nameStr}:`, e);
            }

            const savedTrackId = await addTrack({
              path: dbPath,
              title: metadata.title || nameStr,
              artist: metadata.artist || metadata.albumartist || null,
              albumArtist: metadata.albumartist || null,
              artists: finalArtists.length > 0 ? finalArtists : null,
              album: albumTitle,
              genre: primaryGenreName,
              duration: metadata.duration || 0,
              trackNumber: metadata.trackNumber || null,
              discNumber: metadata.discNumber || null,
              year: metadata.year || null,
              releaseType: metadata.releaseType || null,
              isCompilation: metadata.isCompilation || false,
              bitrate: metadata.bitrate || null,
              format: metadata.format || null,
              lossless: typeof metadata.lossless === 'boolean' ? metadata.lossless : null,
              artistId,
              albumId,
              genreId,
              genres: finalGenres.length > 0 ? finalGenres : null,
              isrc: metadata.isrc || null,
              mbRecordingId: metadata.mbRecordingId || null,
              mbTrackId: metadata.mbTrackId || null,
              mbAlbumId: metadata.mbAlbumId || null,
              // The id of the performer the track belongs to. When the file lists
              // its people that is theirs, or none when the ids don't line up
              // (the file's first id may be someone else's).
              mbArtistId: (metadata.artistPeople?.length ? trackArtists.primary?.mbid : metadata.mbArtistId) || null,
              mbAlbumArtistId: metadata.mbAlbumArtistId || null,
              mbReleaseGroupId: metadata.mbReleaseGroupId || null,
              mbWorkId: metadata.mbWorkId || null,
              originRead: metadata.originRead === true,
              releaseCountry: metadata.releaseCountry || null,
              originalYear: metadata.originalYear || null,
              lyricsLanguage: metadata.lyricsLanguage || null,
              label: metadata.label || null,
              labels: Array.isArray(metadata.labels) ? metadata.labels : [],
              releaseDate: metadata.releaseDate || null,
              originalDate: metadata.originalDate || null,
              media: metadata.media || null,
              catalogNumber: metadata.catalogNumber || null,
              barcode: metadata.barcode || null,
              releaseStatus: metadata.releaseStatus || null,
              copyright: metadata.copyright || null,
              discSubtitle: metadata.discSubtitle || null,
              explicit: typeof metadata.explicit === 'boolean' ? metadata.explicit : null,
              rawUrls: metadata.rawUrls || null,
              artHash: metadata.artHash,
              artworkVersion: metadata.artworkVersion,
              fileMtime: item.mtime ?? null,
              fileSize: item.size ?? null,
            });

            // If a re-tag changed the cover, the previous hash may now be
            // orphaned — queue it for a refcount check after the batch.
            if (item.knownArtHash && metadata.artHash !== undefined && item.knownArtHash !== metadata.artHash) {
              displacedArtHashes.add(item.knownArtHash);
            }

            // Tag-derived multi-role credits (composer, conductor, remixer,
            // producer, etc.). DELETE-then-INSERT is scoped to source='tag'
            // inside setTrackCredits so any future MB-sourced rows survive.
            if (Array.isArray(metadata.credits)) {
              // The row's own id: a moved track keeps its old one (#78).
              try { await setTrackCredits(savedTrackId, metadata.credits); } catch (e) {
                console.warn(`[Scanner] Failed to write credits for ${nameStr}:`, e);
              }
            }

            if (!metadata.genre || metadata.genre.length === 0) {
              logScanner(`[Scanner] No genre found for "${nameStr}". Hop-cost logic will be restricted.`);
            }
          } else if (!isShuttingDown()) {
            // A job the shutdown ended is no verdict on the file: the next walk reads it again.
            console.warn(`Failed to parse metadata for ${nameStr}: ${result.error}`);
            errorCount++;
            await recordUnparsedTrack({ path: dbPath, title: nameStr, fileMtime: item.mtime ?? null, fileSize: item.size ?? null });
          }
        } catch (err) {
          if (!isShuttingDown()) {
            console.warn(`Failed metadata processing for ${nameStr}`, err);
            errorCount++;
            await recordUnparsedTrack({ path: dbPath, title: nameStr, fileMtime: item.mtime ?? null, fileSize: item.size ?? null });
          }
        } finally {
          activeMap.delete(i);
          scanStatus.activeFiles = Array.from(activeMap.values());
          scanStatus.activeWorkers = pool.getActiveCount();
          broadcastScanStatus();
        }
      }
    } finally {
      activeLoops--;
    }
  };

  const updateConcurrency = (newLimit: number) => {
    currentConcurrency = newLimit;
    pool.resize(newLimit);
    while (!isShuttingDown() && activeLoops < currentConcurrency && index < total) {
      const p = runWorkerLoop();
      activePromises.add(p);
      p.finally(() => activePromises.delete(p));
    }
  };

  const onSettingsChanged = async () => {
    if (!orchestrationActive) return;
    try {
      const newLimitConf = await getScannerConcurrency();
      const newLimit = Math.min(newLimitConf, total);
      if (newLimit !== currentConcurrency) {
        logScanner(`[Scanner] Dynamically scaling metadata concurrency ${currentConcurrency} -> ${newLimit}`);
        updateConcurrency(newLimit);
      }
    } catch { /* ignore */ }
  };

  settingsEmitter.on('concurrencyChanged', onSettingsChanged);
  updateConcurrency(currentConcurrency);

  // Stopping the server leaves the rest of the list for the next run.
  while ((index < total && !isShuttingDown()) || activePromises.size > 0) {
    await new Promise(r => setTimeout(r, 100));
  }

  orchestrationActive = false;
  settingsEmitter.off('concurrencyChanged', onSettingsChanged);
  pool.terminate();

  // Remove encoded art for covers displaced by a re-tag, but only if no other
  // track still references the hash (album-shared art stays).
  if (displacedArtHashes.size > 0) {
    try {
      await cleanupOrphanArt(displacedArtHashes, async (h) => (await countTracksByArtHash(h)) > 0);
    } catch (e) {
      console.warn('[Scanner] Orphan art cleanup failed:', e);
    }
  }

  const duration = ((Date.now() - startTime) / 1000).toFixed(1);
  logScanner(`[Scanner] Phase: metadata - Duration: ${duration}s, Errors: ${errorCount}`);
  // New or changed genre tags: map them shortly after (debounced, incremental).
  if (total > 0) void import('../services/genreTaxonomy').then(m => m.scheduleTagMapping()).catch(() => {});
  // New or changed label values: rebuild their label credits.
  if (total > 0) void import('../services/labelCatalogue.service').then(m => m.scheduleLabelSync()).catch(() => {});
}

// ─── Phase 3: Parallel audio analysis (ffmpeg + Essentia) ────────────

async function getAnalysisConcurrency(): Promise<number> {
  try {
    const { getSystemSetting } = await import('../database');
    const setting = await getSystemSetting('audioAnalysisCpu');
    return analysisWorkerCount(setting);
  } catch {
    return analysisWorkerCount('Balanced');
  }
}

async function processAnalysisBatch(tracks: { id: string; filePath: Buffer; title: string; artist?: string | null; duration?: number | null }[], concurrency: number): Promise<void> {
  const startTime = Date.now();
  let errorCount = 0;
  let featuresWritten = 0;
  const { settingsEmitter } = await import('../state');
  let index = 0;
  const total = tracks.length;

  let currentConcurrency = Math.min(concurrency, total);
  const pool = new ChildProcessPool(workerScript('analyzeTrack'), currentConcurrency, undefined, 'analyzer');
  await pool.init();

  let activeLoops = 0;
  let orchestrationActive = true;
  const activePromises = new Set<Promise<void>>();
  const activeMap = new Map<number, string>();

  const runWorkerLoop = async () => {
    activeLoops++;
    try {
      while (orchestrationActive && !isShuttingDown() && activeLoops <= currentConcurrency && index < total) {
        const i = index++;
        if (i >= total) break;

        const track = tracks[i];
        const displayName = track.artist ? `${track.artist} - ${track.title}` : track.title;
        
        activeMap.set(i, displayName);
        scanStatus.activeFiles = Array.from(activeMap.values());
        scanStatus.currentFile = displayName;
        scanStatus.scannedFiles++;
        try {
          const jobPromise = pool.runJob({
            id: track.id,
            label: displayName,
            payload: {
              id: track.id,
              filePathBase64: track.filePath.toString('base64'),
              title: track.title,
              artist: track.artist || null,
              durationSeconds: track.duration ?? null
            }
          });

          scanStatus.activeWorkers = pool.getWorkerCount();
          broadcastScanStatus();

          const result = await jobPromise;

          if (result.audioFeatures) {
            try {
              const { correctedDuration } = await addTrackFeatures(result.id, result.audioFeatures);
              featuresWritten++;
              if (correctedDuration) {
                const from = correctedDuration.from == null ? 'none' : `${correctedDuration.from.toFixed(1)} s`;
                console.log(`[Analysis] Corrected length trackId=${track.id} title="${track.title}" from=${from} to=${correctedDuration.to.toFixed(1)} s (the file's header misstates it)`);
              }
              if (result.audioFeatures.is_simulated) {
                const decodedPath = track.filePath.toString('utf8');
                console.warn(`[Analysis] Stored simulated features trackId=${track.id} title="${track.title}" artist="${track.artist || ''}" filePath="${decodedPath}"`);
              }
            } catch (err) {
              console.warn(`[Analysis] DB write failed for track ${result.id}:`, err);
            }
          } else if (result.error && !isShuttingDown()) {
            // A job the shutdown ended stores nothing; the next run picks the track up.
            console.warn(`[Analysis] Failed for "${track.title || result.id}": ${result.error}`);
            errorCount++;
          }
        } catch (err) {
          console.error(`[Analysis] Job failed for "${track.title}":`, err);
          errorCount++;
        } finally {
          activeMap.delete(i);
          scanStatus.activeFiles = Array.from(activeMap.values());
          scanStatus.activeWorkers = pool.getWorkerCount();
          broadcastScanStatus();
        }
      }
    } finally {
      activeLoops--;
    }
  };

  const updateConcurrency = (newLimit: number) => {
    currentConcurrency = newLimit;
    pool.resize(newLimit);
    while (!isShuttingDown() && activeLoops < currentConcurrency && index < total) {
      const p = runWorkerLoop();
      activePromises.add(p);
      p.finally(() => activePromises.delete(p));
    }
  };

  const onSettingsChanged = async () => {
    if (!orchestrationActive) return;
    try {
      const newLimitConf = await getAnalysisConcurrency();
      const newLimit = Math.min(newLimitConf, total);
      if (newLimit !== currentConcurrency) {
        logAnalyzer(`[Analysis] Dynamically scaling worker concurrency ${currentConcurrency} -> ${newLimit}`);
        updateConcurrency(newLimit);
      }
    } catch { /* ignore */ }
  };

  settingsEmitter.on('concurrencyChanged', onSettingsChanged);
  updateConcurrency(currentConcurrency);

  // Stopping the server leaves the rest of the list for the next run.
  while ((index < total && !isShuttingDown()) || activePromises.size > 0) {
    await new Promise(r => setTimeout(r, 100));
  }

  orchestrationActive = false;
  settingsEmitter.off('concurrencyChanged', onSettingsChanged);
  pool.terminate();

  // Single chokepoint for every analysis path (scan, standalone /analyze,
  // simulated re-analysis, future workers): refresh the per-artist audio
  // profiles MV so "similar artists" reflects the new vectors. Fire-and-forget;
  // errors are logged internally. Skipped when nothing was written.
  if (featuresWritten > 0) void refreshArtistAudioProfiles();
}

// Loudness (EBU R128) backfill. Mirrors processAnalysisBatch's dynamic worker
// loop + concurrencyChanged scaling + scan-status progress, but runs the ffmpeg
// measurement in-process (ffmpeg is its own binary — no worker/pool subsystem).
// Shares the audioAnalysisCpu concurrency knob; callers run it AFTER the feature
// batch so two full-file decode workloads don't contend for cores.
async function processLoudnessBatch(tracks: { id: string; filePath: Buffer; title: string; artist?: string | null }[], concurrency: number): Promise<void> {
  const { settingsEmitter } = await import('../state');
  let index = 0;
  const total = tracks.length;
  let currentConcurrency = Math.max(1, Math.min(concurrency, total));
  let activeLoops = 0;
  let orchestrationActive = true;
  const activePromises = new Set<Promise<void>>();
  const activeMap = new Map<number, string>();

  const runWorkerLoop = async () => {
    activeLoops++;
    try {
      while (orchestrationActive && !isShuttingDown() && activeLoops <= currentConcurrency && index < total) {
        const i = index++;
        if (i >= total) break;
        const track = tracks[i];
        const displayName = track.artist ? `${track.artist} - ${track.title}` : track.title;
        activeMap.set(i, displayName);
        scanStatus.activeFiles = Array.from(activeMap.values());
        scanStatus.currentFile = displayName;
        scanStatus.scannedFiles++;
        scanStatus.activeWorkers = activeMap.size;
        broadcastScanStatus();
        try {
          const waveform = new WaveformBuilder();
          const result = await measureLoudness(track.filePath.toString('utf8'), chunk => waveform.add(chunk));
          // (null, null) records a failure sentinel so it isn't retried forever,
          // but a measurement the shutdown killed is measured again next time.
          if (result || !isShuttingDown()) {
            await setTrackLoudness(track.id, result?.lufs ?? null, result?.truePeakDbfs ?? null);
          }
          // A failed read is left to the waveform's own background work.
          if (result) await keepWaveform(track.id, waveform.finish());
        } catch (err) {
          console.error(`[Loudness] batch job failed for "${track.title}":`, err);
        } finally {
          activeMap.delete(i);
          scanStatus.activeFiles = Array.from(activeMap.values());
          scanStatus.activeWorkers = activeMap.size;
          broadcastScanStatus();
        }
      }
    } finally {
      activeLoops--;
    }
  };

  const updateConcurrency = (newLimit: number) => {
    currentConcurrency = newLimit;
    while (!isShuttingDown() && activeLoops < currentConcurrency && index < total) {
      const p = runWorkerLoop();
      activePromises.add(p);
      p.finally(() => activePromises.delete(p));
    }
  };

  const onSettingsChanged = async () => {
    if (!orchestrationActive) return;
    try {
      const newLimit = Math.min(await getAnalysisConcurrency(), total);
      if (newLimit !== currentConcurrency) {
        logLoudness(`[Loudness] Dynamically scaling concurrency ${currentConcurrency} -> ${newLimit}`);
        updateConcurrency(newLimit);
      }
    } catch { /* ignore */ }
  };

  settingsEmitter.on('concurrencyChanged', onSettingsChanged);
  updateConcurrency(currentConcurrency);

  // Stopping the server leaves the rest of the list for the next run.
  while ((index < total && !isShuttingDown()) || activePromises.size > 0) {
    await new Promise(r => setTimeout(r, 100));
  }

  orchestrationActive = false;
  settingsEmitter.off('concurrencyChanged', onSettingsChanged);
}

// ─── Shared scan lifecycle helpers ────────────────────────────────────

function resetScanStatus(libraryChanged = false) {
  scanStatus.isScanning = false;
  scanStatus.phase = 'idle';
  scanStatus.currentFile = '';
  scanStatus.activeFiles = [];
  scanStatus.activeWorkers = 0;
  scanStatus.libraryChanged = libraryChanged;
  broadcastScanStatus(true);
}

// ─── API Endpoints ────────────────────────────────────────────────────

// Add a mapped folder
router.post('/add', requireAdmin, async (req, res) => {
  const { path: dirPath, name } = req.body;
  if (!dirPath || typeof dirPath !== 'string') {
    return res.status(400).json({ error: 'Missing absolute path parameter' });
  }
  const problem = await libraryFolderProblem(dirPath);
  if (problem) return res.status(400).json({ error: problem });
  try {
    const added = await addDirectory(dirPath, typeof name === 'string' ? name : null);
    res.json({ status: 'added', name: added.name });
  } catch (error) {
    console.error('Add mapping error:', error);
    res.status(500).json({ error: 'Failed to add directory mapping' });
  }
});

// Name a mapped folder (a blank name goes back to the folder's own name).
router.post('/rename', requireAdmin, async (req, res) => {
  const { path: dirPath, name } = req.body;
  if (!dirPath || typeof dirPath !== 'string') {
    return res.status(400).json({ error: 'Missing absolute path parameter' });
  }
  if (name !== null && name !== undefined && typeof name !== 'string') {
    return res.status(400).json({ error: 'The name must be text' });
  }
  try {
    if (!(await renameDirectory(dirPath, name))) return res.status(404).json({ error: 'That folder isn\'t mapped' });
    res.json({ status: 'renamed' });
  } catch (error) {
    console.error('Rename folder error:', error);
    res.status(500).json({ error: 'Failed to rename the folder' });
  }
});

// Trigger library scan (walk → metadata → analysis, all in one)
router.post('/scan', requireAdmin, async (req, res) => {
  logScanner('Scan Request Received. Body:', JSON.stringify(req.body));
  const { path: dirPath } = req.body;
  if (!dirPath || typeof dirPath !== 'string') {
    return res.status(400).json({ error: 'Missing absolute path parameter in body' });
  }

  const problem = await libraryFolderProblem(dirPath);
  if (problem) return res.status(400).json({ error: problem });

  if (scanStatus.isScanning) {
    return res.status(400).json({ error: 'Scan already in progress' });
  }

  let walkResult: { added: number; removed: number; moved: number; removalSkipped?: RemovalSkipReason | 'unreadable-paths' } | null = null;
  try {
    scanStatus.isScanning = true;
    scanStatus.scannedFiles = 0;
    scanStatus.totalFiles = 0;
    scanStatus.activeFiles = [];
    scanStatus.activeWorkers = 0;
    scanStatus.phase = 'walk';
    scanStatus.currentFile = `Walking ${path.basename(dirPath)}...`;
    broadcastScanStatus(true);

    await addDirectory(dirPath);

    logScanner(`[Scan] Starting scan for: ${dirPath}`);
    walkResult = await runSyncWalk(dirPath);
    logScanner(`[Scan] Completed for ${dirPath}: ${walkResult.added} added, ${walkResult.removed} removed, ${walkResult.moved} moved`);

    const skipNote = walkResult.removalSkipped
      ? ` Some missing tracks were kept because their folders could not be read (${walkResult.removalSkipped}).`
      : '';
    res.json({ 
      status: 'completed', 
      added: walkResult.added, 
      removed: walkResult.removed,
      moved: walkResult.moved,
      removalSkipped: walkResult.removalSkipped ?? null,
      message: (walkResult.added > 0 || walkResult.removed > 0 || walkResult.moved > 0
        ? `Added ${walkResult.added} tracks, removed ${walkResult.removed} stale`
          + (walkResult.moved > 0 ? `, kept ${walkResult.moved} moved or renamed` : '')
        : 'No changes detected') + skipNote
    });
  } catch (error) {
    console.error('Scan init error:', error);
    res.status(500).json({ error: 'Failed to complete scan' });
  } finally {
    resetScanStatus(walkResult ? (walkResult.added > 0 || walkResult.removed > 0) : false);
  }
});

/** Title, artist, album and length of a new file, to tell whether it is a moved track (#78). */
async function readTagsForMoveCheck(file: NewFile) {
  const metadata = await parseAudioFile(Buffer.from(file.path, 'base64').toString('utf8'), { duration: false, skipCovers: true });
  return {
    title: metadata.common.title ?? null,
    artist: metadata.common.artist ?? metadata.common.albumartist ?? null,
    album: metadata.common.album ?? null,
    duration: typeof metadata.format.duration === 'number' ? metadata.format.duration : null,
  };
}

// ─── Sync Walk: diff disk vs DB, remove stale, scan new ───────────────
// Exported so the auto-walk scheduler in server/index.ts can reuse it.
type SyncWalkResult = { removed: number; added: number; moved: number; removalSkipped?: RemovalSkipReason | 'unreadable-paths' };

export async function runSyncWalk(dirPath: string, options: { unattended?: boolean } = {}): Promise<SyncWalkResult> {
  // Listed until the walk finishes, so a restart walks this folder again
  // (libraryResume.ts). A walk cut short by shutdown or an error stays listed.
  await markWalkPending(dirPath, true);
  const result = await syncWalk(dirPath, options);
  if (!isShuttingDown()) await markWalkPending(dirPath, false);
  return result;
}

async function syncWalk(dirPath: string, options: { unattended?: boolean }): Promise<SyncWalkResult> {
  const totalStartTime = Date.now();
  const dirBuf = Buffer.from(dirPath, 'utf8');

  // ── Walk ──
  const walkStartTime = Date.now();
  const walk = await walkAudioFiles(dirBuf);
  const walkedFiles: WalkedFile[] = walk.files;
  if (walk.failures.length > 0) {
    // Always logged: an incomplete walk is what used to delete libraries.
    const sample = walk.failures.slice(0, 3).map((f) => `${f.op} ${f.code} ${f.path}`).join('; ');
    console.warn(`[Scanner] Walk of ${dirPath} could not read ${walk.failures.length} path(s): ${sample}${walk.failures.length > 3 ? '; …' : ''}`);
  }
  logScanner(`[Scanner] Phase: walk - Duration: ${((Date.now() - walkStartTime) / 1000).toFixed(1)}s`);
  const diskPaths = new Set(walkedFiles.map(f => f.buf.toString('base64')));

  // ── Diff against DB ──
  // One query gives us both the known paths and their stored mtime + art hash.
  const existingMeta = await getPathsWithMeta(); // Map<base64, { mtime, artHash }>

  const stalePaths: string[] = [];
  let knownCount = 0;
  for (const existingPath of existingMeta.keys()) {
    // Only consider tracks that belong to this directory (byte-level prefix check)
    const fileBuf = Buffer.from(existingPath, 'base64');
    const prefixMatches = fileBuf.length >= dirBuf.length &&
      fileBuf.slice(0, dirBuf.length).equals(dirBuf);
    const atBoundary = fileBuf.length === dirBuf.length || fileBuf[dirBuf.length] === 0x2F;
    if (!prefixMatches || !atBoundary) continue;
    knownCount++;

    // If this path is no longer on disk, mark for removal
    if (!diskPaths.has(existingPath)) {
      stalePaths.push(existingPath);
    }
  }

  // Deleting a track cascades to its playlist entries, loves, play stats and
  // audio features, and nothing restores them if the file reappears — so only
  // remove on positive evidence. Tracks under a path the walk could not read
  // are held; the rest must also pass decideStaleRemoval.
  const allStalePaths = stalePaths.splice(0);
  const { removable, held } = partitionStaleByFailures(
    allStalePaths.map((b64) => Buffer.from(b64, 'base64')),
    walk.failures,
  );
  stalePaths.push(...removable.map((buf) => buf.toString('base64')));
  if (held.length > 0) {
    console.warn(`[Scanner] Keeping ${held.length} missing track(s) under unreadable path(s) in ${dirPath}; they will be checked again on the next walk.`);
  }

  // Moved or renamed files (#78): a missing track whose file turns up under a
  // new path in this walk keeps its row, id, playlist entries, likes, history
  // and analysis. Only one-to-one matches (moveDetection.ts); the rest is
  // removed and added as before.
  let movedCount = 0;
  if (stalePaths.length > 0) {
    const freshFiles: NewFile[] = walkedFiles
      .filter((f) => !existingMeta.has(f.buf.toString('base64')) && typeof f.size === 'number' && typeof f.mtime === 'number')
      .map((f) => ({ path: f.buf.toString('base64'), size: f.size as number, mtime: f.mtime as number }));
    if (freshFiles.length > 0) {
      try {
        const missing = await getTracksForMoveMatching(stalePaths);
        const moves = await detectMoves(missing, freshFiles, readTagsForMoveCheck);
        const applied = await moveTrackPaths(moves.map((move) => ({
          from: move.from,
          to: move.to,
          size: move.size,
          // Same file: its modified time. Same song: keep the old one, so the
          // file is re-read below (its other tags or cover may differ).
          mtime: move.by === 'same-file' ? move.mtime : null,
        })));
        const appliedFrom = new Set(applied.map((move) => move.from));
        for (const move of moves) {
          if (!appliedFrom.has(move.from)) continue;
          const before = existingMeta.get(move.from);
          existingMeta.delete(move.from);
          existingMeta.set(move.to, {
            mtime: move.by === 'same-file' ? move.mtime : (before?.mtime ?? null),
            artHash: before?.artHash ?? null,
            needsReparse: move.by === 'same-song' || (before?.needsReparse ?? false),
          });
        }
        const remaining = stalePaths.filter((p) => !appliedFrom.has(p));
        stalePaths.length = 0;
        stalePaths.push(...remaining);
        movedCount = applied.length;
        if (movedCount > 0) {
          const bySong = moves.filter((move) => move.by === 'same-song' && appliedFrom.has(move.from)).length;
          // Not behind LOG_SCANNER: it is the other side of a removal.
          console.log(`[Scanner] Kept ${movedCount} moved or renamed track(s) in ${dirPath} with their playlists, likes and history`
            + ` (${movedCount - bySong} by size and date, ${bySong} by size and tags)`);
        }
      } catch (e) {
        // Moving is a kindness: if it fails, the walk goes on as before.
        console.warn('[Scanner] Move detection failed; missing tracks are handled as before:', e);
      }
    }
  }
  const removal = decideStaleRemoval({
    staleCount: stalePaths.length,
    knownCount,
    walkedCount: walkedFiles.length,
    unattended: options.unattended === true,
  });
  let removedCount = 0;
  let removalSkipped: RemovalSkipReason | 'unreadable-paths' | undefined = held.length > 0 ? 'unreadable-paths' : undefined;
  if (stalePaths.length > 0 && !removal.remove) {
    removalSkipped = removal.reason;
    console.warn(`[Scanner] NOT removing ${stalePaths.length} missing track(s) from ${dirPath}: ${removal.reason} — ${removal.detail}. `
      + (removal.reason === 'too-many'
        ? 'If the library was reorganised, run a manual scan to remove them.'
        : 'Check the library is mounted; they will be removed by a later walk if they are really gone.'));
  }

  // Remove stale DB entries (collect their art hashes first so we can clean up
  // any now-orphaned encoded covers afterwards).
  if (stalePaths.length > 0 && removal.remove) {
    removedCount = stalePaths.length;
    const staleArtHashes = new Set<string>();
    for (const p of stalePaths) {
      const h = existingMeta.get(p)?.artHash;
      if (h) staleArtHashes.add(h);
    }

    // Not behind LOG_SCANNER: a removal destroys user data, so it is always on record.
    console.log(`[Scanner] Removing ${stalePaths.length} stale track(s) from ${dirPath} (${knownCount} known, ${walkedFiles.length} on disk)`);
    await deleteTracksByPaths(stalePaths);
    // Clean up any albums/artists/genres that now have zero tracks
    const purged = await purgeOrphanedEntities();
    if (purged.albums > 0 || purged.artists > 0 || purged.genres > 0) {
      logScanner(`[Scanner] Purged orphans after stale removal: ${purged.albums} albums, ${purged.artists} artists, ${purged.genres} genres`);
    }
    if (staleArtHashes.size > 0) {
      try {
        await cleanupOrphanArt(staleArtHashes, async (h) => (await countTracksByArtHash(h)) > 0);
      } catch (e) {
        console.warn('[Scanner] Orphan art cleanup after stale removal failed:', e);
      }
    }
    await publishApiV1LibraryRevision({ source: 'syncWalk', added: 0, removed: stalePaths.length });
  }

  // New files, plus existing files whose mtime changed (re-tagged / replaced).
  // A stored mtime of null is a pre-feature row — treat as unchanged here and
  // let "Refresh metadata" backfill it, rather than reprocessing the whole
  // library on the first scan after upgrade.
  const itemsToProcess: ScanItem[] = [];
  for (const f of walkedFiles) {
    const b64 = f.buf.toString('base64');
    const meta = existingMeta.get(b64);
    if (!meta) {
      itemsToProcess.push({ buf: f.buf, mtime: f.mtime, size: f.size, knownArtHash: null });
    } else if (meta.mtime != null && meta.mtime !== f.mtime) {
      itemsToProcess.push({ buf: f.buf, mtime: f.mtime, size: f.size, knownArtHash: meta.artHash });
    } else if (meta.needsReparse) {
      // Never-parsed row (format IS NULL): re-attempt regardless of mtime so a
      // transient failure (file scanned mid-copy, cover sharp couldn't decode)
      // self-heals on the next walk.
      itemsToProcess.push({ buf: f.buf, mtime: f.mtime, size: f.size, knownArtHash: meta.artHash });
    }
  }

  // Backfill file_size for rows that predate the column (cheap stat-only pass;
  // a no-op once every on-disk track has a size). Runs even when there are no
  // metadata changes so an existing library gets sizes on the next scan.
  try {
    const { backfillTrackFileSizes } = await import('../database');
    const filled = await backfillTrackFileSizes();
    if (filled > 0) logScanner(`[Scanner] Backfilled file_size for ${filled} track(s)`);
  } catch (e) {
    console.warn('[Scanner] file_size backfill failed:', e);
  }

  if (itemsToProcess.length === 0 && removedCount === 0) {
    if (movedCount === 0) logScanner(`[Scanner] No changes detected in ${dirPath}`);
    return { removed: 0, added: 0, moved: movedCount, removalSkipped };
  }

  if (itemsToProcess.length > 0) {
    // ── Metadata (also encodes/updates artwork) ──
    scanStatus.phase = 'metadata';
    scanStatus.totalFiles = itemsToProcess.length;
    scanStatus.scannedFiles = 0;
    scanStatus.currentFile = '';
    broadcastScanStatus(true);
    const metadataConcurrency = await getScannerConcurrency();
    await processMetadataBatch(itemsToProcess, metadataConcurrency);
    logScanner(`[Scanner] Metadata phase complete: ${itemsToProcess.length} new/changed file(s)`);
    await publishApiV1LibraryRevision({ source: 'syncWalk', added: itemsToProcess.length, removed: 0 });

    // ── Analysis ──
    const tracksNeedingAnalysis = await getTracksWithoutFeatures();
    const analysisModelsReady = tracksNeedingAnalysis.length > 0
      ? await areAnalysisModelsReady()
      : false;
    if (tracksNeedingAnalysis.length > 0 && analysisModelsReady) {
      scanStatus.phase = 'analysis';
      scanStatus.totalFiles = tracksNeedingAnalysis.length;
      scanStatus.scannedFiles = 0;
      scanStatus.currentFile = '';
      broadcastScanStatus(true);
      const concurrency = await getAnalysisConcurrency();
      await processAnalysisBatch(tracksNeedingAnalysis, concurrency);
      logAnalyzer(`[Scanner] Analysis phase complete: ${tracksNeedingAnalysis.length} track(s) analyzed`);
    } else if (tracksNeedingAnalysis.length > 0) {
      logAnalyzer(`[Scanner] Analysis deferred for ${tracksNeedingAnalysis.length} track(s): ML models are not ready`);
      // A first scan often runs while the models are still downloading.
      whenModelsReady(resumeLibraryWorkWhenIdle);
    }

    // ── Loudness (EBU R128) — after features so two full-decode passes don't contend.
    // Skipped in 'lazy' mode (tracks are measured on play instead). ──
    const loudnessMode = (await getSystemSetting('loudnessComputeMode')) || 'both';
    if (loudnessMode === 'full' || loudnessMode === 'both') {
      const tracksNeedingLoudness = await getTracksWithoutLoudness();
      if (tracksNeedingLoudness.length > 0) {
        scanStatus.phase = 'loudness';
        scanStatus.totalFiles = tracksNeedingLoudness.length;
        scanStatus.scannedFiles = 0;
        scanStatus.currentFile = '';
        broadcastScanStatus(true);
        await processLoudnessBatch(tracksNeedingLoudness, await getAnalysisConcurrency());
        logLoudness(`[Scanner] Loudness phase complete: ${tracksNeedingLoudness.length} track(s) measured`);
      }
    }
  }

  // Fill in pictures for any newly-added artists (and backfill the rest), bounded
  // and throttled. No-ops when no metadata provider is configured — library is
  // canon, and no provider simply means initials in the Artists grid.
  if (itemsToProcess.length > 0) {
    await alignArtistMbidsWithTracks();
    // Pictures after the split, so joined credits it removes aren't looked up.
    void runArtistCreditSplitInBackground().then(enrichArtistImagesInBackground);
    void import('../services/artistCollabEnrichment.service').then(m => m.scheduleCollabBackfill());
    void import('../services/waveform.service').then(m => m.scheduleWaveformBackfill());
  }

  const totalDuration = ((Date.now() - totalStartTime) / 1000).toFixed(1);
  logScanner(`[Scanner] Sync walk complete for ${dirPath}: ~${itemsToProcess.length} processed, -${removedCount} removed (Total: ${totalDuration}s)`);
  return { removed: removedCount, added: itemsToProcess.length, moved: movedCount, removalSkipped };
}

async function markWalkPending(dirPath: string, pending: boolean): Promise<void> {
  try {
    await setSystemSetting(WALK_PENDING_SETTING, withPendingWalk(await getSystemSetting(WALK_PENDING_SETTING), dirPath, pending));
  } catch (e: any) {
    console.warn(`[Scanner] Could not note the walk of ${dirPath} for a restart: ${e?.message || e}`);
  }
}

/**
 * After a start, and once models that failed to download at start are there:
 * finishes what a restart cut short or what waited for the models. Walks the
 * folders whose walk didn't finish, then analyses and measures the tracks
 * still without features or loudness, the same work a scan ends with. Does
 * nothing when nothing is left or a scan is already running.
 */
let resumeWaiting = false;

/**
 * resumeLibraryWork once no scan is running (checked every 10 s): work that
 * becomes possible during a scan, such as analysis waiting for the models,
 * starts when that scan ends instead of being dropped.
 */
export function resumeLibraryWorkWhenIdle(): void {
  if (resumeWaiting) return;
  resumeWaiting = true;
  const attempt = () => {
    if (isShuttingDown()) { resumeWaiting = false; return; }
    if (scanStatus.isScanning) { setTimeout(attempt, 10_000).unref(); return; }
    resumeWaiting = false;
    resumeLibraryWork().catch(err => console.error('[Scanner] Picking up unfinished work failed:', err?.message || err));
  };
  attempt();
}

export async function resumeLibraryWork(): Promise<void> {
  if (scanStatus.isScanning || isShuttingDown()) return;
  const walks = walksToResume(await getSystemSetting(WALK_PENDING_SETTING), await getDirectories());
  const loudnessMode = (await getSystemSetting('loudnessComputeMode')) || 'both';
  const loudnessOn = loudnessMode === 'full' || loudnessMode === 'both';
  const modelsReady = await areAnalysisModelsReady();
  const analysis = modelsReady ? (await getTracksWithoutFeatures()).length : 0;
  const loudness = loudnessOn ? (await getTracksWithoutLoudness()).length : 0;
  if (walks.length === 0 && analysis === 0 && loudness === 0) return;
  if (scanStatus.isScanning) return;

  console.log(`[Scanner] Picking up unfinished work: ${walks.length} folder walk(s), ${analysis} track(s) to analyse, ${loudness} to measure`);
  scanStatus.isScanning = true;
  scanStatus.phase = 'walk';
  scanStatus.scannedFiles = 0;
  scanStatus.totalFiles = 0;
  scanStatus.activeFiles = [];
  scanStatus.activeWorkers = 0;
  broadcastScanStatus(true);
  let changed = false;
  try {
    // Unattended, as the auto-walk: capped on how much it may remove.
    for (const dir of walks) {
      if (isShuttingDown()) return;
      const result = await runSyncWalk(dir, { unattended: true });
      changed = changed || result.added > 0 || result.removed > 0;
    }
    // What the walks left (they analyse only what they read themselves).
    const tracks = modelsReady && !isShuttingDown() ? await getTracksWithoutFeatures() : [];
    if (tracks.length > 0) {
      scanStatus.phase = 'analysis';
      scanStatus.totalFiles = tracks.length;
      scanStatus.scannedFiles = 0;
      broadcastScanStatus(true);
      await processAnalysisBatch(tracks, await getAnalysisConcurrency());
    }
    const unmeasured = loudnessOn && !isShuttingDown() ? await getTracksWithoutLoudness() : [];
    if (unmeasured.length > 0) {
      scanStatus.phase = 'loudness';
      scanStatus.totalFiles = unmeasured.length;
      scanStatus.scannedFiles = 0;
      broadcastScanStatus(true);
      await processLoudnessBatch(unmeasured, await getAnalysisConcurrency());
    }
    if (!isShuttingDown()) console.log('[Scanner] Unfinished work is done');
  } catch (e: any) {
    console.error('[Scanner] Picking up unfinished work failed:', e?.message || e);
  } finally {
    resetScanStatus(changed);
  }
}

// Trigger standalone analysis (no scan — analyzes tracks missing features)
// Re-reads these tracks' files, as Refresh metadata does for a folder, with
// the scan indicator showing it. Used when undoing a review decision, so the
// files decide again. Callers check that no scan is running.
export async function refreshTrackFiles(trackIds: string[]): Promise<void> {
  const { getTrackPathsByIds } = await import('../database');
  const fileBufs = await getTrackPathsByIds(trackIds);
  if (fileBufs.length === 0) return;
  scanStatus.isScanning = true;
  scanStatus.phase = 'metadata';
  scanStatus.scannedFiles = 0;
  scanStatus.totalFiles = fileBufs.length;
  scanStatus.activeFiles = [];
  scanStatus.activeWorkers = 0;
  scanStatus.currentFile = '';
  scanStatus.libraryChanged = false;
  broadcastScanStatus(true);
  try {
    const items: ScanItem[] = await Promise.all(fileBufs.map(async (buf) => {
      try {
        const st = await fs.promises.stat(buf);
        return { buf, mtime: Math.floor(st.mtimeMs), size: st.size };
      } catch {
        return { buf };
      }
    }));
    await processMetadataBatch(items, await getScannerConcurrency());
    await alignArtistMbidsWithTracks();
    await purgeOrphanedEntities();
    await runArtistCreditSplitInBackground();
    resetScanStatus(true);
    await publishApiV1LibraryRevision({ source: 'metadataRefresh' });
  } catch (error) {
    resetScanStatus(true);
    throw error;
  }
}

router.post('/refresh-metadata', async (req, res) => {
  const dirPath = req.body.path;

  if (!dirPath || typeof dirPath !== 'string') {
    return res.status(400).json({ error: 'Folder path is required' });
  }

  if (scanStatus.isScanning) {
    return res.status(400).json({ error: 'Scan already in progress' });
  }

  // Run the refresh logic asynchronously to prevent blocking the HTTP response
  // and correctly trigger the UI scanning indicator via SSE.
  (async () => {
    scanStatus.isScanning = true;
    scanStatus.phase = 'metadata';
    scanStatus.scannedFiles = 0;
    scanStatus.totalFiles = 0;
    scanStatus.activeFiles = [];
    scanStatus.activeWorkers = 0;
    scanStatus.currentFile = `Refreshing metadata for ${path.basename(dirPath)}...`;
    scanStatus.libraryChanged = false;
    broadcastScanStatus(true);
    let processedExistingFiles = false;

    try {
      const { getPathsForDirectory } = await import('../database');
      const fileBufs = await getPathsForDirectory(dirPath);

      if (fileBufs.length === 0) {
        resetScanStatus(false);
        return;
      }

      processedExistingFiles = true;
      scanStatus.totalFiles = fileBufs.length;
      scanStatus.scannedFiles = 0;
      scanStatus.currentFile = '';
      broadcastScanStatus(true);

      const metadataConcurrency = await getScannerConcurrency();

      // Re-read every file in the dir (this is also the artwork backfill path:
      // it encodes any missing covers). Stat for mtime so backfilled rows also
      // get file_mtime stamped — future incremental scans can then detect
      // re-tags on these files too.
      const refreshItems: ScanItem[] = await Promise.all(fileBufs.map(async (buf) => {
        let mtime: number | null = null;
        let size: number | null = null;
        try { const st = await fs.promises.stat(buf); mtime = Math.floor(st.mtimeMs); size = st.size; } catch { /* missing → leave null */ }
        return { buf, mtime, size };
      }));

      await processMetadataBatch(refreshItems, metadataConcurrency);
      await alignArtistMbidsWithTracks();

      const purged = await purgeOrphanedEntities();
      logScanner(`[Scanner] Purged orphaned entities after refresh: ${purged.artists} artists, ${purged.albums} albums, ${purged.genres} genres`);

      resetScanStatus(true);
      await publishApiV1LibraryRevision({ source: 'metadataRefresh' });

      // Backfill artist pictures for the whole library (no-op without a provider),
      // after the split so joined credits it removes aren't looked up.
      void runArtistCreditSplitInBackground().then(enrichArtistImagesInBackground);

    } catch (error: any) {
      resetScanStatus(processedExistingFiles);
      console.error('[Refresh Metadata Error]', error);
    }
  })();

  return res.status(202).json({ message: 'Refresh metadata accepted' });
});

// Admin-only visibility into fallback analysis. File paths are local server paths,
// so keep this behind requireAdmin even though the settings UI is admin-only too.
router.get('/analyze/simulated', requireAdmin, async (req, res) => {
  try {
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
    const tracks = await getSimulatedFeatureTracks(limit);
    res.json({ tracks, count: tracks.length });
  } catch (error) {
    console.error('[Analysis] Failed to list simulated tracks:', error);
    res.status(500).json({ error: 'Failed to list simulated tracks' });
  }
});

// Trigger standalone analysis (no scan — analyzes tracks missing features)
router.post('/analyze', async (req, res) => {
  if (scanStatus.isScanning) {
    return res.status(400).json({ 
      error: 'A scan or analysis is already in progress',
      phase: scanStatus.phase,
      detail: `Currently in ${scanStatus.phase} phase. Please wait for it to complete.`
    });
  }

  if (!await areAnalysisModelsReady()) {
    return res.status(409).json({
      error: 'Audio analysis models are not ready.',
      detail: 'Download the analysis models (Settings → Library) before starting analysis.',
    });
  }

  const force = req.body?.force === true;
  const simulatedOnly = req.body?.simulatedOnly === true;

  try {
    let tracksToAnalyze: { id: string; filePath: Buffer; title: string; artist?: string | null; duration?: number | null }[];

    if (simulatedOnly) {
      tracksToAnalyze = await getTracksWithSimulatedFeatures();
    } else if (force) {
      // Re-analyze ALL tracks (e.g., after Essentia upgrade)
      const { initDB } = await import('../database');
      const db = await initDB();
      const dbRes = await db.query('SELECT t.id, t.path, t.title, t.artist, t.duration FROM tracks t ORDER BY t.title');
      tracksToAnalyze = dbRes.rows.map((r: any) => ({
        id: r.id,
        filePath: Buffer.from(r.path, 'base64'),
        title: r.title,
        artist: r.artist || null,
        duration: r.duration ?? null,
      }));
    } else {
      tracksToAnalyze = await getTracksWithoutFeatures();
    }

    if (tracksToAnalyze.length === 0) {
      const message = simulatedOnly
        ? 'No simulated fallback tracks need re-analysis'
        : 'All tracks already have audio features';
      return res.json({ status: 'completed', message, count: 0 });
    }

    scanStatus.isScanning = true;
    scanStatus.phase = 'analysis';
    scanStatus.totalFiles = tracksToAnalyze.length;
    scanStatus.scannedFiles = 0;
    scanStatus.activeFiles = [];
    scanStatus.activeWorkers = 0;
    scanStatus.currentFile = '';
    broadcastScanStatus(true);

    const concurrency = await getAnalysisConcurrency();
    await processAnalysisBatch(tracksToAnalyze, concurrency);
    logAnalyzer(`[Analysis] Standalone analysis complete: ${tracksToAnalyze.length} tracks`);

    res.json({ status: 'completed', message: `Analyzed ${tracksToAnalyze.length} tracks`, count: tracksToAnalyze.length });
  } catch (error) {
    console.error('Analysis error:', error);
    res.status(500).json({ error: 'Failed to complete analysis' });
  } finally {
    resetScanStatus();
  }
});

// Backfill loudness (EBU R128). Default: tracks never attempted. force: ALL
// tracks (re-measure). retryFailures: tracks whose prior measurement failed.
router.post('/analyze/loudness', async (req, res) => {
  if (scanStatus.isScanning) {
    return res.status(400).json({
      error: 'A scan or analysis is already in progress',
      phase: scanStatus.phase,
      detail: `Currently in ${scanStatus.phase} phase. Please wait for it to complete.`,
    });
  }

  const force = req.body?.force === true;
  const retryFailures = req.body?.retryFailures === true;

  try {
    let tracks: { id: string; filePath: Buffer; title: string; artist?: string | null }[];
    if (force) {
      const { initDB } = await import('../database');
      const db = await initDB();
      const dbRes = await db.query('SELECT t.id, t.path, t.title, t.artist FROM tracks t ORDER BY t.title');
      tracks = dbRes.rows.map((r: any) => ({ id: r.id, filePath: Buffer.from(r.path, 'base64'), title: r.title, artist: r.artist || null }));
    } else if (retryFailures) {
      tracks = await getTracksWithFailedLoudness();
    } else {
      tracks = await getTracksWithoutLoudness();
    }

    if (tracks.length === 0) {
      return res.json({ status: 'completed', message: 'All tracks already have loudness', count: 0 });
    }

    scanStatus.isScanning = true;
    scanStatus.phase = 'loudness';
    scanStatus.totalFiles = tracks.length;
    scanStatus.scannedFiles = 0;
    scanStatus.activeFiles = [];
    scanStatus.activeWorkers = 0;
    scanStatus.currentFile = '';
    broadcastScanStatus(true);

    await processLoudnessBatch(tracks, await getAnalysisConcurrency());
    logLoudness(`[Loudness] Standalone backfill complete: ${tracks.length} tracks`);
    res.json({ status: 'completed', message: `Measured ${tracks.length} tracks`, count: tracks.length });
  } catch (error) {
    console.error('Loudness backfill error:', error);
    res.status(500).json({ error: 'Failed to complete loudness backfill' });
  } finally {
    resetScanStatus();
  }
});

// Get analysis status (how many tracks have features vs total)
// Remove a mapped folder
router.post('/remove', requireAdmin, async (req, res) => {
  const { path: dirPath } = req.body;
  if (!dirPath || typeof dirPath !== 'string') {
    return res.status(400).json({ error: 'Missing absolute path parameter' });
  }

  try {
    // 1. Remove the directory registration first so isPathAllowed starts rejecting it immediately
    await removeDirectory(dirPath);
    // 2. Primary path-prefix deletion
    await removeTracksByDirectory(dirPath);
    // 3. Safety-net: catch any tracks missed by path-prefix matching
    const staleTracks = await purgeOrphanedTracks();
    // 4. Clean up entity rows that now have zero tracks
    const purged = await purgeOrphanedEntities();
    logScanner(`[Scanner] Removed directory ${dirPath}. Purged ${staleTracks} stale tracks, ${purged.albums} albums, ${purged.artists} artists, ${purged.genres} genres`);
    await publishApiV1LibraryRevision({ source: 'directoryRemoved' });
    res.json({ status: 'removed', staleTracks, purged });
  } catch (error) {
    console.error('Remove error:', error);
    res.status(500).json({ error: 'Failed to remove directory' });
  }
});

// Get entire library
router.get('/', async (req, res) => {
  try {
    const userId = req.user?.userId || null;
    const [tracks, directories, artists, albums, genres] = await Promise.all([
      getAllTracks(userId),
      getDirectories(),
      getAllArtists(),
      getAllAlbums(),
      getAllGenres(),
    ]);
    res.json({ tracks, directories, artists, albums, genres });
  } catch (error) {
    console.error('DB fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch library' });
  }
});

// Tracks-only bulk endpoint. Splitting tracks out of GET / lets the client load
// the lightweight entity lists first (artists/albums/genres) and pull the large
// track list in the background, so views don't wait on it.
router.get('/tracks', async (req, res) => {
  try {
    const userId = req.user?.userId || null;
    const tracks = await getAllTracks(userId);
    res.json({ tracks });
  } catch (error) {
    console.error('DB tracks fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch tracks' });
  }
});

// Which of the supplied track ids still exist. Lets the client prune a
// restored play queue without fetching the whole library.
router.post('/tracks/exists', async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown) => typeof x === 'string') : [];
    res.json({ ids: await getExistingTrackIds(ids) });
  } catch (error) {
    console.error('tracks/exists error:', error);
    res.status(500).json({ error: 'Failed to check tracks' });
  }
});

// Mapped library folders (paths only) — lightweight companion to the entity
// lists for the entity-first load path.
router.get('/directories', async (_req, res) => {
  try {
    const folders = await getDirectoryEntries();
    // directories: the paths alone, as older apps read them.
    res.json({ directories: folders.map(folder => folder.path), folders });
  } catch (error) {
    console.error('DB directories fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch directories' });
  }
});

// Get per-directory stats (total tracks, with metadata, analyzed)
router.get('/stats', async (req, res) => {
  try {
    const result = await getLibraryDirectoryStats();
    res.json({ directories: result });
  } catch (error) {
    console.error('Library stats error:', error);
    res.status(500).json({ error: 'Failed to get library stats' });
  }
});

export default router;
