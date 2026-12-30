import { Router } from 'express';
import { listUsers, createUser, getUserById, getUserByUsername, updateUser, setUserPassword, changeProtectedAccount, listInvites, createInvite, getInvite, deleteInvite, cleanupOrphanedPlaylists, getDatabaseStats, getPoolStats, initDB, setSystemSetting } from '../database';
import fs from 'fs';
import {
  deleteExport, getExportJob, getExportKeep, getScheduledKeep, isExportName, issueDownloadTicket, listExports, planDump,
  redeemDownloadTicket, resolveExportFile, runExport, startExportJob,
} from '../services/databaseExport.service';
import { describeBackups, scheduleStartedAt, settingsStore, SCHEDULE_SETTING } from '../services/backupSchedule.service';
import { openBundle, type Bundle } from '../services/exportBundle';
import { collectServerCard } from '../services/serverCard.service';
import { getUpdateCheckState, runUpdateCheck, setUpdateCheckEnabled } from '../services/updateCheck.service';
import { collectVersionInfo } from '../services/serverStatus.service';
import { getVersionRecord } from '../services/versionHistory.service';
import { versionDeps } from './status.routes';
import { hashPassword, generateTemporaryPassword } from '../services/auth.service';
import { forgetTokenCutoffs } from '../services/tokenCutoff.service';
import { logAuthEvent } from '../services/authLog.service';
import { getTrustedClientIp } from '../middleware/clientIp';
import { requireAdmin } from '../middleware/auth';
import { ACCOUNT_PROTECTION_MESSAGES } from '../../shared/accountProtection';
import { getContainerStatus, startContainer, stopContainer, createContainer, recreateContainer, getConfiguredDatabaseInfo, ContainerConfig } from '../services/containerControl.service';
import { dbConnected, setDbConnected, initDatabaseConnection } from '../state';
import { verifyToken } from '../services/auth.service';
import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { createRateLimiter } from '../middleware/rateLimit';
import { paths } from '../config/paths';
import { EXTERNAL_DATABASE_ERROR, isDatabaseExternal } from '../config/database';

const router = Router();
const MIN_PASSWORD_LENGTH = 12;
const adminReadRateLimit = createRateLimiter({
  keyPrefix: 'admin:read',
  windowMs: 60 * 1000,
  max: 240,
  message: 'Too many admin requests. Try again later.',
});
const adminMutationRateLimit = createRateLimiter({
  keyPrefix: 'admin:mutation',
  windowMs: 15 * 60 * 1000,
  max: 80,
  message: 'Too many admin changes. Try again later.',
});
const dbRecoveryRateLimit = createRateLimiter({
  keyPrefix: 'admin:db-recovery',
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many database recovery requests. Try again later.',
});

function getRecoveryTokenFromRequest(req: Request): string | null {
  const header = req.get('x-norsona-recovery-token') || req.get('x-db-recovery-token');
  if (header) return header.trim();
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Recovery ')) return authHeader.substring('Recovery '.length).trim();
  return null;
}

function isValidRecoveryToken(candidate: string | null): boolean {
  // Out-of-band recovery starts or creates the container; with an externally
  // managed database there is nothing for it to do.
  if (isDatabaseExternal()) return false;
  const expected = (process.env.NORSONA_DB_RECOVERY_TOKEN || process.env.DB_RECOVERY_TOKEN || '').trim();
  if (!expected || !candidate) return false;

  const expectedBuffer = Buffer.from(expected);
  const candidateBuffer = Buffer.from(candidate);
  return expectedBuffer.length === candidateBuffer.length && crypto.timingSafeEqual(expectedBuffer, candidateBuffer);
}

