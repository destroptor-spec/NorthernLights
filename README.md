# Aurora Media Server

<p align="center">
  <a href="https://github.com/destroptor-spec/NorthernLights/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/destroptor-spec/NorthernLights/ci.yml?branch=main&label=CI&logo=githubactions&logoColor=white" alt="CI status"></a>
  <a href="https://github.com/destroptor-spec/NorthernLights/releases"><img src="https://img.shields.io/github/v/release/destroptor-spec/NorthernLights?include_prereleases&sort=semver&label=release&logo=github" alt="Latest release"></a>
  <a href="LICENCE.md"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg" alt="License: AGPL-3.0-only"></a>
  <img src="https://img.shields.io/badge/node-22-5FA04E.svg?logo=nodedotjs&logoColor=white" alt="Node.js 22">
  <img src="https://img.shields.io/badge/PostgreSQL-pgvector-4169E1.svg?logo=postgresql&logoColor=white" alt="PostgreSQL with pgvector">
  <a href="https://webstack.mintlify.site/get-started/install"><img src="https://img.shields.io/badge/docker%20%7C%20podman-ready-2496ED.svg?logo=docker&logoColor=white" alt="Docker and Podman ready"></a>
  <a href="https://webstack.mintlify.site/"><img src="https://img.shields.io/badge/docs-knowledge%20base-0D9373.svg?logo=mintlify&logoColor=white" alt="Knowledge base"></a>
  <a href="https://webstack.mintlify.site/listener-api/overview"><img src="https://img.shields.io/badge/docs-Listener%20API%20v1-0D9373.svg?logo=mintlify&logoColor=white" alt="Listener API documentation"></a>
</p>

Aurora is a self-hosted web music player for local libraries. It scans folders on your server, streams your files through a React web app, enriches metadata from external providers, and builds library-aware AI playlists from your own collection.

## Status

