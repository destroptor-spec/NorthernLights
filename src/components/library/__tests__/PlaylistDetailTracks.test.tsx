import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PlaylistDetail } from '../PlaylistDetail';
import { usePlayerStore } from '../../../store';

/** A playlist known from the list alone: its page is there at once, and never says it is empty or missing. */
const known = { id: 'p1', title: 'My list', description: null, isOwner: true, pinned: false, isSystem: false, isLlmGenerated: false, generationSource: 'manual', trackCount: 12, coverUrls: [] };

test('shows the page and count while the tracks are read, then offers another try when they fail', async () => {
  let fail!: () => void;
  const fetchPlaylistFromServer = jest.fn(() => new Promise<boolean>((resolve) => { fail = () => resolve(false); }));
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [] }), headers: { get: () => null } }) as never;
  usePlayerStore.setState({ playlists: [known], fetchPlaylistFromServer } as never);
  render(
    <MemoryRouter initialEntries={['/playlists/p1']}>
      <Routes><Route path="/playlists/:playlistId" element={<PlaylistDetail />} /></Routes>
    </MemoryRouter>,
  );
  expect(screen.getAllByText('My list').length).toBeGreaterThan(0);
  expect(screen.getByText(/12 tracks/)).toBeTruthy();
  expect(screen.queryByText(/Add tracks from the library/)).toBeNull();
  expect(fetchPlaylistFromServer).toHaveBeenCalledTimes(1);

  fail();
  fireEvent.click(await screen.findByText('Try again'));
  await waitFor(() => expect(fetchPlaylistFromServer).toHaveBeenCalledTimes(2));
});
