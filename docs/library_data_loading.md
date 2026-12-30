# Library Data Loading

How the client loads and renders library data. Norsona is designed to scale from
a few thousand to 100k+ tracks, so the browser **never loads the full track
list up front**. Views render from lightweight entity lists, tracks are fetched
per entity on demand, search and suggestions run server-side, and the play queue
is restored from persisted state — not from an in-memory library.

## Why

Earlier, `GET /api/library` returned a single object — `{ tracks, directories,
artists, albums, genres }` — that grew to tens of megabytes (≈26 MB at ~23k
tracks). The client held every track in a Zustand `library: TrackInfo[]` array
and derived/searched/queued from it. That had three problems that worsen
linearly with library size:

1. The server blocked its event loop serializing the payload (`res.json` of the
   whole array), stalling all other requests.
2. The response held an HTTP/1.1 connection for its entire download; under the
   browser's ~6-connections-per-origin cap, other requests queued behind it.
3. The client parsed the whole payload and built derived structures on the main
   thread before any view could render.

## Boot flow (entity-first)

`fetchLibraryFromServer` (in `src/store/index.ts`) runs on login / reconnect:

1. **Entity lists first** — fetches `/api/v1/artists`, `/api/v1/albums`,
   `/api/v1/genres`, and `/api/library/directories` in parallel, sets them in the
   store, and clears `isLibraryLoading`. The library views are now interactive.
