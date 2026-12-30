# Audio Management

## Playback Engine
- **HTML5 Audio + hls.js**: Uses an `HTMLAudioElement` (plus a prepared one for the next track) wrapped by a `PlaybackManager` singleton. Audio is delivered via HLS (HTTP Live Streaming) using `hls.js` on desktop browsers and native HLS on iOS Safari. At Source quality, formats the browser plays natively skip HLS (see Quality Tiers).
- **Source Handling**: Audio is served via the `/api/stream/:trackId/playlist.m3u8?quality=<quality>` endpoint. Individual `.ts` transport stream segments are served from `/api/stream/:trackId/<segment>.ts`.
- **Seeking**: HLS segments are individually addressable — scrubbing/seeking loads only the relevant chunk without re-downloading the entire stream.
- **AudioContext**: Initialized on the very first user interaction (click/touch in `App.tsx`) to comply with Safari's autoplay policy. The `PlaybackManager.ensureAudioContext()` method creates the context in a suspended state and connects the `MediaElementAudioSourceNode`.

## HLS Streaming Architecture

### Overview
Audio files are sliced into 10-second HLS chunks on-the-fly by FFmpeg on the backend. The frontend consumes these via `hls.js` (or native HLS on iOS Safari). The Service Worker caches individual `.ts` chunks for offline playback.

### Backend: On-the-Fly HLS Generation

**Services**: `server/services/hlsStream.service.ts` (fixed presets) and `server/services/adaptiveHlsStream.service.ts` (Auto)
**Route**: `server/routes/media.routes.ts`

```
Client Request → /api/stream/:trackId/playlist.m3u8?quality=128k
                    ↓
          Track lookup from PostgreSQL (path, bitrate)
                    ↓
          Security check (isPathAllowed)
                    ↓
          getOrCreateHlsSession()
                    ↓
          FFmpeg spawns → writes to os.tmpdir()/nl-hls-streams/<trackId>-<quality>/
                    ↓
          Serves playlist.m3u8 once first segment is ready
```

For `quality=auto`, the master playlist is source-aware and contains an AAC ladder selected from 64/128/160/320 kbps. Known lossy sources are capped at their stored source bitrate. Lossless sources and sources without reliable bitrate metadata may use the full 320 kbps ceiling. Browser Data Saver requests `maxBitrate=64k`, producing a one-rendition Auto master.

Adaptive media packaging decodes the input once. One FFmpeg process uses `asplit` plus `var_stream_map` to encode every rendition and write aligned 10-second MPEG-TS playlists under one session directory:

```text
os.tmpdir()/nl-adaptive-hls-streams/<session-hash>/
  64k/playlist.m3u8 + segmentNNN.ts
  128k/playlist.m3u8 + segmentNNN.ts
  160k/playlist.m3u8 + segmentNNN.ts
  320k/playlist.m3u8 + segmentNNN.ts
```

The service does not mark the package ready until every rendition playlist has at least two segments (or a complete one-segment short track). Sessions deduplicate by exact track, ladder, and codec. A failed zero-segment process is discarded so the next request can create a fresh session.

### The Source Rule (Remux vs Transcode)

The backend evaluates the requested quality against the source file's bitrate (stored in the `tracks.bitrate` column during library scan):

| Condition | Action | FFmpeg Flag |
|-----------|--------|-------------|
| Browser `source`, natively playable codec | Stream original bytes with Range support | HLS bypassed |
| HLS `source`, TS-compatible codec matches target | **Remux**, change container only | `-c:a copy` |
| Fixed preset at/above source bitrate, codec matches target | **Remux**, no upsampling | `-c:a copy` |
| Incompatible codec/container or lower fixed preset | **Transcode** to AAC | `-c:a aac -b:a <quality>` |

Remuxing uses negligible CPU and preserves original quality. `source` never becomes a literal FFmpeg bitrate; incompatible HLS sources use a real bounded transcode bitrate instead.

### Quality Tiers

| Setting | Bitrate | Description |
|---------|---------|-------------|
| `auto` | Adaptive 64–320 kbps AAC | Browser hls.js/native HLS selects from a source-aware ladder |
| `64k` | 64 kbps | Low quality, saves bandwidth |
| `128k` | 128 kbps | Normal — good balance |
| `160k` | 160 kbps | High quality |
| `320k` | 320 kbps | Very High — near-lossless |
| `source` | Original | The original file, untouched, when the browser plays its format natively; otherwise HLS remux (or AAC transcode for incompatible codecs) |