Current release: see [Releases](https://github.com/destroptor-spec/NorthernLights/releases). A running server says when a newer one is out (**Settings → System → Service**).

Aurora is ready for early self-hosted production use. Expect fast iteration and occasional migrations before the first stable `1.0.0` release.

## Documentation

The [knowledge base](https://webstack.mintlify.site/) explains how to run and use Aurora:

- **Get started:** [Install](https://webstack.mintlify.site/get-started/install) and [First launch](https://webstack.mintlify.site/get-started/first-launch).
- **Running Aurora:** [Configuration](https://webstack.mintlify.site/server/configuration), [Reverse proxy](https://webstack.mintlify.site/server/reverse-proxy), [Rootless Podman](https://webstack.mintlify.site/server/rootless-podman), [Updates](https://webstack.mintlify.site/server/updates), [Backups and restore](https://webstack.mintlify.site/server/backups), [Move to a new server](https://webstack.mintlify.site/server/moving), [Health and logs](https://webstack.mintlify.site/server/health-and-logs) and [Troubleshooting](https://webstack.mintlify.site/server/troubleshooting).
- **Using Aurora:** [Library and scanning](https://webstack.mintlify.site/using/library), [Playback](https://webstack.mintlify.site/using/playback), [Hub, radio and AI playlists](https://webstack.mintlify.site/using/discovery), [Connect, Listen together and Cast](https://webstack.mintlify.site/using/devices) and [Integrations](https://webstack.mintlify.site/using/integrations).
- **Building on Aurora:** the [Listener API](https://webstack.mintlify.site/listener-api/overview) guide, with a [Quickstart](https://webstack.mintlify.site/listener-api/quickstart), and the [API reference](https://webstack.mintlify.site/api-reference/server/get-meta) for every v1 endpoint.

## Screenshots

The Hub opens on a daylist for this time of day, the albums, playlists and artists to jump back into, and, with an AI provider set up, playlists made from your library.

![The Hub](docs/screenshots/aurora-hub.png)

Browse sorts the library into Aurora's own genres and styles, worked out from the files' tags and from how the music sounds.

![Browse: genres](docs/screenshots/aurora-genres.png)

A genre opens its styles, with Play and filters for decade, country, vocals and mood. Album and artist pages bring together the files' own details and what metadata providers add.

| Genre | Album | Artist |
| :---: | :---: | :---: |
| ![Electronic genre page](docs/screenshots/aurora-genre.png) | ![Album page: Rumours](docs/screenshots/aurora-album.png) | ![Artist page: Fleetwood Mac](docs/screenshots/aurora-artist.png) |

On a phone the same pages sit under one bottom bar, Browse swipes between Artists, Genres and Albums, and search opens at the bottom, in reach of a thumb.

| Hub | Genres | Album | Artist | Albums | Playlists | Search |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| ![Hub (phone)](docs/screenshots/aurora-phone-hub.png) | ![Genres (phone)](docs/screenshots/aurora-phone-genres.png) | ![Album (phone)](docs/screenshots/aurora-phone-album.png) | ![Artist (phone)](docs/screenshots/aurora-phone-artist.png) | ![Albums (phone)](docs/screenshots/aurora-phone-albums.png) | ![Playlists (phone)](docs/screenshots/aurora-phone-playlists.png) | ![Search (phone)](docs/screenshots/aurora-phone-search.png) |

Settings cover library scanning, metadata providers, playback, LLM credentials, and user administration.

![Settings](docs/screenshots/NorthernLights-settings.png)

## Quick Install

Aurora runs as a container image, next to its own PostgreSQL/pgvector database, from the Compose bundle attached to each [GitHub release](https://github.com/destroptor-spec/NorthernLights/releases) (`aurora-compose-<version>.tar.gz`). On a Linux x86-64 host with Docker or Podman:

```bash
mkdir -p /opt/aurora && cd /opt/aurora
tar -xzf ~/aurora-compose-<version>.tar.gz
cp .env.example .env          # set AURORA_URL and MUSIC_DIR
mkdir -m 700 secrets
head -c 32 /dev/urandom | base64 | tr -d '/+=\n' > secrets/db_password
chmod 644 secrets/db_password
docker compose up -d          # or: podman compose up -d
```

Open `AURORA_URL`. A fresh server asks for its setup code first (`docker compose logs aurora | grep Setup` shows it), then you create the first admin account. To update later, run `./aurora-update <version>` in the same folder: it backs up the database first and goes back if the new version doesn't start.

For rootless Podman, reverse proxies, backups and updates, see the knowledge base: [Rootless Podman](https://webstack.mintlify.site/server/rootless-podman), [Reverse proxy](https://webstack.mintlify.site/server/reverse-proxy), [Backups and restore](https://webstack.mintlify.site/server/backups) and [Updates](https://webstack.mintlify.site/server/updates).

## Features

Aurora is built to feel like a premium music service that happens to run on your own hardware — not just a folder with a play button.

### Playback that respects your files
- **Bit-perfect when you want it, adaptive when you need it.** Play your original files untouched (lossless passthrough for FLAC, ALAC, Opus, WAV, and more) or transcode on the fly across quality tiers, selected automatically from network and device. Broad format support including MP3, FLAC, OGG/Opus, M4A/AAC/ALAC, WAV, and FFmpeg-backed WMA.
- **True gapless transitions** — the next track's stream is prepared in parallel and promoted in milliseconds, not stitched together after a stall.
- **Volume leveling (opt-in).** Loudness normalization measures each track's EBU R128 loudness and evens out volume from track to track — or per album, preserving an album's intended dynamics — with true-peak limiting so nothing clips. No more reaching for the dial between a quiet ballad and a loud master.
- **Full transport, everywhere it matters:** lock-screen / notification / media-key controls with live scrubbing, audio-output device routing, a screen wake lock so the phone won't sleep mid-track, a sleep timer that fades out gently, and automatic resume right where you left off.

### A library that understands your music
- **Three-phase, incremental scanning** that scales to large collections — only changed files are reprocessed, with live progress as it runs.
- **Metadata that usually gets dropped on the floor:** per-role artist credits (composer, producer, remixer, engineer, and more), release details (label, catalog number, original date, recording studios), edition/remaster folding so versions group cleanly, and embedded cover art re-encoded to crisp AVIF at multiple sizes.
- **Genres and styles that fit the music:** a 400-style taxonomy that combines your files' tags, how each track actually sounds, and your own corrections, with album and artist profiles and a Browse view by genre and style. Your files' tags stay the source of truth.
- **Enrichment** from MusicBrainz, TheAudioDB, fanart.tv, Genius, ListenBrainz and Last.fm for biographies, artwork, banners and popular tracks, asked in the order the admin chooses. Every provider is optional (Last.fm beyond scrobbling needs its Pro plan).

### Discovery computed from *your* collection
- **Acoustic similarity from real machine-learning embeddings** — 1280-dimension Discogs-EffNet embeddings from three windows per track, an 8D acoustic vector, 400 style scores and mood scores, indexed with pgvector — so songs are matched by how they actually sound, not by their genre labels.
- **A Rays page for every track:** its sound fingerprint against the rest of your library, its styles, and where it sits on a map of your library's sound.
- **A Hub of auto-curated surfaces:** a time-of-day daylist, on-repeat, a long-tail "repeat rewind," artist radio, decade and genre mixes, special lists built around themes your library is rich in, and yearly & seasonal **Wrapped** recaps of your top tracks (blended with your Last.fm / ListenBrainz history when connected).
- **AI playlists from a prompt or a mood,** grounded in your own library — matched on sound and style, with diversity / artist-spread / discovery-bias controls and banned genres. When your library can't fill a request, Aurora says so instead of padding the list. Recommendations come from your music's actual audio fingerprint, never a cloud catalog.

### Plays on every screen
- **Installable PWA** with offline replay of tracks you've already played.
- **Connect** — see where your music is playing on any of your devices, control it from another one, move playback between them, and keep the queue in step everywhere.
- **Listen together** — invite people on the same server into your session, or let nearby listeners find it; you choose where it plays, guests help choose what.
- **Chromecast** — cast a single track or a whole queue from the Connect menu, with an optional custom receiver and automatic session recovery if the connection drops. Cast streams AAC, which plays reliably on every Cast device.
- **OpenSubsonic-compatible API** with per-user, rotatable API keys, so third-party Subsonic clients work out of the box.
- **A documented Listener API (v1)** with per-device app keys, for Aurora's own apps and anyone building one.

### Connected to the wider ecosystem
- **Scrobbling and now-playing** to Last.fm and ListenBrainz, with clear feedback if a scrobble fails.
- **In-app lyrics**, **live-concert discovery** tied to the artists already in your library, **music videos** on artist pages and the mobile now-playing screen, and MusicBrainz sign-in.
- **Shareable public playlist links** — send a read-only track list to anyone, no account required.

### Built for a household, polished for daily use
- **Multi-user** accounts with roles, invite-based registration, and an admin dashboard; loved tracks, play history, and playlists are all per-user.
- **A modern interface:** a gesture-driven mobile shell, a waveform scrubber, album-art dominant-color theming, light / dark themes with full reduced-motion support, instant global search, and a drag-to-reorder queue.

## Requirements

Minimum recommended server:

- Linux on x86-64 with Docker (Compose v2) or Podman (with podman-compose or Docker Compose). Tested runtimes: [docs/server-platform-matrix.md](docs/server-platform-matrix.md).
- 4 GB RAM minimum, 8 GB+ recommended for larger libraries.
- 4 GB swap recommended on small VPS instances.
- Enough disk for your music, PostgreSQL data, the image (about 2 GB), backups and HLS temp files.

The image carries everything else: Node.js 22, FFmpeg, and the Python 3.14 environment with Essentia TensorFlow for analysis.

## From a checkout (development)

A checkout is for development; servers run the image. It needs Node.js 22, FFmpeg, Podman or Docker for the database container, and `uv` for the Python 3.14 environment (`essentia-tensorflow==2.1b6.dev1438`, pinned with hashes in `server/workers/requirements.txt`):

```bash
git clone https://github.com/destroptor-spec/NorthernLights.git
cd NorthernLights
cp .env.example .env
npm ci
curl -LsSf https://astral.sh/uv/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
uv venv --python 3.14 .venv
uv pip install --python .venv/bin/python --require-hashes -r server/workers/requirements.txt
npm run build
npx tsx server/index.ts
```

Then open `http://localhost:3001`.

The setup flow will let you create the PostgreSQL container if one is not already running.

## Configuration

In a checkout, copy `.env.example` to `.env` and review at least (the Compose bundle has its own short `.env`, see the production guide):

- `PORT`: default `3001`.
- `ALLOWED_ORIGINS`: comma-separated browser origins allowed by CORS. The example permits both the Vite dev server on `http://localhost:3000` and the built app on `http://localhost:3001`.
- `DB_*`: PostgreSQL connection settings.
- `DB_CONTAINER_NAME` and `DB_DATA_DIR`: managed database container settings.
- `SERVER_URL`: public base URL for OAuth callbacks when behind a reverse proxy.
- `CAST_RECEIVER_APP_ID` and `CAST_RECEIVER_ORIGIN`: optional Chromecast custom receiver settings.

Most provider keys and AI settings can also be configured from the app settings UI.

Third-party Subsonic clients should connect to the Aurora base URL and use an API key from Settings -> API Keys. Username/password and token/salt Subsonic auth are intentionally disabled. Admins can disable OpenSubsonic client access from Settings -> System -> Service without deleting existing keys.

## Production

Recommended production shape:

1. Run the image with the Compose bundle (Quick Install above).
2. Put Caddy, Nginx, or another TLS reverse proxy in front of port `3001`. With the proxy on the same host, set `AURORA_PUBLISH=127.0.0.1:3001` so nothing can go around it; with the proxy on another host, keep the default.
3. Set `AURORA_URL` in the bundle's `.env` to your public HTTPS URL.
4. Set `TRUSTED_PROXY_MODE` to match your ingress (`cloudflare` behind Cloudflare, `proxy` behind a bare reverse proxy) so login rate limiting sees real client IPs instead of the proxy's.
5. Keep the daily database export on (Settings → Database → Backups) and copy the exports off the host now and then.

See [Configuration](https://webstack.mintlify.site/server/configuration) and [Reverse proxy](https://webstack.mintlify.site/server/reverse-proxy) in the knowledge base, or [docs/production_guide.md](docs/production_guide.md), for concrete commands.

## Updating

```bash
cd /opt/aurora
./aurora-update <version>     # or --check to see whether it would go ahead
```

It checks first, backs up the database, switches the image, and goes back to the old one if the new one doesn't become ready. See [Updates](https://webstack.mintlify.site/server/updates) in the knowledge base.

## Development

```bash
npm install
npm run dev
```

Development runs Vite and the Express server concurrently. Production builds are served by the Express server from `dist/`.

For how the system fits together, see [docs/architecture_overview.md](docs/architecture_overview.md) — including [Library Data Loading](docs/library_data_loading.md), which covers the entity-first / no-full-library-in-memory model that lets the client scale to large collections.

Before submitting changes:

```bash
npx tsc --noEmit
npx vite build
```

## Contributing

Contributions are welcome. Before opening a pull request, read the project guidance so the change fits the product and its conventions:

- [AGENTS.md](AGENTS.md) — project structure, coding standards, and the workflow this repo follows.
- [PRODUCT.md](PRODUCT.md) — what Aurora is, who it's for, and the non-goals that decide what ships.
- [DESIGN.md](DESIGN.md) — the design system: brand, color, typography, glass, and component rules.

Keep pull requests focused. Run typecheck and build before submitting, and prefer extending existing systems over introducing parallel patterns.

[![Buy Me a Coffee at ko-fi.com](https://storage.ko-fi.com/cdn/kofi6.png?v=6)](https://ko-fi.com/X8X51YLFS8)

## License

Copyright (c) 2026 Andreas Destroptor-spec

Aurora is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License, version 3](LICENCE.md) (AGPL-3.0-only). If you run a modified Aurora for other people over a network, you must offer them its source code. Releases up to and including 1.0.0-rc.9 were published under the MIT License.

The container image also carries third-party software under its own terms, notably [Essentia](https://essentia.upf.edu) (AGPL-3.0) and ffmpeg. The audio analysis models are downloaded on first start and are licensed CC BY-NC-SA 4.0 (non-commercial) by the Essentia project.
