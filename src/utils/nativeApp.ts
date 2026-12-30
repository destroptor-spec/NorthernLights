import { norsonaApiRequest } from '../api/norsonaApi';
import { usePlayerStore } from '../store';
import { closeTopLayer } from './backLayers';
import { nativeBridge, type NativeBridge } from './nativeBridge';

const SAFE_AREA_SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** Android's Back: closes what is open, else goes a page back. False on the first page. */
export function goBack(): boolean {
  if (closeTopLayer()) return true;
  // react-router numbers its pages here; the first one is 0.
  if (!(window.history.state?.idx > 0)) return false;
  window.history.back();
  return true;
}

/** Takes the app's key off the account, before the session that may do so is gone. */
export async function revokeAppKey(appKeyId: string, authHeaders: Record<string, string>): Promise<void> {
  const remove = () => norsonaApiRequest(`/app-keys/${encodeURIComponent(appKeyId)}`, authHeaders, { method: 'DELETE', keepalive: true });
  await remove(); // revokes it
  await remove(); // and takes it off the list
}

/**
 * What these screens and the Android app around them tell each other, besides
 * playback (NativePlaybackManager): who is signed in, the screen's edges, the
 * theme, Back and where the sound goes.
 */
export function connectNativeApp(bridge: NativeBridge): void {
  let userId: string | null = null;
  let appKeyId: string | null = null;
  let dark: boolean | null = null;

  const approve = (code: string) =>
    norsonaApiRequest(`/pairing/requests/${encodeURIComponent(code)}/approve`, usePlayerStore.getState().getAuthHeader(), { method: 'POST' })
      .then(() => bridge.send({ type: 'pairingApproved' }))
      // The app asks again when it next needs its key.
      .catch((error) => console.warn('[NativeApp] pairing was not approved:', error));

  bridge.listen((event) => {
    switch (event.type) {
      case 'welcome': appKeyId = event.appKeyId; break;
      case 'paired': appKeyId = event.appKeyId; break;
      // Signed in here, in the app itself: that is the approval.
      case 'pairing': void approve(event.code); break;
      case 'back': bridge.send({ type: 'backResult', handled: goBack() }); break;
      case 'insets':
        for (const side of SAFE_AREA_SIDES) document.documentElement.style.setProperty(`--safe-area-${side}`, `${event[side]}px`);
        break;
      case 'output': usePlayerStore.setState({ nativeOutput: { name: event.name, kind: event.kind } }); break;
    }
  });

  const sync = (state = usePlayerStore.getState(), previous?: typeof state) => {
    const signedIn = state.authToken ? state.currentUser?.id ?? null : null;
    if (signedIn !== userId) {
      userId = signedIn;
      if (signedIn) bridge.send({ type: 'account', userId: signedIn });
      // Signed out by the listener. After an expired session the same person
      // usually signs in again, so the app keeps its key then.
      else if (!state.authExpired) {
        bridge.send({ type: 'signOut' });
        if (appKeyId && previous?.authToken) {
          void revokeAppKey(appKeyId, { Authorization: `Bearer ${previous.authToken}` }).catch(() => undefined);
          appKeyId = null;
        }
      }
    }
    const nowDark = state.resolvedTheme === 'dark';
    if (nowDark !== dark) {
      dark = nowDark;
      bridge.send({ type: 'theme', dark });
    }
  };
  sync();
  usePlayerStore.subscribe(sync);
}

if (nativeBridge) connectNativeApp(nativeBridge);

/** The first screen is on: the app takes its start picture away. */
export function noteFirstScreen(): void {
  // Two frames: drawn, then shown.
  requestAnimationFrame(() => requestAnimationFrame(() => nativeBridge?.send({ type: 'ready' })));
}
