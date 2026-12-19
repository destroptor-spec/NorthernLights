import { trackStream } from '../shutdown';
import { SECRET_SERVER_SETTINGS } from '../config/secretSettings';
import { isLogLevel, LOG_LEVELS, SERVER_LOGGING_SETTINGS } from '../../shared/logging';
import { applyLoggingSettings, getLoggingSettings } from '../services/loggingConfig';
import { Router } from 'express';
import { getSystemSetting, saveSettingsBatch, setSystemSetting, getUserSetting, setUserSetting } from '../database';
import { requireAdmin } from '../middleware/auth';
import { AiError, getToolSupport, redactSecrets, testAiConnection } from '../services/ai';
import { aiToolCatalog, getAiToolsSetting, normaliseAiToolsSetting } from '../services/ai/registry';
import { publishPlaybackSyncChanged } from '../services/playbackSync.service';
import { PLAYBACK_SYNC_MODES } from '../../shared/playbackSync';
import { normaliseMetadataProviderPriority } from '../../shared/metadataProviders';
import { getMetadataProviderPriority } from '../services/metadata/providerPriority';
import { forgetLastFmKey, getLastFmPlan } from '../services/lastfmPlan.service';
import { popularTracksAvailable } from '../services/popularTracks.service';
import { lastFmProFeaturesOn } from '../../shared/lastfmPlan';

const router = Router();

const userKeys = new Set(['discoveryLevel', 'genreStrictness', 'artistAmnesiaLimit', 'playedThresholdPercent', 'llmPlaylistDiversity', 'llmVetoMode', 'llmGenreCohesion', 'llmDiscoveryBias', 'llmArtistSpread', 'llmRecoveryStrength', 'llmAdjacentReach', 'llmTracksPerPlaylist', 'llmPlaylistCount', 'lastFmScrobbleEnabled', 'listenBrainzScrobbleEnabled', 'subsonicProviderScrobbleEnabled', 'subsonicProviderLoveSyncEnabled', 'concertsEnabled', 'concertsLat', 'concertsLng', 'concertsLocationLabel', 'concertsRadiusKm', 'concertsAutoAddEnabled', 'loudnessNormEnabled', 'loudnessTargetLufs', 'loudnessPreampDb', 'loudnessMode', 'playbackSyncEnabled', 'newBrowseEnabled']);
const serverKeys = new Set(['metadataProviderPriority', 'aiTools', 'theAudioDbApiKey', 'fanartTvApiKey', 'llmBaseUrl', 'llmApiKey', 'llmModelName', 'hubGenerationSchedule', 'systemPlaylistConfig', 'audioAnalysisCpu', 'scannerConcurrency', 'loudnessComputeMode', 'geniusApiKey', 'lastFmApiKey', 'lastFmSharedSecret', 'musicBrainzEnabled', 'musicBrainzClientId', 'musicBrainzClientSecret', 'musicBrainzRedirectUri', 'providerArtistImage', 'providerArtistArtwork', 'providerArtistBio', 'providerAlbumArt', 'autoFolderWalk', 'jambaseEnabled', 'jambaseMaxSubscriptionsPerUser', 'jambaseCacheTtlDays', 'jambaseMonthlyCap', 'jambaseHardStop', 'youtubeEnabled', 'youtubeApiKey', 'youtubeCacheTtlDays', 'youtubeDailyQuotaCap', 'youtubeHardStop', ...Object.keys(SERVER_LOGGING_SETTINGS), 'logLevel', 'openSubsonicEnabled', 'turnstileEnabled', 'turnstileSiteKey', 'turnstileSecretKey', 'playbackSyncMode']);
const secretServerKeys = new Set(SECRET_SERVER_SETTINGS);
const nonAdminReadableServerKeys = new Set(['hubGenerationSchedule', 'systemPlaylistConfig', 'musicBrainzEnabled', 'musicBrainzConnected', 'openSubsonicEnabled', 'jambaseEnabled', 'youtubeEnabled', 'playbackSyncMode']);
// Keys that are written by OAuth2/connect flows server-side, not exposed to frontend
const protectedKeys = new Set(['musicBrainzAccessToken', 'musicBrainzRefreshToken', 'musicBrainzTokenExpiresAt', 'musicBrainzConnected', 'musicBrainzUsername', 'lastFmSessionKey', 'lastFmUsername', 'lastFmConnected', 'listenBrainzUserToken', 'listenBrainzUsername', 'listenBrainzConnected', 'jwtSecret']);

