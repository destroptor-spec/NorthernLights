import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { ToastContainer } from './ToastContainer';
import { usePlayerStore } from '../store/index';

/** Toasts must show above Settings and the other dialogs, which sit on <body> at z-index 10000. */
it('renders toasts on <body>, outside the app layout and its stacking context', () => {
  const { container } = render(<div className="relative z-10"><ToastContainer /></div>);
  act(() => { usePlayerStore.getState().addToast('MusicBrainz is busy. Try again later.', 'error'); });

  const toast = screen.getByText('MusicBrainz is busy. Try again later.');
  expect(container.contains(toast)).toBe(false);
  expect(toast.closest('.z-\\[10001\\]')!.parentElement).toBe(document.body);
});
