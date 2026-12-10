import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, ExternalLink, HardDriveDownload, Loader2, Trash2 } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import { useToast } from '../../hooks/useToast';
import { ConfirmModal } from '../ConfirmModal';

interface ExportManifest {
  name: string;
  label: string | null;
  createdAt: string;
  app: { version: string; commit: string };
  schemaFingerprint: string;
  rowCounts: Record<string, number>;
  dump: { bytes: number };
}

interface ExportSchedule {
  enabled: boolean;
  hour: number;
  nextRunAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  failing: boolean;
}

interface ExportsResponse {
  available: { ok: true; method: 'container' | 'host' } | { ok: false; reason: string };
  job: { state: 'running' | 'done' | 'failed'; name?: string; error?: string } | null;
  exports: ExportManifest[];
  keep: number;
  keepScheduled?: number;
  schedule?: ExportSchedule;
  /** Aurora runs from the container image: restore with its own import tool. */
  container?: boolean;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

const formatSize = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const RESTORE_GUIDE_URL = 'https://github.com/destroptor-spec/NorthernLights/blob/main/docs/production_guide.md#moving-to-a-new-server';

/** How an export comes back: on the server, from the shell, with Aurora stopped. */
const RestoreHelp: React.FC<{ latest: string | null; container: boolean }> = ({ latest, container }) => {
  const file = latest ?? '<export>.dump';
  const command = container
    ? `docker compose run --rm aurora node dist-server/scripts/db-import.js /data/backups/${file} --keep-secrets`
    : `npm run db:import -- backups/${file} --keep-secrets`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable (insecure context); the command stays selectable.
    }
  };
  return (
    <div className="bg-[var(--color-surface)] rounded-xl p-4">
      <h4 className="text-lg font-semibold text-[var(--color-text-primary)]">Restoring an export</h4>
      {container ? (
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Restore on the server, in the folder with <code>compose.yaml</code> (use <code>podman-compose</code> with Podman). To
          move to a new server, copy the downloaded <code>.tar</code> into its <code>/data/backups</code> first and put its
          name in the command. Stop Aurora (<code>docker compose stop aurora</code>), run the command, then start it again:
        </p>
      ) : (
        <p className="text-sm text-[var(--color-text-muted)] mt-1">
          Restore on the server, from the Aurora folder. To move to a new server, copy the downloaded <code>.tar</code> into
          its <code>backups/</code> folder first and put its name in the command. Stop Aurora, then run:
        </p>
      )}
      <div className="flex items-center gap-2 mt-3">
        <code className="flex-1 min-w-0 overflow-x-auto whitespace-nowrap font-mono text-xs bg-[var(--glass-bg)] border border-[var(--glass-border)] rounded-lg px-3 py-2 text-[var(--color-text-primary)] select-all">
          {command}
        </code>
        <button onClick={() => void copy()} className="btn btn-ghost btn-sm flex-shrink-0" aria-label="Copy the restore command">
          {copied ? <Check size={14} /> : <Copy size={14} />} Copy
        </button>
      </div>
      <p className="text-sm text-[var(--color-text-muted)] mt-3">
        The import checks the file, restores into a new database and verifies it, then asks before switching; the
        current database is kept. The music must be at the same paths as on the original server. Use{' '}
        <code>--rotate-secrets</code> instead for a test copy.{' '}
        <a href={RESTORE_GUIDE_URL} target="_blank" rel="noreferrer" className="text-[var(--color-primary)] underline inline-flex items-center gap-1">
          Full steps <ExternalLink size={12} />
        </a>
      </p>
    </div>
  );
};

