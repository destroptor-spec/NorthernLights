/** @jest-environment jsdom */
import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { changedStorage, forSameList } from './changedStorage';

interface State { queue: { id: string; file?: string }[]; playing: boolean; passing: number }
const keep = forSameList((queue: State['queue']) => queue.map(({ id }) => ({ id })));
const makeStore = () => create<State>()(persist(
  () => ({ queue: [{ id: 'a', file: 'x' }], playing: false, passing: 0 }) as State,
  { name: 'test', storage: changedStorage<Pick<State, 'queue' | 'playing'>>(), partialize: ({ queue, playing }) => ({ queue: keep(queue), playing }) },
));
const saved = () => JSON.parse(localStorage.getItem('test')!).state;
let write: ReturnType<typeof jest.spyOn>;
beforeEach(() => { localStorage.clear(); write = jest.spyOn(Storage.prototype, 'setItem'); });
afterEach(() => { write.mockRestore(); });

it('writes when a kept field changed, and never for anything else', () => {
  const store = makeStore();
  store.setState({ playing: true });
  expect(saved()).toEqual({ queue: [{ id: 'a' }], playing: true });
  write.mockClear();
  for (let i = 0; i < 100; i++) store.setState({ passing: i, playing: true });
  expect(write).not.toHaveBeenCalled();
  store.setState({ queue: [{ id: 'b' }] });
  expect(write).toHaveBeenCalledTimes(1);
  expect(saved()).toEqual({ queue: [{ id: 'b' }], playing: true });
});

it('reads back what was saved', () => {
  makeStore().setState({ playing: true, queue: [{ id: 'c' }] });
  expect(makeStore().getState()).toMatchObject({ playing: true, queue: [{ id: 'c' }] });
});

it('tries again after a write that failed', () => {
  const store = makeStore();
  write.mockImplementationOnce(() => { throw new Error('full'); });
  expect(() => store.setState({ playing: true })).toThrow('full');
  store.setState({ passing: 1 });
  expect(saved().playing).toBe(true);
});
