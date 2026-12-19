import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AiToolSettings } from './AiToolSettings';
import { usePlayerStore } from '../../store';
import type { AiToolCatalog } from '../../../shared/aiTools';

const catalog: AiToolCatalog = {
  reviewAnalysis: [
    { name: 'search_musicbrainz_artists', label: 'Search MusicBrainz artists', summary: 'Finds artists.', touches: 'musicbrainz', defaultOn: true },
    { name: 'get_musicbrainz_artist', label: 'MusicBrainz artist details', summary: 'Reads one artist.', touches: 'musicbrainz', defaultOn: true },
  ],
  customPlaylist: [],
};

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => {
  fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  global.fetch = fetchMock;
  usePlayerStore.setState({
    aiToolCatalog: catalog,
    aiTools: { reviewAnalysis: ['search_musicbrainz_artists', 'get_musicbrainz_artist'], customPlaylist: [] },
    llmToolSupport: 'supported',
    toasts: [],
  });
});
afterEach(() => { global.fetch = originalFetch; });

test('lists only features with tools, and a switch saves that feature\'s tools', async () => {
  render(<AiToolSettings />);
  expect(screen.getByText('Analyze with AI')).toBeTruthy();
  expect(screen.queryByText('Generate a Playlist')).toBeNull();
  const details = screen.getByRole('switch', { name: 'MusicBrainz artist details' });
  expect(details.getAttribute('aria-checked')).toBe('true');
  await act(async () => { fireEvent.click(details); });
  expect(details.getAttribute('aria-checked')).toBe('false');
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/settings', expect.objectContaining({ method: 'POST' })));
  const body = JSON.parse(fetchMock.mock.calls.find(call => call[0] === '/api/settings')[1].body);
  expect(body.aiTools).toEqual({ reviewAnalysis: ['search_musicbrainz_artists'], customPlaylist: [] });
});

test('a model that does not call tools greys the switches out and says why', () => {
  usePlayerStore.setState({ llmToolSupport: 'unsupported' });
  render(<AiToolSettings />);
  expect(screen.getAllByRole('switch').every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  expect(screen.getByText(/doesn't call tools/)).toBeTruthy();
});
