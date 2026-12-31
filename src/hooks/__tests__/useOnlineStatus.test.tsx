/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { OFFLINE_GRACE_MS, useOnlineStatus } from '../useOnlineStatus';

let onLine = true;
const network = (up: boolean) => act(() => {
  onLine = up;
  window.dispatchEvent(new Event(up ? 'online' : 'offline'));
});
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

beforeEach(() => {
  jest.useFakeTimers();
  onLine = true;
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => onLine });
});
afterEach(() => jest.useRealTimers());

test('a short gap between two networks is never reported', () => {
  const seen: boolean[] = [];
  renderHook(() => { seen.push(useOnlineStatus()); });
  network(false);
  wait(OFFLINE_GRACE_MS - 1);
  network(true);
  wait(OFFLINE_GRACE_MS * 2);
  expect(seen).not.toContain(false);
});

test('a lasting loss is reported, and coming back at once', () => {
  const { result } = renderHook(() => useOnlineStatus());
  network(false);
  wait(OFFLINE_GRACE_MS);
  expect(result.current).toBe(false);
  network(true);
  expect(result.current).toBe(true);
});

test('opening without a network says so straight away', () => {
  onLine = false;
  const { result } = renderHook(() => useOnlineStatus());
  expect(result.current).toBe(false);
});
