import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../../store/index';
import { useProviderConnectionTest } from '../../hooks/useProviderConnectionTest';
import { useToast } from '../../hooks/useToast';
import { Trash2, Sparkles, Image as ImageIcon, BookOpen, Disc3, FileText, User, Heart, Tags, Headphones, Star, Ticket, MapPin, Calendar, AlertTriangle, Users, Video, Radio, History } from 'lucide-react';
import { DependencyBadge, DependencyGroup, DependencyInfoBox } from '../DependencyBadge';
import { ProviderOrderEditor } from './ProviderOrderEditor';
import { isLastFmPlan, lastFmProFeaturesOn, type LastFmPlan } from '../../../shared/lastfmPlan';

/** The Last.fm status line: which plan the API key is on and what it unlocks. */
function lastFmPlanBadge(plan: LastFmPlan | null, configured: boolean): { status: 'available' | 'partial' | 'unavailable'; message: string; canCheck: boolean } {
    if (!configured || plan === 'none') return { status: 'unavailable', message: 'Requires API Key and Shared Secret', canCheck: false };
    switch (plan) {
        case 'pro': return { status: 'available', message: 'Last.fm Pro: every feature is on', canCheck: true };
        case 'free': return { status: 'partial', message: 'Last.fm Free: scrobbling only', canCheck: true };
        case 'invalid': return { status: 'unavailable', message: 'Last.fm does not accept this API key', canCheck: true };
        default: return { status: 'partial', message: 'Plan not checked yet', canCheck: true };
    }
}

type MetadataSubTab = 'overview' | 'lastfm' | 'genius' | 'musicbrainz' | 'theaudiodb' | 'fanarttv' | 'jambase' | 'youtube';

type JambaseStatusResp = {
  enabled: boolean;
  hasKey: boolean;
  usage: { yearMonth: string; count: number; lastCallAt: string | null; cap: number; hardStopActive: boolean; stopped: boolean };
  maxSubscriptionsPerUser: number;
  cacheTtlDays: number;
  hardStop: boolean;
  monthlyCap: number;
};

type YoutubeStatusResp = {
  enabled: boolean;
  hasKey: boolean;
  usage: { day: string; count: number; lastCallAt: string | null; cap: number; hardStopActive: boolean; stopped: boolean };
  /** Google refused the stored key on its last call (invalid, restricted, API off). */
  keyProblem?: { message: string; since: string } | null;
};

/** A provider's automatic credit import, as the server reports it (GET /api/library/credits/import/:provider). */
interface CreditsImportStatus {
    state: 'running' | 'paused' | 'idle' | 'off';
    eligible: number;
    lookedUp: number;
    withCredits: number;
    withoutCredits: number;
    failed: number;
    creditRows: number;
    remaining: number;
    resumesAt: number | null;
    pauseReason: 'rate-limit' | 'failures' | null;
    lastFinishedAt: number | null;
}

// The credit imports run on the server by themselves; the tab only shows their
// progress, polled while it's open (and the poll nudges an idle import to start
// when it has new work).
function useCreditsImport(provider: 'musicbrainz' | 'genius', enabled: boolean, getAuthHeader: () => Record<string, string>) {
    const [status, setStatus] = useState<CreditsImportStatus | null>(null);
    useEffect(() => {
        if (!enabled) { setStatus(null); return; }
        let cancelled = false;
        const load = async () => {
            try {
                const res = await fetch(`/api/library/credits/import/${provider}`, { headers: getAuthHeader() });
                if (res.ok && !cancelled) setStatus(await res.json());
            } catch { /* transient: the next poll tries again */ }
        };
        void load();
        const timer = window.setInterval(() => { void load(); }, 5000);
        return () => { cancelled = true; window.clearInterval(timer); };
    }, [provider, enabled, getAuthHeader]);
    return status;
}

const formatTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A credit import's progress: what it's doing in words, and a bar while it works. */
const CreditsImportPanel: React.FC<{ title: string; providerName: string; status: CreditsImportStatus | null }> = ({ title, providerName, status }) => {
    const pct = status && status.eligible > 0 ? Math.min(100, Math.floor((status.lookedUp / status.eligible) * 100)) : 0;
    const counts = status
        ? `${status.lookedUp.toLocaleString()} of ${status.eligible.toLocaleString()} tracks looked up · ${status.withCredits.toLocaleString()} with credits`
        : '';
    let line = 'Reading the import\u2019s progress\u2026';
    if (status) {
        if (status.state === 'running') line = `Importing in the background. ${counts}`;
        else if (status.state === 'paused') line = status.pauseReason === 'rate-limit'
            ? `Paused: ${providerName} asked Aurora to slow down. Carries on at ${formatTime(status.resumesAt ?? Date.now())}. ${counts}`
            : `Paused after repeated errors from ${providerName}. Tries again at ${formatTime(status.resumesAt ?? Date.now())}. ${counts}`;
        else if (status.state === 'off') line = `${providerName} isn\u2019t set up, so nothing is imported.`;
        else if (status.eligible === 0) line = `No tracks ${providerName} can look up yet.`;
        else line = `Every track is looked up: ${status.withCredits.toLocaleString()} of ${status.eligible.toLocaleString()} have credits (${status.creditRows.toLocaleString()} credit rows). New tracks are looked up as they arrive.`;
    }
    const showBar = !!status && status.eligible > 0 && (status.state === 'running' || status.state === 'paused');
    return (
        <div className="bg-[var(--color-surface)] rounded-2xl p-5 mb-4 shadow-sm"role="status"aria-live="polite">
            <div className="text-sm font-semibold text-[var(--color-text-primary)]">{title}</div>
            <div className="text-xs text-[var(--color-text-muted)] mt-1">{line}</div>
            {showBar && (
                <div className="mt-3">
                    <div
                        className="h-1.5 w-full rounded-full bg-[var(--glass-border)] overflow-hidden"
                        role="progressbar"
                        aria-label={`${title}: tracks looked up`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct}
                    >
                        <div className="h-full rounded-full bg-[var(--color-primary)] transition-[width] duration-500 ease-out" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="text-[10px] text-[var(--color-text-muted)] mt-1 tabular-nums">
                        {pct}% · {status!.remaining.toLocaleString()} to go
                        {status!.withoutCredits > 0 && ` · ${status!.withoutCredits.toLocaleString()} without credits on ${providerName}`}
                    </div>
                </div>
            )}
        </div>
    );
};