// Database control must remain authenticated even when the database is down.
// Normal admin JWTs work while the DB is healthy. If the DB is unavailable,
// use NORSONA_DB_RECOVERY_TOKEN from the server environment as an out-of-band
// recovery credential instead of trusting any unauthenticated request.
const requireAdminOrDbRecovery = async (req: Request, res: Response, next: NextFunction) => {
  let token: string | undefined;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (req.query.token) {
    token = req.query.token as string;
  }

  if (token) {
    const payload = await verifyToken(token);
    if (payload?.role === 'admin') {
      (req as any).user = payload;
      return next();
    }
  }

  if (dbConnected === false) {
    if (isValidRecoveryToken(getRecoveryTokenFromRequest(req))) {
      return next();
    }

    return res.status(401).json({
      error: isDatabaseExternal()
        ? 'The database is down. It is managed outside Norsona; Norsona reconnects when it is back.'
        : process.env.NORSONA_DB_RECOVERY_TOKEN || process.env.DB_RECOVERY_TOKEN
        ? 'Database recovery token required'
        : 'Database is down and no recovery token is configured',
    });
  }

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  return res.status(403).json({ error: 'Admin access required' });
};

// ─── User Management ────────────────────────────────────────────────

router.get('/users', adminReadRateLimit, requireAdmin, async (req, res) => {
  try {
    const users = await listUsers();
    res.json({ users });
  } catch (error) {
    console.error('Users list error:', error);
    res.status(500).json({ error: 'Failed to list users' });
  }
});

router.post('/users', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const { username, password, role } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }
    if (username.length < 3 || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Username 3+ chars, password ${MIN_PASSWORD_LENGTH}+ chars` });
    }
    if (role && role !== 'admin' && role !== 'user') {
      return res.status(400).json({ error: 'Role must be admin or user' });
    }

    const existing = await getUserByUsername(username);
    if (existing) {
      return res.status(409).json({ error: 'Username already taken' });
    }

    const passwordHash = await hashPassword(password);
    const user = await createUser(username, passwordHash, role || 'user');
    res.json({ user: { id: user.id, username: user.username, role: user.role } });
  } catch (error) {
    console.error('User create error:', error);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

router.put('/users/:id', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { username, password, role } = req.body;
    // A password is set only through Reset password below, which applies the
    // owner rule and signs the account out. Setting one here let any admin
    // take over the owner's account.
    if (password) {
      return res.status(400).json({ error: 'Use Reset password to give a user a new password.' });
    }

    const fields: any = {};
    if (username) {
      // Usernames are case-insensitive, so a rename can't take another
      // account's name in different capitals; it may recase its own.
      const existing = await getUserByUsername(username);
      if (existing && existing.id !== id) {
        return res.status(409).json({ error: 'Username already taken' });
      }
      fields.username = username;
    }
    if (role) {
      if (role !== 'admin' && role !== 'user') {
        return res.status(400).json({ error: 'Role must be admin or user' });
      }
      if (role === 'admin') fields.role = role;
    }

    // Demotion goes through the owner / last-admin guard before any other
    // change is applied, so a refused request changes nothing.
    if (role === 'user') {
      const result = await changeProtectedAccount(id as string, 'demote');
      if (result === 'not-found') return res.status(404).json({ error: 'User not found' });
      if (result !== 'done') return res.status(403).json({ error: ACCOUNT_PROTECTION_MESSAGES[result], protection: result });
    }

    await updateUser(id as string, fields);
    res.json({ status: 'updated' });
  } catch (error) {
    console.error('User update error:', error);
    res.status(500).json({ error: 'Failed to update user' });
  }
});

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An admin resets another account's password: Norsona makes a new one and
 * shows it once, the account is signed out everywhere (sign-ins, playback
 * credentials, paired apps), and its next sign-in must choose its own
 * password. Nobody resets their own (Account → Change password does that) or
 * the owner's, which only the owner changes.
 */
router.post('/users/:id/reset-password', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);
    if (id === req.user!.userId) {
      return res.status(400).json({ error: 'Change your own password under Account.' });
    }
    const target = UUID_SHAPE.test(id) ? await getUserById(id) : null;
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (target.is_owner) {
      return res.status(403).json({ error: 'Only the server owner can change the owner\'s password.', protection: 'owner' });
    }

    const password = generateTemporaryPassword();
    const changed = await setUserPassword(target.id, await hashPassword(password), {
      mustChange: true,
      signOutAt: new Date(),
      includePlayback: true,
    });
    forgetTokenCutoffs(target.id);
    if (!changed) return res.status(404).json({ error: 'User not found' });

    logAuthEvent({
      event: 'password_reset',
      outcome: 'success',
      ip: getTrustedClientIp(req),
      username: target.username,
      actor: req.user!.username,
    });
    // The password is in this response and nowhere else.
    res.set('Cache-Control', 'no-store');
    res.json({ status: 'reset', username: target.username, password });
  } catch (error) {
    console.error('Password reset error:', error);
    res.status(500).json({ error: 'Failed to reset the password' });
  }
});

router.delete('/users/:id', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (id === req.user!.userId) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }
    const result = await changeProtectedAccount(id as string, 'delete');
    if (result === 'not-found') return res.status(404).json({ error: 'User not found' });
    if (result !== 'done') return res.status(403).json({ error: ACCOUNT_PROTECTION_MESSAGES[result], protection: result });
    res.json({ status: 'deleted' });
  } catch (error) {
    console.error('User delete error:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

// ─── Invite Management ──────────────────────────────────────────────

router.get('/invites', adminReadRateLimit, requireAdmin, async (req, res) => {
  try {
    const invites = await listInvites();
    res.json({ invites });
  } catch (error) {
    console.error('Invites list error:', error);
    res.status(500).json({ error: 'Failed to list invites' });
  }
});

router.post('/invites', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const { role, maxUses, expiresIn, expiresInDays } = req.body;
    // The admin UI sends expiresInDays; expiresIn (seconds) stays accepted for
    // any caller that already used it. Reading only expiresIn silently dropped
    // every expiry, so every invite ever issued is permanent.
    const ttlSeconds = expiresInDays != null
      ? Number(expiresInDays) * 24 * 60 * 60
      : expiresIn != null ? Number(expiresIn) : null;
    if (ttlSeconds != null && (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)) {
      return res.status(400).json({ error: 'Invite expiry must be a positive number of days.' });
    }
    const expiresAt = ttlSeconds == null ? null : Date.now() + ttlSeconds * 1000;
    const invite = await createInvite(req.user!.userId, role || 'user', maxUses || 1, expiresAt);

    const origin = req.headers.origin || `${req.protocol}://${req.get('host')}`;
    const inviteUrl = `${origin}/invite/${invite.token}`;

    res.json({ invite, inviteUrl });
  } catch (error) {
    console.error('Invite create error:', error);
    res.status(500).json({ error: 'Failed to create invite' });
  }
});

