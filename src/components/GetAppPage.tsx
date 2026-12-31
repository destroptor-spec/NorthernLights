import React from 'react';
import { Check, Copy, Download, RefreshCw } from 'lucide-react';
import type { AndroidAppRelease } from '../../shared/api/v1';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { usePlayerStore } from '../store';
import { checkAndroidApp, GET_APP_PATH, hideGetApp, installedAppVersion, installSurface, putOffUpdate, useAndroidApp } from '../utils/getApp';
import { nativeBridge } from '../utils/nativeBridge';
import { QrCode } from './QrCode';

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const LOCAL = /^(localhost|127\.|\[::1\])/;

const Card: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5 md:p-6 space-y-4">
    <h2 className="text-lg font-bold text-[var(--color-text-primary)]">{title}</h2>
    {children}
  </section>
);

const Text: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="text-sm text-[var(--color-text-secondary)]">{children}</p>;

const Steps: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ol className="list-decimal pl-5 space-y-1.5 text-sm text-[var(--color-text-secondary)]">{children}</ol>
);

const Changes: React.FC<{ app: AndroidAppRelease }> = ({ app }) => app.changes.length === 0 ? null : (
  <div>
    <h3 className="text-sm font-semibold text-[var(--color-text-primary)] mb-1.5">New in {app.version}</h3>
    <ul className="list-disc pl-5 space-y-1 text-sm text-[var(--color-text-secondary)]">
      {app.changes.map(change => <li key={change}>{change}</li>)}
    </ul>
  </div>
);

const DownloadApp: React.FC<{ app: AndroidAppRelease; label: string }> = ({ app, label }) => (
  <>
    <div className="flex flex-wrap items-center gap-3">
      {/* Another tab, so the app hands it to the phone's browser and the music plays on. */}
      <a href={app.downloadUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary"><Download size={16} />{label}</a>
      <a href={app.releaseUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost">See it on GitHub</a>
    </div>
    <Text>
      Version {app.version}{app.preview ? ', a preview' : ''}{app.size ? `, ${megabytes(app.size)}` : ''}. Needs Android {app.minAndroid} or newer. Signed by Norsona and downloaded from GitHub.
    </Text>
  </>
);

const ServerAddress: React.FC = () => {
  const [copied, setCopied] = React.useState(false);
  const addToast = usePlayerStore(state => state.addToast);
  const { origin, protocol } = window.location;
  if (protocol !== 'https:') return <Text>The app connects to servers over https. Open this page at your server's https address to copy it.</Text>;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(origin);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      addToast("Couldn't copy the address.", 'error');
    }
  };
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-xl border border-[var(--glass-border)] px-3 py-2 text-sm text-[var(--color-text-primary)] select-all">{origin}</code>
      <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
};