Quality is persisted in the Zustand store (`streamingQuality`) and applied when building track URLs.

At `source`, a format the browser plays natively (`canBrowserPlayNative`) streams the original bytes with Range requests, not HLS (`playsDirect` in `PreloadManager.ts`, `PlaybackManager.playUrl`); the next such file is preloaded instead of an HLS session being prewarmed. Casting always uses HLS.

HLS never carries more than 48 kHz (`MAX_HLS_SAMPLE_RATE` in `sourceAudio.service.ts`): a source above it is always transcoded, 88.2/176.4 kHz to 44.1 kHz and 96/192 kHz to 48 kHz. Some Cast speakers stutter on 96 kHz AAC.

`auto` is preserved in hydrated library, playlist, continuity, prepared-track, and runtime playback URLs. Chromecast has a separate resolver: both `auto` and `source` become fixed 128 kbps AAC for the current custom receiver path.

### Session Lifecycle

- Fixed sessions are keyed by `trackId::quality::codec`
- Adaptive sessions are keyed by `trackId::ladder::codec`
- Reused if an identical session exists (no duplicate FFmpeg processes)
- Auto-reaped after 30 minutes of inactivity
- All sessions cleaned up on server shutdown (SIGINT/SIGTERM)
- Output directory: `os.tmpdir()/nl-hls-streams/`
- Adaptive output directory: `os.tmpdir()/nl-adaptive-hls-streams/`

### FFmpeg Command

```bash
ffmpeg -i <input> -vn -map 0:a:0 \
  [-c:a copy | -c:a aac -b:a 128k] \
  -hls_time 10 -hls_list_size 0 \
  -hls_segment_filename <dir>/segment%03d.ts \
  -hls_flags independent_segments \
  -f hls <dir>/playlist.m3u8
```

Adaptive Auto uses one input and one process:

```bash
ffmpeg -i <input> -vn \
  -filter_complex '[0:a:0]asplit=4[a0][a1][a2][a3]' \
  -map '[a0]' -c:a:0 aac -b:a:0 64k -profile:a:0 aac_low \
  -map '[a1]' -c:a:1 aac -b:a:1 128k -profile:a:1 aac_low \
  -map '[a2]' -c:a:2 aac -b:a:2 160k -profile:a:2 aac_low \
  -map '[a3]' -c:a:3 aac -b:a:3 320k -profile:a:3 aac_low \
  -hls_time 10 -hls_list_size 0 -hls_playlist_type event \
  -hls_segment_filename '%v/segment%03d.ts' \
  -var_stream_map 'a:0,name:64k a:1,name:128k a:2,name:160k a:3,name:320k' \
  -f hls '%v/playlist.m3u8'
```

### Frontend: hls.js Integration

**File**: `src/utils/PlaybackManager.ts`

- `playUrl()` detects `.m3u8` URLs and routes to `playHls()`
- `playHls()` creates an `Hls` instance with `maxBufferLength: 60` (buffers 60s ahead)
- Auto seeds hls.js's ABR estimator from Network Information `downlink` when available; otherwise hls.js keeps Norsona's explicit 500 kbps cold-start estimate.
- hls.js remains in normal automatic level selection. `MANIFEST_PARSED` and `LEVEL_SWITCHED` update active bitrate, estimated bandwidth, rendition count, and switch count in in-memory playback telemetry. Fragment samples do not write to Zustand.
- A live Data Saver change caps `autoLevelCapping` at the 64 kbps level immediately. Native Safari HLS has no level-selection API, so it receives the capped master on the next load and reports `Auto` without an observable active rendition.
- Waits for `MANIFEST_PARSED` event before calling `safePlay()`
- iOS Safari fallback: uses native `<audio>` element with HLS src directly
- `safePlay()` handles `NotAllowedError` (autoplay blocked) gracefully
- If adaptive packaging or playback exhausts recovery, Norsona retries once at fixed 64 kbps with Data Saver or fixed 128 kbps otherwise, recording `fixed-quality-after-adaptive-failure`.

### Prewarm and prepared-track behavior

