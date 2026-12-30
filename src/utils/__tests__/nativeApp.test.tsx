import { act, render } from '@testing-library/react';
import React from 'react';
import { usePlayerStore } from '../../store';
import { useCloseOnBack } from '../backLayers';
import { connectNativeApp, goBack } from '../nativeApp';
import type { NativeCommand, NativeEvent } from '../nativeBridge';

const mockRequest = jest.fn((..._args: unknown[]) => Promise.resolve({}));
jest.mock('../../api/norsonaApi', () => ({ ...jest.requireActual('../../api/norsonaApi'), norsonaApiRequest: (...args: unknown[]) => mockRequest(...args) }));

const Layer = ({ open, close }: { open: boolean; close: () => void }) => { useCloseOnBack(open, close); return null; };

test('Back closes what was opened last, then goes a page back, then leaves', () => {
  const sheet = jest.fn();
  const menu = jest.fn();
  const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
  const { rerender } = render(<><Layer open close={sheet} /><Layer open close={menu} /></>);
  expect(goBack()).toBe(true);
  expect(menu).toHaveBeenCalledTimes(1);
  expect(sheet).not.toHaveBeenCalled();
  rerender(<><Layer open close={sheet} /><Layer open={false} close={menu} /></>);
  goBack();
  expect(sheet).toHaveBeenCalledTimes(1);
  rerender(<><Layer open={false} close={sheet} /><Layer open={false} close={menu} /></>);
  window.history.replaceState({ idx: 2 }, '');
  expect(goBack()).toBe(true);
  expect(back).toHaveBeenCalledTimes(1);
  window.history.replaceState({ idx: 0 }, '');
  expect(goBack()).toBe(false);
});

test('signs the app in with the account on screen, and takes its key away on sign-out only', async () => {
  const sent: NativeCommand[] = [];
  let say: (event: NativeEvent) => void = () => undefined;
  usePlayerStore.setState({ authToken: null, currentUser: null, authExpired: false } as never);
  connectNativeApp({ send: (command) => { sent.push(command); }, listen: (listener) => { say = listener; return () => undefined; } });

  act(() => usePlayerStore.setState({ authToken: 'jwt', currentUser: { id: 'u1' } } as never));
  expect(sent).toContainEqual({ type: 'account', userId: 'u1' });
  say({ type: 'pairing', code: 'AB-12' });
  await Promise.resolve(); await Promise.resolve();
  expect(mockRequest).toHaveBeenCalledWith('/pairing/requests/AB-12/approve', expect.anything(), { method: 'POST' });
  expect(sent).toContainEqual({ type: 'pairingApproved' });
  say({ type: 'paired', appKeyId: 'k1' });

  // The session ran out: the same person signs in again, the key stays.
  act(() => usePlayerStore.setState({ authToken: null, currentUser: null, authExpired: true } as never));
  expect(sent.some((command) => command.type === 'signOut')).toBe(false);
  act(() => usePlayerStore.setState({ authToken: 'jwt2', currentUser: { id: 'u1' }, authExpired: false } as never));

  mockRequest.mockClear();
  act(() => usePlayerStore.setState({ authToken: null, currentUser: null } as never));
  expect(sent.at(-1)).toEqual({ type: 'signOut' });
  await Promise.resolve();
  expect(mockRequest).toHaveBeenCalledWith('/app-keys/k1', { Authorization: 'Bearer jwt2' }, expect.objectContaining({ method: 'DELETE' }));
});

test('the phone’s edges and output reach the page', () => {
  let say: (event: NativeEvent) => void = () => undefined;
  connectNativeApp({ send: () => undefined, listen: (listener) => { say = listener; return () => undefined; } });
  say({ type: 'insets', top: 50, right: 0, bottom: 24, left: 0 });
  expect(document.documentElement.style.getPropertyValue('--safe-area-top')).toBe('50px');
  say({ type: 'output', name: 'Car', kind: 'bluetooth' });
  expect(usePlayerStore.getState().nativeOutput).toEqual({ name: 'Car', kind: 'bluetooth' });
});