router.delete('/invites/:token', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    await deleteInvite(req.params.token as string);
    res.json({ status: 'revoked' });
  } catch (error) {
    console.error('Invite delete error:', error);
    res.status(500).json({ error: 'Failed to revoke invite' });
  }
});

// Cleanup orphaned playlists
router.post('/cleanup-playlists', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const deletedCount = await cleanupOrphanedPlaylists();
    res.json({ status: 'ok', deletedCount });
  } catch (error) {
    console.error('Cleanup orphaned playlists error:', error);
    res.status(500).json({ error: 'Failed to cleanup orphaned playlists' });
  }
});

// ─── Database Export ─────────────────────────────────────────────────
// docs/database_export_import.md. Exports live on the server; downloads use a
// single-use ticket so no login token ever goes into a URL.

async function describeSchedule() {
  const [schedule, status] = await Promise.all([settingsStore.getSchedule(), settingsStore.getStatus()]);
  return describeBackups(schedule, status, scheduleStartedAt() ?? new Date(), getExportJob()?.state === 'running');
}

router.get('/db/exports', adminReadRateLimit, requireAdmin, async (_req, res) => {
  try {
    const planned = await planDump();
    res.json({
      available: planned.plan ? { ok: true, method: planned.plan.method } : { ok: false, reason: planned.reason },
      job: getExportJob(),
      exports: listExports(),
      keep: getExportKeep(),
      keepScheduled: getScheduledKeep(),
      schedule: await describeSchedule(),
      // Where the restore runs: the container's own import tool, or npm in a checkout.
      container: process.env.NORSONA_CONTAINER === '1',
    });
  } catch (error: any) {
    console.error('DB export list error:', error);
    res.status(500).json({ error: 'Failed to list database exports' });
  }
});