`POST /api/stream/:trackId/prewarm?quality=auto` prepares all renditions in one FFmpeg process. Conservative policy prepares the immediate next track. Aggressive policy may prewarm the next two server packages while retaining one local prepared `HTMLAudioElement` for promotion. Each Auto track still consumes one FFmpeg process, not one process per rendition. Offline, Data Saver, and 2G safeguards remain in the frontend prewarm manager; Data Saver playback itself still requests the 64 kbps Auto master.

### Packaging benchmark (2026-07-14)

Measured with reproducible 60-second 44.1 kHz pink-noise fixtures, one FLAC and one 160 kbps MP3, on the development host. Readiness is Norsona's two-segment threshold. Peak RSS and CPU/storage are full-process measurements, so they describe packaging cost rather than steady playback memory.

| Input / package | Renditions | Ready | Wall | User CPU | Peak RSS | Temp storage |
|---|---:|---:|---:|---:|---:|---:|
| FLAC, fixed 128 kbps | 1 | 268 ms | 0.32 s | 0.34 s | 70,612 KB | 1,040 KB |
| FLAC, Auto 64/128/160/320 | 4 | 503 ms | 1.30 s | 2.22 s | 72,384 KB | 4,468 KB |
| MP3 160 kbps, fixed 128 kbps | 1 | 271 ms | 0.33 s | 0.36 s | 69,532 KB | 1,040 KB |
| MP3 160 kbps, Auto 64/128/160 | 3 | 203 ms | 0.37 s | 0.95 s | 70,896 KB | 2,856 KB |

All generated rendition playlists had identical segment names and duration boundaries. Process inspection and FFmpeg arguments confirmed one FFmpeg process per Auto track. Adaptive and fixed temp sessions retain the same 30-minute inactivity cleanup contract.

### Client-Side Caching (Service Worker)

Configured via Workbox in `vite.config.ts`:

| Pattern | Strategy | Cache Name | TTL |
|---------|----------|------------|-----|
| `*.ts` segments | CacheFirst | `nl-audio-chunks-v1` | 7 days, 2000 entries |
| `*.m3u8` playlists | NetworkFirst | `nl-audio-playlists-v1` | 1 day, 200 entries |
| `/api/art` | CacheFirst | `media-cache` | 30 days, 500 entries |

Segments are immutable (cache-forever safe). Playlists use NetworkFirst so they're always fresh, with cache fallback for offline.

Adaptive Auto requests have an additional failure-only cache fallback. hls.js may choose a different rendition when a cached track is replayed offline, even though only the rendition used during the original playback exists in Cache Storage. Workbox still prefers an exact URL while online, but if that request fails it may reuse a cached playlist or time-aligned segment with the same track/path and different adaptive query parameters. This preserves live ABR behavior, makes already-cached Auto playback rendition-agnostic offline, and leaves fixed-quality and Source cache matching unchanged. Existing `nl-audio-*` cache names are retained so entries created before this behavior remain usable.

### Album Artwork

Covers are **pre-encoded to AVIF during library scans** rather than extracted and resized on every request. See "Album Artwork Pipeline" below. Because the cached art URL is keyed by the cover's content hash (`/api/art?hash=<hash>&size=<256|640|1024>`), every track on an album shares one URL — so the service worker stores **one** entry and the browser decodes **one** bitmap per album, not one per track. The hashed responses are served `immutable`, so a cache hit never revalidates.

## Audio Analysis Pipeline

### Overview
The application extracts acoustic features from audio files to power the recommendation engine (Infinity Mode, Hub playlists). This is implemented as a **three-phase process**:

1. **Metadata Phase** (Library Scan): ID3/Vorbis/ASF tags extracted and stored in PostgreSQL. The embedded cover is also encoded to AVIF here (see "Album Artwork Pipeline").
2. **Analysis Phase** (Worker Threads): ffmpeg + Python + TensorFlow extract, per track (feature version 3):
   - **8D Acoustic Vector** (Rhythm, style, and instrumentation)
   - **1280D Discogs-EffNet Embedding** (Neural timbre and production fingerprint)
   - **400 Discogs style scores** (`genre_discogs400`, for the genre & style redesign)
   - **Moods from the sound**: five moods and 56 MTG-Jamendo mood/theme tags
3. **Feature Storage**: Vectors are stored in `track_features` (pgvector HNSW indexes); style scores in `track_style_scores`, written in the same transaction and versioned separately (`genre_version`); moods in `track_moods` in the same transaction (`method = 'analysis'`). Tracks analysed before moods existed are scored from their stored embedding by `moodScores.service.ts` (`method = 'embedding'`), without re-analysis.

