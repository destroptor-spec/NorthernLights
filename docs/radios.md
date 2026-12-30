# Artist Radio & Daylist

The smart Hub's **artist radio** and **daylist** live in `server/services/smartHub.service.ts`. They are built two different ways today:

- **Artist radio** uses the scored mix (`scoredMix.service.ts`): the same score as AI playlists, around the artist's sound and styles. It won its blind comparison against the old pool radio (3–2, one tie, 14 Nov 2026), and the pool radio is gone.
- **The daylist** still uses three candidate pools (`candidatePool.service.ts`, `buildPlaylistFromPools`) by default. A scored daylist exists behind the system setting `daylistEngine` (`'pools'` unless set to `'score'`), benched until the daylist is redesigned (see [Norsona genre and style redesign](Norsona%20genre%20and%20style%20redesign.md), AI playlists).

AI playlists don't use pools at all; they are scored in `recommendation.service.ts` + `aiPlaylistScore.service.ts` (see [Engine Settings & Hub Lifecycle](engine_settings_and_lifecycle.md)).

## 1. Shared building blocks (`candidatePool.service.ts`)

### 1.1 `fetchCandidatePool(opts)`

One query against `tracks` + `track_features`, used by the scored mix, the pool daylist, the radio eligibility check and Subsonic's similar songs:

- **Acoustic distance**: L2 on `acoustic_vector_8d`, plus cosine on the 1280D EffNet `embedding_vector` weighted by `effnetWeight`.
- **Novelty** (`enableDiscoveryBoost`): never-played tracks +0.16, lightly played ones a smaller bonus, plus +0.08 when not played for 180 days (+0.04 for 60).
- **Favourites** (`favoritesScore`): only tracks with plays or a rating, ranked by `play_count + rating × 2`.
- **Dormant** (`dormantOnly`): not played in the last 60 days.
- **Genres and styles**: `pathPrefixes` / `excludePrefixes` match the track's fused genre and style paths (`trackGenrePathsJoin` in `genreTaxonomy/paths.ts`); `memberOf` keeps a style's or genre's members above a strength.
- **Music only** (`musicOnly`): `MUSIC_ONLY_SQL` (no skits, interludes, a cappellas, solos, interviews, spoken word …) and a length window.
- **Restrictions**: `restrictArtistIds`, `excludeIds`, `excludeArtistIds`, and banned genre paths as a hard SQL veto.

Always on: no Christmas music outside 1 Dec – 5 Jan, no "Various Artists" pseudo-artist, and the structural-title gate (intro, outro, interlude, skit …).

### 1.2 Helpers

- `computeArtistCentroids(userId, artistId, topN, { sampleFrom })`: the mean acoustic and embedding vectors of the artist's most-played analysed tracks. With `sampleFrom`, `topN` are drawn from a wider window, weighted toward the most played, so each radio press starts from a slightly different centroid.
- `getArtistGenrePaths(artistId)`: from the artist's style profile, the strongest style, up to three more, and the strongest style's genre.
- `getSongDedupKey(row)`: the MusicBrainz recording id when present, else normalised artist + title (remaster, deluxe and edition tags stripped).

## 2. Artist radio

Entry: `generateArtistRadio()` → `generateArtistRadioFresh()` → `scoredArtistRadioIds()`.

### 2.1 Eligibility

`evaluateArtistRadioEligibility` requires at least 3 analysed tracks by the artist and enough tracks near their centroid to fill the radio. `POST /api/v1/hub/artist-radio` answers 409 `ARTIST_RADIO_UNAVAILABLE` otherwise. The "Various Artists" pseudo-artist never gets a radio.

### 2.2 Length

`adaptiveRadioLength`: 9 + 0.29 × √(analysed tracks), between 8 and 30, unless the caller passes a limit.

### 2.3 Tracks

- **The artist's own**: 13 % of the radio (at least 3), drawn from their most-played tracks, one version per song, placed at even steps starting with the first track.
- **Everyone else** from `scoredMix()`:
  - candidates: the tracks nearest the artist's centroid by sound, and the strong members of the artist's styles nearest that sound;
  - score: d̂ − β · style match − ν · ½ · novelty + jitter, with cohesion 0.5, discovery 0.45 and jitter 0.6 so each press differs;
  - selection: best first, one version of each song (`getSongDedupKey`, `versionKey`), an artist cap by the credit's lead name (`leadArtistKey`), the radio's own artist left out under any credit;
  - music only, 60 s to 20 min.

