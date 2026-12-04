import { Pool, type PoolClient } from 'pg';
import { MOOD_SCORE_VERSION, type AudioMood } from '../../shared/audioMoods';
import { GENIUS_PLACEHOLDER_IMAGE_PATTERN } from '../../shared/metadataProviders';
import { databaseHost } from './dbHost';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import { ARTWORK_EXTRACTION_VERSION } from '../services/artworkVersion';
import { AUDIO_FEATURE_VERSION, PENDING_AUDIO_FEATURES_SQL, STYLE_SCORE_COUNT, STYLE_SCORE_MODEL, STYLE_SCORE_VERSION } from '../services/audioFeatureVersion';
import { replaceTrackTags } from '../services/genreTaxonomy/trackTags';
import type { LibraryDirectoryStats } from '../../shared/libraryStats';
import { normalizeGenreIdentity } from '../utils/genreIdentity';
import { artistImageSql } from '../utils/artistImage';
import { resolveTrackArtists } from '../utils/trackArtists';
// Canonical artist-credit splitter, shared with the client (see
// shared/artistCredit.ts). Re-exported so existing `import('../database')`
// consumers (e.g. library.routes) keep resolving `splitArtistNames` here.
import { joinedCreditSplits, splitArtistNames, splitJoinedCredit, splitPeopleCredit, uniqueArtistNames } from '../../shared/artistCredit';
import { normalizeArtistIdentityKey } from '../../shared/artistIdentity';
import { accountProtection, type AccountProtection } from '../../shared/accountProtection';
export { splitArtistNames };
export { getArtistVideoUploads, saveArtistVideoCatalog, noteArtistVideoFailure } from './musicVideos';
export { getArtistReviewEntries, getArtistReviewPreview, decideArtistReview, getRecentArtistReviewDecisions, undoArtistReviewDecision } from './artistReviews';
export type { VideoUpload, VideoAssociation } from './musicVideos';
export { getArtistHeroImageSource, storeArtistHeroImages, getAlbumArtworkImageSource, storeAlbumArtworkImages } from './providerImages';
export { getSoundMapState, getSoundMapPoints, getSoundMapLabels, getSoundMapPositions, getEmbeddingSample, replaceSoundMap, getLibraryAxisValues, getGenreAverageRanks } from './soundMap';
export type { SoundMapState, SoundMapLabel, LibraryAxis, GenreAverageRanks } from './soundMap';
export type { StoredProviderImage, ArtistHeroImageSource, AlbumArtworkImageSource } from './providerImages';

let pool: Pool | null = null;
let initPromise: Promise<Pool> | null = null;

export async function initDB(): Promise<Pool> {
  if (pool) return pool;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    let client;
    try {
      const instance = new Pool({
        user: process.env.DB_USER || 'musicuser',
        password: process.env.DB_PASSWORD || 'musicpass',
        host: databaseHost(),
        port: parseInt(process.env.DB_PORT || '5432', 10),
        database: process.env.DB_NAME || 'musicdb',
        max: 20,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
        statement_timeout: 30000,
        keepAlive: true,
      });

      instance.on('connect', () => {
        console.log('[DB] New client connected to database pool');
      });

      instance.on('error', (err) => {
        console.error('[DB] Unexpected error on idle client:', err);
      });

      instance.on('remove', (client) => {
        if (client && (client as any)._leakTimeout) {
          clearTimeout((client as any)._leakTimeout);
          delete (client as any)._leakTimeout;
        }
        console.log('[DB] Client removed from database pool');
      });

      instance.on('release', (err, client) => {
        if (client && (client as any)._leakTimeout) {
          clearTimeout((client as any)._leakTimeout);
          delete (client as any)._leakTimeout;
        }
      });

      // Slow-query observability: time every pool.query() and warn when it
      // exceeds DB_SLOW_QUERY_MS (default 500ms). We wrap the NATIVE pool.query
      // (rather than reimplementing it with connect()+release()) so pg keeps
      // full control of connection lifecycle — critically, discarding broken
      // connections on error. A hand-rolled version that called release()
      // without the error returned dead connections to the pool after a DB
      // blip, poisoning it and turning a recoverable reconnect into a cascade.
      // Callback-style calls are passed through untouched.
      const slowQueryMs = parseInt(process.env.DB_SLOW_QUERY_MS || '500', 10);
      const originalQuery = instance.query.bind(instance);
      (instance as any).query = (...args: any[]) => {
        if (typeof args[args.length - 1] === 'function') {
          return (originalQuery as any)(...args);
        }
        const start = process.hrtime.bigint();
        const result = (originalQuery as any)(...args);
        if (result && typeof result.then === 'function') {
          result.then(
            () => {
              const ms = Number(process.hrtime.bigint() - start) / 1e6;
              if (ms >= slowQueryMs) {
                const text = String((typeof args[0] === 'string' ? args[0] : args[0]?.text) ?? '')
                  .replace(/\s+/g, ' ').trim().slice(0, 200);
                console.warn(`[DB] slow query ${ms.toFixed(0)}ms: ${text}`);
              }
            },
            () => { /* query errors surface to the caller; pg handles the client */ },
          );
        }
        return result;
      };

      // Connection-leak detection. The stack MUST be captured here, at the real
      // connect() call site — the pool's 'acquire' event fires a tick later, so
      // a stack taken there only shows pg-pool internals and can't name the
      // caller. We wrap connect() (mirroring the query wrapper above): capture
      // the caller stack synchronously, then arm a timer on the resolved client
      // that warns if it isn't released within DB_LEAK_TIMEOUT_MS. The timer is
      // cleared by the 'release'/'remove' handlers above. pool.query() checkouts
      // don't go through here, but they're auto-released by pg and bounded by
      // statement_timeout (30s), so they can never trip this threshold.
      const leakMs = parseInt(process.env.DB_LEAK_TIMEOUT_MS || '120000', 10);
      const originalConnect = instance.connect.bind(instance);
      (instance as any).connect = (...args: any[]) => {
        if (typeof args[0] === 'function') {
          return (originalConnect as any)(...args); // callback form: pass through
        }
        const stack = new Error().stack;
        return (originalConnect as any)().then((connected: any) => {
          if (connected) {
            connected._leakTimeout = setTimeout(() => {
              console.warn(`[DB] CONNECTION LEAK DETECTED: client held for > ${Math.round(leakMs / 1000)}s.`);
              console.warn('[DB] Acquired at:', stack);
              console.warn('[DB] Pool stats:', {
                total: instance.totalCount,
                idle: instance.idleCount,
                waiting: instance.waitingCount,
              });
            }, leakMs);
          }
          return connected;
        });
      };

      // Test connection and initialize schema
      client = await instance.connect();

      await client.query(`
        CREATE EXTENSION IF NOT EXISTS vector;
        CREATE EXTENSION IF NOT EXISTS pg_trgm;

        CREATE TABLE IF NOT EXISTS tracks (
          id TEXT PRIMARY KEY,
          title TEXT,
          artist TEXT,
          album_artist TEXT,
          artists TEXT,
          album TEXT,
          genre TEXT,
          duration REAL,
          track_number INTEGER,
          year INTEGER,
          release_type TEXT,
          is_compilation BOOLEAN,
          path TEXT UNIQUE,
          play_count INTEGER DEFAULT 0,
          last_played_at TIMESTAMPTZ,
          rating INTEGER DEFAULT 0,
          bitrate INTEGER,
          format TEXT
        );

        DO $$ 
        BEGIN 
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS play_count INTEGER DEFAULT 0;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS last_played_at TIMESTAMPTZ;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS rating INTEGER DEFAULT 0;
        EXCEPTION 
          WHEN OTHERS THEN null; 
        END $$;

        DO $$ 
        BEGIN 
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS bitrate INTEGER;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS format TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS genres TEXT;
        EXCEPTION 
          WHEN OTHERS THEN null; 
        END $$;

        DO $$ 
        BEGIN 
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS isrc TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_recording_id TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_track_id TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_album_id TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_artist_id TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_album_artist_id TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_release_group_id TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS mb_work_id TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS genius_song_id TEXT;
        EXCEPTION
          WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS tracks_genius_song_id_idx ON tracks(genius_song_id);
        CREATE INDEX IF NOT EXISTS tracks_mb_recording_id_idx ON tracks(mb_recording_id);

        DO $$
        BEGIN
          -- art_hash: NULL = needs processing; '' = processed, no local art;
          -- otherwise the content hash of the encoded cover (see services/artCache.ts).
          -- file_mtime: epoch ms of the source file, for change detection on re-scan.
          -- file_size: bytes of the source file, surfaced as Subsonic Child.size.
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS art_hash TEXT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS artwork_version INTEGER;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS file_mtime BIGINT;
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS file_size BIGINT;
          -- Raw (base64-decoded) path bytes, materialized + indexed so directory
          -- prefix lookups (getPathsForDirectory / removeTracksByDirectory) do an
          -- index range scan instead of decoding every row at query time. Byte-
          -- identical to the decode(path,'base64') those queries computed inline.
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS decoded_path BYTEA;
        EXCEPTION
          WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS tracks_art_hash_idx ON tracks(art_hash);

        -- One-time targeted artwork backfill. Existing successful covers and
        -- non-ASF no-art rows are known-good under v1. ASF/audio rows previously
        -- recorded as artless stay stale so the fixed WM/Picture recovery runs
        -- on the next sync walk. addTrack stamps every completed attempt, so
        -- genuinely artless WMA files are not retried forever.
        UPDATE tracks
           SET artwork_version = ${ARTWORK_EXTRACTION_VERSION}
         WHERE artwork_version IS NULL
           AND NOT (
             COALESCE(format, '') ILIKE 'ASF/audio%'
             AND COALESCE(art_hash, '') = ''
           );

        -- Backfill decoded_path for pre-existing rows. Idempotent: matches 0 rows
        -- once populated (addTrack sets it on every insert). Safe on all rows —
        -- getPathsForDirectory already decode()s every path, so any non-base64 row
        -- would have broken that long ago.
        UPDATE tracks SET decoded_path = decode(path, 'base64') WHERE decoded_path IS NULL AND path IS NOT NULL;
        CREATE INDEX IF NOT EXISTS tracks_decoded_path_idx ON tracks(decoded_path);

        -- lossless: authoritative flag from music-metadata's format.lossless (set on
        -- scan). NULL = unknown/not-yet-rescanned. Drives cast-lossless eligibility
        -- fallbacks and the "Lossless" UI label (distinguishes ALAC from AAC in M4A).
        DO $$
        BEGIN
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS lossless BOOLEAN;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        -- Backfill unambiguous lossless containers by format string so existing
        -- FLAC/WAV/AIFF rows get the flag without a rescan. M4A stays NULL (ALAC vs
        -- AAC is indistinguishable from the container string) and converges on rescan.
        UPDATE tracks SET lossless = TRUE
          WHERE lossless IS NULL AND format IS NOT NULL
            AND (format ILIKE '%flac%' OR format ILIKE '%wave%' OR format ILIKE '%wav%'
              OR format ILIKE '%aiff%' OR format ILIKE '%aif%' OR format ILIKE '%monkey%'
              OR format ILIKE '%wavpack%' OR format ILIKE '%dsd%' OR format ILIKE '%dsf%'
              OR format ILIKE '%dff%');

        CREATE TABLE IF NOT EXISTS track_features (
          track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE PRIMARY KEY,
          bpm NUMERIC,
          acoustic_vector VECTOR(7)
        );

        -- Migration: Add 8D acoustic_vector column (VECTOR(8))
        DO $$
        BEGIN
          ALTER TABLE track_features ADD COLUMN IF NOT EXISTS acoustic_vector_8d VECTOR(8);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Create HNSW index for 8D vectors
        DO $$
        BEGIN
          CREATE INDEX IF NOT EXISTS track_features_vector_8d_idx 
          ON track_features USING hnsw (acoustic_vector_8d vector_l2_ops);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Migration: Add is_simulated flag for tracks analyzed without real ffmpeg audio
        DO $$
        BEGIN
          ALTER TABLE track_features ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN NOT NULL DEFAULT FALSE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Legacy vectors used the wrong dance tag and length-dependent energy.
        -- Preserve them until reanalysis; version 2 records attempts
        -- with the corrected extractor, including explicitly simulated failures.
        ALTER TABLE track_features ADD COLUMN IF NOT EXISTS feature_version INTEGER NOT NULL DEFAULT 1;

        -- genre_discogs400 style scores (400 sigmoid values in model order),
        -- written with feature_version 3 analysis. Own version column so a
        -- scoring change can be backfilled without touching the embeddings.
        -- PostgreSQL ignores declared array sizes, hence the CHECK.
        -- Moods from the sound (shared/audioMoods.ts): five yes/no mood
        -- probabilities and the 56 MTG-Jamendo mood/theme scores. 'analysis'
        -- rows come from per-patch scoring during analysis, 'embedding' rows
        -- from the stored embedding (the backfill; within 0.04 of analysis).
        CREATE TABLE IF NOT EXISTS track_moods (
          track_id     TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
          happy        REAL NOT NULL CHECK (happy BETWEEN 0 AND 1),
          sad          REAL NOT NULL CHECK (sad BETWEEN 0 AND 1),
          relaxed      REAL NOT NULL CHECK (relaxed BETWEEN 0 AND 1),
          aggressive   REAL NOT NULL CHECK (aggressive BETWEEN 0 AND 1),
          party        REAL NOT NULL CHECK (party BETWEEN 0 AND 1),
          themes       REAL[] CHECK (themes IS NULL OR (array_ndims(themes) = 1 AND cardinality(themes) = 56)),
          method       TEXT NOT NULL CHECK (method IN ('analysis', 'embedding')),
          mood_version INTEGER NOT NULL,
          scored_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS track_style_scores (
          track_id      TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
          scores        REAL[] NOT NULL
                        CHECK (array_ndims(scores) = 1 AND cardinality(scores) = 400),
          model         TEXT NOT NULL,
          windows       TEXT NOT NULL,
          genre_version INTEGER NOT NULL,
          analyzed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        -- Migration: Loudness normalization (EBU R128). loudness_measured_at is a
        -- sentinel: set on every attempt (success OR failure) so a track that can't
        -- be measured isn't retried forever. Success also fills lufs + true peak;
        -- failure leaves them NULL. "Needs measuring" == loudness_measured_at IS NULL.
        DO $$
        BEGIN
          ALTER TABLE track_features ADD COLUMN IF NOT EXISTS loudness_lufs REAL;
          ALTER TABLE track_features ADD COLUMN IF NOT EXISTS true_peak_dbfs REAL;
          ALTER TABLE track_features ADD COLUMN IF NOT EXISTS loudness_measured_at TIMESTAMPTZ;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Migration: Add 8D acoustic vector (named column for 10D expansion)
        DO $$
        BEGIN
          ALTER TABLE track_features ADD COLUMN IF NOT EXISTS acoustic_vector VECTOR(10);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Migration: Add/resize Discogs-EffNet embedding column to 1280D
        -- EffNet produces 1280D embeddings (bs64 refers to batch size, not dims)
        DO $$
        BEGIN
          -- If the column exists as VECTOR(128) (wrong size), drop and recreate it
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'track_features'
              AND column_name = 'embedding_vector'
          ) THEN
            DECLARE
              col_dims INTEGER;
            BEGIN
              SELECT atttypmod INTO col_dims
              FROM pg_attribute a
              JOIN pg_class c ON a.attrelid = c.oid
              WHERE c.relname = 'track_features' AND a.attname = 'embedding_vector';
              IF col_dims != 1280 THEN
                DROP INDEX IF EXISTS track_features_embedding_idx;
                ALTER TABLE track_features DROP COLUMN embedding_vector;
                ALTER TABLE track_features ADD COLUMN embedding_vector VECTOR(1280);
              END IF;
            END;
          ELSE
            ALTER TABLE track_features ADD COLUMN embedding_vector VECTOR(1280);
          END IF;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- HNSW index for 10D acoustic vectors (L2 distance)
        DO $$
        BEGIN
          CREATE INDEX IF NOT EXISTS track_features_acoustic_idx 
          ON track_features USING hnsw (acoustic_vector vector_l2_ops);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- HNSW index for 1280D EffNet embeddings (Cosine distance)
        DO $$
        BEGIN
          CREATE INDEX IF NOT EXISTS track_features_embedding_idx 
          ON track_features USING hnsw (embedding_vector vector_cosine_ops);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        CREATE TABLE IF NOT EXISTS directories (
          id TEXT PRIMARY KEY,
          path TEXT UNIQUE
        );

        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value TEXT
        );

        -- Ensure index exists for fast vector search
        CREATE INDEX IF NOT EXISTS track_features_vector_idx ON track_features USING hnsw (acoustic_vector vector_l2_ops);

        -- Add MFCC timbre vector column (nullable — backfilled by background migrator)
        DO $$
        BEGIN
          ALTER TABLE track_features ADD COLUMN IF NOT EXISTS mfcc_vector VECTOR(13);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- HNSW index for 13D timbre similarity search
        CREATE INDEX IF NOT EXISTS track_features_mfcc_idx ON track_features USING hnsw (mfcc_vector vector_l2_ops);

        CREATE TABLE IF NOT EXISTS playlists (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          is_llm_generated BOOLEAN NOT NULL DEFAULT FALSE
        );

        DO $$ 
        BEGIN 
          ALTER TABLE playlists ALTER COLUMN created_at TYPE TIMESTAMPTZ; 
        EXCEPTION 
          WHEN OTHERS THEN null; 
        END $$;

        DO $$
        BEGIN
          ALTER TABLE playlists ADD COLUMN IF NOT EXISTS generation_source TEXT;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        CREATE TABLE IF NOT EXISTS playlist_tracks (
          playlist_id TEXT REFERENCES playlists(id) ON DELETE CASCADE,
          track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
          sort_order INTEGER NOT NULL,
          added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (playlist_id, track_id)
        );
        CREATE INDEX IF NOT EXISTS playlist_tracks_track_id_idx ON playlist_tracks(track_id);

        DO $$
        BEGIN
          ALTER TABLE playlist_tracks ADD COLUMN IF NOT EXISTS added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
        EXCEPTION
          WHEN OTHERS THEN null;
        END $$;

        DROP TABLE IF EXISTS macro_matrix_cache CASCADE;

        CREATE TABLE IF NOT EXISTS genre (
          id INTEGER PRIMARY KEY,
          gid UUID NOT NULL,
          name TEXT NOT NULL,
          comment TEXT,
          edits_pending INTEGER,
          last_updated TIMESTAMP WITH TIME ZONE
        );

        CREATE TABLE IF NOT EXISTS genre_alias (
          id INTEGER PRIMARY KEY,
          genre INTEGER REFERENCES genre(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          locale TEXT,
          edits_pending INTEGER,
          last_updated TIMESTAMP WITH TIME ZONE,
          type INTEGER,
          sort_name TEXT,
          begin_date_year INTEGER,
          begin_date_month INTEGER,
          begin_date_day INTEGER,
          end_date_year INTEGER,
          end_date_month INTEGER,
          end_date_day INTEGER,
          primary_for_locale BOOLEAN,
          ended BOOLEAN
        );
        CREATE INDEX IF NOT EXISTS genre_alias_genre_idx ON genre_alias (genre);
        CREATE INDEX IF NOT EXISTS genre_alias_name_lower_idx ON genre_alias (LOWER(name));
        CREATE INDEX IF NOT EXISTS genre_alias_name_trgm_idx ON genre_alias USING gin (LOWER(name) gin_trgm_ops);

        CREATE TABLE IF NOT EXISTS l_genre_genre (
          id INTEGER PRIMARY KEY,
          link INTEGER NOT NULL,
          entity0 INTEGER NOT NULL REFERENCES genre(id) ON DELETE CASCADE,
          entity1 INTEGER NOT NULL REFERENCES genre(id) ON DELETE CASCADE,
          edits_pending INTEGER,
          last_updated TIMESTAMP WITH TIME ZONE,
          link_order INTEGER,
          entity0_credit TEXT,
          entity1_credit TEXT
        );

        -- MusicBrainz genre data, loaded from the shipped snapshot for tag mapping
        -- (mb_alias, mb_parent). The old genre_tree_paths view and the MBDB
        -- import were retired in phase 4 of the genre redesign.
        CREATE INDEX IF NOT EXISTS l_genre_genre_entity0_idx ON l_genre_genre (entity0);
        CREATE INDEX IF NOT EXISTS l_genre_genre_entity1_idx ON l_genre_genre (entity1);
        CREATE INDEX IF NOT EXISTS l_genre_genre_link_idx ON l_genre_genre (link);
        CREATE INDEX IF NOT EXISTS l_genre_genre_link_subgenre_idx ON l_genre_genre (entity0, entity1) WHERE link = 944810;

        -- Entity tables for UUID-based navigation
        CREATE EXTENSION IF NOT EXISTS "pgcrypto";

        CREATE TABLE IF NOT EXISTS artists (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name TEXT NOT NULL UNIQUE,
          created_at TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS albums (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          title TEXT NOT NULL,
          artist_name TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          UNIQUE(title, artist_name)
        );

        CREATE TABLE IF NOT EXISTS genres (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name TEXT NOT NULL UNIQUE,
          created_at TIMESTAMPTZ DEFAULT NOW()
        );

        DO $$
        BEGIN
          ALTER TABLE genres ADD COLUMN IF NOT EXISTS normalized_key TEXT;
          ALTER TABLE genres ADD COLUMN IF NOT EXISTS merged_into UUID REFERENCES genres(id) ON DELETE SET NULL;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS genres_normalized_key_idx ON genres(normalized_key);
        CREATE INDEX IF NOT EXISTS genres_merged_into_idx ON genres(merged_into);

        -- Add FK columns to tracks (nullable, backfilled by migration)
        DO $$
        BEGIN
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS artist_id UUID REFERENCES artists(id);
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS album_id UUID REFERENCES albums(id);
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS genre_id UUID REFERENCES genres(id);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Indexes for FK lookups
        CREATE INDEX IF NOT EXISTS tracks_artist_id_idx ON tracks(artist_id);
        CREATE INDEX IF NOT EXISTS tracks_album_id_idx ON tracks(album_id);
        CREATE INDEX IF NOT EXISTS tracks_genre_id_idx ON tracks(genre_id);

        -- Normalized primary + secondary genre membership. Raw Picard strings
        -- remain in tracks.genre/tracks.genres; this table is Aurora's resolved
        -- library view and can therefore be rebuilt when a grouping is restored.
        CREATE TABLE IF NOT EXISTS track_genres (
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          genre_id UUID NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
          position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (track_id, genre_id)
        );
        CREATE INDEX IF NOT EXISTS track_genres_genre_id_idx ON track_genres(genre_id, track_id);

        -- External metadata cache columns
        DO $$
        BEGIN
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS image_url TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS artwork_url TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS bio TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS mbid TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS normalized_key TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS last_updated BIGINT DEFAULT 0;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS image_url TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS mbid TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS last_updated BIGINT DEFAULT 0;
          ALTER TABLE genres ADD COLUMN IF NOT EXISTS image_url TEXT;
          ALTER TABLE genres ADD COLUMN IF NOT EXISTS description TEXT;
          ALTER TABLE genres ADD COLUMN IF NOT EXISTS last_updated BIGINT DEFAULT 0;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS artists_normalized_key_idx ON artists(normalized_key);
        CREATE INDEX IF NOT EXISTS artists_mbid_idx ON artists(mbid);

        -- Persistent merge redirect. Set by mergeArtistRows on the duplicate
        -- row; getOrCreateArtist follows it so refreshes can't recreate the
        -- merged-away credit string as a fresh row.
        DO $$
        BEGIN
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS merged_into UUID REFERENCES artists(id) ON DELETE SET NULL;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS artists_merged_into_idx ON artists(merged_into);

        -- Extended artist metadata cache (MusicBrainz fields + Last.fm stats)
        DO $$
        BEGIN
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS disambiguation TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS area TEXT;
          -- ISO 3166-1 alpha-2: MusicBrainz's artist country, or the area when it names a country.
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS country TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS artist_type TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS lifespan_begin TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS lifespan_end TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS links TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS genres TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS community_tags TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS listeners TEXT;
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS members TEXT;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- File-embedded URL tags per track
        DO $$
        BEGIN
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS raw_urls TEXT;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Disc number for multi-disc albums
        DO $$
        BEGIN
          ALTER TABLE tracks ADD COLUMN IF NOT EXISTS disc_number INTEGER;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Extended album metadata cache (Last.fm wiki + stats)
        DO $$
        BEGIN
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS description TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS tags TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS listeners TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS playcount TEXT;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Release-group / edition model. release_group_id is Aurora's own
        -- UUID so manual-merge works for albums without MusicBrainz tags.
        -- mb_release_group_id mirrors the MBID when present; the heuristic
        -- and MBID grouping both write the same release_group_id so the
        -- API can answer "what editions exist?" with a single lookup.
        DO $$
        BEGIN
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS release_group_id UUID;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS mb_release_group_id TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS edition_label TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS normalized_title TEXT;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS release_year INTEGER;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS manual_group_override BOOLEAN DEFAULT FALSE;
          ALTER TABLE albums ADD COLUMN IF NOT EXISTS is_compilation BOOLEAN DEFAULT FALSE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        -- Where the album was recorded (MusicBrainz "recorded at" places,
        -- [{name, area, tracks}]), looked up when its page is first opened;
        -- read_at says when, so it's asked again after a while.
        ALTER TABLE albums ADD COLUMN IF NOT EXISTS recording_places JSONB;
        ALTER TABLE albums ADD COLUMN IF NOT EXISTS recording_places_read_at TIMESTAMPTZ;
        -- Picture sets from the metadata providers for the About cards'
        -- carousels ([{url, provider, label}]): an artist's hero images and an
        -- album's artwork beyond its front cover, looked up when its page is
        -- first opened; read_at says when, so they're asked again after a while.
        ALTER TABLE artists ADD COLUMN IF NOT EXISTS hero_images JSONB;
        ALTER TABLE artists ADD COLUMN IF NOT EXISTS hero_images_read_at TIMESTAMPTZ;
        ALTER TABLE albums ADD COLUMN IF NOT EXISTS artwork_images JSONB;
        ALTER TABLE albums ADD COLUMN IF NOT EXISTS artwork_images_read_at TIMESTAMPTZ;
        -- The library's sound map (the Rays page's night sky): each analysed
        -- track's sound embedding projected onto its two principal components.
        -- Rebuilt whole in the background when the library has changed
        -- (soundMap.service.ts); a track without a row isn't on the map yet.
        CREATE TABLE IF NOT EXISTS sound_map (
          track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
          x REAL NOT NULL,
          y REAL NOT NULL,
          built_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS albums_release_group_id_idx ON albums(release_group_id);
        CREATE INDEX IF NOT EXISTS albums_mb_release_group_id_idx ON albums(mb_release_group_id);
        CREATE INDEX IF NOT EXISTS albums_normalized_title_idx ON albums(normalized_title);

        -- Pseudo-entity flag for "Various Artists" and similar. Derived
        -- at upsert time as: all of this artist's tracks live on albums
        -- whose is_compilation = TRUE. Replaces the deprecated name-list
        -- filter that previously hard-coded ('various artists','va',...).
        DO $$
        BEGIN
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS is_va_pseudo BOOLEAN DEFAULT FALSE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS artists_is_va_pseudo_idx ON artists(is_va_pseudo);

        -- Multi-valued artist credits per track. The existing tracks.artist_id
        -- + tracks.artists JSON keep their meaning ("the primary credit" and
        -- "all credited names as one display string"). This join table layers
        -- role-specific credits on top: composer, conductor, performer (with
        -- instrument), lyricist, producer, remixer, engineer, etc.
        --
        -- source = 'tag' for credits parsed from on-disk metadata (the only
        -- path in v1). A future MusicBrainz enrichment can append rows with
        -- source = 'musicbrainz' without colliding, and the rescan-delete
        -- below is scoped to source = 'tag' so MB rows survive rescans.
        --
        -- detail is the empty string by default (not NULL) so it can be part
        -- of the primary key without needing COALESCE() — Postgres requires
        -- PK columns to be NOT NULL.
        CREATE TABLE IF NOT EXISTS track_artist_credits (
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          artist_id UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          position INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'tag',
          detail TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (track_id, artist_id, role, detail)
        );
        CREATE INDEX IF NOT EXISTS track_artist_credits_artist_role_idx
          ON track_artist_credits(artist_id, role);
        CREATE INDEX IF NOT EXISTS track_artist_credits_track_idx
          ON track_artist_credits(track_id);
        -- Credit imports (services/creditsEnrichment.service.ts): one lookup
        -- per track and provider, with the key it used and what it found, so
        -- the automatic import never asks a free API the same thing twice.
        CREATE TABLE IF NOT EXISTS track_credit_lookups (
          track_id     TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          source       TEXT NOT NULL CHECK (source IN ('musicbrainz', 'genius')),
          lookup_key   TEXT NOT NULL,
          outcome      TEXT NOT NULL CHECK (outcome IN ('found', 'none', 'failed')),
          credits      INTEGER NOT NULL DEFAULT 0,
          looked_up_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (track_id, source)
        );
        -- Tracks imported by hand before the log existed count as looked up.
        INSERT INTO track_credit_lookups (track_id, source, lookup_key, outcome, credits)
        SELECT tac.track_id, tac.source,
               CASE tac.source WHEN 'musicbrainz' THEN t.mb_recording_id
                    ELSE lower(btrim(t.title)) || '|' || lower(btrim(COALESCE(t.artist, t.album_artist))) END,
               'found', COUNT(*)
        FROM track_artist_credits tac JOIN tracks t ON t.id = tac.track_id
        WHERE tac.source IN ('musicbrainz', 'genius')
          AND (tac.source <> 'musicbrainz' OR t.mb_recording_id IS NOT NULL)
          AND (tac.source <> 'genius' OR (t.title IS NOT NULL AND COALESCE(t.artist, t.album_artist) IS NOT NULL))
        GROUP BY tac.track_id, tac.source, t.mb_recording_id, t.title, t.artist, t.album_artist
        ON CONFLICT (track_id, source) DO NOTHING;

        -- ==========================================
        -- MULTI-USER TABLES
        -- ==========================================

        CREATE TABLE IF NOT EXISTS users (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          username TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_login_at TIMESTAMPTZ
        );
        -- The server owner: the account the setup wizard created. At most one.
        -- Servers set up before the flag existed get their oldest admin.
        ALTER TABLE users ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT FALSE;
        CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner_idx ON users (is_owner) WHERE is_owner;
        UPDATE users SET is_owner = TRUE
          WHERE id = (SELECT id FROM users WHERE role = 'admin' ORDER BY created_at, id LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM users WHERE is_owner);
        -- Signing an account out everywhere (services/tokenCutoff.service.ts):
        -- sign-in tokens issued before sessions_valid_after stop working, and
        -- playback credentials (media, Cast receiver, output) before
        -- playback_tokens_valid_after. An admin's password reset sets both and
        -- must_change_password, which makes the next sign-in choose a new one.
        ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_valid_after TIMESTAMPTZ;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS playback_tokens_valid_after TIMESTAMPTZ;

        CREATE TABLE IF NOT EXISTS invites (
          token TEXT PRIMARY KEY DEFAULT encode(gen_random_bytes(32), 'hex'),
          created_by UUID REFERENCES users(id) ON DELETE SET NULL,
          role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
          max_uses INTEGER DEFAULT 1,
          uses INTEGER DEFAULT 0,
          expires_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS artist_duplicate_reviews (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          candidate_key TEXT NOT NULL,
          signature TEXT NOT NULL,
          decision TEXT NOT NULL CHECK (decision IN ('dismissed', 'merged', 'kept', 'split')),
          canonical_artist_id UUID REFERENCES artists(id) ON DELETE SET NULL,
          artist_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE(candidate_key, signature)
        );
        CREATE INDEX IF NOT EXISTS artist_duplicate_reviews_key_idx ON artist_duplicate_reviews(candidate_key, signature);
        -- 'kept' / 'split': the user's answer for a joined credit (artistReviews.ts).
        DO $$ BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'artist_duplicate_reviews_decision_check'
              AND pg_get_constraintdef(oid) LIKE '%split%'
          ) THEN
            ALTER TABLE artist_duplicate_reviews DROP CONSTRAINT IF EXISTS artist_duplicate_reviews_decision_check;
            ALTER TABLE artist_duplicate_reviews ADD CONSTRAINT artist_duplicate_reviews_decision_check
              CHECK (decision IN ('dismissed', 'merged', 'kept', 'split'));
          END IF;
        END $$;

        CREATE TABLE IF NOT EXISTS genre_duplicate_reviews (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          candidate_key TEXT NOT NULL,
          signature TEXT NOT NULL,
          decision TEXT NOT NULL CHECK (decision IN ('dismissed', 'grouped', 'restored')),
          canonical_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
          genre_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          score_evidence JSONB,
          decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS genre_duplicate_reviews_key_idx
          ON genre_duplicate_reviews(candidate_key, signature, created_at DESC);
        CREATE INDEX IF NOT EXISTS genre_duplicate_reviews_canonical_idx
          ON genre_duplicate_reviews(canonical_genre_id, created_at DESC);

        -- ── Genre & style taxonomy (docs/Aurora genre and style redesign.md) ──
        -- Seeded at startup from server/data/genre-taxonomy/discogs400-labels.json.
        CREATE TABLE IF NOT EXISTS taxonomy_genre (
          name             TEXT PRIMARY KEY,
          hidden           BOOLEAN NOT NULL DEFAULT FALSE,
          taxonomy_version INTEGER NOT NULL
        );
        -- A style is the full 'Genre---Style' label: 16 style names repeat
        -- across genres. A new taxonomy version updates rows in place.
        CREATE TABLE IF NOT EXISTS style (
          id               SERIAL PRIMARY KEY,
          label            TEXT UNIQUE NOT NULL,
          genre            TEXT NOT NULL REFERENCES taxonomy_genre(name),
          name             TEXT NOT NULL,
          model_index      SMALLINT UNIQUE,
          source           TEXT NOT NULL DEFAULT 'discogs' CHECK (source IN ('discogs', 'local')),
          taxonomy_version INTEGER NOT NULL,
          UNIQUE (id, genre)
        );
        -- Every original genre tag, verbatim, split from tracks.genres.
        CREATE TABLE IF NOT EXISTS track_tags (
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          tag      TEXT NOT NULL,
          tag_key  TEXT NOT NULL,
          position SMALLINT NOT NULL,
          PRIMARY KEY (track_id, tag)
        );
        CREATE INDEX IF NOT EXISTS track_tags_tag_key_idx ON track_tags (tag_key);
        -- Normalised tag -> genre, or genre + style. Manual rows survive remaps.
        CREATE TABLE IF NOT EXISTS tag_map (
          id              SERIAL PRIMARY KEY,
          tag             TEXT NOT NULL,
          genre           TEXT NOT NULL REFERENCES taxonomy_genre(name),
          style_id        INTEGER,
          method          TEXT NOT NULL CHECK (method IN ('exact', 'alias', 'merge', 'mb_alias', 'mb_parent', 'compound', 'llm', 'manual')),
          reliability     REAL NOT NULL CHECK (reliability BETWEEN 0 AND 1),
          mapping_version INTEGER NOT NULL,
          detail          TEXT,
          reviewed_at     TIMESTAMPTZ,
          reviewed_by     UUID REFERENCES users(id) ON DELETE SET NULL,
          FOREIGN KEY (style_id, genre) REFERENCES style(id, genre),
          UNIQUE NULLS NOT DISTINCT (tag, genre, style_id)
        );
        CREATE INDEX IF NOT EXISTS tag_map_tag_idx ON tag_map (tag);
        -- Tags deliberately left unmapped ("Other", "None", noise).
        CREATE TABLE IF NOT EXISTS tag_ignored (
          tag         TEXT PRIMARY KEY,
          reason      TEXT,
          source      TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('seed', 'manual')),
          reviewed_at TIMESTAMPTZ,
          reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL
        );
        -- Answers in the genre review queue (Settings -> Library entities ->
        -- Genres), with the tags' rows before the answer, for 30-day undo.
        CREATE TABLE IF NOT EXISTS genre_review_decisions (
          id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          entry_key  TEXT NOT NULL,
          decision   TEXT NOT NULL CHECK (decision IN ('accepted', 'mapped', 'ignored', 'restored', 'grouped', 'kept-apart', 'accepted-exact')),
          summary    TEXT NOT NULL,
          tags       TEXT[] NOT NULL DEFAULT '{}',
          before     JSONB NOT NULL DEFAULT '{}'::jsonb,
          detail     JSONB,
          decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS genre_review_decisions_created_idx ON genre_review_decisions (created_at DESC);
        CREATE INDEX IF NOT EXISTS genre_review_decisions_tags_idx ON genre_review_decisions USING GIN (tags);
        -- Community artist tags, one row per provider; weights are normalised
        -- per artist and provider, never summed across providers.
        CREATE TABLE IF NOT EXISTS artist_tags (
          artist_id  UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
          provider   TEXT NOT NULL CHECK (provider IN ('lastfm', 'musicbrainz')),
          tag        TEXT NOT NULL,
          tag_key    TEXT NOT NULL,
          raw_count  INTEGER NOT NULL,
          weight     REAL NOT NULL CHECK (weight BETWEEN 0 AND 1),
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (artist_id, provider, tag)
        );
        CREATE INDEX IF NOT EXISTS artist_tags_tag_key_idx ON artist_tags (tag_key);
        -- One row per artist and provider fetch, including "no tags", so the
        -- backfill can resume and never refetches an artist it already asked.
        CREATE TABLE IF NOT EXISTS artist_tag_fetches (
          artist_id  UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
          provider   TEXT NOT NULL CHECK (provider IN ('lastfm', 'musicbrainz')),
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          tag_count  INTEGER NOT NULL DEFAULT 0,
          error      TEXT,
          PRIMARY KEY (artist_id, provider)
        );
        -- Fused genres and styles per track (phase 2 of the genre redesign):
        -- one row per membership, saying where it came from. Rebuilt by
        -- services/genreTaxonomy/fusion.ts; model scores stay in
        -- track_style_scores. Browse reads only this table and the profiles.
        CREATE TABLE IF NOT EXISTS track_styles (
          track_id       TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          genre          TEXT NOT NULL REFERENCES taxonomy_genre(name),
          style_id       INTEGER,
          source         TEXT NOT NULL CHECK (source IN ('tag', 'audio', 'artist', 'override')),
          strength       REAL NOT NULL CHECK (strength BETWEEN 0 AND 1),
          confidence     REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
          disputed       BOOLEAN NOT NULL DEFAULT false,
          fusion_version INTEGER NOT NULL,
          FOREIGN KEY (style_id, genre) REFERENCES style(id, genre),
          UNIQUE NULLS NOT DISTINCT (track_id, genre, style_id)
        );
        CREATE INDEX IF NOT EXISTS track_styles_style_idx ON track_styles (style_id, strength DESC) WHERE style_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS track_styles_genre_idx ON track_styles (genre, strength DESC) WHERE style_id IS NULL;
        -- Hand corrections, applied after fusion on every run.
        CREATE TABLE IF NOT EXISTS track_style_overrides (
          track_id   TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          genre      TEXT NOT NULL REFERENCES taxonomy_genre(name),
          style_id   INTEGER,
          action     TEXT NOT NULL CHECK (action IN ('add', 'exclude')),
          user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          FOREIGN KEY (style_id, genre) REFERENCES style(id, genre),
          UNIQUE NULLS NOT DISTINCT (track_id, genre, style_id)
        );
        -- Album and artist profiles: summaries of their tracks' rows above,
        -- rebuilt with them. An artist's profile counts each album once.
        CREATE TABLE IF NOT EXISTS album_styles (
          album_id       UUID NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
          genre          TEXT NOT NULL REFERENCES taxonomy_genre(name),
          style_id       INTEGER,
          share          REAL NOT NULL,
          strength       REAL NOT NULL,
          tracks         INTEGER NOT NULL,
          fusion_version INTEGER NOT NULL,
          FOREIGN KEY (style_id, genre) REFERENCES style(id, genre),
          UNIQUE NULLS NOT DISTINCT (album_id, genre, style_id)
        );
        CREATE INDEX IF NOT EXISTS album_styles_style_idx ON album_styles (style_id, share DESC) WHERE style_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS album_styles_genre_idx ON album_styles (genre, share DESC) WHERE style_id IS NULL;
        CREATE TABLE IF NOT EXISTS artist_styles (
          artist_id      UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
          genre          TEXT NOT NULL REFERENCES taxonomy_genre(name),
          style_id       INTEGER,
          share          REAL NOT NULL,
          albums         INTEGER NOT NULL,
          tracks         INTEGER NOT NULL,
          fusion_version INTEGER NOT NULL,
          FOREIGN KEY (style_id, genre) REFERENCES style(id, genre),
          UNIQUE NULLS NOT DISTINCT (artist_id, genre, style_id)
        );
        CREATE INDEX IF NOT EXISTS artist_styles_style_idx ON artist_styles (style_id, share DESC) WHERE style_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS artist_styles_genre_idx ON artist_styles (genre, share DESC) WHERE style_id IS NULL;
        -- Style centroids (phase 3): the mean EffNet embedding of each style's
        -- tag and hand-set members, for "Sounds close to" and disputed tags.
        -- Rebuilt with fusion (services/genreTaxonomy/centroids.ts).
        -- Where a track is from and what language it's sung in, for filters
        -- and playlists ("Dansk rap fra 90'erne"). Raw values from the file
        -- (release country, lyrics language) live on tracks; origin_read_at
        -- marks files whose extra tags have been read (the backfill's cursor).
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS release_country TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS lyrics_language TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS origin_read_at TIMESTAMPTZ;
        -- The original release year (Picard's ORIGINALDATE): a 2021 remaster of
        -- a 1991 song is 1991. origin_read_version: which extra tags were read
        -- (1: country and language; 2: also the original year; 3: also the
        -- label, release dates, medium and links; 4: also catalog number,
        -- barcode, release status, ℗ line, disc subtitle and explicit).
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS original_year INTEGER;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS origin_read_version SMALLINT;
        -- The release as the files tag it, for the album page (version 3):
        -- the record label, the release date and the original release date
        -- as tagged ("2011-04-12", "2011-04", "2011"), and the medium ("CD",
        -- "12\" Vinyl", "Digital Media").
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS label TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS release_date TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS original_date TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS media TEXT;
        -- Version 4: the catalog number, barcode, release status (official,
        -- promotion, bootleg …) and ℗ line of the release; the subtitle of
        -- the track's disc; whether the track is explicit (true), clean
        -- (false) or not rated (null).
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS catalog_number TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS barcode TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS release_status TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS copyright TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS disc_subtitle TEXT;
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS explicit BOOLEAN;
        -- Some MP3s carry a header that misstates their length (a 4-minute song
        -- read as 20). The analysis measures the real length and stores it as
        -- duration; header_duration keeps what the header claims, so a rescan
        -- that reads the same claim keeps the measured length.
        ALTER TABLE tracks ADD COLUMN IF NOT EXISTS header_duration REAL;
        -- Derived (services/trackOrigin.service.ts): country from the artist's
        -- MusicBrainz country, else the artist's place tags, else the release
        -- country; language from the file.
        CREATE TABLE IF NOT EXISTS track_origin (
          track_id         TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
          country          TEXT,
          country_source   TEXT CHECK (country_source IN ('artist', 'artist-tags', 'release')),
          language         TEXT,
          language_source  TEXT CHECK (language_source IN ('file'))
        );
        -- When, and how it sounds by its artist's tags: the effective year and
        -- decade (original year, else the file's year, else the artist's era
        -- tag), and the artist's vocals and moods.
        ALTER TABLE track_origin ADD COLUMN IF NOT EXISTS year INTEGER;
        ALTER TABLE track_origin ADD COLUMN IF NOT EXISTS decade INTEGER;
        ALTER TABLE track_origin ADD COLUMN IF NOT EXISTS year_source TEXT CHECK (year_source IN ('original', 'file', 'artist-tags'));
        ALTER TABLE track_origin ADD COLUMN IF NOT EXISTS vocals TEXT[];
        ALTER TABLE track_origin ADD COLUMN IF NOT EXISTS moods TEXT[];
        CREATE INDEX IF NOT EXISTS track_origin_decade_idx ON track_origin (decade) WHERE decade IS NOT NULL;
        CREATE INDEX IF NOT EXISTS track_origin_vocals_idx ON track_origin USING gin (vocals);
        CREATE INDEX IF NOT EXISTS track_origin_moods_idx ON track_origin USING gin (moods);
        CREATE INDEX IF NOT EXISTS track_origin_country_idx ON track_origin (country) WHERE country IS NOT NULL;
        CREATE INDEX IF NOT EXISTS track_origin_language_idx ON track_origin (language) WHERE language IS NOT NULL;
        CREATE TABLE IF NOT EXISTS style_centroids (
          style_id       INTEGER PRIMARY KEY,
          genre          TEXT NOT NULL REFERENCES taxonomy_genre(name),
          centroid       VECTOR(1280) NOT NULL,
          tracks         INTEGER NOT NULL,
          artists        INTEGER NOT NULL,
          p90_distance   REAL,
          fusion_version INTEGER NOT NULL,
          FOREIGN KEY (style_id, genre) REFERENCES style(id, genre) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS user_playback_stats (
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
          play_count INTEGER NOT NULL DEFAULT 0,
          rating INTEGER NOT NULL DEFAULT 0,
          last_played_at TIMESTAMPTZ,
          PRIMARY KEY (user_id, track_id)
        );
        CREATE INDEX IF NOT EXISTS ups_user_id_idx ON user_playback_stats(user_id);
        CREATE INDEX IF NOT EXISTS ups_track_id_idx ON user_playback_stats(track_id);
        -- Recently played (GET /api/v1/me/recently-played): newest first, per user.
        CREATE INDEX IF NOT EXISTS ups_user_last_played_idx ON user_playback_stats(user_id, last_played_at DESC, track_id DESC) WHERE last_played_at IS NOT NULL;

        CREATE TABLE IF NOT EXISTS user_track_play_buckets (
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
          year_month DATE NOT NULL,
          play_count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, track_id, year_month)
        );
        CREATE INDEX IF NOT EXISTS utpb_user_month_idx ON user_track_play_buckets(user_id, year_month);
        CREATE INDEX IF NOT EXISTS utpb_user_track_idx ON user_track_play_buckets(user_id, track_id);

        CREATE TABLE IF NOT EXISTS user_loved_tracks (
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
          loved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, track_id)
        );
        CREATE INDEX IF NOT EXISTS ult_user_id_idx ON user_loved_tracks(user_id);
        CREATE INDEX IF NOT EXISTS ult_track_id_idx ON user_loved_tracks(track_id);

        CREATE TABLE IF NOT EXISTS user_settings (
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          value TEXT NOT NULL,
          PRIMARY KEY (user_id, key)
        );

        CREATE TABLE IF NOT EXISTS subsonic_api_keys (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          key_prefix TEXT NOT NULL,
          key_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_used_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS subsonic_api_keys_user_id_idx ON subsonic_api_keys(user_id);
        CREATE INDEX IF NOT EXISTS subsonic_api_keys_active_idx ON subsonic_api_keys(user_id, revoked_at);
        CREATE UNIQUE INDEX IF NOT EXISTS subsonic_api_keys_prefix_idx ON subsonic_api_keys(key_prefix);

        -- First-party Aurora clients use a separate credential namespace from
        -- OpenSubsonic. App keys are listener-scoped and are never accepted by
        -- the legacy/admin route tree.
        CREATE TABLE IF NOT EXISTS aurora_clients (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'desktop' CHECK (kind IN ('desktop', 'web')),
          platform TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS aurora_clients_user_id_idx ON aurora_clients(user_id);

        CREATE TABLE IF NOT EXISTS aurora_app_keys (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id UUID NOT NULL REFERENCES aurora_clients(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          key_prefix TEXT NOT NULL,
          key_hash TEXT NOT NULL,
          scope TEXT NOT NULL DEFAULT 'listener' CHECK (scope = 'listener'),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_used_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS aurora_app_keys_user_id_idx ON aurora_app_keys(user_id);
        CREATE INDEX IF NOT EXISTS aurora_app_keys_active_idx ON aurora_app_keys(user_id, revoked_at);
        CREATE UNIQUE INDEX IF NOT EXISTS aurora_app_keys_prefix_idx ON aurora_app_keys(key_prefix);

        CREATE TABLE IF NOT EXISTS aurora_pairing_requests (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          request_secret_hash TEXT NOT NULL,
          verifier_challenge TEXT NOT NULL,
          user_code TEXT NOT NULL UNIQUE,
          client_name TEXT NOT NULL,
          platform TEXT,
          approved_by UUID REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'cancelled', 'exchanged')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL,
          approved_at TIMESTAMPTZ,
          exchanged_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS aurora_pairing_expiry_idx ON aurora_pairing_requests(expires_at);

        CREATE TABLE IF NOT EXISTS playback_sessions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          owner_client_id TEXT NOT NULL,
          current_entry_id UUID,
          position_ms INTEGER NOT NULL DEFAULT 0 CHECK (position_ms >= 0),
          playback_state TEXT NOT NULL DEFAULT 'paused' CHECK (playback_state IN ('playing', 'paused', 'stopped')),
          repeat_mode TEXT NOT NULL DEFAULT 'none' CHECK (repeat_mode IN ('none', 'one', 'all')),
          shuffle BOOLEAN NOT NULL DEFAULT FALSE,
          source_kind TEXT,
          source_id TEXT,
          revision BIGINT NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS playback_sessions_user_updated_idx ON playback_sessions(user_id, updated_at DESC);
        -- The output grant (docs/playback_sessions.md, Roles): which of the
        -- owner's devices plays the session. The generation only ever goes up,
        -- so a report from a replaced device is recognisably stale.
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_id TEXT;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_kind TEXT;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_name TEXT;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_generation BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_claimed_at TIMESTAMPTZ;
        -- The output's latest accepted report (Position and progress). Position
        -- moves here without a revision bump; seq orders reports within a grant.
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_seq BIGINT;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_state TEXT;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_reason TEXT;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_entry_id UUID;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_position_ms INTEGER;
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS output_reported_at TIMESTAMPTZ;
        -- Infinity, owned by the server (Phase 4): keep a few upcoming entries.
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS infinity BOOLEAN NOT NULL DEFAULT FALSE;

        CREATE TABLE IF NOT EXISTS playback_session_entries (
          session_id UUID NOT NULL REFERENCES playback_sessions(id) ON DELETE CASCADE,
          queue_entry_id UUID NOT NULL DEFAULT gen_random_uuid(),
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          position INTEGER NOT NULL CHECK (position >= 0),
          added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (session_id, queue_entry_id),
          UNIQUE (session_id, position)
        );
        CREATE INDEX IF NOT EXISTS playback_session_entries_track_idx ON playback_session_entries(track_id);
        -- Who added the entry: 'infinity' for Infinity picks (server or client),
        -- NULL for everything else, so every device can show them apart.
        ALTER TABLE playback_session_entries ADD COLUMN IF NOT EXISTS added_by TEXT;

        -- Idempotency keys for session patches (docs/playback_sessions.md, Sync
        -- protocol). Recorded in the transaction that applies the patch, so a
        -- rejected patch leaves no key; kept 24 h and capped per session.
        CREATE TABLE IF NOT EXISTS playback_session_requests (
          session_id UUID NOT NULL REFERENCES playback_sessions(id) ON DELETE CASCADE,
          request_id UUID NOT NULL,
          request_hash TEXT NOT NULL,
          revision BIGINT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (session_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS playback_session_requests_age_idx ON playback_session_requests(session_id, created_at DESC);

        -- Listen together (docs/listen-together.md, 6b). Who may join a
        -- session: 'private' (nobody, as before), 'invite' (with a join link),
        -- 'discoverable' (nearby users too).
        ALTER TABLE playback_sessions ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private'
          CHECK (visibility IN ('private', 'invite', 'discoverable'));
        -- Guests. The owner stays playback_sessions.user_id and is never a row
        -- here; permissions are scopes (transport, queue, replace).
        CREATE TABLE IF NOT EXISTS playback_session_members (
          session_id UUID NOT NULL REFERENCES playback_sessions(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          permissions TEXT[] NOT NULL DEFAULT '{transport,queue,replace}',
          invite_token TEXT,
          joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (session_id, user_id)
        );
        -- A user is a guest in at most one session at a time.
        CREATE UNIQUE INDEX IF NOT EXISTS playback_session_members_one_per_user ON playback_session_members(user_id);
        -- Join links: anyone on the server who has one may join, with its scopes (6c).
        CREATE TABLE IF NOT EXISTS playback_session_invites (
          token TEXT PRIMARY KEY DEFAULT encode(gen_random_bytes(32), 'hex'),
          session_id UUID NOT NULL REFERENCES playback_sessions(id) ON DELETE CASCADE,
          permissions TEXT[] NOT NULL DEFAULT '{transport,queue,replace}',
          created_by UUID REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          revoked_at TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS playback_session_invites_session_idx ON playback_session_invites(session_id);

        CREATE TABLE IF NOT EXISTS api_playback_events (
          event_id UUID PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('nowPlaying', 'played', 'skipped')),
          occurred_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS api_playback_events_user_created_idx ON api_playback_events(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS tracks_title_trgm_idx ON tracks USING gin (title gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS tracks_artist_trgm_idx ON tracks USING gin (artist gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS tracks_album_trgm_idx ON tracks USING gin (album gin_trgm_ops);

        -- Add user_id to playlists (nullable for backward compat)
        DO $$
        BEGIN
          ALTER TABLE playlists ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS playlists_user_id_idx ON playlists(user_id);

        -- Add pinned column to playlists
        DO $$
        BEGIN
          ALTER TABLE playlists ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Add is_system column to playlists (system-owned, read-only to users)
        DO $$
        BEGIN
          ALTER TABLE playlists ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT FALSE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- Shareable playlist links: an opaque token + a public flag enabling an
        -- unauthenticated, read-only snapshot of the playlist.
        DO $$
        BEGIN
          ALTER TABLE playlists ADD COLUMN IF NOT EXISTS share_token TEXT;
          ALTER TABLE playlists ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        CREATE UNIQUE INDEX IF NOT EXISTS playlists_share_token_idx ON playlists(share_token) WHERE share_token IS NOT NULL;

        -- Discovery opt-out: manual playlists are discoverable by other users by
        -- default; the owner can mark one private to hide it from discovery.
        DO $$
        BEGIN
          ALTER TABLE playlists ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT FALSE;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- ==========================================
        -- JAMBASE / CONCERTS
        -- ==========================================

        DO $$
        BEGIN
          ALTER TABLE artists ADD COLUMN IF NOT EXISTS jambase_id TEXT;
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
        CREATE INDEX IF NOT EXISTS artists_jambase_id_idx ON artists(jambase_id);

        CREATE TABLE IF NOT EXISTS user_artist_subscriptions (
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          artist_id UUID REFERENCES artists(id) ON DELETE CASCADE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, artist_id)
        );
        CREATE INDEX IF NOT EXISTS uas_user_id_idx ON user_artist_subscriptions(user_id);
        CREATE INDEX IF NOT EXISTS uas_artist_id_idx ON user_artist_subscriptions(artist_id);

        -- 'explicit' = user manually subscribed; 'auto' = added by auto-add.
        -- Distinguishing the two lets us avoid evicting explicit picks during
        -- auto-refresh and lets the UI show an "auto" badge.
        DO $$
        BEGIN
          ALTER TABLE user_artist_subscriptions ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'explicit';
        EXCEPTION WHEN OTHERS THEN null;
        END $$;

        -- When a user removes an auto-added artist, record it here so the
        -- next auto-add run doesn't immediately re-add the same artist.
        CREATE TABLE IF NOT EXISTS user_dismissed_auto_artists (
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          artist_id UUID REFERENCES artists(id) ON DELETE CASCADE,
          dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, artist_id)
        );
        CREATE INDEX IF NOT EXISTS udaa_user_id_idx ON user_dismissed_auto_artists(user_id);

        CREATE TABLE IF NOT EXISTS concert_events (
          jambase_event_id TEXT PRIMARY KEY,
          artist_id UUID REFERENCES artists(id) ON DELETE CASCADE,
          event_date DATE NOT NULL,
          event_datetime TIMESTAMPTZ,
          venue_name TEXT,
          venue_city TEXT,
          venue_region TEXT,
          venue_country TEXT,
          venue_lat DOUBLE PRECISION,
          venue_lng DOUBLE PRECISION,
          ticket_url TEXT,
          price_min NUMERIC,
          price_max NUMERIC,
          price_currency TEXT,
          status TEXT,
          raw_json JSONB,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS concert_events_artist_id_idx ON concert_events(artist_id);
        CREATE INDEX IF NOT EXISTS concert_events_event_date_idx ON concert_events(event_date);
        CREATE INDEX IF NOT EXISTS concert_events_artist_date_idx ON concert_events(artist_id, event_date);

        CREATE TABLE IF NOT EXISTS artist_top_tracks_cache (
          artist_key TEXT NOT NULL,
          result_limit INTEGER NOT NULL,
          provider_key TEXT NOT NULL,
          tracks JSONB NOT NULL,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (artist_key, result_limit)
        );

        -- ListenBrainz listen counts per MusicBrainz recording, for an artist's
        -- popular tracks; NULL counts mean ListenBrainz had none (still cached).
        CREATE TABLE IF NOT EXISTS recording_popularity (
          recording_mbid TEXT PRIMARY KEY,
          listens BIGINT,
          listeners INTEGER,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        -- Per-artist fetch marker so we know "we checked, nothing here" vs "never checked".
        -- Without this, an artist with zero upcoming shows would be re-fetched on every visit.
        CREATE TABLE IF NOT EXISTS artist_concerts_cache (
          artist_id UUID PRIMARY KEY REFERENCES artists(id) ON DELETE CASCADE,
          jambase_id TEXT,
          events_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        -- Monthly API counter. One row per calendar month (e.g. '2026-04').
        -- Lazy reset: first call of a new month inserts a fresh row.
        CREATE TABLE IF NOT EXISTS concerts_api_usage (
          year_month TEXT PRIMARY KEY,
          count INTEGER NOT NULL DEFAULT 0,
          last_call_at TIMESTAMPTZ
        );

        -- ==========================================
        -- YOUTUBE MUSIC VIDEOS (artist page rail)
        -- Mirrors the concerts tables: matched videos + a per-artist fetch
        -- marker + a daily API-unit counter (YouTube quota resets daily).
        -- ==========================================

        -- One row per YouTube video matched to a library track of the artist.
        CREATE TABLE IF NOT EXISTS artist_music_videos (
          video_id TEXT PRIMARY KEY,
          artist_id UUID REFERENCES artists(id) ON DELETE CASCADE,
          track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
          title TEXT,
          thumbnail_url TEXT,
          published_at TIMESTAMPTZ,
          position INTEGER,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS artist_music_videos_artist_id_idx ON artist_music_videos(artist_id);
        -- Look up the video matched to a specific track (mobile now-playing background).
        CREATE INDEX IF NOT EXISTS artist_music_videos_track_id_idx ON artist_music_videos(track_id);

        -- Per-artist fetch marker so "checked, no matches" is distinct from
        -- "never checked" — otherwise an artist with no channel/matches would
        -- be re-fetched on every page visit.
        CREATE TABLE IF NOT EXISTS artist_videos_cache (
          artist_id UUID PRIMARY KEY REFERENCES artists(id) ON DELETE CASCADE,
          youtube_channel_id TEXT,
          videos_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE artist_videos_cache ADD COLUMN IF NOT EXISTS source_key TEXT;
        ALTER TABLE artist_videos_cache ADD COLUMN IF NOT EXISTS library_key TEXT;
        ALTER TABLE artist_videos_cache ADD COLUMN IF NOT EXISTS uploads_cached BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE artist_videos_cache ADD COLUMN IF NOT EXISTS retry_after TIMESTAMPTZ;
        ALTER TABLE artist_videos_cache ADD COLUMN IF NOT EXISTS attempt_source_key TEXT;
        CREATE TABLE IF NOT EXISTS artist_video_uploads (
          artist_id UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
          video_id TEXT NOT NULL,
          title TEXT NOT NULL,
          thumbnail_url TEXT,
          published_at TIMESTAMPTZ,
          position INTEGER NOT NULL,
          PRIMARY KEY (artist_id,video_id)
        );
        CREATE TABLE IF NOT EXISTS track_video_matches (
          track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
          artist_id UUID NOT NULL,
          video_id TEXT NOT NULL,
          FOREIGN KEY (artist_id,video_id) REFERENCES artist_video_uploads(artist_id,video_id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS track_video_matches_artist_idx ON track_video_matches(artist_id,video_id);

        -- Daily API-unit counter. One row per calendar day (e.g. '2026-04-19').
        -- YouTube Data API quota resets daily (Pacific midnight); a day key is
        -- the right granularity. Lazy reset: first call of a new day inserts a
        -- fresh row.
        CREATE TABLE IF NOT EXISTS youtube_api_usage (
          day TEXT PRIMARY KEY,
          count INTEGER NOT NULL DEFAULT 0,
          last_call_at TIMESTAMPTZ
        );

        -- ==========================================
        -- GIN TRIGRAM INDEXES FOR FILTER ILIKE QUERIES
        -- pg_trgm extension is already enabled above.
        -- These allow index-backed wildcard text search
        -- instead of sequential scans on large tables.
        -- ==========================================
        CREATE INDEX IF NOT EXISTS artists_name_trgm_idx ON artists USING gin (name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS artists_genres_trgm_idx ON artists USING gin (genres gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS artists_community_tags_trgm_idx ON artists USING gin (community_tags gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS artists_area_trgm_idx ON artists USING gin (area gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS albums_title_trgm_idx ON albums USING gin (title gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS albums_artist_name_trgm_idx ON albums USING gin (artist_name gin_trgm_ops);
        CREATE INDEX IF NOT EXISTS albums_tags_trgm_idx ON albums USING gin (tags gin_trgm_ops);

        -- ==========================================
        -- Per-artist averaged audio profile: the 8D sound vector (named
        -- musicnn_profile from before feature version 3) and the EffNet embedding.
        -- "Similar artists" used to aggregate every artist's vectors across
        -- the whole library on each page view (O(all tracks)); this MV
        -- precomputes it so each lookup only profiles the target artist and
        -- scans these few-thousand rows. Refreshed after audio analysis
        -- completes (refreshArtistAudioProfiles()).
        -- ==========================================
        -- Tracks with stand-in (simulated) features sit at the centre of the
        -- sound space and would pull every profile towards it, so they're left
        -- out. A view built before that rule is dropped and rebuilt once.
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_matviews
                       WHERE matviewname = 'artist_audio_profiles'
                         AND definition NOT LIKE '%is_simulated%') THEN
                DROP MATERIALIZED VIEW artist_audio_profiles;
            END IF;
            CREATE MATERIALIZED VIEW IF NOT EXISTS artist_audio_profiles AS
                SELECT
                    a.id AS artist_id,
                    COUNT(DISTINCT t.id)::int AS track_count,
                    COUNT(DISTINCT t.album_id)::int AS album_count,
                    COUNT(tf.acoustic_vector_8d)::int AS analyzed_tracks,
                    AVG(tf.acoustic_vector_8d) AS musicnn_profile,
                    AVG(tf.embedding_vector) AS effnet_profile
                FROM artists a
                JOIN tracks t ON t.artist_id = a.id
                JOIN track_features tf ON tf.track_id = t.id
                WHERE tf.acoustic_vector_8d IS NOT NULL
                    AND tf.is_simulated = FALSE
                    AND COALESCE(a.is_va_pseudo, FALSE) = FALSE
                    AND LOWER(TRIM(a.name)) NOT IN ('unknown artist', '???')
                GROUP BY a.id
                HAVING COUNT(tf.acoustic_vector_8d) >= 2;
        EXCEPTION WHEN OTHERS THEN
            RAISE NOTICE 'artist_audio_profiles MV creation failed (tables may be empty): %', SQLERRM;
        END $$;
        -- Unique index lets REFRESH ... CONCURRENTLY run without blocking reads.
        DO $$
        BEGIN
            CREATE UNIQUE INDEX IF NOT EXISTS artist_audio_profiles_artist_idx ON artist_audio_profiles (artist_id);
        EXCEPTION WHEN OTHERS THEN null;
        END $$;
      `);

      // One-time backfill of user_track_play_buckets from user_playback_stats.
      // Lossy: attributes all historical plays to the month of last_played_at.
      // Skipped after first run (the table will already contain rows).
      const bucketProbe = await client.query('SELECT 1 FROM user_track_play_buckets LIMIT 1');
      if (bucketProbe.rowCount === 0) {
        const upsProbe = await client.query(
          `SELECT 1 FROM user_playback_stats WHERE last_played_at IS NOT NULL AND play_count > 0 LIMIT 1`
        );
        if ((upsProbe.rowCount ?? 0) > 0) {
          const result = await client.query(`
            INSERT INTO user_track_play_buckets (user_id, track_id, year_month, play_count)
            SELECT user_id, track_id, date_trunc('month', last_played_at)::date, play_count
            FROM user_playback_stats
            WHERE last_played_at IS NOT NULL AND play_count > 0
            ON CONFLICT (user_id, track_id, year_month) DO NOTHING
          `);
          console.log(`[DB] Backfilled ${result.rowCount} rows into user_track_play_buckets from user_playback_stats`);
        }
      }

      // Usernames are case-insensitive: "Andreas" and "andreas" are one
      // account. The unique index on lower(username) enforces it, but it can't
      // be built while two accounts differ by case alone; renaming one of them
      // is the admin's call, so warn instead of failing startup.
      const caseClashes = await client.query(
        `SELECT array_agg(username ORDER BY created_at) AS names FROM users GROUP BY lower(username) HAVING count(*) > 1`
      );
      if ((caseClashes.rowCount ?? 0) > 0) {
        const groups = caseClashes.rows.map((row: { names: string[] }) => row.names.join(' / ')).join('; ');
        console.warn(`[DB] Usernames that differ only in case: ${groups}. Rename one of each in Settings so usernames can be case-insensitive.`);
      } else {
        await client.query('CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username))');
      }

      client.release();
      pool = instance;
      return pool;
    } catch (e) {
      if (client) {
        try { client.release(); } catch {}
      }
      initPromise = null;
      throw e;
    }
  })();

  return initPromise;
}