router.post('/db/exports', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const pool = await initDB();
    const label = req.body?.label;
    const job = startExportJob(async () => {
      // A dedicated connection: the export holds its snapshot transaction open while pg_dump runs.
      const client = await pool.connect();
      try {
        return await runExport({ client, label });
      } finally {
        client.release();
      }
    });
    res.status(202).json({ job });
  } catch (error: any) {
    console.error('DB export start error:', error);
    res.status(500).json({ error: 'Failed to start the database export' });
  }
});

router.put('/db/exports/schedule', adminMutationRateLimit, requireAdmin, async (req, res) => {
  const { enabled, hour } = req.body ?? {};
  if (typeof enabled !== 'boolean' || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    return res.status(400).json({ error: 'Send enabled (true or false) and hour (0–23).' });
  }
  try {
    await setSystemSetting(SCHEDULE_SETTING, { enabled, hour });
    res.json({ schedule: await describeSchedule() });
  } catch (error: any) {
    console.error('DB export schedule error:', error);
    res.status(500).json({ error: 'Failed to save the export schedule' });
  }
});

router.post('/db/exports/:name/download-ticket', adminMutationRateLimit, requireAdmin, (req, res) => {
  const name = req.params.name;
  if (!isExportName(name)) return res.status(400).json({ error: 'Invalid export name' });
  const file = resolveExportFile(name);
  if (!fs.existsSync(file) || !fs.existsSync(file.replace(/\.dump$/, '.json'))) return res.status(404).json({ error: 'Export not found' });
  res.json({ url: `/api/admin/db/exports/download?ticket=${issueDownloadTicket(name)}` });
});

router.get('/db/exports/download', adminReadRateLimit, (req, res) => {
  const name = redeemDownloadTicket(req.query.ticket);
  if (!name) return res.status(403).json({ error: 'Download link expired. Start the download again.' });
  // One file with the dump and its manifest: the import needs both (exportBundle.ts).
  let bundle: Bundle;
  try {
    bundle = openBundle(name);
  } catch {
    return res.status(404).json({ error: 'Export not found' });
  }
  res.setHeader('Content-Type', 'application/x-tar');
  res.setHeader('Content-Length', String(bundle.bytes));
  res.setHeader('Content-Disposition', `attachment; filename="${bundle.name}"`);
  res.setHeader('Cache-Control', 'no-store');
  bundle.stream().on('error', () => res.destroy()).pipe(res);
});

router.delete('/db/exports/:name', adminMutationRateLimit, requireAdmin, (req, res) => {
  const name = req.params.name;
  if (!isExportName(name)) return res.status(400).json({ error: 'Invalid export name' });
  if (getExportJob()?.state === 'running') return res.status(409).json({ error: 'An export is running' });
  deleteExport(name);
  res.json({ ok: true });
});

// ─── Database Container Control ─────────────────────────────────────

/** The container routes refuse with an externally managed database (NORSONA_DB_MANAGED=external). */
const requireManagedContainer = (_req: Request, res: Response, next: NextFunction) => {
  if (isDatabaseExternal()) return res.status(409).json(EXTERNAL_DATABASE_ERROR);
  next();
};

router.get('/db/status', dbRecoveryRateLimit, requireAdminOrDbRecovery, async (req, res) => {
  try {
    if (isDatabaseExternal()) {
      // Nothing to ask a container runtime: the status is whether Norsona is connected.
      return res.json({
        status: dbConnected ? 'running' : 'unreachable',
        managed: 'external',
        name: process.env.DB_NAME || 'musicdb',
        host: `${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || '5432'}`,
      });
    }
    const containerName = process.env.DB_CONTAINER_NAME || 'music-postgres';
    const status = await getContainerStatus(containerName);
    const configuredData = getConfiguredDatabaseInfo();
    res.json({ ...status, managed: 'container', configuredData });
  } catch (error: any) {
    console.error('DB status error:', error);
    res.status(500).json({ error: error.message || 'Failed to get database status' });
  }
});