// Get settings (merged: server-wide + user-specific)
router.get('/settings', async (req, res) => {
  try {
    const userId = req.user?.userId;
    const isAdmin = req.user?.role === 'admin';

    // System-level (server-wide) settings
    const serverKeys = ['theAudioDbApiKey', 'fanartTvApiKey', 'audioAnalysisCpu', 'scannerConcurrency', 'loudnessComputeMode', 'hubGenerationSchedule', 'systemPlaylistConfig', 'llmBaseUrl', 'llmApiKey', 'llmModelName', 'geniusApiKey', 'lastFmApiKey', 'lastFmSharedSecret', 'musicBrainzEnabled', 'musicBrainzClientId', 'musicBrainzClientSecret', 'musicBrainzConnected', 'musicBrainzRedirectUri', 'metadataProviderPriority', 'autoFolderWalk', 'jambaseEnabled', 'jambaseMaxSubscriptionsPerUser', 'jambaseCacheTtlDays', 'jambaseMonthlyCap', 'jambaseHardStop', 'youtubeEnabled', 'youtubeApiKey', 'youtubeCacheTtlDays', 'youtubeDailyQuotaCap', 'youtubeHardStop', ...Object.keys(SERVER_LOGGING_SETTINGS), 'logLevel', 'openSubsonicEnabled', 'turnstileEnabled', 'turnstileSiteKey', 'turnstileSecretKey', 'playbackSyncMode'];
    const settings: Record<string, any> = {};
    const loggingSettings: Record<string, boolean> = getLoggingSettings();
    for (const k of serverKeys) {
      if (!isAdmin && (secretServerKeys.has(k) || !nonAdminReadableServerKeys.has(k))) continue;
      const stored = await getSystemSetting(k);
      settings[k] = stored ?? loggingSettings[k] ?? null;
    }
    // Listeners need availability for the artist layout, while credentials stay server-side.
    // Last.fm's artist data needs Pro on the key owner's account (shared/lastfmPlan.ts).
    const lastFm = await getLastFmPlan();
    settings.lastFmPlan = lastFm.plan;
    if (isAdmin) settings.lastFmPlanCheckedAt = lastFm.checkedAt;
    settings.hasLastFmKey = lastFmProFeaturesOn(lastFm.plan);
    // "Popular in your library": Last.fm with Pro, or ListenBrainz (no key).
    settings.hasPopularTracks = popularTracksAvailable(await getMetadataProviderPriority(), lastFm.plan);
    settings.hasYouTubeKey = !!String((isAdmin ? settings.youtubeApiKey : await getSystemSetting('youtubeApiKey')) || '').trim();
    settings.hasJamBaseKey = !!process.env.JAMBASE_API_KEY?.trim();
    if (isAdmin) settings.metadataProviderPriority = await getMetadataProviderPriority();
    // Whether the saved model takes tools, as the last connection test found ('untested' until then).
    if (isAdmin) settings.llmToolSupport = await getToolSupport().catch(() => 'untested');
    // The tools each AI feature may use (Settings → GenAI), and the ones on.
    if (isAdmin) {
      settings.aiToolCatalog = aiToolCatalog();
      settings.aiTools = await getAiToolsSetting();
    }

    // User-level settings (includes Last.fm which is per-user)
    const allUserKeys = ['discoveryLevel', 'genreStrictness', 'artistAmnesiaLimit', 'playedThresholdPercent', 'llmPlaylistDiversity', 'llmVetoMode', 'llmGenreCohesion', 'llmDiscoveryBias', 'llmArtistSpread', 'llmRecoveryStrength', 'llmAdjacentReach', 'llmTracksPerPlaylist', 'llmPlaylistCount', 'lastFmScrobbleEnabled', 'lastFmConnected', 'lastFmUsername', 'listenBrainzScrobbleEnabled', 'listenBrainzConnected', 'listenBrainzUsername', 'subsonicProviderScrobbleEnabled', 'subsonicProviderLoveSyncEnabled', 'concertsEnabled', 'concertsLat', 'concertsLng', 'concertsLocationLabel', 'concertsRadiusKm', 'concertsAutoAddEnabled', 'loudnessNormEnabled', 'loudnessTargetLufs', 'loudnessPreampDb', 'loudnessMode', 'playbackSyncEnabled', 'newBrowseEnabled'];
    const userOnlyKeys = ['playbackSyncEnabled', 'newBrowseEnabled', 'lastFmConnected', 'lastFmUsername', 'lastFmScrobbleEnabled', 'listenBrainzConnected', 'listenBrainzUsername', 'listenBrainzScrobbleEnabled', 'subsonicProviderScrobbleEnabled', 'subsonicProviderLoveSyncEnabled'];
    if (userId) {
      for (const k of allUserKeys) {
        const userVal = await getUserSetting(userId, k);
        if (userVal !== null) {
          settings[k] = userVal;
        } else if (!userOnlyKeys.includes(k) && isAdmin) {
          // Fallback to system setting for non-user-only keys
          settings[k] = await getSystemSetting(k);
        }
      }
    } else {
      const fallbackKeys = ['discoveryLevel', 'genreStrictness', 'artistAmnesiaLimit', 'playedThresholdPercent', 'llmPlaylistDiversity', 'llmVetoMode', 'llmGenreCohesion', 'llmDiscoveryBias', 'llmArtistSpread', 'llmRecoveryStrength', 'llmAdjacentReach', 'llmTracksPerPlaylist', 'llmPlaylistCount', 'loudnessNormEnabled', 'loudnessTargetLufs', 'loudnessPreampDb', 'loudnessMode'];
      for (const k of fallbackKeys) {
        settings[k] = await getSystemSetting(k);
      }
    }

    if (settings.llmGenreCohesion === null || settings.llmGenreCohesion === undefined) {
      if (userId) {
        const legacyUserGenreBlend = await getUserSetting(userId, 'genreBlendWeight');
        settings.llmGenreCohesion = legacyUserGenreBlend !== null ? legacyUserGenreBlend : await getSystemSetting('genreBlendWeight');
      } else {
        settings.llmGenreCohesion = await getSystemSetting('genreBlendWeight');
      }
    }

    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

// Update settings
router.post('/settings', async (req, res) => {
  try {
    const userId = req.user?.userId;
    const settings = req.body;

    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return res.status(400).json({ error: 'Settings payload must be an object' });
    }

    const unknownKeys: string[] = [];
    const forbiddenKeys: string[] = [];

    for (const k of Object.keys(settings)) {
      if (protectedKeys.has(k)) {
        forbiddenKeys.push(k);
      } else if (userKeys.has(k)) {
        if (!userId) forbiddenKeys.push(k);
      } else if (serverKeys.has(k)) {
        if (req.user?.role !== 'admin') forbiddenKeys.push(k);
      } else {
        unknownKeys.push(k);
      }
    }

    if (forbiddenKeys.length > 0) {
      return res.status(403).json({ error: 'Admin access required for one or more settings', keys: forbiddenKeys });
    }
    if (unknownKeys.length > 0) {
      return res.status(400).json({ error: 'Unknown settings keys', keys: unknownKeys });
    }

    // "Sync playback across devices": the admin decides (off, on, or each
    // user); a user's own choice only counts when the admin delegated it.
    if (Object.hasOwn(settings, 'playbackSyncMode') && !PLAYBACK_SYNC_MODES.includes(settings.playbackSyncMode)) {
      return res.status(400).json({ error: `playbackSyncMode must be one of ${PLAYBACK_SYNC_MODES.join(', ')}`, keys: ['playbackSyncMode'] });
    }
    if (Object.hasOwn(settings, 'playbackSyncEnabled') && typeof settings.playbackSyncEnabled !== 'boolean') {
      return res.status(400).json({ error: 'playbackSyncEnabled must be a boolean', keys: ['playbackSyncEnabled'] });
    }
    // Genre & style browse (preview, genre redesign phase 2): per user.
    if (Object.hasOwn(settings, 'newBrowseEnabled') && typeof settings.newBrowseEnabled !== 'boolean') {
      return res.status(400).json({ error: 'newBrowseEnabled must be a boolean', keys: ['newBrowseEnabled'] });
    }

    const invalidLoggingKeys = Object.keys(SERVER_LOGGING_SETTINGS)
      .filter(key => Object.hasOwn(settings, key) && typeof settings[key] !== 'boolean');
    if (invalidLoggingKeys.length) {
      return res.status(400).json({ error: 'Logging settings must be booleans', keys: invalidLoggingKeys });
    }
    if (Object.hasOwn(settings, 'metadataProviderPriority')) {
      const value = settings.metadataProviderPriority;
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return res.status(400).json({ error: 'metadataProviderPriority must be an object of provider lists', keys: ['metadataProviderPriority'] });
      }
      settings.metadataProviderPriority = normaliseMetadataProviderPriority(value);
    }
    if (Object.hasOwn(settings, 'aiTools')) {
      const value = normaliseAiToolsSetting(settings.aiTools);
      if (!value) return res.status(400).json({ error: 'aiTools must be an object of tool name lists', keys: ['aiTools'] });
      settings.aiTools = value;
    }
    if (Object.hasOwn(settings, 'logLevel') && !isLogLevel(settings.logLevel)) {
      return res.status(400).json({ error: `logLevel must be one of ${LOG_LEVELS.join(', ')}`, keys: ['logLevel'] });
    }

    const entries = Object.entries(settings);
    if (entries.length === 1 && entries[0][0] !== 'systemPlaylistConfig') {
      const [key, value] = entries[0];
      if (userKeys.has(key)) await setUserSetting(userId!, key, value);
      else await setSystemSetting(key, value);
    } else if (entries.length) {
      await saveSettingsBatch(userId, Object.fromEntries(entries.filter(([key]) => serverKeys.has(key))),
        Object.fromEntries(entries.filter(([key]) => userKeys.has(key))));
    }

    if (settings.audioAnalysisCpu !== undefined || settings.scannerConcurrency !== undefined) {
      import('../state').then(m => m.settingsEmitter.emit('concurrencyChanged'));
    }

    applyLoggingSettings(settings);

    // A new Last.fm key: find out its plan.
    if (Object.hasOwn(settings, 'lastFmApiKey')) {
      forgetLastFmKey();
      void getLastFmPlan().catch(() => {});
    }

    // Clients learn whether the session API now works for them.
    if (settings.playbackSyncMode !== undefined) void publishPlaybackSyncChanged();
    else if (settings.playbackSyncEnabled !== undefined) void publishPlaybackSyncChanged(userId!);

    res.json({ status: 'updated' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// AI connection test (Settings → GenAI): the models, and with a model chosen,
// one real question and one tool call (services/ai testAiConnection).
router.post('/health/llm', requireAdmin, async (req, res) => {
  const llmApiKey = typeof req.body?.llmApiKey === 'string' && req.body.llmApiKey ? req.body.llmApiKey : 'dummy-key';
  try {
    const llmBaseUrl = typeof req.body?.llmBaseUrl === 'string' && req.body.llmBaseUrl ? req.body.llmBaseUrl : 'https://api.openai.com/v1';
    const llmModelName = typeof req.body?.llmModelName === 'string' ? req.body.llmModelName.trim() : '';
    const result = await testAiConnection({ provider: 'openai-compatible', baseUrl: llmBaseUrl, apiKey: llmApiKey, modelName: llmModelName });
    res.json({ status: 'ok', models: result.models ?? [], generation: result.generation, tools: result.tools });
  } catch (err) {
    const message = err instanceof AiError ? err.message : redactSecrets(String((err as Error)?.message || 'Connection failed'), [llmApiKey]);
    res.status(400).json({ error: message, code: err instanceof AiError ? err.code : 'provider' });
  }
});

// ─── ML Model Management ──────────────────────────────────────────────────
import { getModelStatus, recheckModels, downloadModels, modelProgressEmitter, isDownloadInProgress } from '../services/downloadModels';

// Get model download status
router.get('/settings/models/status', requireAdmin, async (_req, res) => {
  try {
    const models = await getModelStatus();
    res.json({ models, isDownloading: isDownloadInProgress() });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get model status' });
  }
});

// Trigger a model download: only what is missing or doesn't match
// ({ missingOnly: true }, the setup wizard), or after hashing every file
// anew (Settings → Check again). A verified file is never downloaded again.
router.post('/settings/models/download', requireAdmin, async (req, res) => {
  try {
    if (isDownloadInProgress()) {
      res.json({ status: 'already_downloading' });
      return;
    }
    // Start download in background
    (req.body?.missingOnly === true ? downloadModels() : recheckModels()).catch(err => {
      console.error('[Models] Redownload failed:', err.message);
    });
    res.json({ status: 'started' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to start model download' });
  }
});

// SSE stream for real-time download progress
router.get('/settings/models/progress', requireAdmin, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  const onProgress = (progress: any) => {
    res.write(`data: ${JSON.stringify(progress)}\n\n`);
  };

  modelProgressEmitter.on('progress', onProgress);
  trackStream(res);

  // Send current status immediately
  getModelStatus().then(models => {
    res.write(`data: ${JSON.stringify({ type: 'status', models })}\n\n`);
  }).catch(() => {});

  req.on('close', () => {
    modelProgressEmitter.off('progress', onProgress);
  });
});

export default router;
