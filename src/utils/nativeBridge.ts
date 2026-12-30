/**
 * The line to Aurora's Android app (android/), which shows these same screens
 * and plays the sound in Kotlin. Android puts `window.AuroraAndroid` only on
 * pages from the server the app is connected to, so in a browser this is null
 * and nothing here runs.
 *
 * It carries commands and state, never a credential: the player signs in with
 * its own app key, which this page only approves (nativeApp.ts).
 *
 * The other end is android/app/src/main/java/app/aurora/player/WebBridge.kt.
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
  quality: string;
  /** Auto may take the original file on good Wi-Fi that isn't metered. */
  originalOnAuto: boolean;
  repeat: 'none' | 'one' | 'all';
  loudness: { enabled: boolean; mode: string; targetLufs: number; preampDb: number };
}

export type NativeCommand =
  | { type: 'hello' }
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

export type NativeEvent =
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
  interface Window { AuroraAndroid?: MessagePort }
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
  typeof window !== 'undefined' && window.AuroraAndroid ? connectNativeBridge(window.AuroraAndroid) : null;
