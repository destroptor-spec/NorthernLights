import { useEffect, useSyncExternalStore } from 'react';
import type { AndroidAppRelease, AndroidAppState } from '../../shared/api/v1';
import { compareReleaseVersions, parseReleaseVersion } from '../../shared/releaseVersion';
import { norsonaApiRequest } from '../api/norsonaApi';
import { nativeBridge } from './nativeBridge';

/** The page that offers Norsona for a phone; it needs no sign-in, so a QR code can lead to it. */
export const GET_APP_PATH = '/get-app';

export type InstallSurface = 'android-app' | 'android-pwa' | 'android-browser' | 'ios-pwa' | 'ios-browser' | 'desktop';

/** Where this page is shown, as far as installing Norsona goes. */
export function installSurface(input: { native: boolean; standalone: boolean; ios: boolean; userAgent: string }): InstallSurface {
  if (input.native) return 'android-app';
  if (input.ios) return input.standalone ? 'ios-pwa' : 'ios-browser';
  if (/Android/.test(input.userAgent)) return input.standalone ? 'android-pwa' : 'android-browser';
  return 'desktop';
}

/** The app's own version, which it adds to its user agent (WebScreen.kt). */
export function installedAppVersion(userAgent: string): string | null {
  return /\bNorsonaAndroid\/(\S+)/.exec(userAgent)?.[1] ?? null;
}

/** Whether this phone's Android can run it. A browser may report a made-up version, so ask only inside the app. */
export function runsOnThisAndroid(app: AndroidAppRelease, userAgent: string): boolean {
  const phone = /Android (\d+(?:\.\d+)?)/.exec(userAgent)?.[1];
  return !phone || Number(phone) >= Number(app.minAndroid);
}

/** The app this phone can update to; null when it has the newest. */
export function appUpdate(app: AndroidAppRelease | null | undefined, userAgent: string): AndroidAppRelease | null {
  const installed = parseReleaseVersion(installedAppVersion(userAgent) ?? '');
  const offered = parseReleaseVersion(app?.version ?? '');
  if (!app || !installed || !offered || compareReleaseVersions(offered, installed) <= 0) return null;
  return runsOnThisAndroid(app, userAgent) ? app : null;
}

/** What Profile calls the page, or null when it has nothing for this device. */
export function installMenuLabel(surface: InstallSurface, state: { hasAndroidApp: boolean; hidden: boolean; canInstallWeb: boolean; update: boolean }): string | null {
  switch (surface) {
    case 'android-app': return state.update ? 'Update the app' : 'App updates';
    case 'android-browser':
    case 'ios-browser': return 'Install App';
    case 'android-pwa': return state.hasAndroidApp && !state.hidden ? 'Get Android app' : null;
    case 'ios-pwa': return null;
    case 'desktop': return state.canInstallWeb ? 'Install App' : 'Norsona on your phone';
  }
}

// ── What this device put off or hid ─────────────────────────────────────────

const HIDDEN_KEY = 'norsona.getApp.hidden';
const LATER_KEY = 'norsona.appUpdate.later';
const TOLD_KEY = 'norsona.appUpdate.told';
const LATER_MS = 7 * 24 * 60 * 60 * 1000;
const RECHECK_MS = 6 * 60 * 60 * 1000;

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage off: asked again next time */ }
};

export function isPutOff(version: string, now = Date.now()): boolean {
  const [put, until] = (read(LATER_KEY) ?? '').split(' ');
  return put === version && now < Number(until);
}

/** True the first time a version is shown on this device. */
export function firstTimeTold(version: string): boolean {
  if (read(TOLD_KEY) === version) return false;
  write(TOLD_KEY, version);
  return true;
}

// ── The answer, one for the whole page ──────────────────────────────────────

interface Snapshot { state: AndroidAppState | null; error: boolean; hidden: boolean; putOff: number }
let snapshot: Snapshot = { state: null, error: false, hidden: read(HIDDEN_KEY) === '1', putOff: 0 };
let askedAt = 0;
let asking: Promise<void> | null = null;
const listeners = new Set<() => void>();
const set = (next: Partial<Snapshot>) => { snapshot = { ...snapshot, ...next }; listeners.forEach(listener => listener()); };

export function loadAndroidApp(): Promise<void> {
  if (asking) return asking;
  if (snapshot.state && Date.now() - askedAt < RECHECK_MS) return Promise.resolve();
  asking = norsonaApiRequest<AndroidAppState>('/android-app', {})
    .then(state => { askedAt = Date.now(); set({ state, error: false }); }, () => set({ error: true }))
    .finally(() => { asking = null; });
  return asking;
}

/** "Check again": the server asks GitHub, unless it just did. False when no answer came. */
export async function checkAndroidApp(authHeaders: Record<string, string>): Promise<boolean> {
  try {
    const state = await norsonaApiRequest<AndroidAppState>('/android-app/check', authHeaders, { method: 'POST' });
    askedAt = Date.now();
    set({ state, error: false });
    return !state.failed;
  } catch {
    return false;
  }
}

export function hideGetApp(): void {
  write(HIDDEN_KEY, '1');
  set({ hidden: true });
}

/** "Later": says nothing about this version for a week. */
export function putOffUpdate(version: string): void {
  write(LATER_KEY, `${version} ${Date.now() + LATER_MS}`);
  set({ putOff: snapshot.putOff + 1 });
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The Android app on offer, asked for once and again when the page comes back after six hours. */
export function useAndroidApp(wanted = true) {
  const current = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
  useEffect(() => {
    if (!wanted) return;
    const ask = () => { if (document.visibilityState === 'visible') void loadAndroidApp(); };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => document.removeEventListener('visibilitychange', ask);
  }, [wanted]);
  const update = nativeBridge ? appUpdate(current.state?.app, navigator.userAgent) : null;
  return { ...current, update, updateToShow: update && !isPutOff(update.version) ? update : null };
}
