# Engine Settings & Hub Lifecycle

What the listener's recommendation settings do, and how the Hub's AI playlists are refreshed. How the score itself works is in [Norsona genre and style redesign](Norsona%20genre%20and%20style%20redesign.md) (AI playlists; its "Settings" table is the reference for each setting's role).

## 1. Settings

Per-user settings, saved through `/api/settings` into `user_settings` (server-wide ones live in `system_settings`). Values are 0–100 unless noted.

### Playback → Infinity Mode

- **Style match** (`genreStrictness`, default 50): the weight β of shared styles in Infinity's distance (`styleOverlap.service.ts`: β = value × 0.2). Shared styles only pull a track closer; there is no genre penalty.

### Playback → LLM Playlists

Read by `getLlmPlaylistSettings` (`hubRefresh.service.ts`) and applied in `getHubCollections` (`recommendation.service.ts`) and `aiPlaylistScore.service.ts`.

| Setting | Key (default) | What it does |
| --- | --- | --- |
| Number of Playlists | `llmPlaylistCount` (3) | 2, 3, 6 or 9 per refresh, of which up to 1, 1, 2 or 3 are special lists (`shared/hubPlaylists.ts`). |
| Tracks per Playlist | `llmTracksPerPlaylist` (10) | 5, 10, 15 or 20: the length L of Hub and custom AI playlists. |
| Genre Cohesion | `llmGenreCohesion` (50) | β, how much style match counts against sound distance (`scoreBeta`, scaled by how many strong members the concept has). Falls back to the old `genreBlendWeight` if never saved. |
| Playlist Diversity | `llmPlaylistDiversity` (50) | Controlled randomness and variety in the final selector. |
| Discovery Bias | `llmDiscoveryBias` (45) | ν, the bonus for never-played and long-unplayed tracks. |
| Artist Spread | `llmArtistSpread` (70) | The per-artist cap in the selector. |
| Banned Genre Handling | `llmVetoMode` (`hard`) | `hard`: the concept's banned genres never appear. `adaptive`: if fewer than L songs remain, banned tracks come back with a penalty. |
| Recovery Strength (advanced) | `llmRecoveryStrength` (50) | When the candidates are short, they are fetched once more, widened by up to 3× (0 = no widening). |
| Adjacent Reach (advanced) | `llmAdjacentReach` (50) | The weight of each target style's nearest styles by centroid (or its genre's biggest styles) in the concept (`neighbourWeight` in `conceptStyles`). |

The mood term for mood-led requests (`moodTerm`) is built but off.

## 2. Hub lifecycle

- **Fetch**: `GET /api/v1/hub` returns the saved Hub playlists and the system playlists. It never waits for the LLM, but queues a background refresh.
- **Refresh**: `runLlmHubRegeneration` (`hubRefresh.service.ts`) runs when a user signs in, opens the Hub, or uses a Subsonic app, and skips while the user's Hub playlists are fresh for the admin's **Hub Generation Schedule** (`hubGenerationSchedule`, Settings → System → Hub: Manual Only, Hourly, Every 2 hours, Every 4 hours, Daily). Without an LLM configured it does nothing.
- **Regenerate**: `POST /api/v1/hub/regenerate` runs it now; `force: true` also ignores the schedule and replaces every Hub playlist.
- **Custom**: `POST /api/v1/hub/custom` turns one prompt into a saved playlist, or answers 422 `CUSTOM_PLAYLIST_TOO_THIN` when the library has too little of what was asked for.

One refresh:

1. **Special lists first.** `buildThemeMenu` lists the themes this library can carry (at least 2L strong songs from ⌈L/2⌉ artists), leaving out themes made in the last 14 days (user setting `specialListHistory`) while enough others remain. The LLM picks from the menu, plus spares for picks that fail their dry run.
2. **General concepts** fill the remaining slots (`generateHubConcepts`, with time of day and recent listening as context). General and special lists alternate in one rail.
3. **Build.** Each concept is scored and selected; concepts the library can't support are dropped, and up to three attempts are made to reach the count.
4. **Swap.** Old Hub playlists are deleted only after new ones are made; if nothing was made, the rail keeps what it had. Clients get a `playlist.changed` event.

System playlists (Settings → System → Hub) follow the same schedule but are built from play history, years and styles, not the LLM.