/** The daily export: on or off, at which hour; text only for the last run and a failure. */
const ExportScheduleControls: React.FC<{ schedule: ExportSchedule; saving: boolean; onChange: (next: { enabled: boolean; hour: number }) => void }> = ({ schedule, saving, onChange }) => (
  <div className="border-t border-[var(--glass-border)] pt-3 mb-3">
    <div className="library-toggle-row">
      <div>
        <h5 id="export-schedule-label">Export automatically</h5>
        <p id="export-schedule-description">Every day at the hour you pick, in the server's time zone.</p>
      </div>
      <button
        type="button" role="switch" aria-checked={schedule.enabled}
        aria-labelledby="export-schedule-label" aria-describedby="export-schedule-description"
        aria-busy={saving} disabled={saving}
        className="account-switch after:absolute after:-inset-2 disabled:cursor-wait disabled:opacity-50"
        data-state={schedule.enabled ? 'on' : 'off'}
        onClick={() => onChange({ enabled: !schedule.enabled, hour: schedule.hour })}
      >
        <span aria-hidden="true" className="account-switch__thumb" />
      </button>
    </div>
    {schedule.enabled && (
      <div className="flex flex-wrap items-center gap-3 mt-2">
        <label htmlFor="export-schedule-hour" className="text-sm text-[var(--color-text-primary)]">At</label>
        <select
          id="export-schedule-hour"
          value={schedule.hour}
          disabled={saving}
          onChange={e => onChange({ enabled: true, hour: Number(e.target.value) })}
          className="p-2 rounded-lg border border-[var(--glass-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] focus:outline-none"
        >
          {HOURS.map(hour => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
        </select>
        {schedule.lastSuccessAt && (
          <span className="text-xs text-[var(--color-text-muted)]">Last: {new Date(schedule.lastSuccessAt).toLocaleString()}</span>
        )}
      </div>
    )}
    {schedule.failing && (
      <p role="alert" className="text-sm text-[var(--color-error)] mt-2">
        The automatic export failed{schedule.lastFailureAt ? ` (${new Date(schedule.lastFailureAt).toLocaleString()})` : ''}: {schedule.lastError?.replace(/\.$/, '')}.
        {schedule.enabled ? ' Aurora tries again within an hour.' : ''}
      </p>
    )}
  </div>
);

/**
 * Database exports (docs/database_export_import.md): export now, then download
 * or delete. A running export shows only the button's spinner; text appears
 * only when something failed.
 */
export const DatabaseBackups: React.FC<{ pollIntervalMs?: number }> = ({ pollIntervalMs = 2000 }) => {
  const getAuthHeader = usePlayerStore(state => state.getAuthHeader);
  const { addToast } = useToast();
  const [data, setData] = useState<ExportsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [savingSchedule, setSavingSchedule] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/db/exports', { headers: getAuthHeader() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Server error: ${res.status}`);
      setData(body);
      setLoadError(null);
      return body as ExportsResponse;
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Failed to load exports');
      return null;
    }
  }, [getAuthHeader]);

  useEffect(() => { void load(); }, [load]);

  const running = data?.job?.state === 'running';

  // Poll only while an export runs.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { void load(); }, pollIntervalMs);
    return () => clearInterval(timer);
  }, [running, load, pollIntervalMs]);

  // Report a failure once, when the job we saw running settles as failed,
  // whichever load noticed it.
  const previousJobState = useRef<string | undefined>(undefined);
  useEffect(() => {
    const state = data?.job?.state;
    if (previousJobState.current === 'running' && state === 'failed') addToast(`Export failed: ${data?.job?.error}`, 'error');
    previousJobState.current = state;
  }, [data, addToast]);

  const startExport = async () => {
    const res = await fetch('/api/admin/db/exports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      addToast(body.error || 'Failed to start the export', 'error');
      return;
    }
    await load();
  };

  const download = async (name: string) => {
    const res = await fetch(`/api/admin/db/exports/${encodeURIComponent(name)}/download-ticket`, {
      method: 'POST',
      headers: getAuthHeader(),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || typeof body.url !== 'string') {
      addToast(body.error || 'Failed to start the download', 'error');
      return;
    }
    // A native download streams the file instead of buffering it in memory.
    const link = document.createElement('a');
    link.href = body.url;
    // One .tar with the dump and its manifest (the import needs both).
    link.download = name.replace(/\.dump$/, '.tar');
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const remove = async (name: string) => {
    setPendingDelete(null);
    const res = await fetch(`/api/admin/db/exports/${encodeURIComponent(name)}`, { method: 'DELETE', headers: getAuthHeader() });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      addToast(body.error || 'Failed to delete the export', 'error');
    }
    await load();
  };

  const saveSchedule = async (next: { enabled: boolean; hour: number }) => {
    setSavingSchedule(true);
    try {
      const res = await fetch('/api/admin/db/exports/schedule', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
        body: JSON.stringify(next),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        addToast(body.error || 'Failed to save the schedule', 'error');
        return;
      }
      setData(current => (current ? { ...current, schedule: body.schedule } : current));
    } finally {
      setSavingSchedule(false);
    }
  };

  const unavailable = data && !data.available.ok ? data.available.reason : null;

  return (
    <div className="space-y-4">
      <div className="bg-[var(--color-surface)] rounded-xl p-4">
        <div className="flex justify-between items-start gap-4 mb-4">
          <div>
            <h4 className="text-lg font-semibold text-[var(--color-text-primary)]">Database exports</h4>
            <p className="text-sm text-[var(--color-text-muted)]">
              A complete copy of the database for backups and moving to a new server. Stored on the server: the newest{' '}
              {data?.keepScheduled ?? 7} automatic exports and the newest {data?.keep ?? 10} others are kept.
            </p>
          </div>
          <button
            onClick={() => void startExport()}
            disabled={running || !!unavailable || !data}
            className="btn btn-primary btn-sm flex-shrink-0"
            aria-label="Export database now"
          >
            {running ? <Loader2 size={16} className="animate-spin" /> : <HardDriveDownload size={16} />} Export now
          </button>
        </div>

        {data?.schedule && <ExportScheduleControls schedule={data.schedule} saving={savingSchedule} onChange={next => void saveSchedule(next)} />}

        {unavailable && <p className="text-sm text-[var(--color-error)] mb-3">{unavailable}</p>}
        {loadError && <p className="text-sm text-[var(--color-error)] mb-3">{loadError}</p>}

        {data && data.exports.length === 0 && !running && (
          <p className="text-sm text-[var(--color-text-muted)]">No exports yet.</p>
        )}

        {data && data.exports.length > 0 && (
          <ul className="divide-y divide-[var(--glass-border)]">
            {data.exports.map((manifest) => (
              <li key={manifest.name} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm text-[var(--color-text-primary)] truncate">
                    {new Date(manifest.createdAt).toLocaleString()}
                    {manifest.label && <span className="text-[var(--color-text-muted)]"> · {manifest.label}</span>}
                  </div>
                  <div className="text-xs text-[var(--color-text-muted)] truncate">
                    {formatSize(manifest.dump.bytes)} · {(manifest.rowCounts.tracks ?? 0).toLocaleString()} tracks
                    {' · '}v{manifest.app.version} ({manifest.app.commit}) · schema {manifest.schemaFingerprint.slice(0, 8)}
                  </div>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button onClick={() => void download(manifest.name)} className="btn btn-ghost btn-sm" aria-label={`Download export from ${new Date(manifest.createdAt).toLocaleString()}`}>
                    <Download size={14} /> Download
                  </button>
                  <button
                    onClick={() => setPendingDelete(manifest.name)}
                    disabled={running}
                    className="btn btn-icon btn-danger"
                    aria-label={`Delete export from ${new Date(manifest.createdAt).toLocaleString()}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <RestoreHelp latest={data?.exports[0]?.name ?? null} container={data?.container === true} />

      {pendingDelete && (
        <ConfirmModal
          title="Delete export"
          message="This permanently deletes the export file from the server."
          confirmLabel="Delete"
          confirmTone="danger"
          onConfirm={() => void remove(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  );
};