2. **Queue reconciliation** — `reconcileQueue()` prunes the restored play queue
   (see [Play queue](#play-queue)). No track list is loaded.

The store's `library` array stays **empty** for the entire main app. It is only
populated lazily for one admin tool (see [On-demand cache](#on-demand-full-library-cache)).

## Per-view data sources

| View | Renders from | Tracks |
| --- | --- | --- |
| Artists / Albums / Genres grids (`LibraryHome`) | entity lists (`artists`/`albums`/`genres`) | none |
| Album detail (`AlbumDetail`) | `GET /api/v1/albums/:id` | per-album |
| Artist detail (`ArtistDetail`) | `GET /api/v1/artists/:id` + `GET /api/artists/:id/appears-on` | per-artist + collaborations |
| Genre detail (`GenreDetail`) | `GET /api/v1/genres/:id` | per-genre |
| Live search (`GlobalSearch`) | `GET /api/v1/search?q=` | grouped matches only |
| Search results page (`SearchResultsPage`) | `GET /api/v1/search/ranked?q=` | cursor-paged mixed matches |
| Hub (`Hub`) | `GET /api/v1/hub`, `/api/v1/hub/smart` (tracks embedded) | embedded |
| Playlists | `GET /api/v1/playlists/summaries` | none (count and covers) |
| Playlist detail, Play, add or remove | `GET /api/v1/playlists/:id` through the store's `loadPlaylistTracks` | embedded |
| Playlist suggestions | `GET /api/v1/playlists/:id/suggestions` (candidate pool) | pooled |

Album, artist and genre detail views fetch their main track list with
`useApiV1EntityTracks` (`src/hooks/useApiV1TrackList.ts`): it requests the
API v1 path, splits the payload into tracks and metadata, converts the tracks
to playable ones (media token and streaming quality included, as for
playlists), and applies the [liked-state overlay](#likedloved-state). The
artist page's "appears on" list still uses the older `useEntityTracks`
(`src/hooks/useEntityTracks.ts`), which hydrates through the store's
`hydrateTracks` action and applies the same overlay.

## Server-precomputed album metadata

The Albums and Genres views previously derived per-album genres, year, release
type, and track count from the full track list. `getAllAlbums`
(`server/database/index.ts`) now computes these server-side via a `LATERAL`
aggregate over `tracks` grouped by `album_id`, returning on each album row:

- `track_count`, `derived_year` (`MIN(year)`)
- `derived_genres` (distinct), `derived_release_type` (one → that, many →
  `Various`, none → `Album`)
- `art_hash` — a representative track's embedded-cover hash, so cards build a
  **local** `/api/art?hash=…` URL instead of hitting the external art proxy.

The client's `deriveAlbumMetadata` (`src/utils/filterState.ts`) prefers these
fields and only falls back to track derivation if they're absent.

## Server-side search

Both search endpoints share one query builder in
`server/database/librarySearch.ts` (`searchLibrary`, `searchLibraryRanked`).
It matches artists (name and `normalized_key` identity, merged artists
hidden), albums (title and album artist) and tracks (title, artist and album)
with `ILIKE`; a multi-word query also matches when every word appears in some
field. Each hit gets a relevance from 50 to 100: exact title 100, title prefix
85, a match across fields 82, exact credit 80, word prefix 75, credit prefix
70, title substring 65, credit word 60, anything else 55. For queries of at
least four letters or digits, when there are fewer than five literal hits of a
kind, up to five trigram suggestions per kind (`similarity` ≥ 0.3–0.4) are
added at relevance 50. Ties sort by trigram similarity, then name.

`GET /api/v1/search?q=` (`searchLibrary`) returns `{ artists, albums, tracks }`,
each capped (`limit`, or `artistLimit` / `albumLimit` / `trackLimit`; default
50, at most 100). Track hits come back as ids and go through the v1 track
lookup, which adds the per-user `loved` flag. `GlobalSearch` debounces input and
aborts the prior request per keystroke. Empty queries return empty arrays.

Submitting the live search opens `/search?q=`. That page requests
`GET /api/v1/search/ranked`, which returns a single mixed list as
`{ results: [{ type, relevance, item }], nextCursor }`. The opaque cursor is
bound to the normalized query and carries the complete sort tuple, so infinite
loading uses keyset pagination instead of a deep `OFFSET`. The default batch is
30 and the server clamps requests to 100.

## Liked/loved state

Track "like" (heart) is stored in `user_loved_tracks`. The per-entity and search
endpoints all join it per user, so detail/search tracks carry it (`loved` in API v1).
Because those tracks live in component state (not the store), `toggleTrackLove`
also writes a `lovedOverlay: Record<string, boolean>` in the store; views apply
it (via `useApiV1EntityTracks` / `useEntityTracks`) so a toggle reflects
immediately without a refetch.

Note: the UI label is "Like / Liked", but the internal field, table, and the
Last.fm / ListenBrainz scrobble integration all remain "love" (that is those
external APIs' term).

## Per-entity / supporting endpoints

| Endpoint | Returns |
| --- | --- |
| `GET /api/v1/artists`, `/api/v1/albums`, `/api/v1/genres` | entity rows (albums include derived metadata + `art_hash`) |
| `GET /api/v1/albums/:id` | `{ data: { album, details, tracks } }` |
| `GET /api/v1/artists/:id` | `{ data: { artist, details, tracks, ownedAlbums } }` |
| `GET /api/artists/:id/appears-on` | `{ tracks }` — collaborations (artist in `artists[]`, not primary) |
| `GET /api/v1/genres/:id` | `{ data: { genre, tracks } }` (matches `genre_id` + the genre name in multi-genre tags) |
| `GET /api/v1/search?q=` | `{ data: { artists, albums, tracks } }` |
| `GET /api/v1/search/ranked?q=&limit=&cursor=` | `{ data: { results, nextCursor } }` |
| `GET /api/v1/playlists/:id/suggestions` | `{ data: tracks }` — bounded candidate pool |
| `GET /api/library/tracks` | `{ tracks }` — full list, used only by the on-demand cache |
| `GET /api/library/directories` | `{ directories }` |
| `POST /api/library/tracks/exists` | `{ ids }` — which of the supplied ids still exist (queue pruning) |

## Playlist suggestions

`GET /api/v1/playlists/:id/suggestions` (`getPlaylistSuggestionPool`) returns a
**bounded** pool (≤500) of tracks sharing the playlist's artists, genres, or
album-artists, ordered so shared-artist matches survive the cap. The existing
client overlap-scoring (`src/utils/playlistSuggestions.ts`) then ranks the pool —
the algorithm is unchanged, it just operates on the pool instead of the whole
library.

## On-demand full-library cache

One admin tool still needs per-track data: the manual artist merge in
Settings → Library Entities → Artists (`settings/ManualArtistMerge.tsx`). It calls
`ensureFullLibraryLoaded()` on mount, which fetches `/api/library/tracks` once
and populates `state.library`. The main app never triggers this, so the heavy
payload only loads when an admin opens that tool.

## Play queue

The queue (`playlist` + `currentIndex` + `playbackState`) is persisted by
Zustand and restored on reload — it does **not** depend on the library.

- **`reconcileQueue()`** (boot): pulls the restored queue's ids through `POST
  /api/library/tracks/exists`, drops any that no longer exist (stopping playback
  if the current track was removed), and rebuilds each track's stream/art URLs
  from its `path` with the current token. Lightweight — no full list.
- **Stream URLs** are also rebuilt at play time in `playAtIndex`, so a rotated
  media token never breaks playback.
- **Resume on reload**: `onRehydrateStorage` coerces a persisted
  `playbackState: 'playing'` to `'paused'` (a fresh page has no audio playing),
  which avoids a "playing but silent" UI and lets
  `PlaybackManager.restoreFromContinuitySnapshot()` load the current track and
  seek to the saved position. If the browser blocks autoplay, `playUrl` treats
  the `NotAllowedError` as paused (no `nextTrack()` cascade); the next user
  gesture resumes from that position.
- **Sign-out**: signing out, or a session that expires, drops the queue on
  this device (`haltPlaybackForSignOut` in the store) after reporting the
  paused position to the playback session. With playback sync on, the user's
  playback session brings the queue back after signing in again (an idle
  device takes it over through `SessionFollower`); with sync off it is gone.
  See [Playback Sessions](playback_sessions.md).

## Performance & deployment notes

- **Compression**: `compression` middleware gzips JSON responses
  (`server/index.ts`), with `text/event-stream` excluded so SSE isn't buffered.
- **Settings caches**: `system_settings` / `user_settings` are read through
  in-memory write-through caches in `server/database/index.ts` (volatile
  progress keys excluded).
- **Multiplexing**: enabling HTTP/2 or HTTP/3 at the reverse proxy removes the
  browser's 6-connection-per-origin queueing — see
  [production_guide.md](production_guide.md#reverse-proxy).

## Key files

- `src/store/index.ts` — `fetchLibraryFromServer`, `reconcileQueue`,
  `ensureFullLibraryLoaded`, `hydrateTracks`, `lovedOverlay`, `toggleTrackLove`
- `src/hooks/useApiV1TrackList.ts` — `useApiV1EntityTracks`: per-entity fetch + playable tracks + overlay
- `src/hooks/useEntityTracks.ts` — the older fetch + hydrate + overlay (artist "appears on")
- `src/components/library/{LibraryHome,AlbumDetail,ArtistDetail,GenreDetail,PlaylistDetail}.tsx`, `src/components/{GlobalSearch,Hub}.tsx`
- `server/database/index.ts` — `getAllAlbums`, `getTracksBy{Album,Artist,Genre}`,
  `getArtistAppearsOnTracks`, `getPlaylistSuggestionPool`, `getExistingTrackIds`
- `server/database/librarySearch.ts` — `searchLibrary`, `searchLibraryRanked`
- `server/routes/apiV1.routes.ts` (entities, search, playlists),
  `server/routes/{library,artists}.routes.ts` (full list, directories, track
  existence, appears-on)