/** In the Android app: what is installed, and what is newer. */
const Updates: React.FC = () => {
  const { state, error, update } = useAndroidApp();
  const [checking, setChecking] = React.useState(false);
  const [later, setLater] = React.useState(false);
  const addToast = usePlayerStore(s => s.addToast);
  const installed = installedAppVersion(navigator.userAgent);
  const check = async () => {
    setChecking(true);
    if (!await checkAndroidApp(usePlayerStore.getState().getAuthHeader())) addToast("Couldn't check for a newer app.", 'error');
    setChecking(false);
  };
  return (
    <>
      {update && (
        <Card title={`Version ${update.version} is available`}>
          <Changes app={update} />
          <DownloadApp app={update} label="Download update" />
          <Text>Your browser downloads it. Open the file and choose Update; the music stops while Android installs it. You stay signed in, and your settings stay.</Text>
          {later
            ? <Text>You won't be reminded about this version for a week.</Text>
            : <button type="button" className="btn btn-ghost btn-sm" onClick={() => { putOffUpdate(update.version); setLater(true); }}>Remind me later</button>}
        </Card>
      )}
      <Card title="This phone">
        <Text>Version {installed} is installed.{state?.enabled && state.checkedAt && !state.failed && !update ? ' It is the newest one for this phone and server.' : ''}</Text>
        {state && !state.enabled && <Text>This server doesn't check for updates. Its admin can turn that on in Settings, under System.</Text>}
        {(error || state?.failed) && <Text>The last check for a newer app failed.</Text>}
        {state?.checkedAt && <Text>Last checked {new Date(state.checkedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.</Text>}
        {state?.enabled !== false && <button type="button" className="btn btn-ghost btn-sm" onClick={check} disabled={checking}><RefreshCw size={14} className={checking ? 'animate-spin' : ''} />Check again</button>}
      </Card>
    </>
  );
};

/**
 * `/get-app`: Norsona for this device. The signed Android app, the web app
 * for browsers that install it, a QR code on a computer, and inside the
 * Android app its updates. Reached from Profile, and without signing in.
 */
export const GetAppPage: React.FC = () => {
  const { isInstalled, platform, install } = usePWAInstall();
  const surface = installSurface({ native: !!nativeBridge, standalone: isInstalled, ios: platform === 'ios-manual', userAgent: navigator.userAgent });
  const { state, error, hidden } = useAndroidApp();
  const app = state?.app ?? null;
  const canInstallWeb = !isInstalled && platform === 'native-prompt';
  const signedIn = usePlayerStore(s => !!s.authToken);
  const local = LOCAL.test(window.location.host);
  const android = surface === 'android-browser' || surface === 'android-pwa';

  return (
    <div className="page-container">
      <div className="mx-auto w-full max-w-xl space-y-5">
        <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-[var(--color-text-primary)]" style={{ fontFamily: 'var(--font-display)' }}>
          {surface === 'android-app' ? 'App updates' : surface === 'desktop' ? 'Get Norsona' : 'Norsona on your phone'}
        </h1>

        {surface === 'android-app' && <Updates />}

        {android && app && (
          <Card title="The Android app">
            <Text>Norsona's own screens, with a player made for the phone: music plays on with the screen off, with controls on the lock screen.</Text>
            <DownloadApp app={app} label="Download the app" />
            <Steps>
              <li>Open the file when it has downloaded.</li>
              <li>Android asks before it installs apps from your browser. Allow it, then go back and choose Install.</li>
              <li>Open Norsona and enter this server's address:</li>
            </Steps>
            <ServerAddress />
            <Changes app={app} />
            {surface === 'android-pwa' && signedIn && !hidden && <button type="button" className="btn btn-ghost btn-sm" onClick={hideGetApp}>Don't show this in Profile</button>}
          </Card>
        )}
        {android && !app && (state || error) && (
          <Card title="The Android app">
            <Text>{!state ? "The server didn't answer. Try again in a moment."
              : !state.enabled ? "This server doesn't check for new versions, so it has no app to offer. Its admin can turn that on in Settings, under System."
              : 'There is no Android app to download for this server yet.'}</Text>
          </Card>
        )}

        {surface === 'ios-browser' && (
          <Card title="Add Norsona to your home screen">
            <Steps>
              <li>Tap Share, the square with an arrow.</li>
              <li>Scroll down and tap Add to Home Screen.</li>
              <li>Tap Add.</li>
            </Steps>
          </Card>
        )}

        {canInstallWeb && (
          <Card title={surface === 'desktop' ? 'On this computer' : 'The web app'}>
            <Text>Installs from your browser and opens in a window of its own. It updates with the server.</Text>
            <button type="button" className={`btn ${surface === 'desktop' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => void install()}><Download size={16} />Install the web app</button>
          </Card>
        )}

        {surface === 'desktop' && (
          <Card title="On your phone">
            {local
              ? <Text>Open Norsona at the address your phone reaches it by, and this page shows a code to scan.</Text>
              : (
                <div className="flex flex-col sm:flex-row items-start gap-5">
                  <QrCode text={`${window.location.origin}${GET_APP_PATH}`} label="QR code that opens this page on a phone" className="w-44 h-44 rounded-xl flex-shrink-0" />
                  <div className="space-y-3">
                    <Text>Scan the code with your phone's camera. {app ? 'It opens this page there, with the Android app to download and the steps for iPhone.' : 'It opens this page there, with the steps to install Norsona.'}</Text>
                    <Text>The code holds only this server's address, so you sign in on the phone.</Text>
                  </div>
                </div>
              )}
          </Card>
        )}

        {surface === 'ios-pwa' && <Card title="You're all set"><Text>Norsona is on your home screen, and updates with the server.</Text></Card>}

        {!signedIn && <a href="/" className="btn btn-ghost">Go to sign in</a>}
      </div>
    </div>
  );
};

export default GetAppPage;
