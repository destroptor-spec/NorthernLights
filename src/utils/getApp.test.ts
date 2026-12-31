import type { AndroidAppRelease } from '../../shared/api/v1';
import { appUpdate, firstTimeTold, installMenuLabel, installSurface, isPutOff, putOffUpdate } from './getApp';

const PHONE = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';
const inApp = (version: string, android = '16') => `${PHONE.replace('Android 16', `Android ${android}`)} NorsonaAndroid/${version} (Pixel 9)`;
const app = (version: string, minAndroid = '8.0') => ({ version, minAndroid }) as AndroidAppRelease;

it('knows where it is shown', () => {
  const at = (extra: object) => installSurface({ native: false, standalone: false, ios: false, userAgent: PHONE, ...extra });
  expect(at({})).toBe('android-browser');
  expect(at({ standalone: true })).toBe('android-pwa');
  expect(at({ native: true })).toBe('android-app');
  expect(at({ ios: true })).toBe('ios-browser');
  expect(at({ ios: true, standalone: true })).toBe('ios-pwa');
  expect(at({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe('desktop');
});

it('an update is a newer app this phone can run', () => {
  expect(appUpdate(app('1.2.0'), inApp('1.2.0-rc.1'))?.version).toBe('1.2.0');
  expect(appUpdate(app('1.2.0'), inApp('1.2.0'))).toBeNull();
  expect(appUpdate(app('1.1.9'), inApp('1.2.0'))).toBeNull();
  expect(appUpdate(app('2.0.0', '12'), inApp('1.2.0', '11'))).toBeNull();
  expect(appUpdate(app('2.0.0', '8.0'), inApp('1.2.0', '8.1.0'))?.version).toBe('2.0.0');
  expect(appUpdate(app('2.0.0'), PHONE)).toBeNull(); // not the app
  expect(appUpdate(null, inApp('1.2.0'))).toBeNull();
});

it('Profile offers the Android app even when the browser never offers to install', () => {
  const none = { hasAndroidApp: false, hidden: false, canInstallWeb: false, update: false };
  expect(installMenuLabel('android-browser', none)).toBe('Install App');
  expect(installMenuLabel('android-pwa', none)).toBeNull();
  expect(installMenuLabel('android-pwa', { ...none, hasAndroidApp: true })).toBe('Get Android app');
  expect(installMenuLabel('android-pwa', { ...none, hasAndroidApp: true, hidden: true })).toBeNull();
  expect(installMenuLabel('android-app', { ...none, update: true })).toBe('Update the app');
  expect(installMenuLabel('desktop', none)).toBe('Norsona on your phone');
  expect(installMenuLabel('desktop', { ...none, canInstallWeb: true })).toBe('Install App');
  expect(installMenuLabel('ios-pwa', none)).toBeNull();
});

it('Later lasts a week and only for that version; a version is told once', () => {
  localStorage.clear();
  putOffUpdate('1.3.0');
  expect(isPutOff('1.3.0')).toBe(true);
  expect(isPutOff('1.4.0')).toBe(false);
  expect(isPutOff('1.3.0', Date.now() + 8 * 86_400_000)).toBe(false);
  expect([firstTimeTold('1.3.0'), firstTimeTold('1.3.0'), firstTimeTold('1.4.0')]).toEqual([true, false, true]);
});