### Technical Implementation

#### ffmpeg Decoding
```
ffmpeg -ss <20%> -t 15 -i <input> -ss <50%> -t 15 -i <input> -ss <80%> -t 15 -i <input> \
       -filter_complex "<each window: asplit → 44.1 kHz and 16 kHz, pad to 15 s> concat" -f f32le pipe:1
```
- **Three windows**: 15 s each at 20 %, 50 % and 80 % of the track (start clamped so the window ends inside the file). Their mean replaced the old single window at 35 % after a blind listening A/B (13–7, 2026-11-06; see `docs/Aurora genre and style redesign.md`). Tracks of 15 s or less are analysed whole, unpadded.
- **One ffmpeg process**: All windows are decoded by one call, at both 44.1 kHz (DSP) and 16 kHz (models), into one raw f32le stream that splits back by sample count. ffmpeg's resampler replaces an in-process Essentia resample (~150 ms/track). Single short windows are decoded at 44.1 kHz and resampled in process.
- **No ffprobe per track**: The server passes the duration it stored at scan time (`durationSeconds` in the worker job); the extractor probes only when it is missing.

#### Python ML Engine
The analysis has transitioned from WASM-based processing to a dedicated **Python 3** engine using the **Essentia Python library** and **TensorFlow** models.

**Models: one network, small classifiers**

Discogs-EffNet runs once per track over the three concatenated windows. Its graph always processes fixed batches of 64 patches, so one call over all windows costs the same as one window (≈430 ms on 2 threads). Small classifiers then run on its per-patch embeddings (≈12 ms together):

