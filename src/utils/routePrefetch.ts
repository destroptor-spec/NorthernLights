import React from 'react';
import { primeHubSnapshot } from './hubSnapshot';
import { readSeen } from './lastSeen';
import { BROWSE_GENRES_PATH } from '../api/browse';

/**
 * React.lazy, but a page whose code is already here renders straight away.
 * React.lazy alone still shows its fallback once, and React then holds that
 * fallback for 300 ms.
 */
function lazyPage<M>(load: () => Promise<M>, pick: (module: M) => React.ComponentType<any>) {
  let loaded: React.ComponentType<any> | null = null;
  const loadPage = () => load().then((module) => { loaded = pick(module); return { default: loaded }; });
  const Lazy = React.lazy(loadPage);
  const Page: React.FC<Record<string, unknown>> = (props) => {
    // Chosen once: switching later would remount the page.
    const [Component] = React.useState<React.ComponentType<any>>(() => loaded ?? Lazy);
    return React.createElement(Component, props);
  };
  return { Page, loadPage };
}

// Centralised dynamic imports for the heavy routes. Exporting both the
// React.lazy components and the prefetch fns from here means hover/pointerdown
// warm-up and the actual route render hit the exact same module, so the second
// call returns the already-loaded chunk instead of a fresh network request.
//
// Each prefetch fn is idempotent (guarded by a module-level promise) and
// returns that promise, so a chunk loads at most once per session.

// ─── Detail routes (opened from cards) ──────────────────────────────────────
const importAlbumDetail = () => import('../components/library/AlbumDetail');
const importArtistDetail = () => import('../components/library/ArtistDetail');
const importPlaylistDetail = () => import('../components/library/PlaylistDetail');

let albumPromise: Promise<unknown> | null = null;
let artistPromise: Promise<unknown> | null = null;
let playlistPromise: Promise<unknown> | null = null;

export const prefetchAlbumDetail = (): Promise<unknown> => {
  if (!albumPromise) albumPromise = albumDetailPage.loadPage().catch((err) => { albumPromise = null; throw err; });
  return albumPromise;
};

export const prefetchArtistDetail = (): Promise<unknown> => {
  if (!artistPromise) artistPromise = artistDetailPage.loadPage().catch((err) => { artistPromise = null; throw err; });
  return artistPromise;
};

export const prefetchPlaylistDetail = (): Promise<unknown> => {
  if (!playlistPromise) playlistPromise = playlistDetailPage.loadPage().catch((err) => { playlistPromise = null; throw err; });
  return playlistPromise;
};

const albumDetailPage = lazyPage(importAlbumDetail, (m) => m.AlbumDetail);
export const AlbumDetail = albumDetailPage.Page;
const artistDetailPage = lazyPage(importArtistDetail, (m) => m.ArtistDetail);
export const ArtistDetail = artistDetailPage.Page;
const playlistDetailPage = lazyPage(importPlaylistDetail, (m) => m.PlaylistDetail);
export const PlaylistDetail = playlistDetailPage.Page;

// ─── List routes (opened from the nav tabs) ─────────────────────────────────
// Warmed on tab hover/pointerdown so the chunk is in memory by the time the
// tab is actually activated. LibraryHome backs Albums and Artists, BrowseHome
// Genres; on a phone the Browse pager warms the views beside the one shown.
const importLibraryHome = () => import('../components/library/LibraryHome');
const importBrowseHome = () => import('../components/browse/BrowseHome');
// With the Hub as last seen, so its first frame is complete.
const importHub = () => Promise.all([import('../components/Hub'), primeHubSnapshot()]).then(([module]) => module);
const importPlaylists = () => import('../components/library/Playlists');
const importSearchResultsPage = () => import('../components/SearchResultsPage');

let libraryHomePromise: Promise<unknown> | null = null;
let browseHomePromise: Promise<unknown> | null = null;
let hubPromise: Promise<unknown> | null = null;
let playlistsPromise: Promise<unknown> | null = null;

export const prefetchLibraryHome = (): Promise<unknown> => {
  if (!libraryHomePromise) libraryHomePromise = libraryHomePage.loadPage().catch((err) => { libraryHomePromise = null; throw err; });
  return libraryHomePromise;
};

export const prefetchBrowseHome = (): Promise<unknown> => {
  if (!browseHomePromise) browseHomePromise = browseHomePage.loadPage().catch((err) => { browseHomePromise = null; throw err; });
  return browseHomePromise;
};

export const prefetchHub = (): Promise<unknown> => {
  if (!hubPromise) hubPromise = hubPage.loadPage().catch((err) => { hubPromise = null; throw err; });
  return hubPromise;
};

export const prefetchPlaylists = (): Promise<unknown> => {
  if (!playlistsPromise) playlistsPromise = playlistsPage.loadPage().catch((err) => { playlistsPromise = null; throw err; });
  return playlistsPromise;
};

const libraryHomePage = lazyPage(importLibraryHome, (m) => m.LibraryHome);
export const LibraryHome = libraryHomePage.Page;
const browseHomePage = lazyPage(importBrowseHome, (m) => m.BrowseHome);
export const BrowseHome = browseHomePage.Page;
const hubPage = lazyPage(importHub, (m) => m.Hub);
export const Hub = hubPage.Page;
const playlistsPage = lazyPage(importPlaylists, (m) => m.Playlists);
export const Playlists = playlistsPage.Page;
const searchResultsPagePage = lazyPage(importSearchResultsPage, (m) => m.SearchResultsPage);
export const SearchResultsPage = searchResultsPagePage.Page;

// Map a tab path to the prefetch fn for the chunk it renders. Shared by the
// desktop and mobile tab bars.
export const prefetchForTabPath = (path: string): void => {
  if (path === '/library') { void prefetchHub(); return; }
  if (path === '/playlists') { void prefetchPlaylists(); return; }
  if (path === '/library/genres') { void prefetchBrowseHome(); return; }
  if (path.startsWith('/library/')) { void prefetchLibraryHome(); return; }
};

/** The code of the page at this address, so a fresh start opens on the page itself. */
export const prefetchForLocation = (pathname: string, userId?: string): Promise<unknown> =>
  Promise.all([pageCode(pathname), ...seenOn(pathname).map((key) => readSeen(userId, key))]);

/** What the page at this address showed last (utils/lastSeen), so its first frame is complete. */
function seenOn(pathname: string): string[] {
  const [, kind, id] = /^\/library\/(album|artist)\/([^/]+)$/.exec(pathname) ?? [];
  if (kind === 'album') return [`/albums/${id}`];
  if (kind === 'artist') return [`/artists/${id}`, `/api/artists/${id}/credits`, `/api/artists/${id}/appears-on`];
  return pathname === '/library/genres' ? [BROWSE_GENRES_PATH] : [];
}

const pageCode = (pathname: string): Promise<unknown> => {
  const quiet = (load: Promise<unknown>) => load.catch(() => undefined);
  if (pathname === '/' || pathname === '/library') return quiet(prefetchHub());
  if (pathname.startsWith('/library/album/')) return quiet(prefetchAlbumDetail());
  if (pathname.startsWith('/library/artist/')) return quiet(prefetchArtistDetail());
  if (pathname.startsWith('/playlists/')) return quiet(prefetchPlaylistDetail());
  if (pathname === '/playlists') return quiet(prefetchPlaylists());
  if (pathname === '/library/genres') return quiet(prefetchBrowseHome());
  if (pathname === '/library/albums' || pathname === '/library/artists') return quiet(prefetchLibraryHome());
  return Promise.resolve();
};
