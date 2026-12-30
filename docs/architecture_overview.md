# Architecture Overview

```mermaid
graph TD
    UI[React UI] --> Store[Zustand store]
    Store --> Audio[PlaybackManager / CastManager]
    Store --> V1[API v1 client]
    V1 --> API[Express server]
    Subsonic[OpenSubsonic apps] --> API
    API --> DB[(PostgreSQL + pgvector)]
    API --> FS[Music folders]
    API --> Scanner[Three-phase scanner]
    Scanner --> Walk[1. Walk + move detection]
    Scanner --> Metadata[2. Metadata]
    Scanner --> Analysis[3. Analysis]
    Analysis --> Python[Python extractor: ffmpeg + Essentia EffNet]
    API --> Genres[Genres and styles: fusion]
    API --> Rec[Recommendations: Infinity, AI playlists, radio, Hub]
    Rec --> LLM[LLM, optional]
    API --> Stream[HLS / direct streaming]
    API --> Sessions[Playback sessions, Connect, Listen together]
    Stream --> Audio
    Audio --> Cast[Chromecast receiver]
```

[AGENTS.md](../AGENTS.md) at the repo root is the detailed file-by-file map. This page is the short version.

## 1. Client

- **React + TypeScript**, Tailwind and the shared classes in `src/index.css` (see [DESIGN.md](../DESIGN.md)).
- **Zustand** holds playback and queue state, entity lists (artists, albums, genres) and listener settings. The full track list is never loaded at boot: views fetch tracks per entity and search runs on the server. See [Library Data Loading](library_data_loading.md).
- **PlaybackManager** owns the audio element, hls.js, the loudness gain chain and the prepared next track. **CastManager** takes over the controls while casting. Both are singletons in `src/utils/`.
- **SessionMirror / SessionFollower** keep devices in step through the server's playback session (section 7).

## 2. Server

- **Express** route modules in `server/routes/`, business logic in `server/services/`.
- **PostgreSQL + pgvector** stores tracks, entities, users and settings, playlists, listening history, playback sessions, audio features (HNSW indexes) and the genre and style tables.
- Music is read from folders on the host and streamed from disk.

## 3. Three-phase scanner

1. **Walk** collects audio file paths. Before removing tracks it no longer finds, `services/moveDetection.ts` pairs them with new files, so a moved or renamed file keeps its id, playlist entries, likes and history.
2. **Metadata** reads tags with `music-metadata`, writes tracks and artist/album records, and encodes embedded covers to AVIF. Tracks are visible after this phase.
3. **Analysis** runs in a pool of child processes (`server/workers/processPool.ts` → `analyzeTrack.ts`), each keeping a persistent Python extractor (`extractor.py`) alive, so the main server stays responsive.

Analysis is feature version 3: one ffmpeg call decodes three 15 s windows at 20, 50 and 80 % of the track. Discogs-EffNet runs once over them, and small classifiers on its embeddings produce:

- the 8D acoustic vector and the 1280D embedding, in `track_features`;
- 400 Discogs style scores, in `track_style_scores`;
- five moods and 56 mood/theme tags, in `track_moods`.

Details: [Audio Management](audio_management.md).

## 4. Genres and styles

`server/services/genreTaxonomy/` maps file and artist tags to the 400-style Discogs taxonomy (`tag_map`), then fuses tags, the sound (style scores) and admin corrections into `track_styles`, album and artist profiles, and style centroids. The `track_genres` / `tracks.genre_id` that Subsonic apps, the API and filters show are derived from that. Last.fm and MusicBrainz tags help but are not required. Design and history: [Norsona genre and style redesign](Norsona%20genre%20and%20style%20redesign.md).

## 5. Recommendations

- **Infinity** (`recommendation.service.ts`): nearest tracks by sound (8D acoustic + EffNet), pulled closer by shared styles (`styleOverlap.service.ts`, weight from the Style match setting). There is no genre penalty; banned genres are a hard veto.
- **AI playlists** (Hub and custom prompts): the LLM writes a concept (target styles, sound, bans), and one score ranks a bounded candidate set: sound distance minus style match minus a novelty bonus (`aiPlaylistScore.service.ts`). A custom request the library can't carry is refused with a count of what it has (`aiPlaylistSupport.ts`).
- **Special lists**: themes the library has plenty of (a style, a style from one country, a style from one decade), built only from that theme's tracks (`specialLists.service.ts`).
- **Artist radio**: the same score around the artist's sound and styles (`scoredMix.service.ts`).
- **Daylist**: still built from three candidate pools by default; the scored version is behind the system setting `daylistEngine`. See [Artist Radio & Daylist](radios.md).
- **Hub system playlists** (favourites, rediscover, decades, styles by decade) are queries over play history, years and styles.

Settings and the Hub refresh cycle: [Engine Settings & Hub Lifecycle](engine_settings_and_lifecycle.md).

## 6. Streaming

- **HLS**: `hlsStream.service.ts` (fixed qualities) and `adaptiveHlsStream.service.ts` (Auto, one ffmpeg process for every rendition) cut 10 s segments on the fly: a remux when the codec fits, an AAC transcode otherwise. HLS never carries more than 48 kHz.
- **Direct**: at Source quality, a file the browser plays natively is streamed as it is, with the next file preloaded.
- **Cast**: the custom receiver (`public/receiver.html`) is pinned to AAC in HLS for reliability; Source and Auto map to a fixed AAC bitrate there.

Details: [Audio Management](audio_management.md).

## 7. Playback sessions, Connect, Listen together

With "Sync playback across devices" on, the server holds each user's playback session: the queue, the position and which device plays. Other devices follow it live over `/api/v1/events`, take it over when idle, or send it remote commands. The Connect menu lists the user's devices and Cast. Listen together lets other users join a session from their own phones and control it at a level the owner sets; their phones play nothing. See [Playback Sessions](playback_sessions.md), [Listen together](listen-together.md), [Cast receiver output](cast-receiver-output.md) and [Cast takeover](cast-takeover.md).

## 8. API surfaces

- **`/api/v1`**: the listener API used by the web app and other clients (library, search, playlists, Hub, Infinity, playback sessions, events). Its contract is [openapi/norsona-v1.json](openapi/norsona-v1.json).
- **`/rest`**: OpenSubsonic, for Subsonic apps.
- **`/api/...`**: admin and settings routes (library scans, settings, media streaming, providers). Listener features no longer live here; see [Legacy listener routes](legacy-listener-routes.md).

All three: [Norsona APIs](API.md).

## 9. Runtime

Servers run the container image beside a PostgreSQL/pgvector container, from the Compose bundle attached to each release; the image carries Node.js, FFmpeg and the Python analysis environment. A source checkout is for development. See the [README](../README.md), [Production Guide](production_guide.md), [Server platform](server-platform.md) and [Logging](logging.md).