router.get('/db/stats', dbRecoveryRateLimit, requireAdminOrDbRecovery, async (req, res) => {
  try {
    const stats = await getDatabaseStats();
    const poolStats = await getPoolStats();
    res.json({ ...stats, pool: poolStats });
  } catch (error: any) {
    console.error('DB stats error:', error);
    res.status(500).json({ error: error.message || 'Failed to get database statistics' });
  }
});

router.post('/db/start', dbRecoveryRateLimit, requireAdminOrDbRecovery, requireManagedContainer, async (req, res) => {
  try {
    const containerName = process.env.DB_CONTAINER_NAME || 'music-postgres';
    const result = await startContainer(containerName);
    initDatabaseConnection();
    res.json(result);
  } catch (error: any) {
    console.error('DB start error:', error);
    res.status(500).json({ error: error.message || 'Failed to start database' });
  }
});

router.post('/db/stop', adminMutationRateLimit, requireAdmin, requireManagedContainer, async (req, res) => {
  try {
    const containerName = process.env.DB_CONTAINER_NAME || 'music-postgres';
    const result = await stopContainer(containerName);
    setDbConnected(false);
    res.json(result);
  } catch (error: any) {
    console.error('DB stop error:', error);
    res.status(500).json({ error: error.message || 'Failed to stop database' });
  }
});

router.post('/db/create', dbRecoveryRateLimit, requireAdminOrDbRecovery, requireManagedContainer, async (req, res) => {
  try {
    const dbPort = process.env.DB_PORT || '5432';
    const dataDir = paths.postgresDataDir;
    const config: ContainerConfig = {
      name: 'music-postgres',
      image: 'docker.io/pgvector/pgvector:pg16',
      environment: {
        POSTGRES_USER: process.env.DB_USER || 'musicuser',
        POSTGRES_PASSWORD: process.env.DB_PASSWORD || 'musicpass',
        POSTGRES_DB: process.env.DB_NAME || 'musicdb'
      },
      ports: { '5432': dbPort },
      volumes: { [dataDir]: '/var/lib/postgresql/data' },
      restartPolicy: 'no'
    };
    const result = await createContainer(config);
    initDatabaseConnection();
    res.json(result);
  } catch (error: any) {
    console.error('DB create error:', error);
    res.status(500).json({ error: error.message || 'Failed to create database' });
  }
});

router.post('/db/recreate', dbRecoveryRateLimit, requireAdminOrDbRecovery, requireManagedContainer, async (req, res) => {
  try {
    const dbPort = process.env.DB_PORT || '5432';
    const dataDir = paths.postgresDataDir;
    const config: ContainerConfig = {
      name: 'music-postgres',
      image: 'docker.io/pgvector/pgvector:pg16',
      environment: {
        POSTGRES_USER: process.env.DB_USER || 'musicuser',
        POSTGRES_PASSWORD: process.env.DB_PASSWORD || 'musicpass',
        POSTGRES_DB: process.env.DB_NAME || 'musicdb'
      },
      ports: { '5432': dbPort },
      volumes: { [dataDir]: '/var/lib/postgresql/data' },
      restartPolicy: 'no'
    };
    const result = await recreateContainer(config);
    initDatabaseConnection();
    res.json(result);
  } catch (error: any) {
    console.error('DB recreate error:', error);
    res.status(500).json({ error: error.message || 'Failed to recreate database' });
  }
});

// ─── Unified Health Endpoint ──────────────────────────────────────────

router.get('/health', adminReadRateLimit, requireAdmin, async (req, res) => {
  try {
    const containerStatus = isDatabaseExternal()
      ? null
      : await getContainerStatus(process.env.DB_CONTAINER_NAME || 'music-postgres');
    const poolStats = getPoolStats();
    const { scanStatus } = await import('../state');

    res.json({
      status: 'ok',
      database: {
        connected: dbConnected,
        managed: isDatabaseExternal() ? 'external' : 'container',
        pool: poolStats,
      },
      container: containerStatus,
      scanner: scanStatus,
    });
  } catch (error: any) {
    console.error('Admin health check error:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch health metrics' });
  }
});