export async function getDatabaseStats() {
  try {
    const p = await initDB();
    const queries = {
      tables: "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'",
      indexes: "SELECT count(*) FROM pg_indexes WHERE schemaname = 'public'",
      tracks: "SELECT count(*) FROM tracks",
      artists: "SELECT count(*) FROM artists WHERE merged_into IS NULL",
      albums: "SELECT count(*) FROM albums",
      genres: "SELECT count(*) FROM genres WHERE merged_into IS NULL",
      playlists: "SELECT count(*) FROM playlists"
    };

    const results: any = {};
    for (const [key, query] of Object.entries(queries)) {
      try {
        const res = await p.query(query);
        results[key] = parseInt(res.rows[0].count || '0', 10);
      } catch (e) {
        results[key] = 0;
      }
    }
    return results;
  } catch (e) {
    console.error('[DB] Failed to get stats:', e);
    return null;
  }
}

export async function closeDB() {
  if (pool) {
    await pool.end();
    pool = null;
    initPromise = null;
  }
}

export async function getPoolStats() {
  if (!pool) return null;
  return {
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
  };
}

// Ensure the local dev server gracefully cleans up the database lock on restarts or exits.
let isShuttingDown = false;
async function handleShutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[PGlite] Received ${signal}, shutting down...`);
  await closeDB();
  if (signal === 'SIGUSR2') {
    process.kill(process.pid, 'SIGUSR2');
  } else {
    process.exit(0);
  }
}

process.on('SIGINT', () => handleShutdown('SIGINT'));
process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.once('SIGUSR2', () => handleShutdown('SIGUSR2'));

function parseStringArrayField(value: any): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  if (typeof value !== 'string' || value.trim().length === 0) return [];

  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
    if (typeof parsed === 'string' && parsed.trim().length > 0) {
      return [parsed];
    }
  } catch {
    return [value];
  }

  return [];
}

function parseObjectArrayField<T extends object>(value: any): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value !== 'string' || value.trim().length === 0) return [];

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// snake_case DB columns that mapTrackRow's `...row` spread leaks alongside a
// camelCase (or parsed) twin. No client or server consumer reads the snake form
// — mapTrackToSubsonic accepts either casing — so we strip them from every
// mapped track. ~a third of each track payload. Base columns with no twin
// (id/title/artist/album/genre/duration/year/path/bitrate/format/rating/
// file_mtime/isrc/genius_song_id) are intentionally NOT listed and are kept.
const SNAKE_DUP_COLUMNS = [
  'album_artist', 'track_number', 'disc_number', 'release_type', 'is_compilation',
  'play_count', 'last_played_at', 'file_size', 'artist_id', 'album_id', 'genre_id',
  'mb_recording_id', 'mb_track_id', 'mb_album_id', 'mb_artist_id', 'mb_album_artist_id',
  'mb_release_group_id', 'mb_work_id', 'art_hash', 'artwork_version', 'playlist_added_at', 'is_loved', 'raw_urls', 'canonical_genre',
  // Read by trackOrigin.service only; no track payload needs them.
  'release_country', 'lyrics_language', 'origin_read_at', 'original_year', 'origin_read_version',
  // Read by the album endpoint's release facts only.
  'label', 'release_date', 'original_date', 'media', 'catalog_number', 'barcode', 'release_status', 'copyright', 'disc_subtitle',
  'header_duration',
];

/**
 * Which extra tags a scan reads (trackOrigin.service re-reads older files):
 * 2 adds the original year; 3 the label, release dates, medium, and links
 * from tags that hold just a link (DISCOGS.COM, ALLMUSIC.COM …); 4 the
 * catalog number, barcode, release status, ℗ line, disc subtitle, explicit;
 * 5 says a doubled ℗ line ("2024 X 2024 X") once.
 */
export const ORIGIN_READ_VERSION = 5;

function mapTrackRow(row: any) {
  const mapped: any = {
    ...row,
    albumArtist: row.album_artist,
    trackNumber: row.track_number,
    discNumber: row.disc_number ?? null,
    releaseType: row.release_type,
    isCompilation: !!row.is_compilation,
    playCount: row.play_count,
    lastPlayedAt: row.last_played_at ? new Date(row.last_played_at).getTime() : 0,
    bitrate: row.bitrate,
    format: row.format,
    fileSize: row.file_size != null ? Number(row.file_size) : undefined,
    artistId: row.artist_id,
    albumId: row.album_id,
    genreId: row.genre_id,
    canonicalGenre: row.canonical_genre || row.genre,
    mbRecordingId: row.mb_recording_id,
    mbTrackId: row.mb_track_id,
    mbAlbumId: row.mb_album_id,
    mbArtistId: row.mb_artist_id,
    mbAlbumArtistId: row.mb_album_artist_id,
    mbReleaseGroupId: row.mb_release_group_id,
    mbWorkId: row.mb_work_id,
    artists: parseStringArrayField(row.artists),
    genres: parseStringArrayField(row.genres),
    rawUrls: parseObjectArrayField<{ url: string; type: string }>(row.raw_urls),
    playlistAddedAt: row.playlist_added_at ? new Date(row.playlist_added_at).getTime() : undefined,
    isLoved: row.is_loved === true,
    artHash: row.art_hash ?? undefined,
  };
  // decoded_path is a server-internal index column (raw path bytes for
  // directory-prefix lookups). Never serialize it — as bytea it would balloon
  // into a { type:'Buffer', data:[...] } array on every mapped-track payload.
  delete mapped.decoded_path;
  for (const k of SNAKE_DUP_COLUMNS) delete mapped[k];
  return mapped;
}

export async function getAllTracks(userId: string | null = null) {
  const db = await initDB();
  // LEFT JOIN instead of a correlated EXISTS subquery: the EXISTS re-ran once per
  // track row (full-library hot path), whereas the join resolves loved-state in a
  // single pass using ult_user_id_idx / ult_track_id_idx. Matters at 100k tracks.
  const res = userId
    ? await db.query(`
        SELECT t.*, g.name AS canonical_genre, (ult.track_id IS NOT NULL) AS is_loved
        FROM tracks t
        LEFT JOIN genres g ON g.id = t.genre_id
        LEFT JOIN user_loved_tracks ult
          ON ult.track_id = t.id AND ult.user_id = $1
      `, [userId])
    : await db.query('SELECT t.*, g.name AS canonical_genre, FALSE AS is_loved FROM tracks t LEFT JOIN genres g ON g.id = t.genre_id');
  // Full-library / admin-tool load doesn't need embedded file URLs — no full-
  // `library` consumer reads them. mapTrackRow already strips the raw `raw_urls`
  // dup; also drop the parsed array here. (Per-entity endpoints keep rawUrls.)
  return res.rows.map((row) => {
    const t = mapTrackRow(row);
    delete t.rawUrls;
    return t;
  });
}

// Server-side global search, replacing the client-side scan over the in-memory
// library. Reuses the same trigram-indexed ILIKE pattern as the Subsonic
// search3 route. Returns app-shaped rows; tracks carry per-user is_loved.
export async function searchLibrary(
  query: string,
  userId: string | null,
  opts: { artistLimit?: number; albumLimit?: number; trackLimit?: number } = {},
) {
  const q = (query || '').trim();
  if (!q) return { artists: [], albums: [], tracks: [] };
  const bound = (v: number | undefined, d: number) => Math.min(Math.max(Number.isFinite(v as number) ? (v as number) : d, 0), 500);
  const artistLimit = bound(opts.artistLimit, 20);
  const albumLimit = bound(opts.albumLimit, 20);
  const trackLimit = bound(opts.trackLimit, 50);
  const term = `%${q}%`;
  const lowered = q.toLowerCase();
  const normalizedArtistKey = normalizeArtistIdentityKey(q);
  const normalizedArtistTerm = normalizedArtistKey ? `%${normalizedArtistKey}%` : null;

  const db = await initDB();
  const [artists, albums, tracks] = await Promise.all([
    db.query(
      `SELECT a.*,
              GREATEST(
                CASE
                  WHEN LOWER(BTRIM(a.name)) = $2 THEN 100
                  WHEN LOWER(a.name) LIKE $2 || '%' THEN 85
                  WHEN (' ' || REGEXP_REPLACE(LOWER(a.name), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 75
                  ELSE 65
                END,
                CASE
                  WHEN $3::text IS NOT NULL AND a.normalized_key = $3 THEN 100
                  WHEN $3::text IS NOT NULL AND a.normalized_key LIKE $3 || '%' THEN 85
                  WHEN $3::text IS NOT NULL AND a.normalized_key LIKE $4 THEN 65
                  ELSE 0
                END
              ) AS _search_relevance,
              GREATEST(
                SIMILARITY(LOWER(a.name), $2),
                CASE WHEN $3::text IS NULL THEN 0 ELSE SIMILARITY(COALESCE(a.normalized_key, ''), $3) END
              ) AS _search_similarity
       FROM artists a
       WHERE a.merged_into IS NULL
         AND (a.name ILIKE $1 OR ($4::text IS NOT NULL AND a.normalized_key LIKE $4))
       ORDER BY _search_relevance DESC, _search_similarity DESC, LOWER(a.name) ASC, a.id ASC
       LIMIT $5`,
      [term, lowered, normalizedArtistKey || null, normalizedArtistTerm, artistLimit],
    ),
    db.query(
      `SELECT a.*,
              GREATEST(
                CASE
                  WHEN LOWER(BTRIM(a.title)) = $2 THEN 100
                  WHEN LOWER(a.title) LIKE $2 || '%' THEN 85
                  WHEN (' ' || REGEXP_REPLACE(LOWER(a.title), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 75
                  WHEN a.title ILIKE $1 THEN 65
                  ELSE 0
                END,
                CASE
                  WHEN LOWER(BTRIM(COALESCE(a.artist_name, ''))) = $2 THEN 80
                  WHEN LOWER(COALESCE(a.artist_name, '')) LIKE $2 || '%' THEN 70
                  WHEN (' ' || REGEXP_REPLACE(LOWER(COALESCE(a.artist_name, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 60
                  WHEN a.artist_name ILIKE $1 THEN 50
                  ELSE 0
                END
              ) AS _search_relevance,
              GREATEST(
                SIMILARITY(LOWER(a.title), $2),
                SIMILARITY(LOWER(COALESCE(a.artist_name, '')), $2)
              ) AS _search_similarity
       FROM albums a
       WHERE a.title ILIKE $1 OR a.artist_name ILIKE $1
       ORDER BY _search_relevance DESC, _search_similarity DESC, LOWER(a.title) ASC, a.id ASC
       LIMIT $3`,
      [term, lowered, albumLimit],
    ),
    userId
      ? db.query(
          `SELECT t.*, (ult.track_id IS NOT NULL) AS is_loved,
                  GREATEST(
                    CASE
                      WHEN LOWER(BTRIM(t.title)) = $2 THEN 100
                      WHEN LOWER(t.title) LIKE $2 || '%' THEN 85
                      WHEN (' ' || REGEXP_REPLACE(LOWER(t.title), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 75
                      WHEN t.title ILIKE $1 THEN 65
                      ELSE 0
                    END,
                    CASE
                      WHEN LOWER(BTRIM(COALESCE(t.artist, ''))) = $2 OR LOWER(BTRIM(COALESCE(t.album, ''))) = $2 THEN 80
                      WHEN LOWER(COALESCE(t.artist, '')) LIKE $2 || '%' OR LOWER(COALESCE(t.album, '')) LIKE $2 || '%' THEN 70
                      WHEN (' ' || REGEXP_REPLACE(LOWER(COALESCE(t.artist, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%'
                        OR (' ' || REGEXP_REPLACE(LOWER(COALESCE(t.album, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 60
                      ELSE 50
                    END
                  ) AS _search_relevance,
                  GREATEST(
                    SIMILARITY(LOWER(t.title), $2),
                    SIMILARITY(LOWER(COALESCE(t.artist, '')), $2),
                    SIMILARITY(LOWER(COALESCE(t.album, '')), $2)
                  ) AS _search_similarity
           FROM tracks t
           LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $3
           WHERE t.title ILIKE $1 OR t.artist ILIKE $1 OR t.album ILIKE $1
           ORDER BY _search_relevance DESC, _search_similarity DESC, LOWER(t.title) ASC, t.id ASC
           LIMIT $4`,
          [term, lowered, userId, trackLimit],
        )
      : db.query(
          `SELECT t.*, FALSE AS is_loved,
                  GREATEST(
                    CASE
                      WHEN LOWER(BTRIM(t.title)) = $2 THEN 100
                      WHEN LOWER(t.title) LIKE $2 || '%' THEN 85
                      WHEN (' ' || REGEXP_REPLACE(LOWER(t.title), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 75
                      WHEN t.title ILIKE $1 THEN 65
                      ELSE 0
                    END,
                    CASE
                      WHEN LOWER(BTRIM(COALESCE(t.artist, ''))) = $2 OR LOWER(BTRIM(COALESCE(t.album, ''))) = $2 THEN 80
                      WHEN LOWER(COALESCE(t.artist, '')) LIKE $2 || '%' OR LOWER(COALESCE(t.album, '')) LIKE $2 || '%' THEN 70
                      WHEN (' ' || REGEXP_REPLACE(LOWER(COALESCE(t.artist, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%'
                        OR (' ' || REGEXP_REPLACE(LOWER(COALESCE(t.album, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 60
                      ELSE 50
                    END
                  ) AS _search_relevance,
                  GREATEST(
                    SIMILARITY(LOWER(t.title), $2),
                    SIMILARITY(LOWER(COALESCE(t.artist, '')), $2),
                    SIMILARITY(LOWER(COALESCE(t.album, '')), $2)
                  ) AS _search_similarity
           FROM tracks t
           WHERE t.title ILIKE $1 OR t.artist ILIKE $1 OR t.album ILIKE $1
           ORDER BY _search_relevance DESC, _search_similarity DESC, LOWER(t.title) ASC, t.id ASC
           LIMIT $3`,
          [term, lowered, trackLimit],
        ),
  ]);
  const stripSearchMeta = (source: Record<string, unknown>) => {
    const row = { ...source };
    delete row._search_relevance;
    delete row._search_similarity;
    return row;
  };
  return {
    artists: artists.rows.map(stripSearchMeta),
    albums: albums.rows.map(stripSearchMeta),
    tracks: tracks.rows.map(stripSearchMeta).map(mapTrackRow),
  };
}

export type RankedSearchResultType = 'artist' | 'album' | 'track';

export interface RankedSearchResult {
  type: RankedSearchResultType;
  relevance: number;
  item: unknown;
}

interface RankedSearchDatabaseRow {
  result_type: RankedSearchResultType;
  type_rank: number;
  entity_id: string;
  sort_label: string;
  relevance: number;
  match_similarity: number;
  item: Record<string, unknown>;
}

interface RankedSearchCursor {
  query: string;
  relevance: number;
  similarity: number;
  sortLabel: string;
  typeRank: number;
  id: string;
}

export class InvalidSearchCursorError extends Error {
  constructor(message = 'Invalid search cursor') {
    super(message);
    this.name = 'InvalidSearchCursorError';
  }
}

function encodeRankedSearchCursor(cursor: RankedSearchCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeRankedSearchCursor(cursor: string, query: string): RankedSearchCursor {
  if (!cursor || cursor.length > 2048) throw new InvalidSearchCursorError();

  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<RankedSearchCursor>;
    const normalizedQuery = query.trim().toLowerCase();
    const valid = parsed.query === normalizedQuery
      && Number.isInteger(parsed.relevance)
      && Number(parsed.relevance) >= 50
      && Number(parsed.relevance) <= 100
      && Number.isFinite(parsed.similarity)
      && Number(parsed.similarity) >= 0
      && Number(parsed.similarity) <= 1
      && typeof parsed.sortLabel === 'string'
      && Number.isInteger(parsed.typeRank)
      && Number(parsed.typeRank) >= 1
      && Number(parsed.typeRank) <= 3
      && typeof parsed.id === 'string'
      && parsed.id.length > 0;

    if (!valid) throw new InvalidSearchCursorError();
    return parsed as RankedSearchCursor;
  } catch (error) {
    if (error instanceof InvalidSearchCursorError) throw error;
    throw new InvalidSearchCursorError();
  }
}

export async function searchLibraryRanked(
  query: string,
  userId: string | null,
  opts: { limit?: number; cursor?: string } = {},
): Promise<{ results: RankedSearchResult[]; nextCursor: string | null }> {
  const q = (query || '').trim();
  if (!q) return { results: [], nextCursor: null };

  const lowered = q.toLowerCase();
  const term = `%${q}%`;
  const normalizedArtistKey = normalizeArtistIdentityKey(q);
  const normalizedArtistTerm = normalizedArtistKey ? `%${normalizedArtistKey}%` : null;
  const limit = Math.min(Math.max(Number.isFinite(opts.limit as number) ? Math.floor(opts.limit as number) : 30, 1), 50);
  const cursor = opts.cursor ? decodeRankedSearchCursor(opts.cursor, q) : null;
  const db = await initDB();

  const response = await db.query(
    `WITH candidates AS (
       SELECT 'artist'::text AS result_type,
              1 AS type_rank,
              a.id::text AS entity_id,
              LOWER(a.name) AS sort_label,
              GREATEST(
                CASE
                  WHEN LOWER(BTRIM(a.name)) = $2 THEN 100
                  WHEN LOWER(a.name) LIKE $2 || '%' THEN 85
                  WHEN (' ' || REGEXP_REPLACE(LOWER(a.name), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 75
                  ELSE 65
                END,
                CASE
                  WHEN $3::text IS NOT NULL AND a.normalized_key = $3 THEN 100
                  WHEN $3::text IS NOT NULL AND a.normalized_key LIKE $3 || '%' THEN 85
                  WHEN $3::text IS NOT NULL AND a.normalized_key LIKE $4 THEN 65
                  ELSE 0
                END
              ) AS relevance,
              GREATEST(
                SIMILARITY(LOWER(a.name), $2),
                CASE WHEN $3::text IS NULL THEN 0 ELSE SIMILARITY(COALESCE(a.normalized_key, ''), $3) END
              )::real AS match_similarity,
              JSONB_BUILD_OBJECT('id', a.id, 'name', a.name, 'image_url', ${artistImageSql('a')}) AS item
       FROM artists a
       WHERE a.merged_into IS NULL
         AND (a.name ILIKE $1 OR ($4::text IS NOT NULL AND a.normalized_key LIKE $4))

       UNION ALL

       SELECT 'album'::text AS result_type,
              2 AS type_rank,
              a.id::text AS entity_id,
              LOWER(a.title) AS sort_label,
              GREATEST(
                CASE
                  WHEN LOWER(BTRIM(a.title)) = $2 THEN 100
                  WHEN LOWER(a.title) LIKE $2 || '%' THEN 85
                  WHEN (' ' || REGEXP_REPLACE(LOWER(a.title), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 75
                  WHEN a.title ILIKE $1 THEN 65
                  ELSE 0
                END,
                CASE
                  WHEN LOWER(BTRIM(COALESCE(a.artist_name, ''))) = $2 THEN 80
                  WHEN LOWER(COALESCE(a.artist_name, '')) LIKE $2 || '%' THEN 70
                  WHEN (' ' || REGEXP_REPLACE(LOWER(COALESCE(a.artist_name, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 60
                  WHEN a.artist_name ILIKE $1 THEN 50
                  ELSE 0
                END
              ) AS relevance,
              GREATEST(
                SIMILARITY(LOWER(a.title), $2),
                SIMILARITY(LOWER(COALESCE(a.artist_name, '')), $2)
              )::real AS match_similarity,
              JSONB_BUILD_OBJECT(
                'id', a.id,
                'title', a.title,
                'artist_name', a.artist_name,
                'image_url', a.image_url
              ) AS item
       FROM albums a
       WHERE a.title ILIKE $1 OR a.artist_name ILIKE $1

       UNION ALL

       SELECT 'track'::text AS result_type,
              3 AS type_rank,
              t.id::text AS entity_id,
              LOWER(t.title) AS sort_label,
              GREATEST(
                CASE
                  WHEN LOWER(BTRIM(t.title)) = $2 THEN 100
                  WHEN LOWER(t.title) LIKE $2 || '%' THEN 85
                  WHEN (' ' || REGEXP_REPLACE(LOWER(t.title), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 75
                  WHEN t.title ILIKE $1 THEN 65
                  ELSE 0
                END,
                CASE
                  WHEN LOWER(BTRIM(COALESCE(t.artist, ''))) = $2 OR LOWER(BTRIM(COALESCE(t.album, ''))) = $2 THEN 80
                  WHEN LOWER(COALESCE(t.artist, '')) LIKE $2 || '%' OR LOWER(COALESCE(t.album, '')) LIKE $2 || '%' THEN 70
                  WHEN (' ' || REGEXP_REPLACE(LOWER(COALESCE(t.artist, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%'
                    OR (' ' || REGEXP_REPLACE(LOWER(COALESCE(t.album, '')), '[^[:alnum:]]+', ' ', 'g')) LIKE '% ' || $2 || '%' THEN 60
                  ELSE 50
                END
              ) AS relevance,
              GREATEST(
                SIMILARITY(LOWER(t.title), $2),
                SIMILARITY(LOWER(COALESCE(t.artist, '')), $2),
                SIMILARITY(LOWER(COALESCE(t.album, '')), $2)
              )::real AS match_similarity,
              TO_JSONB(t) || JSONB_BUILD_OBJECT('is_loved', ult.track_id IS NOT NULL) AS item
       FROM tracks t
       LEFT JOIN user_loved_tracks ult
         ON ult.track_id = t.id AND ult.user_id = $5::uuid
       WHERE t.title ILIKE $1 OR t.artist ILIKE $1 OR t.album ILIKE $1
     ), ranked AS (
       SELECT * FROM candidates WHERE relevance >= 50
     )
     SELECT result_type, type_rank, entity_id, sort_label, relevance, match_similarity, item
     FROM ranked
     WHERE $6::integer IS NULL
        OR relevance < $6
        OR (relevance = $6 AND match_similarity < $7::real)
        OR (relevance = $6 AND match_similarity = $7::real AND sort_label > $8)
        OR (relevance = $6 AND match_similarity = $7::real AND sort_label = $8 AND type_rank > $9)
        OR (relevance = $6 AND match_similarity = $7::real AND sort_label = $8 AND type_rank = $9 AND entity_id > $10)
     ORDER BY relevance DESC, match_similarity DESC, sort_label ASC, type_rank ASC, entity_id ASC
     LIMIT $11`,
    [
      term,
      lowered,
      normalizedArtistKey || null,
      normalizedArtistTerm,
      userId,
      cursor?.relevance ?? null,
      cursor?.similarity ?? null,
      cursor?.sortLabel ?? null,
      cursor?.typeRank ?? null,
      cursor?.id ?? null,
      limit + 1,
    ],
  );

  const hasMore = response.rows.length > limit;
  const rows = response.rows.slice(0, limit) as RankedSearchDatabaseRow[];
  const results: RankedSearchResult[] = rows.map((row) => ({
    type: row.result_type,
    relevance: Number(row.relevance),
    item: row.result_type === 'track' ? mapTrackRow(row.item) : row.item,
  }));
  const last = rows[rows.length - 1];
  const nextCursor = hasMore && last
    ? encodeRankedSearchCursor({
        query: lowered,
        relevance: Number(last.relevance),
        similarity: Number(last.match_similarity),
        sortLabel: String(last.sort_label),
        typeRank: Number(last.type_rank),
        id: String(last.entity_id),
      })
    : null;

  return { results, nextCursor };
}

// Returns which of the given track ids still exist — used to prune a restored
// play queue without loading the whole library.
export async function getExistingTrackIds(ids: string[]): Promise<string[]> {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const db = await initDB();
  const res = await db.query('SELECT id FROM tracks WHERE id = ANY($1)', [ids]);
  return res.rows.map((r: any) => r.id as string);
}

export async function getTrackById(trackId: string) {
  const db = await initDB();
  const res = await db.query('SELECT t.*, FALSE AS is_loved FROM tracks t WHERE t.id = $1', [trackId]);
  return res.rows[0] ? mapTrackRow(res.rows[0]) : null;
}

// Path (base64) → { mtime, artHash } for incremental change detection during a
// scan. mtime is epoch ms (null for rows predating the file_mtime column).
export async function getPathsWithMeta(): Promise<Map<string, { mtime: number | null; artHash: string | null; needsReparse: boolean }>> {
  const db = await initDB();
  // format IS NULL marks a row that never parsed successfully: every real parse
  // records a container/codec, while the parse-failure fallback (and the
  // empty-metadata path) leave it null. We key reparse on format rather than
  // album_id because the migrateEntityIds backfill assigns "Unknown Album" to
  // entity-less rows — which would otherwise mask them from the self-heal.
  // Surfacing this lets the incremental walk re-attempt these even when the
  // file mtime is unchanged, so a transient failure (a file scanned mid-copy,
  // a cover sharp couldn't decode) self-heals on the next scan instead of
  // staying stranded — undiscoverable — forever.
  const res = await db.query('SELECT path, file_mtime, art_hash, artwork_version, format FROM tracks');
  const map = new Map<string, { mtime: number | null; artHash: string | null; needsReparse: boolean }>();
  for (const r of res.rows) {
    if (!r.path) continue;
    map.set(r.path, {
      mtime: r.file_mtime != null ? Number(r.file_mtime) : null,
      artHash: r.art_hash ?? null,
      needsReparse: r.format == null || Number(r.artwork_version || 0) < ARTWORK_EXTRACTION_VERSION,
    });
  }
  return map;
}

// Whether any track still references an art hash — drives orphan cleanup.
export async function countTracksByArtHash(hash: string): Promise<number> {
  const db = await initDB();
  const res = await db.query('SELECT 1 FROM tracks WHERE art_hash = $1 LIMIT 1', [hash]);
  return res.rows.length;
}

export interface ArtworkInfo {
  artHash: string | null;
  artworkVersion: number;
  albumId: string | null;
  album: string | null;
  artist: string | null;
  mbAlbumId: string | null;
  mbReleaseGroupId: string | null;
  cachedImageUrl: string | null;
}

export async function getArtworkInfoForPath(b64Path: string): Promise<ArtworkInfo | null> {
  const db = await initDB();
  const res = await db.query(`
    SELECT
      t.art_hash,
      t.artwork_version,
      t.album_id,
      COALESCE(a.title, t.album) AS album,
      COALESCE(a.artist_name, t.album_artist, t.artist) AS artist,
      COALESCE(t.mb_album_id, a.mbid) AS mb_album_id,
      COALESCE(t.mb_release_group_id, a.mb_release_group_id) AS mb_release_group_id,
      a.image_url
    FROM tracks t
    LEFT JOIN albums a ON a.id = t.album_id
    WHERE t.path = $1
    LIMIT 1
  `, [b64Path]);
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return {
    artHash: row.art_hash ?? null,
    artworkVersion: Number(row.artwork_version || 0),
    albumId: row.album_id || null,
    album: row.album || null,
    artist: row.artist || null,
    mbAlbumId: row.mb_album_id || null,
    mbReleaseGroupId: row.mb_release_group_id || null,
    cachedImageUrl: row.image_url || null,
  };
}

// Returns a Buffer array of decoded UTF-8 paths matching a specific directory prefix.
//
// Filters at the BYTE level inside Postgres (decode the base64 path to bytea and
// compare the directory prefix + a '/' boundary byte) instead of shipping every
// row to Node and base64-decoding each in a JS loop. Byte-level (not convert_from
// /UTF8) keeps it resilient: it never throws on a path that isn't valid UTF-8.
// Returns only matching rows — the seq scan is unindexed but vastly cheaper than
// transferring the whole tracks table at 100k+.
export async function getPathsForDirectory(dirPath: string): Promise<Buffer[]> {
  const db = await initDB();
  const dirBuf = Buffer.from(dirPath, 'utf8');
  // Index range scan on decoded_path (raw path bytes): the directory itself, or
  // anything under "<dir>/". 0x2F is '/', 0x30 the next byte, so [dir||'/', dir||0x30)
  // is exactly the subtree. Byte-identical to the old substring+boundary match,
  // but index-backed instead of decoding every row.
  const lower = Buffer.concat([dirBuf, Buffer.from([0x2f])]); // dir + '/'
  const upper = Buffer.concat([dirBuf, Buffer.from([0x30])]); // dir + (0x2F + 1)
  const res = await db.query(
    `SELECT path FROM tracks
     WHERE decoded_path = $1 OR (decoded_path >= $2 AND decoded_path < $3)`,
    [dirBuf, lower, upper]
  );
  return res.rows.map((r: any) => Buffer.from(r.path, 'base64'));
}

// File paths (raw bytes) of these tracks, for re-reading their tags.
export async function getTrackPathsByIds(trackIds: string[]): Promise<Buffer[]> {
  if (trackIds.length === 0) return [];
  const db = await initDB();
  const res = await db.query('SELECT path FROM tracks WHERE id = ANY($1::text[])', [trackIds]);
  return res.rows.map((r: any) => Buffer.from(r.path, 'base64'));
}

// Records a file whose metadata could not be parsed this pass WITHOUT
// clobbering metadata a previous successful parse already stored. For a
// brand-new path it inserts a minimal row (filename as title, NULL entity ids)
// so the file is tracked and retried later — album_id IS NULL marks it for
// reparse on the next sync walk. For an EXISTING row it only refreshes
// file_mtime/file_size and leaves title/artist_id/album_id/duration intact: a
// transient failure (a file scanned mid-copy, a worker that died, a cover sharp
// couldn't decode) must never destroy good data or replace a real title with
// the filename. Mirrors addTrack's id/path derivation so it targets the same row.
export async function recordUnparsedTrack(track: { path: string; title: string; fileMtime: number | null; fileSize: number | null }): Promise<void> {
  const db = await initDB();
  const id = await resolveTrackIdForPath(db, track.path);
  await db.query(
    `INSERT INTO tracks (id, title, path, file_mtime, file_size, decoded_path)
     VALUES ($1, $2, $3, $4, $5, decode($3, 'base64'))
     ON CONFLICT (id) DO UPDATE SET
       file_mtime = COALESCE(EXCLUDED.file_mtime, tracks.file_mtime),
       file_size  = COALESCE(EXCLUDED.file_size, tracks.file_size),
       decoded_path = COALESCE(tracks.decoded_path, EXCLUDED.decoded_path)`,
    [id, sanitizeString(track.title) || path.basename(track.path), track.path, track.fileMtime, track.fileSize]
  );
}

/**
 * The id of the track at `path` (base64): the existing row's, else the id a
 * new row gets. A track keeps its id when its file moves (moveTrackPaths, #78),
 * so the id is not always base64(path) any more: look the row up by its path.
 * A new file whose base64(path) is held by a moved track gets a fresh UUID.
 */
export async function resolveTrackIdForPath(db: Pick<Pool, 'query'>, trackPath: string): Promise<string> {
  const existing = await db.query('SELECT id FROM tracks WHERE path = $1', [trackPath]);
  if (existing.rows[0]) return String(existing.rows[0].id);
  const derived = Buffer.from(trackPath).toString('base64');
  const taken = await db.query('SELECT 1 FROM tracks WHERE id = $1', [derived]);
  return taken.rows.length > 0 ? crypto.randomUUID() : derived;
}

/** What move detection compares for tracks the walk did not find (#78). */
export async function getTracksForMoveMatching(paths: string[]): Promise<Array<{
  path: string; size: number | null; mtime: number | null; duration: number | null;
  title: string | null; artist: string | null; album: string | null;
}>> {
  if (paths.length === 0) return [];
  const db = await initDB();
  const rows: any[] = [];
  for (let at = 0; at < paths.length; at += 5000) {
    const result = await db.query(
      'SELECT path, file_size, file_mtime, duration, title, artist, album FROM tracks WHERE path = ANY($1::text[])',
      [paths.slice(at, at + 5000)],
    );
    rows.push(...result.rows);
  }
  return rows.map((row) => ({
    path: String(row.path),
    size: row.file_size != null ? Number(row.file_size) : null,
    mtime: row.file_mtime != null ? Number(row.file_mtime) : null,
    duration: row.duration != null ? Number(row.duration) : null,
    title: row.title ?? null,
    artist: row.artist ?? null,
    album: row.album ?? null,
  }));
}

/**
 * Moves tracks to their new paths in place (#78): the row, its id and
 * everything attached to it (playlist entries, likes, play history, analysis)
 * stay. One transaction; a move whose new path is already a track is skipped.
 * `mtime` null keeps the stored modified time (so the next walk re-reads the
 * file). Returns the moves applied.
 */
export async function moveTrackPaths(moves: Array<{ from: string; to: string; size: number; mtime: number | null }>): Promise<Array<{ from: string; to: string }>> {
  if (moves.length === 0) return [];
  const db = await initDB();
  const client = await db.connect();
  const applied: Array<{ from: string; to: string }> = [];
  try {
    await client.query('BEGIN');
    for (const move of moves) {
      const result = await client.query(
        `UPDATE tracks
            SET path = $2,
                decoded_path = decode($2, 'base64'),
                file_size = $3,
                file_mtime = COALESCE($4, file_mtime)
          WHERE path = $1
            AND NOT EXISTS (SELECT 1 FROM tracks other WHERE other.path = $2)`,
        [move.from, move.to, move.size, move.mtime],
      );
      if (result.rowCount) applied.push({ from: move.from, to: move.to });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return applied;
}

/** Writes a scanned track; returns its id (see resolveTrackIdForPath). */
export async function addTrack(track: any): Promise<string> {
  const db = await initDB();
  const id = await resolveTrackIdForPath(db, track.path);
  
  // Sanitize strings to remove null bytes which crash Postgres
  const sanitizeArray = (arr: any) => Array.isArray(arr) ? arr.map(sanitizeString) : arr;

  await db.query(`
    INSERT INTO tracks (id, title, artist, album_artist, artists, album, genre, duration, track_number, disc_number, year, release_type, is_compilation, path, bitrate, format, artist_id, album_id, genre_id, genres, isrc, mb_recording_id, mb_track_id, mb_album_id, mb_artist_id, mb_album_artist_id, mb_release_group_id, mb_work_id, raw_urls, art_hash, artwork_version, file_mtime, file_size, decoded_path, lossless, release_country, lyrics_language, origin_read_at, original_year, origin_read_version, label, release_date, original_date, media, catalog_number, barcode, release_status, copyright, disc_subtitle, explicit)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, decode($14, 'base64'), $34, $35, $36, CASE WHEN $37::boolean THEN NOW() END, $38, CASE WHEN $37::boolean THEN $39::smallint END, $40, $41, $42, $43, $44, $45, $46, $47, $48, $49)
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      artist = EXCLUDED.artist,
      album_artist = EXCLUDED.album_artist,
      artists = EXCLUDED.artists,
      album = EXCLUDED.album,
      genre = EXCLUDED.genre,
      -- A measured length (header_duration set) stays while the file's header
      -- still claims the same wrong length; a new claim means a new file.
      duration = CASE WHEN abs(EXCLUDED.duration - tracks.header_duration) < 0.5 THEN tracks.duration ELSE EXCLUDED.duration END,
      header_duration = CASE WHEN abs(EXCLUDED.duration - tracks.header_duration) < 0.5 THEN tracks.header_duration END,
      track_number = EXCLUDED.track_number,
      disc_number = EXCLUDED.disc_number,
      year = EXCLUDED.year,
      release_type = EXCLUDED.release_type,
      is_compilation = EXCLUDED.is_compilation,
      path = EXCLUDED.path,
      bitrate = EXCLUDED.bitrate,
      format = EXCLUDED.format,
      artist_id = EXCLUDED.artist_id,
      album_id = EXCLUDED.album_id,
      genres = EXCLUDED.genres,
      isrc = EXCLUDED.isrc,
      mb_recording_id = EXCLUDED.mb_recording_id,
      mb_track_id = EXCLUDED.mb_track_id,
      mb_album_id = EXCLUDED.mb_album_id,
      mb_artist_id = EXCLUDED.mb_artist_id,
      mb_album_artist_id = EXCLUDED.mb_album_artist_id,
      mb_release_group_id = EXCLUDED.mb_release_group_id,
      mb_work_id = EXCLUDED.mb_work_id,
      raw_urls = EXCLUDED.raw_urls,
      -- COALESCE so a metadata-parse-failure re-insert (which passes no art
      -- fields) never wipes an already-encoded cover.
      art_hash = COALESCE(EXCLUDED.art_hash, tracks.art_hash),
      artwork_version = COALESCE(EXCLUDED.artwork_version, tracks.artwork_version),
      file_mtime = COALESCE(EXCLUDED.file_mtime, tracks.file_mtime),
      file_size = COALESCE(EXCLUDED.file_size, tracks.file_size),
      decoded_path = EXCLUDED.decoded_path,
      -- COALESCE so a null (unknown) never wipes a known lossless flag.
      lossless = COALESCE(EXCLUDED.lossless, tracks.lossless),
      -- A scan that read the extra tags replaces them (a removed tag clears);
      -- one that didn't (a parse failure) leaves them.
      release_country = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.release_country ELSE tracks.release_country END,
      lyrics_language = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.lyrics_language ELSE tracks.lyrics_language END,
      origin_read_at = COALESCE(EXCLUDED.origin_read_at, tracks.origin_read_at),
      original_year = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.original_year ELSE tracks.original_year END,
      label = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.label ELSE tracks.label END,
      release_date = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.release_date ELSE tracks.release_date END,
      original_date = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.original_date ELSE tracks.original_date END,
      media = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.media ELSE tracks.media END,
      catalog_number = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.catalog_number ELSE tracks.catalog_number END,
      barcode = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.barcode ELSE tracks.barcode END,
      release_status = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.release_status ELSE tracks.release_status END,
      copyright = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.copyright ELSE tracks.copyright END,
      disc_subtitle = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.disc_subtitle ELSE tracks.disc_subtitle END,
      explicit = CASE WHEN EXCLUDED.origin_read_at IS NOT NULL THEN EXCLUDED.explicit ELSE tracks.explicit END,
      origin_read_version = COALESCE(EXCLUDED.origin_read_version, tracks.origin_read_version)
    WHERE
      tracks.title IS DISTINCT FROM EXCLUDED.title OR
      tracks.artist IS DISTINCT FROM EXCLUDED.artist OR
      tracks.album_artist IS DISTINCT FROM EXCLUDED.album_artist OR
      tracks.artists IS DISTINCT FROM EXCLUDED.artists OR
      tracks.album IS DISTINCT FROM EXCLUDED.album OR
      tracks.genre IS DISTINCT FROM EXCLUDED.genre OR
      tracks.duration IS DISTINCT FROM EXCLUDED.duration OR
      tracks.track_number IS DISTINCT FROM EXCLUDED.track_number OR
      tracks.disc_number IS DISTINCT FROM EXCLUDED.disc_number OR
      tracks.year IS DISTINCT FROM EXCLUDED.year OR
      tracks.release_type IS DISTINCT FROM EXCLUDED.release_type OR
      tracks.is_compilation IS DISTINCT FROM EXCLUDED.is_compilation OR
      tracks.path IS DISTINCT FROM EXCLUDED.path OR
      tracks.bitrate IS DISTINCT FROM EXCLUDED.bitrate OR
      tracks.format IS DISTINCT FROM EXCLUDED.format OR
      tracks.artist_id IS DISTINCT FROM EXCLUDED.artist_id OR
      tracks.album_id IS DISTINCT FROM EXCLUDED.album_id OR
      tracks.genres IS DISTINCT FROM EXCLUDED.genres OR
      tracks.isrc IS DISTINCT FROM EXCLUDED.isrc OR
      tracks.mb_recording_id IS DISTINCT FROM EXCLUDED.mb_recording_id OR
      tracks.mb_track_id IS DISTINCT FROM EXCLUDED.mb_track_id OR
      tracks.mb_album_id IS DISTINCT FROM EXCLUDED.mb_album_id OR
      tracks.mb_artist_id IS DISTINCT FROM EXCLUDED.mb_artist_id OR
      tracks.mb_album_artist_id IS DISTINCT FROM EXCLUDED.mb_album_artist_id OR
      tracks.mb_release_group_id IS DISTINCT FROM EXCLUDED.mb_release_group_id OR
      tracks.mb_work_id IS DISTINCT FROM EXCLUDED.mb_work_id OR
      tracks.raw_urls IS DISTINCT FROM EXCLUDED.raw_urls OR
      tracks.decoded_path IS DISTINCT FROM EXCLUDED.decoded_path OR
      -- Trigger the upsert when only the artwork or the file mtime changed, so
      -- a re-tag (identical text metadata, new cover) still records the update.
      (EXCLUDED.art_hash IS NOT NULL AND tracks.art_hash IS DISTINCT FROM EXCLUDED.art_hash) OR
      (EXCLUDED.artwork_version IS NOT NULL AND tracks.artwork_version IS DISTINCT FROM EXCLUDED.artwork_version) OR
      (EXCLUDED.file_mtime IS NOT NULL AND tracks.file_mtime IS DISTINCT FROM EXCLUDED.file_mtime) OR
      (EXCLUDED.file_size IS NOT NULL AND tracks.file_size IS DISTINCT FROM EXCLUDED.file_size) OR
      (EXCLUDED.lossless IS NOT NULL AND tracks.lossless IS DISTINCT FROM EXCLUDED.lossless) OR
      (EXCLUDED.origin_read_at IS NOT NULL AND (tracks.origin_read_at IS NULL
        OR tracks.release_country IS DISTINCT FROM EXCLUDED.release_country
        OR tracks.lyrics_language IS DISTINCT FROM EXCLUDED.lyrics_language
        OR tracks.original_year IS DISTINCT FROM EXCLUDED.original_year
        OR tracks.label IS DISTINCT FROM EXCLUDED.label
        OR tracks.release_date IS DISTINCT FROM EXCLUDED.release_date
        OR tracks.original_date IS DISTINCT FROM EXCLUDED.original_date
        OR tracks.media IS DISTINCT FROM EXCLUDED.media
        OR tracks.catalog_number IS DISTINCT FROM EXCLUDED.catalog_number
        OR tracks.barcode IS DISTINCT FROM EXCLUDED.barcode
        OR tracks.release_status IS DISTINCT FROM EXCLUDED.release_status
        OR tracks.copyright IS DISTINCT FROM EXCLUDED.copyright
        OR tracks.disc_subtitle IS DISTINCT FROM EXCLUDED.disc_subtitle
        OR tracks.explicit IS DISTINCT FROM EXCLUDED.explicit
        OR tracks.origin_read_version IS DISTINCT FROM EXCLUDED.origin_read_version))
  `, [
    id,
    sanitizeString(track.title) || path.basename(track.path),
    sanitizeString(track.artist) || null,
    sanitizeString(track.albumArtist) || null,
    track.artists ? JSON.stringify(sanitizeArray(track.artists)) : null,
    sanitizeString(track.album) || null,
    sanitizeString(track.genre) || null,
    track.duration || 0,
    track.trackNumber || null,
    track.discNumber || null,
    track.year || null,
    track.releaseType || null,
    !!track.isCompilation,
    track.path,
    track.bitrate || null,
    track.format || null,
    track.artistId || null,
    track.albumId || null,
    // genre_id comes from the fused genres and styles (genreTaxonomy/trackGenres.ts).
    null,
    track.genres ? JSON.stringify(sanitizeArray(track.genres)) : null,
    track.isrc || null,
    track.mbRecordingId || null,
    track.mbTrackId || null,
    track.mbAlbumId || null,
    track.mbArtistId || null,
    track.mbAlbumArtistId || null,
    track.mbReleaseGroupId || null,
    track.mbWorkId || null,
    track.rawUrls ? JSON.stringify(track.rawUrls) : null,
    track.artHash ?? null,
    track.artworkVersion ?? null,
    track.fileMtime ?? null,
    track.fileSize ?? null,
    typeof track.lossless === 'boolean' ? track.lossless : null,
    // Raw file values, kept as tagged (normalised in trackOrigin.service).
    track.originRead ? sanitizeString(track.releaseCountry) || null : null,
    track.originRead ? sanitizeString(track.lyricsLanguage) || null : null,
    track.originRead === true,
    track.originRead && Number(track.originalYear) > 0 ? Math.round(Number(track.originalYear)) : null,
    ORIGIN_READ_VERSION,
    track.originRead ? sanitizeString(track.label) || null : null,
    track.originRead ? sanitizeString(track.releaseDate) || null : null,
    track.originRead ? sanitizeString(track.originalDate) || null : null,
    track.originRead ? sanitizeString(track.media) || null : null,
    track.originRead ? sanitizeString(track.catalogNumber) || null : null,
    track.originRead ? sanitizeString(track.barcode) || null : null,
    track.originRead ? sanitizeString(track.releaseStatus) || null : null,
    track.originRead ? sanitizeString(track.copyright) || null : null,
    track.originRead ? sanitizeString(track.discSubtitle) || null : null,
    track.originRead && typeof track.explicit === 'boolean' ? track.explicit : null,
  ]);

  const associationNames = Array.isArray(track.genres) && track.genres.length > 0
    ? track.genres
    : splitGenreNames(track.genre);
  await replaceTrackGenreAssociations(db, id, associationNames.length > 0 ? associationNames : [UNKNOWN_GENRE]);

  if (track.audioFeatures) {
    const vector8dStr = `[${track.audioFeatures.acoustic_vector.join(',')}]`;
    await db.query(`
      INSERT INTO track_features (track_id, bpm, acoustic_vector_8d)
      VALUES ($1, $2, $3)
      ON CONFLICT (track_id) DO UPDATE SET
        bpm = EXCLUDED.bpm,
        acoustic_vector_8d = EXCLUDED.acoustic_vector_8d
      WHERE track_features.bpm IS DISTINCT FROM EXCLUDED.bpm OR track_features.acoustic_vector_8d IS DISTINCT FROM EXCLUDED.acoustic_vector_8d
    `, [id, track.audioFeatures.bpm, vector8dStr]);
  }
  return id;
}

// One-time backfill of file_size for rows scanned before the column existed.
// Cheap: it only stats files (no metadata parse) for rows missing a size and
// updates them. Once every on-disk track has a size this is a no-op query, so
// it is safe to call at the end of every scan.
export async function backfillTrackFileSizes(): Promise<number> {
  const db = await initDB();
  const res = await db.query('SELECT id, path FROM tracks WHERE file_size IS NULL AND path IS NOT NULL');
  if (res.rows.length === 0) return 0;
  let updated = 0;
  const CONCURRENCY = 16;
  for (let i = 0; i < res.rows.length; i += CONCURRENCY) {
    const batch = res.rows.slice(i, i + CONCURRENCY);
    await Promise.all(batch.map(async (row: any) => {
      try {
        const realPath = Buffer.from(row.path, 'base64'); // raw filesystem-path bytes
        const stat = await fs.promises.stat(realPath);
        await db.query('UPDATE tracks SET file_size = $2 WHERE id = $1', [row.id, stat.size]);
        updated++;
      } catch {
        // File missing/unreadable — leave NULL; nothing to surface.
      }
    }));
  }
  return updated;
}

export async function addTrackFeatures(trackId: string, audioFeatures: {
  bpm: number;
  acoustic_vector: number[];
  embedding_vector?: number[];
  style_scores?: number[] | null;
  analysis_windows?: string;
  is_simulated?: boolean;
  feature_version?: number;
  moods?: Record<AudioMood, number> | null;
  mood_themes?: number[] | null;
  /** The real length, when the analysis had to measure it (see header_duration). */
  measured_duration?: number | null;
}): Promise<{ correctedDuration: { from: number | null; to: number } | null }> {
  const db = await initDB();
  const vector8dStr = `[${audioFeatures.acoustic_vector.slice(0, 8).join(',')}]`;
  const simulated = audioFeatures.is_simulated ?? false;
  const embStr = audioFeatures.embedding_vector && audioFeatures.embedding_vector.length > 0
    ? `[${audioFeatures.embedding_vector.join(',')}]`
    : null;
  // Simulated features never carry style scores; a stale row from an earlier
  // real analysis must not outlive the features it came from.
  const styleScores = !simulated && Array.isArray(audioFeatures.style_scores)
    && audioFeatures.style_scores.length === STYLE_SCORE_COUNT
    ? audioFeatures.style_scores
    : null;

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      INSERT INTO track_features (track_id, bpm, acoustic_vector_8d, embedding_vector, is_simulated, feature_version)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (track_id) DO UPDATE SET
        bpm = EXCLUDED.bpm,
        acoustic_vector_8d = EXCLUDED.acoustic_vector_8d,
        embedding_vector = EXCLUDED.embedding_vector,
        is_simulated = EXCLUDED.is_simulated,
        feature_version = EXCLUDED.feature_version
    `, [trackId, audioFeatures.bpm, vector8dStr, embStr, simulated, audioFeatures.feature_version ?? 1]);
    if (styleScores) {
      await client.query(`
        INSERT INTO track_style_scores (track_id, scores, model, windows, genre_version, analyzed_at)
        VALUES ($1, $2::real[], $3, $4, $5, NOW())
        ON CONFLICT (track_id) DO UPDATE SET
          scores = EXCLUDED.scores,
          model = EXCLUDED.model,
          windows = EXCLUDED.windows,
          genre_version = EXCLUDED.genre_version,
          analyzed_at = EXCLUDED.analyzed_at
      `, [trackId, styleScores, STYLE_SCORE_MODEL, audioFeatures.analysis_windows || 'unknown', STYLE_SCORE_VERSION]);
    } else {
      await client.query('DELETE FROM track_style_scores WHERE track_id = $1', [trackId]);
    }
    if (!simulated && audioFeatures.moods) {
      await upsertTrackMoods(client, trackId, { moods: audioFeatures.moods, mood_themes: audioFeatures.mood_themes ?? null }, 'analysis');
    } else if (simulated) {
      await client.query('DELETE FROM track_moods WHERE track_id = $1', [trackId]);
    }
    let correctedDuration: { from: number | null; to: number } | null = null;
    const measured = audioFeatures.measured_duration;
    if (!simulated && typeof measured === 'number' && Number.isFinite(measured) && measured > 0) {
      // The stored length came from a header that misstates it: keep the claim
      // in header_duration (the first one, if measured before) and store the
      // real length.
      const res = await client.query(`
        UPDATE tracks t SET header_duration = COALESCE(t.header_duration, t.duration), duration = $2
        FROM (SELECT duration FROM tracks WHERE id = $1) old
        WHERE t.id = $1 AND (t.duration IS NULL OR abs(t.duration - $2) > 1)
        RETURNING old.duration AS previous
      `, [trackId, measured]);
      if (res.rowCount) correctedDuration = { from: res.rows[0].previous ?? null, to: measured };
    }
    await client.query('COMMIT');
    // New style scores feed fusion (debounced; at most every 10 minutes during a run).
    void import('../services/genreTaxonomy').then(m => m.scheduleFusion()).catch(() => {});
    return { correctedDuration };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Writes a track's moods (shared/audioMoods.ts). */
export async function upsertTrackMoods(
  db: Pool | PoolClient,
  trackId: string,
  scores: { moods: Record<AudioMood, number>; mood_themes: number[] | null },
  method: 'analysis' | 'embedding',
) {
  const m = scores.moods;
  await db.query(`
    INSERT INTO track_moods (track_id, happy, sad, relaxed, aggressive, party, themes, method, mood_version, scored_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7::real[], $8, $9, NOW())
    ON CONFLICT (track_id) DO UPDATE SET
      happy = EXCLUDED.happy, sad = EXCLUDED.sad, relaxed = EXCLUDED.relaxed,
      aggressive = EXCLUDED.aggressive, party = EXCLUDED.party, themes = EXCLUDED.themes,
      method = EXCLUDED.method, mood_version = EXCLUDED.mood_version, scored_at = EXCLUDED.scored_at`,
  [trackId, m.happy, m.sad, m.relaxed, m.aggressive, m.party, scores.mood_themes, method, MOOD_SCORE_VERSION]);
}

// ─── Loudness (EBU R128) ──────────────────────────────────────────────
// Stored on track_features but written independently of the Python feature
// pipeline. Upserts ONLY the loudness columns so it never clobbers bpm/vectors.
// Passing (null, null) records a measurement FAILURE (sentinel timestamp set,
// values left NULL) so the track isn't re-attempted on every scan/playback.
export async function setTrackLoudness(
  trackId: string,
  lufs: number | null,
  truePeakDbfs: number | null,
): Promise<void> {
  const db = await initDB();
  await db.query(`
    INSERT INTO track_features (track_id, loudness_lufs, true_peak_dbfs, loudness_measured_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (track_id) DO UPDATE SET
      loudness_lufs = EXCLUDED.loudness_lufs,
      true_peak_dbfs = EXCLUDED.true_peak_dbfs,
      loudness_measured_at = EXCLUDED.loudness_measured_at
  `, [trackId, lufs, truePeakDbfs]);
}

// Batch read for the client's per-track gain. Skips failure-sentinel rows
// (loudness_lufs IS NULL) so callers only see real measurements.
export async function getTrackLoudnessByIds(
  ids: string[],
): Promise<{ track_id: string; loudness_lufs: number; true_peak_dbfs: number | null }[]> {
  if (!ids || ids.length === 0) return [];
  const db = await initDB();
  const res = await db.query(`
    SELECT track_id, loudness_lufs, true_peak_dbfs
    FROM track_features
    WHERE track_id = ANY($1) AND loudness_lufs IS NOT NULL
  `, [ids]);
  return res.rows.map((r: any) => ({
    track_id: r.track_id,
    loudness_lufs: Number(r.loudness_lufs),
    true_peak_dbfs: r.true_peak_dbfs == null ? null : Number(r.true_peak_dbfs),
  }));
}

// Album-mode loudness: one gain for the whole album so intra-album dynamics
// survive. Approximated as the duration-weighted energy mean of the album's
// measured tracks (loudness is power-like → weight 10^(LUFS/10)); album peak is
// the loudest member's true peak. Reuses per-track data — no second decode.
export async function getAlbumLoudness(
  albumId: string | null | undefined,
): Promise<{ lufs: number; truePeakDbfs: number } | null> {
  if (!albumId) return null;
  const db = await initDB();
  const res = await db.query(`
    SELECT tf.loudness_lufs AS lufs, tf.true_peak_dbfs AS peak, t.duration AS duration
    FROM tracks t
    JOIN track_features tf ON tf.track_id = t.id
    WHERE t.album_id = $1 AND tf.loudness_lufs IS NOT NULL
  `, [albumId]);
  if (res.rowCount === 0) return null;
  let energySum = 0, weightSum = 0, peak = -Infinity;
  for (const r of res.rows as any[]) {
    const lufs = Number(r.lufs);
    if (!Number.isFinite(lufs)) continue;
    const w = Number(r.duration) > 0 ? Number(r.duration) : 1; // equal weight if duration missing
    energySum += w * Math.pow(10, lufs / 10);
    weightSum += w;
    const p = Number(r.peak);
    if (Number.isFinite(p) && p > peak) peak = p;
  }
  if (weightSum <= 0 || energySum <= 0) return null;
  // Unknown peak → assume full scale (0 dBFS) so the client's limiter stays conservative.
  return { lufs: 10 * Math.log10(energySum / weightSum), truePeakDbfs: Number.isFinite(peak) ? peak : 0 };
}

// Tracks that have never had a loudness measurement attempted (no row, or a
// row without the sentinel). Same shape processAnalysisBatch/processLoudnessBatch consume.
export async function getTracksWithoutLoudness(): Promise<{ id: string; filePath: Buffer; title: string; artist: string | null }[]> {
  const db = await initDB();
  const res = await db.query(`
    SELECT t.id, t.path, t.title, t.artist
    FROM tracks t
    LEFT JOIN track_features tf ON t.id = tf.track_id
    WHERE tf.loudness_measured_at IS NULL
    ORDER BY t.title
  `);
  return res.rows.map((r: any) => ({
    id: r.id,
    filePath: Buffer.from(r.path, 'base64'),
    title: r.title,
    artist: r.artist || null,
  }));
}

// Tracks whose loudness measurement was attempted but failed (sentinel set, no
// value) — for the "retry failures" backfill mode.
export async function getTracksWithFailedLoudness(): Promise<{ id: string; filePath: Buffer; title: string; artist: string | null }[]> {
  const db = await initDB();
  const res = await db.query(`
    SELECT t.id, t.path, t.title, t.artist
    FROM tracks t
    JOIN track_features tf ON t.id = tf.track_id
    WHERE tf.loudness_measured_at IS NOT NULL AND tf.loudness_lufs IS NULL
    ORDER BY t.title
  `);
  return res.rows.map((r: any) => ({
    id: r.id,
    filePath: Buffer.from(r.path, 'base64'),
    title: r.title,
    artist: r.artist || null,
  }));
}

/** Coverage uses exactly the same completion rule as incremental analysis. */
export async function getLibraryDirectoryStats(): Promise<LibraryDirectoryStats[]> {
  const dirs = await getDirectories();
  if (dirs.length === 0) return [];
  const db = await initDB();
  const result = await db.query<{
    path: string; has_metadata: boolean; analyzed: boolean;
    missing_analysis: boolean; outdated_analysis: boolean;
  }>(`
    SELECT t.path,
           (COALESCE(t.artist, '') <> '' OR COALESCE(t.album, '') <> '') AS has_metadata,
           NOT ${PENDING_AUDIO_FEATURES_SQL} AS analyzed,
           tf.acoustic_vector_8d IS NULL AS missing_analysis,
           (tf.acoustic_vector_8d IS NOT NULL AND tf.feature_version < $1) AS outdated_analysis
    FROM tracks t
    LEFT JOIN track_features tf ON t.id = tf.track_id
  `, [AUDIO_FEATURE_VERSION]);
  // Decode byte-encoded filesystem paths once, retaining directory boundaries.
  const tracks = result.rows.map(row => ({ ...row, path: Buffer.from(row.path, 'base64').toString('utf8') }));
  return dirs.map((directory: string) => {
    const prefix = directory.endsWith('/') ? directory : directory + '/';
    const stats: LibraryDirectoryStats = {
      path: directory, totalTracks: 0, withMetadata: 0, analyzed: 0, missingAnalysis: 0, outdatedAnalysis: 0,
    };
    for (const track of tracks) {
      if (!track.path.startsWith(prefix)) continue;
      stats.totalTracks++;
      if (track.has_metadata) stats.withMetadata++;
      if (track.analyzed) stats.analyzed++;
      if (track.missing_analysis) stats.missingAnalysis++;
      if (track.outdated_analysis) stats.outdatedAnalysis++;
    }
    return stats;
  });
}

export async function getTracksWithoutFeatures(): Promise<{ id: string; filePath: Buffer; title: string; artist: string | null; duration: number | null }[]> {
  const db = await initDB();
  const res = await db.query(`
    SELECT t.id, t.path, t.title, t.artist, t.duration
    FROM tracks t
    LEFT JOIN track_features tf ON t.id = tf.track_id
    -- Key on the acoustic vector, not row presence: loudness measurement can
    -- create a track_features row (loudness columns only) before feature
    -- analysis runs, so "row exists" no longer means "features computed".
    WHERE ${PENDING_AUDIO_FEATURES_SQL}
    ORDER BY t.title
  `, [AUDIO_FEATURE_VERSION]);
  return res.rows.map((r: any) => ({
    id: r.id,
    filePath: Buffer.from(r.path, 'base64'),
    title: r.title,
    artist: r.artist || null,
    duration: r.duration ?? null,
  }));
}

export async function getTracksWithSimulatedFeatures(): Promise<{ id: string; filePath: Buffer; title: string; artist: string | null; duration: number | null }[]> {
  const db = await initDB();
  const res = await db.query(`
    SELECT t.id, t.path, t.title, t.artist, t.duration
    FROM tracks t
    JOIN track_features tf ON t.id = tf.track_id
    WHERE tf.is_simulated = TRUE
    ORDER BY t.title
  `);
  return res.rows.map((r: any) => ({
    id: r.id,
    filePath: Buffer.from(r.path, 'base64'),
    title: r.title,
    artist: r.artist || null,
    duration: r.duration ?? null,
  }));
}

export async function getSimulatedFeatureTracks(limit = 50): Promise<Array<{
  id: string;
  title: string;
  artist: string | null;
  album: string | null;
  filename: string;
  filePath: string;
  bpm: number | null;
}>> {
  const db = await initDB();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 50));
  const res = await db.query(`
    SELECT t.id, t.title, t.artist, t.album, t.path, tf.bpm
    FROM tracks t
    JOIN track_features tf ON t.id = tf.track_id
    WHERE tf.is_simulated = TRUE
    ORDER BY t.artist NULLS LAST, t.title NULLS LAST
    LIMIT $1
  `, [safeLimit]);

  return res.rows.map((r: any) => {
    const decodedPath = Buffer.from(r.path, 'base64').toString('utf8');
    return {
      id: r.id,
      title: r.title,
      artist: r.artist || null,
      album: r.album || null,
      filename: path.basename(decodedPath),
      filePath: decodedPath,
      bpm: r.bpm === null || r.bpm === undefined ? null : Number(r.bpm),
    };
  });
}

export async function addDirectory(dirPath: string) {
  const db = await initDB();
  const id = Buffer.from(dirPath).toString('base64');
  await db.query('INSERT INTO directories (id, path) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [id, dirPath]);
  return { id, path: dirPath };
}

export async function getDirectories() {
  const db = await initDB();
  const res = await db.query('SELECT * FROM directories');
  return res.rows.map((d: any) => d.path);
}

export async function removeDirectory(dirPath: string) {
  const db = await initDB();
  const id = Buffer.from(dirPath, 'utf8').toString('base64');  // Fixed: explicit 'utf8' encoding
  await db.query('DELETE FROM directories WHERE id = $1', [id]);
}

export async function removeTracksByDirectory(dirPath: string) {
  const db = await initDB();

  // Delete every track under the directory via an index range scan on
  // decoded_path (the directory itself, or anything under "<dir>/"). Byte-
  // identical to getPathsForDirectory's match; see it for the range rationale.
  const dirBuf = Buffer.from(dirPath, 'utf8');
  const lower = Buffer.concat([dirBuf, Buffer.from([0x2f])]); // dir + '/'
  const upper = Buffer.concat([dirBuf, Buffer.from([0x30])]); // dir + (0x2F + 1)
  await db.query(
    `DELETE FROM tracks
     WHERE decoded_path = $1 OR (decoded_path >= $2 AND decoded_path < $3)`,
    [dirBuf, lower, upper]
  );
}

// Delete tracks by their stored base64 path values. Sync-walk diffs disk paths
// against tracks.path, while tracks.id may differ on existing libraries.
export async function deleteTracksByPaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const db = await initDB();
  for (let i = 0; i < paths.length; i += 100) {
    const chunk = paths.slice(i, i + 100);
    const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(',');
    await db.query(`DELETE FROM tracks WHERE path IN (${placeholders})`, chunk);
  }
}

/**
 * Safety-net: removes tracks whose decoded file path no longer belongs to any
 * registered directory in the directories table.
 *
 * This catches the edge case where removeTracksByDirectory() found 0 matches
 * due to a subtle path encoding mismatch, leaving stale tracks in the DB even
 * after a directory was correctly de-registered.
 */
export async function purgeOrphanedTracks(): Promise<number> {
  const db = await initDB();

  const [tracksRes, dirsRes] = await Promise.all([
    db.query('SELECT id, path FROM tracks'),
    db.query('SELECT path FROM directories'),
  ]);

  const dirs: Buffer[] = dirsRes.rows.map((r: any) => Buffer.from(r.path as string, 'utf8'));

  const staleIds: string[] = [];
  for (const row of tracksRes.rows) {
    const fileBuf = Buffer.from(row.path as string, 'base64');
    const belongs = dirs.some(dirBuf => {
      const prefixMatches =
        fileBuf.length >= dirBuf.length &&
        fileBuf.slice(0, dirBuf.length).equals(dirBuf);
      const atBoundary =
        fileBuf.length === dirBuf.length ||
        fileBuf[dirBuf.length] === 0x2f; // '/'
      return prefixMatches && atBoundary;
    });
    if (!belongs) staleIds.push(row.id as string);
  }

  if (staleIds.length > 0) {
    console.log(`[DB] purgeOrphanedTracks: removing ${staleIds.length} tracks with no registered directory`);
    for (let i = 0; i < staleIds.length; i += 100) {
      const chunk = staleIds.slice(i, i + 100);
      const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(',');
      await db.query(`DELETE FROM tracks WHERE id IN (${placeholders})`, chunk);
    }
  }

  return staleIds.length;
}

/**
 * Remove albums, artists, and genres that have zero tracks still referencing them.
 * Call this after any bulk track deletion (folder removal, sync-walk pruning) to prevent
 * ghost entries appearing in the library UI.
 */
export async function purgeOrphanedEntities(): Promise<{ albums: number; artists: number; genres: number }> {
  const db = await initDB();

  const [albumRes, artistRes, genreRes] = await Promise.all([
    db.query(`
      DELETE FROM albums
      WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks WHERE album_id IS NOT NULL)
      RETURNING id
    `),
    db.query(`
      WITH credited_artist_names AS (
        SELECT DISTINCT lower(btrim(credited_artist.name)) AS name
        FROM tracks t
        CROSS JOIN LATERAL jsonb_array_elements_text(
          CASE
            WHEN t.artists IS NOT NULL AND btrim(t.artists) LIKE '[%' THEN t.artists::jsonb
            ELSE '[]'::jsonb
          END
        ) AS credited_artist(name)
      )
      DELETE FROM artists a
      WHERE a.merged_into IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM tracks t
        WHERE t.artist_id = a.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM credited_artist_names credited
        WHERE credited.name = lower(btrim(a.name))
      )
      AND NOT EXISTS (
        -- Keep artists referenced only via track_artist_credits (producers,
        -- composers, featured credits whose name isn't in any track.artists JSON).
        -- Without this guard the ON DELETE CASCADE on track_artist_credits.artist_id
        -- silently destroys credit-only artists on every rescan. Index-backed via
        -- track_artist_credits_artist_role_idx.
        SELECT 1
        FROM track_artist_credits tac
        WHERE tac.artist_id = a.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM artists redirect
        WHERE redirect.merged_into = a.id
      )
      RETURNING id
    `),
    db.query(`
      DELETE FROM genres g
      WHERE g.merged_into IS NULL
        AND NOT EXISTS (SELECT 1 FROM tracks t WHERE t.genre_id = g.id)
        AND NOT EXISTS (SELECT 1 FROM track_genres tg WHERE tg.genre_id = g.id)
        AND NOT EXISTS (SELECT 1 FROM genres alias WHERE alias.merged_into = g.id)
        -- A file tag's spelling row stays for the spelling review.
        AND NOT EXISTS (SELECT 1 FROM track_tags tt WHERE lower(tt.tag) = lower(g.name))
      RETURNING id
    `),
  ]);

  // Clear in-memory caches so subsequent getOrCreate* calls re-fetch from DB
  clearEntityCaches();

  return {
    albums: albumRes.rowCount ?? 0,
    artists: artistRes.rowCount ?? 0,
    genres: genreRes.rowCount ?? 0,
  };
}

export async function recordSkip(trackId: string) {
  const db = await initDB();
  // Penalize rating slightly for skips
  await db.query(`
    UPDATE tracks 
    SET rating = GREATEST(rating - 1, 0)
    WHERE id = $1
  `, [trackId]);
}

// ==========================================
// ENTITY HELPERS (Artists, Albums, Genres)
// ==========================================

// Constants for missing metadata
const UNKNOWN_ARTIST = 'Unknown Artist';
const UNKNOWN_ALBUM = 'Unknown Album';
const UNKNOWN_GENRE = 'Unknown Genre';
const FEATURE_ARTIST_BACKFILL_SETTING = 'artistCreditFeatureBackfillV1';
const ARTIST_CANONICALIZATION_SETTING = 'artistCanonicalizationV1';
const COMPOUND_CREDIT_SPLIT_SETTING = 'artistCompoundCreditSplitV1';
const ALBUM_ARTIST_NAME_SYNC_SETTING = 'albumArtistNameSyncV1';

// "Various Artists" and its inevitable siblings are compilation pseudo-entities,
// not real performers. This is the single source of truth used to (a) flag
// artists.is_va_pseudo so they're hidden from artist-facing surfaces, and
// (b) keep a compilation track's primary artist_id pointed at its real
// performer instead of folding every performer onto one "Various Artists" row.
const COMPILATION_ARTIST_NAMES = new Set([
  'various artists', 'various', 'va', 'v/a', 'compilation', 'compilations',
]);
export function isCompilationArtistName(name: string | null | undefined): boolean {
  return !!name && COMPILATION_ARTIST_NAMES.has(name.trim().toLowerCase());
}
// Same membership test expressed as a SQL boolean against a `name` column, so
// the set lives in exactly one place. Returns e.g.
// `LOWER(BTRIM(name)) IN ('various artists', ...)`.
function compilationArtistNameSql(nameExpr: string): string {
  const list = [...COMPILATION_ARTIST_NAMES]
    .map(n => `'${n.replace(/'/g, "''")}'`)
    .join(', ');
  return `LOWER(BTRIM(${nameExpr})) IN (${list})`;
}

// The canonical artist identity key, shared with the client.
export { normalizeArtistIdentityKey };

function scoreArtistDisplayName(name: string): number {
  let score = 0;
  if (/[^\x00-\x7F]/.test(name)) score += 4;
  if (/[’'`´.-]/.test(name)) score += 2;
  if (/[a-z]/.test(name)) score += 1;
  if (name === name.toUpperCase() && /[A-Z]/.test(name) && name.length <= 4) score -= 2;
  return score;
}

export function normalizeArtistNames(
  rawArtistsField: string[] | string | null | undefined,
  fallbackArtist?: string | null
): string[] {
  const rawNames = Array.isArray(rawArtistsField)
    ? rawArtistsField
    : rawArtistsField
      ? [rawArtistsField]
      : fallbackArtist
        ? [fallbackArtist]
        : [];

  return uniqueArtistNames(rawNames.flatMap(name => splitArtistNames(name)));
}

export function getPrimaryArtistName(
  albumArtist: string | null | undefined,
  trackArtist: string | null | undefined,
  artistNames: string[]
): string | null {
  const albumArtistNames = normalizeArtistNames(albumArtist, null);
  if (albumArtistNames.length > 0) return albumArtistNames[0];
  if (artistNames.length > 0) return artistNames[0];
  return trackArtist?.trim() || null;
}

// Utility for splitting multiple genres (e.g., "Folk, Country, Rock")
export function splitGenreNames(genreStr: string | null | undefined): string[] {
  if (!genreStr) return [];
  // Only split on comma or semicolon. Do NOT split on slash or ampersand
  // as this breaks genres like 'Pop/Rock', 'Dance/Electronic', and 'R&B'.
  const parts = genreStr.split(/[,;]/).map(s => s.trim()).filter(Boolean);
  return parts.length > 0 ? parts : [];
}

// In-memory caches to reduce DB round-trips during scanning
const artistCache = new Map<string, string>();   // name/normalized-key/mbid -> UUID
const albumCache = new Map<string, string>();     // "title::::artist" -> UUID
const genreCache = new Map<string, string>();     // name -> UUID

export function clearEntityCaches() {
  artistLibraryRolesCache = null;
  artistCache.clear();
  albumCache.clear();
  genreCache.clear();
}

export function invalidateGenreEntityCache() {
  genreCache.clear();
}

// Sanitize strings to remove null bytes which crash Postgres
const sanitizeString = (str: any) => typeof str === 'string' ? str.replace(/\x00/g, '') : str;

async function resolveMergedArtist(db: Pool, id: string): Promise<string> {
  let currentId = id;
  for (let i = 0; i < 8; i++) {
    const row = await db.query('SELECT merged_into FROM artists WHERE id = $1', [currentId]);
    const next = row.rows[0]?.merged_into;
    if (!next || next === currentId) return currentId;
    currentId = next;
  }
  return currentId;
}

async function resolveMergedGenre(db: Pool, id: string): Promise<string> {
  let currentId = id;
  for (let i = 0; i < 8; i++) {
    const row = await db.query('SELECT merged_into FROM genres WHERE id = $1', [currentId]);
    const next = row.rows[0]?.merged_into;
    if (!next || next === currentId) return currentId;
    currentId = next;
  }
  throw new Error('Genre redirect chain is invalid');
}

// Whether two artist names are the same identity: equal identity keys, or (for
// names without Latin letters or digits, whose key is empty) equal lowercased names.
function sameArtistIdentity(nameA: string, keyA: string | null, nameB: string, keyB: string | null): boolean {
  const a = keyA || normalizeArtistIdentityKey(nameA);
  const b = keyB || normalizeArtistIdentityKey(nameB);
  if (a && b) return a === b;
  return nameA.trim().toLowerCase() === nameB.trim().toLowerCase();
}

export async function getOrCreateArtist(name?: string | null, mbid?: string | null): Promise<string> {
  const safeName = sanitizeString(name)?.trim() || UNKNOWN_ARTIST;
  const lowerName = safeName.toLowerCase();
  const normalizedKey = normalizeArtistIdentityKey(safeName);
  const safeMbid = sanitizeString(mbid)?.trim() || null;
  const cacheKey = safeMbid ? `mbid:${safeMbid}:${normalizedKey || lowerName}` : `key:${normalizedKey || lowerName}`;

  const cached = artistCache.get(cacheKey) || artistCache.get(lowerName);
  if (cached) return cached;

  const db = await initDB();

  if (safeMbid) {
    // The files are the source of truth for the name. A MusicBrainz id match is
    // taken only when the file names the same artist as that row, or as the row
    // a merge folded it into. A different spelling of the same MBID falls
    // through to the name lookup below and, if no row has that name, gets its
    // own row carrying the MBID; Settings → Artist entities then lists the two
    // for the user to fold together. Merges hold because both lookups follow
    // merged_into. (Matching on MBID alone kept whatever name the row was first
    // created with, even after the tags changed.)
    const byMbid = await db.query('SELECT id, name, normalized_key FROM artists WHERE mbid = $1', [safeMbid]);
    for (const row of byMbid.rows) {
      const id = await resolveMergedArtist(db, row.id);
      let match = sameArtistIdentity(safeName, normalizedKey, row.name, row.normalized_key);
      if (!match && id !== row.id) {
        const canonical = (await db.query('SELECT name, normalized_key FROM artists WHERE id = $1', [id])).rows[0];
        match = !!canonical && sameArtistIdentity(safeName, normalizedKey, canonical.name, canonical.normalized_key);
      }
      if (!match) continue;
      await db.query(
        'UPDATE artists SET normalized_key = COALESCE(normalized_key, $2) WHERE id = $1',
        [id, normalizedKey || null]
      );
      artistCache.set(cacheKey, id);
      artistCache.set(lowerName, id);
      return id;
    }
  }

  const existing = await db.query(
    `SELECT id
     FROM artists
     WHERE LOWER(name) = $1
        OR (
          normalized_key IS NOT NULL
          AND normalized_key = $2
          AND (mbid IS NULL OR $3::text IS NULL OR mbid = $3)
        )
     ORDER BY
       CASE WHEN mbid IS NOT NULL THEN 0 ELSE 1 END,
       created_at ASC
     LIMIT 1`,
    [lowerName, normalizedKey || null, safeMbid]
  );
  if (existing.rows.length > 0) {
    const id = await resolveMergedArtist(db, existing.rows[0].id);
    // The file's id fills an empty one, and replaces one that another artist
    // row holds: a featured artist could pick up the album act's id from a
    // file that left the act out of ARTISTS (Connie Constance held Swedish
    // House Mafia's). An id no other row has is left alone, so one spelling
    // can't flip between two ids.
    await db.query(
      `UPDATE artists a SET normalized_key = COALESCE(a.normalized_key, $2),
         mbid = CASE
           WHEN a.mbid IS NULL THEN $3
           WHEN $3::text IS NOT NULL AND a.mbid <> $3 AND EXISTS (
             SELECT 1 FROM artists o WHERE o.mbid = a.mbid AND o.id <> a.id AND o.merged_into IS NULL
           ) THEN $3
           ELSE a.mbid
         END
       WHERE a.id = $1`,
      [id, normalizedKey || null, safeMbid]
    );
    artistCache.set(cacheKey, id);
    artistCache.set(lowerName, id);
    return id;
  }

  const res = await db.query(
    `INSERT INTO artists (name, normalized_key, mbid, is_va_pseudo)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (name) DO UPDATE SET
       normalized_key = COALESCE(artists.normalized_key, EXCLUDED.normalized_key),
       mbid = COALESCE(artists.mbid, EXCLUDED.mbid),
       is_va_pseudo = EXCLUDED.is_va_pseudo
     RETURNING id`,
    [safeName, normalizedKey || null, safeMbid, isCompilationArtistName(safeName)]
  );
  const id = await resolveMergedArtist(db, (res.rows[0] as any).id as string);
  artistCache.set(cacheKey, id);
  artistCache.set(lowerName, id);
  return id;
}

export interface AlbumUpsertOpts {
  mbReleaseGroupId?: string | null;
  year?: number | null;
  releaseType?: string | null;
  isCompilation?: boolean | null;
}

// Decides whether a track signals a compilation. Primary source is the
// MusicBrainz RELEASETYPE / MUSICBRAINZ_ALBUMTYPE tag containing
// "compilation" as a secondary release-group type — that's what Picard
// writes today. The legacy iTunes TCMP/cpil/COMPILATION=1 flag is a
// fallback because it's frequently mis-set on box sets that aren't
// actually compilations.
function inferCompilationFromTrack(
  releaseType?: string | null,
  isCompilationFlag?: boolean | null,
): boolean {
  const rt = (releaseType || '').toLowerCase();
  if (rt.includes('compilation')) return true;
  return !!isCompilationFlag;
}

export async function getOrCreateAlbum(
  title?: string | null,
  artistName?: string | null,
  opts: AlbumUpsertOpts = {},
): Promise<string> {
  const safeTitle = sanitizeString(title)?.trim() || UNKNOWN_ALBUM;
  const safeArtist = sanitizeString(artistName)?.trim() || UNKNOWN_ARTIST;
  const lowerTitle = safeTitle.toLowerCase();
  const lowerArtist = safeArtist.toLowerCase();
  const key = `${lowerTitle}::::${lowerArtist}`;

  const db = await initDB();

  const cached = albumCache.get(key);
  if (cached) {
    await updateAlbumFlags(cached, opts);
    return cached;
  }

  const existing = await db.query('SELECT id FROM albums WHERE LOWER(title) = $1 AND LOWER(artist_name) = $2', [lowerTitle, lowerArtist]);
  if (existing.rows.length > 0) {
    const id = existing.rows[0].id as string;
    albumCache.set(key, id);
    await updateAlbumFlags(id, opts);
    return id;
  }

  const { extractEditionSuffix } = await import('../utils/editionSuffix');
  const { normalizedTitle, editionLabel } = extractEditionSuffix(safeTitle);
  const lowerNormalized = (normalizedTitle || safeTitle).toLowerCase();

  // Resolve release_group_id: MBID first, then normalized-title heuristic,
  // then mint a fresh UUID. We never auto-regroup albums whose owner
  // already chose to merge or split them manually.
  let releaseGroupId: string | null = null;
  const mbReleaseGroupId = opts.mbReleaseGroupId || null;

  if (mbReleaseGroupId) {
    const mbidHit = await db.query(
      `SELECT release_group_id FROM albums WHERE mb_release_group_id = $1 AND release_group_id IS NOT NULL LIMIT 1`,
      [mbReleaseGroupId]
    );
    if (mbidHit.rows.length > 0) {
      releaseGroupId = mbidHit.rows[0].release_group_id;
    }
  }

  if (!releaseGroupId) {
    const heuristicHit = await db.query(
      `SELECT release_group_id FROM albums
       WHERE LOWER(normalized_title) = $1
         AND LOWER(artist_name) = $2
         AND release_group_id IS NOT NULL
         AND manual_group_override = FALSE
       LIMIT 1`,
      [lowerNormalized, lowerArtist]
    );
    if (heuristicHit.rows.length > 0) {
      releaseGroupId = heuristicHit.rows[0].release_group_id;
    }
  }

  const isCompilation = inferCompilationFromTrack(opts.releaseType, opts.isCompilation);

  const res = await db.query(
    `INSERT INTO albums (
       title, artist_name, normalized_title, edition_label,
       mb_release_group_id, release_group_id, release_year, is_compilation
     )
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::uuid, gen_random_uuid()), $7, $8)
     ON CONFLICT (title, artist_name) DO UPDATE SET
       normalized_title = COALESCE(albums.normalized_title, EXCLUDED.normalized_title),
       edition_label = COALESCE(albums.edition_label, EXCLUDED.edition_label),
       mb_release_group_id = COALESCE(albums.mb_release_group_id, EXCLUDED.mb_release_group_id),
       release_group_id = COALESCE(albums.release_group_id, EXCLUDED.release_group_id),
       release_year = COALESCE(albums.release_year, EXCLUDED.release_year),
       is_compilation = albums.is_compilation OR EXCLUDED.is_compilation
     RETURNING id`,
    [
      safeTitle,
      safeArtist,
      normalizedTitle || safeTitle,
      editionLabel,
      mbReleaseGroupId,
      releaseGroupId,
      opts.year || null,
      isCompilation,
    ]
  );
  const id = (res.rows[0] as any).id as string;
  albumCache.set(key, id);
  return id;
}

// Idempotent OR-merge of per-track signals onto an existing album row.
// Called on every getOrCreateAlbum hit (including cache hits) so that
// each subsequent track in the same album can promote the album-level
// is_compilation, mb_release_group_id, and release_year fields.
export async function updateAlbumFlags(albumId: string, opts: AlbumUpsertOpts): Promise<void> {
  if (!opts) return;
  const isCompilation = inferCompilationFromTrack(opts.releaseType, opts.isCompilation);
  const mbRgid = opts.mbReleaseGroupId || null;
  const year = opts.year || null;
  if (!isCompilation && !mbRgid && !year) return;

  const db = await initDB();
  await db.query(
    `UPDATE albums SET
       is_compilation = is_compilation OR $2,
       mb_release_group_id = COALESCE(mb_release_group_id, $3),
       release_year = LEAST(COALESCE(release_year, $4), COALESCE($4, release_year))
     WHERE id = $1`,
    [albumId, isCompilation, mbRgid, year]
  );

  // If we just learned an MBID and the album has no group yet (or shares
  // its group with no one else), try to merge into an existing group.
  if (mbRgid) {
    await db.query(
      `UPDATE albums dst SET release_group_id = src.release_group_id
       FROM (
         SELECT release_group_id FROM albums
         WHERE mb_release_group_id = $2 AND release_group_id IS NOT NULL
           AND id <> $1
         LIMIT 1
       ) src
       WHERE dst.id = $1
         AND dst.manual_group_override = FALSE
         AND dst.release_group_id IS DISTINCT FROM src.release_group_id`,
      [albumId, mbRgid]
    );
  }
}

// Recomputes artists.is_va_pseudo: TRUE when the artist NAME is a "Various
// Artists" compilation label. Used to suppress these pseudo-entities from
// artist-facing surfaces (smart hub, live-music tab).
//
// This is intentionally name-based, NOT "all tracks live on a compilation".
// The latter was a proxy that only held while compilation tracks were folded
// onto a single VA row — once each compilation track is credited to its real
// performer (see processMetadataBatch / migrateEntityIds), that heuristic
// would wrongly hide a genuine artist whose songs you only own via a comp.
export async function recomputeIsVaPseudo(artistId?: string | null): Promise<void> {
  const db = await initDB();
  const predicate = compilationArtistNameSql('name');
  if (artistId) {
    await db.query(`UPDATE artists SET is_va_pseudo = (${predicate}) WHERE id = $1`, [artistId]);
  } else {
    await db.query(`UPDATE artists SET is_va_pseudo = (${predicate})`);
  }
}

export async function getOrCreateGenre(name?: string | null): Promise<string> {
  const safeName = sanitizeString(name)?.trim() || UNKNOWN_GENRE;
  const lowerName = safeName.toLowerCase();
  const normalizedKey = normalizeGenreIdentity(safeName);

  const cached = genreCache.get(lowerName);
  if (cached) return cached;

  const db = await initDB();
  
  const existing = await db.query('SELECT id, merged_into, normalized_key FROM genres WHERE LOWER(name) = $1', [lowerName]);
  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    if (row.normalized_key !== normalizedKey) {
      await db.query('UPDATE genres SET normalized_key = $1 WHERE id = $2', [normalizedKey, row.id]);
    }
    const id = row.merged_into ? await resolveMergedGenre(db, row.id) : row.id;
    genreCache.set(lowerName, id);
    return id;
  }

  const res = await db.query(
    `INSERT INTO genres (name, normalized_key) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET normalized_key = EXCLUDED.normalized_key
     RETURNING id, merged_into`,
    [safeName, normalizedKey]
  );
  const row = res.rows[0] as any;
  const id = row.merged_into ? await resolveMergedGenre(db, row.id) : row.id as string;
  genreCache.set(lowerName, id);
  return id;
}

async function replaceTrackGenreAssociations(
  db: Pool,
  trackId: string,
  rawGenres: string[],
): Promise<string[]> {
  const names = Array.from(new Set(rawGenres.map(name => name.trim()).filter(Boolean)));
  const genreIds: string[] = [];
  for (const name of names) genreIds.push(await getOrCreateGenre(name));
  const uniqueIds = Array.from(new Set(genreIds));

  // The genre & style taxonomy keeps every original tag verbatim (track_tags);
  // the "Unknown Genre" placeholder for untagged tracks is not a tag. Each
  // tag also keeps a `genres` row, for the spelling review; track_genres and
  // genre_id come from the fused genres and styles (genreTaxonomy/trackGenres.ts).
  await replaceTrackTags(db, trackId, names.filter(name => name !== UNKNOWN_GENRE));
  return uniqueIds;
}

export async function getArtistById(id: string) {
  const db = await initDB();
  const canonicalId = await resolveMergedArtist(db, id);
  const res = await db.query('SELECT * FROM artists WHERE id = $1', [canonicalId]);
  return res.rows[0] || null;
}

export async function getAlbumById(id: string) {
  const db = await initDB();
  const res = await db.query('SELECT * FROM albums WHERE id = $1', [id]);
  return res.rows[0] || null;
}

// All editions in the same release-group, ordered by canonical-first
// (most tracks → earliest release_year → earliest created_at).
//
// representative_release_mbid is the modal tracks.mb_album_id for each
// edition — the actual release MBID the user's files carry. albums.mbid is
// not populated by the scanner, so this is the only reliable release MBID
// for Cover Art Archive lookups (front + Medium/disc images).
export async function getReleaseGroupEditions(releaseGroupId: string) {
  const db = await initDB();
  const res = await db.query(
    `SELECT al.*, COUNT(t.id)::int AS track_count,
            (SELECT t2.mb_album_id FROM tracks t2
             WHERE t2.album_id = al.id AND t2.mb_album_id IS NOT NULL
             GROUP BY t2.mb_album_id
             ORDER BY COUNT(*) DESC, t2.mb_album_id ASC
             LIMIT 1) AS representative_release_mbid
     FROM albums al
     LEFT JOIN tracks t ON t.album_id = al.id
     WHERE al.release_group_id = $1
     GROUP BY al.id
     ORDER BY track_count DESC,
              COALESCE(al.release_year, 9999) ASC,
              al.created_at ASC`,
    [releaseGroupId]
  );
  return res.rows;
}

// The library stores no release MBID on the album row; it lives per track
// (tracks.mb_album_id, from the MUSICBRAINZ_ALBUMID tag). Pick the modal
// value across the album's tracks — the pressing the user most owns — which
// is what Cover Art Archive keys release-level art (front + Medium) on.
/** Where an album was recorded, as last looked up, and when; null when never. */
export async function getStoredRecordingPlaces(albumId: string): Promise<{ places: unknown; readAt: Date | null } | null> {
  const db = await initDB();
  const res = await db.query('SELECT recording_places, recording_places_read_at FROM albums WHERE id = $1', [albumId]);
  if (!res.rows[0]) return null;
  return { places: res.rows[0].recording_places, readAt: res.rows[0].recording_places_read_at };
}

export async function storeRecordingPlaces(albumId: string, places: unknown[]): Promise<void> {
  const db = await initDB();
  await db.query('UPDATE albums SET recording_places = $2::jsonb, recording_places_read_at = NOW() WHERE id = $1', [albumId, JSON.stringify(places)]);
}

/** The album's MusicBrainz release group: the album row's, else most of its tracks'. */
export async function getAlbumReleaseGroupMbid(albumId: string): Promise<string | null> {
  const db = await initDB();
  const res = await db.query(
    `SELECT COALESCE(
       (SELECT mb_release_group_id FROM albums WHERE id = $1),
       (SELECT mb_release_group_id FROM tracks WHERE album_id = $1 AND mb_release_group_id IS NOT NULL
         GROUP BY mb_release_group_id ORDER BY COUNT(*) DESC, mb_release_group_id LIMIT 1)
     ) AS rg`,
    [albumId]
  );
  return res.rows[0]?.rg || null;
}

export async function getRepresentativeReleaseMbid(albumId: string): Promise<string | null> {
  const db = await initDB();
  const res = await db.query(
    `SELECT mb_album_id FROM tracks
     WHERE album_id = $1 AND mb_album_id IS NOT NULL
     GROUP BY mb_album_id
     ORDER BY COUNT(*) DESC, mb_album_id ASC
     LIMIT 1`,
    [albumId]
  );
  return res.rows[0]?.mb_album_id || null;
}

// Manual merge: move `sourceAlbumId` into the release group of
// `targetAlbumId`. Sets manual_group_override on the source so future
// rescans can't pull it back into a heuristic group.
export async function mergeAlbumIntoGroup(sourceAlbumId: string, targetAlbumId: string) {
  if (sourceAlbumId === targetAlbumId) return;
  const db = await initDB();
  const target = await db.query('SELECT release_group_id FROM albums WHERE id = $1', [targetAlbumId]);
  if (target.rows.length === 0) throw new Error('Target album not found');
  const rgid = target.rows[0].release_group_id;
  if (!rgid) throw new Error('Target album has no release group');
  await db.query(
    `UPDATE albums SET release_group_id = $2, manual_group_override = TRUE WHERE id = $1`,
    [sourceAlbumId, rgid]
  );
  await db.query(`UPDATE albums SET manual_group_override = TRUE WHERE id = $1`, [targetAlbumId]);
}

// Manual split: give this album a fresh release group of its own, and
// pin the override so heuristics won't re-merge it on the next scan.
export async function unmergeAlbumFromGroup(albumId: string) {
  const db = await initDB();
  await db.query(
    `UPDATE albums SET release_group_id = gen_random_uuid(), manual_group_override = TRUE WHERE id = $1`,
    [albumId]
  );
}

// ==========================================
// MULTI-VALUED ARTIST CREDITS (composer, conductor, performer, …)
// ==========================================

export interface ScannedCredit {
  role: string;
  name: string;
  detail?: string;
}

// Writes the tag-derived credits for a single track. The DELETE is
// scoped to source='tag' so MusicBrainz-sourced rows (future opt-in
// enrichment) survive rescans. Idempotent: calling this twice with the
// same input leaves the same set of rows.
export async function setTrackCredits(trackId: string, credits: ScannedCredit[]): Promise<void> {
  if (!trackId) return;
  const db = await initDB();
  await db.query(
    `DELETE FROM track_artist_credits WHERE track_id = $1 AND source = 'tag'`,
    [trackId]
  );
  if (!Array.isArray(credits) || credits.length === 0) return;

  // Group by (role) so per-role positions are zero-based and meaningful
  // for ordering "Composer 1 / Composer 2".
  const positionByRole = new Map<string, number>();
  for (const c of credits) {
    const role = (c.role || '').trim().toLowerCase();
    const name = (c.name || '').trim();
    if (!role || !name) continue;
    const detail = (c.detail || '').trim();
    let artistId: string | null;
    try {
      artistId = await getOrCreateArtist(name, null);
    } catch {
      continue;
    }
    if (!artistId) continue;
    const position = positionByRole.get(role) ?? 0;
    positionByRole.set(role, position + 1);
    await db.query(
      `INSERT INTO track_artist_credits
         (track_id, artist_id, role, position, source, detail)
       VALUES ($1, $2, $3, $4, 'tag', $5)
       ON CONFLICT (track_id, artist_id, role, detail) DO UPDATE SET position = EXCLUDED.position`,
      [trackId, artistId, role, position, detail]
    );
  }
}

// Writes credits from an external provider for a single track. The DELETE
// is scoped to (track_id, source) so each provider owns its own slice
// independently and re-running an enrichment overwrites only that
// provider's rows. Tag-derived credits (source = 'tag') are never
// touched by this path.
export async function setEnrichedTrackCredits(
  trackId: string,
  source: string,
  credits: ScannedCredit[],
): Promise<void> {
  if (!trackId || !source || source === 'tag') return;
  const db = await initDB();
  await db.query(
    `DELETE FROM track_artist_credits WHERE track_id = $1 AND source = $2`,
    [trackId, source]
  );
  if (!Array.isArray(credits) || credits.length === 0) return;

  const positionByRole = new Map<string, number>();
  for (const c of credits) {
    const role = (c.role || '').trim().toLowerCase();
    const name = (c.name || '').trim();
    if (!role || !name) continue;
    const detail = (c.detail || '').trim();
    let artistId: string | null;
    try {
      artistId = await getOrCreateArtist(name, null);
    } catch {
      continue;
    }
    if (!artistId) continue;
    const position = positionByRole.get(role) ?? 0;
    positionByRole.set(role, position + 1);
    await db.query(
      `INSERT INTO track_artist_credits
         (track_id, artist_id, role, position, source, detail)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (track_id, artist_id, role, detail) DO UPDATE SET position = EXCLUDED.position, source = EXCLUDED.source`,
      [trackId, artistId, role, position, source, detail]
    );
  }
}

export async function setTrackGeniusSongId(trackId: string, geniusSongId: string | null): Promise<void> {
  const db = await initDB();
  await db.query(`UPDATE tracks SET genius_song_id = $2 WHERE id = $1`, [trackId, geniusSongId]);
}

// Aggregated role list for an artist: roles ordered by frequency, plus
// total credit count. Used by the Artist detail page to drive the role
// filter chip row and the "roles in your library" header line.
export async function getArtistRolesInLibrary(artistId: string): Promise<{ role: string; credits: number }[]> {
  const db = await initDB();
  const res = await db.query(
    `SELECT role, COUNT(*)::int AS credits
     FROM track_artist_credits
     WHERE artist_id = $1
     GROUP BY role
     ORDER BY credits DESC, role ASC`,
    [artistId]
  );
  return res.rows as { role: string; credits: number }[];
}

// For an artist + role, returns the albums where they hold that credit.
// Powers the role-filtered album view on the Artist detail page.
export async function getArtistAlbumsByRole(artistId: string, role: string): Promise<any[]> {
  const db = await initDB();
  const res = await db.query(
    `SELECT al.*, COUNT(DISTINCT t.id)::int AS credited_track_count
     FROM track_artist_credits tac
     JOIN tracks t ON t.id = tac.track_id
     JOIN albums al ON al.id = t.album_id
     WHERE tac.artist_id = $1 AND tac.role = $2
     GROUP BY al.id
     ORDER BY COALESCE(al.release_year, 9999) DESC, al.title ASC`,
    [artistId, role]
  );
  return res.rows;
}

// All albums an artist is credited on, for EVERY role, in one query. Replaces a
// per-role N+1 (getArtistRolesInLibrary + a getArtistAlbumsByRole call per role).
// Each row carries its `role`; the caller groups into a role→albums map.
export async function getArtistAlbumsAllRoles(artistId: string): Promise<any[]> {
  const db = await initDB();
  const res = await db.query(
    `SELECT tac.role, al.*, COUNT(DISTINCT t.id)::int AS credited_track_count
     FROM track_artist_credits tac
     JOIN tracks t ON t.id = tac.track_id
     JOIN albums al ON al.id = t.album_id
     WHERE tac.artist_id = $1
     GROUP BY tac.role, al.id
     ORDER BY tac.role, COALESCE(al.release_year, 9999) DESC, al.title ASC`,
    [artistId]
  );
  return res.rows;
}

// All credits for every track on an album, keyed by track_id. Returned
// as a flat list (the route handler shapes it into a map). Includes the
// artist's display name so the UI doesn't need a second round-trip.
export async function getAlbumCredits(albumId: string): Promise<any[]> {
  const db = await initDB();
  const res = await db.query(
    `SELECT tac.track_id, tac.artist_id, tac.role, tac.position, tac.detail, tac.source,
            a.name AS artist_name
     FROM track_artist_credits tac
     JOIN tracks t ON t.id = tac.track_id
     JOIN artists a ON a.id = tac.artist_id
     WHERE t.album_id = $1
     ORDER BY tac.track_id, tac.role, tac.position`,
    [albumId]
  );
  return res.rows;
}

// Credits for a single track. Used by the track context menu's
// "view credits" sub-panel.
export async function getTrackCredits(trackId: string): Promise<any[]> {
  const db = await initDB();
  const res = await db.query(
    `SELECT tac.artist_id, tac.role, tac.position, tac.detail, tac.source,
            a.name AS artist_name
     FROM track_artist_credits tac
     JOIN artists a ON a.id = tac.artist_id
     WHERE tac.track_id = $1
     ORDER BY tac.role, tac.position`,
    [trackId]
  );
  return res.rows;
}

export async function getGenreById(id: string) {
  const db = await initDB();
  const canonicalId = await resolveMergedGenre(db, id);
  const res = await db.query('SELECT * FROM genres WHERE id = $1', [canonicalId]);
  return res.rows[0] || null;
}

export async function getAllArtists() {
  const db = await initDB();
  // Lean projection for the Artists grid + its facet filters only. The grid
  // needs id/name/image_url/artwork_url; the Genre/Type/Country/Decade facets
  // need genres/community_tags/artist_type/area/lifespan_begin. Everything else
  // on the row (bio, links, members, listeners, disambiguation, …) is shipped
  // for nothing here — the detail page fetches the full row via getArtistById.
  // `SELECT *` over ~5k+ artists bloated the boot payload and its main-thread
  // JSON.parse, which was a real cost on mobile; this keeps the list tiny.
  const res = await db.query(
    `SELECT id, name, image_url, artwork_url, genres, community_tags, artist_type, area, lifespan_begin
       FROM artists
      WHERE merged_into IS NULL
      ORDER BY name ASC`
  );
  return res.rows;
}

export interface EntityListPageOptions {
  limit: number;
  after?: { sort: string; id: string } | null;
}

export async function getArtistsPage(options: EntityListPageOptions) {
  const db = await initDB();
  const limit = Math.max(1, Math.min(201, Math.trunc(options.limit)));
  const after = options.after || null;
  const res = await db.query(
    `SELECT id, name, image_url, artwork_url, genres, community_tags, artist_type, area, lifespan_begin
       FROM artists
      WHERE merged_into IS NULL
        AND ($1::text IS NULL OR (name, id::text) > ($1::text, $2::text))
      ORDER BY name ASC, id::text ASC
      LIMIT $3`,
    [after?.sort || null, after?.id || null, limit],
  );
  return res.rows;
}

export interface ArtistLibraryRoles {
  /** Artists with music of their own here: a track's main performer or an album's artist. */
  inLibrary: Set<string>;
  /** Credited roles per artist: `featured` (a track's other performers) and the
   * track_artist_credits roles (composer, producer, …). */
  roles: Map<string, string[]>;
}

const ARTIST_LIBRARY_ROLES_TTL_MS = 60_000;
let artistLibraryRolesCache: { at: number; value: Promise<ArtistLibraryRoles> } | null = null;

// Which artists own music in the library and what else they are credited
// for. The Artists page lists only the former; its Credits filter reaches the
// rest. Whole-library pass, so one result serves every page of a list walk.
export async function getArtistLibraryRoles(): Promise<ArtistLibraryRoles> {
  const now = Date.now();
  if (artistLibraryRolesCache && now - artistLibraryRolesCache.at < ARTIST_LIBRARY_ROLES_TTL_MS) {
    return artistLibraryRolesCache.value;
  }
  const value = loadArtistLibraryRoles();
  artistLibraryRolesCache = { at: now, value };
  value.catch(() => { if (artistLibraryRolesCache?.value === value) artistLibraryRolesCache = null; });
  return value;
}

async function loadArtistLibraryRoles(): Promise<ArtistLibraryRoles> {
  const db = await initDB();
  // A track's performers after the first: guests, unless the album's artist
  // credit names them too ("Tony Bennett & Lady Gaga"), which makes them owners.
  const otherPerformers = `
    SELECT lower(btrim(x.name)) AS name,
           bool_or(strpos(lower(al.artist_name), lower(btrim(x.name))) > 0) AS album_artist
      FROM tracks t
      LEFT JOIN albums al ON al.id = t.album_id,
           jsonb_array_elements_text(
             CASE WHEN pg_input_is_valid(t.artists, 'jsonb') THEN t.artists::jsonb ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS x(name, n)
     WHERE t.artists LIKE '[%,%]' AND x.n > 1 AND btrim(x.name) <> ''
     GROUP BY 1`;
  const [owners, roleRows] = await Promise.all([
    db.query(`
      WITH others AS (${otherPerformers})
      SELECT DISTINCT t.artist_id::text AS id
        FROM tracks t JOIN artists a ON a.id = t.artist_id
       WHERE a.merged_into IS NULL
      UNION
      SELECT a.id::text
        FROM artists a
        JOIN (SELECT DISTINCT lower(btrim(al.artist_name)) AS name
                FROM albums al
               WHERE COALESCE(btrim(al.artist_name), '') <> ''
                 AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id)) owned
          ON owned.name = lower(btrim(a.name))
       WHERE a.merged_into IS NULL
      UNION
      SELECT a.id::text
        FROM artists a JOIN others o ON o.name = lower(btrim(a.name)) AND o.album_artist
       WHERE a.merged_into IS NULL`),
    db.query(`
      WITH others AS (${otherPerformers})
      SELECT a.id::text AS id, 'featured' AS role
        FROM artists a JOIN others o ON o.name = lower(btrim(a.name))
       WHERE a.merged_into IS NULL
      UNION
      SELECT DISTINCT c.artist_id::text, c.role
        FROM track_artist_credits c JOIN artists a ON a.id = c.artist_id
       WHERE a.merged_into IS NULL`),
  ]);

  const inLibrary = new Set<string>(owners.rows.map((row: any) => String(row.id)));
  const roles = new Map<string, string[]>();
  for (const row of roleRows.rows as Array<{ id: string; role: string }>) {
    const role = String(row.role || '').trim().toLowerCase();
    if (!role) continue;
    const list = roles.get(row.id);
    if (list) { if (!list.includes(role)) list.push(role); }
    else roles.set(row.id, [role]);
  }
  return { inLibrary, roles };
}

// The files decide an artist's MusicBrainz id. A row whose id none of its own
// tracks carry, while those tracks all agree on another, takes the files' id.
// Only tracks whose first listed performer is the row count: on those the
// track's first MusicBrainz artist id is that performer's (scanner, #170).
// Tracks still holding the old album-owner assignment, or disagreeing, leave
// the row alone. Fixes ids an artist page wrote from a co-artist's track
// (Tony Bennett had Diana Krall's) or from an album-artist id (Various Artists).
export async function alignArtistMbidsWithTracks(): Promise<Array<{ name: string; from: string; to: string }>> {
  const db = await initDB();
  const res = await db.query(`
    WITH first_performer AS (
      SELECT a.id,
             COUNT(*) FILTER (WHERE t.mb_artist_id = a.mbid) AS backing,
             COUNT(DISTINCT t.mb_artist_id) AS ids,
             COUNT(*) FILTER (WHERE t.mb_artist_id IS NULL OR t.mb_artist_id = '') AS missing,
             MIN(t.mb_artist_id) AS files_id
      FROM artists a
      JOIN tracks t ON t.artist_id = a.id
      WHERE a.merged_into IS NULL
        AND a.mbid IS NOT NULL
        AND t.artists IS NOT NULL
        AND lower(left(t.artists, length(to_json(a.name)::text) + 2))
            IN (lower('[' || to_json(a.name)::text || ','), lower('[' || to_json(a.name)::text || ']'))
      GROUP BY a.id
    ),
    changed AS (
      SELECT a.id, a.mbid AS old_mbid, f.files_id
      FROM artists a JOIN first_performer f ON f.id = a.id
      WHERE f.backing = 0 AND f.ids = 1 AND f.missing = 0
    )
    UPDATE artists a SET mbid = c.files_id
    FROM changed c
    WHERE a.id = c.id
    RETURNING a.name, c.old_mbid AS "from", c.files_id AS "to"
  `);
  if (res.rows.length > 0) {
    clearEntityCaches();
    console.log(`[Artists] Took the files' MusicBrainz id for ${res.rows.length} artist(s): ${res.rows.slice(0, 10).map((r: any) => r.name).join(', ')}${res.rows.length > 10 ? ', …' : ''}`);
  }

  return res.rows;
}

// The user's answers for joined credits and comma lists stored as one name
// (Settings → Library entities): keep the name whole as one act, or split it
// into the stored names. Keyed by the name's identity key; the signature is the
// JSON of `JoinedCreditSignature`; the latest answer wins.
export const JOINED_CREDIT_KEY_PREFIX = 'artist-joined:';

export interface JoinedCreditSignature {
  /** The joined name as the files spell it. */
  subject: string;
  /** The artists it splits into. */
  names: string[];
}

export function parseJoinedCreditSignature(signature: string): JoinedCreditSignature {
  try {
    const parsed = JSON.parse(signature);
    return { subject: String(parsed?.subject || ''), names: Array.isArray(parsed?.names) ? parsed.names.map(String) : [] };
  } catch {
    return { subject: '', names: [] };
  }
}

export async function getJoinedCreditDecisions(db: Pool): Promise<Map<string, { decision: 'kept' | 'split'; names: string[] }>> {
  const res = await db.query(`
    SELECT DISTINCT ON (candidate_key) candidate_key, decision, signature
    FROM artist_duplicate_reviews
    WHERE candidate_key LIKE $1 AND decision IN ('kept', 'split')
    ORDER BY candidate_key, created_at DESC
  `, [`${JOINED_CREDIT_KEY_PREFIX}%`]);
  const decisions = new Map<string, { decision: 'kept' | 'split'; names: string[] }>();
  for (const row of res.rows) {
    const { names } = parseJoinedCreditSignature(row.signature);
    decisions.set(String(row.candidate_key).slice(JOINED_CREDIT_KEY_PREFIX.length), { decision: row.decision, names });
  }
  return decisions;
}

// Every performer name credited on a track, as stored.
export async function getCreditedArtistNames(db: Pool): Promise<string[]> {
  return (await db.query(`
    SELECT DISTINCT btrim(e.name) AS name
    FROM tracks t
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN t.artists IS NOT NULL AND btrim(t.artists) LIKE '[%' THEN t.artists::jsonb ELSE '[]'::jsonb END
    ) AS e(name)
  `)).rows.map((row: any) => String(row.name));
}

// Of these lower-cased joined names or comma lists, the ones left whole: the
// user kept it as one act; the files give the name a MusicBrainz id, so it is
// one act (Matrix & Futurebound, Bob Marley & The Wailers; a comma list with an
// id waits for the user's answer); the user merged other rows into it;
// or it leads tracks of its own (Grandmaster Flash & The Furious Five), where
// only the user can tell an act from a collaboration, so it waits for their
// answer. A merged row only redirects, so its id doesn't count. A name the
// user chose to split is never whole.
export async function wholeActNames(db: Pool, names: string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const keyOf = (name: string) => normalizeArtistIdentityKey(name) || name;
  const res = await db.query(`
    SELECT lower(a.name) AS name, a.normalized_key AS key FROM artists a
    WHERE (lower(a.name) = ANY($1::text[]) OR a.normalized_key = ANY($2::text[])) AND a.merged_into IS NULL
      AND (a.mbid IS NOT NULL
        OR EXISTS (SELECT 1 FROM artists r WHERE r.merged_into = a.id)
        OR EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = a.id))
  `, [names, names.map(keyOf)]);
  const whole = new Set(res.rows.flatMap((row: any) => [String(row.name), String(row.key)]));
  const decisions = await getJoinedCreditDecisions(db);
  return new Set(names.filter(name => {
    const decision = decisions.get(keyOf(name))?.decision;
    if (decision) return decision === 'kept';
    return whole.has(name) || whole.has(keyOf(name));
  }));
}

// A guest credit joined with "&", "+" or "and" whose names are all artists the
// library credits on their own, like "Justin Timberlake & Timbaland" in a
// "50 Cent Feat. Justin Timberlake & Timbaland" file without per-person tags,
// is split into those artists, so the track shows on each of their pages. So
// is a comma list stored as one name ("Ed Sheeran, Taylor Swift" as a single
// ARTISTS entry). Only guests, unless the user chose to split the name: then it
// splits everywhere and the first name takes the joined name's tracks. Any
// name wholeActNames() leaves whole stays. Runs after a scan, a merge or a
// review answer (runArtistCreditSplitInBackground); a rescan writes the file's
// credit again and the next run splits it again. Returns the tracks changed.
export async function splitJoinedArtistCredits(): Promise<number> {
  const db = await initDB();
  const credited = await getCreditedArtistNames(db);
  const creditedKeys = new Set(credited.map(name => normalizeArtistIdentityKey(name)).filter(Boolean));
  const decisions = await getJoinedCreditDecisions(db);

  const splits = new Map<string, string[]>();
  const everywhere = new Set<string>();
  for (const name of credited) {
    const key = normalizeArtistIdentityKey(name);
    const decision = decisions.get(key);
    if (decision?.decision === 'split' && decision.names.length > 1) {
      splits.set(name.toLowerCase(), decision.names);
      everywhere.add(name.toLowerCase());
      continue;
    }
    const isKnown = (half: string) => {
      const halfKey = normalizeArtistIdentityKey(half);
      return !!halfKey && halfKey !== key && creditedKeys.has(halfKey);
    };
    const names = splitJoinedCredit(name, isKnown) || splitPeopleCredit(name, isKnown);
    if (names) splits.set(name.toLowerCase(), names);
  }
  for (const name of await wholeActNames(db, [...splits.keys()])) splits.delete(name);
  if (splits.size === 0) return 0;

  const joinedRowIds = new Map<string, string>((await db.query(
    'SELECT lower(name) AS name, id FROM artists WHERE merged_into IS NULL AND lower(name) = ANY($1::text[])',
    [[...everywhere]],
  )).rows.map((row: any) => [String(row.id), String(row.name)]));
  const patterns = [...splits.keys()].map(name => `%${JSON.stringify(name)}%`);
  const tracks = (await db.query(
    'SELECT id, artists, artist_id FROM tracks WHERE artists ILIKE ANY($1::text[])',
    [patterns],
  )).rows;
  // A split name can list another one: "Young Jeezy, Slick Pulla and Bloodraw"
  // → Young Jeezy | Slick Pulla and Bloodraw, a guest that splits in turn.
  const expand = (name: string, guest: boolean, depth: number): string[] => {
    const lower = name.trim().toLowerCase();
    const parts = depth < 3 && (guest || everywhere.has(lower)) ? splits.get(lower) : undefined;
    return parts ? parts.flatMap((part, j) => expand(part, guest || j > 0, depth + 1)) : [name];
  };
  let changed = 0;
  const moved = new Set<string>();
  for (const track of tracks) {
    let names: string[];
    try { names = JSON.parse(track.artists); } catch { continue; }
    if (!Array.isArray(names)) continue;
    const next = uniqueArtistNames(names.flatMap((name, i) => expand(String(name), i > 0, 0)));
    if (next.length === names.length && next.every((name, i) => name === names[i])) continue;

    // The first name takes the track from the split name, also when the scan
    // gave it to another row through the MusicBrainz id the files attach to
    // the whole name.
    let artistId: string | null = track.artist_id;
    const leadSplit = everywhere.has(String(names[0]).trim().toLowerCase());
    if (artistId && (joinedRowIds.has(artistId) || leadSplit)) {
      const ownerId = artistId;
      artistId = await getOrCreateArtist(next[0], null);
      if (joinedRowIds.has(ownerId) && !moved.has(ownerId)) {
        await moveArtistAttachments(db, ownerId, artistId);
        moved.add(ownerId);
      }
    }
    for (const name of next) await getOrCreateArtist(name, null);
    await db.query('UPDATE tracks SET artists = $1, artist_id = $2 WHERE id = $3', [JSON.stringify(next), artistId, track.id]);
    changed++;
  }

  if (changed > 0) {
    clearEntityCaches();
    console.log(`[Artists] Split joined credits on ${changed} track(s): ${[...splits.values()].slice(0, 10).map(names => names.join(' | ')).join(', ')}${splits.size > 10 ? ', …' : ''}`);
  }
  return changed;
}

let creditSplitRun: Promise<void> | null = null;
let creditSplitAgain = false;

/** Runs splitJoinedArtistCredits() once in the background after a scan or a
 * merge (then purges the joined rows it emptied). A call while it runs queues
 * one more run. The promise settles when done and never rejects. */
export function runArtistCreditSplitInBackground(): Promise<void> {
  if (creditSplitRun) {
    creditSplitAgain = true;
    return creditSplitRun;
  }
  creditSplitRun = (async () => {
    try {
      do {
        creditSplitAgain = false;
        if (await splitJoinedArtistCredits() > 0) await purgeOrphanedEntities();
      } while (creditSplitAgain);
    } catch (err: any) {
      console.warn('[Artists] splitting joined credits failed:', err?.message || err);
    } finally {
      creditSplitRun = null;
    }
  })();
  return creditSplitRun;
}

// Artists that have never been enriched and still have no image. Used by the
// bounded artist-image batch job (server/services/artistImageEnrichment.service.ts).
// `last_updated = 0` means getArtistData has never written a cache row for this
// artist, so once it runs (even when the provider has no image) the artist drops
// out of this set and isn't re-fetched every scan. New artists added by a scan
// start at last_updated 0, so they are picked up automatically. An imageless
// library artist (one with its own tracks) whose fetch is older than the 30-day
// metadata cache TTL comes back, so a provider gap (or a picture added upstream
// later) is retried rather than final. Credit-only names (composers, engineers,
// featured artists) are fetched once here and otherwise refreshed lazily when
// their page is opened: most have no picture anywhere, and re-asking for
// thousands of them every month only spends the provider's rate limit.
// Never-fetched artists first, then by track count so the artists you actually
// own the most of get pictures first.
/** Artists by exact name (not merged away), for on-screen picture lookups. */
export async function getArtistImageStates(names: string[]) {
  if (names.length === 0) return [];
  const db = await initDB();
  const res = await db.query(
    `SELECT id, name, mbid, image_url, COALESCE(last_updated, 0)::bigint AS last_updated
       FROM artists WHERE name = ANY($1::text[]) AND merged_into IS NULL`,
    [names]
  );
  return res.rows.map((row) => ({
    id: String(row.id), name: String(row.name), mbid: (row.mbid as string | null) ?? null,
    imageUrl: (row.image_url as string | null) || null, lastUpdated: Number(row.last_updated) || 0,
  }));
}

export async function getArtistsNeedingImage(limit: number) {
  const db = await initDB();
  const safeLimit = Math.max(1, Math.min(20000, Math.floor(limit) || 0));
  const res = await db.query(
    `SELECT a.id, a.name, a.mbid
       FROM artists a
      WHERE a.merged_into IS NULL
        AND (
          -- Genius's stock picture, saved before it was recognised: no picture.
          a.image_url ~* $2
          OR ((a.image_url IS NULL OR a.image_url = '')
              AND (COALESCE(a.last_updated, 0) = 0
                   OR (a.last_updated < EXTRACT(EPOCH FROM NOW() - INTERVAL '30 days')
                       AND EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = a.id)))))
        AND lower(btrim(a.name)) NOT IN ('', 'unknown artist', 'various artists', '???')
      ORDER BY (COALESCE(a.last_updated, 0) = 0) DESC,
               (SELECT count(*) FROM tracks t WHERE t.artist_id = a.id) DESC, a.name ASC
      LIMIT $1`,
    [safeLimit, GENIUS_PLACEHOLDER_IMAGE_PATTERN]
  );
  return res.rows as Array<{ id: string; name: string; mbid: string | null }>;
}

export async function getAllAlbums() {
  const db = await initDB();
  // Per-album track-derived metadata, computed server-side so the Albums and
  // Genres views never need the full track list. Mirrors the old client-side
  // deriveAlbumMetadata (src/utils/filterState.ts): distinct genres, earliest
  // year, release type (one→that, >1→'Various', none→'Album'), track count.
  // Grouped by the canonical album_id FK rather than the title::artist string.
  const res = await db.query(`
    SELECT a.*,
      COALESCE(agg.track_count, 0) AS track_count,
      agg.derived_year,
      agg.derived_genres,
      agg.art_hash,
      COALESCE(agg.derived_release_type, 'Album') AS derived_release_type
    FROM albums a
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*)::int AS track_count,
        MIN(NULLIF(t.year, 0)) AS derived_year,
        -- A representative track's embedded-cover hash so the client can build a
        -- LOCAL /api/art URL for the card instead of falling back to the
        -- (rate-limited) external art proxy when the album has no image_url.
        (array_agg(t.art_hash ORDER BY t.track_number NULLS LAST) FILTER (WHERE COALESCE(t.art_hash, '') <> ''))[1] AS art_hash,
        string_agg(DISTINCT NULLIF(btrim(canonical_genre.name), ''), ',') AS derived_genres,
        CASE
          WHEN COUNT(DISTINCT t.release_type) FILTER (WHERE COALESCE(t.release_type, '') <> '') > 1 THEN 'Various'
          WHEN COUNT(*) FILTER (WHERE COALESCE(t.release_type, '') <> '') > 0
            THEN MAX(t.release_type) FILTER (WHERE COALESCE(t.release_type, '') <> '')
          ELSE 'Album'
        END AS derived_release_type
      FROM tracks t
      LEFT JOIN genres canonical_genre ON canonical_genre.id = t.genre_id
      WHERE t.album_id = a.id
    ) agg ON TRUE
    ORDER BY a.title ASC
  `);
  return res.rows;
}

// Track-derived fields of an album card (year, genres, art, release type),
// shared by the album list and the bulk loader.
const ALBUM_CARD_AGGREGATE = `
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*)::int AS track_count,
        MIN(NULLIF(t.year, 0)) AS derived_year,
        (array_agg(t.art_hash ORDER BY t.track_number NULLS LAST) FILTER (WHERE COALESCE(t.art_hash, '') <> ''))[1] AS art_hash,
        string_agg(DISTINCT NULLIF(btrim(canonical_genre.name), ''), ',') AS derived_genres,
        CASE
          WHEN COUNT(DISTINCT t.release_type) FILTER (WHERE COALESCE(t.release_type, '') <> '') > 1 THEN 'Various'
          WHEN COUNT(*) FILTER (WHERE COALESCE(t.release_type, '') <> '') > 0
            THEN MAX(t.release_type) FILTER (WHERE COALESCE(t.release_type, '') <> '')
          ELSE 'Album'
        END AS derived_release_type
      FROM tracks t
      LEFT JOIN genres canonical_genre ON canonical_genre.id = t.genre_id
      WHERE t.album_id = a.id
    ) agg ON TRUE`;
const ALBUM_CARD_COLUMNS = `a.*,
      COALESCE(agg.track_count, 0) AS track_count,
      agg.derived_year,
      agg.derived_genres,
      agg.art_hash,
      COALESCE(agg.derived_release_type, 'Album') AS derived_release_type`;

export async function getAlbumsPage(options: EntityListPageOptions) {
  const db = await initDB();
  const limit = Math.max(1, Math.min(201, Math.trunc(options.limit)));
  const after = options.after || null;
  const res = await db.query(`
    WITH page_albums AS (
      SELECT a.*
      FROM albums a
      WHERE $1::text IS NULL OR (a.title, a.id::text) > ($1::text, $2::text)
      ORDER BY a.title ASC, a.id::text ASC
      LIMIT $3
    )
    SELECT ${ALBUM_CARD_COLUMNS}
    FROM page_albums a
    ${ALBUM_CARD_AGGREGATE}
    ORDER BY a.title ASC, a.id ASC
  `, [after?.sort || null, after?.id || null, limit]);
  return res.rows;
}

/** Album card rows (same shape as getAlbumsPage) for the given ids, in no particular order. */
export async function getAlbumCardsByIds(ids: string[]) {
  if (ids.length === 0) return [];
  const db = await initDB();
  const res = await db.query(`
    SELECT ${ALBUM_CARD_COLUMNS}
    FROM albums a
    ${ALBUM_CARD_AGGREGATE}
    WHERE a.id = ANY($1::uuid[])`, [ids]);
  return res.rows;
}

/** Artist card rows (same shape as getArtistsPage) for the given ids, in no particular order. */
export async function getArtistCardsByIds(ids: string[]) {
  if (ids.length === 0) return [];
  const db = await initDB();
  const res = await db.query(
    `SELECT id, name, image_url, artwork_url, genres, community_tags, artist_type, area, lifespan_begin
       FROM artists WHERE id = ANY($1::uuid[])`, [ids]);
  return res.rows;
}

export async function getAllGenres() {
  const db = await initDB();
  const res = await db.query(`
    SELECT g.*,
      COUNT(DISTINCT tg.track_id)::int AS track_count,
      COUNT(DISTINCT alias.id)::int AS alias_count
    FROM genres g
    LEFT JOIN track_genres tg ON tg.genre_id = g.id
    LEFT JOIN genres alias ON alias.merged_into = g.id
    WHERE g.merged_into IS NULL
    GROUP BY g.id
    HAVING COUNT(DISTINCT tg.track_id) > 0
    ORDER BY g.name ASC
  `);
  return res.rows;
}

export async function getGenresPage(options: EntityListPageOptions) {
  const db = await initDB();
  const limit = Math.max(1, Math.min(201, Math.trunc(options.limit)));
  const after = options.after || null;
  const res = await db.query(`
    WITH page_genres AS (
      SELECT g.*
      FROM genres g
      WHERE g.merged_into IS NULL
        AND EXISTS (SELECT 1 FROM track_genres tg WHERE tg.genre_id = g.id)
        AND ($1::text IS NULL OR (g.name, g.id::text) > ($1::text, $2::text))
      ORDER BY g.name ASC, g.id::text ASC
      LIMIT $3
    )
    SELECT g.*,
      COALESCE(agg.track_count, 0) AS track_count,
      COALESCE(agg.alias_count, 0) AS alias_count
    FROM page_genres g
    LEFT JOIN LATERAL (
      SELECT
        (SELECT COUNT(DISTINCT tg.track_id)::int FROM track_genres tg WHERE tg.genre_id = g.id) AS track_count,
        (SELECT COUNT(DISTINCT alias.id)::int FROM genres alias WHERE alias.merged_into = g.id) AS alias_count
    ) agg ON TRUE
    ORDER BY g.name ASC, g.id ASC
  `, [after?.sort || null, after?.id || null, limit]);
  return res.rows;
}

/**
 * The genre and style hierarchy of the library's genres, so the old genre
 * view and the genre filter can group styles under their genre: a genre is
 * its own path ("Rock"), a style "Genre.Style" ("Rock.Grunge"; a dot in a
 * name becomes a space). A style name in two genres goes under the one with
 * more of its tracks. Unavailable until the taxonomy is seeded.
 */
export async function getGenreTaxonomyPaths(): Promise<{ available: boolean; paths: Record<string, string> }> {
  const db = await initDB();
  const seeded = (await db.query('SELECT 1 FROM style LIMIT 1')).rowCount;
  if (!seeded) return { available: false, paths: {} };
  const res = await db.query(`
    WITH lib AS (
      SELECT DISTINCT g.name
      FROM track_genres tg
      JOIN genres g ON g.id = tg.genre_id
      WHERE g.merged_into IS NULL AND trim(g.name) <> ''
    )
    SELECT lower(lib.name) AS name,
           COALESCE(replace(tgn.name, '.', ' '), sp.path) AS path
    FROM lib
    LEFT JOIN taxonomy_genre tgn ON tgn.name = lib.name
    LEFT JOIN LATERAL (
      SELECT replace(s.genre, '.', ' ') || '.' || replace(s.name, '.', ' ') AS path
      FROM style s
      WHERE s.name = lib.name
      ORDER BY (SELECT COUNT(*) FROM track_styles ts WHERE ts.style_id = s.id) DESC, s.genre
      LIMIT 1
    ) sp ON true
    WHERE COALESCE(tgn.name, sp.path) IS NOT NULL
  `);
  const paths: Record<string, string> = {};
  for (const row of res.rows) paths[row.name] = row.path;
  return { available: true, paths };
}

// Tracks where this artist APPEARS but isn't the primary/owner — the
// "appears on" / collaborations list. Server-side (name ILIKE on the artist /
// multi-artist fields) so ArtistDetail doesn't need the full in-memory library.
// Approximate vs the client's canonical-key match, but serviceable; bounded.
export async function getArtistAppearsOnTracks(artistId: string, artistName: string | null, userId: string | null = null) {
  const name = (artistName || '').trim();
  if (!name) return [];
  const db = await initDB();
  // `artists` is a JSON array text like ["A","B"]; match the exact quoted
  // element so short names (e.g. "Sia") don't substring-hit "Anastasia". Also
  // accept an exact whole-string artist match for single-artist rows. Albums
  // the artist co-owns are their own releases, not appearances.
  const token = `%"${name}"%`;
  const coOwned = await getCoOwnedAlbumIds(db, name);
  const lovedSelect = userId ? '(ult.track_id IS NOT NULL)' : 'FALSE';
  const lovedJoin = userId ? 'LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $5' : '';
  const sql = `
    SELECT t.*, ${lovedSelect} AS is_loved
    FROM tracks t ${lovedJoin}
    WHERE t.artist_id IS DISTINCT FROM $1
      AND (t.artists ILIKE $2 OR lower(btrim(t.artist)) = lower($3))
      AND lower(btrim(COALESCE(t.album_artist, t.artist, ''))) <> lower($3)
      AND (t.album_id IS NULL OR NOT t.album_id = ANY($4::uuid[]))
    ORDER BY t.album, t.track_number ASC NULLS LAST
    LIMIT 300`;
  const res = userId
    ? await db.query(sql, [artistId, token, name, coOwned, userId])
    : await db.query(sql, [artistId, token, name, coOwned]);
  return res.rows.map(mapTrackRow);
}

// Albums whose album-artist credit joins this artist with others the library
// credits on their own ("Justin Timberlake & Timbaland", "Armin van Buuren &
// Olive Anguz"): each of them owns the album, as the credit says. The same
// rule splitJoinedArtistCredits applies to guest credits: a duo whose halves
// aren't artists of their own ("Simon & Garfunkel"), or a joined name
// wholeActNames() leaves whole ("Bob Marley & The Wailers"), owns its albums
// alone.
async function getCoOwnedAlbumIds(db: Pool, artistName: string): Promise<string[]> {
  const key = normalizeArtistIdentityKey(artistName);
  if (!key) return [];
  const albums = (await db.query(
    `SELECT id, artist_name FROM albums
      WHERE strpos(lower(artist_name), lower($1)) > 0 AND lower(btrim(artist_name)) <> lower(btrim($1))`,
    [artistName],
  )).rows;
  const owners = await getAlbumCoOwners(db, albums.map((album: any) => String(album.artist_name)));
  return albums
    .filter((album: any) => owners.get(String(album.artist_name).toLowerCase())?.some(name => normalizeArtistIdentityKey(name) === key))
    .map((album: any) => String(album.id));
}

// The artists that own albums credited to each of these joined album-artist
// credits (lower-cased credit → names); a credit owned by one act is absent.
// Same rule as splitJoinedArtistCredits: every name credited on its own, the
// credit not one wholeActNames() leaves whole, or split by the user.
export async function getAlbumCoOwners(db: Pool, credits: string[]): Promise<Map<string, string[]>> {
  const owners = new Map<string, string[]>();
  const candidates = [...new Set(credits.map(credit => credit.toLowerCase()))]
    .filter(credit => joinedCreditSplits(credit).length > 0);
  if (candidates.length === 0) return owners;
  const acts = await wholeActNames(db, candidates);
  const open = credits.filter(credit => !acts.has(credit.toLowerCase()));
  if (open.length === 0) return owners;

  const decisions = await getJoinedCreditDecisions(db);
  const halves = [...new Set(open.flatMap(credit => joinedCreditSplits(credit).flat()))];
  const credited = new Set((await db.query(
    `SELECT lower(h) AS name FROM unnest($1::text[]) AS h
      WHERE EXISTS (SELECT 1 FROM tracks t WHERE t.artists ILIKE '%' || to_json(h)::text || '%')`,
    [halves],
  )).rows.map((row: any) => String(row.name)));
  for (const credit of open) {
    const decision = decisions.get(normalizeArtistIdentityKey(credit));
    const names = decision?.decision === 'split' ? decision.names
      : splitJoinedCredit(credit, name => credited.has(name.toLowerCase()));
    if (names && names.length > 1) owners.set(credit.toLowerCase(), names);
  }
  return owners;
}

export async function getTracksByArtist(artistId: string, userId: string | null = null) {
  const db = await initDB();
  const res = userId
    ? await db.query(
        `SELECT t.*, (ult.track_id IS NOT NULL) AS is_loved
         FROM tracks t
         LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $2
         WHERE t.artist_id = $1`,
        [artistId, userId])
    : await db.query('SELECT t.*, FALSE AS is_loved FROM tracks t WHERE t.artist_id = $1', [artistId]);
  return res.rows.map(mapTrackRow);
}

// Tracks on albums this artist OWNS (albums.artist_name) without being the
// per-track performer credit. This is the DJ-mix / mixed-compilation case:
// every track on such an album carries the artist as album_artist while
// artist_id credits the real performer, so a pure artist_id query misses the
// whole album — and getArtistAppearsOnTracks deliberately excludes owned
// albums. Serves the Artist page so owned comps appear under the artist's
// releases with their full track lists, as do albums the artist co-owns
// (getCoOwnedAlbumIds). Callers must skip VA pseudo-artists
// (artists.is_va_pseudo), or "Various Artists" would claim every comp.
export async function getUncreditedTracksOnOwnedAlbums(
  artistId: string,
  artistName: string | null,
  userId: string | null = null,
) {
  const name = (artistName || '').trim();
  if (!name) return [];
  const db = await initDB();
  const coOwned = await getCoOwnedAlbumIds(db, name);
  const lovedSelect = userId ? '(ult.track_id IS NOT NULL)' : 'FALSE';
  const lovedJoin = userId ? 'LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $4' : '';
  const sql = `
    SELECT t.*, ${lovedSelect} AS is_loved
    FROM tracks t
    JOIN albums al ON al.id = t.album_id
    ${lovedJoin}
    WHERE (lower(btrim(al.artist_name)) = lower(btrim($2)) OR al.id = ANY($3::uuid[]))
      AND t.artist_id IS DISTINCT FROM $1
    ORDER BY t.album ASC, t.disc_number ASC NULLS LAST, t.track_number ASC NULLS LAST`;
  const res = userId
    ? await db.query(sql, [artistId, name, coOwned, userId])
    : await db.query(sql, [artistId, name, coOwned]);
  return res.rows.map(mapTrackRow);
}

// Album rows this artist owns by album-artist name, with a per-album track
// count. Lean alternative to getUncreditedTracksOnOwnedAlbums for VA
// pseudo-artists: "Various Artists" can own hundreds of comps (a quarter of
// the library's tracks), so the artist endpoint ships these album rows
// instead of every comp track. Zero-track album rows are skipped.
export async function getAlbumsOwnedByArtistName(artistName: string | null) {
  const name = (artistName || '').trim();
  if (!name) return [];
  const db = await initDB();
  const res = await db.query(
    `SELECT al.*, COUNT(t.id)::int AS track_count,
       -- Representative embedded-cover hash (same trick as getAllAlbums) so
       -- the client builds a LOCAL /api/art URL for each card instead of
       -- falling back to the rate-limited external art proxy.
       (array_agg(t.art_hash ORDER BY t.track_number NULLS LAST)
          FILTER (WHERE COALESCE(t.art_hash, '') <> ''))[1] AS art_hash
     FROM albums al
     LEFT JOIN tracks t ON t.album_id = al.id
     WHERE lower(btrim(al.artist_name)) = lower(btrim($1))
     GROUP BY al.id
     HAVING COUNT(t.id) > 0
     ORDER BY COALESCE(al.release_year, 9999) DESC, al.title ASC`,
    [name]
  );
  return res.rows;
}

// Recomputes the per-artist averaged audio profiles MV. Cheap to call after an
// analysis batch; no-op-safe if the MV is missing on older DBs. Tries the
// non-blocking CONCURRENTLY refresh first (needs a prior populate + the unique
// index), falling back to a plain refresh.
export async function refreshArtistAudioProfiles(): Promise<void> {
  const db = await initDB();
  try {
    await db.query('REFRESH MATERIALIZED VIEW CONCURRENTLY artist_audio_profiles');
  } catch {
    try {
      await db.query('REFRESH MATERIALIZED VIEW artist_audio_profiles');
    } catch (err: any) {
      console.warn('[AudioProfiles] refresh failed:', err?.message);
    }
  }
}

export async function getSimilarArtistsByAudioProfile(artistId: string, limit: number = 8) {
  const db = await initDB();
  const safeLimit = Math.max(1, Math.min(24, Math.floor(limit)));
  // Target profile is computed live for just this artist (indexed by
  // artist_id) so it stays correct even between MV refreshes; candidates come
  // from the precomputed artist_audio_profiles MV instead of re-aggregating
  // the whole library on every request. The image is read live from artists
  // (it updates independently of analysis).
  const res = await db.query(`
    WITH target AS (
      SELECT
        AVG(tf.acoustic_vector_8d) AS musicnn_profile,
        AVG(tf.embedding_vector) AS effnet_profile,
        COUNT(tf.acoustic_vector_8d) AS analyzed_tracks
      FROM tracks t
      JOIN track_features tf ON tf.track_id = t.id
      WHERE t.artist_id = $1
        AND tf.acoustic_vector_8d IS NOT NULL
        AND tf.is_simulated = FALSE
        AND LOWER(TRIM(COALESCE(t.album_artist, t.artist, ''))) NOT IN ('unknown artist', '???')
    ),
    scored AS (
      SELECT
        p.artist_id AS id,
        a.name,
        ${artistImageSql('a')} AS image_url,
        p.track_count,
        p.album_count,
        p.analyzed_tracks,
        CASE
          WHEN target.effnet_profile IS NOT NULL AND p.effnet_profile IS NOT NULL
            THEN ((p.musicnn_profile <-> target.musicnn_profile) * 0.35) + ((p.effnet_profile <=> target.effnet_profile) * 0.65)
          ELSE p.musicnn_profile <-> target.musicnn_profile
        END AS distance
      FROM artist_audio_profiles p
      JOIN artists a ON a.id = p.artist_id
      CROSS JOIN target
      WHERE p.artist_id <> $1
        AND target.analyzed_tracks > 0
    )
    SELECT
      id,
      name,
      image_url,
      track_count,
      album_count,
      analyzed_tracks,
      distance,
      GREATEST(0, LEAST(100, ROUND(100 / (1 + distance * 18))))::int AS match_score
    FROM scored
    ORDER BY distance ASC, track_count DESC, name ASC
    LIMIT $2
  `, [artistId, safeLimit]);

  return res.rows.map((row: any) => ({
    id: row.id,
    name: row.name,
    imageUrl: row.image_url || undefined,
    trackCount: row.track_count || 0,
    albumCount: row.album_count || 0,
    analyzedTracks: row.analyzed_tracks || 0,
    distance: typeof row.distance === 'number' ? row.distance : Number(row.distance),
    matchScore: row.match_score || 0,
  }));
}

/**
 * The release as an album's files tag it (label, release and original release
 * dates, medium, catalog number, barcode, status, ℗ line, disc subtitles):
 * each the value most of its tracks carry, so one odd track doesn't decide
 * it. Nulls until the files have been read (scan or re-read).
 */
export async function getAlbumReleaseFacts(albumId: string): Promise<{
  label: string | null; releaseDate: string | null; originalDate: string | null; media: string | null;
  catalogNumber: string | null; barcode: string | null; releaseStatus: string | null; copyright: string | null;
  discSubtitles: Array<{ disc: number; subtitle: string }>;
}> {
  const db = await initDB();
  const [facts, discs] = await Promise.all([
    db.query(
      `SELECT mode() WITHIN GROUP (ORDER BY label) AS label,
              mode() WITHIN GROUP (ORDER BY release_date) AS release_date,
              mode() WITHIN GROUP (ORDER BY original_date) AS original_date,
              mode() WITHIN GROUP (ORDER BY media) AS media,
              mode() WITHIN GROUP (ORDER BY catalog_number) AS catalog_number,
              mode() WITHIN GROUP (ORDER BY barcode) AS barcode,
              mode() WITHIN GROUP (ORDER BY release_status) AS release_status,
              mode() WITHIN GROUP (ORDER BY copyright) AS copyright
         FROM tracks WHERE album_id = $1`,
      [albumId]
    ),
    // Each disc's subtitle, as most of its tracks tag it.
    db.query(
      `SELECT disc_number AS disc, mode() WITHIN GROUP (ORDER BY disc_subtitle) AS subtitle
         FROM tracks WHERE album_id = $1 AND disc_number IS NOT NULL AND disc_subtitle IS NOT NULL
        GROUP BY disc_number ORDER BY disc_number`,
      [albumId]
    ),
  ]);
  const row = facts.rows[0] || {};
  return {
    label: row.label ?? null,
    releaseDate: row.release_date ?? null,
    originalDate: row.original_date ?? null,
    media: row.media ?? null,
    catalogNumber: row.catalog_number ?? null,
    barcode: row.barcode ?? null,
    releaseStatus: row.release_status ?? null,
    copyright: row.copyright ?? null,
    discSubtitles: discs.rows.map((disc: any) => ({ disc: Number(disc.disc), subtitle: String(disc.subtitle) })),
  };
}

export async function getTracksByAlbum(albumId: string, userId: string | null = null) {
  const db = await initDB();
  const res = userId
    ? await db.query(
        `SELECT t.*, (ult.track_id IS NOT NULL) AS is_loved
         FROM tracks t
         LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $2
         WHERE t.album_id = $1
         ORDER BY t.track_number ASC NULLS LAST`,
        [albumId, userId])
    : await db.query('SELECT t.*, FALSE AS is_loved FROM tracks t WHERE t.album_id = $1 ORDER BY t.track_number ASC NULLS LAST', [albumId]);
  return res.rows.map(mapTrackRow);
}

export async function getTracksByGenre(genreId: string, _genreName?: string | null, userId: string | null = null) {
  const db = await initDB();
  const canonicalGenreId = await resolveMergedGenre(db, genreId);
  // `track_genres` contains resolved primary and secondary membership, so a
  // canonical detail page includes every grouped spelling without matching
  // serialized raw metadata by substring.
  const lovedSelect = userId ? '(ult.track_id IS NOT NULL)' : 'FALSE';
  const lovedJoin = userId ? 'LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $LOVED' : '';
  const sql = `SELECT t.*, ${lovedSelect} AS is_loved
     FROM tracks t ${lovedJoin}
     WHERE EXISTS (
       SELECT 1 FROM track_genres tg
       WHERE tg.track_id = t.id AND tg.genre_id = $1
     )`;
  const res = userId
    ? await db.query(sql.replace('$LOVED', '$2'), [canonicalGenreId, userId])
    : await db.query(sql, [canonicalGenreId]);
  return res.rows.map(mapTrackRow);
}

type ArtistCanonicalRow = {
  id: string;
  name: string;
  mbid: string | null;
  normalized_key: string | null;
  created_at: Date | string;
  track_count: number;
};

function chooseCanonicalArtist(rows: ArtistCanonicalRow[]): ArtistCanonicalRow {
  return [...rows].sort((a, b) => {
    const trackDelta = Number(b.track_count || 0) - Number(a.track_count || 0);
    if (trackDelta !== 0) return trackDelta;

    const scoreDelta = scoreArtistDisplayName(b.name) - scoreArtistDisplayName(a.name);
    if (scoreDelta !== 0) return scoreDelta;

    const mbidDelta = Number(Boolean(b.mbid)) - Number(Boolean(a.mbid));
    if (mbidDelta !== 0) return mbidDelta;

    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  })[0];
}

async function mergeArtistRows(db: Pool, canonical: ArtistCanonicalRow, duplicate: ArtistCanonicalRow) {
  if (canonical.id === duplicate.id) return;

  // Only inherit duplicate metadata when the two rows share a canonical
  // identity ("Tiësto" / "Tiesto"). For amp-compound merges like
  // "Sia & At home with the kids" -> "Sia", the duplicate's MBID/image/etc.
  // belong to the credit string, not to the canonical artist, so dropping
  // them is the safer default.
  const sameCanonicalIdentity = Boolean(canonical.normalized_key)
    && canonical.normalized_key === duplicate.normalized_key;

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    if (sameCanonicalIdentity) {
      await client.query(`
        UPDATE artists canonical
        SET
          image_url = COALESCE(canonical.image_url, duplicate.image_url),
          artwork_url = COALESCE(canonical.artwork_url, duplicate.artwork_url),
          bio = COALESCE(canonical.bio, duplicate.bio),
          mbid = COALESCE(canonical.mbid, duplicate.mbid),
          normalized_key = COALESCE(canonical.normalized_key, duplicate.normalized_key),
          disambiguation = COALESCE(canonical.disambiguation, duplicate.disambiguation),
          area = COALESCE(canonical.area, duplicate.area),
          artist_type = COALESCE(canonical.artist_type, duplicate.artist_type),
          lifespan_begin = COALESCE(canonical.lifespan_begin, duplicate.lifespan_begin),
          lifespan_end = COALESCE(canonical.lifespan_end, duplicate.lifespan_end),
          links = COALESCE(canonical.links, duplicate.links),
          genres = COALESCE(canonical.genres, duplicate.genres),
          community_tags = COALESCE(canonical.community_tags, duplicate.community_tags),
          listeners = COALESCE(canonical.listeners, duplicate.listeners),
          members = COALESCE(canonical.members, duplicate.members),
          jambase_id = COALESCE(canonical.jambase_id, duplicate.jambase_id)
        FROM artists duplicate
        WHERE canonical.id = $1 AND duplicate.id = $2
      `, [canonical.id, duplicate.id]);
    }

    await client.query('UPDATE tracks SET artist_id = $1 WHERE artist_id = $2', [canonical.id, duplicate.id]);
    await client.query('UPDATE concert_events SET artist_id = $1 WHERE artist_id = $2', [canonical.id, duplicate.id]);

    // For amp-compound merges, the duplicate's name may also be stored as the
    // owner string on `albums.artist_name`. The display layer falls back to a
    // clean split when both halves are still known artists ("Tony Bennett &
    // Lady Gaga" -> two chips), so only rewrite the album owner when the
    // duplicate's halves don't both resolve to known artist rows. This keeps
    // collaboration headers intact while cleaning up junk credits like
    // "Sia & At home with the kids" once the second half is gone.
    if (!sameCanonicalIdentity) {
      const halves = (duplicate.name || '').split(/\s+[&+]\s+/).map(s => s.trim()).filter(Boolean);
      let cleanSplit = halves.length >= 2;
      if (cleanSplit) {
        for (const h of halves) {
          const key = normalizeArtistIdentityKey(h);
          if (!key) { cleanSplit = false; break; }
          if (key === duplicate.normalized_key) { cleanSplit = false; break; }
          const exists = await client.query('SELECT 1 FROM artists WHERE normalized_key = $1 AND id <> $2 LIMIT 1', [key, duplicate.id]);
          if (exists.rows.length === 0) { cleanSplit = false; break; }
        }
      }
      if (!cleanSplit) {
        // Can't blindly UPDATE artist_name — albums has UNIQUE(title,
        // artist_name), so if an album with the same title already exists
        // under the canonical name we'd hit
        // albums_title_artist_name_key. For each conflicting album, fold
        // its tracks into the survivor and drop the duplicate row.
        const dupAlbums = await client.query(
          'SELECT id, title FROM albums WHERE LOWER(artist_name) = LOWER($1)',
          [duplicate.name]
        );
        for (const album of dupAlbums.rows) {
          const survivor = await client.query(
            'SELECT id FROM albums WHERE LOWER(title) = LOWER($1) AND LOWER(artist_name) = LOWER($2) AND id <> $3 LIMIT 1',
            [album.title, canonical.name, album.id]
          );
          if (survivor.rows.length > 0) {
            await client.query('UPDATE tracks SET album_id = $1 WHERE album_id = $2', [survivor.rows[0].id, album.id]);
            await client.query('DELETE FROM albums WHERE id = $1', [album.id]);
          } else {
            await client.query('UPDATE albums SET artist_name = $1 WHERE id = $2', [canonical.name, album.id]);
          }
        }
      }
    }

    await client.query(`
      INSERT INTO user_artist_subscriptions (user_id, artist_id, created_at, source)
      SELECT user_id, $1, created_at, source
      FROM user_artist_subscriptions
      WHERE artist_id = $2
      ON CONFLICT (user_id, artist_id) DO UPDATE SET
        created_at = LEAST(user_artist_subscriptions.created_at, EXCLUDED.created_at),
        source = CASE
          WHEN user_artist_subscriptions.source = 'explicit' OR EXCLUDED.source = 'explicit' THEN 'explicit'
          ELSE user_artist_subscriptions.source
        END
    `, [canonical.id, duplicate.id]);
    await client.query('DELETE FROM user_artist_subscriptions WHERE artist_id = $1', [duplicate.id]);

    await client.query(`
      INSERT INTO user_dismissed_auto_artists (user_id, artist_id, dismissed_at)
      SELECT user_id, $1, dismissed_at
      FROM user_dismissed_auto_artists
      WHERE artist_id = $2
      ON CONFLICT (user_id, artist_id) DO UPDATE SET
        dismissed_at = GREATEST(user_dismissed_auto_artists.dismissed_at, EXCLUDED.dismissed_at)
    `, [canonical.id, duplicate.id]);
    await client.query('DELETE FROM user_dismissed_auto_artists WHERE artist_id = $1', [duplicate.id]);

    await client.query(`
      INSERT INTO artist_concerts_cache (artist_id, jambase_id, events_count, last_error, fetched_at)
      SELECT $1, jambase_id, events_count, last_error, fetched_at
      FROM artist_concerts_cache
      WHERE artist_id = $2
      ON CONFLICT (artist_id) DO UPDATE SET
        jambase_id = COALESCE(artist_concerts_cache.jambase_id, EXCLUDED.jambase_id),
        events_count = GREATEST(artist_concerts_cache.events_count, EXCLUDED.events_count),
        last_error = COALESCE(artist_concerts_cache.last_error, EXCLUDED.last_error),
        fetched_at = GREATEST(artist_concerts_cache.fetched_at, EXCLUDED.fetched_at)
    `, [canonical.id, duplicate.id]);
    await client.query('DELETE FROM artist_concerts_cache WHERE artist_id = $1', [duplicate.id]);

    // Preserve the duplicate row as a merge redirect so refresh-metadata can't
    // recreate the same credit string as a fresh row (which would re-surface
    // it as a duplicate candidate). Re-target any existing redirects that
    // pointed at this duplicate so chains stay flat.
    await client.query('UPDATE artists SET merged_into = $1 WHERE merged_into = $2', [canonical.id, duplicate.id]);
    await client.query('UPDATE artists SET merged_into = $1 WHERE id = $2', [canonical.id, duplicate.id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function canonicalizeArtistEntities(db: Pool) {
  const canonicalizationDone = await getSystemSetting(ARTIST_CANONICALIZATION_SETTING) === true;
  const artistsRes = await db.query(`
    SELECT a.*, COUNT(t.id)::int AS track_count
    FROM artists a
    LEFT JOIN tracks t ON t.artist_id = a.id
    GROUP BY a.id
    ORDER BY a.created_at ASC
  `);

  const rows = artistsRes.rows.map((row: any) => ({
    ...row,
    normalized_key: row.normalized_key || normalizeArtistIdentityKey(row.name) || null,
    track_count: Number(row.track_count || 0),
  })) as ArtistCanonicalRow[];

  for (const row of rows) {
    if (row.normalized_key !== (artistsRes.rows.find((raw: any) => raw.id === row.id)?.normalized_key || null)) {
      await db.query('UPDATE artists SET normalized_key = $1 WHERE id = $2', [row.normalized_key, row.id]);
    }
  }

  if (canonicalizationDone) return;

  const byMbid = new Map<string, ArtistCanonicalRow[]>();
  const byKey = new Map<string, ArtistCanonicalRow[]>();
  for (const row of rows) {
    if (row.mbid) {
      const key = row.mbid.toLowerCase();
      byMbid.set(key, [...(byMbid.get(key) || []), row]);
    }
    if (row.normalized_key && row.normalized_key.length >= 3) {
      byKey.set(row.normalized_key, [...(byKey.get(row.normalized_key) || []), row]);
    }
  }

  const mergedIds = new Set<string>();
  let mergeCount = 0;
  const mergeGroup = async (group: ArtistCanonicalRow[]) => {
    const active = group.filter(row => !mergedIds.has(row.id));
    if (active.length < 2) return;
    const canonical = chooseCanonicalArtist(active);
    for (const duplicate of active) {
      if (duplicate.id === canonical.id) continue;
      await mergeArtistRows(db, canonical, duplicate);
      mergedIds.add(duplicate.id);
      mergeCount++;
    }
  };

  for (const group of byMbid.values()) {
    if (group.length > 1) await mergeGroup(group);
  }

  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const mbids = new Set(group.map(row => row.mbid).filter(Boolean));
    if (mbids.size > 1) continue;
    await mergeGroup(group);
  }

  clearEntityCaches();
  await setSystemSetting(ARTIST_CANONICALIZATION_SETTING, true);
  if (mergeCount > 0) {
    console.log(`[DB Migration] Canonicalized ${mergeCount} duplicate artist row(s)`);
  }
}

// Moves user attachments (subscriptions, dismissed auto-subscriptions) from an
// artist row about to lose its tracks to the artist that takes them, before
// purgeOrphanedEntities() deletes the row (CASCADE would drop them).
async function moveArtistAttachments(db: Pool, fromId: string, toId: string) {
  await db.query(`
    INSERT INTO user_artist_subscriptions (user_id, artist_id, created_at, source)
    SELECT user_id, $1, created_at, source
    FROM user_artist_subscriptions
    WHERE artist_id = $2
    ON CONFLICT (user_id, artist_id) DO UPDATE SET
      created_at = LEAST(user_artist_subscriptions.created_at, EXCLUDED.created_at),
      source = CASE
        WHEN user_artist_subscriptions.source = 'explicit' OR EXCLUDED.source = 'explicit' THEN 'explicit'
        ELSE user_artist_subscriptions.source
      END
  `, [toId, fromId]);
  await db.query('DELETE FROM user_artist_subscriptions WHERE artist_id = $1', [fromId]);

  await db.query(`
    INSERT INTO user_dismissed_auto_artists (user_id, artist_id, dismissed_at)
    SELECT user_id, $1, dismissed_at
    FROM user_dismissed_auto_artists
    WHERE artist_id = $2
    ON CONFLICT (user_id, artist_id) DO UPDATE SET
      dismissed_at = GREATEST(user_dismissed_auto_artists.dismissed_at, EXCLUDED.dismissed_at)
  `, [toId, fromId]);
  await db.query('DELETE FROM user_dismissed_auto_artists WHERE artist_id = $1', [fromId]);
}

// Compound credits like "Alok, Martin Jensen & Jason Derulo" were stored as a
// single artist row in early scans. We can detect them now via the smarter
// splitter and pre-move user attachments (subscriptions, dismissed-auto)
// to the first individual artist before the entity backfill loop reroutes
// `tracks.artist_id` away from the compound row. Once no tracks reference
// the compound row, `purgeOrphanedEntities()` removes it (CASCADE drops
// concert events / cache, which were always wrong for a compound credit).
async function migrateCompoundArtistCredits(db: Pool) {
  if (await getSystemSetting(COMPOUND_CREDIT_SPLIT_SETTING) === true) return;

  const artistsRes = await db.query('SELECT id, name FROM artists WHERE name LIKE $1', ['%,%']);
  let migratedRows = 0;

  for (const row of artistsRes.rows) {
    const split = splitArtistNames(row.name);
    if (split.length < 2) continue;

    const firstIndividualId = await getOrCreateArtist(split[0], null);
    if (firstIndividualId === row.id) continue;

    await moveArtistAttachments(db, row.id, firstIndividualId);

    migratedRows++;
  }

  if (migratedRows > 0) {
    console.log(`[DB Migration] Pre-moved attachments for ${migratedRows} compound-credit artist row(s)`);
  }
}

// Aligns `albums.artist_name` to the album's track-level resolved artist when
// the stored owner is a compound credit ("Sia & At home with the kids") whose
// halves can't both be resolved to existing artist rows — meaning the album
// header would otherwise render a single non-clickable chunk. Albums whose
// owner splits cleanly via the display parser (e.g. "Tony Bennett & Lady Gaga"
// / "The Chainsmokers + Kygo") are intentionally left alone so the header
// keeps both collaborators as clickable chips.
async function syncAlbumArtistNames(db: Pool) {
  if (await getSystemSetting(ALBUM_ARTIST_NAME_SYNC_SETTING) === true) return;

  const knownKeysRes = await db.query(
    `SELECT normalized_key FROM artists WHERE normalized_key IS NOT NULL`
  );
  const knownKeys = new Set<string>();
  for (const row of knownKeysRes.rows) {
    if (row.normalized_key) knownKeys.add(row.normalized_key);
  }

  const albumsRes = await db.query(`
    SELECT id, artist_name FROM albums
    WHERE artist_name ~ '\\s+[&+]\\s+'
      AND artist_name NOT LIKE '%,%'
  `);

  let updated = 0;
  for (const album of albumsRes.rows) {
    const artistName: string = album.artist_name || '';
    const halves = artistName.split(/\s+[&+]\s+/).map(s => s.trim()).filter(Boolean);
    if (halves.length < 2) continue;

    // Display layer would split cleanly into clickable chips — leave alone.
    if (halves.every(h => knownKeys.has(normalizeArtistIdentityKey(h)))) continue;

    // Otherwise, align to the album's track consensus when all tracks share
    // the same artist_id. Skip multi-artist (compilation-style) albums.
    const consensusRes = await db.query(`
      SELECT a.id AS artist_id, a.name
      FROM tracks t
      JOIN artists a ON a.id = t.artist_id
      WHERE t.album_id = $1
      GROUP BY a.id, a.name
    `, [album.id]);

    if (consensusRes.rows.length !== 1) continue;
    const newName: string = consensusRes.rows[0].name || '';
    if (!newName || newName === artistName) continue;

    await db.query('UPDATE albums SET artist_name = $1 WHERE id = $2', [newName, album.id]);
    updated++;
  }

  await setSystemSetting(ALBUM_ARTIST_NAME_SYNC_SETTING, true);
  if (updated > 0) {
    console.log(`[DB Migration] Aligned ${updated} album artist_name field(s) with track consensus`);
  }
}

export interface ArtistDuplicateCandidate {
  candidateKey: string;
  normalizedKey: string;
  signature: string;
  totalTracks: number;
  artists: Array<{
    id: string;
    name: string;
    mbid: string | null;
    imageUrl?: string;
    trackCount: number;
    albumCount: number;
    displayScore: number;
  }>;
}

function buildArtistDuplicateCandidate(rows: any[]): ArtistDuplicateCandidate {
  const sorted = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const normalizedKey = String(sorted[0].normalized_key || '');
  const signature = sorted
    .map(row => `${row.id}:${Number(row.track_count || 0)}:${Number(row.album_count || 0)}`)
    .join('|');

  return {
    candidateKey: `artist-normalized:${normalizedKey}`,
    normalizedKey,
    signature,
    totalTracks: sorted.reduce((sum, row) => sum + Number(row.track_count || 0), 0),
    artists: sorted
      .map(row => ({
        id: row.id,
        name: row.name,
        mbid: row.mbid || null,
        imageUrl: row.image_url || undefined,
        trackCount: Number(row.track_count || 0),
        albumCount: Number(row.album_count || 0),
        displayScore: scoreArtistDisplayName(row.name),
      }))
      .sort((a, b) => {
        const trackDelta = b.trackCount - a.trackCount;
        if (trackDelta !== 0) return trackDelta;
        const scoreDelta = b.displayScore - a.displayScore;
        if (scoreDelta !== 0) return scoreDelta;
        return a.name.localeCompare(b.name);
      }),
  };
}

export async function getArtistDuplicateCandidates(): Promise<ArtistDuplicateCandidate[]> {
  const db = await initDB();
  await db.query(`
    UPDATE artists
    SET normalized_key = $1
    WHERE normalized_key IS NULL AND name = $2
  `, [normalizeArtistIdentityKey(UNKNOWN_ARTIST), UNKNOWN_ARTIST]);

  const statsRes = await db.query(`
    SELECT
      a.id,
      a.name,
      a.mbid,
      COALESCE(a.normalized_key, '') AS normalized_key,
      a.image_url,
      COUNT(t.id)::int AS track_count,
      COUNT(DISTINCT t.album_id)::int AS album_count
    FROM artists a
    LEFT JOIN tracks t ON t.artist_id = a.id
    WHERE a.normalized_key IS NOT NULL
      AND length(a.normalized_key) >= 3
      AND a.merged_into IS NULL
    GROUP BY a.id, a.name, a.mbid, a.normalized_key, a.image_url
    ORDER BY a.normalized_key ASC, COUNT(t.id) DESC, a.name ASC
  `);

  const allArtists = statsRes.rows;
  const candidatesByKey = new Map<string, ArtistDuplicateCandidate>();

  // (1) Same-canonical-identity duplicates: rows that share normalized_key.
  const byKey = new Map<string, any[]>();
  for (const row of allArtists) {
    const key = row.normalized_key;
    byKey.set(key, [...(byKey.get(key) || []), row]);
  }
  for (const [key, rows] of byKey.entries()) {
    if (rows.length < 2) continue;
    const candidate = buildArtistDuplicateCandidate(rows);
    candidatesByKey.set(candidate.candidateKey, candidate);
  }

  // (2) Collaboration-compound credits like "Sia & At home with the kids" or
  // "The Chainsmokers + Kygo" where the first half ("Sia" / "The Chainsmokers")
  // already exists as its own artist row. Genuine duos ("Nik & Jay",
  // "Chase & Status") aren't surfaced because their first half doesn't exist
  // as a separate artist row in the library.
  const COLLAB_SEPARATOR_RE = /\s+[&+]\s+/;
  const baseByKey = new Map<string, any>();
  for (const row of allArtists) {
    if (!baseByKey.has(row.normalized_key)) baseByKey.set(row.normalized_key, row);
  }
  for (const row of allArtists) {
    const name: string = row.name;
    if (!COLLAB_SEPARATOR_RE.test(name) || name.includes(',')) continue;
    const firstHalf = name.split(COLLAB_SEPARATOR_RE)[0].trim();
    if (!firstHalf) continue;
    const firstHalfKey = normalizeArtistIdentityKey(firstHalf);
    if (!firstHalfKey || firstHalfKey.length < 3) continue;
    if (firstHalfKey === row.normalized_key) continue;
    const base = baseByKey.get(firstHalfKey);
    if (!base || base.id === row.id) continue;

    const compoundKey = `artist-amp-compound:${firstHalfKey}::${row.id}`;
    if (candidatesByKey.has(compoundKey)) continue;

    const built = buildArtistDuplicateCandidate([base, row]);
    // Force the base ("Sia") to lead the artist list so the LibraryTab UI
    // defaults to it as canonical instead of the higher-track compound.
    const baseEntry = built.artists.find(a => a.id === base.id);
    const otherEntries = built.artists.filter(a => a.id !== base.id);
    candidatesByKey.set(compoundKey, {
      ...built,
      candidateKey: compoundKey,
      normalizedKey: firstHalfKey,
      artists: baseEntry ? [baseEntry, ...otherEntries] : built.artists,
    });
  }

  // (3) One MusicBrainz artist under different names. Scans name artist rows
  // after the files, so a spelling that differs from the existing row's gets
  // its own row carrying the same MBID ("Sabrina" next to "Sabrina Salerno").
  // A merged row's MBID counts for the row it was folded into, so a new
  // spelling of an artist the user already merged is listed next to that artist.
  const mergedRes = await db.query('SELECT id, merged_into FROM artists WHERE merged_into IS NOT NULL');
  const mergedInto = new Map<string, string>(mergedRes.rows.map((row: any) => [String(row.id), String(row.merged_into)]));
  const canonicalOf = (id: string) => {
    let current = id;
    for (let i = 0; i < 8 && mergedInto.has(current); i++) current = mergedInto.get(current)!;
    return current;
  };
  const mbidRes = await db.query('SELECT id, mbid FROM artists WHERE mbid IS NOT NULL');
  const canonicalIdsByMbid = new Map<string, Set<string>>();
  for (const row of mbidRes.rows) {
    const ids = canonicalIdsByMbid.get(row.mbid) || new Set<string>();
    ids.add(canonicalOf(String(row.id)));
    canonicalIdsByMbid.set(row.mbid, ids);
  }
  const sharedMbids = [...canonicalIdsByMbid.entries()].filter(([, ids]) => ids.size > 1);
  if (sharedMbids.length > 0) {
    const ids = [...new Set(sharedMbids.flatMap(([, set]) => [...set]))];
    const rowsRes = await db.query(`
      SELECT a.id, a.name, a.mbid, COALESCE(a.normalized_key, '') AS normalized_key, a.image_url,
             COUNT(t.id)::int AS track_count, COUNT(DISTINCT t.album_id)::int AS album_count
      FROM artists a
      LEFT JOIN tracks t ON t.artist_id = a.id
      WHERE a.id = ANY($1::uuid[]) AND a.merged_into IS NULL
      GROUP BY a.id
    `, [ids]);
    const rowById = new Map<string, any>(rowsRes.rows.map((row: any) => [String(row.id), row]));
    for (const [mbid, set] of sharedMbids) {
      const rows = [...set].map(id => rowById.get(id)).filter(Boolean);
      if (rows.length < 2) continue;
      // Rows that also share an identity key are already listed by (1).
      if (new Set(rows.map(row => row.normalized_key || row.name.toLowerCase())).size < 2) continue;
      const built = buildArtistDuplicateCandidate(rows);
      const top = built.artists[0];
      candidatesByKey.set(`artist-mbid:${mbid}`, {
        ...built,
        candidateKey: `artist-mbid:${mbid}`,
        normalizedKey: normalizeArtistIdentityKey(top.name) || top.name.toLowerCase(),
      });
    }
  }

  const candidates: ArtistDuplicateCandidate[] = [];
  for (const candidate of candidatesByKey.values()) {
    const review = await db.query(
      'SELECT 1 FROM artist_duplicate_reviews WHERE candidate_key = $1 AND signature = $2 LIMIT 1',
      [candidate.candidateKey, candidate.signature]
    );
    if (review.rows.length === 0) {
      candidates.push(candidate);
    }
  }

  return candidates.sort((a, b) => b.totalTracks - a.totalTracks || a.normalizedKey.localeCompare(b.normalizedKey));
}

export async function dismissArtistDuplicateCandidate(opts: {
  candidateKey: string;
  signature: string;
  artistIds: string[];
  userId?: string | null;
}) {
  const db = await initDB();
  await db.query(`
    INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, artist_ids, decided_by)
    VALUES ($1, $2, 'dismissed', $3::jsonb, $4)
    ON CONFLICT (candidate_key, signature) DO UPDATE SET
      decision = EXCLUDED.decision,
      artist_ids = EXCLUDED.artist_ids,
      decided_by = EXCLUDED.decided_by,
      created_at = NOW()
  `, [opts.candidateKey, opts.signature, JSON.stringify(opts.artistIds), opts.userId || null]);
}

export async function mergeArtistDuplicateCandidate(opts: {
  candidateKey: string;
  signature: string;
  canonicalArtistId: string;
  duplicateArtistIds: string[];
  userId?: string | null;
}) {
  const db = await initDB();
  const ids = Array.from(new Set([opts.canonicalArtistId, ...opts.duplicateArtistIds].filter(Boolean)));
  if (ids.length < 2) {
    throw new Error('At least two artists are required to merge');
  }

  const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(',');
  const res = await db.query(`
    SELECT a.*, COUNT(t.id)::int AS track_count
    FROM artists a
    LEFT JOIN tracks t ON t.artist_id = a.id
    WHERE a.id IN (${placeholders})
    GROUP BY a.id
  `, ids);

  if (res.rows.length !== ids.length) {
    throw new Error('One or more selected artists no longer exist');
  }

  const rows = res.rows.map((row: any) => ({
    ...row,
    normalized_key: row.normalized_key || normalizeArtistIdentityKey(row.name) || null,
    track_count: Number(row.track_count || 0),
  })) as ArtistCanonicalRow[];

  const canonical = rows.find(row => row.id === opts.canonicalArtistId);
  if (!canonical) throw new Error('Canonical artist not found');

  for (const duplicate of rows) {
    if (duplicate.id === canonical.id) continue;
    await mergeArtistRows(db, canonical, duplicate);
  }

  await db.query(`
    INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, canonical_artist_id, artist_ids, decided_by)
    VALUES ($1, $2, 'merged', $3, $4::jsonb, $5)
    ON CONFLICT (candidate_key, signature) DO UPDATE SET
      decision = EXCLUDED.decision,
      canonical_artist_id = EXCLUDED.canonical_artist_id,
      artist_ids = EXCLUDED.artist_ids,
      decided_by = EXCLUDED.decided_by,
      created_at = NOW()
  `, [opts.candidateKey, opts.signature, opts.canonicalArtistId, JSON.stringify(ids), opts.userId || null]);

  clearEntityCaches();
}

// Manual merge — accepts any canonical + duplicate ids, no candidate-key
// machinery. Used from the Artist Entities tab when the auto-detector
// doesn't cluster two rows (different normalized keys, e.g. "DJ Tiësto" vs
// "Tiësto") but the user knows they're the same artist. The decision is
// still written to artist_duplicate_reviews for auditability.
export async function mergeArtistsManually(opts: {
  canonicalArtistId: string;
  duplicateArtistIds: string[];
  userId?: string | null;
}) {
  const db = await initDB();
  const ids = Array.from(new Set([opts.canonicalArtistId, ...opts.duplicateArtistIds].filter(Boolean)));
  if (ids.length < 2) {
    throw new Error('At least two artists are required to merge');
  }

  const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(',');
  const res = await db.query(`
    SELECT a.*, COUNT(t.id)::int AS track_count
    FROM artists a
    LEFT JOIN tracks t ON t.artist_id = a.id
    WHERE a.id IN (${placeholders})
    GROUP BY a.id
  `, ids);

  if (res.rows.length !== ids.length) {
    throw new Error('One or more selected artists no longer exist');
  }

  const rows = res.rows.map((row: any) => ({
    ...row,
    normalized_key: row.normalized_key || normalizeArtistIdentityKey(row.name) || null,
    track_count: Number(row.track_count || 0),
  })) as ArtistCanonicalRow[];

  const canonical = rows.find(row => row.id === opts.canonicalArtistId);
  if (!canonical) throw new Error('Canonical artist not found');

  for (const duplicate of rows) {
    if (duplicate.id === canonical.id) continue;
    await mergeArtistRows(db, canonical, duplicate);
  }

  const sortedIds = [...ids].sort();
  const candidateKey = `artist-manual:${canonical.id}`;
  const signature = sortedIds.join(',');

  await db.query(`
    INSERT INTO artist_duplicate_reviews (candidate_key, signature, decision, canonical_artist_id, artist_ids, decided_by)
    VALUES ($1, $2, 'merged', $3, $4::jsonb, $5)
    ON CONFLICT (candidate_key, signature) DO UPDATE SET
      decision = EXCLUDED.decision,
      canonical_artist_id = EXCLUDED.canonical_artist_id,
      artist_ids = EXCLUDED.artist_ids,
      decided_by = EXCLUDED.decided_by,
      created_at = NOW()
  `, [candidateKey, signature, canonical.id, JSON.stringify(ids), opts.userId || null]);

  clearEntityCaches();
}

const TRACK_GENRE_ASSOCIATION_BACKFILL_SETTING = 'trackGenreAssociationBackfillV1';

async function backfillTrackGenreAssociations(db: Pool): Promise<void> {
  if (await getSystemSetting(TRACK_GENRE_ASSOCIATION_BACKFILL_SETTING) === true) return;

  const res = await db.query('SELECT id, genre, genres FROM tracks ORDER BY id');
  let updated = 0;
  for (const row of res.rows) {
    const parsed = parseStringArrayField(row.genres);
    const rawGenres = parsed.length > 0 ? parsed : splitGenreNames(row.genre);
    const names = rawGenres.length > 0 ? rawGenres : [UNKNOWN_GENRE];
    await replaceTrackGenreAssociations(db, row.id, names);
    updated++;
  }
  await setSystemSetting(TRACK_GENRE_ASSOCIATION_BACKFILL_SETTING, true);
  console.log(`[DB Migration] Backfilled canonical genre associations for ${updated} tracks`);
}

// Backfill entity IDs for tracks that don't have them yet. The legacy featured
// artist correction is intentionally one-time; new scans already normalize this.
export async function migrateEntityIds() {
  const db = await initDB();
  await canonicalizeArtistEntities(db);
  await migrateCompoundArtistCredits(db);
  await syncAlbumArtistNames(db);
  await alignArtistMbidsWithTracks();

  // Legacy album deduplication. Genre variants are now admin-reviewed and
  // therefore must remain as redirectable rows instead of being deleted here.
  try {
    const albumsRes = await db.query('SELECT * FROM albums ORDER BY created_at ASC');
    const seenAlbums = new Map<string, string>();
    for (const row of albumsRes.rows) {
      const lowerTitle = row.title.toLowerCase();
      const lowerArtist = (row.artist_name || UNKNOWN_ARTIST).toLowerCase();
      const key = `${lowerTitle}::::${lowerArtist}`;
      if (seenAlbums.has(key)) {
        const canonicalId = seenAlbums.get(key)!;
        await db.query('UPDATE tracks SET album_id = $1 WHERE album_id = $2', [canonicalId, row.id]);
        await db.query('DELETE FROM albums WHERE id = $1', [row.id]);
      } else {
        seenAlbums.set(key, row.id);
      }
    }

    // Clear caches after deduplication
    clearEntityCaches();
  } catch(e) {
    console.error('[DB Migration] Deduplication failed:', e);
  }

  await backfillTrackGenreAssociations(db);

  const featureArtistBackfillDone = await getSystemSetting(FEATURE_ARTIST_BACKFILL_SETTING) === true;
  const compoundCreditSplitDone = await getSystemSetting(COMPOUND_CREDIT_SPLIT_SETTING) === true;

  const legacyPredicates: string[] = [];
  if (!featureArtistBackfillDone) {
    legacyPredicates.push(
      `artist ~* '(\\mfeat\\.?\\M|\\mft\\.?\\M|\\mfeaturing\\M)'`,
      `album_artist ~* '(\\mfeat\\.?\\M|\\mft\\.?\\M|\\mfeaturing\\M)'`,
    );
  }
  if (!compoundCreditSplitDone) {
    legacyPredicates.push(
      `artist LIKE '%,%'`,
      `album_artist LIKE '%,%'`,
    );
  }
  const legacyFeatureCreditPredicate = legacyPredicates.length > 0
    ? ' OR ' + legacyPredicates.join(' OR ')
    : '';

  const res = await db.query(`
    SELECT id, artist, album_artist, artists, album, genre, genres, mb_artist_id, mb_album_artist_id,
           mb_release_group_id, release_type, is_compilation, year
    FROM tracks
    WHERE artist_id IS NULL
      OR album_id IS NULL
      OR genres IS NULL
      OR artists IS NULL
      ${legacyFeatureCreditPredicate}
  `);

  if (res.rows.length === 0) {
    if (!featureArtistBackfillDone) {
      await setSystemSetting(FEATURE_ARTIST_BACKFILL_SETTING, true);
    }
    if (!compoundCreditSplitDone) {
      await setSystemSetting(COMPOUND_CREDIT_SPLIT_SETTING, true);
    }
    return;
  }

  console.log(`[DB Migration] Backfilling entity IDs for ${res.rows.length} tracks...`);
  let count = 0;

  for (const row of res.rows) {
    const trackId = (row as any).id;
    const rawArtist = (row as any).artist;
    const rawAlbumArtist = (row as any).album_artist;
    const albumTitle = (row as any).album;
    const rawGenre = (row as any).genre;
    
    const individualGenres = splitGenreNames(rawGenre);
    const primaryGenreName = individualGenres.length > 0 ? individualGenres[0] : null;
    
    let rawArtistsArray: string[] = [];
    const rawArtistsField = (row as any).artists;
    if (rawArtistsField) {
      if (typeof rawArtistsField === 'string') {
        try { rawArtistsArray = JSON.parse(rawArtistsField); } catch {}
      } else if (Array.isArray(rawArtistsField)) {
        rawArtistsArray = rawArtistsField;
      }
    }
    // The stored artists list is the scanner's per-person list, so it isn't
    // split again ("Tyler, the Creator" stays one artist); without one, the
    // display credit is split. The track belongs to its first performer, as in
    // the scanner (resolveTrackArtists). Only the first MusicBrainz id is stored
    // per track, so it is attached only when one person is credited.
    const storedPeople = rawArtistsArray
      .filter((name): name is string => typeof name === 'string' && name.trim() !== '')
      .map((name, i, all) => ({ name: name.trim(), mbid: all.length === 1 && i === 0 ? ((row as any).mb_artist_id || null) : null }));
    const trackArtists = resolveTrackArtists({
      artistPeople: storedPeople,
      artist: rawArtist,
      mbArtistId: (row as any).mb_artist_id || null,
    });
    rawArtistsArray = trackArtists.people.map(person => person.name);
    const albumArtistName = getPrimaryArtistName(rawAlbumArtist, rawArtist, rawArtistsArray);
    const primaryArtist = trackArtists.primary || { name: albumArtistName || UNKNOWN_ARTIST, mbid: null };

    // 2. Fetch or create canonical entities, ensuring valid strings
    const artistId = await getOrCreateArtist(primaryArtist.name, primaryArtist.mbid);
    const albumId = await getOrCreateAlbum(albumTitle, albumArtistName, {
      mbReleaseGroupId: (row as any).mb_release_group_id || null,
      year: (row as any).year || null,
      releaseType: (row as any).release_type || null,
      isCompilation: (row as any).is_compilation || false,
    });
    // The tag's spelling row (genre_id itself comes from fusion).
    if (primaryGenreName) await getOrCreateGenre(primaryGenreName);

    // Create/update entities for all individual artists to ensure they exist for 'Also appears on'
    for (const person of trackArtists.people) {
      await getOrCreateArtist(person.name, person.mbid);
    }

    // Prepare JSON arrays
    const tracksGenresJson = JSON.stringify(individualGenres);
    const tracksArtistsJson = JSON.stringify(rawArtistsArray);

    await db.query(
      'UPDATE tracks SET artist_id = $1, album_id = $2, genres = $3, artists = $4 WHERE id = $5',
      [artistId, albumId, tracksGenresJson, tracksArtistsJson, trackId]
    );
    count++;
  }

  const purged = await purgeOrphanedEntities();
  console.log(`[DB Migration] Backfilled entity IDs for ${count} tracks`);
  if (purged.albums > 0 || purged.artists > 0 || purged.genres > 0) {
    console.log(`[DB Migration] Purged orphaned entities after backfill: ${purged.albums} albums, ${purged.artists} artists, ${purged.genres} genres`);
  }
  if (!featureArtistBackfillDone) {
    await setSystemSetting(FEATURE_ARTIST_BACKFILL_SETTING, true);
  }
  if (!compoundCreditSplitDone) {
    await setSystemSetting(COMPOUND_CREDIT_SPLIT_SETTING, true);
  }
}

const RELEASE_GROUP_BACKFILL_SETTING = 'releaseGroupBackfillV1';

// One-shot migration that populates the release-group columns on existing
// album rows. Idempotent: skips when the system setting is set, and any
// row that already has a release_group_id is left alone. Designed to run
// after migrateEntityIds(), since it depends on albums being upserted.
export async function migrateReleaseGroups() {
  const done = await getSystemSetting(RELEASE_GROUP_BACKFILL_SETTING) === true;
  if (done) {
    // Even when the backfill has run before, keep is_va_pseudo current
    // for libraries that have been mutated by scans since.
    await recomputeIsVaPseudo();
    return;
  }

  const db = await initDB();
  console.log('[DB Migration] Backfilling release groups, edition labels, and compilation flags...');

  // 1. Album-level is_compilation from tracks. Primary signal: any track
  //    whose release_type contains "compilation" (MusicBrainz RELEASETYPE
  //    secondary type). Fallback: any track with the legacy is_compilation
  //    flag (TCMP/cpil/COMPILATION=1). Final fallback below at step 4
  //    handles VA-named album_artist for legacies with neither tag.
  await db.query(`
    UPDATE albums al SET is_compilation = TRUE
    WHERE al.is_compilation = FALSE
      AND EXISTS (
        SELECT 1 FROM tracks t
        WHERE t.album_id = al.id
          AND (LOWER(COALESCE(t.release_type, '')) LIKE '%compilation%'
               OR t.is_compilation = TRUE)
      )
  `);

  // 2. Copy mb_release_group_id from any track in the album that has one.
  await db.query(`
    UPDATE albums al SET mb_release_group_id = sub.rgid
    FROM (
      SELECT DISTINCT ON (album_id) album_id, mb_release_group_id AS rgid
      FROM tracks
      WHERE mb_release_group_id IS NOT NULL AND album_id IS NOT NULL
      ORDER BY album_id, mb_release_group_id
    ) sub
    WHERE al.id = sub.album_id AND al.mb_release_group_id IS NULL
  `);

  // 3. Copy release_year (min track year) for any album lacking one.
  await db.query(`
    UPDATE albums al SET release_year = sub.y
    FROM (
      SELECT album_id, MIN(year) AS y
      FROM tracks
      WHERE year IS NOT NULL AND year > 0 AND album_id IS NOT NULL
      GROUP BY album_id
    ) sub
    WHERE al.id = sub.album_id AND al.release_year IS NULL
  `);

  // 4. Last-resort compilation: album_artist literally is "Various Artists"
  //    or its short forms. Only used for albums where neither RELEASETYPE
  //    nor TCMP triggered. This is the legacy name-match precedence, kept
  //    here (not in user-facing query filters) for poorly-tagged libraries.
  await db.query(`
    UPDATE albums al SET is_compilation = TRUE
    WHERE al.is_compilation = FALSE
      AND LOWER(COALESCE(al.artist_name, '')) IN ('various artists', 'various', 'va', 'compilation', 'compilations')
  `);

  // 5. JS-side: extract edition labels and normalized titles for any
  //    album that doesn't have them yet. Albums table is typically small
  //    (single-digit thousands at most) so a JS loop is fine.
  const { extractEditionSuffix } = await import('../utils/editionSuffix');
  const albumsForEdition = await db.query(
    `SELECT id, title FROM albums WHERE normalized_title IS NULL`
  );
  for (const row of albumsForEdition.rows) {
    const { normalizedTitle, editionLabel } = extractEditionSuffix(row.title || '');
    await db.query(
      `UPDATE albums SET normalized_title = $2, edition_label = $3 WHERE id = $1`,
      [row.id, normalizedTitle || row.title || '', editionLabel]
    );
  }

  // 6. Assign release_group_id by MBID for any album that lacks one.
  //    Postgres has no MAX(uuid), so we cast through text to pick a
  //    deterministic representative when albums already share an MBID.
  await db.query(`
    UPDATE albums dst SET release_group_id = src.rgid
    FROM (
      SELECT mb_release_group_id,
             COALESCE(MIN(release_group_id::text)::uuid, gen_random_uuid()) AS rgid
      FROM albums
      WHERE mb_release_group_id IS NOT NULL
      GROUP BY mb_release_group_id
    ) src
    WHERE dst.mb_release_group_id = src.mb_release_group_id
      AND dst.release_group_id IS NULL
  `);

  // 7. Assign release_group_id by (normalized_title, artist_name) heuristic
  //    for remaining albums. Albums sharing the same normalized title and
  //    artist get the same UUID.
  await db.query(`
    UPDATE albums dst SET release_group_id = src.rgid
    FROM (
      SELECT LOWER(normalized_title) AS nt, LOWER(artist_name) AS an,
             COALESCE(MIN(release_group_id::text)::uuid, gen_random_uuid()) AS rgid
      FROM albums
      WHERE manual_group_override = FALSE
      GROUP BY LOWER(normalized_title), LOWER(artist_name)
    ) src
    WHERE LOWER(dst.normalized_title) = src.nt
      AND LOWER(COALESCE(dst.artist_name, '')) = src.an
      AND dst.release_group_id IS NULL
      AND dst.manual_group_override = FALSE
  `);

  // 8. Mint a fresh release_group_id for any remaining orphans.
  await db.query(`
    UPDATE albums SET release_group_id = gen_random_uuid()
    WHERE release_group_id IS NULL
  `);

  // 9. Refresh derived artist flag.
  await recomputeIsVaPseudo();

  await setSystemSetting(RELEASE_GROUP_BACKFILL_SETTING, true);
  console.log('[DB Migration] Release-group backfill complete.');
}

// ==========================================
// PLAYLISTS API
// ==========================================

export async function createPlaylist(
  id: string,
  title: string,
  description: string | null = null,
  isLlmGenerated: boolean = false,
  userId: string | null = null,
  isSystem: boolean = false,
  generationSource?: 'manual' | 'hub' | 'custom' | 'system' | 'on-repeat' | 'repeat-rewind' | 'daylist' | 'artist-radio' | 'seasonal-rewind' | 'year-rewind' | 'wrapped'
) {
  const db = await initDB();
  const source = generationSource ?? (isSystem ? 'system' : isLlmGenerated ? 'hub' : 'manual');
  await db.query(`
    INSERT INTO playlists (id, title, description, created_at, is_llm_generated, user_id, is_system, generation_source)
    VALUES ($1, $2, $3, NOW(), $4, $5, $6, $7)
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      description = EXCLUDED.description,
      is_system = EXCLUDED.is_system,
      generation_source = EXCLUDED.generation_source
  `, [id, title, description, isLlmGenerated, userId, isSystem, source]);
}

// Upper bound on tracks written in a single playlist insert. Bounds the size
// of the generated bulk-INSERT (and the loop that builds it) so a caller-
// supplied list can't drive unbounded query construction.
const MAX_PLAYLIST_TRACKS = 10000;

export class PlaylistTracksUnavailableError extends Error {
  constructor(public readonly missingIds: string[]) {
    super('One or more playlist tracks no longer exist');
  }
}

type PlaylistTransactionClient = {
  query: (sql: string, values?: any[]) => Promise<{ rows: any[] }>;
};

export async function replacePlaylistTracksInTransaction(
  client: PlaylistTransactionClient,
  playlistId: string,
  uniqueTrackIds: string[],
) {
  // Serialize replacements for one playlist and ensure a concurrent delete
  // cannot interleave between validation and the final insert.
  await client.query('SELECT id FROM playlists WHERE id = $1 FOR UPDATE', [playlistId]);
  if (uniqueTrackIds.length > 0) {
    const tracksRes = await client.query('SELECT id FROM tracks WHERE id = ANY($1::text[])', [uniqueTrackIds]);
    const existingIds = new Set(tracksRes.rows.map((row: any) => String(row.id)));
    const missingIds = uniqueTrackIds.filter((id) => !existingIds.has(id));
    if (missingIds.length > 0) throw new PlaylistTracksUnavailableError(missingIds);
  }

  const existingRes = await client.query(
    `SELECT track_id, added_at FROM playlist_tracks WHERE playlist_id = $1`,
    [playlistId]
  );
  const existingAddedAt = new Map<string, string>(
    existingRes.rows.map((row: any) => [
      row.track_id,
      row.added_at instanceof Date ? row.added_at.toISOString() : new Date(row.added_at).toISOString(),
    ])
  );

  await client.query(`DELETE FROM playlist_tracks WHERE playlist_id = $1`, [playlistId]);

  if (uniqueTrackIds.length > 0) {
    const values: any[] = [];
    const placeholders: string[] = [];
    let paramCount = 1;

    for (let i = 0; i < uniqueTrackIds.length; i++) {
      placeholders.push(`($${paramCount++}, $${paramCount++}, $${paramCount++}, COALESCE($${paramCount++}::timestamptz, NOW()))`);
      values.push(playlistId, uniqueTrackIds[i], i, existingAddedAt.get(uniqueTrackIds[i]) || null);
    }

    await client.query(`
      INSERT INTO playlist_tracks (playlist_id, track_id, sort_order, added_at)
      VALUES ${placeholders.join(', ')}
      ON CONFLICT (playlist_id, track_id)
      DO UPDATE SET
        sort_order = EXCLUDED.sort_order,
        added_at = COALESCE(playlist_tracks.added_at, EXCLUDED.added_at)
    `, values);
  }
}

export async function addTracksToPlaylist(playlistId: string, trackIds: string[]) {
  const db = await initDB();
  let uniqueTrackIds = Array.from(new Set(trackIds.filter(Boolean)));
  if (uniqueTrackIds.length > MAX_PLAYLIST_TRACKS) {
    console.warn(`[Playlist] Track list for ${playlistId} exceeds cap (${uniqueTrackIds.length} > ${MAX_PLAYLIST_TRACKS}); truncating.`);
    uniqueTrackIds = uniqueTrackIds.slice(0, MAX_PLAYLIST_TRACKS);
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await replacePlaylistTracksInTransaction(client, playlistId, uniqueTrackIds);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteOldLlmPlaylists(maxAgeMs: number, userId: string | null = null) {
  const db = await initDB();
  const threshold = Date.now() - maxAgeMs;
  let query: string;
  let params: any[];

  if (userId) {
    // User-scoped cleanup
    await db.query(`
      DELETE FROM playlist_tracks
      WHERE playlist_id IN (
        SELECT id FROM playlists
        WHERE is_llm_generated = TRUE
          AND COALESCE(generation_source, 'hub') = 'hub'
          AND pinned = FALSE
          AND created_at < to_timestamp($1 / 1000.0)
          AND user_id = $2
      )
    `, [threshold, userId]);

    const res = await db.query(`
      DELETE FROM playlists
      WHERE is_llm_generated = TRUE
        AND COALESCE(generation_source, 'hub') = 'hub'
        AND pinned = FALSE
        AND created_at < to_timestamp($1 / 1000.0)
        AND user_id = $2
    `, [threshold, userId]);
    return res.rowCount;
  } else {
    // Global cleanup (backward compat)
    await db.query(`
      DELETE FROM playlist_tracks
      WHERE playlist_id IN (
        SELECT id FROM playlists
        WHERE is_llm_generated = TRUE
          AND COALESCE(generation_source, 'hub') = 'hub'
          AND pinned = FALSE
          AND created_at < to_timestamp($1 / 1000.0)
      )
    `, [threshold]);

    const res = await db.query(`
      DELETE FROM playlists
      WHERE is_llm_generated = TRUE
        AND COALESCE(generation_source, 'hub') = 'hub'
        AND pinned = FALSE
        AND created_at < to_timestamp($1 / 1000.0)
    `, [threshold]);
    return res.rowCount;
  }
}

export async function getPlaylists(userId: string | null = null) {
  const db = await initDB();
  let res;
  if (userId) {
    res = await db.query('SELECT * FROM playlists WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
  } else {
    res = await db.query('SELECT * FROM playlists ORDER BY created_at DESC');
  }
  return res.rows.map(mapPlaylistRow);
}

function mapPlaylistRow(row: any) {
  return {
    ...row,
    isLlmGenerated: row.is_llm_generated,
    isSystem: row.is_system,
    pinned: row.pinned,
    userId: row.user_id ?? null,
    // owner_username is only present when the query JOINs the users table.
    ownerUsername: row.owner_username ?? null,
    isPrivate: !!row.is_private,
    generationSource: row.generation_source || (row.is_system ? 'system' : row.is_llm_generated ? 'hub' : 'manual'),
    createdAt: new Date(row.created_at).getTime(),
  };
}

// Single-playlist lookup scoped to a user. Returns null when not found or not
// owned by the user (system playlists are stored with user_id set so they
// follow the same scoping rule).
export async function getPlaylistByIdForUser(playlistId: string, userId: string) {
  const db = await initDB();
  const res = await db.query(
    'SELECT * FROM playlists WHERE id = $1 AND user_id = $2',
    [playlistId, userId]
  );
  if (res.rows.length === 0) return null;
  return mapPlaylistRow(res.rows[0]);
}

// Single-playlist lookup readable by any authenticated user: the owner always,
// plus discoverable (manual, non-private) playlists for everyone else. Returns
// the mapped playlist with an `isOwner` flag and the owner's username, or null
// when the caller may not read it (→ 404 at the route).
export async function getPlaylistByIdReadable(playlistId: string, userId: string) {
  const db = await initDB();
  const res = await db.query(
    `SELECT p.*, u.username AS owner_username
       FROM playlists p
       LEFT JOIN users u ON u.id = p.user_id
      WHERE p.id = $1
        AND (
          p.user_id = $2
          OR (p.is_system = FALSE AND p.is_llm_generated = FALSE AND p.is_private = FALSE)
        )`,
    [playlistId, userId]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return { ...mapPlaylistRow(row), isOwner: row.user_id === userId };
}

// Bulk-load all playlists for a user with their tracks attached, using two
// queries instead of N+1. Tracks are grouped by playlist_id in JS, preserving
// the per-playlist sort_order.
export async function getPlaylistsForUserWithTracks(userId: string) {
  const db = await initDB();
  const [playlistsRes, tracksRes] = await Promise.all([
    db.query(
      `SELECT p.*, u.username AS owner_username
         FROM playlists p
         LEFT JOIN users u ON u.id = p.user_id
        WHERE p.user_id = $1
        ORDER BY p.created_at DESC`,
      [userId]
    ),
    db.query(
      `
        SELECT
          pt.playlist_id,
          t.*,
          pt.added_at AS playlist_added_at,
          (ult.track_id IS NOT NULL) AS is_loved
        FROM playlist_tracks pt
        JOIN tracks t ON t.id = pt.track_id
        JOIN playlists p ON p.id = pt.playlist_id
        LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $1
        WHERE p.user_id = $1
        ORDER BY pt.playlist_id, pt.sort_order ASC
      `,
      [userId]
    ),
  ]);

  const tracksByPlaylist = new Map<string, any[]>();
  for (const row of tracksRes.rows) {
    const playlistId = row.playlist_id;
    const arr = tracksByPlaylist.get(playlistId) || [];
    arr.push(mapTrackRow(row));
    tracksByPlaylist.set(playlistId, arr);
  }

  return playlistsRes.rows.map((row: any) => ({
    ...mapPlaylistRow(row),
    tracks: tracksByPlaylist.get(row.id) || [],
  }));
}

// Manual playlists owned by *other* users that are discoverable (not system,
// not AI-generated, not marked private). Mirrors getPlaylistsForUserWithTracks
// — two queries, tracks grouped in JS — and joins the owner's username so the
// client can tag each one "Playlist by <owner>". Loved-state is scoped to the
// viewing user so hearts render correctly on tracks they've loved.
export async function getDiscoverablePlaylistsWithTracks(currentUserId: string) {
  const db = await initDB();
  const discoverFilter = `p.user_id <> $1 AND p.is_system = FALSE AND p.is_llm_generated = FALSE AND p.is_private = FALSE`;
  const [playlistsRes, tracksRes] = await Promise.all([
    db.query(
      `SELECT p.*, u.username AS owner_username
         FROM playlists p
         JOIN users u ON u.id = p.user_id
        WHERE ${discoverFilter}
        ORDER BY p.created_at DESC`,
      [currentUserId]
    ),
    db.query(
      `
        SELECT
          pt.playlist_id,
          t.*,
          pt.added_at AS playlist_added_at,
          (ult.track_id IS NOT NULL) AS is_loved
        FROM playlist_tracks pt
        JOIN tracks t ON t.id = pt.track_id
        JOIN playlists p ON p.id = pt.playlist_id
        LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $1
        WHERE ${discoverFilter}
        ORDER BY pt.playlist_id, pt.sort_order ASC
      `,
      [currentUserId]
    ),
  ]);

  const tracksByPlaylist = new Map<string, any[]>();
  for (const row of tracksRes.rows) {
    const playlistId = row.playlist_id;
    const arr = tracksByPlaylist.get(playlistId) || [];
    arr.push(mapTrackRow(row));
    tracksByPlaylist.set(playlistId, arr);
  }

  return playlistsRes.rows.map((row: any) => ({
    ...mapPlaylistRow(row),
    isOwner: false,
    tracks: tracksByPlaylist.get(row.id) || [],
  }));
}

// Bounded candidate pool for playlist "suggested tracks" — tracks that share
// the playlist's artists, genres, or album-artists (excluding tracks already in
// the playlist). The client then runs the existing overlap scoring over this
// pool instead of the whole in-memory library, so it scales without it.
export async function getPlaylistSuggestionPool(playlistId: string, userId: string | null = null) {
  const db = await initDB();
  const sql = `
    WITH pl AS (SELECT track_id FROM playlist_tracks WHERE playlist_id = $1),
    seeds AS (
      SELECT DISTINCT t.artist_id, t.genre_id, lower(btrim(t.album_artist)) AS aa
      FROM tracks t JOIN pl ON pl.track_id = t.id
    )
    SELECT t.*, ${userId ? '(ult.track_id IS NOT NULL)' : 'FALSE'} AS is_loved
    FROM tracks t
    ${userId ? 'LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $2' : ''}
    WHERE t.id NOT IN (SELECT track_id FROM pl)
      AND (
        t.artist_id IN (SELECT artist_id FROM seeds WHERE artist_id IS NOT NULL)
        OR t.genre_id IN (SELECT genre_id FROM seeds WHERE genre_id IS NOT NULL)
        OR lower(btrim(t.album_artist)) IN (SELECT aa FROM seeds WHERE aa <> '')
      )
    -- Keep the strongest matches within the cap: shared-artist first, then
    -- shared album-artist, then genre-only (which can be very broad).
    ORDER BY (
      CASE
        WHEN t.artist_id IN (SELECT artist_id FROM seeds WHERE artist_id IS NOT NULL) THEN 0
        WHEN lower(btrim(t.album_artist)) IN (SELECT aa FROM seeds WHERE aa <> '') THEN 1
        ELSE 2
      END
    )
    LIMIT 500`;
  const res = userId ? await db.query(sql, [playlistId, userId]) : await db.query(sql, [playlistId]);
  return res.rows.map(mapTrackRow);
}

export async function getPlaylistTracks(playlistId: string, userId: string | null = null) {
  const db = await initDB();
  const res = userId
    ? await db.query(`
        SELECT t.*, pt.added_at AS playlist_added_at, (ult.track_id IS NOT NULL) AS is_loved
        FROM tracks t
        JOIN playlist_tracks pt ON t.id = pt.track_id
        LEFT JOIN user_loved_tracks ult ON ult.track_id = t.id AND ult.user_id = $2
        WHERE pt.playlist_id = $1
        ORDER BY pt.sort_order ASC
      `, [playlistId, userId])
    : await db.query(`
        SELECT t.*, pt.added_at AS playlist_added_at, FALSE AS is_loved FROM tracks t
        JOIN playlist_tracks pt ON t.id = pt.track_id
        WHERE pt.playlist_id = $1
        ORDER BY pt.sort_order ASC
      `, [playlistId]);
  return res.rows.map(mapTrackRow);
}

export async function deletePlaylist(playlistId: string, userId: string | null = null) {
  const db = await initDB();
  if (userId) {
    // Only delete if user owns the playlist
    await db.query('DELETE FROM playlist_tracks WHERE playlist_id = $1', [playlistId]);
    await db.query('DELETE FROM playlists WHERE id = $1 AND user_id = $2', [playlistId, userId]);
  } else {
    // Admin/global delete
    await db.query('DELETE FROM playlist_tracks WHERE playlist_id = $1', [playlistId]);
    await db.query('DELETE FROM playlists WHERE id = $1', [playlistId]);
  }
}

// Enable/disable a public share link for a playlist the user owns. The token is
// minted once and preserved across re-enables so an already-shared link keeps
// working. `candidateToken` is used only when no token exists yet. Returns the
// resulting { shareToken, isPublic }, or null if the user doesn't own it.
export async function setPlaylistShare(
  playlistId: string,
  userId: string,
  enable: boolean,
  candidateToken: string,
): Promise<{ shareToken: string | null; isPublic: boolean } | null> {
  const db = await initDB();
  const res = await db.query(
    `UPDATE playlists
       SET is_public = $3,
           share_token = CASE WHEN $3 THEN COALESCE(share_token, $4) ELSE share_token END
     WHERE id = $1 AND user_id = $2
     RETURNING share_token, is_public`,
    [playlistId, userId, enable, candidateToken],
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0] as any;
  return { shareToken: row.share_token ?? null, isPublic: !!row.is_public };
}

// Public, read-only snapshot for a share token. Returns ONLY display fields —
// never the base64 path/id (which encode the filesystem location) or anything
// that enables streaming. Null when the token is unknown or sharing is disabled.
export async function getPublicPlaylistByShareToken(token: string): Promise<
  | { name: string; description: string | null; trackCount: number; tracks: Array<{ title: string; artist: string; album: string; duration: number }> }
  | null
> {
  const db = await initDB();
  const plRes = await db.query(
    `SELECT id, title, description FROM playlists WHERE share_token = $1 AND is_public = TRUE`,
    [token],
  );
  if (plRes.rows.length === 0) return null;
  const pl = plRes.rows[0] as any;
  const trackRes = await db.query(
    `SELECT t.title, t.artist, t.album, t.duration
       FROM tracks t
       JOIN playlist_tracks pt ON t.id = pt.track_id
      WHERE pt.playlist_id = $1
      ORDER BY pt.sort_order ASC`,
    [pl.id],
  );
  const tracks = trackRes.rows.map((r: any) => ({
    title: r.title || 'Unknown Title',
    artist: r.artist || 'Unknown Artist',
    album: r.album || '',
    duration: typeof r.duration === 'number' ? r.duration : 0,
  }));
  return { name: pl.title, description: pl.description ?? null, trackCount: tracks.length, tracks };
}

export async function getPlaylistMeta(playlistId: string): Promise<{ userId: string | null; isSystem: boolean; isLlmGenerated: boolean; generationSource: string | null } | null> {
  const db = await initDB();
  const res = await db.query('SELECT user_id, is_system, is_llm_generated, generation_source FROM playlists WHERE id = $1', [playlistId]);
  if (res.rows.length === 0) return null;
  const row = res.rows[0] as any;
  return {
    userId: row.user_id || null,
    isSystem: !!row.is_system,
    isLlmGenerated: !!row.is_llm_generated,
    // Tells a prompt-made custom mix from a Hub collection; see shared/playlistPermissions.ts.
    generationSource: row.generation_source || null,
  };
}

export async function deleteSystemPlaylistsForUser(userId: string) {
  const db = await initDB();
  await db.query(`
    DELETE FROM playlist_tracks
    WHERE playlist_id IN (
      SELECT id FROM playlists
      WHERE is_system = TRUE
        AND user_id = $1
        AND COALESCE(generation_source, 'system') = 'system'
    )
  `, [userId]);
  const res = await db.query(
    `
      DELETE FROM playlists
      WHERE is_system = TRUE
        AND user_id = $1
        AND COALESCE(generation_source, 'system') = 'system'
    `,
    [userId]
  );
  return res.rowCount || 0;
}

export async function cleanupOrphanedPlaylists() {
  const db = await initDB();
  const res = await db.query(`
    DELETE FROM playlists
    WHERE user_id IS NULL OR user_id NOT IN (SELECT id FROM users)
  `);
  return res.rowCount || 0;
}

export async function togglePlaylistPin(playlistId: string, userId: string, pinned: boolean) {
  const db = await initDB();
  const res = await db.query(
    'UPDATE playlists SET pinned = $1 WHERE id = $2 AND user_id = $3 RETURNING *',
    [!!pinned, playlistId, userId]
  );
  return res.rows.length > 0;
}

// Owner-scoped toggle for whether a playlist is hidden from cross-user
// discovery. Returns false when the playlist doesn't exist or isn't owned.
export async function togglePlaylistPrivacy(playlistId: string, userId: string, isPrivate: boolean) {
  const db = await initDB();
  const res = await db.query(
    'UPDATE playlists SET is_private = $1 WHERE id = $2 AND user_id = $3 RETURNING id',
    [!!isPrivate, playlistId, userId]
  );
  return res.rows.length > 0;
}

// Update an owned playlist's name and/or description. Owner-scoped unless the
// caller is an admin. Returns the updated row, or null if nothing matched.
export async function updatePlaylistMeta(
  playlistId: string,
  userId: string,
  updates: { title?: string; description?: string | null },
  isAdmin: boolean = false
): Promise<{ id: string; title: string; description: string | null } | null> {
  const db = await initDB();
  const sets: string[] = [];
  const params: any[] = [];
  let i = 1;
  if (updates.title !== undefined) {
    sets.push(`title = $${i++}`);
    params.push(updates.title);
  }
  if (updates.description !== undefined) {
    sets.push(`description = $${i++}`);
    params.push(updates.description);
  }
  if (sets.length === 0) return null;

  params.push(playlistId);
  let where = `id = $${i++}`;
  if (!isAdmin) {
    where += ` AND user_id = $${i++}`;
    params.push(userId);
  }

  const res = await db.query(
    `UPDATE playlists SET ${sets.join(', ')} WHERE ${where} RETURNING id, title, description`,
    params
  );
  return res.rows[0] || null;
}

// ==========================================
// SYSTEM SETTINGS
// ==========================================

// system_settings is read on extremely hot paths (87+ call sites: providers,
// analysis, OAuth, scrobbling) but changes rarely and only ever through
// setSystemSetting in this process. An in-memory cache turns those reads into
// map lookups — eliminating the per-call pool round-trips that were queueing
// behind heavy work and surfacing as "slow query" warnings on this PK lookup.
// Write-through on set keeps it exact; the short TTL bounds staleness from any
// out-of-band DB write (migrations, manual edits).
const systemSettingCache = new Map<string, { value: any; expires: number }>();
const SYSTEM_SETTING_TTL_MS = 30_000;

// Keys written out-of-band and polled for live progress — caching them would
// serve stale values to progress UIs.
const UNCACHED_SYSTEM_SETTINGS = new Set<string>([]);

export async function getSystemSetting(key: string) {
  const cacheable = !UNCACHED_SYSTEM_SETTINGS.has(key);
  const now = Date.now();
  if (cacheable) {
    const cached = systemSettingCache.get(key);
    if (cached && cached.expires > now) return cached.value;
  }

  const db = await initDB();
  const res = await db.query('SELECT value FROM system_settings WHERE key = $1', [key]);
  let value: any = null;
  if (res.rows.length > 0 && (res.rows[0] as any).value) {
    try { value = JSON.parse((res.rows[0] as any).value as string); } catch { value = null; }
  }
  if (cacheable) systemSettingCache.set(key, { value, expires: now + SYSTEM_SETTING_TTL_MS });
  return value;
}
export async function setSystemSetting(key: string, value: any) {
  const db = await initDB();
  // JSON.stringify(undefined) returns undefined (not a string), which pg then
  // passes as a bare undefined bind parameter — the driver either warns or
  // throws depending on version. Normalize to JSON null so the column stores a
  // well-formed value.
  const serialized = JSON.stringify(value);
  const valStr = serialized === undefined ? 'null' : serialized;
  await db.query(`
    INSERT INTO system_settings (key, value)
    VALUES ($1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
  `, [key, valStr]);
  // Write-through: keep the read cache consistent (valStr is what a subsequent
  // read would JSON.parse, so 'null' → null matches the undefined case).
  systemSettingCache.set(key, { value: value === undefined ? null : value, expires: Date.now() + SYSTEM_SETTING_TTL_MS });
}

// ==========================================
// USER MANAGEMENT
// ==========================================

export async function createUser(username: string, passwordHash: string, role: string = 'user', opts: { isOwner?: boolean } = {}) {
  const db = await initDB();
  // Ownership is claimed only while the server has no owner yet.
  const res = await db.query(`
    INSERT INTO users (username, password_hash, role, is_owner)
    VALUES ($1, $2, $3, $4::boolean AND NOT EXISTS (SELECT 1 FROM users WHERE is_owner))
    RETURNING *
  `, [username, passwordHash, role, opts.isOwner === true]);
  return res.rows[0] as any;
}

export async function getUserById(id: string) {
  const db = await initDB();
  const res = await db.query('SELECT * FROM users WHERE id = $1', [id]);
  return res.rows[0] || null;
}

/**
 * Usernames match case-insensitively: "andreas" finds the account "Andreas".
 * Accounts keep the casing they were created with. Until two accounts that
 * differ only by case are resolved (see initDB), the exact spelling wins.
 */
export async function getUserByUsername(username: string) {
  const db = await initDB();
  const res = await db.query(
    'SELECT * FROM users WHERE lower(username) = lower($1) ORDER BY (username = $1) DESC, created_at LIMIT 1',
    [username],
  );
  return res.rows[0] || null;
}

export async function listUsers() {
  const db = await initDB();
  const res = await db.query('SELECT id, username, role, is_owner, must_change_password, created_at, last_login_at FROM users ORDER BY created_at ASC');
  return res.rows;
}

export interface UserTokenCutoffs {
  sessionsValidAfter: Date | null;
  playbackTokensValidAfter: Date | null;
}

/** When an account's tokens start counting again; null when there is no such account. */
export async function getUserTokenCutoffs(id: string): Promise<UserTokenCutoffs | null> {
  const db = await initDB();
  const res = await db.query(
    'SELECT sessions_valid_after, playback_tokens_valid_after FROM users WHERE id = $1',
    [id],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    sessionsValidAfter: row.sessions_valid_after ? new Date(row.sessions_valid_after) : null,
    playbackTokensValidAfter: row.playback_tokens_valid_after ? new Date(row.playback_tokens_valid_after) : null,
  };
}

/**
 * Give an account a new password and sign it out everywhere, in one
 * transaction: sign-in tokens issued before `signOutAt` stop working (and, with
 * `includePlayback`, the media / Cast receiver / output credentials too), its
 * paired apps' keys are revoked, and pairings it approved but no app has
 * collected yet are cancelled. `mustChange` makes the next sign-in choose a new
 * password. `signOutAt` comes from the Node clock, the one that stamps tokens.
 * Returns false when there is no such account.
 */
export async function setUserPassword(
  id: string,
  passwordHash: string,
  opts: { mustChange: boolean; signOutAt: Date; includePlayback: boolean },
): Promise<boolean> {
  const db = await initDB();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE users
          SET password_hash = $2,
              must_change_password = $3,
              sessions_valid_after = $4,
              playback_tokens_valid_after = CASE WHEN $5::boolean THEN $4 ELSE playback_tokens_valid_after END
        WHERE id = $1`,
      [id, passwordHash, opts.mustChange, opts.signOutAt, opts.includePlayback],
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `WITH revoked AS (
         UPDATE aurora_app_keys SET revoked_at = NOW()
          WHERE user_id = $1 AND revoked_at IS NULL
          RETURNING client_id
       )
       UPDATE aurora_clients c SET revoked_at = NOW()
         FROM revoked r
        WHERE c.id = r.client_id AND c.revoked_at IS NULL`,
      [id],
    );
    await client.query(
      `UPDATE aurora_pairing_requests SET status = 'cancelled'
        WHERE approved_by = $1 AND status = 'approved'`,
      [id],
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateUser(id: string, fields: { username?: string; passwordHash?: string; role?: string }) {
  const db = await initDB();
  const sets: string[] = [];
  const vals: any[] = [];
  let idx = 1;

  if (fields.username) { sets.push(`username = $${idx++}`); vals.push(fields.username); }
  if (fields.passwordHash) { sets.push(`password_hash = $${idx++}`); vals.push(fields.passwordHash); }
  if (fields.role) { sets.push(`role = $${idx++}`); vals.push(fields.role); }

  if (sets.length === 0) return;
  vals.push(id);
  await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${idx}`, vals);
}

export async function updateLastLogin(id: string) {
  const db = await initDB();
  await db.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [id]);
}

export async function deleteUser(id: string) {
  const db = await initDB();
  await db.query('DELETE FROM users WHERE id = $1', [id]);
}

/** Whether an account is protected from deletion and demotion right now. */
export async function getAccountProtection(id: string): Promise<AccountProtection | null> {
  const db = await initDB();
  const res = await db.query(`
    SELECT role, is_owner, (SELECT COUNT(*)::int FROM users WHERE role = 'admin') AS admin_count
    FROM users WHERE id = $1
  `, [id]);
  const row = res.rows[0];
  return row ? accountProtection({ role: row.role, isOwner: row.is_owner === true }, row.admin_count) : null;
}

export type ProtectedAccountChange = 'done' | 'not-found' | AccountProtection;

/**
 * Delete an account, or demote it to a listener, unless it is the owner or
 * the last admin. Runs under a lock on the admin rows so two admins removing
 * each other at the same moment can't both succeed and leave none.
 */
export async function changeProtectedAccount(id: string, change: 'delete' | 'demote'): Promise<ProtectedAccountChange> {
  const db = await initDB();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM users WHERE role = 'admin' FOR UPDATE`);
    const res = await client.query(`
      SELECT role, is_owner, (SELECT COUNT(*)::int FROM users WHERE role = 'admin') AS admin_count
      FROM users WHERE id = $1 FOR UPDATE
    `, [id]);
    const row = res.rows[0];
    if (!row) { await client.query('ROLLBACK'); return 'not-found'; }
    const blocked = accountProtection({ role: row.role, isOwner: row.is_owner === true }, row.admin_count);
    if (blocked) { await client.query('ROLLBACK'); return blocked; }
    if (change === 'delete') await client.query('DELETE FROM users WHERE id = $1', [id]);
    else await client.query(`UPDATE users SET role = 'user' WHERE id = $1`, [id]);
    await client.query('COMMIT');
    return 'done';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function hasUsers(): Promise<boolean> {
  try {
    const db = await initDB();
    const res = await db.query('SELECT COUNT(*) as count FROM users');
    return parseInt((res.rows[0] as any).count, 10) > 0;
  } catch (error: any) {
    // If database is not reachable, we can't determine setup status
    if (error.code === 'ECONNREFUSED') {
      console.warn('[DB] Cannot determine setup status - connection refused.');
      throw error;
    }
    throw error;
  }
}

// ==========================================
// INVITE MANAGEMENT
// ==========================================

// Stored tokens are always canonical lowercase hex (the column default is
// encode(gen_random_bytes(32), 'hex') and nothing else writes one), so
// normalizing the *input* is enough to tolerate a link that picked up padding
// or a capital on its way through a chat app. Every invite query normalizes the
// same way: a lookup that matched but a write that didn't left invites
// unconsumable and unrevokable, because `UPDATE ... WHERE token = $1` silently
// affects zero rows.
function normalizeInviteToken(token: string): string {
  return String(token ?? '').trim().toLowerCase();
}

// expires_at / created_at are TIMESTAMPTZ, but every caller — isInviteValid,
// the validate endpoint, the admin UI's Invite type — treats them as epoch ms.
// Convert at the boundary so that assumption actually holds; pg hands back Date
// objects, which JSON-serialize to ISO strings and compare as NaN against
// Date.now().
function mapInviteRow(row: any) {
  if (!row) return null;
  return {
    ...row,
    expires_at: row.expires_at == null ? null : new Date(row.expires_at).getTime(),
    created_at: row.created_at == null ? null : new Date(row.created_at).getTime(),
  };
}

export async function createInvite(createdBy: string | null, role: string = 'user', maxUses: number = 1, expiresAt: number | null = null) {
  const db = await initDB();
  // The column is TIMESTAMPTZ; handing Postgres a raw epoch-ms number fails
  // with `date/time field value out of range`.
  const expiresAtValue = expiresAt == null || !Number.isFinite(expiresAt) ? null : new Date(expiresAt);
  const res = await db.query(`
    INSERT INTO invites (created_by, role, max_uses, expires_at)
    VALUES ($1, $2, $3, $4)
    RETURNING *
  `, [createdBy, role, maxUses, expiresAtValue]);
  return mapInviteRow(res.rows[0]) as any;
}

export async function getInvite(token: string) {
  const db = await initDB();
  const res = await db.query('SELECT * FROM invites WHERE token = $1', [normalizeInviteToken(token)]);
  return mapInviteRow(res.rows[0]);
}

export async function listInvites() {
  const db = await initDB();
  const res = await db.query('SELECT * FROM invites ORDER BY created_at DESC');
  return res.rows.map(mapInviteRow);
}

export async function deleteInvite(token: string) {
  const db = await initDB();
  await db.query('DELETE FROM invites WHERE token = $1', [normalizeInviteToken(token)]);
}

export async function incrementInviteUses(token: string) {
  const db = await initDB();
  const res = await db.query('UPDATE invites SET uses = uses + 1 WHERE token = $1', [normalizeInviteToken(token)]);
  if (res.rowCount === 0) {
    // A consumed invite that stayed at uses = 0 is a reusable invite. Never
    // silent.
    console.error(`[Invite] Failed to record a use: no invite row matched token "${normalizeInviteToken(token)}".`);
  }
  return res.rowCount ?? 0;
}

export async function isInviteValid(token: string): Promise<boolean> {
  if (!token) return false;
  const invite = await getInvite(token);
  if (!invite) {
    console.warn(`[Invite] Validation failed: Token "${token}" not found in database.`);
    return false;
  }
  
  // mapInviteRow already normalized expires_at to epoch ms.
  if (invite.expires_at) {
    const expiresAt = Number(invite.expires_at);
    if (Date.now() > expiresAt) {
      console.warn(`[Invite] Validation failed: Token "${token}" has expired (expired at ${expiresAt}, now ${Date.now()}).`);
      return false;
    }
  }
  
  if (Number(invite.uses) >= Number(invite.max_uses)) {
    console.warn(`[Invite] Validation failed: Token "${token}" use limit reached (${invite.uses}/${invite.max_uses}).`);
    return false;
  }
  
  return true;
}

// ==========================================
// USER PLAYBACK STATS (per-user telemetry)
// ==========================================

export const RECORD_PLAYBACK_STATS_SQL = `
    INSERT INTO user_playback_stats (user_id, track_id, play_count, last_played_at, rating)
    VALUES ($1, $2, 1, $3, LEAST(1, 5))
    ON CONFLICT (user_id, track_id) DO UPDATE SET
      play_count = user_playback_stats.play_count + 1,
      last_played_at = GREATEST(COALESCE(user_playback_stats.last_played_at, $3), $3),
      rating = LEAST(user_playback_stats.rating + 1, 5)
  `;

const RECORD_PLAYBACK_BUCKET_SQL = `
    INSERT INTO user_track_play_buckets (user_id, track_id, year_month, play_count)
    VALUES ($1, $2, date_trunc('month', $3::timestamptz)::date, 1)
    ON CONFLICT (user_id, track_id, year_month) DO UPDATE SET
      play_count = user_track_play_buckets.play_count + 1
  `;

export async function recordPlaybackForUser(userId: string, trackId: string, playedAt: Date = new Date()) {
  const db = await initDB();
  const effectivePlayedAt = Number.isNaN(playedAt.getTime()) ? new Date() : playedAt;
  await db.query(RECORD_PLAYBACK_STATS_SQL, [userId, trackId, effectivePlayedAt]);

  await db.query(RECORD_PLAYBACK_BUCKET_SQL, [userId, trackId, effectivePlayedAt]);

  // Removed legacy tracks table update to prevent write amplification bloat.
  // The frontend should rely on user_playback_stats for user-specific telemetry.
}

export async function recordSkipForUser(userId: string, trackId: string) {
  const db = await initDB();
  await db.query(`
    INSERT INTO user_playback_stats (user_id, track_id, play_count, last_played_at, rating)
    VALUES ($1, $2, 0, NULL, GREATEST(-1, 0))
    ON CONFLICT (user_id, track_id) DO UPDATE SET
      rating = GREATEST(user_playback_stats.rating - 1, 0)
  `, [userId, trackId]);

  // Removed legacy tracks table update to prevent write amplification bloat.
}

export async function getUserTopTracks(userId: string, limit: number = 10) {
  const db = await initDB();
  const res = await db.query(`
    SELECT t.*, ups.play_count, ups.rating as user_rating, ups.last_played_at as user_last_played
    FROM user_playback_stats ups
    JOIN tracks t ON ups.track_id = t.id
    WHERE ups.user_id = $1
    ORDER BY ups.play_count DESC
    LIMIT $2
  `, [userId, limit]);
  return res.rows.map(mapTrackRow);
}

export async function getUserRecentTracks(userId: string, limit: number = 5) {
  const db = await initDB();
  const res = await db.query(`
    SELECT t.*, ups.play_count, ups.rating as user_rating, ups.last_played_at as user_last_played
    FROM user_playback_stats ups
    JOIN tracks t ON ups.track_id = t.id
    WHERE ups.user_id = $1 AND ups.last_played_at IS NOT NULL
    ORDER BY ups.last_played_at DESC
    LIMIT $2
  `, [userId, limit]);
  return res.rows.map(mapTrackRow);
}

export async function setTrackLovedForUser(userId: string, trackId: string, loved: boolean) {
  const db = await initDB();
  if (loved) {
    await db.query(`
      INSERT INTO user_loved_tracks (user_id, track_id, loved_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (user_id, track_id) DO UPDATE SET loved_at = EXCLUDED.loved_at
    `, [userId, trackId]);
  } else {
    await db.query('DELETE FROM user_loved_tracks WHERE user_id = $1 AND track_id = $2', [userId, trackId]);
  }
}

export async function setTrackRatingForUser(userId: string, trackId: string, rating: number) {
  const db = await initDB();
  const safeRating = Math.max(0, Math.min(5, Math.floor(rating)));
  await db.query(`
    INSERT INTO user_playback_stats (user_id, track_id, play_count, rating, last_played_at)
    VALUES ($1, $2, 0, $3, NULL)
    ON CONFLICT (user_id, track_id) DO UPDATE SET
      rating = EXCLUDED.rating
  `, [userId, trackId, safeRating]);
}

export interface SubsonicApiKeyRow {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  created_at: Date | string;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
}

export interface SubsonicApiKeyWithUserRow extends SubsonicApiKeyRow {
  username: string;
  role: string;
}

export async function createSubsonicApiKey(userId: string, name: string, keyPrefix: string, keyHash: string) {
  const db = await initDB();
  const res = await db.query(`
    INSERT INTO subsonic_api_keys (user_id, name, key_prefix, key_hash)
    VALUES ($1, $2, $3, $4)
    RETURNING id, user_id, name, key_prefix, created_at, last_used_at, revoked_at
  `, [userId, name, keyPrefix, keyHash]);
  return res.rows[0];
}

export async function listSubsonicApiKeys(userId: string) {
  const db = await initDB();
  const res = await db.query(`
    SELECT id, user_id, name, key_prefix, created_at, last_used_at, revoked_at
    FROM subsonic_api_keys
    WHERE user_id = $1
    ORDER BY created_at DESC
  `, [userId]);
  return res.rows;
}

export async function getActiveSubsonicApiKeyByPrefix(keyPrefix: string): Promise<SubsonicApiKeyWithUserRow | null> {
  const db = await initDB();
  const res = await db.query(`
    SELECT k.id, k.user_id, k.name, k.key_prefix, k.key_hash, k.created_at, k.last_used_at, k.revoked_at,
           u.username, u.role
    FROM subsonic_api_keys k
    JOIN users u ON u.id = k.user_id
    WHERE k.key_prefix = $1 AND k.revoked_at IS NULL
    LIMIT 1
  `, [keyPrefix]);
  return res.rows[0] || null;
}

export async function updateSubsonicApiKeyHash(keyId: string, keyHash: string) {
  const db = await initDB();
  await db.query('UPDATE subsonic_api_keys SET key_hash = $2 WHERE id = $1', [keyId, keyHash]);
}

export async function rotateSubsonicApiKey(userId: string, keyId: string, keyPrefix: string, keyHash: string) {
  const db = await initDB();
  const res = await db.query(`
    UPDATE subsonic_api_keys
    SET key_prefix = $3,
        key_hash = $4,
        last_used_at = NULL
    WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
    RETURNING id, user_id, name, key_prefix, created_at, last_used_at, revoked_at
  `, [keyId, userId, keyPrefix, keyHash]);
  return res.rows[0] || null;
}

export async function touchSubsonicApiKey(keyId: string) {
  const db = await initDB();
  await db.query(`
    UPDATE subsonic_api_keys
    SET last_used_at = NOW()
    WHERE id = $1
      AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '5 minutes')
  `, [keyId]);
}

export async function revokeSubsonicApiKey(userId: string, keyId: string) {
  const db = await initDB();
  const res = await db.query(`
    UPDATE subsonic_api_keys
    SET revoked_at = NOW()
    WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
    RETURNING id
  `, [keyId, userId]);
  return (res.rowCount || 0) > 0;
}

export async function deleteRevokedSubsonicApiKey(userId: string, keyId: string) {
  const db = await initDB();
  const res = await db.query(`
    DELETE FROM subsonic_api_keys
    WHERE id = $1 AND user_id = $2 AND revoked_at IS NOT NULL
    RETURNING id
  `, [keyId, userId]);
  return (res.rowCount || 0) > 0;
}

// ==========================================
// USER SETTINGS (per-user preferences)
// ==========================================

// Same rationale as system_settings: GET /api/settings reads ~25 user keys per
// load, and these are read on hot paths but written only via setUserSetting in
// this process. Cache keyed by `${userId}:${key}`; write-through + short TTL.
const userSettingCache = new Map<string, { value: any; expires: number }>();

export async function getUserSetting(userId: string, key: string) {
  const cacheKey = `${userId}:${key}`;
  const now = Date.now();
  const cached = userSettingCache.get(cacheKey);
  if (cached && cached.expires > now) return cached.value;

  const db = await initDB();
  const res = await db.query('SELECT value FROM user_settings WHERE user_id = $1 AND key = $2', [userId, key]);
  let value: any = null;
  if (res.rows.length > 0 && (res.rows[0] as any).value) {
    try { value = JSON.parse((res.rows[0] as any).value); } catch { value = null; }
  }
  userSettingCache.set(cacheKey, { value, expires: now + SYSTEM_SETTING_TTL_MS });
  return value;
}

/** Apply a settings form atomically, including its derived Hub invalidation. */
export async function saveSettingsBatch(userId: string | undefined, system: Record<string, unknown>, user: Record<string, unknown>) {
  const db = await initDB();
  await db.query(`
    WITH system_changes AS (
      INSERT INTO system_settings (key, value)
      SELECT key, value::text FROM jsonb_each($1::jsonb) ORDER BY key
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      -- Compare as text: a stored value that isn't valid JSON (an old or hand-
      -- written row) must not fail the whole save. EXCLUDED is jsonb's canonical
      -- text, so a row differs at most once, on its first save from here.
      WHERE system_settings.value IS DISTINCT FROM EXCLUDED.value
      RETURNING key
    ), hub_stamp AS (
      INSERT INTO system_settings (key, value)
      SELECT 'systemPlaylistConfigUpdatedAt', $4 FROM system_changes WHERE key = 'systemPlaylistConfig'
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    )
    INSERT INTO user_settings (user_id, key, value)
    SELECT $2, key, value::text FROM jsonb_each($3::jsonb) ORDER BY key
    ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value
    WHERE user_settings.value IS DISTINCT FROM EXCLUDED.value
  `, [JSON.stringify(system), userId, JSON.stringify(user), String(Date.now())]);
  for (const key of Object.keys(system)) systemSettingCache.delete(key);
  if ('systemPlaylistConfig' in system) systemSettingCache.delete('systemPlaylistConfigUpdatedAt');
  for (const key of Object.keys(user)) userSettingCache.delete(`${userId}:${key}`);
}

export async function setUserSetting(userId: string, key: string, value: any) {
  const db = await initDB();
  const valStr = JSON.stringify(value);
  await db.query(`
    INSERT INTO user_settings (user_id, key, value)
    VALUES ($1, $2, $3)
    ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value
  `, [userId, key, valStr]);
  userSettingCache.set(`${userId}:${key}`, { value: value === undefined ? null : value, expires: Date.now() + SYSTEM_SETTING_TTL_MS });
}

// ==========================================
// CONCERTS / JAMBASE
// ==========================================

export type ConcertEventRow = {
  jambase_event_id: string;
  artist_id: string;
  event_date: string;
  event_datetime: string | null;
  venue_name: string | null;
  venue_city: string | null;
  venue_region: string | null;
  venue_country: string | null;
  venue_lat: number | null;
  venue_lng: number | null;
  ticket_url: string | null;
  price_min: number | null;
  price_max: number | null;
  price_currency: string | null;
  status: string | null;
  raw_json: any;
  fetched_at: string;
};

export type SubscriptionSource = 'explicit' | 'auto';

export async function getArtistSubscriptions(userId: string) {
  const db = await initDB();
  const res = await db.query(`
    SELECT a.id, a.name, ${artistImageSql('a')} AS image_url, a.mbid, a.jambase_id, uas.created_at, uas.source
    FROM user_artist_subscriptions uas
    JOIN artists a ON a.id = uas.artist_id
    WHERE uas.user_id = $1
    ORDER BY a.name ASC
  `, [userId]);
  return res.rows;
}

export async function countArtistSubscriptions(userId: string): Promise<number> {
  const db = await initDB();
  const res = await db.query('SELECT COUNT(*)::int AS c FROM user_artist_subscriptions WHERE user_id = $1', [userId]);
  return (res.rows[0] as any)?.c ?? 0;
}

export async function isSubscribedToArtist(userId: string, artistId: string): Promise<boolean> {
  const db = await initDB();
  const res = await db.query(
    'SELECT 1 FROM user_artist_subscriptions WHERE user_id = $1 AND artist_id = $2 LIMIT 1',
    [userId, artistId]
  );
  return res.rows.length > 0;
}

// If a user explicitly subscribes to an artist that was previously auto-added,
// promote it to 'explicit' so a later auto-refresh doesn't dislodge it.
export async function addArtistSubscription(userId: string, artistId: string, source: SubscriptionSource = 'explicit') {
  const db = await initDB();
  await db.query(`
    INSERT INTO user_artist_subscriptions (user_id, artist_id, source)
    VALUES ($1, $2, $3)
    ON CONFLICT (user_id, artist_id) DO UPDATE SET
      source = CASE
        WHEN user_artist_subscriptions.source = 'explicit' THEN 'explicit'
        WHEN EXCLUDED.source = 'explicit' THEN 'explicit'
        ELSE user_artist_subscriptions.source
      END
  `, [userId, artistId, source]);
}

// Returns the source of the row that was deleted (or null if no row existed),
// so the caller can decide whether to dismiss for auto-add purposes.
export async function removeArtistSubscription(userId: string, artistId: string): Promise<SubscriptionSource | null> {
  const db = await initDB();
  const res = await db.query(
    'DELETE FROM user_artist_subscriptions WHERE user_id = $1 AND artist_id = $2 RETURNING source',
    [userId, artistId]
  );
  return res.rows.length > 0 ? ((res.rows[0] as any).source as SubscriptionSource) : null;
}

// ─── Auto-add: dismissed list ──────────────────────────────────────

export async function dismissAutoArtist(userId: string, artistId: string) {
  const db = await initDB();
  await db.query(`
    INSERT INTO user_dismissed_auto_artists (user_id, artist_id)
    VALUES ($1, $2)
    ON CONFLICT (user_id, artist_id) DO NOTHING
  `, [userId, artistId]);
}

export async function undismissAutoArtist(userId: string, artistId: string) {
  const db = await initDB();
  await db.query(
    'DELETE FROM user_dismissed_auto_artists WHERE user_id = $1 AND artist_id = $2',
    [userId, artistId]
  );
}

export async function getDismissedAutoArtists(userId: string) {
  const db = await initDB();
  const res = await db.query(`
    SELECT a.id, a.name, ${artistImageSql('a')} AS image_url, d.dismissed_at
    FROM user_dismissed_auto_artists d
    JOIN artists a ON a.id = d.artist_id
    WHERE d.user_id = $1
    ORDER BY d.dismissed_at DESC
  `, [userId]);
  return res.rows;
}

// Returns top-played artists for a user that are eligible to be auto-added:
// not already subscribed and not on the dismissed list. Used by the auto-add
// orchestrator and (for transparency) by a "what would auto-add do?" preview.
export async function getAutoAddCandidates(userId: string, limit: number = 20) {
  const db = await initDB();
  const res = await db.query(`
    SELECT a.id, a.name, ${artistImageSql('a')} AS image_url, a.mbid,
           SUM(ups.play_count)::int AS user_plays,
           MAX(ups.last_played_at) AS last_played_at
    FROM user_playback_stats ups
    JOIN tracks t ON t.id = ups.track_id
    JOIN artists a ON a.id = t.artist_id
    LEFT JOIN user_artist_subscriptions s
      ON s.user_id = ups.user_id AND s.artist_id = a.id
    LEFT JOIN user_dismissed_auto_artists d
      ON d.user_id = ups.user_id AND d.artist_id = a.id
    WHERE ups.user_id = $1
      AND s.artist_id IS NULL
      AND d.artist_id IS NULL
      AND COALESCE(a.is_va_pseudo, FALSE) = FALSE
    GROUP BY a.id, a.name, a.image_url, a.artwork_url, a.mbid
    HAVING SUM(ups.play_count) >= 3
    ORDER BY user_plays DESC
    LIMIT $2
  `, [userId, limit]);
  return res.rows;
}

export async function setArtistJambaseId(artistId: string, jambaseId: string | null) {
  const db = await initDB();
  await db.query('UPDATE artists SET jambase_id = $1 WHERE id = $2', [jambaseId, artistId]);
}

// Library-only artist search — used by the LiveMusicTab subscription picker.
// Returns artists that have at least one track in the library, ranked by user
// play count (top played first), then alphabetically.
export async function searchLibraryArtists(userId: string, query: string, limit: number = 20) {
  const db = await initDB();
  const trimmed = query.trim();
  const q = `%${trimmed.toLowerCase()}%`;
  // Canonical-key fallback so variants like "n'to" / "tiësto" find the
  // canonical artist row (which may be stored as "NTO" / "Tiesto").
  const keyQuery = normalizeArtistIdentityKey(trimmed);
  const qKey = keyQuery ? `%${keyQuery}%` : null;
  const res = await db.query(`
    SELECT a.id, a.name, ${artistImageSql('a')} AS image_url, a.mbid,
           COALESCE(SUM(ups.play_count), 0)::int AS user_plays
    FROM artists a
    JOIN tracks t ON t.artist_id = a.id
    LEFT JOIN user_playback_stats ups ON ups.track_id = t.id AND ups.user_id = $1
    WHERE (LOWER(a.name) LIKE $2 OR ($4::text IS NOT NULL AND a.normalized_key LIKE $4))
      AND COALESCE(a.is_va_pseudo, FALSE) = FALSE
    GROUP BY a.id, a.name, a.image_url, a.artwork_url, a.mbid
    ORDER BY user_plays DESC, a.name ASC
    LIMIT $3
  `, [userId, q, limit, qKey]);
  return res.rows;
}

// Top played artists in this user's library — used to seed the subscription picker
// with one-click suggestions before the user types anything.
export async function getUserTopArtists(userId: string, limit: number = 10) {
  const db = await initDB();
  const res = await db.query(`
    SELECT a.id, a.name, ${artistImageSql('a')} AS image_url, a.mbid,
           SUM(ups.play_count)::int AS user_plays,
           MAX(ups.last_played_at) AS last_played_at
    FROM user_playback_stats ups
    JOIN tracks t ON t.id = ups.track_id
    JOIN artists a ON a.id = t.artist_id
    WHERE ups.user_id = $1
      AND COALESCE(a.is_va_pseudo, FALSE) = FALSE
    GROUP BY a.id, a.name, a.image_url, a.artwork_url, a.mbid
    ORDER BY user_plays DESC
    LIMIT $2
  `, [userId, limit]);
  return res.rows;
}

// Cache marker for "we fetched this artist's events at time X, got N results".
// Distinct from concert_events because an artist with zero shows would have no
// events row, leaving us no way to tell "never fetched" from "checked, empty".
export async function getArtistConcertsCache(artistId: string) {
  const db = await initDB();
  const res = await db.query(
    'SELECT artist_id, jambase_id, events_count, last_error, fetched_at FROM artist_concerts_cache WHERE artist_id = $1',
    [artistId]
  );
  return res.rows[0] || null;
}

export async function upsertArtistConcertsCache(artistId: string, opts: { jambaseId?: string | null; eventsCount?: number; lastError?: string | null }) {
  const db = await initDB();
  await db.query(`
    INSERT INTO artist_concerts_cache (artist_id, jambase_id, events_count, last_error, fetched_at)
    VALUES ($1, $2, $3, $4, NOW())
    ON CONFLICT (artist_id) DO UPDATE SET
      jambase_id = COALESCE(EXCLUDED.jambase_id, artist_concerts_cache.jambase_id),
      events_count = EXCLUDED.events_count,
      last_error = EXCLUDED.last_error,
      fetched_at = NOW()
  `, [artistId, opts.jambaseId ?? null, opts.eventsCount ?? 0, opts.lastError ?? null]);
}

// Replace this artist's cached events. Done in a transaction so a partial
// failure can't leave the cache in a half-rebuilt state.
export async function replaceArtistEvents(artistId: string, events: Omit<ConcertEventRow, 'fetched_at'>[]) {
  const db = await initDB();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM concert_events WHERE artist_id = $1', [artistId]);
    for (const e of events) {
      await client.query(`
        INSERT INTO concert_events (
          jambase_event_id, artist_id, event_date, event_datetime,
          venue_name, venue_city, venue_region, venue_country,
          venue_lat, venue_lng, ticket_url,
          price_min, price_max, price_currency, status, raw_json
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (jambase_event_id) DO UPDATE SET
          event_date = EXCLUDED.event_date,
          event_datetime = EXCLUDED.event_datetime,
          venue_name = EXCLUDED.venue_name,
          venue_city = EXCLUDED.venue_city,
          venue_region = EXCLUDED.venue_region,
          venue_country = EXCLUDED.venue_country,
          venue_lat = EXCLUDED.venue_lat,
          venue_lng = EXCLUDED.venue_lng,
          ticket_url = EXCLUDED.ticket_url,
          price_min = EXCLUDED.price_min,
          price_max = EXCLUDED.price_max,
          price_currency = EXCLUDED.price_currency,
          status = EXCLUDED.status,
          raw_json = EXCLUDED.raw_json,
          fetched_at = NOW()
      `, [
        e.jambase_event_id, e.artist_id, e.event_date, e.event_datetime,
        e.venue_name, e.venue_city, e.venue_region, e.venue_country,
        e.venue_lat, e.venue_lng, e.ticket_url,
        e.price_min, e.price_max, e.price_currency, e.status,
        e.raw_json ? JSON.stringify(e.raw_json) : null,
      ]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Upcoming events for an artist, soonest first, future-dated only.
export async function getUpcomingEventsForArtist(artistId: string, limit: number = 50) {
  const db = await initDB();
  const res = await db.query(`
    SELECT * FROM concert_events
    WHERE artist_id = $1 AND event_date >= CURRENT_DATE
    ORDER BY event_date ASC
    LIMIT $2
  `, [artistId, limit]);
  return res.rows as ConcertEventRow[];
}

// Hub feed: every upcoming event for any artist this user is subscribed to,
// optionally constrained by a bounding box derived from the user's location +
// radius. The radius filter is done in SQL to avoid hauling thousands of rows.
export async function getHubEventsForUser(
  userId: string,
  opts: { lat?: number | null; lng?: number | null; radiusKm?: number | null; limit?: number } = {}
) {
  const db = await initDB();
  const limit = opts.limit ?? 30;
  const params: any[] = [userId];
  let geoFilter = '';
  if (
    typeof opts.lat === 'number' && Number.isFinite(opts.lat) &&
    typeof opts.lng === 'number' && Number.isFinite(opts.lng) &&
    typeof opts.radiusKm === 'number' && opts.radiusKm > 0
  ) {
    // Cheap bounding-box prefilter, then haversine for the precise distance
    // sort. Avoids PostGIS as a dependency.
    const lat = opts.lat;
    const lng = opts.lng;
    const radius = opts.radiusKm;
    const latDelta = radius / 111; // ~111 km per degree latitude
    const lngDelta = radius / (Math.cos((lat * Math.PI) / 180) * 111 || 1);
    params.push(lat - latDelta, lat + latDelta, lng - lngDelta, lng + lngDelta);
    params.push(lat, lng, radius);
    geoFilter = `
      AND ce.venue_lat BETWEEN $2 AND $3
      AND ce.venue_lng BETWEEN $4 AND $5
      AND (
        6371 * 2 * ASIN(SQRT(
          POWER(SIN(RADIANS(ce.venue_lat - $6) / 2), 2) +
          COS(RADIANS($6)) * COS(RADIANS(ce.venue_lat)) *
          POWER(SIN(RADIANS(ce.venue_lng - $7) / 2), 2)
        ))
      ) <= $8
    `;
  }
  params.push(limit);
  const limitParam = `$${params.length}`;
  const res = await db.query(`
    SELECT ce.*, a.name AS artist_name, ${artistImageSql('a')} AS artist_image_url
    FROM concert_events ce
    JOIN user_artist_subscriptions uas ON uas.artist_id = ce.artist_id
    JOIN artists a ON a.id = ce.artist_id
    WHERE uas.user_id = $1
      AND ce.event_date >= CURRENT_DATE
      ${geoFilter}
    ORDER BY ce.event_date ASC
    LIMIT ${limitParam}
  `, params);
  return res.rows;
}

// Atomic monthly counter. Returns the new count if the call is allowed, or
// null if the hard cap is reached. Single statement, so concurrent callers
// can't overshoot the cap by more than the number of in-flight increments
// that lost the WHERE-clause race.
export async function incrementConcertsApiUsage(opts: { cap?: number | null } = {}): Promise<number | null> {
  const db = await initDB();
  const yearMonth = new Date().toISOString().slice(0, 7); // 'YYYY-MM'
  const cap = typeof opts.cap === 'number' && opts.cap > 0 ? opts.cap : null;

  // First, ensure the row exists for this month.
  await db.query(`
    INSERT INTO concerts_api_usage (year_month, count, last_call_at)
    VALUES ($1, 0, NULL)
    ON CONFLICT (year_month) DO NOTHING
  `, [yearMonth]);

  // Then, conditionally increment with a cap check inside the same statement.
  if (cap !== null) {
    const res = await db.query(`
      UPDATE concerts_api_usage
      SET count = count + 1, last_call_at = NOW()
      WHERE year_month = $1 AND count < $2
      RETURNING count
    `, [yearMonth, cap]);
    if (res.rows.length === 0) return null;
    return (res.rows[0] as any).count as number;
  } else {
    const res = await db.query(`
      UPDATE concerts_api_usage
      SET count = count + 1, last_call_at = NOW()
      WHERE year_month = $1
      RETURNING count
    `, [yearMonth]);
    return (res.rows[0] as any).count as number;
  }
}

export async function getConcertsApiUsage(yearMonth?: string) {
  const db = await initDB();
  const ym = yearMonth || new Date().toISOString().slice(0, 7);
  const res = await db.query(
    'SELECT year_month, count, last_call_at FROM concerts_api_usage WHERE year_month = $1',
    [ym]
  );
  return res.rows[0] || { year_month: ym, count: 0, last_call_at: null };
}

// ─── YouTube music videos (artist page rail) ───────────────────────────
// Mirrors the concerts cache helpers above.

export type MusicVideoRow = {
  video_id: string;
  artist_id: string;
  track_id: string | null;
  title: string | null;
  thumbnail_url: string | null;
  published_at: string | null;
  position: number | null;
  fetched_at: string;
};

// Cache marker for "we fetched this artist's videos at time X, got N matches".
// Distinct from artist_music_videos because an artist with zero matched videos
// would have no rows, leaving us no way to tell "never fetched" from "checked,
// empty".
export async function getArtistVideosCache(artistId: string) {
  const db = await initDB();
  const res = await db.query(
    'SELECT * FROM artist_videos_cache WHERE artist_id = $1',
    [artistId]
  );
  return res.rows[0] || null;
}

// Matched videos for an artist, in channel-upload order. Joins the matched
// track so the rail can credit the song's artists (e.g. "Kaskade, deadmau5").
export async function getMusicVideosForArtist(artistId: string, limit: number = 30) {
  const db = await initDB();
  const cache = await getArtistVideosCache(artistId);
  if (cache?.uploads_cached) {
    const result = await db.query(`SELECT v.video_id,v.artist_id,m.track_id,t.title,v.thumbnail_url,v.published_at,v.position,
      c.fetched_at,t.artist AS track_artist,t.artists AS track_artists
      FROM artist_video_uploads v JOIN artist_videos_cache c ON c.artist_id=v.artist_id
      JOIN LATERAL (SELECT track_id FROM track_video_matches WHERE artist_id=v.artist_id AND video_id=v.video_id ORDER BY track_id LIMIT 1) m ON TRUE
      JOIN tracks t ON t.id=m.track_id WHERE v.artist_id=$1 ORDER BY v.position LIMIT $2`, [artistId, limit]);
    return result.rows as (MusicVideoRow & { track_artist: string | null; track_artists: string | null })[];
  }
  const res = await db.query(`
    SELECT mv.*, t.artist AS track_artist, t.artists AS track_artists
    FROM artist_music_videos mv
    LEFT JOIN tracks t ON t.id = mv.track_id
    WHERE mv.artist_id = $1
    ORDER BY mv.position ASC NULLS LAST, mv.published_at DESC NULLS LAST
    LIMIT $2
  `, [artistId, limit]);
  return res.rows as (MusicVideoRow & { track_artist: string | null; track_artists: string | null })[];
}

// The single video matched to a specific library track, if any. Quota-free:
// a plain index read of already-cached matches (no YouTube API call). Used by
// the mobile now-playing background video.
export async function getMusicVideoByTrackId(trackId: string) {
  const db = await initDB();
  const res = await db.query(
    `SELECT v.video_id,t.title,v.thumbnail_url FROM track_video_matches m
      JOIN artist_video_uploads v ON v.artist_id=m.artist_id AND v.video_id=m.video_id
      JOIN tracks t ON t.id=m.track_id WHERE m.track_id=$1 AND t.artist_id=m.artist_id
     UNION ALL
     SELECT v.video_id,v.title,v.thumbnail_url FROM artist_music_videos v
      LEFT JOIN artist_videos_cache c ON c.artist_id=v.artist_id
      WHERE v.track_id=$1 AND NOT COALESCE(c.uploads_cached,FALSE)
     LIMIT 1`,
    [trackId]
  );
  return res.rows[0] || null;
}

// The YouTube Data API quota resets at midnight US/Pacific, so key the counter
// by the Pacific calendar date rather than UTC. en-CA formats as 'YYYY-MM-DD'.
function pacificDay(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

// Atomic daily counter. Returns the new count if the call is allowed, or null
// if the hard cap is reached. Single statement so concurrent callers can't
// overshoot the cap by more than the in-flight increments that lost the race.
export async function incrementYoutubeApiUsage(opts: { cap?: number | null; units?: number } = {}): Promise<number | null> {
  const db = await initDB();
  const day = pacificDay();
  const cap = typeof opts.cap === 'number' && opts.cap > 0 ? opts.cap : null;
  const units = typeof opts.units === 'number' && opts.units > 0 ? Math.floor(opts.units) : 1;

  await db.query(`
    INSERT INTO youtube_api_usage (day, count, last_call_at)
    VALUES ($1, 0, NULL)
    ON CONFLICT (day) DO NOTHING
  `, [day]);

  if (cap !== null) {
    const res = await db.query(`
      UPDATE youtube_api_usage
      SET count = count + $3, last_call_at = NOW()
      WHERE day = $1 AND count + $3 <= $2
      RETURNING count
    `, [day, cap, units]);
    if (res.rows.length === 0) return null;
    return (res.rows[0] as any).count as number;
  } else {
    const res = await db.query(`
      UPDATE youtube_api_usage
      SET count = count + $2, last_call_at = NOW()
      WHERE day = $1
      RETURNING count
    `, [day, units]);
    return (res.rows[0] as any).count as number;
  }
}

export async function getYoutubeApiUsage(day?: string) {
  const db = await initDB();
  const d = day || pacificDay();
  const res = await db.query(
    'SELECT day, count, last_call_at FROM youtube_api_usage WHERE day = $1',
    [d]
  );
  return res.rows[0] || { day: d, count: 0, last_call_at: null };
}
