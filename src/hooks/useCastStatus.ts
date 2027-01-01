import { nativeBridge, type NativeCastDevice } from '../utils/nativeBridge';
import { useEffect, useState } from 'react';
import { castManager, type CastHealthStatus } from '../utils/CastManager';

const castApiLoaded = () => !!nativeBridge || Boolean((window as unknown as { cast?: { framework?: unknown } }).cast?.framework);

export interface CastStatus {
  /** The Cast SDK loaded and knows of at least one device: casting can start. */
  available: boolean;
  connected: boolean;
  /** Connecting, rejoining or recovering, or the device picker is open. */
  busy: boolean;
  deviceName: string;
  /** Chrome still holds this tab's cast after a takeover: casting again takes a page reload. */
  needsRefresh: boolean;
  /** The devices to list, in the Android app. Null: only a picker can show them. */
  devices: NativeCastDevice[] | null;
}

/**
 * Cast as the Connect menu shows it. Logs `cast-button-state` (required by
 * `npm run verify:cast`) whenever what it shows changes; `surface` names
 * where (it was the launcher's size before Cast moved into the menu).
 */
export function useCastStatus(surface: string): CastStatus {
  const [apiLoaded, setApiLoaded] = useState(castApiLoaded);
  const [castState, setCastState] = useState(castManager.getCastState());
  const [health, setHealth] = useState<CastHealthStatus>(castManager.getHealthStatus());
  const [pickerPending, setPickerPending] = useState(() => castManager.isCastPickerPending());
  const [deviceName, setDeviceName] = useState(castManager.getCastDeviceName());
  const [needsRefresh, setNeedsRefresh] = useState(() => castManager.needsRefreshToCast());

  const [devices, setDevices] = useState(() => castManager.getCastDevices());

  useEffect(() => {
    const handleCastReady = () => {
      setApiLoaded(true);
      setCastState(castManager.getCastState());
      setDeviceName(castManager.getCastDeviceName());
      setDevices(castManager.getCastDevices());
    };
    if (castApiLoaded()) handleCastReady();
    else window.addEventListener('castApiAvailable', handleCastReady);
    const unsubscribe = castManager.addStateChangeListener((nextState) => {
      setApiLoaded(castApiLoaded());
      setCastState(nextState);
      setPickerPending(castManager.isCastPickerPending());
      setDeviceName(nextState === 'CONNECTED' ? castManager.getCastDeviceName() : '');
      setNeedsRefresh(castManager.needsRefreshToCast());
      setDevices(castManager.getCastDevices());
    });
    const unsubscribeHealth = castManager.addHealthChangeListener((next) => {
      setHealth(next);
      setPickerPending(castManager.isCastPickerPending());
    });
    return () => {
      window.removeEventListener('castApiAvailable', handleCastReady);
      unsubscribe();
      unsubscribeHealth();
    };
  }, []);

  const connected = castState === 'CONNECTED';
  const busy = castState === 'CONNECTING' || health.phase === 'rejoining' || health.phase === 'recovering' || pickerPending;
  const available = apiLoaded && castState !== 'NO_DEVICES_AVAILABLE';

  useEffect(() => {
    castManager.logCastButtonState(`visible=${available} api=${apiLoaded} state=${castState} device=${deviceName || 'none'} size=${surface}`);
  }, [apiLoaded, available, castState, deviceName, surface]);

  return { available, connected, busy, deviceName, needsRefresh, devices };
}
