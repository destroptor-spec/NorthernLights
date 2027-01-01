/**
 * The line to Norsona's Android app (android/), which shows these same screens
 * and plays the sound in Kotlin. Android puts `window.NorsonaAndroid` only on
 * pages from the server the app is connected to, so in a browser this is null
 * and nothing here runs.
 *
 * It carries commands and state, never a credential: the player signs in with
 * its own app key, which this page only approves (nativeApp.ts).
 *
 * The other end is android/app/src/main/java/app/norsona/WebBridge.kt.
 */

/** One queue entry as the player needs it. `track` is handed back untouched after a reload. */
export interface NativeQueueEntry {
  entryId: string;
  id: string;
  title: string;
  artist: string;
  album: string;
  artHash?: string;
  format?: string;
  lossless?: boolean;
  /** bits/s, so Auto can tell whether the original file fits the connection. */
  bitrate?: number;
  track: Record<string, unknown>;
}

export interface NativePlayerSettings {
  castDebugLogging: boolean;
  quality: string;
  /** Auto may take the original file on good Wi-Fi that isn't metered. */
  originalOnAuto: boolean;
  repeat: 'none' | 'one' | 'all';
  loudness: { enabled: boolean; mode: string; targetLufs: number; preampDb: number };
}

export type NativeCommand =
  | { type: 'hello'; clientId: string }
  /** Android's own list, for an app that doesn't send `castDevices`. */
  | { type: 'chooseCast' }
  | { type: 'castTo'; id: string }
  | { type: 'castStart'; sessionId: string; entries: NativeQueueEntry[]; index: number; positionMs: number; playing: boolean }
  | { type: 'castEnd'; sessionId: string; resume: boolean; stopReceiver: boolean }
  | { type: 'castFollow'; requestId: number; sessionId: string; outputId: string; generation: number }
  | { type: 'castStatus'; sessionId: string; status: NativeCastStatus }
  /** The first screen is drawn: the app takes its start picture away. */
  | { type: 'ready' }
  | { type: 'account'; userId: string }
  | { type: 'pairingApproved' }
  | { type: 'signOut' }
  /**
   * `order` is the whole queue by entry ID; `entries` holds only the ones not
   * sent before. `seq` comes back in every later state, so an answer to an
   * older command is never mistaken for the current one.
   */
  | { type: 'play'; seq: number; order: string[]; entries: NativeQueueEntry[]; index: number; positionMs: number }
  | { type: 'queue'; seq: number; order: string[]; entries: NativeQueueEntry[] }
  | { type: 'resume' | 'pause' | 'stop'; seq: number }
  | { type: 'seek'; seq: number; positionMs: number }
  | { type: 'volume'; level: number }
  | { type: 'settings'; settings: NativePlayerSettings }
  | { type: 'sleepTimer'; endsAt: number | null; fadeMs: number }
  | { type: 'theme'; dark: boolean }
  | { type: 'chooseOutput' | 'changeServer' }
  | { type: 'backResult'; handled: boolean };

export interface NativePlayerState {
  seq: number;
  entryId: string | null;
  /** Counts up each time a track starts, so the same track starting over (repeat one) shows. */
  turn: number;
  /** The track before was left early, from the notification or a headset. */
  skipped: boolean;
  positionMs: number;
  /** When `positionMs` was true (epoch ms, this device's clock). */
  at: number;
  durationMs: number;
  phase: 'idle' | 'playing' | 'paused' | 'ended';
  buffering: boolean;
}

/** A speaker, TV or group the app found. `id` is Android's, and only good while the device is listed. */
export interface NativeCastDevice {
  id: string;
  name: string;
  kind: 'speaker' | 'tv' | 'group';
}

// A relayed status can contain a signed content URL. Whitelist only playback fields.
export interface NativeCastStatus {
  type: 'aurora.status';
  ts: number;
  castingClientId?: string | null;
  queueEntryId?: string | null;
  playerState?: string | null;
  currentTime?: number;
  duration?: number;
  caps?: string[];
  following?: boolean;
}

export type NativeEvent =
  | { type: 'castState'; state: 'NO_DEVICES_AVAILABLE' | 'NOT_CONNECTED' | 'CONNECTING' | 'CONNECTED'; sessionId: string; name: string; canFollow: boolean; following: boolean; mediaEnded?: boolean }
  | { type: 'castDevices'; devices: NativeCastDevice[] }
  | { type: 'castJoin'; sessionId: string; name: string; owner: string; restoreEntry?: string }
  | { type: 'castFollowAck'; requestId: number; ok: boolean }
  | { type: 'castVolume'; level: number }
  | { type: 'castError' }
  | { type: 'welcome'; appKeyId: string | null; order: string[]; entries: NativeQueueEntry[]; state: NativePlayerState; sleepEndsAt: number | null }
  | { type: 'state'; state: NativePlayerState }
  | { type: 'error'; title: string }
  | { type: 'sleepTimerEnded' }
  | { type: 'pairing'; code: string }
  | { type: 'paired'; appKeyId: string }
  | { type: 'insets'; top: number; right: number; bottom: number; left: number }
  | { type: 'output'; name: string; kind: 'phone' | 'bluetooth' | 'other' }
  | { type: 'back' };

interface MessagePort {
  postMessage(message: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}

declare global {
  interface Window { NorsonaAndroid?: MessagePort }
}

export interface NativeBridge {
  send(command: NativeCommand): void;
  /** Returns the way to stop listening. */
  listen(listener: (event: NativeEvent) => void): () => void;
}

export function connectNativeBridge(port: MessagePort): NativeBridge {
  const listeners = new Set<(event: NativeEvent) => void>();
  port.onmessage = ({ data }) => {
    const event = JSON.parse(data) as NativeEvent;
    for (const listener of [...listeners]) listener(event);
  };
  return {
    send: (command) => port.postMessage(JSON.stringify(command)),
    listen: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Null in every browser, and in the installed web app. */
export const nativeBridge: NativeBridge | null =
  typeof window !== 'undefined' && window.NorsonaAndroid ? connectNativeBridge(window.NorsonaAndroid) : null;
