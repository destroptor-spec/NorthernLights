import React, { useEffect, useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import { sourceCodeUrl } from '../../utils/sourceCode';

/**
 * Settings → System → Service: what this server runs (M3-5). Read-only, from
 * GET /api/admin/server; nothing here reaches the host. Updates go through
 * norsona-update in the Compose bundle, so the card says when a newer release
 * is published (the daily update check) and what to run.
 */
export interface UpdateCheckData {
    enabled: boolean;
    disabledByEnvironment: boolean;
    checkedAt: string | null;
    available: { version: string; url: string; publishedAt: string | null; preview: boolean } | null;
    failed: boolean;
}

export interface ServerCardData {
    version: string;
    commit: string | null;
    buildDate: string | null;
    schema?: { version: number; known: number; floor: number };
    details?: {
        runtime: { uptimeSeconds: number };
        database: { connected: boolean; postgres: string | null; pgvector: string | null };
        models: { state: 'ready' | 'downloading' | 'failed' | 'missing'; ready: number; total: number; retryAt?: string };
        features: { analysis: { available: boolean; reason?: 'python-missing' | 'models-missing' | 'models-downloading' } };
    };
    container: boolean;
    updatedFrom: { version: string; commit: string | null; at: string } | null;
    backups: {
        last: { name: string; label: string | null; createdAt: string } | null;
        schedule: { enabled: boolean; hour: number; failing: boolean; lastError: string | null; lastFailureAt: string | null } | null;
    };
    update?: UpdateCheckData | null;
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const shortCommit = (commit: string | null) => (commit ? commit.slice(0, 7) : null);

export function formatUptime(seconds: number): string {
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3_600);
    const minutes = Math.floor((seconds % 3_600) / 60);
    const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (days > 0) return hours > 0 ? `${unit(days, 'day')}, ${unit(hours, 'hour')}` : unit(days, 'day');
    if (hours > 0) return minutes > 0 ? `${unit(hours, 'hour')}, ${unit(minutes, 'minute')}` : unit(hours, 'hour');
    return minutes > 0 ? unit(minutes, 'minute') : 'less than a minute';
}

function versionLine(data: ServerCardData): string {
    const parts = [data.version];
    if (data.buildDate) parts.push(`built ${day(data.buildDate)}`);
    const commit = shortCommit(data.commit);
    if (commit) parts.push(commit);
    return parts.join(' · ');
}

function updatedLine(data: ServerCardData): string | null {
    const from = data.updatedFrom;
    if (!from) return null;
    // A checkout changes commit, not version: name the commit then.
    const commit = from.version === data.version ? shortCommit(from.commit) : null;
    return `From ${from.version}${commit ? ` (${commit})` : ''} on ${day(from.at)}`;
}

function databaseLine(data: ServerCardData): { text: string; problem: boolean } {
    const db = data.details?.database;
    if (!db?.connected) return { text: "Can't reach the database", problem: true };
    const parts = [
        // server_version can carry the packager's suffix: "16.16 (Debian 16.16-1.pgdg13+1)".
        db.postgres ? `PostgreSQL ${db.postgres.split(' ')[0]}` : 'PostgreSQL',
        ...(db.pgvector ? [`pgvector ${db.pgvector}`] : []),
        ...(data.schema ? [`schema ${data.schema.version}`] : []),
    ];
    return { text: parts.join(' · '), problem: false };
}

function analysisLine(data: ServerCardData): { text: string; problem: boolean } | null {
    const details = data.details;
    if (!details) return null;
    const { analysis } = details.features;
    if (analysis.available) return { text: 'Ready', problem: false };
    if (analysis.reason === 'python-missing') {
        return { text: 'Python with Essentia is missing, so analysis stores simulated features', problem: true };
    }
    const { models } = details;
    if (models.state === 'downloading') return { text: `Downloading models (${models.ready} of ${models.total})`, problem: false };
    const retry = models.retryAt
        ? `; tries again at ${new Date(models.retryAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
        : '';
    return { text: `Models missing (${models.ready} of ${models.total})${retry}`, problem: true };
}

const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

function backupLines(data: ServerCardData): { text: string; problem: string | null } {
    const { last = null, schedule = null } = data.backups ?? {};
    const parts = [last ? `Last ${new Date(last.createdAt).toLocaleString()}${last.label ? ` (${last.label})` : ''}` : 'None yet'];
    if (schedule) parts.push(schedule.enabled ? `automatic daily at ${hourLabel(schedule.hour)}` : 'automatic exports off');
    const problem = schedule?.failing
        ? `The automatic export failed${schedule.lastFailureAt ? ` (${new Date(schedule.lastFailureAt).toLocaleString()})` : ''}: ${(schedule.lastError ?? 'no reason given').replace(/\.$/, '')}. See Settings → Database → Backups.`
        : null;
    return { text: parts.join(' · '), problem };
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The Updates row: what the last check found. */
const UpdateLine: React.FC<{ update: UpdateCheckData; container: boolean }> = ({ update, container }) => {
    if (!update.enabled) return <>{update.disabledByEnvironment ? 'Not checked: NORSONA_UPDATE_CHECK is off' : 'Not checked'}</>;
    if (update.available) {
        const { version, url, preview } = update.available;
        return (
            <>
                <a href={url} target="_blank" rel="noreferrer" className="text-[var(--color-primary)] underline inline-flex items-center gap-1">
                    {preview ? `Preview ${version}` : version} is available <ExternalLink size={12} aria-hidden="true" />
                </a>
                {container && (
                    <span className="mt-1 block text-[var(--color-text-secondary)]">
                        Run <code className="font-mono">./norsona-update {version}</code> in the folder with <code className="font-mono">compose.yaml</code>.
                    </span>
                )}
            </>
        );
    }
    if (!update.checkedAt) return <>Not checked yet</>;
    return <>{update.failed ? `Couldn't reach GitHub (${when(update.checkedAt)})` : `You have the newest release (checked ${when(update.checkedAt)})`}</>;
};

const Row: React.FC<{ label: string; problem?: boolean; children: React.ReactNode }> = ({ label, problem, children }) => (
    <>
        <dt className="text-[var(--color-text-muted)]">{label}</dt>
        <dd className={`min-w-0 break-words ${problem ? 'text-[var(--color-error)]' : 'text-[var(--color-text-primary)]'}`}>{children}</dd>
    </>
);

export const ServerCard: React.FC = () => {
    const getAuthHeader = usePlayerStore(state => state.getAuthHeader);
    const [data, setData] = useState<ServerCardData | null>(null);
    const [failed, setFailed] = useState(false);
    const [checking, setChecking] = useState(false);

    /** The update check's switch (PUT) and Check now (POST); both answer its new state. */
    const changeUpdateCheck = async (method: 'PUT' | 'POST', enabled?: boolean) => {
        setChecking(true);
        try {
            const res = await fetch('/api/admin/server/update-check', {
                method,
                headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
                ...(method === 'PUT' ? { body: JSON.stringify({ enabled }) } : {}),
            });
            if (res.ok) {
                const update = await res.json() as UpdateCheckData;
                setData(current => (current ? { ...current, update } : current));
            }
        } finally {
            setChecking(false);
        }
    };

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch('/api/admin/server', { headers: getAuthHeader() });
                if (!res.ok) throw new Error(String(res.status));
                const body = await res.json() as ServerCardData;
                if (!cancelled) { setData(body); setFailed(false); }
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => { cancelled = true; };
    }, [getAuthHeader]);

    if (!data && !failed) return null;

    return (
        <section aria-labelledby="server-card-heading" className="mb-6 rounded-xl bg-[var(--color-surface)] p-4">
            <h4 id="server-card-heading" className="text-lg font-semibold text-[var(--color-text-primary)]">Server</h4>
            {failed || !data ? (
                <p role="alert" className="mt-2 text-sm text-[var(--color-error)]">Couldn't read the server status.</p>
            ) : (
                <>
                    <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                        <Row label="Version">{versionLine(data)}</Row>
                        {data.update && (
                            <Row label="Updates" problem={data.update.failed && !data.update.available}>
                                <UpdateLine update={data.update} container={data.container} />
                            </Row>
                        )}
                        {updatedLine(data) && <Row label="Updated">{updatedLine(data)}</Row>}
                        {data.details && <Row label="Running for">{formatUptime(data.details.runtime.uptimeSeconds)}</Row>}
                        {(() => { const db = databaseLine(data); return <Row label="Database" problem={db.problem}>{db.text}</Row>; })()}
                        {(() => { const a = analysisLine(data); return a && <Row label="Analysis" problem={a.problem}>{a.text}</Row>; })()}
                        {(() => {
                            const b = backupLines(data);
                            return (
                                <Row label="Backups">
                                    {b.text}
                                    {b.problem && <span role="alert" className="mt-1 block text-[var(--color-error)]">{b.problem}</span>}
                                </Row>
                            );
                        })()}
                        <Row label="Source">
                            <a href={sourceCodeUrl(data.commit, data.container)} target="_blank" rel="noreferrer" className="text-[var(--color-primary)] underline inline-flex items-center gap-1">
                                Source code <ExternalLink size={12} aria-hidden="true" />
                            </a>
                            <span className="text-[var(--color-text-muted)]"> · AGPL-3.0</span>
                        </Row>
                    </dl>
                    {data.update && (
                        <div className="library-toggle-row mt-4">
                            <div>
                                <h5 id="update-check-label">Check for new releases</h5>
                                <p id="update-check-description">
                                    {data.update.disabledByEnvironment
                                        ? 'Turned off on the server with NORSONA_UPDATE_CHECK.'
                                        : 'Once a day, Norsona asks GitHub which releases are out. It sends nothing about this server.'}
                                </p>
                            </div>
                            <div className="flex items-center gap-2">
                                {data.update.enabled && (
                                    <button type="button" className="btn btn-ghost btn-sm" disabled={checking} aria-busy={checking || undefined} onClick={() => void changeUpdateCheck('POST')}>
                                        {checking && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                                        Check now
                                    </button>
                                )}
                                <button
                                    type="button" role="switch" aria-checked={data.update.enabled}
                                    aria-labelledby="update-check-label" aria-describedby="update-check-description"
                                    disabled={checking || data.update.disabledByEnvironment}
                                    className="account-switch after:absolute after:-inset-2 disabled:cursor-not-allowed disabled:opacity-50"
                                    data-state={data.update.enabled ? 'on' : 'off'}
                                    onClick={() => void changeUpdateCheck('PUT', !data.update!.enabled)}
                                >
                                    <span aria-hidden="true" className="account-switch__thumb" />
                                </button>
                            </div>
                        </div>
                    )}
                    <p className="mt-4 text-xs leading-relaxed text-[var(--color-text-muted)]">
                        {data.container ? (
                            <>
                                To update, run <code className="font-mono text-[var(--color-text-secondary)]">./norsona-update &lt;version&gt;</code> in
                                the folder with <code className="font-mono text-[var(--color-text-secondary)]">compose.yaml</code>. It backs up the
                                database first and goes back to this version if the new one doesn't start (production guide, “Updates”).
                            </>
                        ) : (
                            <>This server runs from a checkout, which is for development. Servers run the container image and update with norsona-update.</>
                        )}
                    </p>
                </>
            )}
        </section>
    );
};