| Model | Output |
| --- | --- |
| `genre_discogs400-discogs-effnet-1` | 400 Discogs style scores (identical to EffNet's own `PartitionedCall:0`) |
| `danceability-discogs-effnet-1` | P(danceable) |
| `mood_acoustic-discogs-effnet-1` | P(acoustic) |
| `voice_instrumental-discogs-effnet-1` | P(instrumental) |
| `mood_happy`, `mood_sad`, `mood_relaxed`, `mood_aggressive`, `mood_party` (`-discogs-effnet-1`) | P(happy), P(sad), P(relaxed), P(aggressive), P(party), stored in `track_moods` |
| `mtg_jamendo_moodtheme-discogs-effnet-1` | 56 mood/theme tags (broad and noisy, used as hints), stored in `track_moods.themes` |

The mood models are optional: analysis runs without them. The mood names and the 56 theme classes are listed in `shared/audioMoods.ts`. The 12 ms above was measured before the mood heads were added.

MusiCNN was removed in feature version 3: these classifiers replaced its three MSD tags at about 1 % of the CPU cost (480 ms → 6 ms) and use the full 0–1 range (MusiCNN's acoustic and instrumental tags stayed below ~0.2).

All inference sits behind `EssentiaCpuBackend` in `extractor.py` (`infer(clips_16k)` / `infer_many(tracks)`): 16 kHz clips in, per-patch embeddings, style scores and descriptor probabilities out. Decoding and DSP stay outside it, so a future CUDA/ROCm backend replaces only that class, and `infer_many` lets it batch across tracks.

**8D Acoustic Vector**:
1. **Energy** — Duration-independent RMS level over all windows, mapped linearly from -60 dBFS (0) to 0 dBFS (1).
2. **Brightness** (Spectral Centroid) — Mean over the windows (high-frequency content proxy).
3. **Percussiveness** (Dynamic Complexity) — Mean over the windows.
4. **Pitch Salience** — Reserved dimension, currently the constant 0.5.
5. **Instrumentalness** — `voice_instrumental` classifier, P(instrumental).
6. **Acousticness** — `mood_acoustic` classifier, P(acoustic).
7. **Danceability** — `danceability` classifier, P(danceable).
8. **Tempo** — BPM from the middle window only (a beat tracker across window joins sees false onsets), divided by 200 and clamped to [0, 1]. Clips shorter than three seconds report unknown BPM as 0.

Per-track cost with three windows is ≈1 s end to end on one worker, about the same as the old single window; most of the rest is decoding from network storage.

Short clips are repeated to a three-second minimum for model inference only; DSP uses the original audio. Empty, non-finite, wrong-dimension, and zero-norm model outputs are rejected. The worker protocol uses strict JSON, and the Node boundary validates vectors again before storage.

**Discogs-EffNet (1280D Neural Embedding)**:
The primary system for timbre and production similarity. It uses a **EfficientNet-based model** (Discogs-EffNet) to generate a high-fidelity **1280-dimensional** embedding.
- **Neural Timbre**: Captures the "texture" of the audio (e.g., tube saturation, reverb style, specific synthesizer characteristics).
- **L2 Normalization**: Embeddings are L2-normalized at extraction time to allow for **Cosine Similarity** search in PostgreSQL.

#### Worker Thread Architecture
```
Main Thread (Express Server)
  ├── Worker 1 → spawn("node --import tsx analyzeTrack.ts")
  │     └── persistent child_process → extractor.py (Python ML)
  ├── Worker 2 → spawn("node --import tsx analyzeTrack.ts")
  │     └── persistent child_process → extractor.py (Python ML)
  ...
```
- **Process Isolation**: Node.js manages a pool of `analyzeTrack.ts` workers. Each worker keeps one Python `extractor.py` process alive and sends multiple track jobs over stdin/stdout so the TensorFlow models load once per worker.
- **Resource Management**: `NORSONA_ANALYSIS_THREADS` sets native threads per library (1–64, default 2), before NumPy/TensorFlow initialization.
- **Concurrency Control**: Worker counts are Background=1, Balanced=4, Performance=8, Intensive=16, Maximum=available CPUs. These selections are authoritative and independent of native thread counts or estimated memory usage. A batch with fewer tracks uses fewer workers. Setting changes resize an active pool.
- **Protocol**: Newline-delimited JSON over stdin/stdout
- **Process Lifetime**: Persistent child processes per worker, handling multiple tracks. On POSIX, each pool worker owns a separate process group. Timeouts, crashes, shrink, and shutdown kill that group (including Python/ffmpeg); pending jobs settle and timers clear. Windows uses `taskkill /t /f`. Unexpected failures respawn with a short backoff. Final stdout drains before exit settlement.

#### Filename Support
Paths are sent as base64 to the Node worker, decoded as UTF-8, and passed as subprocess arguments to Python/ffmpeg without a shell. Native regression tests cover Danish characters, em dashes, and apostrophes. Raw non-UTF-8 filesystem byte names are not covered by this path.

### Database Schema
```sql
CREATE TABLE track_features (
  track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE PRIMARY KEY,
  bpm NUMERIC,
  acoustic_vector_8d VECTOR(8),  -- 8D acoustic semantic
  embedding_vector VECTOR(1280), -- 1280D Discogs-EffNet Timbre
  is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
  feature_version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX track_features_idx ON track_features USING hnsw (acoustic_vector_8d vector_cosine_ops);
CREATE INDEX track_features_effnet_idx ON track_features USING hnsw (embedding_vector vector_cosine_ops);
```

### Feature versions and reanalysis
The current version is 3 (`AUDIO_FEATURE_VERSION` in `server/services/audioFeatureVersion.ts`, kept in sync with `FEATURE_VERSION` in `extractor.py`): three windows instead of one, the EffNet classifiers instead of MusiCNN, and the style scores. Version 2 corrected the dance tag and energy mapping; version 1 is the original. The next regular scan/analysis selects missing or outdated rows (`feature_version` below the current one) and rewrites them; no scan is started by an upgrade itself. Failed extraction retains the existing explicit simulated-fallback behavior and is stamped with the attempted version, so it does not retry forever. Use **Re-analyze Fallbacks** to retry those failures. Loudness columns are preserved when feature vectors are replaced.

Settings → Library reports current analysis coverage using the scanner's own eligibility rule and separates tracks awaiting analysis from those needing analysis updates. A rescan that discovers a few new files can also process an older library-wide analysis backlog. Coverage reaches 100% only when no missing or outdated analysis remains; simulated fallback results are still tracked separately for explicit retries.

The extractor uses fixed per-feature mappings and L2-normalized embeddings. It does not use library-wide z-score statistics; the unused batch statistics query and worker payload have been removed.

Infinity reads acoustic and embedding seed vectors together and restricts similarity comparisons to the newest valid seed's feature version. This prevents mixing coordinates from different versions (for example version 1's saturated energy values with later RMS energy) while a library is being re-analysed. If that version has no eligible neighbors, the fallback can choose another unplayed track without comparing incompatible coordinates; queued/recent tracks and their duplicate editions remain excluded.

### Scanner verification

```bash
npx tsc --noEmit
npm test -- --runInBand
.venv/bin/python3 -B -m unittest discover -s server/workers -p 'test_*.py'
NORSONA_MODEL_TESTS=1 .venv/bin/python3 -B -m unittest discover -s server/workers -p 'test_*.py'
NORSONA_DB_TESTS=1 npm test -- --runInBand server/database/__tests__/readQueries.pg.test.ts
```

Native model tests require the installed Essentia/TensorFlow environment (Python 3.14, `essentia-tensorflow==2.1b6.dev1438`), ffmpeg/ffprobe, and the model files in `server/models` (downloaded at server start). Database tests create and remove a temporary database. Unit coverage includes crash/timeout/shutdown settlement, process-group targeting, EPIPE, resizing, buffered final results, invalid model outputs, energy duration invariance, the classifier mapping, one decode and one inference for three windows, and middle-window tempo.

### Processing diagnostics

Admins can enable independent **Library scanner**, **Audio analyzer**, and **Loudness computation** switches in **Settings → System → Logging**. Each change saves immediately to the server and applies to active jobs without restarting workers. Failed saves show an error and leave the switch unchanged. These settings are server-wide and survive restarts.

Scanner diagnostics cover auto-walk, scan phases, and metadata jobs. Analyzer diagnostics cover worker activity, per-track timings, and Python/TensorFlow output. Loudness diagnostics cover measurement duration, integrated LUFS, and true peak for both scan-time and lazy playback measurements. They default to off; `LOG_SCANNER`, `LOG_ANALYZER`, and `LOG_LOUDNESS` provide environment defaults until an explicit setting is saved.

Actual failures and actionable warnings remain visible with diagnostics off, including Python failure details. Worker diagnostics use stderr separately from the stdout result protocol. HLS and streaming FFmpeg retain their own independent switches; HLS session files are unaffected.

### Scanner measurements (2026-10-06)

An isolated synthetic benchmark used four persistent workers and twenty analyses of the same 15-second 44.1 kHz sine-wave WAV (five per worker), including model startup. This is a local resource comparison, not a full-library throughput guarantee.

| Metric | Before | Corrected extractor (2 native threads) |
|---|---:|---:|
| Batch wall time | 6.177 s | 6.325 s |
| Throughput | 3.238 tracks/s | 3.162 tracks/s |
| Mean decode + resample time | 151.0 ms | 111.0 ms |
| Peak RSS per Python worker | 928–967 MiB | 771–785 MiB |
| Threads per Python worker | 49 | 7 |

One native thread reduced memory further but materially reduced throughput, so two is the default. A separate 30-job run reached about 677 MiB resident memory; growth flattened between jobs 20 and 30 (676.2 to 676.7 MiB). The original 600 MB target is still unmet by the installed bs64 EffNet model. Allow roughly 1 GiB per worker when selecting concurrency; the server does not silently reduce the selected process count.

Native Linux verification also confirmed that a deliberately paused Python descendant is killed on pool timeout and that the real Node→Python pipeline completes repeated short Unicode-path jobs. Windows tree termination has not been runtime-verified.

### Timbre-Weighted EffNet Similarity
For electronic/synthetic playlists (target acousticness < 0.3), Discogs-EffNet embedding similarity is weighted more heavily in the SQL query to prioritize instrument texture and production character over rhythm alone.

### SQL-Level Acousticness Dealbreaker
An asymmetric penalty applied in SQL: if the playlist targets EDM (acousticness < 0.2) but a track is fully acoustic (> 0.5), it receives a +5.0 distance spike at the query level.

## Album Artwork Pipeline

Local covers are encoded once, at ingestion time, instead of being extracted and resized on every request. This removes a per-request audio-file parse and, more importantly, caps decoded-bitmap memory in the browser (a full-resolution cover can be 1000–3000px; a grid of them decoded at full size used to consume hundreds of MB and could OOM mobile tabs).

**Resolution and encoding (scan time).** During the Metadata Phase, the `scanTrack` worker validates every embedded picture with `sharp`. It prefers front-cover images, then square/high-resolution candidates. ASF/WMA recovery removes bytes before a recognized image header and reconstructs JPEG streams whose SOI/JFIF prefix was lost, accepting a repair only when `sharp` can decode it. If no embedded candidate is valid, Norsona checks the track directory in this order: `cover`, `folder`, `front`, `AlbumArt*_Large`, then `AlbumArt*_Small`/`AlbumArtSmall` (JPEG, PNG, WebP, or AVIF). Unrelated images are ignored.

The chosen local image is hashed (SHA-256, first 32 hex chars) and encoded to AVIF variants at **256 / 640 / 1024 px** via `sharp` (`quality 62`, `effort 4`). Files are written to `ART_CACHE_DIR` (default `./art-cache`), sharded by hash prefix: `art-cache/<ab>/<hash>_<size>.avif`. Encoding is keyed by content hash and skips any variant already on disk, so an album's tracks that share identical art produce **one** file set.

**Change detection and parser upgrades.** `tracks.file_mtime` is recorded per file. A scan reprocesses a file when it is new **or** its mtime changed (a re-tag), so replaced embedded covers are re-encoded; the displaced hash is removed if no other track still references it. `tracks.artwork_version` records which resolver processed the file. When recovery logic changes, only stale rows are queued for a one-time automatic metadata pass. The WMA recovery upgrade specifically leaves previously artless `ASF/audio` rows stale, while successful and non-WMA rows are seeded current. A completed attempt is stamped current even when no local art exists, preventing repeated work on genuinely artless files. Use **Settings → Library → Refresh Metadata** to force a complete folder re-read or pick up a newly-added folder image when the audio file mtime did not change.

**Serving.** `tracks.art_hash` stores the local result (`NULL` = not yet processed, `''` = no local art, otherwise the hash). `GET /api/art` serves:
- `?hash=<hash>&size=<256|640|1024>` → streams the pre-encoded AVIF directly, `Cache-Control: immutable`.
- `?pathB64=<path>` → serves cached local art, performs live normalized embedded/folder resolution when the row is stale or the cache was cleared, then consults the configured album-art provider and redirects through the allowlisted external-image proxy. If every source fails it returns `404`.

The client requests a hash URL when `art_hash` is known (see `buildTrackUrls`) and appends `&size=` per context via `AlbumArt` (grids 256, detail hero 640, now-playing up to 1024). Artless tracks retain the path-addressed URL, so the same provider result reaches album views, player controls, queues, Media Session, Cast, and OpenSubsonic `getCoverArt` instead of being implemented separately in each UI component. Local artwork always wins.

**Operational notes.** `ART_CACHE_DIR` is a derived cache — safe to delete; it rebuilds on the next scan or Refresh Metadata, so it does not need to be backed up. `sharp` is a runtime dependency (native module); `npm ci` installs the prebuilt binary on Linux automatically.

## Audio Processing
- **Web Audio API**: The audio element is wrapped with an `AudioContext` (initialized on first user interaction). Each audio element is routed `MediaElementAudioSourceNode` → `GainNode` → output, built once per element (`attachLoudnessChain` in `PlaybackManager.ts`).
- **Loudness normalization**: The `GainNode` applies the track's or album's gain toward the listener's target loudness (Settings → Playback → Streaming; `loudnessNormEnabled`, `loudnessTargetLufs`, `loudnessPreampDb`, `loudnessMode`). The gain comes from server-measured EBU R128 loudness and true peak (`GET /api/loudness`), with a −1 dBTP peak ceiling and a ±15 dB clamp (`src/utils/loudness.ts`).
- **Output device**: Where `AudioContext.setSinkId` is missing (Firefox, Safari), the graph exits through a `MediaStream` bridge element so the chosen output device still applies.
- **Next track**: A second, prepared audio element (with its own gain chain) loads the next queued track and is promoted at the end of the current one, which keeps the gap between tracks short.
- **Not built**: EQ, a visualizer and cross-fade.

## WMA Support
- **Transcoding**: WMA files are transcoded to AAC on-the-fly via the HLS pipeline (same as other formats when quality < source bitrate)
- **Legacy fallback**: Direct WMA → MP3 pipe streaming is preserved in the `/api/stream` legacy endpoint
- **Format Detection**: File extension-based MIME type mapping in `MIME_TYPES` record
- **Artwork recovery**: Malformed `WM/Picture` offsets, missing JPEG SOI/JFIF prefixes, multiple embedded pictures, and conventional Windows Media folder artwork are normalized through the shared album-art resolver
