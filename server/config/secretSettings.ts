import { AI_SECRET_SETTINGS } from '../../shared/aiProviders';

/**
 * Settings that hold a secret. The Settings API never sends their values to
 * the browser (routes/settings.routes.ts), and an export lists which of them
 * it carries, by name only (services/databaseExport.service.ts).
 */

/** Server-wide keys and passwords an admin enters in Settings. */
export const SECRET_SERVER_SETTINGS: readonly string[] = [
  'theAudioDbApiKey', 'fanartTvApiKey', 'llmApiKey', 'geniusApiKey', 'lastFmApiKey', 'lastFmSharedSecret',
  'musicBrainzClientSecret', 'youtubeApiKey', 'turnstileSecretKey',
  // Every AI provider's keys (shared/aiProviders.ts), llmApiKey among them.
  ...AI_SECRET_SETTINGS.filter(key => key !== 'llmApiKey'),
];

/** Credentials Norsona holds on its own: its signing key and tokens from connect flows. */
export const SECRET_SYSTEM_SETTINGS: readonly string[] = ['jwtSecret', 'musicBrainzAccessToken', 'musicBrainzRefreshToken'];

/** A listener's own scrobbling credentials (user_settings). */
export const SECRET_USER_SETTINGS: readonly string[] = ['lastFmSessionKey', 'listenBrainzUserToken'];

/** Tables whose rows are credentials. */
export const SECRET_TABLES: readonly string[] = ['subsonic_api_keys', 'aurora_app_keys', 'aurora_pairing_requests'];
