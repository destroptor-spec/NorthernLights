import { useState, useEffect } from 'react';

/** A phone moving from Wi-Fi to mobile data has no network for a moment. */
export const OFFLINE_GRACE_MS = 5000;

/**
 * Whether this device is online, for telling the listener. A gap shorter than
 * the grace time is never reported; coming back is, at once.
 */
export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    let timer: number | undefined;
    const goOnline = () => {
      window.clearTimeout(timer);
      setIsOnline(true);
    };
    const goOffline = () => {
      window.clearTimeout(timer);
      // Timers sleep with the app, so ask again before saying it.
      timer = window.setTimeout(() => setIsOnline(navigator.onLine), OFFLINE_GRACE_MS);
    };

    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  return isOnline;
}