export const MetadataTab: React.FC = () => {
    const lastFmApiKey = usePlayerStore(state => state.lastFmApiKey);
    const setLastFmApiKey = usePlayerStore(state => state.setLastFmApiKey);
    const lastFmSharedSecret = usePlayerStore(state => state.lastFmSharedSecret);
    const setLastFmSharedSecret = usePlayerStore(state => state.setLastFmSharedSecret);
    const lastFmPlan = usePlayerStore(state => state.lastFmPlan);
    const setLastFmPlan = usePlayerStore(state => state.setLastFmPlan);

    const geniusApiKey = usePlayerStore(state => state.geniusApiKey);
    const setGeniusApiKey = usePlayerStore(state => state.setGeniusApiKey);

    const musicBrainzEnabled = usePlayerStore(state => state.musicBrainzEnabled);
    const setMusicBrainzEnabled = usePlayerStore(state => state.setMusicBrainzEnabled);
    const musicBrainzClientId = usePlayerStore(state => state.musicBrainzClientId);
    const setMusicBrainzClientId = usePlayerStore(state => state.setMusicBrainzClientId);
    const musicBrainzClientSecret = usePlayerStore(state => state.musicBrainzClientSecret);
    const setMusicBrainzClientSecret = usePlayerStore(state => state.setMusicBrainzClientSecret);
    const musicBrainzConnected = usePlayerStore(state => state.musicBrainzConnected);
    const setMusicBrainzConnected = usePlayerStore(state => state.setMusicBrainzConnected);
    const musicBrainzRedirectUri = usePlayerStore(state => state.musicBrainzRedirectUri);
    const setMusicBrainzRedirectUri = usePlayerStore(state => state.setMusicBrainzRedirectUri);
    const metadataProviderPriority = usePlayerStore(state => state.metadataProviderPriority);
    const theAudioDbApiKey = usePlayerStore(state => state.theAudioDbApiKey);
    const fanartTvApiKey = usePlayerStore(state => state.fanartTvApiKey);
    const jambaseEnabled = usePlayerStore(state => state.jambaseEnabled);
    const jambaseMaxSubscriptionsPerUser = usePlayerStore(state => state.jambaseMaxSubscriptionsPerUser);
    const jambaseCacheTtlDays = usePlayerStore(state => state.jambaseCacheTtlDays);
    const jambaseMonthlyCap = usePlayerStore(state => state.jambaseMonthlyCap);
    const jambaseHardStop = usePlayerStore(state => state.jambaseHardStop);
    const youtubeEnabled = usePlayerStore(state => state.youtubeEnabled);
    const youtubeApiKey = usePlayerStore(state => state.youtubeApiKey);
    const youtubeCacheTtlDays = usePlayerStore(state => state.youtubeCacheTtlDays);
    const youtubeDailyQuotaCap = usePlayerStore(state => state.youtubeDailyQuotaCap);
    const youtubeHardStop = usePlayerStore(state => state.youtubeHardStop);
    const setSettings = usePlayerStore(state => state.setSettings);
    const getAuthHeader = usePlayerStore(state => state.getAuthHeader);
    const { addToast } = useToast();

    // ─── Track-credit imports (MusicBrainz / Genius) ──────────────────
    // Aurora fills track_artist_credits from on-disk tags during every scan.
    // The server layers rows from connected providers on top, by itself; these
    // only read its progress.
    const mbCredits = useCreditsImport('musicbrainz', musicBrainzConnected, getAuthHeader);
    const geniusCredits = useCreditsImport('genius', !!geniusApiKey, getAuthHeader);

    const showToast = useCallback((msg: string, type: 'success' | 'error' | 'info') => addToast(msg, type), [addToast]);
    const checkingLastFmPlan = useRef(false);
    const checkLastFmPlan = useCallback(async () => {
        if (checkingLastFmPlan.current) return;
        checkingLastFmPlan.current = true;
        try {
            const res = await fetch('/api/providers/lastfm/plan/check', { method: 'POST', headers: usePlayerStore.getState().getAuthHeader() });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !isLastFmPlan(data.plan)) throw new Error(data.error || 'Could not reach Last.fm');
            setLastFmPlan(data.plan, typeof data.checkedAt === 'string' ? data.checkedAt : null);
            if (data.plan === 'unknown') showToast('Could not reach Last.fm. Try again later', 'error');
        } catch (err) {
            showToast((err as Error).message || 'Could not reach Last.fm', 'error');
        } finally {
            checkingLastFmPlan.current = false;
        }
    }, [setLastFmPlan, showToast]);

    const [metadataTab, setMetadataTab] = useState<MetadataSubTab>('overview');
    const [mbShowOverride, setMbShowOverride] = useState(false);

    // Jambase live status (server-fetched — includes monthly usage and whether the
    // env JAMBASE_API_KEY is set).
    const [jambaseStatus, setJambaseStatus] = useState<JambaseStatusResp | null>(null);
    const [jambaseTestStatus, setJambaseTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
    const [jambaseTestMessage, setJambaseTestMessage] = useState('');

    const refreshJambaseStatus = useCallback(async () => {
        try {
            const res = await fetch('/api/providers/jambase/status', { headers: getAuthHeader() });
            if (res.ok) {
                const data = await res.json() as JambaseStatusResp;
                setJambaseStatus(data);
            }
        } catch {}
    }, [getAuthHeader]);

    useEffect(() => {
        if (metadataTab === 'jambase') {
            refreshJambaseStatus();
        }
    }, [metadataTab, refreshJambaseStatus]);

    // YouTube live status (server-fetched — whether a key is stored + daily usage).
    const [youtubeStatus, setYoutubeStatus] = useState<YoutubeStatusResp | null>(null);
    const [youtubeStatusState, setYoutubeStatusState] = useState<'loading' | 'ready' | 'error'>('loading');
    const youtubeStatusRequest = useRef(0);
    const [youtubeTestStatus, setYoutubeTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
    const [youtubeTestMessage, setYoutubeTestMessage] = useState('');

    const refreshYoutubeStatus = useCallback(async () => {
        const request = ++youtubeStatusRequest.current;
        setYoutubeStatusState('loading');
        try {
            const res = await fetch('/api/providers/youtube/status', { headers: getAuthHeader(), cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json() as YoutubeStatusResp;
            if (request !== youtubeStatusRequest.current) return;
            setYoutubeStatus(data);
            setYoutubeStatusState('ready');
        } catch {
            if (request !== youtubeStatusRequest.current) return;
            setYoutubeStatus(null);
            setYoutubeStatusState('error');
        }
    }, [getAuthHeader]);

    useEffect(() => {
        if (metadataTab === 'youtube') {
            void refreshYoutubeStatus();
        }
        return () => { youtubeStatusRequest.current++; };
    }, [metadataTab, refreshYoutubeStatus]);

    // Effective redirect URI the server will use (override if set, else SERVER_URL default)
    const [mbEffectiveRedirectUri, setMbEffectiveRedirectUri] = useState<string>('');
    const [lfmCallbackUri, setLfmCallbackUri] = useState<string>('');
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const headers = getAuthHeader();
                const [mbRes, lfmRes] = await Promise.all([
                    fetch('/api/providers/musicbrainz/status', { headers }),
                    fetch('/api/providers/lastfm/status', { headers }),
                ]);
                const [mbData, lfmData] = await Promise.all([
                    mbRes.json().catch(() => ({})),
                    lfmRes.json().catch(() => ({})),
                ]);
                if (!cancelled && mbRes.ok && mbData.redirectUri) setMbEffectiveRedirectUri(mbData.redirectUri);
                if (!cancelled && lfmRes.ok && lfmData.callbackUri) setLfmCallbackUri(lfmData.callbackUri);
            } catch {}
        })();
        return () => { cancelled = true; };
    }, [getAuthHeader, musicBrainzRedirectUri]);

    const {
        lastFmStatus,
        lastFmMessage,
        geniusStatus,
        geniusMessage,
        musicBrainzStatus,
        musicBrainzMessage,
        testLastFm,
        testGenius,
        testMusicBrainz,
        theAudioDbStatus,
        theAudioDbMessage,
        fanartTvStatus,
        fanartTvMessage,
        testTheAudioDb,
        testFanartTv,
    } = useProviderConnectionTest();

    const lastFmBadgeState = lastFmPlanBadge(lastFmPlan, !!(lastFmApiKey && lastFmSharedSecret));
    const lastFmBadge = (
        <DependencyBadge
            label="Last.fm Integration"
            status={lastFmBadgeState.status}
            message={lastFmBadgeState.message}
            actionLabel={lastFmBadgeState.canCheck ? 'Check again' : undefined}
            onAction={lastFmBadgeState.canCheck ? checkLastFmPlan : undefined}
        />
    );
    // The Pro features are off on any plan but Pro (and while it is unknown, on).
    const lastFmProLock = lastFmApiKey && !lastFmProFeaturesOn(lastFmPlan) ? 'Needs Pro' : undefined;
    const geniusBadge = (
        <DependencyBadge
            label="Genius Integration"
            status={geniusApiKey ? 'available' : 'unavailable'}
            message={geniusApiKey ? 'Connected & ready for lyrics/artwork' : 'Requires Access Token'}
        />
    );
    const musicBrainzBadge = (
        <DependencyBadge
            label="MusicBrainz Application"
            status={musicBrainzConnected ? 'available' : (musicBrainzEnabled ? 'partial' : 'unavailable')}
            message={musicBrainzConnected ? 'Ready for metadata, tags, and rating sync' : (musicBrainzEnabled ? 'Requires OAuth Authorization' : 'Integration currently disabled')}
        />
    );
    const theAudioDbBadge = (
        <DependencyBadge
            label="TheAudioDB Integration"
            status={theAudioDbApiKey ? 'available' : 'unavailable'}
            message={theAudioDbApiKey ? 'Ready for artist pictures, banners, bios, album covers, CD art and artist facts' : 'Requires an API key'}
        />
    );
    const fanartTvBadge = (
        <DependencyBadge
            label="fanart.tv Integration"
            status={fanartTvApiKey ? 'available' : 'unavailable'}
            message={fanartTvApiKey ? 'Ready for artist banners, pictures, album covers and CD art' : 'Requires an API key'}
        />
    );
    const jambaseBadge = (
        <DependencyBadge
            label="Jambase Integration"
            status={jambaseEnabled && jambaseStatus?.hasKey ? 'available' : (jambaseEnabled ? 'partial' : 'unavailable')}
            message={jambaseEnabled && jambaseStatus?.hasKey
                ? 'Ready for tour dates and live event discovery'
                : jambaseEnabled
                    ? 'Set JAMBASE_API_KEY in server environment'
                    : 'Integration currently disabled'}
        />
    );
    const youtubeKeyProblem = youtubeEnabled && youtubeApiKey ? youtubeStatus?.keyProblem : null;
    const youtubeBadge = (
        <DependencyBadge
            label="YouTube Integration"
            status={youtubeKeyProblem ? 'unavailable' : youtubeEnabled && youtubeApiKey ? 'available' : (youtubeEnabled ? 'partial' : 'unavailable')}
            message={youtubeKeyProblem
                ? `Google rejected the API key: ${youtubeKeyProblem.message}`
                : youtubeEnabled && youtubeApiKey
                ? 'Configured for artist videos and mobile backgrounds'
                : youtubeEnabled
                    ? 'Requires a YouTube Data API key'
                    : 'Integration currently disabled'}
        />
    );

    return (
        <div className="settings-section mb-8">
            <div className="settings-section-header mb-4">
                <h3 className="text-xl font-bold text-[var(--color-text-primary)]">Metadata Providers</h3>
            </div>
            <p className="text-sm text-[var(--color-text-muted)] mb-6">
                Configure external APIs to enrich your local library with imagery, biographies, tags, popularity signals, likes sync, and high-quality album art.
            </p>

            {/* Sub-tabs */}
            <div className="flex gap-2 mb-6 flex-wrap">
                <button
                    onClick={() => setMetadataTab('overview')}
                    className={`btn-tab ${metadataTab === 'overview' ? 'active' : ''}`}
                >
                    Overview
                </button>
                <button
                    onClick={() => setMetadataTab('lastfm')}
                    className={`btn-tab ${metadataTab === 'lastfm' ? 'active' : ''}`}
                >
                    Last.fm
                </button>
                <button
                    onClick={() => setMetadataTab('genius')}
                    className={`btn-tab ${metadataTab === 'genius' ? 'active' : ''}`}
                >
                    Genius
                </button>
                <button
                    onClick={() => setMetadataTab('musicbrainz')}
                    className={`btn-tab ${metadataTab === 'musicbrainz' ? 'active' : ''}`}
                >
                    MusicBrainz
                </button>
                <button
                    onClick={() => setMetadataTab('theaudiodb')}
                    className={`btn-tab ${metadataTab === 'theaudiodb' ? 'active' : ''}`}
                >
                    TheAudioDB
                </button>
                <button
                    onClick={() => setMetadataTab('fanarttv')}
                    className={`btn-tab ${metadataTab === 'fanarttv' ? 'active' : ''}`}
                >
                    fanart.tv
                </button>
                <button
                    onClick={() => setMetadataTab('jambase')}
                    className={`btn-tab ${metadataTab === 'jambase' ? 'active' : ''}`}
                >
                    Jambase
                </button>
                <button
                    onClick={() => setMetadataTab('youtube')}
                    className={`btn-tab ${metadataTab === 'youtube' ? 'active' : ''}`}
                >
                    YouTube
                </button>
            </div>

            {metadataTab === 'overview' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {lastFmBadge}
                            {geniusBadge}
                            {musicBrainzBadge}
                            {theAudioDbBadge}
                            {fanartTvBadge}
                            {jambaseBadge}
                            {youtubeBadge}
                        </DependencyGroup>
                    </div>

                    {/* Default Provider Configuration */}
                    <div className="mt-8 pt-6 border-t border-[var(--glass-border)]">
                        <h4 className="text-lg font-semibold text-[var(--color-text-primary)] mb-1">Provider order</h4>
                        <p className="text-sm text-[var(--color-text-muted)] mb-4">
                            Aurora asks each item’s providers from the top and keeps the first one that has it. Drag to reorder. New order applies to new lookups; clear the cache below to look everything up again.
                        </p>
                        <div className="mb-6">
                            <ProviderOrderEditor
                                priority={metadataProviderPriority}
                                connected={{ lastfm: !!lastFmApiKey, genius: !!geniusApiKey, musicbrainz: musicBrainzEnabled, theaudiodb: !!theAudioDbApiKey, fanarttv: !!fanartTvApiKey, listenbrainz: true, wikipedia: musicBrainzEnabled, wikimedia: musicBrainzEnabled }}
                                onChange={(next) => setSettings({ metadataProviderPriority: next })}
                            />
                        </div>
                        <button
                            onClick={async () => {
                                try {
                                    const authHeaders = getAuthHeader();
                                    const res = await fetch('/api/providers/external/refresh', { method: 'POST', headers: authHeaders });
                                    const data = await res.json();
                                    if (!res.ok || data.error) {
                                        showToast(data.error || 'Failed to clear cache', 'error');
                                    } else {
                                        // Pull the freshly-cleared entity rows so the grid drops the old
                                        // images immediately; the server is re-fetching them in the
                                        // background and a later refresh will show the new pictures.
                                        await usePlayerStore.getState().fetchLibraryFromServer();
                                        showToast('Cleared — re-fetching artist images in the background', 'success');
                                    }
                                } catch (e: any) {
                                    showToast(e?.message || 'Network error', 'error');
                                }
                            }}
                            className="btn btn-ghost btn-sm flex items-center gap-2 text-amber-600 dark:text-amber-500 hover:text-amber-700 dark:hover:text-amber-400 hover:bg-amber-500/10 border-amber-500/20"
                        >
                            <Trash2 size={14} /> Clear cached images &amp; bios
                        </button>
                    </div>
                </div>
            )}

            {metadataTab === 'lastfm' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {lastFmBadge}
                        </DependencyGroup>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-3">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">Works on Last.fm Free</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox
                                title="Scrobbling"
                                description="Each listener's plays and now playing go to their own Last.fm profile"
                                icon={<Radio size={16} />}
                            />
                            <DependencyInfoBox
                                title="Connect Accounts"
                                description="Listeners link their Last.fm account under Settings → Scrobbling"
                                icon={<User size={16} />}
                            />
                        </div>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-1">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">Needs Last.fm Pro</span>
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)] mb-3">
                            Since 1 December 2026 Last.fm only answers these when the account that owns the API key has Pro. Listeners don't need Pro.
                        </p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox
                                title="Scrobble History"
                                description="Plays scrobbled from other apps count in a listener's Wrapped"
                                icon={<History size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Artist Imagery"
                                description="High-quality artist portraits shown on artist pages and in the now-playing view"
                                icon={<ImageIcon size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Artist Biographies"
                                description="Rich narrative bios displayed on artist detail pages"
                                icon={<BookOpen size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Popular Artist Tracks"
                                description="Ranks the artist's top Last.fm songs, then features the ones already in your Aurora library. Without Pro, ListenBrainz can rank them instead (Overview → Popular tracks)"
                                icon={<Headphones size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Like Sync"
                                description="Aurora's heart action sends Last.fm love/unlove in parallel with the local like"
                                icon={<Heart size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Community Tags"
                                description="Artist tag counts are merged with MusicBrainz to power community tag chips"
                                icon={<Tags size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Album Artwork Fallback"
                                description="Cover art fetched when local files have no embedded artwork"
                                icon={<Disc3 size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Genre Imagery"
                                description="Representative images powering the genre browser tiles"
                                icon={<ImageIcon size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Album Descriptions & Tags"
                                description="The description and tags in an album's About card"
                                icon={<FileText size={16} />}
                                lockedReason={lastFmProLock}
                            />
                            <DependencyInfoBox
                                title="Listener Counts"
                                description="How many listen to an artist (in its At a glance) and to an album (listeners and plays on its page)"
                                icon={<Headphones size={16} />}
                                lockedReason={lastFmProLock}
                            />
                        </div>
                    </div>

                    <div className="bg-[var(--color-surface)] rounded-2xl p-5 flex flex-col gap-3 shadow-sm">
                        <input type="text" value={lastFmApiKey} onChange={e => setLastFmApiKey(e.target.value)} placeholder="API Key" className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors" />
                        <input type="password" value={lastFmSharedSecret} onChange={e => setLastFmSharedSecret(e.target.value)} placeholder="Shared Secret" className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors" />
                        <div className="flex flex-col gap-2 mt-2 pt-3 border-t border-[var(--glass-border)]">
                            <label className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">Callback URL</label>
                            <p className="text-xs text-[var(--color-text-muted)]">
                                Register this exact URL as the callback URL in your Last.fm API account. Aurora appends one-time auth parameters automatically during connect.
                            </p>
                            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-background border border-[var(--glass-border)]">
                                <code className="flex-1 text-xs text-[var(--color-text-primary)] break-all font-mono">
                                    {lfmCallbackUri || 'Loading…'}
                                </code>
                                <button
                                    type="button"
                                    onClick={async () => {
                                        if (!lfmCallbackUri) return;
                                        try {
                                            await navigator.clipboard.writeText(lfmCallbackUri);
                                            showToast('Copied Last.fm callback URL', 'success');
                                        } catch {
                                            showToast('Failed to copy', 'error');
                                        }
                                    }}
                                    className="text-xs text-[var(--color-primary)] hover:underline disabled:opacity-50 flex-shrink-0"
                                    disabled={!lfmCallbackUri}
                                >Copy</button>
                            </div>
                        </div>
                        <div className="flex items-center gap-3">
                            <button onClick={() => testLastFm(lastFmApiKey)} disabled={lastFmStatus === 'testing' || !lastFmApiKey} className="btn btn-ghost btn-sm whitespace-nowrap disabled:opacity-50">{lastFmStatus === 'testing' ? 'Testing...' : 'Test Connection'}</button>
                            {lastFmStatus === 'success' && <span className="text-green-500 font-semibold text-xs">✓ {lastFmMessage}</span>}
                            {lastFmStatus === 'error' && <span className="text-red-500 font-semibold text-xs">✗ {lastFmMessage}</span>}
                        </div>
                    </div>
                </div>
            )}

            {metadataTab === 'genius' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {geniusBadge}
                        </DependencyGroup>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-3">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">Features requiring Genius</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox
                                title="Song Lyrics"
                                description="Full lyrics panel for the currently playing track"
                                icon={<FileText size={16} />}
                            />
                            <DependencyInfoBox
                                title="Artist Imagery"
                                description="Alternative source for artist portraits when Last.fm is unavailable"
                                icon={<ImageIcon size={16} />}
                            />
                            <DependencyInfoBox
                                title="Artist Hero Artwork"
                                description="Secondary Genius header artwork used for faded artist page hero backgrounds"
                                icon={<ImageIcon size={16} />}
                            />
                            <DependencyInfoBox
                                title="Artist Biographies"
                                description="Fallback artist bios for artist detail pages"
                                icon={<BookOpen size={16} />}
                            />
                            <DependencyInfoBox
                                title="Album Artwork Fallback"
                                description="Alternative cover art source when local files are missing artwork"
                                icon={<Disc3 size={16} />}
                            />
                            <DependencyInfoBox
                                title="Track Credits"
                                description="Producer and writer credits per track, layered on top of tag-derived credits. Useful for hip-hop, pop, and electronic libraries where tags often miss producers."
                                icon={<Users size={16} />}
                            />
                        </div>
                    </div>

                    {/* Genius credit import: automatic on the server; progress only. */}
                    {!!geniusApiKey && (
                        <CreditsImportPanel title="Producer and writer credits" providerName="Genius" status={geniusCredits} />
                    )}

                    <div className="bg-[var(--color-surface)] rounded-2xl p-5 flex flex-col gap-3 shadow-sm">
                        <div className="flex gap-2">
                            <input type="text" value={geniusApiKey} onChange={e => setGeniusApiKey(e.target.value)} placeholder="Access Token" className="flex-1 p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors" />
                            <button onClick={() => testGenius(geniusApiKey)} disabled={geniusStatus === 'testing' || !geniusApiKey} className="btn btn-ghost btn-sm whitespace-nowrap disabled:opacity-50">{geniusStatus === 'testing' ? 'Testing...' : 'Test Connection'}</button>
                        </div>
                        {geniusStatus === 'success' && <span className="text-green-500 font-semibold text-xs">✓ {geniusMessage}</span>}
                        {geniusStatus === 'error' && <span className="text-red-500 font-semibold text-xs">✗ {geniusMessage}</span>}
                    </div>
                </div>
            )}

            {metadataTab === 'musicbrainz' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {musicBrainzBadge}
                        </DependencyGroup>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-3">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">Features requiring MusicBrainz</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox
                                title="High-Resolution Album Art"
                                description="Cover Art Archive covers as the highest-quality album artwork, and scans of the disc for the record that rolls out of an album's cover"
                                icon={<Disc3 size={16} />}
                            />
                            <DependencyInfoBox
                                title="Authoritative Artist Data"
                                description="Canonical artist metadata (type, country, formation and dissolution dates)"
                                icon={<User size={16} />}
                            />
                            <DependencyInfoBox
                                title="Release Groups"
                                description="Which release group an album belongs to, so fanart.tv and TheAudioDB can find it when its files name only the release"
                                icon={<FileText size={16} />}
                            />
                            <DependencyInfoBox
                                title="Recording Studios"
                                description="Where an album was recorded, in its At a glance. Asked the first time an album is opened, then kept for 90 days"
                                icon={<MapPin size={16} />}
                            />
                            <DependencyInfoBox
                                title="Favorite Rating Sync"
                                description="Aurora's heart action writes a 5-star recording rating, and removes it when unhearted"
                                icon={<Star size={16} />}
                            />
                            <DependencyInfoBox
                                title="Community Tags & Genres"
                                description="Artist tags and genre votes are merged with Last.fm for deduped community chips"
                                icon={<Tags size={16} />}
                            />
                            <DependencyInfoBox
                                title="ISRC &amp; Recording Lookup"
                                description="Identify tracks by ISRC or MBID to match them against the global database"
                                icon={<BookOpen size={16} />}
                            />
                            <DependencyInfoBox
                                title="Track Credits"
                                description="Composer, conductor, performer (with instrument), producer, mixer, remixer, engineer, arranger, and lyricist credits per track. Layered on top of tag-derived credits — never replaces them."
                                icon={<Users size={16} />}
                            />
                        </div>
                    </div>

                    {/* MusicBrainz credit import: automatic on the server; progress only. */}
                    {musicBrainzConnected && (
                        <CreditsImportPanel title="Role credits" providerName="MusicBrainz" status={mbCredits} />
                    )}

                    <div className="bg-[var(--color-surface)] rounded-2xl p-5 flex flex-col shadow-sm">

                        {/* Clarification Alert */}
                        <div className="bg-blue-500/5 dark:bg-blue-500/10 border border-blue-500/10 dark:border-blue-500/20 rounded-lg p-3 mb-4 text-xs text-blue-700 dark:text-blue-200">
                            <strong>Note:</strong> This OAuth integration powers user-level MusicBrainz features such as ratings, private tag/genre access, and collection-capable authorization. It is separate from the imported <em>MusicBrainz Database</em> used by the Genre Matrix tool in the Database tab.
                        </div>

                        <div className="flex items-center justify-between mb-4">
                            <label className="text-sm font-medium text-[var(--color-text-primary)]">{musicBrainzEnabled ? 'Integration Enabled' : 'Integration Disabled'}</label>
                            <button onClick={() => setMusicBrainzEnabled(!musicBrainzEnabled)} className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors flex-shrink-0 ${musicBrainzEnabled ? 'bg-[var(--color-primary)]' : 'bg-gray-200 dark:bg-[var(--color-bg-tertiary)]'}`}><span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${musicBrainzEnabled ? 'translate-x-6' : 'translate-x-1'}`} /></button>
                        </div>

                        {musicBrainzEnabled && (
                            <div className="flex flex-col gap-3 mt-1 border-t border-[var(--glass-border)] pt-4">
                                <input type="text" value={musicBrainzClientId} onChange={e => setMusicBrainzClientId(e.target.value)} placeholder="Client ID" className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors" />
                                <input type="password" value={musicBrainzClientSecret} onChange={e => setMusicBrainzClientSecret(e.target.value)} placeholder="Client Secret" className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors" />
                                <div className="flex flex-col gap-2 mt-2 pt-3 border-t border-[var(--glass-border)]">
                                    <label className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">Callback / Redirect URI</label>
                                    <p className="text-xs text-[var(--color-text-muted)]">
                                        Register this exact URL as the Callback URL in your{' '}
                                        <a href="https://musicbrainz.org/account/applications" target="_blank" rel="noreferrer" className="text-[var(--color-primary)] underline">MusicBrainz OAuth application</a>.
                                        Mismatches cause <code>invalid_request: Mismatched redirect URI</code>.
                                    </p>
                                    <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-background border border-[var(--glass-border)]">
                                        <code className="flex-1 text-xs text-[var(--color-text-primary)] break-all font-mono">
                                            {musicBrainzRedirectUri.trim() || mbEffectiveRedirectUri || 'Loading…'}
                                        </code>
                                        <button
                                            type="button"
                                            onClick={async () => {
                                                const uri = musicBrainzRedirectUri.trim() || mbEffectiveRedirectUri;
                                                if (!uri) return;
                                                try {
                                                    await navigator.clipboard.writeText(uri);
                                                    showToast('Copied redirect URI', 'success');
                                                } catch {
                                                    showToast('Failed to copy', 'error');
                                                }
                                            }}
                                            className="text-xs text-[var(--color-primary)] hover:underline disabled:opacity-50 flex-shrink-0"
                                            disabled={!musicBrainzRedirectUri.trim() && !mbEffectiveRedirectUri}
                                        >Copy</button>
                                    </div>
                                    {(mbShowOverride || musicBrainzRedirectUri.trim()) ? (
                                        <input
                                            type="text"
                                            value={musicBrainzRedirectUri}
                                            onChange={e => setMusicBrainzRedirectUri(e.target.value)}
                                            placeholder="Override URL (leave blank to use server default)"
                                            autoFocus={mbShowOverride && !musicBrainzRedirectUri}
                                            className="w-full p-2 text-xs rounded-lg border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                                        />
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => setMbShowOverride(true)}
                                            className="text-xs text-[var(--color-primary)] hover:underline self-start"
                                        >Use override URL</button>
                                    )}
                                </div>
                                <div className="flex gap-2 items-center mt-2">
                                    <button onClick={() => testMusicBrainz()} disabled={musicBrainzStatus === 'testing'} className="btn btn-ghost btn-sm whitespace-nowrap disabled:opacity-50">{musicBrainzStatus === 'testing' ? 'Testing...' : 'Test Connection'}</button>
                                    {musicBrainzStatus === 'success' && <span className="text-green-500 font-semibold text-xs drop-shadow-sm">✓ {musicBrainzMessage}</span>}
                                    {musicBrainzStatus === 'error' && <span className="text-red-500 font-semibold text-xs">✗ {musicBrainzMessage}</span>}
                                    {musicBrainzConnected ? (
                                        <div className="ml-auto flex items-center gap-3">
                                            <span className="text-green-500 font-semibold text-xs drop-shadow-sm">✓ Connected</span>
                                            <button onClick={async () => {
                                                try {
                                                    const authHeaders = getAuthHeader();
                                                    await fetch('/api/providers/musicbrainz/disconnect', { method: 'POST', headers: authHeaders });
                                                    setMusicBrainzConnected(false);
                                                    showToast('MusicBrainz disconnected', 'info');
                                                } catch (e: any) {
                                                    showToast(e?.message || 'Failed to disconnect', 'error');
                                                }
                                            }} className="btn btn-danger btn-sm">Remove access</button>
                                        </div>
                                    ) : (
                                        <button onClick={async () => {
                                            try {
                                                const authHeaders = usePlayerStore.getState().getAuthHeader();
                                                // Persist credentials server-side before the OAuth hop — the
                                                // authorize route reads Client ID/Secret from system settings.
                                                const saveRes = await fetch('/api/settings', {
                                                    method: 'POST',
                                                    headers: { 'Content-Type': 'application/json', ...authHeaders },
                                                    body: JSON.stringify({
                                                        musicBrainzEnabled: true,
                                                        musicBrainzClientId,
                                                        musicBrainzClientSecret,
                                                        musicBrainzRedirectUri: musicBrainzRedirectUri.trim(),
                                                    }),
                                                });
                                                if (!saveRes.ok) {
                                                    const err = await saveRes.json().catch(() => ({}));
                                                    showToast(err.error || 'Failed to save credentials', 'error');
                                                    return;
                                                }
                                                // Fetch the authorize URL and redirect — the endpoint returns
                                                // JSON `{url}`, so a plain window.location.href to it would
                                                // just show JSON instead of navigating to MusicBrainz.
                                                const res = await fetch(`/api/providers/musicbrainz/authorize?origin=${encodeURIComponent(window.location.origin)}`, { headers: authHeaders });
                                                const data = await res.json().catch(() => ({}));
                                                if (!res.ok || !data.url) {
                                                    showToast(data.error || 'Failed to start authorization', 'error');
                                                    return;
                                                }
                                                window.location.href = data.url;
                                            } catch (e: any) {
                                                showToast(e?.message || 'Network error', 'error');
                                            }
                                        }} disabled={!musicBrainzClientId || !musicBrainzClientSecret} className="btn btn-primary btn-sm disabled:opacity-50 ml-auto">Authorize Application</button>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {metadataTab === 'theaudiodb' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {theAudioDbBadge}
                        </DependencyGroup>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-3">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">What TheAudioDB adds</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox title="Artist pictures and banners" description="Artist photos, and fanart for the wide picture across the top of an artist’s page" icon={<ImageIcon size={16} />} />
                            <DependencyInfoBox title="Artist bios" description="English biographies for artist pages" icon={<BookOpen size={16} />} />
                            <DependencyInfoBox title="Album covers" description="Covers for albums without art in their files" icon={<Disc3 size={16} />} />
                            <DependencyInfoBox title="CD art" description="A picture of the disc for the record that rolls out of an album's cover, when the Cover Art Archive has no scan of it (with TheAudioDB in your Album art providers)" icon={<Disc3 size={16} />} />
                            <DependencyInfoBox title="Artist facts" description="Country, years active and links where MusicBrainz has none; genre, style and mood shown with the artist’s tags (they don’t change genres or playlists)" icon={<Tags size={16} />} />
                        </div>
                    </div>

                    <div className="bg-[var(--color-surface)] rounded-2xl p-5 flex flex-col gap-3 shadow-sm">
                        <div className="flex gap-2">
                            <input type="text" value={theAudioDbApiKey} onChange={e => setSettings({ theAudioDbApiKey: e.target.value.trim() })} placeholder="API key" aria-label="TheAudioDB API key" className="flex-1 min-w-0 p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors" />
                            <button onClick={() => testTheAudioDb(theAudioDbApiKey)} disabled={theAudioDbStatus === 'testing' || !theAudioDbApiKey} className="btn btn-ghost btn-sm whitespace-nowrap disabled:opacity-50">{theAudioDbStatus === 'testing' ? 'Testing...' : 'Test Connection'}</button>
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)]">
                            <code>123</code> is TheAudioDB’s free key: 30 lookups a minute, meant for personal and development use. A premium key from theaudiodb.com allows more. Aurora asks TheAudioDB about every artist it looks up while a key is set, so the artist picture backfill runs at about one artist every two seconds.
                        </p>
                        {theAudioDbStatus === 'success' && <span className="text-green-500 font-semibold text-xs">✓ {theAudioDbMessage}</span>}
                        {theAudioDbStatus === 'error' && <span className="text-red-500 font-semibold text-xs">✗ {theAudioDbMessage}</span>}
                    </div>
                </div>
            )}

            {metadataTab === 'fanarttv' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {fanartTvBadge}
                        </DependencyGroup>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-3">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">What fanart.tv adds</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox title="Artist banners" description="High-resolution artist backgrounds for the top of artist pages" icon={<ImageIcon size={16} />} />
                            <DependencyInfoBox title="Artist pictures" description="Artist thumbnails picked by fanart.tv’s community" icon={<User size={16} />} />
                            <DependencyInfoBox title="Album covers" description="Covers for albums without art in their files" icon={<Disc3 size={16} />} />
                            <DependencyInfoBox title="CD art" description="fanart.tv's picture of each disc for the record that rolls out of an album's cover, when the Cover Art Archive has no scan of it (with fanart.tv in your Album art providers)" icon={<Disc3 size={16} />} />
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)] mt-3">
                            fanart.tv finds artists and albums by their MusicBrainz id, which most tagged files carry. Artists without one are skipped unless TheAudioDB finds the same name.
                        </p>
                    </div>

                    <div className="bg-[var(--color-surface)] rounded-2xl p-5 flex flex-col gap-3 shadow-sm">
                        <div className="flex flex-col sm:flex-row gap-2">
                            <input type="text" value={fanartTvApiKey} onChange={e => setSettings({ fanartTvApiKey: e.target.value.trim() })} placeholder="Project API key" aria-label="fanart.tv project API key" className="flex-1 min-w-0 p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors" />
                            <button onClick={() => testFanartTv(fanartTvApiKey)} disabled={fanartTvStatus === 'testing' || !fanartTvApiKey} className="btn btn-ghost btn-sm whitespace-nowrap disabled:opacity-50">{fanartTvStatus === 'testing' ? 'Testing...' : 'Test Connection'}</button>
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)]">
                            Get a project API key at fanart.tv (free account). It covers the whole server: listeners don't need keys of their own.
                        </p>
                        {fanartTvStatus === 'success' && <span className="text-green-500 font-semibold text-xs">✓ {fanartTvMessage}</span>}
                        {fanartTvStatus === 'error' && <span className="text-red-500 font-semibold text-xs">✗ {fanartTvMessage}</span>}
                    </div>
                </div>
            )}

            {metadataTab === 'jambase' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {jambaseBadge}
                        </DependencyGroup>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-3">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">Features requiring Jambase</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox
                                title="Live Concerts on Hub"
                                description='Ticket cards on the Hub showing upcoming shows by artists each user has subscribed to'
                                icon={<Ticket size={16} />}
                            />
                            <DependencyInfoBox
                                title='"On tour" Sticker'
                                description="Surfaces a tour-status pill and upcoming show list on artist detail pages"
                                icon={<Calendar size={16} />}
                            />
                            <DependencyInfoBox
                                title="Location-aware Filtering"
                                description="Events sorted by date and proximity to each user's saved location"
                                icon={<MapPin size={16} />}
                            />
                            <DependencyInfoBox
                                title="Tickets & Pricing"
                                description="Direct ticket links and price indicators when supplied by the venue or promoter"
                                icon={<Ticket size={16} />}
                            />
                        </div>
                    </div>

                    <div className="bg-[var(--color-surface)] rounded-2xl p-5 flex flex-col gap-4 shadow-sm">
                        {/* Note about API key location */}
                        <div className="bg-blue-500/5 dark:bg-blue-500/10 border border-blue-500/10 dark:border-blue-500/20 rounded-lg p-3 text-xs text-blue-700 dark:text-blue-200">
                            <strong>Note:</strong> Jambase is metered (1000 free calls / month, then $0.05 per call). Set <code className="font-mono">JAMBASE_API_KEY</code> in the server&apos;s <code className="font-mono">.env</code> — never paste it here. The key is read at request time and is not persisted in settings.
                        </div>

                        {/* Enable toggle */}
                        <div className="flex items-center justify-between">
                            <div>
                                <label className="text-sm font-medium text-[var(--color-text-primary)] block">{jambaseEnabled ? 'Integration Enabled' : 'Integration Disabled'}</label>
                                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">When disabled, no calls are made and the Hub card / tour stickers are hidden.</p>
                            </div>
                            <button
                                onClick={() => setSettings({ jambaseEnabled: !jambaseEnabled })}
                                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors flex-shrink-0 ${jambaseEnabled ? 'bg-[var(--color-primary)]' : 'bg-gray-200 dark:bg-[var(--color-bg-tertiary)]'}`}
                                aria-label="Toggle Jambase integration"
                            >
                                <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${jambaseEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                            </button>
                        </div>

                        {jambaseEnabled && (
                            <>
                                {/* API key environment status + test */}
                                <div className="flex flex-col gap-2 pt-3 border-t border-[var(--glass-border)]">
                                    <label className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">API Key</label>
                                    <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${jambaseStatus?.hasKey ? 'bg-green-500/5 border-green-500/20 text-green-700 dark:text-green-300' : 'bg-amber-500/5 border-amber-500/20 text-amber-700 dark:text-amber-300'}`}>
                                        <span className="text-xs font-mono flex-1">
                                            {jambaseStatus?.hasKey ? '✓ JAMBASE_API_KEY detected in environment' : '✗ JAMBASE_API_KEY not set — restart server after editing .env'}
                                        </span>
                                    </div>
                                    <div className="flex gap-2 items-center mt-1">
                                        <button
                                            type="button"
                                            disabled={jambaseTestStatus === 'testing' || !jambaseStatus?.hasKey}
                                            onClick={async () => {
                                                setJambaseTestStatus('testing');
                                                setJambaseTestMessage('');
                                                try {
                                                    // Persist the toggle/limits before testing — admin may have just flipped them.
                                                    await fetch('/api/settings', {
                                                        method: 'POST',
                                                        headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
                                                        body: JSON.stringify({ jambaseEnabled, jambaseMaxSubscriptionsPerUser, jambaseCacheTtlDays, jambaseMonthlyCap, jambaseHardStop }),
                                                    });
                                                    const res = await fetch('/api/providers/jambase/test', { method: 'POST', headers: getAuthHeader() });
                                                    const data = await res.json();
                                                    if (res.ok && data.status === 'ok') {
                                                        setJambaseTestStatus('success');
                                                        setJambaseTestMessage(data.sample ? `Found "${data.sample}"` : 'Connected');
                                                    } else {
                                                        setJambaseTestStatus('error');
                                                        setJambaseTestMessage(data.error || `HTTP ${res.status}`);
                                                    }
                                                    refreshJambaseStatus();
                                                } catch (e: any) {
                                                    setJambaseTestStatus('error');
                                                    setJambaseTestMessage(e?.message || 'Network error');
                                                }
                                            }}
                                            className="btn btn-ghost btn-sm whitespace-nowrap disabled:opacity-50"
                                        >
                                            {jambaseTestStatus === 'testing' ? 'Testing...' : 'Test Connection'}
                                        </button>
                                        {jambaseTestStatus === 'success' && <span className="text-green-500 font-semibold text-xs">✓ {jambaseTestMessage}</span>}
                                        {jambaseTestStatus === 'error' && <span className="text-red-500 font-semibold text-xs">✗ {jambaseTestMessage}</span>}
                                    </div>
                                </div>

                                {/* Monthly usage */}
                                <div className="flex flex-col gap-2 pt-3 border-t border-[var(--glass-border)]">
                                    <div className="flex items-baseline justify-between">
                                        <label className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">Monthly Usage</label>
                                        <span className="text-xs text-[var(--color-text-muted)]">{jambaseStatus?.usage.yearMonth || '—'}</span>
                                    </div>
                                    {(() => {
                                        const usage = jambaseStatus?.usage;
                                        const count = usage?.count ?? 0;
                                        const cap = usage?.cap ?? jambaseMonthlyCap;
                                        const pct = cap > 0 ? Math.min(100, (count / cap) * 100) : 0;
                                        const stopped = usage?.stopped ?? false;
                                        const tone = stopped ? 'bg-red-500' : pct >= 95 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-[var(--color-primary)]';
                                        return (
                                            <>
                                                <div className="flex items-baseline justify-between">
                                                    <span className="text-2xl font-bold text-[var(--color-text-primary)] tabular-nums">{count.toLocaleString()}</span>
                                                    <span className="text-sm text-[var(--color-text-muted)] tabular-nums">/ {cap.toLocaleString()}</span>
                                                </div>
                                                <div className="h-2 w-full rounded-full bg-background overflow-hidden">
                                                    <div className={`h-full ${tone} transition-all duration-300`} style={{ width: `${pct}%` }} />
                                                </div>
                                                {pct >= 80 && !stopped && (
                                                    <div className="flex items-start gap-2 mt-1 text-xs text-amber-700 dark:text-amber-300">
                                                        <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
                                                        <span>{Math.round(pct)}% of monthly budget used. Calls will be {jambaseHardStop ? 'paused' : 'billed'} when limit is reached.</span>
                                                    </div>
                                                )}
                                                {stopped && (
                                                    <div className="flex items-start gap-2 mt-1 text-xs text-red-700 dark:text-red-300">
                                                        <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
                                                        <span>Monthly cap reached. New API calls are paused; users are served from cache. Resets on the 1st of next month.</span>
                                                    </div>
                                                )}
                                            </>
                                        );
                                    })()}
                                </div>

                                {/* Hard stop & cap */}
                                <div className="flex flex-col gap-3 pt-3 border-t border-[var(--glass-border)]">
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="flex-1">
                                            <label className="text-sm font-medium text-[var(--color-text-primary)] block">Hard stop at limit</label>
                                            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">Pause API calls when the monthly cap is hit (recommended). Disable only if you want to pay for overage.</p>
                                        </div>
                                        <button
                                            onClick={() => setSettings({ jambaseHardStop: !jambaseHardStop })}
                                            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors flex-shrink-0 ${jambaseHardStop ? 'bg-[var(--color-primary)]' : 'bg-gray-200 dark:bg-[var(--color-bg-tertiary)]'}`}
                                            aria-label="Toggle hard stop"
                                        >
                                            <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${jambaseHardStop ? 'translate-x-6' : 'translate-x-1'}`} />
                                        </button>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                                        <div>
                                            <label className="block text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Monthly cap</label>
                                            <input
                                                type="number"
                                                min={1}
                                                value={jambaseMonthlyCap}
                                                onChange={e => setSettings({ jambaseMonthlyCap: Math.max(1, parseInt(e.target.value, 10) || 0) })}
                                                className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] text-sm focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Max subs / user</label>
                                            <input
                                                type="number"
                                                min={1}
                                                max={100}
                                                value={jambaseMaxSubscriptionsPerUser}
                                                onChange={e => setSettings({ jambaseMaxSubscriptionsPerUser: Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 0)) })}
                                                className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] text-sm focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Cache TTL (days)</label>
                                            <input
                                                type="number"
                                                min={1}
                                                max={90}
                                                value={jambaseCacheTtlDays}
                                                onChange={e => setSettings({ jambaseCacheTtlDays: Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 0)) })}
                                                className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] text-sm focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                                            />
                                        </div>
                                    </div>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}

            {metadataTab === 'youtube' && (
                <div>
                    <div className="mb-6 space-y-4">
                        <DependencyGroup title="Provider Status">
                            {youtubeBadge}
                        </DependencyGroup>
                    </div>

                    <div className="mb-6">
                        <div className="flex items-center gap-2 mb-3">
                            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" />
                            <span className="text-sm font-medium text-[var(--color-text-primary)]">Features requiring YouTube</span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <DependencyInfoBox
                                title="Music Videos rail"
                                description="A rail of official music videos on artist detail pages, matched to tracks already in your library"
                                icon={<Video size={16} />}
                            />
                            <DependencyInfoBox
                                title="Mobile video backgrounds"
                                description="Matched videos can follow local playback in Now Playing. Enable Music video backgrounds under Settings → Appearance."
                                icon={<Headphones size={16} />}
                            />
                        </div>
                    </div>

                    <div className="bg-[var(--color-surface)] rounded-2xl p-5 flex flex-col gap-4 shadow-sm">
                        {/* Note about the key + quota */}
                        <div className="bg-blue-500/5 dark:bg-blue-500/10 border border-blue-500/10 dark:border-blue-500/20 rounded-lg p-3 text-xs text-blue-700 dark:text-blue-200">
                            <strong>Note:</strong> Use a <strong>YouTube Data API v3</strong> key from the Google Cloud console. Matching checks up to 100 recent uploads from the artist&apos;s linked channel against your library. Missing channel links can be fetched through MusicBrainz when enabled and an artist ID is available. A matching video is not guaranteed for every song.
                        </div>

                        {/* Enable toggle */}
                        <div className="flex items-center justify-between">
                            <div>
                                <label className="text-sm font-medium text-[var(--color-text-primary)] block">{youtubeEnabled ? 'Integration Enabled' : 'Integration Disabled'}</label>
                                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">Controls automatic video lookup and mobile video backgrounds. Turning it off keeps the cached matches stored.</p>
                            </div>
                            <button
                                onClick={() => setSettings({ youtubeEnabled: !youtubeEnabled })}
                                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors flex-shrink-0 ${youtubeEnabled ? 'bg-[var(--color-primary)]' : 'bg-gray-200 dark:bg-[var(--color-bg-tertiary)]'}`}
                                aria-label="Toggle YouTube integration"
                            >
                                <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${youtubeEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                            </button>
                        </div>

                        {youtubeEnabled && (
                            <>
                                {/* API key input + test */}
                                <div className="flex flex-col gap-2 pt-3 border-t border-[var(--glass-border)]">
                                    <label className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">API Key</label>
                                    <div className="flex gap-2">
                                        <input
                                            type="password"
                                            value={youtubeApiKey}
                                            onChange={e => setSettings({ youtubeApiKey: e.target.value })}
                                            placeholder="YouTube Data API v3 key"
                                            className="flex-1 p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                                        />
                                        <button
                                            type="button"
                                            disabled={youtubeTestStatus === 'testing' || !youtubeApiKey}
                                            onClick={async () => {
                                                setYoutubeTestStatus('testing');
                                                setYoutubeTestMessage('');
                                                try {
                                                    // Persist the key/toggle/limits before testing — admin may have just edited them.
                                                    const saved = await fetch('/api/settings', {
                                                        method: 'POST',
                                                        headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
                                                        body: JSON.stringify({ youtubeEnabled, youtubeApiKey, youtubeCacheTtlDays, youtubeDailyQuotaCap, youtubeHardStop }),
                                                    });
                                                    if (!saved.ok) throw new Error(`Could not save YouTube settings (HTTP ${saved.status}). Connection test was not run.`);
                                                    const res = await fetch('/api/providers/youtube/test', { method: 'POST', headers: getAuthHeader() });
                                                    const data = await res.json();
                                                    if (res.ok && data.status === 'ok') {
                                                        setYoutubeTestStatus('success');
                                                        setYoutubeTestMessage(data.sample ? `Connected (${data.sample})` : 'Connected');
                                                    } else {
                                                        setYoutubeTestStatus('error');
                                                        setYoutubeTestMessage(data.error || `HTTP ${res.status}`);
                                                    }
                                                    refreshYoutubeStatus();
                                                } catch (e: unknown) {
                                                    setYoutubeTestStatus('error');
                                                    setYoutubeTestMessage(e instanceof Error ? e.message : 'Network error');
                                                }
                                            }}
                                            className="btn btn-ghost btn-sm whitespace-nowrap disabled:opacity-50"
                                        >
                                            {youtubeTestStatus === 'testing' ? 'Testing...' : 'Save & Test'}
                                        </button>
                                    </div>
                                    {youtubeTestStatus === 'success' && <span className="text-green-500 font-semibold text-xs">✓ {youtubeTestMessage}</span>}
                                    {youtubeTestStatus === 'error' && <span className="text-red-500 font-semibold text-xs">✗ {youtubeTestMessage}</span>}
                                </div>

                                {/* Daily usage */}
                                <div className="flex flex-col gap-2 pt-3 border-t border-[var(--glass-border)]">
                                    <div className="flex items-baseline justify-between">
                                        <label className="text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider">Daily Quota Usage</label>
                                        <span className="text-xs text-[var(--color-text-muted)]">{youtubeStatusState === 'ready' ? youtubeStatus?.usage.day : '—'}</span>
                                    </div>
                                    {(() => {
                                        if (youtubeStatusState === 'loading') return <p role="status" className="text-sm text-[var(--color-text-muted)]">Loading quota usage…</p>;
                                        if (youtubeStatusState === 'error' || !youtubeStatus) return (
                                            <div className="flex items-center justify-between gap-3">
                                                <p role="status" className="text-sm text-[var(--color-text-muted)]">Quota usage unavailable.</p>
                                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshYoutubeStatus()}>Retry</button>
                                            </div>
                                        );
                                        const usage = youtubeStatus?.usage;
                                        const count = usage?.count ?? 0;
                                        const cap = usage?.cap ?? youtubeDailyQuotaCap;
                                        const pct = cap > 0 ? Math.min(100, (count / cap) * 100) : 0;
                                        const stopped = usage?.stopped ?? false;
                                        const tone = stopped || pct >= 95 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-[var(--color-primary)]';
                                        return (
                                            <>
                                                <div className="flex items-baseline justify-between">
                                                    <span className="text-2xl font-bold text-[var(--color-text-primary)] tabular-nums">{count.toLocaleString()}</span>
                                                    <span className="text-sm text-[var(--color-text-muted)] tabular-nums">/ {cap.toLocaleString()} units</span>
                                                </div>
                                                <div className="h-2 w-full rounded-full bg-background overflow-hidden">
                                                    <div className={`h-full ${tone} transition-all duration-300`} style={{ width: `${pct}%` }} />
                                                </div>
                                                {stopped && (
                                                    <div className="flex items-start gap-2 mt-1 text-xs text-red-700 dark:text-red-300">
                                                        <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
                                                        <span>Daily cap reached. New API calls are paused; users are served from cache. Resets at midnight Pacific.</span>
                                                    </div>
                                                )}
                                            </>
                                        );
                                    })()}
                                </div>

                                {/* Hard stop & cap */}
                                <div className="flex flex-col gap-3 pt-3 border-t border-[var(--glass-border)]">
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="flex-1">
                                            <label className="text-sm font-medium text-[var(--color-text-primary)] block">Hard stop at limit</label>
                                            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">Pause API calls when the daily cap is hit (recommended) so you never trip Google&apos;s hard 10k/day quota error.</p>
                                        </div>
                                        <button
                                            onClick={() => setSettings({ youtubeHardStop: !youtubeHardStop })}
                                            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors flex-shrink-0 ${youtubeHardStop ? 'bg-[var(--color-primary)]' : 'bg-gray-200 dark:bg-[var(--color-bg-tertiary)]'}`}
                                            aria-label="Toggle hard stop"
                                        >
                                            <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${youtubeHardStop ? 'translate-x-6' : 'translate-x-1'}`} />
                                        </button>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                                        <div>
                                            <label className="block text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Daily quota cap (units)</label>
                                            <input
                                                type="number"
                                                min={1}
                                                value={youtubeDailyQuotaCap}
                                                onChange={e => setSettings({ youtubeDailyQuotaCap: Math.max(1, parseInt(e.target.value, 10) || 0) })}
                                                className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] text-sm focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-semibold text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Cache TTL (days)</label>
                                            <input
                                                type="number"
                                                min={1}
                                                max={90}
                                                value={youtubeCacheTtlDays}
                                                onChange={e => setSettings({ youtubeCacheTtlDays: Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 0)) })}
                                                className="w-full p-3 rounded-xl border border-[var(--glass-border)] bg-background text-[var(--color-text-primary)] text-sm focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                                            />
                                        </div>
                                    </div>
                                    <p className="text-xs text-[var(--color-text-muted)]">Changes to the cap and TTL are saved with the global <strong>Save</strong> button or when you press <strong>Save &amp; Test</strong>.</p>
                                    <p className="text-xs text-[var(--color-text-muted)]">Cache TTL controls when channel uploads are refreshed. Existing matches stay available during refreshes and temporary failures. New library copies can be matched from cached uploads without another YouTube call; temporary failures use a short retry delay instead of waiting for the TTL.</p>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}

        </div>
    );
};
