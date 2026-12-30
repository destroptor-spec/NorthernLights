import type {
  ConnectedDevice,
  PlaybackCommandRequest,
  PlaybackOutputClaim,
  PlaybackOutputCredential,
  PlaybackOutputReport,
  PlaybackSession,
  PlaybackSessionPatch,
} from '../../shared/api/v1';
import { NorsonaApiError, norsonaApiRequest } from './norsonaApi';

// Playback session calls for the first-party web app (docs/playback_sessions.md).
// Everything except reports authenticates as the user; a report carries only
// the output credential its claim returned.

type AuthHeaders = Record<string, string>;
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function listPlaybackSessions(auth: AuthHeaders): Promise<PlaybackSession[]> {
  return norsonaApiRequest<PlaybackSession[]>('/playback-sessions', auth);
}

export function getPlaybackSession(auth: AuthHeaders, sessionId: string): Promise<PlaybackSession> {
  return norsonaApiRequest<PlaybackSession>(`/playback-sessions/${encodeURIComponent(sessionId)}`, auth);
}

export function createPlaybackSession(auth: AuthHeaders, name: string): Promise<PlaybackSession> {
  return norsonaApiRequest<PlaybackSession>('/playback-sessions', auth, json('POST', { name, trackIds: [] }));
}

export function patchPlaybackSession(auth: AuthHeaders, sessionId: string, patch: PlaybackSessionPatch): Promise<PlaybackSession> {
  return norsonaApiRequest<PlaybackSession>(`/playback-sessions/${encodeURIComponent(sessionId)}`, auth, json('PATCH', patch));
}

export function claimPlaybackOutput(
  auth: AuthHeaders,
  sessionId: string,
  claim: PlaybackOutputClaim,
): Promise<{ session: PlaybackSession; credential: PlaybackOutputCredential }> {
  return norsonaApiRequest(`/playback-sessions/${encodeURIComponent(sessionId)}/output`, auth, json('POST', claim));
}

export function refreshOutputCredential(
  auth: AuthHeaders,
  sessionId: string,
  grant: { outputId: string; generation: number },
): Promise<PlaybackOutputCredential> {
  return norsonaApiRequest(`/playback-sessions/${encodeURIComponent(sessionId)}/output/refresh`, auth, json('POST', grant));
}

export function reportPlaybackOutput(
  credential: PlaybackOutputCredential,
  sessionId: string,
  report: PlaybackOutputReport,
  options: { keepalive?: boolean } = {},
): Promise<{ accepted: boolean; revision: number }> {
  return norsonaApiRequest(
    `/playback-sessions/${encodeURIComponent(sessionId)}/reports`,
    { Authorization: `Bearer ${credential.token}` },
    // keepalive: a last report sent as the page closes still gets out.
    { ...json('POST', report), ...(options.keepalive ? { keepalive: true } : {}) },
  );
}

/** The user's devices with Norsona open now (the list then changes live via devices.changed). */
export function listConnectedDevices(auth: AuthHeaders): Promise<ConnectedDevice[]> {
  return norsonaApiRequest('/devices', auth);
}

/** Ask another of the user's devices to take the session over and play it from where it is. */
export function requestPlaybackTransfer(auth: AuthHeaders, sessionId: string, targetClientId: string): Promise<{ accepted: boolean }> {
  return norsonaApiRequest(`/playback-sessions/${encodeURIComponent(sessionId)}/transfer`, auth, json('POST', { targetClientId }));
}

/** Remote control: ask the session's output to act (it confirms through its next report). */
export function issuePlaybackCommand(auth: AuthHeaders, sessionId: string, request: PlaybackCommandRequest): Promise<{ accepted: boolean }> {
  return norsonaApiRequest(`/playback-sessions/${encodeURIComponent(sessionId)}/commands`, auth, json('POST', request));
}

/** The session an error answered with (`details.current`), when it carries one. */
export function currentSessionFromError(error: unknown): PlaybackSession | null {
  if (!(error instanceof NorsonaApiError)) return null;
  const current = (error.details as { current?: PlaybackSession } | undefined)?.current;
  return current && typeof current === 'object' && Array.isArray(current.queue) ? current : null;
}