// ─── Server card (Settings → System → Service, M3-5) ───────────────────
// Version, database, analysis, backups and the build that ran before. Nothing
// from the host: containers are the only supported runtime.
router.get('/server', adminReadRateLimit, requireAdmin, async (_req, res) => {
  try {
    res.json(await collectServerCard({
      version: () => collectVersionInfo(versionDeps, { details: true }),
      container: () => process.env.NORSONA_CONTAINER === '1',
      versionRecord: () => getVersionRecord(),
      exports: () => listExports(),
      schedule: () => describeSchedule(),
      update: () => getUpdateCheckState(),
    }));
  } catch (error: any) {
    console.error('Server card error:', error);
    res.status(500).json({ error: 'Failed to read the server status' });
  }
});

// The update check (services/updateCheck.service.ts): POST asks GitHub now;
// PUT { enabled } is the card's switch. Both answer the check's state.
router.post('/server/update-check', adminMutationRateLimit, requireAdmin, async (_req, res) => {
  try {
    res.json(await runUpdateCheck());
  } catch (error: any) {
    console.error('Update check error:', error);
    res.status(500).json({ error: 'Failed to check for updates' });
  }
});

router.put('/server/update-check', adminMutationRateLimit, requireAdmin, async (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' });
  try {
    res.json(await setUpdateCheckEnabled(enabled));
  } catch (error: any) {
    console.error('Update check setting error:', error);
    res.status(500).json({ error: 'Failed to save the update check setting' });
  }
});

// ── Genre & style taxonomy (docs/Aurora genre and style redesign.md, phase 1) ──
// Coverage of the tag mapping and the phase-1 gate.
router.get('/genre-taxonomy/coverage', adminReadRateLimit, requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 0), 1000);
    const { getMappingCoverage } = await import('../services/genreTaxonomy');
    res.json(await getMappingCoverage(await initDB(), limit));
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Coverage failed' });
  }
});

// Artist-tag backfill (Last.fm / MusicBrainz, optional): status, start, stop.
router.get('/genre-taxonomy/artist-tags/backfill', adminReadRateLimit, requireAdmin, async (_req, res) => {
  try {
    const taxonomy = await import('../services/genreTaxonomy');
    res.json({ ...taxonomy.getArtistTagBackfillStatus(), remaining: await taxonomy.countArtistTagsRemaining(await initDB()) });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Status failed' });
  }
});
router.post('/genre-taxonomy/artist-tags/backfill', adminMutationRateLimit, requireAdmin, async (req, res) => {
  const taxonomy = await import('../services/genreTaxonomy');
  if (req.body?.action === 'stop') taxonomy.stopArtistTagBackfill();
  else taxonomy.startArtistTagBackfill();
  res.json(taxonomy.getArtistTagBackfillStatus());
});

// Fusion (phase 2): the last run's summary, and a full rebuild on request.
router.get('/genre-taxonomy/fusion', adminReadRateLimit, requireAdmin, async (_req, res) => {
  try {
    const { getFusionStatus } = await import('../services/genreTaxonomy');
    res.json({ status: await getFusionStatus() });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Status failed' });
  }
});
router.post('/genre-taxonomy/fusion', adminMutationRateLimit, requireAdmin, async (_req, res) => {
  try {
    const { runFusion } = await import('../services/genreTaxonomy');
    res.json({ status: await runFusion(await initDB()) });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Fusion failed' });
  }
});

// Re-run tag mapping. full=true re-resolves every tag without a manual decision.
router.post('/genre-taxonomy/remap', adminMutationRateLimit, requireAdmin, async (req, res) => {
  try {
    const { runTagMapping } = await import('../services/genreTaxonomy');
    res.json(await runTagMapping(await initDB(), { full: req.body?.full === true }));
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Remap failed' });
  }
});

export default router;