If the artist has no analysed tracks, or nothing comes back, the radio falls back to the artist's own catalogue ordered by plays.

### 2.4 Banned genres

Artist radio honours no banned-genre list.

## 3. Daylist

Entry: `computeDaylist()` → `computeDaylistFresh()` → `daylistTrackIds()`.

### 3.1 Identity

A discovery mix: favourites the user hasn't reached for lately, plus tracks they haven't tried but will likely enjoy. The time of day sets the title, the description and a soft acoustic bias, but does not dominate track selection.

### 3.2 Mood layer

`generateDaylistConcept` asks the LLM, with the weekday, time of day and the user's top genres of the last 7 days, for:

- a 3-word title (mood + weekday + time, e.g. `Lazy Wednesday Afternoon`);
- a short description;
- 3–5 target genres (used only by the scored daylist);
- 2–4 banned genres that clash with the mood;
- an 8D target vector.

Without an LLM, or when it fails, `DAYLIST_DEFAULT_MOODS[timeOfDay]` supplies the mood word, vector and bans.

### 3.3 Pools (default)

`poolDaylistIds()`, three pools totalling `limit` tracks (default 30):

- **favorites**: played and hearted tracks by `play_count + rating × 2`. Target about 40 %.
- **acoustic**: nearest the mood vector, no genre restriction. Target about 25 %.
- **discovery**: nearest the mood vector with the novelty bonus, dormant tracks only. Target about 35 %.

`buildPlaylistFromPools` ranks by `distance − pool_bias − novelty × 0.30 − favourites` (banned tracks vetoed), deduplicates, and picks with `selectDiverseTracks`: an artist floor (65 % distinct artists, lower in the later relaxation steps), a per-artist cap from the artist spread, soft pool quotas, and small album, genre-root and acoustic-cluster penalties.

Relaxation:

1. The banned genres become a +0.18 penalty, and the discovery pool drops its dormant filter.
2. The mood vector is dropped from the favorites and discovery pools, which grow to 3× (55 / 45 % split).
3. Last resort: tracks by recency, no acoustic guidance.

### 3.4 Scored (behind `daylistEngine`)

`scoredDaylistIds()` uses `scoredMix()` around the mood's sound (its 8 numbers and the embedding imputed from them), loosely held to the LLM's target genres or the listener's styles of the last 7 days (cohesion 0.3), steered by how the time of day should feel on the moods from the sound (`track_moods`), with unheard tracks and favourites both favoured, banned genres vetoed, music only up to 10 minutes.

### 3.5 Caching

- 4-hour TTL, stale-while-revalidate via `getStaleOrFresh` + `fireBackgroundRefresh`.
- A stale daylist, or one made before the current time-of-day bucket, is refreshed in the background, but only for users who played something in the last 24 h.
- The first daylist is made only for users who played something in the last 7 days.

## 4. Persistence and routes

`persistSmart()` writes each result to `playlists` + `playlist_tracks` with a stable id: `smart_artist-radio_${userId}_${artistId}` and `smart_daylist_${userId}`. Routes, in `server/routes/apiV1.routes.ts`:

- `POST /api/v1/hub/artist-radio` and `GET /api/v1/hub/artist-radio/eligibility`. A press always builds a fresh radio.
- `GET /api/v1/hub/smart`: the smart Hub, daylist included.

## 5. File map

- `server/services/smartHub.service.ts`: artist radio, daylist, eligibility, caching, the daylist's LLM concept.
- `server/services/scoredMix.service.ts`: the scored mix (`scoredMix`, `imputeEffNetCentroid`, `versionKey`, `leadArtistKey`).
- `server/services/aiPlaylistScore.service.ts`: the score shared with AI playlists (`rankByScore`, `scoreBeta`, `conceptStyles`, `artistCap`).
- `server/services/candidatePool.service.ts`: the pool query, the pool daylist's orchestrator and helpers.
