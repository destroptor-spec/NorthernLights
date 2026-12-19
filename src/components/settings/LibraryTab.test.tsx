import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LibraryTab } from './LibraryTab';
import type { LibraryDirectoryStats } from '../../../shared/libraryStats';

const mockState = {
  libraryFolders: ['/music'], libraryFolderNames: {} as Record<string, string>, getAuthHeader: () => ({}), isScanning: false,
  addLibraryFolder: jest.fn(async () => ({ success: true })),
  removeLibraryFolder: jest.fn(async () => {}),
  renameLibraryFolder: jest.fn(async () => ({ success: true })),
};
jest.mock('../../store/index', () => ({ usePlayerStore: (selector: (state: typeof mockState) => unknown) => selector(mockState) }));
jest.mock('../../hooks/useToast', () => ({ useToast: () => ({ addToast: jest.fn() }) }));

let stats: LibraryDirectoryStats;
beforeEach(() => {
  mockState.isScanning = false;
  mockState.libraryFolderNames = {};
  mockState.addLibraryFolder.mockClear();
  mockState.removeLibraryFolder.mockClear();
  mockState.renameLibraryFolder.mockClear();
  stats = { path: '/music', totalTracks: 28013, withMetadata: 28013, analyzed: 21000, missingAnalysis: 13, outdatedAnalysis: 7000 };
  global.fetch = jest.fn(async (url: RequestInfo | URL) => ({
    ok: true,
    json: async () => String(url) === '/api/library/stats' ? { directories: [stats] } : { tracks: [], models: [] },
  } as Response));
});
afterEach(cleanup);

test('explains why 13 new tracks can coexist with thousands of pending updates', async () => {
  render(<LibraryTab />);
  expect(await screen.findByText('21000 / 28013 tracks (75%)')).toBeTruthy();
  expect(screen.getByText('13 awaiting analysis; 7000 need analysis updates.')).toBeTruthy();
  expect(screen.getByText('7000 need analysis updates')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Analyze Pending' })).toBeTruthy();
  expect(screen.getByText(/Rescans also process this backlog across the library/)).toBeTruthy();
});

test('never rounds unfinished analysis to 100 percent', async () => {
  stats = { ...stats, totalTracks: 28000, analyzed: 27999, missingAnalysis: 0, outdatedAnalysis: 1 };
  render(<LibraryTab />);
  expect(await screen.findByText('27999 / 28000 tracks (99%)')).toBeTruthy();
});

test('refreshes coverage after analysis completes', async () => {
  mockState.isScanning = true;
  const view = render(<LibraryTab />);
  await screen.findByText('21000 / 28013 tracks (75%)');
  stats = { ...stats, analyzed: 28013, missingAnalysis: 0, outdatedAnalysis: 0 };
  mockState.isScanning = false;
  view.rerender(<LibraryTab />);
  await waitFor(() => expect(screen.getByText('28013 / 28013 tracks (100%)')).toBeTruthy());
  expect(screen.queryByText('7000 need analysis updates')).toBeNull();
});

describe('mapped folders', () => {
  test('show their name with the path underneath, and actions in a menu', async () => {
    mockState.libraryFolderNames = { '/music': 'Main library' };
    render(<LibraryTab />);
    const row = screen.getByRole('heading', { name: 'Main library' }).closest('li') as HTMLElement;
    expect(within(row).getByText('/music')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Rescan' })).toBeNull();

    fireEvent.click(within(row).getByRole('button', { name: 'Actions for Main library' }));
    for (const label of ['Rescan', 'Refresh metadata', 'Rename', 'Remove']) {
      expect(await screen.findByRole('button', { name: label })).toBeTruthy();
    }
  });

  test('a folder without a name shows the last part of its path', () => {
    render(<LibraryTab />);
    expect(screen.getByRole('heading', { name: 'music' })).toBeTruthy();
  });

  test('Remove asks first, then removes', async () => {
    render(<LibraryTab />);
    await screen.findByText('21000 / 28013 tracks (75%)');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for music' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(mockState.removeLibraryFolder).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/28,013 tracks leave the library/)).toBeTruthy();
    expect(within(dialog).getByText(/The files stay on the server/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mockState.removeLibraryFolder).toHaveBeenCalledWith('/music'));
  });

  test('Rename starts from the current name', async () => {
    mockState.libraryFolderNames = { '/music': 'Main library' };
    render(<LibraryTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Main library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('Main library');
    fireEvent.change(input, { target: { value: 'Vinyl rips' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(mockState.renameLibraryFolder).toHaveBeenCalledWith('/music', 'Vinyl rips'));
  });

  test('mapping a folder asks for a name, which follows the path until typed', async () => {
    render(<LibraryTab />);
    fireEvent.click(screen.getByRole('button', { name: /Map Folder/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Map a folder' });
    const name = within(dialog).getByLabelText('Name') as HTMLInputElement;
    const path = within(dialog).getByLabelText('Path') as HTMLInputElement;
    const submit = within(dialog).getByRole('button', { name: 'Map folder' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(path, { target: { value: '/srv/music/Jazz/' } });
    expect(name.value).toBe('Jazz');
    fireEvent.change(name, { target: { value: 'Jazz collection' } });
    fireEvent.change(path, { target: { value: '/srv/music/Jazz' } });
    expect(name.value).toBe('Jazz collection');

    fireEvent.click(submit);
    await waitFor(() => expect(mockState.addLibraryFolder).toHaveBeenCalledWith('/srv/music/Jazz', { name: 'Jazz collection' }));
  });
});
