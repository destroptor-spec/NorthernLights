/**
 * GET /api/live, /api/ready and /api/version (serverStatus.service.ts).
 * Mounted before sign-in: orchestrators and the image's HEALTHCHECK call
 * them without a session. /api/version adds its details for an admin session.
 * GET /api/health stays as it is for current clients.
 */
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { createRateLimiter } from '../middleware/rateLimit';
import { verifyToken } from '../services/auth.service';
import {
  checkReadiness,
  collectVersionInfo,
  toolCheck,
  PROVIDERS,
  type ProviderName,
  type ReadinessDeps,
  type VersionDeps,
} from '../services/serverStatus.service';
import { probeDatabase } from '../services/healthCheck.service';
import { buildInfo } from '../services/buildInfo';
import { isDatabaseExternal } from '../config/database';
import { paths } from '../config/paths';
import { isShuttingDown } from '../shutdown';

const router = Router();

const ESSENTIA_CHECK = "import importlib.util, sys; print('Python ' + sys.version.split()[0]); sys.exit(0 if importlib.util.find_spec('essentia') else 3)";

// Probes come every few seconds from one address at most; this only stops a
// flood from reaching the database probe.
const statusLimiter = createRateLimiter({ keyPrefix: 'server-status', windowMs: 60_000, max: 600 });

const queryDatabase = async (text: string) => {
  const { initDB } = await import('../database');
  return (await initDB()).query(text);
};

const isSet = (value: unknown) => typeof value === 'string' ? value.trim().length > 0 : value === true;

const readinessDeps: ReadinessDeps = {
  isConnected: () => require('../state').dbConnected,
  isConnecting: () => require('../state').isDatabaseConnecting(),
  unsupportedExtensions: () => require('../state').getUnsupportedExtensions(),
  schemaProblem: () => require('../state').getSchemaProblem(),
  isStopping: isShuttingDown,
  probe: () => probeDatabase(() => queryDatabase('SELECT 1')),
};

/** Also used by the admin Server card (GET /api/admin/server). */
export const versionDeps: VersionDeps = {
  build: buildInfo,
  managed: () => (isDatabaseExternal() ? 'external' : 'container'),
  isConnected: readinessDeps.isConnected,
  schema: () => require('../database').getSchemaState(),
  databaseVersions: async () => {
    const { rows } = await queryDatabase(
      "SELECT current_setting('server_version') AS postgres, (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS pgvector",
    );
    return { postgres: rows[0]?.postgres ?? null, pgvector: rows[0]?.pgvector ?? null };
  },
  models: async () => {
    const { getModelStatus, isDownloadInProgress, getNextModelRetryAt } = await import('../services/downloadModels');
    const files = (await getModelStatus()).flatMap(model => model.files);
    return {
      files: files.length,
      ready: files.filter(file => file.state === 'ready').length,
      downloading: isDownloadInProgress(),
      failed: files.filter(file => file.state === 'failed').length,
      retryAt: getNextModelRetryAt(),
    };
  },
  // Python with Essentia: without it analysis stores simulated features.
  // find_spec looks the module up without importing TensorFlow.
  python: toolCheck(() => paths.python, ['-c', ESSENTIA_CHECK], /^Python (\d+\.\d+\.\d+)/m),
  ffmpeg: toolCheck(() => 'ffmpeg', ['-version'], /ffmpeg version n?(\d+(?:\.\d+)*)/),
  llmConfigured: async () => {
    const { getSystemSetting } = await import('../database');
    // Without a base URL the AI falls back to OpenAI, which needs a key.
    return isSet(await getSystemSetting('llmBaseUrl')) || isSet(process.env.LLM_BASE_URL)
      || isSet(await getSystemSetting('llmApiKey')) || isSet(process.env.LLM_API_KEY);
  },
  providersConfigured: async () => {
    const { getSystemSetting } = await import('../database');
    const setting = async (key: string) => isSet(await getSystemSetting(key));
    const configured: Record<ProviderName, boolean> = {
      lastfm: await setting('lastFmApiKey'),
      musicbrainz: ['true', true].includes(await getSystemSetting('musicBrainzEnabled')),
      // No key: always available.
      listenbrainz: true,
      coverartarchive: true,
      genius: await setting('geniusApiKey'),
      theaudiodb: await setting('theAudioDbApiKey'),
      fanarttv: await setting('fanartTvApiKey'),
    };
    return Object.fromEntries(PROVIDERS.map(p => [p, configured[p]])) as Record<ProviderName, boolean>;
  },
};

/** An admin session in the Authorization header; a scoped token is never a session. */
async function isAdminRequest(req: Request): Promise<boolean> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return false;
  const payload = await verifyToken(header.slice(7)).catch(() => null);
  if (!payload || payload.role !== 'admin') return false;
  const scope = (payload as { scope?: unknown }).scope;
  return !(typeof scope === 'string' && scope !== '');
}

// Per route, not router.use: this router is mounted on /api, and router.use
// would run for every /api request.
const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
const probe = [statusLimiter, noStore];

router.get('/live', probe, (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

router.get('/ready', probe, async (_req: Request, res: Response) => {
  const readiness = await checkReadiness(readinessDeps);
  res.status(readiness.ready ? 200 : 503).json(readiness);
});

router.get('/version', probe, async (req: Request, res: Response) => {
  res.json(await collectVersionInfo(versionDeps, { details: await isAdminRequest(req) }));
});

export default router;
